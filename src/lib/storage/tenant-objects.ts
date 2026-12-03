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
import type { StorageCategoryKey, StorageSourceKey } from "./analytics-rules";
import {
  commitStoredFile,
  releaseStorageReservation,
  removeTrackedStoredFile,
  reserveStorageQuotaForUpload,
} from "./tracking";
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

export type UploadTenantObjectOptions = {
  source?: StorageSourceKey;
  category?: StorageCategoryKey;
  originalFilename?: string | null;
};

/**
 * Description: Upload an object into the resolved tenant's dedicated bucket only,
 *   enforcing unified quota reservation before upload and recording category analytics on commit.
 * Input: Tenant UUID, relative object key, bytes, optional content type, and tracking metadata.
 * Output: Uploaded key and ETag.
 * Use case: Isolated tenant asset uploads.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-12-03
 */
export async function uploadTenantObject(
  tenantId: string,
  rawKey: string,
  bytes: Uint8Array,
  contentType = "application/octet-stream",
  options: UploadTenantObjectOptions = {},
): Promise<{ key: string; etag: string | null }> {
  const key = assertValidKey(rawKey);
  const ctx = await resolveTenantStorageContext(tenantId);

  const source = options.source ?? "uploaded_file";
  const { reservationId } = await reserveStorageQuotaForUpload({
    tenantId,
    bucketName: ctx.bucketName,
    storageKey: key,
    incomingBytes: bytes.byteLength,
    source,
    allowExpiredSubscription: false,
    createReservation: true,
  });

  try {
    const { etag } = await putRemoteObject(ctx.bucketName, key, bytes, contentType, ctx.credentials);
    await commitStoredFile({
      tenantId,
      bucketName: ctx.bucketName,
      storageKey: key,
      sizeBytes: bytes.byteLength,
      source,
      category: options.category,
      mimeType: contentType,
      originalFilename: options.originalFilename ?? key.split("/").pop() ?? null,
      etag,
      reservationId,
      enforceQuota: false,
    });
    return { key, etag };
  } catch (error) {
    // Release reservation so failed or aborted uploads never inflate tracked usage.
    await releaseStorageReservation(reservationId);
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
  await removeTrackedStoredFile({
    tenantId,
    bucketName: ctx.bucketName,
    storageKey: key,
    fallbackSizeBytes: objectSize,
  }).catch(() => {});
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
