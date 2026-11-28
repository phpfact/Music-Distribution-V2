/**
 * Test teardown and raw AIStor helpers for scratch buckets and tenant storage.
 * Only touches:
 *   - tenant_buckets rows belonging to the scratch control-plane database (*_test),
 *   - explicit `vt-test-*` scratch buckets registered by test helpers.
 * Never modifies `md-platform` or `md-backups`.
 */
import { randomBytes } from "node:crypto";
import type { Client } from "pg";
import { readSecret } from "@/lib/secrets";
import {
  buildTenantBucketPolicy,
  OWNER_TAG_KEY,
  ownerTagForTenant,
} from "@/lib/storage/buckets";
import {
  attachStorageUserPolicy,
  clearRemoteBucketPolicy,
  createOrUpdateStorageUser,
  deleteCannedPolicy,
  deleteRemoteBucket,
  deleteRemoteObject,
  deleteStorageUser,
  getProvisionerCredentials,
  getRemoteBucketTags,
  listRemoteObjects,
  putCannedPolicy,
  setRemoteBucketTags,
  setStorageUserStatus,
  type StorageCredentials,
} from "@/lib/storage/s3-client";
import { TEST_DATABASE_SUFFIX } from "./database-name";

const TEST_BUCKET_PREFIX = "vt-test-";

function assertTestBucketName(name: string): void {
  if (!name.startsWith(TEST_BUCKET_PREFIX)) {
    throw new Error(`refusing to manage non-test bucket "${name}"`);
  }
}

/**
 * Run a callback with temporary scoped IAM credentials for a `vt-test-*`
 * scratch bucket (created via `md-provisioner`, deleted right afterwards).
 * Works cleanly inside Docker `app` without requiring `MINIO_ROOT_*`.
 */
export async function withScratchBucketCredentials<T>(
  bucketName: string,
  fn: (credentials: StorageCredentials) => Promise<T>,
): Promise<T> {
  assertTestBucketName(bucketName);
  const provisioner = getProvisionerCredentials();
  const suffix      = randomBytes(8).toString("hex");
  const accessKey   = `vt-tmp-${suffix}`;
  const policyName  = `vt-tmp-${suffix}-rw`;
  const secretKey   = randomBytes(24).toString("base64url");

  await putCannedPolicy(policyName, buildTenantBucketPolicy(bucketName), provisioner);
  await createOrUpdateStorageUser(accessKey, secretKey, "enabled", provisioner);
  await attachStorageUserPolicy(accessKey, policyName, provisioner);

  try {
    return await fn({ endpoint: provisioner.endpoint, accessKey, secretKey });
  } finally {
    await deleteStorageUser(accessKey, provisioner).catch(() => undefined);
    await deleteCannedPolicy(policyName, provisioner).catch(() => undefined);
  }
}

async function emptyBucket(bucketName: string, credentials: StorageCredentials): Promise<void> {
  let token: string | undefined;
  for (;;) {
    const listed = await listRemoteObjects(
      bucketName,
      { maxKeys: 1000, ...(token ? { continuationToken: token } : {}) },
      credentials,
    ).catch(() => null);
    if (!listed || listed.objects.length === 0) break;
    for (const object of listed.objects) {
      await deleteRemoteObject(bucketName, object.key, credentials).catch(() => undefined);
    }
    if (!listed.isTruncated || !listed.nextContinuationToken) break;
    token = listed.nextContinuationToken;
  }
}

/**
 * Clean up all AIStor users, policies and automatic buckets recorded in the
 * scratch control database (`*_test`), and strip `md-owner` tags from any
 * manually assigned test buckets owned by scratch tenants.
 */
export async function cleanupScratchStorage(control: Client): Promise<void> {
  const current = await control.query<{ name: string }>("SELECT current_database() AS name");
  if (!current.rows[0]?.name.endsWith(TEST_DATABASE_SUFFIX)) {
    throw new Error("refusing storage cleanup outside the scratch test database");
  }

  const rows = await control.query<{
    tenant_id: string;
    bucket_name: string;
    assignment_mode: string;
    access_key: string;
    policy_name: string;
    secret_ref: string;
  }>(
    `SELECT tenant_id::text AS tenant_id, bucket_name, assignment_mode::text AS assignment_mode,
            access_key, policy_name, secret_ref
     FROM tenant_buckets`,
  );
  if (rows.rows.length === 0) return;
  if (!process.env.AISTOR_PROVISIONER_SECRET_KEY?.trim()) return;

  const provisioner = getProvisionerCredentials();

  for (const row of rows.rows) {
    if (row.assignment_mode === "automatic") {
      const tenantSecret = await readSecret(row.secret_ref, "tenant_storage_secret").catch(() => null);
      if (tenantSecret) {
        await setStorageUserStatus(row.access_key, "enabled", provisioner).catch(() => undefined);
        await emptyBucket(row.bucket_name, {
          endpoint: provisioner.endpoint,
          accessKey: row.access_key,
          secretKey: tenantSecret,
        });
      }
      await deleteStorageUser(row.access_key, provisioner).catch(() => undefined);
      await deleteCannedPolicy(row.policy_name, provisioner).catch(() => undefined);
      await clearRemoteBucketPolicy(row.bucket_name, provisioner).catch(() => undefined);
      await deleteRemoteBucket(row.bucket_name, provisioner).catch(() => undefined);
      continue;
    }

    await deleteStorageUser(row.access_key, provisioner).catch(() => undefined);
    await deleteCannedPolicy(row.policy_name, provisioner).catch(() => undefined);
    const tags: Record<string, string> = await getRemoteBucketTags(
      row.bucket_name,
      provisioner,
    ).catch((): Record<string, string> => ({}));
    if (tags[OWNER_TAG_KEY] === ownerTagForTenant(row.tenant_id)) {
      const remaining = { ...tags };
      delete remaining[OWNER_TAG_KEY];
      await setRemoteBucketTags(row.bucket_name, remaining, provisioner).catch(() => undefined);
    }
  }
}

/** Delete an explicit `vt-test-*` bucket created during manual-mode tests (objects included). */
export async function dropScratchManualBucket(bucketName: string): Promise<void> {
  assertTestBucketName(bucketName);
  const provisioner = getProvisionerCredentials();
  await withScratchBucketCredentials(bucketName, (creds) => emptyBucket(bucketName, creds)).catch(
    () => undefined,
  );
  await clearRemoteBucketPolicy(bucketName, provisioner).catch(() => undefined);
  await deleteRemoteBucket(bucketName, provisioner).catch(() => undefined);
}
