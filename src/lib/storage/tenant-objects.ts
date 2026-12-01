import "server-only";
/**
 * Tenant-scoped object storage operations (.vibe/memory/object-storage.md).
 *
 * Every operation resolves the bucket name and tenant-specific IAM credentials
 * from the control plane for the authenticated/resolved tenant ID. Never
 * accepts or trusts a bucket identifier from caller parameters or client input.
 * Suspended, pending, failed or unbucketed tenants are denied immediately.
 */
import { getControlDb } from "@/lib/db/control";
import { readSecret } from "@/lib/secrets";
import {
  decrementTenantStorageBytes,
  reserveTenantStorageBytes,
} from "@/lib/subscriptions/quotas";
import { UUID_PATTERN } from "@/lib/uuid";
import { validateTenantObjectKey } from "./rules";
import {
  deleteRemoteObject,
  getRemoteObject,
  getTenantStorageCredentials,
  listRemoteObjects,
  putRemoteObject,
  type RemoteObjectList,
  type StorageCredentials,
} from "./s3-client";

export type TenantStorageErrorCode =
  | "invalid_tenant"
  | "tenant_inactive"
  | "bucket_not_assigned"
  | "invalid_key";

export class TenantStorageAccessError extends Error {
  constructor(
    readonly code: TenantStorageErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TenantStorageAccessError";
  }
}

export type ResolvedTenantStorage = {
  tenantId: string;
  bucketName: string;
  credentials: StorageCredentials;
};

/**
 * Description: Resolve the trusted bucket and scoped credentials for an active tenant.
 * Input: Server-verified tenant UUID.
 * Output: Bucket name and tenant-only S3 credentials; throws TenantStorageAccessError if
 *   the tenant is missing, inactive/suspended, or has no ready storage bucket.
 * Use case: Every tenant object upload, download, delete and listing operation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function resolveTenantStorageContext(tenantId: string): Promise<ResolvedTenantStorage> {
  if (!UUID_PATTERN.test(tenantId)) {
    throw new TenantStorageAccessError("invalid_tenant", "Invalid tenant context.");
  }

  const tenant = await getControlDb().tenant.findUnique({
    where: { id: tenantId },
    select: {
      status: true,
      buckets: {
        where: { status: { not: "retired" } },
        take: 1,
        select: {
          bucketName: true,
          status: true,
          accessKey: true,
          secretRef: true,
        },
      },
    },
  });

  if (!tenant) {
    throw new TenantStorageAccessError("invalid_tenant", "Tenant was not found.");
  }
  if (tenant.status !== "active") {
    throw new TenantStorageAccessError(
      "tenant_inactive",
      "Storage access is unavailable because this tenant is not active.",
    );
  }

  const bucket = tenant.buckets[0];
  if (!bucket || bucket.status !== "ready") {
    throw new TenantStorageAccessError(
      "bucket_not_assigned",
      "No ready storage bucket is assigned to this tenant.",
    );
  }

  const secretKey = await readSecret(bucket.secretRef, "tenant_storage_secret");
  return {
    tenantId,
    bucketName: bucket.bucketName,
    credentials: getTenantStorageCredentials(bucket.accessKey, secretKey),
  };
}

function assertValidKey(rawKey: string): string {
  const result = validateTenantObjectKey(rawKey);
  if (!result.ok) {
    throw new TenantStorageAccessError("invalid_key", result.error);
  }
  return result.value;
}

/**
 * Description: Upload an object into the resolved tenant's dedicated bucket only.
 * Input: Tenant UUID, relative object key, bytes and optional content type.
 * Output: Uploaded key and ETag.
 * Use case: Isolated tenant asset uploads.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function uploadTenantObject(
  tenantId: string,
  rawKey: string,
  bytes: Uint8Array,
  contentType = "application/octet-stream",
): Promise<{ key: string; etag: string | null }> {
  const key = assertValidKey(rawKey);
  const ctx = await resolveTenantStorageContext(tenantId);

  // Check if an object already exists at this key so overwrites adjust net bytes.
  let previousSize = 0;
  try {
    const existing = await listRemoteObjects(ctx.bucketName, { prefix: key, maxKeys: 10 }, ctx.credentials);
    previousSize = existing.objects.find((obj) => obj.key === key)?.size ?? 0;
  } catch {
    previousSize = 0;
  }

  // Reserve incoming bytes atomically before sending to object storage.
  await reserveTenantStorageBytes(tenantId, bytes.byteLength);
  try {
    const { etag } = await putRemoteObject(ctx.bucketName, key, bytes, contentType, ctx.credentials);
    if (previousSize > 0) {
      await decrementTenantStorageBytes(tenantId, previousSize).catch(() => {});
    }
    return { key, etag };
  } catch (error) {
    // Roll back reservation so failed or aborted uploads never inflate tracked usage.
    await decrementTenantStorageBytes(tenantId, bytes.byteLength).catch(() => {});
    throw error;
  }
}

/**
 * Description: Download an object from the resolved tenant's dedicated bucket only.
 * Input: Tenant UUID and relative object key.
 * Output: Object bytes/metadata, or null when missing.
 * Use case: Isolated tenant asset downloads.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function downloadTenantObject(
  tenantId: string,
  rawKey: string,
): Promise<{ bytes: Uint8Array; contentType: string | null; etag: string | null } | null> {
  const key = assertValidKey(rawKey);
  const ctx = await resolveTenantStorageContext(tenantId);
  return getRemoteObject(ctx.bucketName, key, ctx.credentials);
}

/**
 * Description: Delete an object from the resolved tenant's dedicated bucket only.
 * Input: Tenant UUID and relative object key.
 * Output: Nothing.
 * Use case: Isolated tenant asset deletion.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function deleteTenantObject(tenantId: string, rawKey: string): Promise<void> {
  const key = assertValidKey(rawKey);
  const ctx = await resolveTenantStorageContext(tenantId);
  let objectSize = 0;
  try {
    const existing = await listRemoteObjects(ctx.bucketName, { prefix: key, maxKeys: 10 }, ctx.credentials);
    objectSize = existing.objects.find((obj) => obj.key === key)?.size ?? 0;
  } catch {
    objectSize = 0;
  }
  await deleteRemoteObject(ctx.bucketName, key, ctx.credentials);
  if (objectSize > 0) {
    await decrementTenantStorageBytes(tenantId, objectSize).catch(() => {});
  }
}

/**
 * Description: List objects in the resolved tenant's dedicated bucket only.
 * Input: Tenant UUID and optional prefix/pagination options.
 * Output: Objects inside that tenant's bucket only.
 * Use case: Isolated tenant object listing.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function listTenantObjects(
  tenantId: string,
  options: { prefix?: string; maxKeys?: number; continuationToken?: string } = {},
): Promise<RemoteObjectList> {
  let normalizedPrefix: string | undefined;
  if (options.prefix !== undefined && options.prefix.trim().length > 0) {
    const clean = options.prefix.trim().replace(/\/+$/, "");
    normalizedPrefix = `${assertValidKey(clean)}/`;
  }
  const ctx = await resolveTenantStorageContext(tenantId);
  return listRemoteObjects(
    ctx.bucketName,
    {
      prefix: normalizedPrefix,
      maxKeys: options.maxKeys,
      continuationToken: options.continuationToken,
    },
    ctx.credentials,
  );
}
