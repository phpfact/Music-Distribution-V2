import "server-only";
/**
 * Tenant profile images (docs/tenant-management.md §8.6): checked by their
 * bytes, decoded and normalized before storage under a server-generated key
 * in MinIO AIStor (with legacy local STORAGE_ROOT read fallback), tracked
 * under the tenant's unified storage allocation (`images` category).
 */
import { getControlDb } from "../db/control";
import { readSecret } from "../secrets";
import type { RuleResult } from "../tenants/rules";
import { UUID_PATTERN } from "@/lib/uuid";
import { StorageQuotaExceededError } from "./errors";
import {
  deleteStoredFile,
  InvalidStorageKeyError,
  profileImageKey,
  type ProfileImageExtension,
  readStoredFile,
} from "./files";
import { normalizeProfileImage } from "./normalize-image";
import {
  deleteRemoteObject,
  getPlatformStorageContext,
  getRemoteObject,
  getTenantStorageCredentials,
  putRemoteObject,
  type StorageCredentials,
} from "./s3-client";
import {
  commitStoredFile,
  releaseStorageReservation,
  removeTrackedStoredFile,
  reserveStorageQuotaForUpload,
} from "./tracking";

// The served type follows the stored key's extension, which the server chose
// from the sniffed bytes; never from what the uploader claimed.
const CONTENT_TYPES: Record<ProfileImageExtension, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

export type PreparedProfileImage = {
  key: string;
  bytes: Uint8Array;
  extension: ProfileImageExtension;
  contentType: string;
};

export type UploadedProfileImage = {
  key: string;
  bucketName: string;
  sizeBytes: number;
  contentType: string;
  etag: string | null;
  reservationId: string | null;
};

/**
 * Description: Validate and normalize a tenant profile image in memory without side effects.
 * Input: Tenant UUID and raw uploaded image bytes.
 * Output: PreparedProfileImage (key, normalized bytes, extension, contentType) or validation error.
 * Use case: `createTenant` and `updateTenantProfile` before touching MinIO or DB.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function prepareNormalizedProfileImage(
  tenantId: string,
  bytes: Uint8Array,
): Promise<RuleResult<PreparedProfileImage>> {
  const normalized = await normalizeProfileImage(bytes);
  if (!normalized.ok) return normalized;
  const key = profileImageKey(tenantId, normalized.value.image.extension);
  return {
    ok: true,
    value: {
      key,
      bytes: normalized.value.bytes,
      extension: normalized.value.image.extension,
      contentType: CONTENT_TYPES[normalized.value.image.extension],
    },
  };
}

async function resolveProfileStorageTarget(tenantId: string): Promise<{
  bucketName: string;
  credentials: StorageCredentials;
}> {
  const tenant = await getControlDb().tenant.findUnique({
    where: { id: tenantId },
    select: {
      status: true,
      buckets: {
        where: { status: "ready" },
        take: 1,
        select: { bucketName: true, accessKey: true, secretRef: true },
      },
    },
  });

  const bucket = tenant?.buckets[0];
  if (bucket && tenant?.status !== "suspended") {
    const secretKey = await readSecret(bucket.secretRef, "tenant_storage_secret");
    return {
      bucketName: bucket.bucketName,
      credentials: getTenantStorageCredentials(bucket.accessKey, secretKey),
    };
  }

  return getPlatformStorageContext();
}

/**
 * Description: Upload an already-normalized profile image to MinIO AIStor with unified quota
 *   reservation (without committing `storage_used_bytes` until caller commits its transaction).
 * Input: Tenant UUID, PreparedProfileImage, optional explicit bucket/credentials target, and quota flag.
 * Output: UploadedProfileImage or validation error (e.g. quota exceeded).
 * Use case: `createTenant`, `updateTenantProfile`, and `storeProfileImage`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function uploadPreparedProfileImage(input: {
  tenantId: string;
  prepared: PreparedProfileImage;
  target?: { bucketName: string; credentials: StorageCredentials };
  reserveQuota?: boolean;
}): Promise<RuleResult<UploadedProfileImage>> {
  const target = input.target ?? (await resolveProfileStorageTarget(input.tenantId));
  let reservationId: string | null = null;

  if (input.reserveQuota !== false) {
    try {
      const reserved = await reserveStorageQuotaForUpload({
        tenantId: input.tenantId,
        bucketName: target.bucketName,
        storageKey: input.prepared.key,
        incomingBytes: input.prepared.bytes.byteLength,
        source: "profile_image",
        allowExpiredSubscription: true,
        createReservation: true,
      });
      reservationId = reserved.reservationId;
    } catch (error) {
      if (error instanceof StorageQuotaExceededError) {
        return { ok: false, error: error.message };
      }
      throw error;
    }
  }

  try {
    const { etag } = await putRemoteObject(
      target.bucketName,
      input.prepared.key,
      input.prepared.bytes,
      input.prepared.contentType,
      target.credentials,
    );
    return {
      ok: true,
      value: {
        key: input.prepared.key,
        bucketName: target.bucketName,
        sizeBytes: input.prepared.bytes.byteLength,
        contentType: input.prepared.contentType,
        etag,
        reservationId,
      },
    };
  } catch (error) {
    await releaseStorageReservation(reservationId);
    throw error;
  }
}

/**
 * Description: Validate, store, and commit a new profile image for an existing tenant in MinIO AIStor.
 * Input: The tenant id and the uploaded bytes.
 * Output: The new storage key, or the validation message; a storage failure throws.
 * Use case: Standalone profile image storage helper and tests.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-12-03
 */
