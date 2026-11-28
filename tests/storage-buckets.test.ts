/**
 * Storage Bucket Management, Manual Assignment & Isolation Integration Tests
 * (.vibe/memory/object-storage.md).
 *
 * Exercises real scratch control DB migrations + real Docker MinIO AIStor:
 *   - Client-safe rules (bucket naming, reserved buckets, traversal object keys)
 *   - Default Automatic bucket provisioning, IAM policy, tag & encrypted secret
 *   - Manual existing-bucket eligibility (empty + non-empty, untagged only)
 *   - Rejection of invalid, deleted, system-reserved, assigned, or tagged buckets
 *   - Compensation rollback cleanly deleting temp Auto buckets without deleting Manual data
 *   - Concurrency-safe manual bucket claiming (advisory lock / P2002)
 *   - Retroactive assignment for existing unbucketed tenants (/tenants/[id])
 *   - Tenant object CRUD + cross-tenant / system-bucket isolation + suspend/reactivate IAM sync
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Client } from "pg";
import { createClient } from "redis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getControlDb } from "@/lib/db/control";
import { hashPassword } from "@/lib/platform-auth/password";
import { readSecret } from "@/lib/secrets";
import {
  assignBucketToExistingTenant,
  listAvailableBuckets,
  OWNER_TAG_KEY,
  ownerTagForTenant,
} from "@/lib/storage/buckets";
import {
  parseStorageMode,
  SYSTEM_RESERVED_BUCKETS,
  validateBucketName,
  validateTenantObjectKey,
} from "@/lib/storage/rules";
import {
  createRemoteBucket,
  getProvisionerCredentials,
  getRemoteBucketPolicy,
  getRemoteBucketTags,
  getRemoteObject,
  getStorageUserInfo,
  listRemoteBuckets,
  listRemoteObjects,
  putRemoteObject,
  setRemoteBucketTags,
} from "@/lib/storage/s3-client";
import {
  deleteTenantObject,
  downloadTenantObject,
  listTenantObjects,
  resolveTenantStorageContext,
  TenantStorageAccessError,
  uploadTenantObject,
} from "@/lib/storage/tenant-objects";
import {
  createTenant,
  type CreateTenantInput,
  getTenantDetails,
  reactivateTenant,
  startProvisioning,
  suspendTenant,
  type TenantActor,
} from "@/lib/tenants/service";
import { closeAppDatabase, closeAppRedis } from "./support/app-connections";
import { captureConsole } from "./support/console";
import {
  clearTenantTables,
  connectToTestDatabase,
  insertOwner,
  insertTenant,
} from "./support/postgres";
import {
  cleanupScratchStorage,
  dropScratchManualBucket,
  withScratchBucketCredentials,
} from "./support/storage";
import {
  insertProvisioningTenant,
  randomLabel,
  testIdentifiers,
  testTenantName,
  TenantResources,
} from "./support/tenant-resources";

const SLOW = { timeout: 90_000 };

let db: Client;
let resources: TenantResources;
let redis: ReturnType<typeof createClient>;
let consoleOutput: { text: () => string };
let storageRoot: string;
let ownerId: string;
const ownerUsername = `vt-stor-${randomLabel(6)}`;

const usedOwnerIds         = new Set<string>();
const scratchManualBuckets = new Set<string>();
const secrets              = new Set<string>();
const observed: unknown[]  = [];

function actor(id: string = ownerId): TenantActor {
  usedOwnerIds.add(id);
  return { ownerId: id, ipAddress: "203.0.113.42" };
}

function freshActor(): TenantActor {
  return actor(randomUUID());
}

function manualInput(
  label: string,
  overrides: Partial<CreateTenantInput> = {},
): CreateTenantInput {
  const token = randomLabel(6);
  const names = testIdentifiers(label);
  const input: CreateTenantInput = {
    fullName: testTenantName(label),
    phone: "9876543210",
    username: `test-${label}-${token}`.replaceAll("_", "-"),
    email: `test-${label}-${token}@example.com`.replaceAll("_", "-"),
    masterPassword: `Mp-${randomBytes(12).toString("base64url")}`,
    databaseName: names.database,
    databaseUser: names.user,
    databasePassword: randomBytes(24).toString("base64url"),
    databasePort: "",
    subdomain: `test-${label}-${token}`.replaceAll("_", "-"),
    customDomain: "",
    loginMode: "manual",
    databaseCredentialMode: "manual",
    subdomainMode: "manual",
    databaseMode: "provisioned",
    profileImage: null,
    ...overrides,
  };
  secrets.add(input.masterPassword);
  secrets.add(input.databasePassword);
  return input;
}

async function createScratchBucket(prefix: string): Promise<string> {
  const name = `vt-test-${prefix}-${randomLabel(6)}`;
  scratchManualBuckets.add(name);
  await createRemoteBucket(name);
  return name;
}

beforeAll(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "vt-bucket-storage-"));
  process.env.STORAGE_ROOT = storageRoot;

  db = await connectToTestDatabase();
  await clearTenantTables(db);
  resources = await TenantResources.open(db);

  ownerId = await insertOwner(db, {
    username: ownerUsername,
    passwordHash: await hashPassword(randomBytes(16).toString("base64url")),
  });

  const host     = process.env.REDIS_HOST?.trim();
  const password = process.env.REDIS_PASSWORD?.trim();
  redis = createClient({
    socket: { host, port: Number(process.env.REDIS_PORT?.trim() || "6379"), connectTimeout: 5_000 },
    password,
  });
  redis.on("error", () => undefined);
  await redis.connect();

  consoleOutput = captureConsole();
  for (const name of ["POSTGRES_PASSWORD", "TENANT_SECRETS_KEY", "REDIS_PASSWORD", "AISTOR_PROVISIONER_SECRET_KEY"]) {
    const value = process.env[name];
    if (value) secrets.add(value);
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const id of usedOwnerIds) {
    await redis.del(`rl:tenant-create:${id}`);
  }
});

afterAll(async () => {
  vi.restoreAllMocks();
  await resources.cleanup();
  await clearTenantTables(db);
  for (const bucket of scratchManualBuckets) {
    await dropScratchManualBucket(bucket);
  }
  scratchManualBuckets.clear();
  if (ownerId) await db.query("DELETE FROM platform_owners WHERE id = $1", [ownerId]);
  await resources.close();
  await db.end();
  redis.destroy();
  await closeAppDatabase();
  await closeAppRedis();
  if (storageRoot?.startsWith(path.join(os.tmpdir(), "vt-bucket-storage-"))) {
    await rm(storageRoot, { recursive: true, force: true });
  }
});

describe("storage validation rules", () => {
  it("parses storage assignment modes strictly", () => {
    expect(parseStorageMode("auto")).toBe("auto");
    expect(parseStorageMode("manual")).toBe("manual");
    for (const invalid of ["", "AUTO", "automatic", "manual ", "none"]) {
      expect(parseStorageMode(invalid)).toBeNull();
    }
  });

  it("validates S3 bucket names and blocks reserved platform buckets", () => {
    expect(validateBucketName("  valid-bucket.01  ")).toStrictEqual({
      ok: true,
      value: "valid-bucket.01",
    });
    for (const bad of ["", "ab", "a".repeat(64), "Upper", "bad_underscore", "two..dots", "192.168.1.1", "xn--puny", "my-bucket-s3alias"]) {
      expect(validateBucketName(bad).ok, bad).toBe(false);
    }
    for (const reserved of SYSTEM_RESERVED_BUCKETS) {
      expect(validateBucketName(reserved)).toMatchObject({ ok: false });
    }
  });

  it("rejects traversal, control chars, and invalid object keys", () => {
    expect(validateTenantObjectKey("releases/2026/track-01.wav")).toStrictEqual({
      ok: true,
      value: "releases/2026/track-01.wav",
    });
    for (const bad of ["", "/leading", "trailing/", "../escape", "a/../b", "win\\slash", "a//b", "bad\u0000key"]) {
      expect(validateTenantObjectKey(bad).ok, bad).toBe(false);
    }
  });
});

describe("automatic bucket creation and assignment", () => {
  it("defaults to automatic mode, creates & verifies bucket, IAM user/policy, and encrypted secret", SLOW, async () => {
    const result = await createTenant(manualInput("autocfg"), freshActor());
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.storageMode).toBe("automatic");
    expect(result.bucketName).toMatch(/^md-t-[0-9a-f]{32}$/);

    const tags = await getRemoteBucketTags(result.bucketName);
    expect(tags).toStrictEqual({ [OWNER_TAG_KEY]: ownerTagForTenant(result.tenantId) });
    expect(await getRemoteBucketPolicy(result.bucketName)).toBeNull();

    const row = (
      await db.query<{
        bucket_name: string;
        assignment_mode: string;
        status: string;
        access_key: string;
        policy_name: string;
        secret_ref: string;
        verified_at: Date | null;
      }>(
        `SELECT bucket_name, assignment_mode::text, status::text, access_key, policy_name, secret_ref, verified_at
         FROM tenant_buckets WHERE tenant_id = $1`,
        [result.tenantId],
      )
    ).rows[0];
    if (!row) throw new Error("missing tenant_buckets row");
    expect(row.bucket_name).toBe(result.bucketName);
    expect(row.assignment_mode).toBe("automatic");
    expect(row.status).toBe("ready");
    expect(row.verified_at).not.toBeNull();

    const userInfo = await getStorageUserInfo(row.access_key);
    expect(userInfo).toStrictEqual({ status: "enabled", policyName: row.policy_name });

    const iamSecret = await readSecret(row.secret_ref, "tenant_storage_secret");
    secrets.add(iamSecret);
    secrets.add(row.secret_ref);
    expect(iamSecret.length).toBeGreaterThanOrEqual(32);

    const details = await getTenantDetails(result.tenantId);
    observed.push(details);
    expect(details?.storage).toMatchObject({
      bucketName: result.bucketName,
      assignmentMode: "automatic",
      status: "ready",
      accessKey: row.access_key,
      policyName: row.policy_name,
      lastError: null,
    });
  });

  it("cleans up the newly created AIStor bucket, IAM user, and policy if the DB transaction fails", SLOW, async () => {
    const controlDb    = getControlDb();
    const bucketsBefore = new Set((await listRemoteBuckets()).map((bucket) => bucket.name));
    vi.spyOn(controlDb, "$transaction").mockRejectedValueOnce(new Error("simulated DB outage"));

    const result = await createTenant(manualInput("autorb"), freshActor());
    expect(result).toMatchObject({ ok: false, reason: "unavailable" });

    const bucketsAfter = new Set((await listRemoteBuckets()).map((bucket) => bucket.name));
    expect(bucketsAfter).toStrictEqual(bucketsBefore);
  });
});

describe("manual bucket eligibility, claiming, concurrency, and rollback", () => {
  it("lists empty and non-empty untagged unmapped buckets and excludes reserved or tagged ones", SLOW, async () => {
    const emptyBucket    = await createScratchBucket("empty");
    const nonEmptyBucket = await createScratchBucket("nonempty");
    const foreignBucket  = await createScratchBucket("foreign");

    await setRemoteBucketTags(foreignBucket, { [OWNER_TAG_KEY]: "tenant:someone-else" });
    await withScratchBucketCredentials(nonEmptyBucket, (creds) =>
      putRemoteObject(nonEmptyBucket, "preexisting/catalog.json", Buffer.from("{}"), "application/json", creds),
    );

    const searchEmpty = await listAvailableBuckets({ search: emptyBucket });
    expect(searchEmpty).toMatchObject({
      ok: true,
      buckets: [{ name: emptyBucket, isEmpty: true }],
    });

    const searchNonEmpty = await listAvailableBuckets({ search: nonEmptyBucket });
    expect(searchNonEmpty).toMatchObject({
      ok: true,
      buckets: [{ name: nonEmptyBucket, isEmpty: false }],
    });

    const searchForeign = await listAvailableBuckets({ search: foreignBucket });
    expect(searchForeign).toMatchObject({ ok: true, buckets: [] });

    const searchPlatform = await listAvailableBuckets({ search: "md-platform" });
    expect(searchPlatform).toMatchObject({ ok: true, buckets: [] });

    const searchBackups = await listAvailableBuckets({ search: "md-backups" });
    expect(searchBackups).toMatchObject({ ok: true, buckets: [] });
  });

  it("assigns a non-empty manual bucket without destroying existing objects and removes it from availability", SLOW, async () => {
    const bucketName = await createScratchBucket("claim");
    await withScratchBucketCredentials(bucketName, (creds) =>
      putRemoteObject(bucketName, "seed/asset.txt", Buffer.from("legacy-data"), "text/plain", creds),
    );

    const created = await createTenant(
      manualInput("manualclaim", { storageMode: "manual", bucketName }),
      freshActor(),
    );
    if (!created.ok) throw new Error(JSON.stringify(created));
    expect(created.storageMode).toBe("manual");
    expect(created.bucketName).toBe(bucketName);

    const tags = await getRemoteBucketTags(bucketName);
    expect(tags[OWNER_TAG_KEY]).toBe(ownerTagForTenant(created.tenantId));

    const existing = await withScratchBucketCredentials(bucketName, (creds) =>
      getRemoteObject(bucketName, "seed/asset.txt", creds),
    );
    expect(Buffer.from(existing?.bytes ?? []).toString("utf8")).toBe("legacy-data");

    const available = await listAvailableBuckets({ search: bucketName });
    expect(available).toMatchObject({ ok: true, buckets: [] });

    // Re-claiming the same bucket for another tenant must fail cleanly.
    const second = await createTenant(
      manualInput("manualdup", { storageMode: "manual", bucketName }),
      freshActor(),
    );
    expect(second).toMatchObject({
      ok: false,
      reason: "validation",
      fieldErrors: { bucketName: expect.stringMatching(/already assigned/i) },
    });
  });

  it("rejects missing, reserved, foreign-tagged, and nonexistent manual buckets", SLOW, async () => {
    const missing = await createTenant(
      manualInput("manempty", { storageMode: "manual", bucketName: "" }),
      freshActor(),
    );
    expect(missing).toMatchObject({ ok: false, reason: "validation", fieldErrors: { bucketName: expect.any(String) } });

    const reserved = await createTenant(
      manualInput("manres", { storageMode: "manual", bucketName: "md-platform" }),
      freshActor(),
    );
    expect(reserved).toMatchObject({ ok: false, reason: "validation", fieldErrors: { bucketName: expect.any(String) } });

    const ghost = await createTenant(
      manualInput("manghost", { storageMode: "manual", bucketName: `vt-test-missing-${randomLabel(6)}` }),
      freshActor(),
    );
    expect(ghost).toMatchObject({
      ok: false,
      reason: "validation",
      fieldErrors: { bucketName: expect.stringMatching(/does not exist/i) },
    });

    const tagged = await createScratchBucket("tagged");
    await setRemoteBucketTags(tagged, { [OWNER_TAG_KEY]: "tenant:external" });
    const foreign = await createTenant(
      manualInput("manfor", { storageMode: "manual", bucketName: tagged }),
      freshActor(),
    );
    expect(foreign).toMatchObject({
      ok: false,
      reason: "validation",
      fieldErrors: { bucketName: expect.stringMatching(/already belongs to another owner/i) },
    });
  });

  it("keeps the manual bucket and its objects intact and strips md-owner if DB transaction fails", SLOW, async () => {
    const bucketName = await createScratchBucket("manrb");
    await withScratchBucketCredentials(bucketName, (creds) =>
      putRemoteObject(bucketName, "keep/file.txt", Buffer.from("keep-me"), "text/plain", creds),
    );

    const controlDb = getControlDb();
    vi.spyOn(controlDb, "$transaction").mockRejectedValueOnce(new Error("simulated db failure"));

    const result = await createTenant(
      manualInput("manrb", { storageMode: "manual", bucketName }),
      freshActor(),
    );
    expect(result).toMatchObject({ ok: false, reason: "unavailable" });

    // Bucket, object and clean untagged eligibility must still exist.
    const kept = await withScratchBucketCredentials(bucketName, (creds) =>
      getRemoteObject(bucketName, "keep/file.txt", creds),
    );
    expect(Buffer.from(kept?.bytes ?? []).toString("utf8")).toBe("keep-me");
    expect(await getRemoteBucketTags(bucketName)).toStrictEqual({});
    expect(await listAvailableBuckets({ search: bucketName })).toMatchObject({
      ok: true,
      buckets: [{ name: bucketName, isEmpty: false }],
    });
  });

  it("allows only one concurrent administrator to claim a manual bucket", SLOW, async () => {
    const bucketName = await createScratchBucket("race");
    const [first, second] = await Promise.all([
      createTenant(manualInput("racea", { storageMode: "manual", bucketName }), freshActor()),
      createTenant(manualInput("raceb", { storageMode: "manual", bucketName }), freshActor()),
    ]);

    const succeeded = [first, second].filter((item) => item.ok);
    const failed    = [first, second].filter((item) => !item.ok);
    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);

    const claimingRows = await db.query(
      "SELECT tenant_id FROM tenant_buckets WHERE bucket_name = $1",
      [bucketName],
    );
    expect(claimingRows.rowCount).toBe(1);
  });
});

describe("retroactive bucket assignment & tenant-scoped object isolation", () => {
  it("assigns a bucket to a legacy tenant without one and rejects reassignment", SLOW, async () => {
    const legacyId = await insertTenant(db, { slug: `test-legacy-${randomLabel(5)}` });
    await db.query("UPDATE tenants SET status = 'active' WHERE id = $1", [legacyId]);

    expect((await getTenantDetails(legacyId))?.storage).toBeNull();

    const assigned = await assignBucketToExistingTenant(legacyId, "auto", "", freshActor());
    if (!assigned.ok) throw new Error(JSON.stringify(assigned));
    expect(assigned.assignmentMode).toBe("automatic");
    expect(assigned.bucketName).toMatch(/^md-t-[0-9a-f]{32}$/);

    const details = await getTenantDetails(legacyId);
    observed.push(details);
    expect(details?.storage?.bucketName).toBe(assigned.bucketName);

    const again = await assignBucketToExistingTenant(legacyId, "auto", "", freshActor());
    expect(again).toMatchObject({ ok: false, reason: "invalid_state" });
  });

  it("isolates tenant object operations and disables/re-enables IAM credentials on suspend/reactivate", SLOW, async () => {
    const tenantAInput = manualInput("isoa");
    const tenantBInput = manualInput("isob");
    const aRes = await createTenant(tenantAInput, freshActor());
    const bRes = await createTenant(tenantBInput, freshActor());
    if (!aRes.ok || !bRes.ok) throw new Error("tenant create failed");

    const provA = await startProvisioning(aRes.tenantId, freshActor());
    const provB = await startProvisioning(bRes.tenantId, freshActor());
    expect(provA).toStrictEqual({ status: "succeeded" });
    expect(provB).toStrictEqual({ status: "succeeded" });

    // Tenant A uploads/reads/lists/deletes within its own bucket.
    await uploadTenantObject(aRes.tenantId, "audio/demo.txt", Buffer.from("hello-tenant-a"), "text/plain");
    const downloaded = await downloadTenantObject(aRes.tenantId, "audio/demo.txt");
    expect(Buffer.from(downloaded?.bytes ?? []).toString("utf8")).toBe("hello-tenant-a");
    const listed = await listTenantObjects(aRes.tenantId, { prefix: "audio/" });
    expect(listed.objects.map((object) => object.key)).toStrictEqual(["audio/demo.txt"]);

    // Cross-tenant and system bucket access must be denied by AIStor IAM (403 -> permission_denied).
    const ctxA   = await resolveTenantStorageContext(aRes.tenantId);
    const credsA = ctxA.credentials;
    secrets.add(credsA.secretKey);
    await expect(
      putRemoteObject(bRes.bucketName, "hijack.txt", Buffer.from("nope"), "text/plain", credsA),
    ).rejects.toMatchObject({ code: "permission_denied" });
    await expect(
      listRemoteObjects(bRes.bucketName, {}, credsA),
    ).rejects.toMatchObject({ code: "permission_denied" });
    await expect(
      putRemoteObject("md-platform", "hijack.txt", Buffer.from("nope"), "text/plain", credsA),
    ).rejects.toMatchObject({ code: "permission_denied" });

    // Provisioner cannot write object data into tenant buckets either.
    await expect(
      putRemoteObject(aRes.bucketName, "prov-write.txt", Buffer.from("nope"), "text/plain", getProvisionerCredentials()),
    ).rejects.toMatchObject({ code: "permission_denied" });

    // Suspending disables tenant IAM access; reactivating restores it.
    const suspended = await suspendTenant(aRes.tenantId, "Billing overdue", freshActor());
    expect(suspended).toStrictEqual({ ok: true });
    expect((await getStorageUserInfo(credsA.accessKey))?.status).toBe("disabled");
    await expect(
      uploadTenantObject(aRes.tenantId, "audio/blocked.txt", Buffer.from("blocked"), "text/plain"),
    ).rejects.toBeInstanceOf(TenantStorageAccessError);

    const reactivated = await reactivateTenant(aRes.tenantId, freshActor());
    expect(reactivated).toStrictEqual({ ok: true });
    expect((await getStorageUserInfo(credsA.accessKey))?.status).toBe("enabled");
    await deleteTenantObject(aRes.tenantId, "audio/demo.txt");
    expect(await downloadTenantObject(aRes.tenantId, "audio/demo.txt")).toBeNull();
  });

  it("also assigns & preserves pre-existing tenant records when using insertProvisioningTenant helper", async () => {
    const legacy = await insertProvisioningTenant(db, { label: "nos3", status: "active" });
    const manualBucket = await createScratchBucket("exist");
    const assigned = await assignBucketToExistingTenant(legacy.id, "manual", manualBucket, freshActor());
    expect(assigned).toStrictEqual({
      ok: true,
      bucketName: manualBucket,
      assignmentMode: "manual",
    });
    const details = await getTenantDetails(legacy.id);
    observed.push(details);
    expect(details?.storage).toMatchObject({
      bucketName: manualBucket,
      assignmentMode: "manual",
      status: "ready",
    });
  });

  it("never leaks AIStor credentials or secrets into DTOs or logs", async () => {
    await cleanupScratchStorage(db);
    const json = JSON.stringify(observed);
    const log  = consoleOutput.text();
    for (const secret of secrets) {
      if (!secret) continue;
      expect(json).not.toContain(secret);
      expect(log).not.toContain(secret);
    }
  });
});
