/**
 * Test teardown and raw AIStor helpers for scratch buckets and tenant storage.
 * Only touches:
 *   - tenant_buckets rows belonging to the scratch control-plane database (*_test),
 *   - explicit `vt-test-*` scratch buckets registered by test helpers.
 * Never modifies `md-platform` or `md-backups`.
 */
import type { Client } from "pg";
import { getEnv } from "@/lib/env";
import { readSecret } from "@/lib/secrets";
import { OWNER_TAG_KEY, ownerTagForTenant } from "@/lib/storage/buckets";
import {
  clearRemoteBucketPolicy,
  deleteCannedPolicy,
  deleteRemoteBucket,
  deleteRemoteObject,
  deleteStorageUser,
  getProvisionerCredentials,
  getRemoteBucketTags,
  listRemoteObjects,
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

export function rootStorageCredentials(): StorageCredentials | null {
  const accessKey = process.env.MINIO_ROOT_USER?.trim();
  const secretKey = process.env.MINIO_ROOT_PASSWORD?.trim();
  if (!accessKey || !secretKey) return null;
  const { aistor } = getEnv();
  const scheme = aistor.useSsl ? "https" : "http";
  return { endpoint: `${scheme}://${aistor.host}:${aistor.port}`, accessKey, secretKey };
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

  const root        = rootStorageCredentials();
  const provisioner = getProvisionerCredentials();

  for (const row of rows.rows) {
    if (row.assignment_mode === "automatic") {
      if (root) {
        await emptyBucket(row.bucket_name, root);
      } else {
        const tenantSecret = await readSecret(row.secret_ref, "tenant_storage_secret").catch(() => null);
        if (tenantSecret) {
          await setStorageUserStatus(row.access_key, "enabled", provisioner).catch(() => undefined);
          await emptyBucket(row.bucket_name, {
            endpoint: provisioner.endpoint,
            accessKey: row.access_key,
            secretKey: tenantSecret,
          });
        }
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
  const creds = rootStorageCredentials() ?? getProvisionerCredentials();
  await emptyBucket(bucketName, creds);
  await clearRemoteBucketPolicy(bucketName, creds).catch(() => undefined);
  await deleteRemoteBucket(bucketName, creds).catch(() => undefined);
}