export async function storeProfileImage(
  tenantId: string,
  bytes: Uint8Array,
): Promise<RuleResult<string>> {
  const prepared = await prepareNormalizedProfileImage(tenantId, bytes);
  if (!prepared.ok) return prepared;

  const uploaded = await uploadPreparedProfileImage({
    tenantId,
    prepared: prepared.value,
    reserveQuota: true,
  });
  if (!uploaded.ok) return uploaded;

  try {
    await commitStoredFile({
      tenantId,
      bucketName: uploaded.value.bucketName,
      storageKey: uploaded.value.key,
      sizeBytes: uploaded.value.sizeBytes,
      source: "profile_image",
      category: "images",
      mimeType: uploaded.value.contentType,
      originalFilename: uploaded.value.key.split("/").pop() ?? null,
      etag: uploaded.value.etag,
      reservationId: uploaded.value.reservationId,
      enforceQuota: false,
    });
    return { ok: true, value: uploaded.value.key };
  } catch (error) {
    await releaseStorageReservation(uploaded.value.reservationId);
    await deleteProfileImageObject(tenantId, uploaded.value.key, uploaded.value.bucketName).catch(
      () => undefined,
    );
    throw error;
  }
}

/**
 * Description: Delete a profile image object from MinIO AIStor (and any legacy local disk copy)
 *   and optionally remove its storage ledger entry.
 * Input: Tenant UUID, storage key, optional bucket name hint, and optional `removeFromLedger` flag.
 * Output: Nothing.
 * Use case: Rollback of failed create/edit and cleanup of replaced/removed profile images.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function deleteProfileImageObject(
  tenantId: string,
  key: string,
  options: {
    bucketNameHint?: string;
    credentialsHint?: StorageCredentials;
    removeFromLedger?: boolean;
  } | string = {},
): Promise<void> {
  const opts = typeof options === "string" ? { bucketNameHint: options } : options;
  if (!UUID_PATTERN.test(tenantId)) return;

  let bucketName  = opts.bucketNameHint ?? null;
  let credentials = opts.credentialsHint ?? null;

  if (!bucketName || !credentials) {
    const ledgerRow = await getControlDb().tenantStorageObject.findFirst({
      where: { tenantId, storageKey: key },
      select: { bucketName: true },
    });
    bucketName = bucketName ?? ledgerRow?.bucketName ?? null;

    if (bucketName === "md-platform") {
      credentials = getPlatformStorageContext().credentials;
    } else {
      const target = await resolveProfileStorageTarget(tenantId);
      bucketName   = bucketName ?? target.bucketName;
      credentials  = target.credentials;
    }
  }

  await deleteRemoteObject(bucketName, key, credentials).catch(() => undefined);
  // Best-effort cleanup of any legacy local disk file from before MinIO migration.
  await deleteStoredFile(key).catch(() => undefined);

  if (opts.removeFromLedger) {
    await removeTrackedStoredFile({
      tenantId,
      bucketName,
      storageKey: key,
    }).catch(() => undefined);
  }
}

/**
 * Description: Derive the served content type from a stored key's extension.
 * Input: The storage key.
 * Output: image/png, image/jpeg or image/webp, or null for an unknown extension.
 *   The server chose the extension from the sniffed bytes.
 * Use case: readProfileImage.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
function contentTypeOf(key: string): string | null {
  const extension = key.slice(key.lastIndexOf(".") + 1) as ProfileImageExtension;
  return CONTENT_TYPES[extension] ?? null;
}

/**
 * Description: Read a tenant's current profile image from MinIO AIStor (with legacy
 *   local STORAGE_ROOT fallback for pre-migration tenants).
 * Input: The tenant id (UUID-validated here).
 * Output: The bytes and content type, or null when the tenant has no image, the file
 *   is gone, or the stored key is not one the server generates.
 * Use case: The protected avatar route.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-12-03
 */
export async function readProfileImage(
  tenantId: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  if (!UUID_PATTERN.test(tenantId)) return null;
  const db     = getControlDb();
  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: {
      profileImageKey: true,
      status: true,
      buckets: {
        where: { status: "ready" },
        take: 1,
        select: { bucketName: true, accessKey: true, secretRef: true },
      },
    },
  });
  const key = tenant?.profileImageKey;
  if (!key) return null;
  const contentType = contentTypeOf(key);
  if (!contentType) return null;

  // Step 1: Check MinIO AIStor (tenant bucket or ledger-recorded bucket).
  const ledgerRow = await db.tenantStorageObject.findFirst({
    where: { tenantId, storageKey: key },
    select: { bucketName: true },
  });
  const bucket = tenant.buckets[0] ?? null;

  try {
    if (ledgerRow?.bucketName === "md-platform" || (!bucket && !ledgerRow)) {
      try {
        const platform = getPlatformStorageContext();
        const remote   = await getRemoteObject(platform.bucketName, key, platform.credentials);
        if (remote) return { bytes: remote.bytes, contentType };
      } catch {
        // Platform storage credentials might be unset in isolated unit tests; fall through to local fallback.
      }
    }
    if (bucket && tenant.status !== "suspended") {
      const secretKey   = await readSecret(bucket.secretRef, "tenant_storage_secret");
      const credentials = getTenantStorageCredentials(bucket.accessKey, secretKey);
      const remote      = await getRemoteObject(bucket.bucketName, key, credentials);
      if (remote) return { bytes: remote.bytes, contentType };
    }
  } catch {
    // Fall through to legacy local STORAGE_ROOT check below.
  }

  // Step 2: Legacy local disk fallback for pre-migration tenants.
  try {
    const bytes = await readStoredFile(key);
    return bytes ? { bytes: new Uint8Array(bytes), contentType } : null;
  } catch (error) {
    // A stored key that is not one we generate is treated as no image.
    if (error instanceof InvalidStorageKeyError) return null;
    throw error;
  }
}
