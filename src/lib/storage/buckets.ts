import "server-only";
/**
 * Tenant storage bucket management and assignment service
 * (.vibe/memory/object-storage.md).
 *
 * Handles:
 *   - Deterministic server-generated bucket and IAM identity naming
 *   - Eligibility filtering & server-side search for Manual bucket assignment
 *   - Concurrency-safe bucket claim locking (PostgreSQL session advisory lock
 *     backed by DB UNIQUE constraints on bucket_name and non-retired tenant_id)
 *   - External MinIO AIStor provisioning with compensation rollback on DB failure
 *   - Tenant IAM lifecycle sync (disable/enable on suspend/reactivate)
 *   - Post-create / existing-tenant bucket assignment & isolation verification
 */
import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { recordAudit } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { getEnv } from "@/lib/env";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import { readSecret, createSecret } from "@/lib/secrets";
import { reconcileTenantStorageLedger } from "./tracking";
import { UUID_PATTERN } from "@/lib/uuid";
import {
  parseStorageMode,
  SYSTEM_RESERVED_BUCKETS,
  validateBucketName,
} from "./rules";
import {
  attachStorageUserPolicy,
  clearRemoteBucketPolicy,
  createOrUpdateStorageUser,
  createRemoteBucket,
  deleteCannedPolicy,
  deleteRemoteBucket,
  deleteStorageUser,
  getCannedPolicy,
  getRemoteBucketPolicy,
  getRemoteBucketTags,
  getStorageUserInfo,
  getTenantStorageCredentials,
  listRemoteBuckets,
  listRemoteObjects,
  putCannedPolicy,
  remoteBucketExists,
  setRemoteBucketTags,
  setStorageUserStatus,
  StorageProviderError,
} from "./s3-client";

export const OWNER_TAG_KEY       = "md-owner";
const BUCKET_CLAIM_LOCK_NS       = "md:bucket-claim";
const DEFAULT_PAGE_SIZE          = 20;
const MAX_PAGE_SIZE              = 50;
const TAG_INSPECTION_CONCURRENCY = 5;

export type AvailableBucketOption = {
  name: string;
  createdAt: string | null;
  isEmpty: boolean;
};

export type ListAvailableBucketsResult =
  | {
      ok: true;
      buckets: AvailableBucketOption[];
      page: number;
      pageCount: number;
      total: number;
    }
  | { ok: false; reason: "unavailable"; message: string };

export type PreparedTenantBucket = {
  bucketName: string;
  assignmentMode: "automatic" | "manual";
  accessKey: string;
  secretKey: string;
  policyName: string;
  verifiedAt: Date;
  rollback(): Promise<void>;
  releaseLock(): Promise<void>;
};

export type PrepareBucketResult =
  | { ok: true; prepared: PreparedTenantBucket }
  | {
      ok: false;
      reason: "validation" | "unavailable";
      field?: "storageMode" | "bucketName";
      message: string;
    };

export type AssignTenantBucketActor = {
  ownerId: string;
  ipAddress: string | null;
};

export type AssignTenantBucketResult =
  | { ok: true; bucketName: string; assignmentMode: "automatic" | "manual" }
  | {
      ok: false;
      reason: "not_found" | "invalid_state" | "validation" | "unavailable";
      field?: "storageMode" | "bucketName";
      message: string;
    };

// ---------------------------------------------------------------------------
// Naming and policy templates

