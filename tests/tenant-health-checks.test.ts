/**
 * Live diagnostic health checks for a tenant's PostgreSQL database and MinIO
 * AIStor storage connection (`src/lib/tenants/service/health.ts` &
 * `src/lib/storage/buckets.ts`).
 */
import { randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Client } from "pg";
import { createClient } from "redis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { hashPassword } from "@/lib/platform-auth/password";
import {
  createRemoteBucket,
  deleteRemoteBucket,
  setRemoteBucketTags,
} from "@/lib/storage/s3-client";
import {
  checkTenantDatabaseHealth,
  checkTenantLiveDomainHealth,
  checkTenantServiceHealth,
  checkTenantStorageHealth,
  checkTenantTestingDomainHealth,
  reactivateTenant,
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
  insertProvisioningTenant,
  randomLabel,
  TenantResources,
} from "./support/tenant-resources";
import { createProvisionedTenant } from "./support/workspace";

const SLOW = { timeout: 90_000 };

let db: Client;
let resources: TenantResources;
let redis: ReturnType<typeof createClient>;
let consoleOutput: { text: () => string };
let storageRoot: string;
let ownerId: string;

const secrets           = new Set<string>();
const observed: unknown[] = [];

function actor(): TenantActor {
  return { ownerId, ipAddress: "203.0.113.55" };
}

