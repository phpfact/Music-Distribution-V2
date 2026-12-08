import "server-only";
/**
 * Centralized Tenant Storage Tracking, Unified Quota Enforcement & Analytics Service.
 *
 * Guarantees:
 * - Single Storage Allocation: uploaded files (assets, support attachments, profile images)
 *   and database backups share the same `Plan.storageLimitGb` / `TenantSubscription` limit.
 * - Concurrency Safety: quota reservation, commit, replacement, and deletion lock the tenant
 *   row (`SELECT ... FOR UPDATE`) to prevent parallel overruns and accounting drift.
 * - Zero Failed/Temp Counting: in-flight reservations live in `tenant_storage_reservations`;
 *   only committed objects enter `tenant_storage_objects`, `tenant_storage_category_usage`,
 *   and `tenants.storage_used_bytes`.
 * - Zero Duplicate Accounting: `UNIQUE (tenant_id, bucket_name, storage_key)` ensures the same
 *   physical file is never counted twice and replacements accurately apply net byte deltas.
 * - O(1) Analytics Reads: Tenant Detail Page reads pre-aggregated category rows without
 *   scanning MinIO buckets on page load.
 */
import { randomUUID } from "node:crypto";
import type {
  Prisma,
  TenantStorageCategory,
  TenantStorageSource,
} from "@/generated/prisma/control/client";
import { recordAudit, type AuditEntry } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import { readSecret } from "@/lib/secrets";
import { formatStorageBytes } from "@/lib/subscriptions/date-math";
import {
  resolveEffectiveLimits,
  resolveEffectiveStatus,
} from "@/lib/subscriptions/subscriptions";
import { StorageQuotaExceededError } from "./errors";
import { UUID_PATTERN } from "@/lib/uuid";
import {
  ALL_STORAGE_CATEGORIES,
  classifyStorageCategory,
  computeStoragePercentage,
  DATABASE_BACKUP_CATEGORIES,
  STORAGE_CATEGORY_META,
  type CategoryStorageBreakdown,
  type StorageCategoryGroup,
  type StorageCategoryKey,
  type StorageSourceKey,
  type TenantStorageAnalyticsSnapshot,
  type TrackedStorageObjectSummary,
  UPLOADED_FILE_CATEGORIES,
} from "./analytics-rules";
import {
  getBackupStorageContext,
  getTenantStorageCredentials,
  listRemoteObjects,
  type RemoteObjectSummary,
} from "./s3-client";

const RESERVATION_TTL_MS         = 15 * 60 * 1000;
const RECONCILE_STALE_WINDOW_MS  = 6 * 60 * 60 * 1000;
const RECONCILE_SWEEP_BATCH_SIZE = 10;

export type ReserveStorageInput = {
  tenantId: string;
  bucketName: string;
  storageKey: string;
  incomingBytes: number;
  source: StorageSourceKey;
  /**
   * Support tickets allow expired-subscription tenants to upload if their byte quota has space.
   * All normal asset uploads and backups require an active/trialing subscription.
   */
  allowExpiredSubscription?: boolean;
  /** When false, skips creating a reservation row (used for read-only pre-upload limit checks). */
  createReservation?: boolean;
  now?: Date;
};

export type CommitStoredFileInput = {
  tenantId: string;
  bucketName: string;
  storageKey: string;
  sizeBytes: number;
  source: StorageSourceKey;
  category?: StorageCategoryKey;
  mimeType?: string | null;
  originalFilename?: string | null;
  etag?: string | null;
  reservationId?: string | null;
  /** When true, validates unified storage limit inside the commit transaction. */
  enforceQuota?: boolean;
  allowExpiredSubscription?: boolean;
  now?: Date;
};

export type RemoveStoredFileInput = {
  tenantId: string;
  bucketName: string;
  storageKey: string;
  /** Optional fallback size when deleting a legacy object that was never in `tenant_storage_objects`. */
  fallbackSizeBytes?: number;
};

