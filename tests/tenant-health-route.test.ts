/**
 * Authenticated Platform Owner health endpoint tests (`POST /platform/tenants/[id]/health`):
 *  - Rejects cross-origin requests (403), unauthenticated callers (401), and
 *    Sub-Platform Owners without `platform.tenants.view` (403 + `authz.denied`).
 *  - Rejects invalid tenant UUIDs (404), unknown tenants (404), and invalid
 *    service payloads (400).
 *  - Executes real independent health checks scoped strictly to the requested
 *    tenant id, without exposing database or storage secrets.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Client } from "pg";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSession as createPlatformSession,
  SESSION_COOKIE_NAME as PLATFORM_COOKIE_NAME,
} from "@/lib/platform-auth/session";
import { closeAppDatabase, closeAppRedis } from "./support/app-connections";
import {
  clearPlatformTables,
  clearTenantTables,
  connectToTestDatabase,
  insertOwner,
  insertPlatformRole,
  insertTenant,
  masterPlatformRoleId,
} from "./support/postgres";
import { randomLabel, TenantResources } from "./support/tenant-resources";
import { createProvisionedTenant } from "./support/workspace";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 240_000 });

const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";

let control: Client;
let resources: TenantResources;

const routeMocks = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = routeMocks.cookies.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
    set: (name: string, value: string) => {
      routeMocks.cookies.set(name, value);
    },
    delete: (opts: { name: string } | string) => {
      const name = typeof opts === "string" ? opts : opts.name;
      routeMocks.cookies.delete(name);
    },
  }),
  headers: async () => new Headers({ host: "localhost:3000" }),
}));

import { POST as tenantHealthPost } from "@/app/platform/(console)/tenants/[id]/health/route";

function makeRequest(tenantId: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost:3000/platform/tenants/${tenantId}/health`, {
    method: "POST",
    headers: {
      host: "localhost:3000",
      origin: "http://localhost:3000",
      "content-type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /platform/tenants/[id]/health", () => {
  beforeAll(async () => {
    control = await connectToTestDatabase();
    await clearPlatformTables(control);
    await clearTenantTables(control);
    resources = await TenantResources.open(control);
  });

  beforeEach(() => {
    routeMocks.cookies.clear();
  });

  afterAll(async () => {
    await resources?.cleanup();
    await clearTenantTables(control);
    await clearPlatformTables(control);
    await resources?.close();
    await control?.end();
    await closeAppDatabase();
    await closeAppRedis();
  });

  it("enforces same-origin, authentication, RBAC, and payload validation", async () => {
    const masterRoleId = await masterPlatformRoleId(control);
    const masterId = await insertOwner(control, {
      username: `hlth_master_${randomBytes(3).toString("hex")}`,
      passwordHash: HASH,
      roleId: masterRoleId,
    });

    const noTenantsRoleId = await insertPlatformRole(control, {
      name: `NoTenantView_${randomBytes(3).toString("hex")}`,
      permissionKeys: ["platform.roles.view"],
    });
    const restrictedId = await insertOwner(control, {
      username: `hlth_restricted_${randomBytes(3).toString("hex")}`,
      passwordHash: HASH,
      roleId: noTenantsRoleId,
    });

    const tenantId = await insertTenant(control, { slug: `test-route-${randomLabel(5)}` });

    // 1. Unauthenticated -> 401
    const unauthRes = await tenantHealthPost(makeRequest(tenantId, { service: "database" }), {
      params: Promise.resolve({ id: tenantId }),
    });
    expect(unauthRes.status).toBe(401);

    // 2. Cross-origin -> 403
    const masterToken = await createPlatformSession(masterId, HASH);
    expect(masterToken).not.toBeNull();
    routeMocks.cookies.set(PLATFORM_COOKIE_NAME, masterToken!);

    const csrfRes = await tenantHealthPost(
      makeRequest(tenantId, { service: "database" }, { origin: "https://evil.example.com" }),
      { params: Promise.resolve({ id: tenantId }) },
    );
    expect(csrfRes.status).toBe(403);

    // 3. Missing platform.tenants.view -> 403 + authz.denied
    const restrictedToken = await createPlatformSession(restrictedId, HASH);
    routeMocks.cookies.set(PLATFORM_COOKIE_NAME, restrictedToken!);

    const deniedRes = await tenantHealthPost(makeRequest(tenantId, { service: "database" }), {
      params: Promise.resolve({ id: tenantId }),
    });
    expect(deniedRes.status).toBe(403);
    const denials = await control.query(
      "SELECT action FROM audit_events WHERE actor_id = $1 AND action = 'authz.denied'",
      [restrictedId],
    );
    expect(denials.rowCount).toBeGreaterThanOrEqual(1);

    // 4. Invalid UUID and nonexistent tenant -> 404
    routeMocks.cookies.set(PLATFORM_COOKIE_NAME, masterToken!);
    const badIdRes = await tenantHealthPost(makeRequest("not-a-uuid", { service: "database" }), {
      params: Promise.resolve({ id: "not-a-uuid" }),
    });
    expect(badIdRes.status).toBe(404);

    const missingId = randomUUID();
    const missingRes = await tenantHealthPost(makeRequest(missingId, { service: "database" }), {
      params: Promise.resolve({ id: missingId }),
    });
    expect(missingRes.status).toBe(404);

    // 5. Invalid service -> 400
    const badServiceRes = await tenantHealthPost(makeRequest(tenantId, { service: "redis" }), {
      params: Promise.resolve({ id: tenantId }),
    });
    expect(badServiceRes.status).toBe(400);
  });

  it("checks independent services for the target tenant without leaking credentials", async () => {
    const masterRoleId = await masterPlatformRoleId(control);
    const masterId = await insertOwner(control, {
      username: `hlth_ok_${randomBytes(3).toString("hex")}`,
      passwordHash: HASH,
      roleId: masterRoleId,
    });
    const masterToken = await createPlatformSession(masterId, HASH);
    routeMocks.cookies.set(PLATFORM_COOKIE_NAME, masterToken!);

    const tenant = await createProvisionedTenant("hlthrt", {
      ownerId: masterId,
      ipAddress: "127.0.0.1",
    });

    const [dbRes, storageRes, liveRes] = await Promise.all([
      tenantHealthPost(makeRequest(tenant.id, { service: "database" }), {
        params: Promise.resolve({ id: tenant.id }),
      }),
      tenantHealthPost(makeRequest(tenant.id, { service: "storage" }), {
        params: Promise.resolve({ id: tenant.id }),
      }),
      tenantHealthPost(makeRequest(tenant.id, { service: "live_domain" }), {
        params: Promise.resolve({ id: tenant.id }),
      }),
    ]);

    expect(dbRes.status).toBe(200);
    expect(storageRes.status).toBe(200);
    expect(liveRes.status).toBe(200);

    const dbBody      = await dbRes.json();
    const storageBody = await storageRes.json();
    const liveBody    = await liveRes.json();

    expect(dbBody).toMatchObject({ ok: true, service: "database", status: "healthy" });
    expect(storageBody).toMatchObject({ ok: true, service: "storage", status: "healthy" });
    expect(liveBody).toMatchObject({ ok: true, service: "live_domain", status: "unknown" });

    // Verify no secrets or tenant admin password leak into responses.
    const serialized = JSON.stringify([dbBody, storageBody, liveBody]);
    expect(serialized).not.toContain(tenant.adminPassword);
    expect(serialized).not.toContain("secretRef");
    expect(serialized).not.toContain("accessKey");
  });
});
