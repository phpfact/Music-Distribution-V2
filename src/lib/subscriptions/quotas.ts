import "server-only";
import type { Prisma as TenantPrisma, PrismaClient as TenantPrismaClient } from "@/generated/prisma/tenant/client";
import type { SubscriptionStatus } from "@/generated/prisma/control/client";
import { recordAudit, type AuditEntry } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { openTenantDatabase } from "@/lib/workspace/context";
import { readSecret } from "@/lib/secrets";
import { getTenantStorageCredentials, listRemoteObjects } from "@/lib/storage/s3-client";
import { UUID_PATTERN } from "@/lib/uuid";
import { formatStorageBytes } from "./date-math";
import { resolveEffectiveLimits, resolveEffectiveStatus } from "./subscriptions";

type TenantQueryClient = TenantPrisma.TransactionClient | TenantPrismaClient;

export type QuotaCheckResult =
  | { ok: true }
  | { ok: false; code: "no_subscription" | "subscription_inactive" | "quota_exceeded"; error: string };

export type TenantQuotaUsageSnapshot = {
  effectiveStatus: SubscriptionStatus | "none";
  isUsable: boolean;
  storage: {
    usedBytes: string;
    limitGb: number | null;
    limitBytes: string | null;
    overLimit: boolean;
  };
  subTenants: {
    used: number;
    limit: number | null;
    overLimit: boolean;
  };
  customers: {
    used: number;
    limit: number | null;
    overLimit: boolean;
  };
};

export class StorageQuotaExceededError extends Error {
  constructor(
    readonly code: "no_subscription" | "subscription_inactive" | "quota_exceeded",
    message: string,
  ) {
    super(message);
    this.name = "StorageQuotaExceededError";
  }
}