/**
 * Description: Lock a tenant row inside an active transaction and sum any non-expired
 *   in-flight quota reservations.
 * Input: Control-plane TransactionClient, tenant UUID, and current Date.
 * Output: Active reserved bytes (BigInt).
 * Use case: Concurrency-safe quota reservation and commit checks.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
async function lockTenantAndActiveReservations(
  tx: Prisma.TransactionClient,
  tenantId: string,
  now: Date,
): Promise<bigint> {
  await tx.$queryRaw`SELECT "id" FROM "tenants" WHERE "id" = ${tenantId}::uuid FOR UPDATE`;

  // Purge expired reservations for this tenant so crashed uploads never leak quota.
  await tx.tenantStorageReservation.deleteMany({
    where: { tenantId, expiresAt: { lt: now } },
  });

  const [agg, pendingSupport] = await Promise.all([
    tx.tenantStorageReservation.aggregate({
      where: { tenantId, expiresAt: { gte: now } },
      _sum: { reservedBytes: true },
    }),
    tx.supportAttachment.aggregate({
      where: {
        tenantId,
        status: "pending",
        OR: [{ expiresAt: null }, { expiresAt: { gte: now } }],
      },
      _sum: { sizeBytes: true },
    }),
  ]);
  return (agg._sum.reservedBytes ?? 0n) + (pendingSupport._sum.sizeBytes ?? 0n);
}

/**
 * Description: Adjust a single category counter row atomically (clamped at 0).
 * Input: TransactionClient, tenant UUID, category, signed file delta, signed byte delta, timestamp.
 * Output: Nothing.
 * Use case: commitStoredFileInTx and removeTrackedStoredFileInTx.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
async function adjustCategoryCounterInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  category: TenantStorageCategory,
  fileDelta: number,
  byteDelta: bigint,
  now: Date,
): Promise<void> {
  if (fileDelta === 0 && byteDelta === 0n) return;

  await tx.$executeRaw`
    INSERT INTO "tenant_storage_category_usage" (
      "tenant_id", "category", "file_count", "used_bytes", "updated_at"
    )
    VALUES (
      ${tenantId}::uuid,
      ${category}::"tenant_storage_category",
      GREATEST(0, ${fileDelta}::integer),
      GREATEST(0, ${byteDelta}::bigint),
      ${now}
    )
    ON CONFLICT ("tenant_id", "category") DO UPDATE SET
      "file_count" = GREATEST(0, "tenant_storage_category_usage"."file_count" + ${fileDelta}::integer),
      "used_bytes" = GREATEST(0, "tenant_storage_category_usage"."used_bytes" + ${byteDelta}::bigint),
      "updated_at" = ${now}
  `;
}

/**
 * Description: Verify unified tenant storage limit and optionally reserve incoming bytes
 *   before uploading to MinIO AIStor. Correctly accounts for overwrites at the same key.
 * Input: ReserveStorageInput.
 * Output: `{ reservationId, replacedBytes }` (`reservationId` null when `createReservation=false`).
 * Use case: uploadTenantObject, storeProfileImage, support attachments, and future DB backups.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function reserveStorageQuotaForUpload(
  input: ReserveStorageInput,
): Promise<{ reservationId: string | null; replacedBytes: bigint }> {
  if (!UUID_PATTERN.test(input.tenantId)) {
    throw new StorageQuotaExceededError("no_subscription", "Invalid tenant context.");
  }

  const safeBytes         = BigInt(Math.max(0, Math.trunc(input.incomingBytes)));
  const now               = input.now ?? new Date();
  const createReservation = input.createReservation ?? true;

  return getControlDb().$transaction(async (tx) => {
    const activeReserved = await lockTenantAndActiveReservations(tx, input.tenantId, now);

    const sub = await tx.tenantSubscription.findUnique({
      where: { tenantId: input.tenantId },
      include: { tenant: { select: { storageUsedBytes: true } } },
    });

    if (!sub) {
      if (input.allowExpiredSubscription) {
        // Legacy tenant without subscription row during support upload: allow without quota block.
        return { reservationId: null, replacedBytes: 0n };
      }
      throw new StorageQuotaExceededError(
        "no_subscription",
        "No active subscription found for this workspace. Visit Subscription & Billing to activate a plan.",
      );
    }

    const effectiveStatus = resolveEffectiveStatus(sub.status, sub.currentPeriodEnd, now);
    if (!input.allowExpiredSubscription && effectiveStatus !== "active" && effectiveStatus !== "trialing") {
      throw new StorageQuotaExceededError(
        "subscription_inactive",
        `Your subscription is ${effectiveStatus.replace("_", " ")}. Renew or upgrade your plan in Subscription & Billing to upload files.`,
      );
    }

    const existing = await tx.tenantStorageObject.findUnique({
      where: {
        tenantId_bucketName_storageKey: {
          tenantId: input.tenantId,
          bucketName: input.bucketName,
          storageKey: input.storageKey,
        },
      },
      select: { sizeBytes: true },
    });
    const replacedBytes = existing?.sizeBytes ?? 0n;
    const netDeltaBytes = safeBytes > replacedBytes ? safeBytes - replacedBytes : 0n;

    const limits = resolveEffectiveLimits(sub);
    const projectedUsed = sub.tenant.storageUsedBytes + activeReserved + netDeltaBytes;

    if (limits.storageLimitBytes !== null && projectedUsed > limits.storageLimitBytes) {
      throw new StorageQuotaExceededError(
        "quota_exceeded",
        `Storage quota exceeded (${formatStorageBytes(sub.tenant.storageUsedBytes)} of ${limits.storageLimitGb} GB used). Upgrade your plan or delete unused files before uploading.`,
      );
    }

    if (!createReservation || safeBytes === 0n) {
      return { reservationId: null, replacedBytes };
    }

    const reservationId = randomUUID();
    await tx.tenantStorageReservation.create({
      data: {
        id: reservationId,
        tenantId: input.tenantId,
        bucketName: input.bucketName,
        storageKey: input.storageKey,
        source: input.source as TenantStorageSource,
        reservedBytes: netDeltaBytes > 0n ? netDeltaBytes : safeBytes,
        expiresAt: new Date(now.getTime() + RESERVATION_TTL_MS),
      },
    });

    return { reservationId, replacedBytes };
  });
}

/**
 * Description: Release an in-flight storage reservation when an upload or backup fails/aborts.
 * Input: Reservation UUID (or null/undefined).
 * Output: Nothing.
 * Use case: Upload error rollback without touching `storage_used_bytes`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function releaseStorageReservation(reservationId: string | null | undefined): Promise<void> {
  if (!reservationId || !UUID_PATTERN.test(reservationId)) return;
  await getControlDb()
    .tenantStorageReservation.deleteMany({ where: { id: reservationId } })
    .catch(() => undefined);
}

/**
 * Description: Atomically record or replace a successfully stored object inside an existing
 *   control-plane transaction, updating `tenant_storage_objects`, `tenant_storage_category_usage`,
 *   and `tenants.storage_used_bytes` while releasing any in-flight reservation.
 * Input: Control-plane TransactionClient and CommitStoredFileInput.
 * Output: Nothing (throws StorageQuotaExceededError when `enforceQuota=true` and limit is exceeded).
 * Use case: Ticket/message attachment commit, tenant creation/profile update, and backup commit.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function commitStoredFileInTx(
  tx: Prisma.TransactionClient,
  input: CommitStoredFileInput,
): Promise<void> {
  if (!UUID_PATTERN.test(input.tenantId)) return;

  const now       = input.now ?? new Date();
  const safeBytes = BigInt(Math.max(0, Math.trunc(input.sizeBytes)));
  const category  = (
    input.category ??
    classifyStorageCategory({
      source: input.source,
      contentType: input.mimeType,
      originalFilename: input.originalFilename,
      storageKey: input.storageKey,
    })
  ) as TenantStorageCategory;

  const activeReserved = await lockTenantAndActiveReservations(tx, input.tenantId, now);

  let consumedReservationBytes = 0n;
  if (input.reservationId && UUID_PATTERN.test(input.reservationId)) {
    const resRow = await tx.tenantStorageReservation.findUnique({
      where: { id: input.reservationId },
      select: { id: true, reservedBytes: true },
    });
    if (resRow) {
      consumedReservationBytes = resRow.reservedBytes;
      await tx.tenantStorageReservation.delete({ where: { id: resRow.id } });
    }
  }

  const existing = await tx.tenantStorageObject.findUnique({
    where: {
      tenantId_bucketName_storageKey: {
        tenantId: input.tenantId,
        bucketName: input.bucketName,
        storageKey: input.storageKey,
      },
    },
    select: { id: true, category: true, sizeBytes: true },
  });

  const oldBytes    = existing?.sizeBytes ?? 0n;
  const deltaBytes  = safeBytes - oldBytes;

  if (input.enforceQuota && deltaBytes > 0n) {
    const sub = await tx.tenantSubscription.findUnique({
      where: { tenantId: input.tenantId },
      include: { tenant: { select: { storageUsedBytes: true } } },
    });
    if (sub) {
      const effectiveStatus = resolveEffectiveStatus(sub.status, sub.currentPeriodEnd, now);
      if (
        !input.allowExpiredSubscription &&
        effectiveStatus !== "active" &&
        effectiveStatus !== "trialing"
      ) {
        throw new StorageQuotaExceededError(
          "subscription_inactive",
          `Your subscription is ${effectiveStatus.replace("_", " ")}. Renew or upgrade your plan in Subscription & Billing to upload files.`,
        );
      }
      const limits            = resolveEffectiveLimits(sub);
      const otherReserved     = activeReserved > consumedReservationBytes ? activeReserved - consumedReservationBytes : 0n;
      const projectedTotal    = sub.tenant.storageUsedBytes + otherReserved + deltaBytes;
      if (limits.storageLimitBytes !== null && projectedTotal > limits.storageLimitBytes) {
        throw new StorageQuotaExceededError(
          "quota_exceeded",
          `Storage quota exceeded (${formatStorageBytes(sub.tenant.storageUsedBytes)} of ${limits.storageLimitGb} GB used). Upgrade your plan or delete unused files before uploading.`,
        );
      }
    }
  }

  if (existing) {
    await tx.tenantStorageObject.update({
      where: { id: existing.id },
      data: {
        category,
        source: input.source as TenantStorageSource,
        sizeBytes: safeBytes,
        mimeType: input.mimeType ?? null,
        originalFilename: input.originalFilename ?? null,
        etag: input.etag ?? null,
      },
    });

    if (existing.category === category) {
      await adjustCategoryCounterInTx(tx, input.tenantId, category, 0, deltaBytes, now);
    } else {
      await adjustCategoryCounterInTx(tx, input.tenantId, existing.category, -1, -oldBytes, now);
      await adjustCategoryCounterInTx(tx, input.tenantId, category, 1, safeBytes, now);
    }
  } else {
    await tx.tenantStorageObject.create({
      data: {
        id: randomUUID(),
        tenantId: input.tenantId,
        bucketName: input.bucketName,
        storageKey: input.storageKey,
        category,
        source: input.source as TenantStorageSource,
        sizeBytes: safeBytes,
        mimeType: input.mimeType ?? null,
        originalFilename: input.originalFilename ?? null,
        etag: input.etag ?? null,
      },
    });
    await adjustCategoryCounterInTx(tx, input.tenantId, category, 1, safeBytes, now);
  }

  if (deltaBytes !== 0n) {
    await tx.$executeRaw`
      UPDATE "tenants"
      SET "storage_used_bytes" = GREATEST(0, "storage_used_bytes" + ${deltaBytes}::bigint)
      WHERE "id" = ${input.tenantId}::uuid
    `;
  }
}

/**
 * Description: Standalone transaction wrapper around `commitStoredFileInTx`.
 * Input: CommitStoredFileInput.
 * Output: Nothing.
 * Use case: Completing object uploads outside an existing transaction.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function commitStoredFile(input: CommitStoredFileInput): Promise<void> {
  await getControlDb().$transaction((tx) => commitStoredFileInTx(tx, input));
}

/**
 * Description: Atomically remove a permanently deleted object from the storage ledger
 *   and subtract its exact byte size from category and tenant totals inside a transaction.
 * Input: TransactionClient and RemoveStoredFileInput.
 * Output: Nothing.
 * Use case: Permanent file deletion, profile image replacement/removal, and backup pruning.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function removeTrackedStoredFileInTx(
  tx: Prisma.TransactionClient,
  input: RemoveStoredFileInput,
): Promise<void> {
  if (!UUID_PATTERN.test(input.tenantId)) return;
  const now = new Date();

  await tx.$queryRaw`SELECT "id" FROM "tenants" WHERE "id" = ${input.tenantId}::uuid FOR UPDATE`;

  const existing = await tx.tenantStorageObject.findUnique({
    where: {
      tenantId_bucketName_storageKey: {
        tenantId: input.tenantId,
        bucketName: input.bucketName,
        storageKey: input.storageKey,
      },
    },
    select: { id: true, category: true, sizeBytes: true },
  });

  if (existing) {
    await tx.tenantStorageObject.delete({ where: { id: existing.id } });
    await adjustCategoryCounterInTx(
      tx,
      input.tenantId,
      existing.category,
      -1,
      -existing.sizeBytes,
      now,
    );
    if (existing.sizeBytes > 0n) {
      await tx.$executeRaw`
        UPDATE "tenants"
        SET "storage_used_bytes" = GREATEST(0, "storage_used_bytes" - ${existing.sizeBytes}::bigint)
        WHERE "id" = ${input.tenantId}::uuid
      `;
    }
    return;
  }

  const fallback = BigInt(Math.max(0, Math.trunc(input.fallbackSizeBytes ?? 0)));
  if (fallback > 0n) {
    await tx.$executeRaw`
      UPDATE "tenants"
      SET "storage_used_bytes" = GREATEST(0, "storage_used_bytes" - ${fallback}::bigint)
      WHERE "id" = ${input.tenantId}::uuid
    `;
  }
}

/**
 * Description: Standalone transaction wrapper around `removeTrackedStoredFileInTx`.
 * Input: RemoveStoredFileInput.
 * Output: Nothing.
 * Use case: Deleting tenant objects or backups outside an existing transaction.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function removeTrackedStoredFile(input: RemoveStoredFileInput): Promise<void> {
  await getControlDb().$transaction((tx) => removeTrackedStoredFileInTx(tx, input));
}

// ---------------------------------------------------------------------------
// Future Database Backup Integration API (unified allocation & tracking)

/**
 * Description: Reserve storage under the tenant's unified allocation before generating/uploading
 *   a tenant database backup.
 * Input: Tenant UUID, backup storage key (e.g. `tenants/<id>/backups/<name>.sql.zst`),
 *   estimated size in bytes, and optional target bucket (`md-backups` by default).
 * Output: `{ reservationId }` or throws StorageQuotaExceededError when blocked.
 * Use case: Future database backup worker before creating a backup archive.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function reserveDatabaseBackupStorage(input: {
  tenantId: string;
  storageKey: string;
  estimatedBytes: number;
  bucketName?: string;
}): Promise<{ reservationId: string | null }> {
  const { reservationId } = await reserveStorageQuotaForUpload({
    tenantId: input.tenantId,
    bucketName: input.bucketName ?? "md-backups",
    storageKey: input.storageKey,
    incomingBytes: input.estimatedBytes,
    source: "database_backup",
    allowExpiredSubscription: false,
    createReservation: true,
  });
  return { reservationId };
}

/**
 * Description: Register a successfully stored database backup against the tenant's unified
 *   storage allocation under the `database_backups` analytics category.
 * Input: Tenant UUID, bucketName (default `md-backups`), storageKey, actual sizeBytes,
 *   optional filename/mimeType/etag/reservationId.
 * Output: Nothing.
 * Use case: Future database backup worker immediately after backup archive upload succeeds.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function commitDatabaseBackupStorage(input: {
  tenantId: string;
  bucketName?: string;
  storageKey: string;
  sizeBytes: number;
  originalFilename?: string | null;
  mimeType?: string | null;
  etag?: string | null;
  reservationId?: string | null;
}): Promise<void> {
  await commitStoredFile({
    tenantId: input.tenantId,
    bucketName: input.bucketName ?? "md-backups",
    storageKey: input.storageKey,
    sizeBytes: input.sizeBytes,
    source: "database_backup",
    category: "database_backups",
    mimeType: input.mimeType ?? "application/zstd",
    originalFilename: input.originalFilename ?? null,
    etag: input.etag ?? null,
    reservationId: input.reservationId ?? null,
    enforceQuota: true,
    allowExpiredSubscription: false,
  });
}

/**
 * Description: Release storage when a database backup is permanently deleted.
 * Input: Tenant UUID, bucketName (default `md-backups`), and storageKey.
 * Output: Nothing.
 * Use case: Future database backup retention/pruning cleanup.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function releaseDatabaseBackupStorage(input: {
  tenantId: string;
  bucketName?: string;
  storageKey: string;
}): Promise<void> {
  await removeTrackedStoredFile({
    tenantId: input.tenantId,
    bucketName: input.bucketName ?? "md-backups",
    storageKey: input.storageKey,
  });
}

// ---------------------------------------------------------------------------
// Analytics Queries (O(1) pre-aggregated read, zero MinIO scanning on load)

/**
 * Description: Load a tenant's unified storage overview and category-wise breakdown from
 *   pre-aggregated control-plane tables (O(1), never scans MinIO buckets on page open).
 * Input: Tenant UUID.
 * Output: TenantStorageAnalyticsSnapshot, or null when tenant does not exist.
 * Use case: Platform Owner Tenant Detail Page -> Storage Usage & Analytics section.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function getTenantStorageAnalytics(
  tenantId: string,
): Promise<TenantStorageAnalyticsSnapshot | null> {
  if (!UUID_PATTERN.test(tenantId)) return null;

  const db = getControlDb();
  const [tenant, sub, categoryRows] = await Promise.all([
    db.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        storageUsedBytes: true,
        storageReconciledAt: true,
      },
    }),
    db.tenantSubscription.findUnique({
      where: { tenantId },
      select: {
        storageLimitGbSnapshot: true,
        maxSubTenantsSnapshot: true,
        maxCustomersSnapshot: true,
        storageLimitGbOverride: true,
        overrideStorageUnlimited: true,
        maxSubTenantsOverride: true,
        overrideSubTenantsUnlimited: true,
        maxCustomersOverride: true,
        overrideCustomersUnlimited: true,
      },
    }),
    db.tenantStorageCategoryUsage.findMany({
      where: { tenantId },
      select: { category: true, fileCount: true, usedBytes: true },
    }),
  ]);

  if (!tenant) return null;

  const byCategory = new Map<StorageCategoryKey, { fileCount: number; usedBytes: bigint }>();
  for (const row of categoryRows) {
    byCategory.set(row.category as StorageCategoryKey, {
      fileCount: row.fileCount,
      usedBytes: row.usedBytes,
    });
  }

  let uploadedFilesBytes   = 0n;
  let uploadedFilesCount   = 0;
  let databaseBackupsBytes = 0n;
  let databaseBackupsCount = 0;

  for (const cat of UPLOADED_FILE_CATEGORIES) {
    const entry = byCategory.get(cat);
    if (entry) {
      uploadedFilesBytes += entry.usedBytes;
      uploadedFilesCount += entry.fileCount;
    }
  }
  for (const cat of DATABASE_BACKUP_CATEGORIES) {
    const entry = byCategory.get(cat);
    if (entry) {
      databaseBackupsBytes += entry.usedBytes;
      databaseBackupsCount += entry.fileCount;
    }
  }

  // Keep totalUsedBytes synchronized with `tenants.storage_used_bytes`; if category rows exist
  // and diverge slightly from pre-migration scalar bytes, use `tenants.storage_used_bytes` as
  // the authoritative total (and reconciliation repairs any legacy drift).
  const categorySumBytes = uploadedFilesBytes + databaseBackupsBytes;
  const totalUsedBytes   =
    tenant.storageUsedBytes > categorySumBytes ? tenant.storageUsedBytes : categorySumBytes;

  const limits         = sub ? resolveEffectiveLimits(sub) : null;
  const allocatedGb    = limits ? limits.storageLimitGb : null;
  const allocatedBytes = limits ? limits.storageLimitBytes : null;
  const isUnlimited    = sub !== null && allocatedBytes === null;

  const availableBytes =
    allocatedBytes === null
      ? null
      : allocatedBytes > totalUsedBytes
        ? allocatedBytes - totalUsedBytes
        : 0n;

  const overLimitBytes =
    allocatedBytes !== null && totalUsedBytes > allocatedBytes
      ? totalUsedBytes - allocatedBytes
      : 0n;

  const usagePercentage = computeStoragePercentage(totalUsedBytes, allocatedBytes);

  const categories: CategoryStorageBreakdown[] = ALL_STORAGE_CATEGORIES.map((key) => {
    const meta  = STORAGE_CATEGORY_META[key];
    const entry = byCategory.get(key) ?? { fileCount: 0, usedBytes: 0n };
    return {
      category: key,
      label: meta.label,
      group: meta.group,
      description: meta.description,
      fileCount: entry.fileCount,
      usedBytes: entry.usedBytes.toString(),
      percentageOfAllocated: computeStoragePercentage(entry.usedBytes, allocatedBytes),
      percentageOfUsed:
        totalUsedBytes > 0n
          ? computeStoragePercentage(entry.usedBytes, totalUsedBytes) ?? 0
          : 0,
    };
  });

  return {
    tenantId,
    hasSubscription: sub !== null,
    isUnlimited,
    allocatedGb,
    allocatedBytes: allocatedBytes !== null ? allocatedBytes.toString() : null,
    totalUsedBytes: totalUsedBytes.toString(),
    uploadedFilesBytes: uploadedFilesBytes.toString(),
    uploadedFilesCount,
    databaseBackupsBytes: databaseBackupsBytes.toString(),
    databaseBackupsCount,
    availableBytes: availableBytes !== null ? availableBytes.toString() : null,
    overLimitBytes: overLimitBytes.toString(),
    overLimit: overLimitBytes > 0n,
    usagePercentage,
    reconciledAt: tenant.storageReconciledAt ? tenant.storageReconciledAt.toISOString() : null,
    categories,
  };
}

/**
 * Description: List tracked storage objects for a tenant (filtered by category or group)
 *   to support Count Transparency details popups on the Tenant Detail Page.
 * Input: Tenant UUID, filter (`all`, `uploaded_files`, `database_backups`, or a StorageCategoryKey),
 *   and optional max rows limit (default 50).
 * Output: Array of TrackedStorageObjectSummary ordered newest first.
 * Use case: Platform Owner clicking file counts on /platform/tenants/[id].
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function listTenantStorageObjects(
  tenantId: string,
  filter: "all" | "other" | StorageCategoryGroup | StorageCategoryKey = "all",
  limit = 50,
): Promise<TrackedStorageObjectSummary[]> {
  if (!UUID_PATTERN.test(tenantId)) return [];

  const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit)));
  const categoryFilter: Prisma.TenantStorageObjectWhereInput =
    filter === "all"
      ? {}
      : filter === "uploaded_files"
        ? { category: { in: [...UPLOADED_FILE_CATEGORIES] } }
        : filter === "other"
          ? { category: { in: ["other_files", "database_backups"] } }
          : filter === "database_backups"
            ? { category: "database_backups" }
            : { category: filter };

  const rows = await getControlDb().tenantStorageObject.findMany({
    where: { tenantId, ...categoryFilter },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: safeLimit,
    select: {
      id: true,
      bucketName: true,
      storageKey: true,
      category: true,
      source: true,
      sizeBytes: true,
      mimeType: true,
      originalFilename: true,
      createdAt: true,
    },
  });

  return rows.map((row) => ({
    id: row.id,
    bucketName: row.bucketName,
    storageKey: row.storageKey,
    category: row.category as StorageCategoryKey,
    source: row.source as StorageSourceKey,
    sizeBytes: row.sizeBytes.toString(),
    mimeType: row.mimeType,
    originalFilename: row.originalFilename,
    createdAt: row.createdAt.toISOString(),
  }));
}

/**
 * Description: Check whether a tenant currently has a provisioned, ready MinIO storage bucket.
 * Input: Tenant UUID.
 * Output: Boolean indicating a ready bucket exists in `tenant_buckets`.
 * Use case: Tenant Dashboard storage allocation widget status check (never exposes bucket name/keys).
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export async function hasTenantReadyStorageBucket(tenantId: string): Promise<boolean> {
  if (!UUID_PATTERN.test(tenantId)) return false;
  const ready = await getControlDb().tenantBucket.findFirst({
    where: { tenantId, status: "ready" },
    select: { id: true },
  });
  return ready !== null;
}

// ---------------------------------------------------------------------------
// Reconciliation (repairs drift & discovers objects in manually assigned buckets)

async function listAllObjectsInBucket(
  bucketName: string,
  credentials: { endpoint: string; accessKey: string; secretKey: string },
  prefix?: string,
): Promise<RemoteObjectSummary[]> {
  const all: RemoteObjectSummary[] = [];
  let continuationToken: string | undefined;
  do {
    const page = await listRemoteObjects(
      bucketName,
      { prefix, maxKeys: 1000, continuationToken },
      credentials,
    );
    all.push(...page.objects);
    continuationToken = page.isTruncated ? (page.nextContinuationToken ?? undefined) : undefined;
  } while (continuationToken);
  return all;
}

/**
 * Description: Reconcile a tenant's tracked storage ledger, per-category counters, and
 *   `tenants.storage_used_bytes` against actual stored objects in MinIO AIStor (tenant bucket,
 *   attached support objects, and database backups under `tenants/<id>/` in `md-backups`).
 * Input: Audit actor info and tenant UUID.
 * Output: Reconciled byte total and object count, or actionable error if unavailable/suspended.
 * Use case: Manual reconciliation action and periodic background drift repair.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function reconcileTenantStorageLedger(
  actor: Pick<AuditEntry, "actorType" | "actorId">,
  tenantId: string,
): Promise<{ ok: true; totalBytes: string; objectCount: number } | { ok: false; error: string }> {
  if (!UUID_PATTERN.test(tenantId)) return { ok: false, error: "Invalid tenant ID." };

  const db     = getControlDb();
  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: {
      id: true,
      status: true,
      profileImageKey: true,
      buckets: {
        where: { status: "ready" },
        take: 1,
        select: { bucketName: true, accessKey: true, secretRef: true },
      },
    },
  });
  if (!tenant) return { ok: false, error: "Tenant was not found." };

  const bucket = tenant.buckets[0] ?? null;
  if (!bucket) {
    return { ok: false, error: "No ready storage bucket is assigned to this tenant." };
  }
  if (tenant.status === "suspended") {
    return {
      ok: false,
      error: "Storage reconciliation is unavailable while the tenant is suspended (storage IAM identity is disabled).",
    };
  }

  const secretKey   = await readSecret(bucket.secretRef, "tenant_storage_secret");
  const credentials = getTenantStorageCredentials(bucket.accessKey, secretKey);

  // Step 1: List actual objects currently stored in the tenant's bucket and load existing metadata.
  const [bucketObjects, existingLedger, supportRows] = await Promise.all([
    listAllObjectsInBucket(bucket.bucketName, credentials),
    db.tenantStorageObject.findMany({
      where: { tenantId },
      select: {
        id: true,
        bucketName: true,
        storageKey: true,
        category: true,
        source: true,
        sizeBytes: true,
        mimeType: true,
        originalFilename: true,
        etag: true,
      },
    }),
    db.supportAttachment.findMany({
      where: { tenantId },
      select: {
        bucketName: true,
        storageKey: true,
        status: true,
        sizeBytes: true,
        mimeType: true,
        originalFilename: true,
      },
    }),
  ]);

  const supportByKey = new Map(
    supportRows.map((row) => [`${row.bucketName}:${row.storageKey}`, row]),
  );
  const existingByKey = new Map(
    existingLedger.map((row) => [`${row.bucketName}:${row.storageKey}`, row]),
  );

  // Step 2: Optionally scan `md-backups` for `tenants/<id>/` when backup credentials are present.
  let backupObjects: RemoteObjectSummary[] | null = null;
  const backupCtx = getBackupStorageContext();
  if (backupCtx) {
    try {
      backupObjects = await listAllObjectsInBucket(
        backupCtx.bucketName,
        backupCtx.credentials,
        `tenants/${tenantId}/`,
      );
    } catch {
      backupObjects = null;
    }
  }

  // Step 3: Build authoritative target object list for this tenant.
  type DesiredObject = {
    bucketName: string;
    storageKey: string;
    category: TenantStorageCategory;
    source: TenantStorageSource;
    sizeBytes: bigint;
    mimeType: string | null;
    originalFilename: string | null;
    etag: string | null;
  };
  const desired = new Map<string, DesiredObject>();

  // 3a: Objects inside the tenant's bucket (excluding temporary `pending` support attachments).
  for (const obj of bucketObjects) {
    const composite = `${bucket.bucketName}:${obj.key}`;
    const support   = supportByKey.get(composite);
    if (support && support.status === "pending") {
      // Temporary unsubmitted support attachments must never be counted.
      continue;
    }
    // Also skip orphan pending support paths even if support row was cleaned/missing.
    if (!support && obj.key.startsWith(`support/${tenantId}/pending/`)) {
      continue;
    }

    const prev       = existingByKey.get(composite);
    const sizeBytes  = BigInt(Math.max(0, Math.trunc(obj.size)));
    const isProfile  = tenant.profileImageKey !== null && obj.key === tenant.profileImageKey;
    const source: TenantStorageSource = support
      ? "support_attachment"
      : isProfile
        ? "profile_image"
        : prev?.source ?? "uploaded_file";

    const mimeType         = support?.mimeType ?? prev?.mimeType ?? null;
    const originalFilename = support?.originalFilename ?? prev?.originalFilename ?? null;
    const category = (
      prev?.category ??
      classifyStorageCategory({
        source: source as StorageSourceKey,
        contentType: mimeType,
        originalFilename,
        storageKey: obj.key,
      })
    ) as TenantStorageCategory;

    desired.set(composite, {
      bucketName: bucket.bucketName,
      storageKey: obj.key,
      category,
      source,
      sizeBytes,
      mimeType,
      originalFilename,
      etag: obj.etag ?? prev?.etag ?? null,
    });
  }

  // 3b: Attached support attachments stored in `md-platform` fallback (for tenants that had no bucket at upload time).
  for (const support of supportRows) {
    if (support.status !== "attached" || support.bucketName === bucket.bucketName) continue;
    const composite = `${support.bucketName}:${support.storageKey}`;
    const category  = classifyStorageCategory({
      source: "support_attachment",
      contentType: support.mimeType,
      originalFilename: support.originalFilename,
      storageKey: support.storageKey,
    }) as TenantStorageCategory;
    desired.set(composite, {
      bucketName: support.bucketName,
      storageKey: support.storageKey,
      category,
      source: "support_attachment",
      sizeBytes: support.sizeBytes,
      mimeType: support.mimeType,
      originalFilename: support.originalFilename,
      etag: null,
    });
  }

  // 3c: Database backups (`md-backups` or preserved `database_backup` rows if backup S3 listing unavailable).
  if (backupObjects !== null && backupCtx) {
    for (const obj of backupObjects) {
      const composite = `${backupCtx.bucketName}:${obj.key}`;
      const prev      = existingByKey.get(composite);
      desired.set(composite, {
        bucketName: backupCtx.bucketName,
        storageKey: obj.key,
        category: "database_backups",
        source: "database_backup",
        sizeBytes: BigInt(Math.max(0, Math.trunc(obj.size))),
        mimeType: prev?.mimeType ?? "application/zstd",
        originalFilename: prev?.originalFilename ?? obj.key.split("/").pop() ?? null,
        etag: obj.etag ?? prev?.etag ?? null,
      });
    }
  } else {
    // Preserve already-committed database backup rows in other buckets (e.g. when md-backups creds aren't reachable).
    for (const prev of existingLedger) {
      if (prev.source !== "database_backup") continue;
      if (prev.bucketName === bucket.bucketName) continue;
      desired.set(`${prev.bucketName}:${prev.storageKey}`, {
        bucketName: prev.bucketName,
        storageKey: prev.storageKey,
        category: "database_backups",
        source: "database_backup",
        sizeBytes: prev.sizeBytes,
        mimeType: prev.mimeType,
        originalFilename: prev.originalFilename,
        etag: prev.etag,
      });
    }
  }

  // Compute totals and per-category aggregates.
  let totalBytes  = 0n;
  let objectCount = 0;
  const categoryTotals = new Map<TenantStorageCategory, { count: number; bytes: bigint }>();
  for (const cat of ALL_STORAGE_CATEGORIES) {
    categoryTotals.set(cat as TenantStorageCategory, { count: 0, bytes: 0n });
  }
  for (const item of desired.values()) {
    totalBytes += item.sizeBytes;
    objectCount += 1;
    const acc = categoryTotals.get(item.category)!;
    acc.count += 1;
    acc.bytes += item.sizeBytes;
  }

  // Step 4: Replace ledger & category usage atomically inside one FOR UPDATE transaction.
  const now = new Date();
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "tenants" WHERE "id" = ${tenantId}::uuid FOR UPDATE`;

    // Delete stale reservations and rebuild ledger cleanly from reconciled state.
    await tx.tenantStorageReservation.deleteMany({
      where: { tenantId, expiresAt: { lt: now } },
    });
    await tx.tenantStorageObject.deleteMany({ where: { tenantId } });

    const items = [...desired.values()];
    if (items.length > 0) {
      await tx.tenantStorageObject.createMany({
        data: items.map((item) => ({
          id: randomUUID(),
          tenantId,
          bucketName: item.bucketName,
          storageKey: item.storageKey,
          category: item.category,
          source: item.source,
          sizeBytes: item.sizeBytes,
          mimeType: item.mimeType,
          originalFilename: item.originalFilename,
          etag: item.etag,
        })),
      });
    }

    await tx.tenantStorageCategoryUsage.deleteMany({ where: { tenantId } });
    await tx.tenantStorageCategoryUsage.createMany({
      data: [...categoryTotals.entries()].map(([category, acc]) => ({
        tenantId,
        category,
        fileCount: acc.count,
        usedBytes: acc.bytes,
        updatedAt: now,
      })),
    });

    await tx.tenant.update({
      where: { id: tenantId },
      data: { storageUsedBytes: totalBytes, storageReconciledAt: now },
    });

    await recordAudit(tx, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      tenantId,
      action: "storage.reconciled",
      targetType: "tenant",
      targetId: tenantId,
      metadata: { totalBytes: totalBytes.toString(), objectCount },
    });
  });

  return { ok: true, totalBytes: totalBytes.toString(), objectCount };
}

/**
 * Description: Periodic background reconciliation sweep that repairs storage drift and cleans
 *   expired upload reservations for active bucketed tenants without slowing down page requests.
 * Input: None.
 * Output: Number of tenants reconciled.
 * Use case: Called periodically from `startRuntimeServices()` in `src/lib/startup.ts`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function runBackgroundStorageReconciliation(): Promise<number> {
  const db  = getControlDb();
  const now = new Date();
  const staleBefore = new Date(now.getTime() - RECONCILE_STALE_WINDOW_MS);

  // Clean up globally expired reservations first.
  await db.tenantStorageReservation.deleteMany({
    where: { expiresAt: { lt: now } },
  }).catch(() => undefined);

  const candidates = await db.tenant.findMany({
    where: {
      status: "active",
      buckets: { some: { status: "ready" } },
      OR: [
        { storageReconciledAt: null },
        { storageReconciledAt: { lt: staleBefore } },
      ],
    },
    orderBy: [{ storageReconciledAt: "asc" }, { createdAt: "asc" }],
    take: RECONCILE_SWEEP_BATCH_SIZE,
    select: { id: true },
  });

  let reconciled = 0;
  for (const tenant of candidates) {
    try {
      const res = await reconcileTenantStorageLedger(
        { actorType: "system", actorId: null },
        tenant.id,
      );
      if (res.ok) reconciled += 1;
    } catch (error) {
      console.error(
        `[storage] background reconciliation failed for ${tenant.id}: ${sanitizeLogMessage(
          error instanceof Error ? error.message : String(error),
        )}`,
      );
    }
  }
  return reconciled;
}