/**
 * Description: Build the ownership tag value for a tenant bucket.
 * Input: Tenant UUID.
 * Output: `tenant:<tenantId>`.
 * Use case: Tagging newly created and manually assigned tenant buckets.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function ownerTagForTenant(tenantId: string): string {
  return `tenant:${tenantId}`;
}

/**
 * Description: Generate deterministic, server-controlled S3 and IAM names for a tenant.
 * Input: Tenant UUID.
 * Output: Valid S3 bucket name (`md-t-<32hex>`), IAM access key, policy name and random secret.
 * Use case: Automatic and Manual tenant bucket provisioning.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function generateTenantBucketIdentifiers(tenantId: string): {
  bucketName: string;
  accessKey: string;
  policyName: string;
  secretKey: string;
} {
  const compact    = tenantId.replaceAll("-", "");
  const bucketName = `md-t-${compact}`;
  const accessKey  = `md-t-${compact}`;
  const policyName = `md-t-${compact}-rw`;
  const secretKey  = randomBytes(32).toString("base64url");
  return { bucketName, accessKey, policyName, secretKey };
}

/**
 * Description: Build the least-privilege IAM policy document scoped to one bucket only.
 * Input: Bucket name.
 * Output: IAM policy JSON restricting list, read, write, delete and multipart solely to `bucketName`.
 * Use case: Creating and verifying per-tenant MinIO AIStor IAM policies.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function buildTenantBucketPolicy(bucketName: string): Record<string, unknown> {
  return {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3:GetBucketLocation", "s3:ListBucket", "s3:ListBucketMultipartUploads"],
        Resource: [`arn:aws:s3:::${bucketName}`],
      },
      {
        Effect: "Allow",
        Action: [
          "s3:AbortMultipartUpload",
          "s3:DeleteObject",
          "s3:GetObject",
          "s3:ListMultipartUploadParts",
          "s3:PutObject",
        ],
        Resource: [`arn:aws:s3:::${bucketName}/*`],
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Advisory locking (serializes concurrent claims of the same bucket name)

type BucketClaimLock = {
  release(): Promise<void>;
};

async function tryBucketClaimLock(bucketName: string): Promise<BucketClaimLock | null> {
  const { postgres } = getEnv();
  const client = new Client({
    host: postgres.host,
    port: postgres.port,
    database: postgres.database,
    user: postgres.user,
    password: postgres.password,
    connectionTimeoutMillis: 5_000,
    application_name: "md-bucket-claim-lock",
  });
  client.on("error", () => undefined);

  await client.connect();
  const keys = [BUCKET_CLAIM_LOCK_NS, bucketName];
  let locked = false;
  try {
    const result = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext($1), hashtext($2)) AS locked",
      keys,
    );
    locked = result.rows[0]?.locked === true;
  } finally {
    if (!locked) await client.end().catch(() => undefined);
  }
  if (!locked) return null;

  return {
    async release() {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtext($1), hashtext($2))", keys);
      } catch {
        // Closing the connection below also releases session advisory locks.
      } finally {
        await client.end().catch(() => undefined);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Isolation verification

function normalizePolicyStatements(policy: Record<string, unknown> | null): string {
  if (!policy) return "";
  const raw =
    "Policy" in policy && policy.Policy && typeof policy.Policy === "object"
      ? (policy.Policy as Record<string, unknown>)
      : policy;
  const statements = Array.isArray(raw.Statement) ? raw.Statement : [];
  const normalized = statements.map((entry) => {
    const stmt = entry as Record<string, unknown>;
    const actions   = Array.isArray(stmt.Action) ? [...stmt.Action].map(String).sort() : [];
    const resources = Array.isArray(stmt.Resource) ? [...stmt.Resource].map(String).sort() : [];
    return { Effect: String(stmt.Effect ?? ""), Action: actions, Resource: resources };
  });
  normalized.sort((a, b) => a.Resource.join(",").localeCompare(b.Resource.join(",")));
  return JSON.stringify(normalized);
}

/**
 * Description: Verify ownership tag, private access, IAM policy scope and cross-bucket isolation.
 * Input: Tenant id, bucket name, access key, policy name and decrypted secret key.
 * Output: Nothing; throws StorageProviderError when any isolation invariant fails.
 * Use case: Synchronous bucket provisioning and background provisioning verification.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function verifyTenantStorageIsolation(
  tenantId: string,
  bucketName: string,
  accessKey: string,
  policyName: string,
  secretKey: string,
): Promise<void> {
  // Step 1: Ownership tag and private bucket policy (no anonymous access).
  const [tags, bucketPolicy, userInfo, cannedPolicy] = await Promise.all([
    getRemoteBucketTags(bucketName),
    getRemoteBucketPolicy(bucketName),
    getStorageUserInfo(accessKey),
    getCannedPolicy(policyName),
  ]);

  if (tags[OWNER_TAG_KEY] !== ownerTagForTenant(tenantId)) {
    throw new StorageProviderError(
      "permission_denied",
      "The storage bucket ownership tag could not be verified.",
    );
  }
  if (bucketPolicy !== null) {
    throw new StorageProviderError(
      "permission_denied",
      "The storage bucket still has a bucket-level policy attached.",
    );
  }
  if (!userInfo || userInfo.status !== "enabled" || userInfo.policyName !== policyName) {
    throw new StorageProviderError(
      "permission_denied",
      "The tenant storage identity is not active with its scoped policy.",
    );
  }
  const expected = normalizePolicyStatements(buildTenantBucketPolicy(bucketName));
  if (normalizePolicyStatements(cannedPolicy) !== expected) {
    throw new StorageProviderError(
      "permission_denied",
      "The tenant storage policy does not match the isolated bucket template.",
    );
  }

  // Step 2: Confirm the tenant IAM credentials can list its own bucket.
  const tenantCredentials = getTenantStorageCredentials(accessKey, secretKey);
  await listRemoteObjects(bucketName, { maxKeys: 1 }, tenantCredentials);

  // Step 3: Negative isolation check — the tenant identity must be denied on md-platform.
  // If md-platform exists, listing it must fail with permission_denied (403).
  try {
    await listRemoteObjects(SYSTEM_RESERVED_BUCKETS[0], { maxKeys: 1 }, tenantCredentials);
    throw new StorageProviderError(
      "permission_denied",
      "Storage isolation check failed: tenant credentials reached a platform bucket.",
    );
  } catch (error) {
    if (error instanceof StorageProviderError && (error.code === "permission_denied" || error.code === "not_found")) {
      return;
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Listing available buckets for Manual mode

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor    = 0;

  async function runWorker(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor;
      cursor     += 1;
      results[index] = await worker(items[index] as T);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

/**
 * Description: List existing MinIO AIStor buckets eligible for Manual assignment.
 * Input: Optional search query, 1-based page number and page size.
 * Output: Paged eligible buckets (unmapped in DB, valid S3 name, non-system, no md-owner tag),
 *   with emptiness hint; or a safe unavailable error.
 * Use case: Searchable dropdown in Create tenant (Manual storage) and Assign storage bucket.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function listAvailableBuckets(
  options: { search?: string; page?: number; pageSize?: number } = {},
): Promise<ListAvailableBucketsResult> {
  const search = typeof options.search === "string" ? options.search.trim().toLowerCase().slice(0, 63) : "";
  const pageSize =
    typeof options.pageSize === "number" &&
    Number.isInteger(options.pageSize) &&
    options.pageSize >= 1 &&
    options.pageSize <= MAX_PAGE_SIZE
      ? options.pageSize
      : DEFAULT_PAGE_SIZE;
  const page =
    typeof options.page === "number" && Number.isInteger(options.page) && options.page >= 1
      ? options.page
      : 1;

  try {
    // Step 1: One DB query for all mapped buckets (active + retired) and one S3 ListBuckets call.
    const [mappedRows, remoteBuckets] = await Promise.all([
      getControlDb().tenantBucket.findMany({ select: { bucketName: true } }),
      listRemoteBuckets(),
    ]);
    const mappedNames = new Set(mappedRows.map((row) => row.bucketName));

    // Step 2: Filter out system buckets, mapped buckets, invalid names and search mismatches first.
    const candidates = remoteBuckets
      .filter((bucket) => {
        if (mappedNames.has(bucket.name)) return false;
        if (!validateBucketName(bucket.name).ok) return false;
        if (search && !bucket.name.toLowerCase().includes(search)) return false;
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    // Step 3: Check ownership tags only for unmapped candidates (bounded concurrency).
    const tagged = await mapWithConcurrency(candidates, TAG_INSPECTION_CONCURRENCY, async (bucket) => {
      const tags = await getRemoteBucketTags(bucket.name);
      const ownerTag = tags[OWNER_TAG_KEY]?.trim() ?? "";
      return ownerTag.length === 0 ? bucket : null;
    });

    const eligible  = tagged.filter((item): item is NonNullable<typeof item> => item !== null);
    const total     = eligible.length;
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const safePage  = Math.min(page, pageCount);
    const slice     = eligible.slice((safePage - 1) * pageSize, safePage * pageSize);

    // Step 4: Check emptiness only for the rendered page (never N+1 across all buckets).
    const buckets = await mapWithConcurrency(slice, TAG_INSPECTION_CONCURRENCY, async (bucket) => {
      const list = await listRemoteObjects(bucket.name, { maxKeys: 1 });
      return {
        name: bucket.name,
        createdAt: bucket.createdAt,
        isEmpty: list.objects.length === 0,
      };
    });

    return { ok: true, buckets, page: safePage, pageCount, total };
  } catch (error) {
    const safeDetail = sanitizeLogMessage(error instanceof Error ? error.message : String(error));
    console.error(`[storage] could not list available buckets: ${safeDetail}`);
    return {
      ok: false,
      reason: "unavailable",
      message: "Storage buckets could not be loaded right now. Try again.",
    };
  }
}

// ---------------------------------------------------------------------------
// Preparing Automatic & Manual bucket assignments with compensation rollback

function errorMessageForStorageFailure(error: unknown, mode: "auto" | "manual"): string {
  if (error instanceof StorageProviderError) {
    if (error.code === "config_missing" || error.code === "unreachable" || error.code === "auth_failed") {
      return error.safeMessage;
    }
    if (error.code === "not_found" && mode === "manual") {
      return "The selected storage bucket no longer exists or is unavailable.";
    }
    if (error.code === "already_exists" && mode === "auto") {
      return "A conflicting storage bucket already exists. Try again.";
    }
    return error.safeMessage;
  }
  return mode === "auto"
    ? "A dedicated storage bucket could not be created right now. Try again."
    : "The selected storage bucket could not be assigned right now. Try again.";
}

/**
 * Description: Create and verify a brand-new isolated bucket + IAM identity for a tenant.
 * Input: Tenant UUID.
 * Output: Prepared bucket metadata with rollback + lock release callbacks, or a safe failure.
 * Use case: createTenant and assignBucketToExistingTenant in Automatic mode.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function prepareAutomaticBucket(tenantId: string): Promise<PrepareBucketResult> {
  const { bucketName, accessKey, policyName, secretKey } = generateTenantBucketIdentifiers(tenantId);

  let lock: BucketClaimLock | null = null;
  try {
    lock = await tryBucketClaimLock(bucketName);
  } catch (error) {
    console.error(`[storage] bucket claim lock failed: ${sanitizeLogMessage(String(error))}`);
    return {
      ok: false,
      reason: "unavailable",
      message: "Storage locking failed. Try again.",
    };
  }
  if (!lock) {
    return {
      ok: false,
      reason: "unavailable",
      message: "Another storage setup is in progress for this identifier. Try again.",
    };
  }

  let createdBucket = false;
  let createdPolicy = false;
  let createdUser   = false;

  const rollback = async () => {
    const errors: string[] = [];
    if (createdUser) {
      await deleteStorageUser(accessKey).catch((err) => errors.push(`user:${String(err)}`));
    }
    if (createdPolicy) {
      await deleteCannedPolicy(policyName).catch((err) => errors.push(`policy:${String(err)}`));
    }
    if (createdBucket) {
      await deleteRemoteBucket(bucketName).catch((err) => errors.push(`bucket:${String(err)}`));
    }
    if (errors.length > 0) {
      console.error(
        `[storage] rollback cleanup incomplete for ${bucketName}: ${sanitizeLogMessage(errors.join(", "), [secretKey])}`,
      );
    }
  };

  try {
    // Guard against unexpected bucket collision (never adopt a pre-existing bucket in Automatic mode).
    if (await remoteBucketExists(bucketName)) {
      await lock.release();
      return {
        ok: false,
        reason: "unavailable",
        message: "Generated storage bucket name already exists on the storage server. Try again.",
      };
    }

    await createRemoteBucket(bucketName);
    createdBucket = true;

    await setRemoteBucketTags(bucketName, { [OWNER_TAG_KEY]: ownerTagForTenant(tenantId) });
    await clearRemoteBucketPolicy(bucketName);

    await putCannedPolicy(policyName, buildTenantBucketPolicy(bucketName));
    createdPolicy = true;

    await createOrUpdateStorageUser(accessKey, secretKey, "enabled");
    createdUser = true;

    await attachStorageUserPolicy(accessKey, policyName);
    await verifyTenantStorageIsolation(tenantId, bucketName, accessKey, policyName, secretKey);

    return {
      ok: true,
      prepared: {
        bucketName,
        assignmentMode: "automatic",
        accessKey,
        secretKey,
        policyName,
        verifiedAt: new Date(),
        rollback,
        releaseLock: () => lock!.release(),
      },
    };
  } catch (error) {
    console.error(
      `[storage] automatic bucket creation failed for tenant ${tenantId}: ${sanitizeLogMessage(
        error instanceof Error ? error.message : String(error),
        [secretKey],
      )}`,
    );
    await rollback();
    await lock.release();
    return {
      ok: false,
      reason: "unavailable",
      message: errorMessageForStorageFailure(error, "auto"),
    };
  }
}

/**
 * Description: Validate, claim and isolate an existing eligible bucket for Manual assignment.
 * Input: Tenant UUID and untrusted selected bucket name.
 * Output: Prepared bucket metadata with safe non-destructive rollback + lock release, or field error.
 * Use case: createTenant and assignBucketToExistingTenant in Manual mode.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function prepareManualBucket(
  tenantId: string,
  rawBucketName: string,
): Promise<PrepareBucketResult> {
  const validName = validateBucketName(rawBucketName);
  if (!validName.ok) {
    return { ok: false, reason: "validation", field: "bucketName", message: validName.error };
  }
  const bucketName = validName.value;

  let lock: BucketClaimLock | null = null;
  try {
    lock = await tryBucketClaimLock(bucketName);
  } catch (error) {
    console.error(`[storage] bucket claim lock failed: ${sanitizeLogMessage(String(error))}`);
    return {
      ok: false,
      reason: "unavailable",
      message: "Storage locking failed. Try again.",
    };
  }
  if (!lock) {
    return {
      ok: false,
      reason: "validation",
      field: "bucketName",
      message: "This storage bucket is currently being assigned to another tenant. Choose another bucket or try again.",
    };
  }

  let createdPolicy = false;
  let createdUser   = false;
  let taggedBucket  = false;
  let previousTags: Record<string, string> = {};
  const { accessKey, policyName, secretKey } = generateTenantBucketIdentifiers(tenantId);

  const rollback = async () => {
    // Manual mode NEVER deletes the pre-existing bucket itself; it only reverts IAM & owner tag.
    const errors: string[] = [];
    if (createdUser) {
      await deleteStorageUser(accessKey).catch((err) => errors.push(`user:${String(err)}`));
    }
    if (createdPolicy) {
      await deleteCannedPolicy(policyName).catch((err) => errors.push(`policy:${String(err)}`));
    }
    if (taggedBucket) {
      await setRemoteBucketTags(bucketName, previousTags).catch((err) =>
        errors.push(`tags:${String(err)}`),
      );
    }
    if (errors.length > 0) {
      console.error(
        `[storage] manual rollback incomplete for ${bucketName}: ${sanitizeLogMessage(errors.join(", "), [secretKey])}`,
      );
    }
  };

  try {
    // Step 1: Reject if the bucket is already recorded (active or retired) in our control plane.
    const existingRecord = await getControlDb().tenantBucket.findUnique({
      where: { bucketName },
      select: { id: true },
    });
    if (existingRecord) {
      await lock.release();
      return {
        ok: false,
        reason: "validation",
        field: "bucketName",
        message: "This storage bucket is already assigned to another tenant.",
      };
    }

    // Step 2: Verify the bucket exists on MinIO AIStor and has no md-owner tag.
    if (!(await remoteBucketExists(bucketName))) {
      await lock.release();
      return {
        ok: false,
        reason: "validation",
        field: "bucketName",
        message: "The selected storage bucket does not exist or is unavailable.",
      };
    }

    previousTags = await getRemoteBucketTags(bucketName);
    const existingOwner = previousTags[OWNER_TAG_KEY]?.trim() ?? "";
    if (existingOwner.length > 0) {
      await lock.release();
      return {
        ok: false,
        reason: "validation",
        field: "bucketName",
        message: "This storage bucket already belongs to another owner and cannot be assigned.",
      };
    }

    // Step 3: Apply tenant IAM policy, IAM user, ownership tag and private access.
    await putCannedPolicy(policyName, buildTenantBucketPolicy(bucketName));
    createdPolicy = true;

    await createOrUpdateStorageUser(accessKey, secretKey, "enabled");
    createdUser = true;

    await attachStorageUserPolicy(accessKey, policyName);

    await setRemoteBucketTags(bucketName, {
      ...previousTags,
      [OWNER_TAG_KEY]: ownerTagForTenant(tenantId),
    });
    taggedBucket = true;

    await clearRemoteBucketPolicy(bucketName);
    await verifyTenantStorageIsolation(tenantId, bucketName, accessKey, policyName, secretKey);

    return {
      ok: true,
      prepared: {
        bucketName,
        assignmentMode: "manual",
        accessKey,
        secretKey,
        policyName,
        verifiedAt: new Date(),
        rollback,
        releaseLock: () => lock!.release(),
      },
    };
  } catch (error) {
    console.error(
      `[storage] manual bucket assignment failed for tenant ${tenantId}: ${sanitizeLogMessage(
        error instanceof Error ? error.message : String(error),
        [secretKey],
      )}`,
    );
    await rollback();
    await lock.release();
    if (error instanceof StorageProviderError && error.code === "not_found") {
      return {
        ok: false,
        reason: "validation",
        field: "bucketName",
        message: "The selected storage bucket does not exist or is unavailable.",
      };
    }
    return {
      ok: false,
      reason: "unavailable",
      message: errorMessageForStorageFailure(error, "manual"),
    };
  }
}

// ---------------------------------------------------------------------------
// Assigning a bucket to an existing unbucketed tenant (details page)

/**
 * Description: Assign a dedicated bucket (Automatic or Manual) to an existing tenant without one.
 * Input: Tenant id, storage mode ("auto" | "manual"), optional bucket name and acting owner.
 * Output: Assigned bucket name & mode, or a safe validation/state/unavailable failure.
 * Use case: Existing active tenants created before bucket support was enabled.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function assignBucketToExistingTenant(
  tenantId: string,
  rawStorageMode: string,
  rawBucketName: string,
  actor: AssignTenantBucketActor,
): Promise<AssignTenantBucketResult> {
  if (!UUID_PATTERN.test(tenantId)) {
    return { ok: false, reason: "not_found", message: "This tenant does not exist." };
  }
  const mode = parseStorageMode(rawStorageMode);
  if (!mode) {
    return {
      ok: false,
      reason: "validation",
      field: "storageMode",
      message: "Choose Automatic or Manual.",
    };
  }

  const db = getControlDb();
  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: {
      id: true,
      status: true,
      buckets: { where: { status: { not: "retired" } }, select: { id: true } },
    },
  });
  if (!tenant) {
    return { ok: false, reason: "not_found", message: "This tenant does not exist." };
  }
  if (tenant.status === "deprovisioning") {
    return {
      ok: false,
      reason: "invalid_state",
      message: "A bucket cannot be assigned while the tenant is being removed.",
    };
  }
  if (tenant.buckets.length > 0) {
    return {
      ok: false,
      reason: "invalid_state",
      message: "This tenant already has an assigned storage bucket.",
    };
  }

  const prepResult =
    mode === "manual"
      ? await prepareManualBucket(tenantId, rawBucketName)
      : await prepareAutomaticBucket(tenantId);
  if (!prepResult.ok) {
    return prepResult;
  }

  const { prepared } = prepResult;
  try {
    await db.$transaction(async (tx) => {
      const existingActive = await tx.tenantBucket.findFirst({
        where: { tenantId, status: { not: "retired" } },
        select: { id: true },
      });
      if (existingActive) {
        throw new Error("TENANT_ALREADY_HAS_BUCKET");
      }

      const secretId = await createSecret(tx, "tenant_storage_secret", prepared.secretKey);
      const bucketId = randomUUID();
      await tx.tenantBucket.create({
        data: {
          id: bucketId,
          tenantId,
          bucketName: prepared.bucketName,
          assignmentMode: prepared.assignmentMode,
          status: "ready",
          accessKey: prepared.accessKey,
          secretRef: secretId,
          policyName: prepared.policyName,
          verifiedAt: prepared.verifiedAt,
        },
      });

      await recordAudit(tx, {
        actorType: "super_admin",
        actorId: actor.ownerId,
        ipAddress: actor.ipAddress,
        tenantId,
        action: prepared.assignmentMode === "automatic" ? "tenant.bucket_created" : "tenant.bucket_assigned",
        targetType: "tenant_bucket",
        targetId: bucketId,
        metadata: {
          bucketName: prepared.bucketName,
          assignmentMode: prepared.assignmentMode,
        },
      });
    });

    // If the tenant is currently suspended, ensure its new storage identity stays disabled until reactivated.
    if (tenant.status === "suspended") {
      await setStorageUserStatus(prepared.accessKey, "disabled").catch((err) => {
        console.error(`[storage] could not suspend new bucket identity for ${tenantId}: ${sanitizeLogMessage(String(err))}`);
      });
    } else if (prepared.assignmentMode === "manual") {
      await reconcileTenantStorageLedger(
        { actorType: "super_admin", actorId: actor.ownerId },
        tenantId,
      ).catch((err) => {
        console.error(`[storage] initial bucket reconciliation failed for ${tenantId}: ${sanitizeLogMessage(String(err))}`);
      });
    }

    return {
      ok: true,
      bucketName: prepared.bucketName,
      assignmentMode: prepared.assignmentMode,
    };
  } catch (error) {
    await prepared.rollback();
    if (error instanceof Error && error.message === "TENANT_ALREADY_HAS_BUCKET") {
      return {
        ok: false,
        reason: "invalid_state",
        message: "This tenant already has an assigned storage bucket.",
      };
    }
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "P2002") {
      return {
        ok: false,
        reason: "validation",
        field: "bucketName",
        message: "This storage bucket is already assigned to another tenant.",
      };
    }
    console.error(`[storage] could not record assigned bucket for ${tenantId}: ${sanitizeLogMessage(String(error))}`);
    return {
      ok: false,
      reason: "unavailable",
      message: "The storage bucket assignment could not be saved. Try again.",
    };
  } finally {
    await prepared.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Lifecycle sync & provisioning verification

/**
 * Description: Enable or disable a tenant's storage IAM identity when suspended or reactivated.
 * Input: Tenant UUID and target enabled boolean.
 * Output: Nothing (no-op for tenants without an active bucket; errors are logged).
 * Use case: suspendTenant and reactivateTenant defense-in-depth.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function syncTenantBucketIdentityStatus(
  tenantId: string,
  enabled: boolean,
): Promise<void> {
  if (!UUID_PATTERN.test(tenantId)) return;
  try {
    const bucket = await getControlDb().tenantBucket.findFirst({
      where: { tenantId, status: { not: "retired" } },
      select: { accessKey: true },
    });
    if (!bucket) return;
    await setStorageUserStatus(bucket.accessKey, enabled ? "enabled" : "disabled");
  } catch (error) {
    console.error(
      `[storage] could not set storage identity status (${enabled ? "enabled" : "disabled"}) for tenant ${tenantId}: ${sanitizeLogMessage(String(error))}`,
    );
  }
}

export type StorageHealthProbeInput = {
  tenantId: string;
  tenantStatus: string;
  bucket: {
    bucketName: string;
    accessKey: string;
    secretRef: string;
    policyName: string;
  } | null;
};

export type StorageHealthProbeOutcome = {
  healthy: boolean;
  message: string;
};

/**
 * Description: Probe live MinIO AIStor connectivity and tenant bucket isolation.
 * Input: Tenant id, lifecycle status and active tenant_buckets record (or null).
 * Output: { healthy: true | false, message } with safe diagnostic wording and no secrets.
 * Use case: Storage Information "Health check" action on /platform/tenants/[id].
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function probeTenantStorageHealth({
  tenantId,
  tenantStatus,
  bucket,
}: StorageHealthProbeInput): Promise<StorageHealthProbeOutcome> {
  try {
    if (!bucket) {
      await listRemoteBuckets();
      return {
        healthy: true,
        message: "Connected to MinIO AIStor server. No bucket is assigned to this tenant yet.",
      };
    }

    const exists = await remoteBucketExists(bucket.bucketName);
    if (!exists) {
      return {
        healthy: false,
        message: "Assigned bucket does not exist on MinIO AIStor.",
      };
    }

    if (tenantStatus === "suspended") {
      const [tags, userInfo] = await Promise.all([
        getRemoteBucketTags(bucket.bucketName),
        getStorageUserInfo(bucket.accessKey),
      ]);
      if (tags[OWNER_TAG_KEY] !== ownerTagForTenant(tenantId)) {
        return {
          healthy: false,
          message: "The storage bucket ownership tag could not be verified.",
        };
      }
      if (!userInfo || userInfo.status !== "disabled" || userInfo.policyName !== bucket.policyName) {
        return {
          healthy: false,
          message: "Tenant IAM identity state does not match suspended isolation rules.",
        };
      }
      return {
        healthy: true,
        message:
          "Connected to MinIO AIStor. Bucket exists and tenant IAM access is disabled while suspended.",
      };
    }

    let secretKey: string;
    try {
      secretKey = await readSecret(bucket.secretRef, "tenant_storage_secret");
    } catch (error) {
      console.error(
        `[storage] could not decrypt storage secret for health check on tenant ${tenantId}: ${sanitizeLogMessage(String(error))}`,
      );
      return {
        healthy: false,
        message: "Stored MinIO storage credentials could not be decrypted.",
      };
    }

    await verifyTenantStorageIsolation(
      tenantId,
      bucket.bucketName,
      bucket.accessKey,
      bucket.policyName,
      secretKey,
    );
    return {
      healthy: true,
      message: "Connected to MinIO AIStor. Bucket, ownership tag, and tenant IAM credentials verified.",
    };
  } catch (error) {
    if (error instanceof StorageProviderError) {
      if (error.code === "unreachable") {
        return { healthy: false, message: "Could not establish connection to MinIO AIStor." };
      }
      if (error.code === "not_found") {
        return { healthy: false, message: "Assigned bucket does not exist on MinIO AIStor." };
      }
      return { healthy: false, message: error.message };
    }
    console.error(
      `[storage] MinIO health check failed for tenant ${tenantId}: ${sanitizeLogMessage(String(error))}`,
    );
    return { healthy: false, message: "Could not establish connection to MinIO AIStor." };
  }
}