beforeAll(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "vt-health-storage-"));
  process.env.STORAGE_ROOT = storageRoot;

  db = await connectToTestDatabase();
  await clearTenantTables(db);
  resources = await TenantResources.open(db);

  ownerId = await insertOwner(db, {
    username: `vt-health-${randomLabel(6)}`,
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
  for (const name of [
    "POSTGRES_PASSWORD",
    "TENANT_SECRETS_KEY",
    "REDIS_PASSWORD",
    "AISTOR_PROVISIONER_SECRET_KEY",
  ]) {
    const value = process.env[name];
    if (value) secrets.add(value);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.restoreAllMocks();
  await resources.cleanup();
  await clearTenantTables(db);
  if (ownerId) await db.query("DELETE FROM platform_owners WHERE id = $1", [ownerId]);
  await resources.close();
  await db.end();
  redis.destroy();
  await closeAppDatabase();
  await closeAppRedis();
  if (storageRoot?.startsWith(path.join(os.tmpdir(), "vt-health-storage-"))) {
    await rm(storageRoot, { recursive: true, force: true });
  }
});

describe("checkTenantDatabaseHealth & checkTenantStorageHealth", () => {
  it("returns not_found for unknown or malformed tenant ids", async () => {
    for (const bad of ["not-a-uuid", randomUUID()]) {
      expect(await checkTenantDatabaseHealth(bad)).toMatchObject({ ok: false, reason: "not_found" });
      expect(await checkTenantStorageHealth(bad)).toMatchObject({ ok: false, reason: "not_found" });
    }
  });

  it("reports healthy for both Postgres DB and MinIO AIStor on an active provisioned tenant", SLOW, async () => {
    const tenant = await createProvisionedTenant("hlthok", actor());
    secrets.add(tenant.adminPassword);

    const dbRes = await checkTenantDatabaseHealth(tenant.id);
    const s3Res = await checkTenantStorageHealth(tenant.id);
    observed.push(dbRes, s3Res);

    expect(dbRes).toMatchObject({
      ok: true,
      status: "healthy",
      latencyMs: expect.any(Number),
    });
    expect(s3Res).toMatchObject({
      ok: true,
      status: "healthy",
      latencyMs: expect.any(Number),
    });
  });

  it("reports unhealthy for DB when database is missing/unconfigured, while checking AIStor server when unbucketed", SLOW, async () => {
    const unconfiguredId = await insertTenant(db, { slug: `test-nocred-${randomLabel(5)}` });
    const dbMissing = await checkTenantDatabaseHealth(unconfiguredId);
    observed.push(dbMissing);
    expect(dbMissing).toMatchObject({
      ok: true,
      status: "unhealthy",
      latencyMs: null,
    });

    // Unbucketed tenant checks MinIO server reachability gracefully.
    const s3Server = await checkTenantStorageHealth(unconfiguredId);
    observed.push(s3Server);
    expect(s3Server).toMatchObject({
      ok: true,
      status: "healthy",
      message: expect.stringMatching(/Connected to MinIO AIStor server/i),
    });

    // Tenant with configured DB row whose database was never provisioned returns unhealthy.
    const ghostDb = await insertProvisioningTenant(db, { label: "noghost", status: "failed" });
    secrets.add(ghostDb.databasePassword);
    const dbGhostRes = await checkTenantDatabaseHealth(ghostDb.id);
    observed.push(dbGhostRes);
    expect(dbGhostRes).toMatchObject({
      ok: true,
      status: "unhealthy",
    });
  });

  it("handles suspended tenants safely and reports unhealthy if MinIO bucket or tag breaks", SLOW, async () => {
    const tenant = await createProvisionedTenant("hlthsus", actor());
    secrets.add(tenant.adminPassword);

    const row = (
      await db.query<{ bucket_name: string }>(
        "SELECT bucket_name FROM tenant_buckets WHERE tenant_id = $1",
        [tenant.id],
      )
    ).rows[0];
    if (!row) throw new Error("expected tenant_buckets row");

    // Suspended tenant stays healthy for expected suspended state.
    expect(await suspendTenant(tenant.id, "Audit hold", actor())).toStrictEqual({ ok: true });
    const suspendedHealth = await checkTenantStorageHealth(tenant.id);
    observed.push(suspendedHealth);
    expect(suspendedHealth).toMatchObject({
      ok: true,
      status: "healthy",
      message: expect.stringMatching(/disabled while suspended/i),
    });

    expect(await reactivateTenant(tenant.id, actor())).toStrictEqual({ ok: true });

    // Strip ownership tag -> storage health check reports unhealthy.
    await setRemoteBucketTags(row.bucket_name, {});
    const untagged = await checkTenantStorageHealth(tenant.id);
    observed.push(untagged);
    expect(untagged).toMatchObject({
      ok: true,
      status: "unhealthy",
      message: expect.stringMatching(/ownership tag/i),
    });

    // Delete bucket -> reports missing bucket unhealthy.
    await deleteRemoteBucket(row.bucket_name);
    const deleted = await checkTenantStorageHealth(tenant.id);
    observed.push(deleted);
    expect(deleted).toMatchObject({
      ok: true,
      status: "unhealthy",
      message: expect.stringMatching(/does not exist on MinIO/i),
    });

    // Recreate so teardown cleanup has no 404 noise.
    await createRemoteBucket(row.bucket_name).catch(() => undefined);
  });

  it("reports unhealthy when MinIO or Postgres server is unreachable", SLOW, async () => {
    const tenant = await createProvisionedTenant("hlthdown", actor());
    secrets.add(tenant.adminPassword);

    // Simulate unreachable port on tenant DB row.
    await db.query("UPDATE tenants SET database_port = 1 WHERE id = $1", [tenant.id]);
    const dbDown = await checkTenantDatabaseHealth(tenant.id);
    observed.push(dbDown);
    expect(dbDown).toMatchObject({ ok: true, status: "unhealthy" });

    // Simulate unreachable MinIO AIStor via fetch rejection.
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    const s3Down = await checkTenantStorageHealth(tenant.id);
    observed.push(s3Down);
    expect(s3Down).toMatchObject({
      ok: true,
      status: "unhealthy",
      message: expect.stringMatching(/Could not establish connection to MinIO AIStor/i),
    });
  });

  it("never leaks secrets in health check responses or logs", () => {
    const json = JSON.stringify(observed);
    const log  = consoleOutput.text();
    for (const secret of secrets) {
      if (!secret) continue;
      expect(json).not.toContain(secret);
      expect(log).not.toContain(secret);
    }
  });
});

describe("checkTenantTestingDomainHealth & checkTenantLiveDomainHealth", () => {
  it("returns not_found for unknown or malformed tenant ids", async () => {
    for (const bad of ["not-a-uuid", randomUUID()]) {
      expect(await checkTenantTestingDomainHealth(bad)).toMatchObject({ ok: false, reason: "not_found" });
      expect(await checkTenantLiveDomainHealth(bad)).toMatchObject({ ok: false, reason: "not_found" });
      expect(await checkTenantServiceHealth(bad, "testing_domain")).toMatchObject({ ok: false, reason: "not_found" });
    }
  });

  it("evaluates testing domain health across active, pending, missing, and failing probes", SLOW, async () => {
    const tenant = await createProvisionedTenant("hlthdom", actor());
    secrets.add(tenant.adminPassword);

    // Healthy when active subdomain responds 200.
    const okRes = await checkTenantTestingDomainHealth(tenant.id, {
      httpProbe: async () => ({ ok: true, statusCode: 200, protocol: "http" }),
    });
    expect(okRes).toMatchObject({
      ok: true,
      status: "healthy",
      latencyMs: expect.any(Number),
      message: expect.stringMatching(/HTTP 200/i),
    });

    // Unhealthy when HTTP returns 500 or times out.
    const errRes = await checkTenantTestingDomainHealth(tenant.id, {
      httpProbe: async () => ({ ok: true, statusCode: 500, protocol: "http" }),
    });
    expect(errRes).toMatchObject({
      ok: true,
      status: "unhealthy",
      message: expect.stringMatching(/HTTP 500/i),
    });

    const timeoutRes = await checkTenantTestingDomainHealth(tenant.id, {
      httpProbe: async () => ({ ok: false, reason: "timeout", message: "The testing domain request timed out." }),
    });
    expect(timeoutRes).toMatchObject({
      ok: true,
      status: "unhealthy",
      message: expect.stringMatching(/timed out/i),
    });

    // Pending subdomain responds 200 -> unknown (awaiting verification).
    await db.query("UPDATE tenant_domains SET status = 'pending' WHERE tenant_id = $1 AND type = 'subdomain'", [
      tenant.id,
    ]);
    const pendingRes = await checkTenantTestingDomainHealth(tenant.id, {
      httpProbe: async () => ({ ok: true, statusCode: 200, protocol: "http" }),
    });
    expect(pendingRes).toMatchObject({
      ok: true,
      status: "unknown",
      message: expect.stringMatching(/awaiting setup verification/i),
    });

    // Missing subdomain row -> unhealthy.
    await db.query("DELETE FROM tenant_domains WHERE tenant_id = $1 AND type = 'subdomain'", [tenant.id]);
    const missingRes = await checkTenantTestingDomainHealth(tenant.id);
    expect(missingRes).toMatchObject({
      ok: true,
      status: "unhealthy",
      latencyMs: null,
    });
  });

  it("evaluates live domain health for unconfigured, DNS-failing, TLS-failing, pending, and active domains", SLOW, async () => {
    const tenant = await createProvisionedTenant("hlthlive", actor());
    secrets.add(tenant.adminPassword);

    // No custom domain configured -> unknown (not configured).
    const unconfigured = await checkTenantLiveDomainHealth(tenant.id);
    expect(unconfigured).toMatchObject({
      ok: true,
      status: "unknown",
      latencyMs: null,
      message: expect.stringMatching(/No live domain is configured/i),
    });

    // Insert an active custom domain.
    await db.query(
      `INSERT INTO tenant_domains (id, tenant_id, type, hostname, status)
       VALUES ($1, $2, 'custom', $3, 'active')`,
      [randomUUID(), tenant.id, `live-${randomLabel(5)}.example.com`],
    );

    const healthyLive = await checkTenantLiveDomainHealth(tenant.id, {
      dnsResolver: { lookup: async () => ["93.184.216.34"], resolveTxt: async () => [] },
      httpProbe: async () => ({ ok: true, statusCode: 200, protocol: "https" }),
    });
    expect(healthyLive).toMatchObject({
      ok: true,
      status: "healthy",
      latencyMs: expect.any(Number),
      message: expect.stringMatching(/HTTP 200/i),
    });

    // DNS failure -> unhealthy.
    const dnsFail = await checkTenantLiveDomainHealth(tenant.id, {
      dnsResolver: {
        lookup: async () => {
          const err = new Error("ENOTFOUND") as Error & { code?: string };
          err.code = "ENOTFOUND";
          throw err;
        },
        resolveTxt: async () => [],
      },
    });
    expect(dnsFail).toMatchObject({
      ok: true,
      status: "unhealthy",
      message: expect.stringMatching(/could not be resolved/i),
    });

    // SSRF guard: cloud metadata IP 169.254.169.254 is blocked without making an external HTTP call.
    const metadataBlocked = await checkTenantLiveDomainHealth(tenant.id, {
      dnsResolver: { lookup: async () => ["169.254.169.254"], resolveTxt: async () => [] },
    });
    expect(metadataBlocked).toMatchObject({
      ok: true,
      status: "unhealthy",
      message: expect.stringMatching(/unsupported or restricted IP/i),
    });

    // TLS failure -> unhealthy.
    const tlsFail = await checkTenantLiveDomainHealth(tenant.id, {
      dnsResolver: { lookup: async () => ["93.184.216.34"], resolveTxt: async () => [] },
      httpProbe: async () => ({ ok: false, reason: "tls", message: "TLS/SSL certificate verification failed." }),
    });
    expect(tlsFail).toMatchObject({
      ok: true,
      status: "unhealthy",
      message: expect.stringMatching(/TLS\/SSL/i),
    });

    // Pending custom domain returning 404 -> unhealthy with verification hint.
    await db.query("UPDATE tenant_domains SET status = 'pending' WHERE tenant_id = $1 AND type = 'custom'", [
      tenant.id,
    ]);
    const pending404 = await checkTenantLiveDomainHealth(tenant.id, {
      dnsResolver: { lookup: async () => ["93.184.216.34"], resolveTxt: async () => [] },
      httpProbe: async () => ({ ok: true, statusCode: 404, protocol: "https" }),
    });
    expect(pending404).toMatchObject({
      ok: true,
      status: "unhealthy",
      message: expect.stringMatching(/HTTP 404.*verification/i),
    });

    // Dispatcher tags the requested service accurately.
    const dispatched = await checkTenantServiceHealth(tenant.id, "live_domain", {
      dnsResolver: { lookup: async () => ["93.184.216.34"], resolveTxt: async () => [] },
      httpProbe: async () => ({ ok: true, statusCode: 200, protocol: "https" }),
    });
    expect(dispatched).toMatchObject({ ok: true, service: "live_domain", status: "unknown" });
  });

  it("performs real loopback HTTP probes against a live HTTP server for testing domains", SLOW, async () => {
    const tenant = await createProvisionedTenant("hlthreal", actor());
    secrets.add(tenant.adminPassword);

    let nextStatus = 200;
    let seenHost   = "";
    const server = http.createServer((req, res) => {
      seenHost = req.headers.host ?? "";
      res.statusCode = nextStatus;
      res.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const okRes = await checkTenantTestingDomainHealth(tenant.id, { localPort: port });
      expect(okRes).toMatchObject({ ok: true, status: "healthy", latencyMs: expect.any(Number) });
      expect(seenHost).toContain(".localhost:");

      nextStatus = 503;
      const failRes = await checkTenantTestingDomainHealth(tenant.id, { localPort: port });
      expect(failRes).toMatchObject({
        ok: true,
        status: "unhealthy",
        message: expect.stringMatching(/HTTP 503/i),
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Port closed -> unreachable -> unhealthy.
    const downRes = await checkTenantTestingDomainHealth(tenant.id, { localPort: port });
    expect(downRes).toMatchObject({ ok: true, status: "unhealthy" });
  });
});