/**
 * Description: Count all non-primary tenant staff accounts (active and disabled).
 *   The primary owner account (isPrimary = true) is excluded from the sub-tenant quota.
 * Input: Tenant database client or transaction.
 * Output: Integer count of sub-tenants.
 * Use case: Sub-tenant quota enforcement and usage meters.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function countTenantSubTenants(db: TenantQueryClient): Promise<number> {
  return db.user.count({
    where: { customerId: null, isPrimary: false },
  });
}

/**
 * Description: Count all main customer accounts (active and suspended).
 *   Sub-customers (parentId != null) are not counted against maxCustomers.
 * Input: Tenant database client or transaction.
 * Output: Integer count of main customers.
 * Use case: Customer quota enforcement and usage meters.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function countTenantCustomers(db: TenantQueryClient): Promise<number> {
  return db.customer.count({
    where: { parentId: null },
  });
}

async function loadEntitlement(tenantId: string, now: Date = new Date()) {
  if (!UUID_PATTERN.test(tenantId)) return null;
  const sub = await getControlDb().tenantSubscription.findUnique({
    where: { tenantId },
    include: { tenant: { select: { storageUsedBytes: true } } },
  });
  if (!sub) return null;

  const effectiveStatus = resolveEffectiveStatus(sub.status, sub.currentPeriodEnd, now);
  const isUsable = effectiveStatus === "active" || effectiveStatus === "trialing";
  const limits = resolveEffectiveLimits(sub);
  return {
    sub,
    effectiveStatus,
    isUsable,
    limits,
    storageUsedBytes: sub.tenant.storageUsedBytes,
  };
}

/**
 * Description: Return current resource usage vs effective limits for a tenant.
 * Input: Tenant UUID and optional TenantDb (resolved automatically if omitted).
 * Output: TenantQuotaUsageSnapshot for UI meters and admin diagnostics.
 * Use case: Tenant Subscription & Usage view and Platform Admin Console.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function getTenantQuotaUsage(
  tenantId: string,
  tenantDb?: TenantPrismaClient,
): Promise<TenantQuotaUsageSnapshot> {
  const db = tenantDb ?? (await openTenantDatabase(tenantId));
  const [entitlement, subTenantsUsed, customersUsed] = await Promise.all([
    loadEntitlement(tenantId),
    countTenantSubTenants(db),
    countTenantCustomers(db),
  ]);

  if (!entitlement) {
    return {
      effectiveStatus: "none",
      isUsable: false,
      storage: { usedBytes: "0", limitGb: 0, limitBytes: "0", overLimit: false },
      subTenants: { used: subTenantsUsed, limit: 0, overLimit: subTenantsUsed > 0 },
      customers: { used: customersUsed, limit: 0, overLimit: customersUsed > 0 },
    };
  }

  const { effectiveStatus, isUsable, limits, storageUsedBytes } = entitlement;
  const storageOver =
    limits.storageLimitBytes !== null && storageUsedBytes > limits.storageLimitBytes;
  const subTenantsOver =
    limits.maxSubTenants !== null && subTenantsUsed > limits.maxSubTenants;
  const customersOver =
    limits.maxCustomers !== null && customersUsed > limits.maxCustomers;

  return {
    effectiveStatus,
    isUsable,
    storage: {
      usedBytes: storageUsedBytes.toString(),
      limitGb: limits.storageLimitGb,
      limitBytes: limits.storageLimitBytes !== null ? limits.storageLimitBytes.toString() : null,
      overLimit: storageOver,
    },
    subTenants: {
      used: subTenantsUsed,
      limit: limits.maxSubTenants,
      overLimit: subTenantsOver,
    },
    customers: {
      used: customersUsed,
      limit: limits.maxCustomers,
      overLimit: customersOver,
    },
  };
}

/**
 * Description: Atomically verify inside a tenant DB transaction that the tenant's
 *   subscription is active/trialing and sub-tenant count is strictly below limit.
 *   Uses a transaction-scoped PostgreSQL advisory lock to prevent concurrent races.
 * Input: Tenant TransactionClient and tenant UUID.
 * Output: QuotaCheckResult with human-friendly actionable error message when blocked.
 * Use case: Sub-tenant creation (src/lib/authz/sub-user-service.ts).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function assertCanCreateSubTenant(
  tenantTx: TenantPrisma.TransactionClient,
  tenantId: string,
  now: Date = new Date(),
): Promise<QuotaCheckResult> {
  const lockKey = `quota:sub_tenants:${tenantId}`;
  await tenantTx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

  const entitlement = await loadEntitlement(tenantId, now);
  if (!entitlement) {
    return {
      ok: false,
      code: "no_subscription",
      error: "No active subscription found for this workspace. Visit Subscription & Billing to activate a plan.",
    };
  }
  if (!entitlement.isUsable) {
    return {
      ok: false,
      code: "subscription_inactive",
      error: `Your subscription is ${entitlement.effectiveStatus.replace("_", " ")}. Renew or upgrade your plan in Subscription & Billing to add sub-tenants.`,
    };
  }

  const limit = entitlement.limits.maxSubTenants;
  if (limit === null) return { ok: true };

  const used = await countTenantSubTenants(tenantTx);
  if (used >= limit) {
    return {
      ok: false,
      code: "quota_exceeded",
      error: `Sub-tenant limit reached (${used} of ${limit} used). Upgrade your plan in Subscription & Billing or remove unused sub-tenants to add more.`,
    };
  }

  return { ok: true };
}

/**
 * Description: Atomically verify inside a tenant DB transaction that the tenant's
 *   subscription is active/trialing and main customer count is strictly below limit.
 *   Uses a transaction-scoped PostgreSQL advisory lock to prevent concurrent races.
 * Input: Tenant TransactionClient and tenant UUID.
 * Output: QuotaCheckResult with human-friendly actionable error message when blocked.
 * Use case: Customer creation and customer registration approval.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function assertCanCreateCustomer(
  tenantTx: TenantPrisma.TransactionClient,
  tenantId: string,
  now: Date = new Date(),
): Promise<QuotaCheckResult> {
  const lockKey = `quota:customers:${tenantId}`;
  await tenantTx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

  const entitlement = await loadEntitlement(tenantId, now);
  if (!entitlement) {
    return {
      ok: false,
      code: "no_subscription",
      error: "No active subscription found for this workspace. Visit Subscription & Billing to activate a plan.",
    };
  }
  if (!entitlement.isUsable) {
    return {
      ok: false,
      code: "subscription_inactive",
      error: `Your subscription is ${entitlement.effectiveStatus.replace("_", " ")}. Renew or upgrade your plan in Subscription & Billing to add customers.`,
    };
  }

  const limit = entitlement.limits.maxCustomers;
  if (limit === null) return { ok: true };

  const used = await countTenantCustomers(tenantTx);
  if (used >= limit) {
    return {
      ok: false,
      code: "quota_exceeded",
      error: `Customer limit reached (${used} of ${limit} used). Upgrade your plan in Subscription & Billing or remove unused customers to add more.`,
    };
  }

  return { ok: true };
}

/**
 * Description: Atomically reserve incoming upload bytes against the tenant's storage
 *   quota by locking the tenant row and incrementing storage_used_bytes.
 * Input: Tenant UUID, incoming file byte length, and optional reference Date.
 * Output: Nothing on success; throws StorageQuotaExceededError when blocked.
 * Use case: uploadTenantObject before writing to S3/MinIO.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function reserveTenantStorageBytes(
  tenantId: string,
  incomingBytes: number,
  now: Date = new Date(),
): Promise<void> {
  if (!UUID_PATTERN.test(tenantId)) {
    throw new StorageQuotaExceededError("no_subscription", "Invalid tenant context.");
  }
  const safeBytes = Math.max(0, Math.trunc(incomingBytes));

  await getControlDb().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "tenants" WHERE "id" = ${tenantId}::uuid FOR UPDATE`;

    const sub = await tx.tenantSubscription.findUnique({
      where: { tenantId },
      include: { tenant: { select: { storageUsedBytes: true } } },
    });
    if (!sub) {
      throw new StorageQuotaExceededError(
        "no_subscription",
        "No active subscription found for this workspace. Visit Subscription & Billing to activate a plan.",
      );
    }

    const effectiveStatus = resolveEffectiveStatus(sub.status, sub.currentPeriodEnd, now);
    if (effectiveStatus !== "active" && effectiveStatus !== "trialing") {
      throw new StorageQuotaExceededError(
        "subscription_inactive",
        `Your subscription is ${effectiveStatus.replace("_", " ")}. Renew or upgrade your plan in Subscription & Billing to upload files.`,
      );
    }

    const limits = resolveEffectiveLimits(sub);
    if (
      limits.storageLimitBytes !== null &&
      sub.tenant.storageUsedBytes + BigInt(safeBytes) > limits.storageLimitBytes
    ) {
      throw new StorageQuotaExceededError(
        "quota_exceeded",
        `Storage quota exceeded (${formatStorageBytes(sub.tenant.storageUsedBytes)} of ${limits.storageLimitGb} GB used). Upgrade your plan or delete unused files before uploading.`,
      );
    }

    if (safeBytes > 0) {
      await tx.tenant.update({
        where: { id: tenantId },
        data: { storageUsedBytes: { increment: BigInt(safeBytes) } },
      });
    }
  });
}

/**
 * Description: Atomically decrement tracked storage usage (clamped at 0) after a
 *   failed upload rollback or successful object deletion.
 * Input: Tenant UUID and byte count to subtract.
 * Output: Nothing.
 * Use case: uploadTenantObject rollback on S3 failure and deleteTenantObject.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function decrementTenantStorageBytes(
  tenantId: string,
  bytes: number,
): Promise<void> {
  if (!UUID_PATTERN.test(tenantId)) return;
  const safeBytes = Math.max(0, Math.trunc(bytes));
  if (safeBytes === 0) return;

  await getControlDb().$executeRaw`
    UPDATE "tenants"
    SET "storage_used_bytes" = GREATEST(0, "storage_used_bytes" - ${BigInt(safeBytes)}::bigint)
    WHERE "id" = ${tenantId}::uuid
  `;
}

/**
 * Description: Reconcile a tenant's tracked storage_used_bytes counter against the
 *   actual objects currently stored in its dedicated object storage bucket.
 * Input: Audit actor info and tenant UUID.
 * Output: Reconciled byte total and object count, or error if bucket is unavailable.
 * Use case: Platform Admin Console storage reconciliation and periodic drift repair.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function reconcileTenantStorageUsage(
  actor: Pick<AuditEntry, "actorType" | "actorId">,
  tenantId: string,
): Promise<{ ok: true; totalBytes: string; objectCount: number } | { ok: false; error: string }> {
  if (!UUID_PATTERN.test(tenantId)) return { ok: false, error: "Invalid tenant ID." };

  const db = getControlDb();
  const bucket = await db.tenantBucket.findFirst({
    where: { tenantId, status: "ready" },
    select: { bucketName: true, accessKey: true, secretRef: true },
  });
  if (!bucket) return { ok: false, error: "No ready storage bucket is assigned to this tenant." };

  const secretKey = await readSecret(bucket.secretRef, "tenant_storage_secret");
  const credentials = getTenantStorageCredentials(bucket.accessKey, secretKey);

  let totalBytes = BigInt(0);
  let objectCount = 0;
  let continuationToken: string | undefined;

  do {
    const page = await listRemoteObjects(
      bucket.bucketName,
      { maxKeys: 1000, continuationToken },
      credentials,
    );
    for (const obj of page.objects) {
      totalBytes += BigInt(Math.max(0, Math.trunc(obj.size)));
      objectCount += 1;
    }
    continuationToken = page.isTruncated ? (page.nextContinuationToken ?? undefined) : undefined;
  } while (continuationToken);

  const now = new Date();
  await db.$transaction(async (tx) => {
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
