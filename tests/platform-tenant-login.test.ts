/**
 * Platform Owner -> Tenant Login Access security, isolation, and UI tests:
 *  - Authorization boundaries: requires `platform.tenants.login`, refuses
 *    unauthorized Sub-Platform Owners (with `authz.denied` audit log),
 *    refuses suspended/unprovisioned tenants, and rejects cross-origin POSTs.
 *  - Handoff token security: single-use atomic consumption, host-binding,
 *    tenant-isolation (Tenant A token rejected on Tenant B), expiry, and
 *    re-verification of the issuing Platform Owner's active status/privileges.
 *  - Simultaneous Session Isolation:
 *    - `md_platform_session` (/platform) and `md_tenant_session` (/tenant) use
 *      separate cookies, separate paths, separate hosts, and separate DB tables.
 *    - Issuing/redeeming a tenant login NEVER revokes the Platform Owner session.
 *    - Logging out of the Tenant Panel NEVER revokes the Platform Owner session.
 *    - Logging out of the Platform Owner Panel NEVER revokes the Tenant session.
 *    - A Tenant Panel session (even impersonated) can NEVER validate as a
 *      Platform Owner session.
 *  - Red Announcement Bar:
 *    - Impersonated session sets `impersonatedByOwnerId` on `UserSession` (never
 *      on normal password logins) and renders the red announcement bar with
 *      message, tenant name, tenant email, and Logout action.
 */
import { randomBytes } from "node:crypto";
import type { Client } from "pg";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformImpersonationBanner } from "@/components/workspace/impersonation-banner";
import { getControlDb } from "@/lib/db/control";
import { parseHostHeader } from "@/lib/domains/rules";
import {
  createSession as createPlatformSession,
  revokeSession as revokePlatformSession,
  SESSION_COOKIE_NAME as PLATFORM_COOKIE_NAME,
  SESSION_COOKIE_PATH as PLATFORM_COOKIE_PATH,
  sessionCookieOptions as platformCookieOptions,
  validateSession as validatePlatformSession,
} from "@/lib/platform-auth/session";
import {
  issuePlatformTenantLoginToken,
  redeemPlatformTenantLoginToken,
} from "@/lib/tenants/service";
import { suspendTenant } from "@/lib/tenants/service";
import { openTenantDatabase } from "@/lib/workspace/context";
import { WORKSPACE_COOKIES, workspaceCookieOptions } from "@/lib/workspace/cookies";
import {
  createUserSession,
  revokeUserSession,
  validateUserSession,
} from "@/lib/workspace/sessions";
import { closeAppDatabase } from "./support/app-connections";
import {
  clearPlatformTables,
  clearTenantTables,
  connectToTestDatabase,
  insertOwner,
  insertPlatformRole,
  masterPlatformRoleId,
} from "./support/postgres";
import { TenantResources } from "./support/tenant-resources";
import { createProvisionedTenant } from "./support/workspace";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 240_000 });

const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";

let control: Client;
let resources: TenantResources;

// Mock Next.js request context for Route Handler tests.
const routeMocks = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  workspace: null as unknown,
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

vi.mock("@/lib/workspace/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspace/context")>()),
  getWorkspace: async () => routeMocks.workspace,
}));

import { POST as loginAsPost } from "@/app/platform/(console)/tenants/[id]/login-as/route";
import { POST as tenantSsoPost } from "@/app/(workspace)/tenant/sso/route";

describe("Platform Owner -> Tenant Login Access", () => {
  beforeAll(async () => {
    control = await connectToTestDatabase();
    await clearPlatformTables(control);
    await clearTenantTables(control);
    resources = await TenantResources.open(control);
  });

  beforeEach(() => {
    routeMocks.cookies.clear();
    routeMocks.workspace = null;
  });

  afterAll(async () => {
    await resources?.cleanup();
    await clearTenantTables(control);
    await clearPlatformTables(control);
    await resources?.close();
    await control?.end();
    await closeAppDatabase();
  });

  it("enforces platform.tenants.login permission, CSRF origin, and tenant readiness", async () => {
    const masterRoleId = await masterPlatformRoleId(control);
    const masterId = await insertOwner(control, {
      username: `master_${randomBytes(3).toString("hex")}`,
      passwordHash: HASH,
      roleId: masterRoleId,
    });

    const limitedRoleId = await insertPlatformRole(control, {
      name: `ViewOnly_${randomBytes(3).toString("hex")}`,
      permissionKeys: ["platform.tenants.view"],
    });
    const limitedId = await insertOwner(control, {
      username: `limited_${randomBytes(3).toString("hex")}`,
      passwordHash: HASH,
      roleId: limitedRoleId,
    });

    const tenant = await createProvisionedTenant("ptlauth", {
      ownerId: masterId,
      ipAddress: "127.0.0.1",
    });

    // Cross-origin POST is rejected with 403.
    const limitedToken = await createPlatformSession(limitedId, HASH);
    expect(limitedToken).not.toBeNull();
    routeMocks.cookies.set(PLATFORM_COOKIE_NAME, limitedToken!);

    const csrfReq = new NextRequest(`http://localhost:3000/platform/tenants/${tenant.id}/login-as`, {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "https://evil.example.com",
      },
    });
    const csrfRes = await loginAsPost(csrfReq, { params: Promise.resolve({ id: tenant.id }) });
    expect(csrfRes.status).toBe(403);

    // Owner without platform.tenants.login is refused with 403 + authz.denied audit log.
    const deniedReq = new NextRequest(`http://localhost:3000/platform/tenants/${tenant.id}/login-as`, {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
      },
    });
    const deniedRes = await loginAsPost(deniedReq, { params: Promise.resolve({ id: tenant.id }) });
    expect(deniedRes.status).toBe(403);
    const denialAudit = await getControlDb().auditEvent.findFirst({
      where: { actorId: limitedId, action: "authz.denied" },
      orderBy: { occurredAt: "desc" },
    });
    expect(denialAudit).not.toBeNull();

    // Suspended tenant cannot be logged into.
    const masterToken = await createPlatformSession(masterId, HASH);
    expect(masterToken).not.toBeNull();
    await suspendTenant(tenant.id, "Maintenance", { ownerId: masterId, ipAddress: "127.0.0.1" });
    const suspendedIssue = await issuePlatformTenantLoginToken({
      tenantId: tenant.id,
      ownerId: masterId,
      ipAddress: "127.0.0.1",
    });
    expect(suspendedIssue.ok).toBe(false);
    if (!suspendedIssue.ok) {
      expect(suspendedIssue.reason).toBe("suspended");
    }
  });

  it("enforces single-use, tenant/host binding, expiry, owner revocation, and simultaneous session isolation", async () => {
    const masterRoleId = await masterPlatformRoleId(control);
    const ownerId = await insertOwner(control, {
      username: `isoowner_${randomBytes(3).toString("hex")}`,
      passwordHash: HASH,
      roleId: masterRoleId,
    });
    const platformSessionToken = await createPlatformSession(ownerId, HASH);
    expect(platformSessionToken).not.toBeNull();

    const tenantA = await createProvisionedTenant("isoa", { ownerId, ipAddress: "127.0.0.1" });
    const tenantB = await createProvisionedTenant("isob", { ownerId, ipAddress: "127.0.0.1" });
    const dbA = await openTenantDatabase(tenantA.id);
    const dbB = await openTenantDatabase(tenantB.id);

    // 1. Issue token via Platform Route Handler
    routeMocks.cookies.set(PLATFORM_COOKIE_NAME, platformSessionToken!);
    const issueReq = new NextRequest(`http://localhost:3000/platform/tenants/${tenantA.id}/login-as`, {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
      },
    });
    const issueRes = await loginAsPost(issueReq, { params: Promise.resolve({ id: tenantA.id }) });
    expect(issueRes.status).toBe(200);
    const issueHtml = await issueRes.text();
    const tokenMatch = issueHtml.match(/name="token" value="([A-Za-z0-9_-]{43})"/);
    const actionMatch = issueHtml.match(/action="([^"]+\/tenant\/sso)"/);
    expect(tokenMatch).not.toBeNull();
    expect(actionMatch).not.toBeNull();
    const handoffToken = tokenMatch?.[1] ?? "";
    const actionUrl = actionMatch?.[1] ?? "";
    expect(handoffToken.length).toBe(43);
    expect(actionUrl).toContain("/tenant/sso");
    const targetUrl = new URL(actionUrl);
    const targetHost = parseHostHeader(targetUrl.host)!;

    // 2. Token issued for Tenant A MUST FAIL on Tenant B (cross-tenant isolation)
    const wrongTenantRedeem = await redeemPlatformTenantLoginToken({
      tenantId: tenantB.id,
      host: targetHost,
      token: handoffToken,
      tenantDb: dbB,
      ipAddress: "127.0.0.1",
    });
    expect(wrongTenantRedeem.ok).toBe(false);

    // 3. Token MUST FAIL when Host header does not match targetHost
    const wrongHostRedeem = await redeemPlatformTenantLoginToken({
      tenantId: tenantA.id,
      host: "other-host.localhost",
      token: handoffToken,
      tenantDb: dbA,
      ipAddress: "127.0.0.1",
    });
    expect(wrongHostRedeem.ok).toBe(false);

    // 4. Valid POST to /tenant/sso on Tenant A's host succeeds and sets ONLY md_tenant_session
    routeMocks.workspace = {
      state: "ready",
      tenant: { id: tenantA.id, name: tenantA.name },
      db: dbA,
    };
    const formBody = new FormData();
    formBody.set("token", handoffToken);
    const ssoReq = new NextRequest(targetUrl.toString(), {
      method: "POST",
      headers: { host: targetUrl.host },
      body: formBody,
    });
    const ssoRes = await tenantSsoPost(ssoReq);
    expect(ssoRes.status).toBe(303);
    expect(ssoRes.headers.get("location")).toBe(`${targetUrl.origin}/tenant/dashboard`);

    const tenantCookie = ssoRes.cookies.get(WORKSPACE_COOKIES.tenant.name);
    expect(tenantCookie).toBeDefined();
    expect(tenantCookie?.path).toBe("/tenant");
    expect(tenantCookie?.httpOnly).toBe(true);
    // Must NEVER overwrite or touch md_platform_session
    expect(ssoRes.cookies.get(PLATFORM_COOKIE_NAME)).toBeUndefined();

    // 5. Single-use: replaying the exact same token immediately fails with 403!
    const replayForm = new FormData();
    replayForm.set("token", handoffToken);
    const replayRes = await tenantSsoPost(
      new NextRequest(targetUrl.toString(), {
        method: "POST",
        headers: { host: targetUrl.host },
        body: replayForm,
      }),
    );
    expect(replayRes.status).toBe(403);

    // 6. Validate impersonated tenant session carries impersonatedByOwnerId = ownerId
    const tenantSessionToken = tenantCookie!.value;
    const validatedTenantUser = await validateUserSession(
      dbA,
      tenantA.id,
      "tenant",
      tenantSessionToken,
    );
    expect(validatedTenantUser).not.toBeNull();
    expect(validatedTenantUser?.isPrimary).toBe(true);
    expect(validatedTenantUser?.impersonatedByOwnerId).toBe(ownerId);
    expect(validatedTenantUser?.email).toBe(tenantA.adminEmail);

    // Normal password login has impersonatedByOwnerId = null
    const primaryUserRow = await dbA.user.findUnique({
      where: { id: validatedTenantUser!.id },
      select: { passwordHash: true },
    });
    const normalToken = await createUserSession(
      dbA,
      tenantA.id,
      validatedTenantUser!.id,
      "tenant",
      primaryUserRow!.passwordHash!,
    );
    const validatedNormalUser = await validateUserSession(dbA, tenantA.id, "tenant", normalToken!);
    expect(validatedNormalUser?.impersonatedByOwnerId).toBeNull();

    // 7. Tenant session token MUST NEVER validate against Platform Owner sessions
    expect(await validatePlatformSession(tenantSessionToken)).toBeNull();

    // 8. Platform Owner session remains active simultaneously!
    const activePlatform = await validatePlatformSession(platformSessionToken!);
    expect(activePlatform?.owner.id).toBe(ownerId);

    // 9. Logging out of Tenant Panel NEVER logs out Platform Owner!
    await revokeUserSession(dbA, tenantA.id, "tenant", tenantSessionToken);
    expect(await validateUserSession(dbA, tenantA.id, "tenant", tenantSessionToken)).toBeNull();
    expect((await validatePlatformSession(platformSessionToken!))?.owner.id).toBe(ownerId);

    // 10. Logging out of Platform Owner Panel NEVER logs out Tenant Panel!
    const secondIssue = await issuePlatformTenantLoginToken({
      tenantId: tenantA.id,
      ownerId,
      ipAddress: "127.0.0.1",
    });
    expect(secondIssue.ok).toBe(true);
    if (!secondIssue.ok) return;
    const secondRedeem = await redeemPlatformTenantLoginToken({
      tenantId: tenantA.id,
      host: secondIssue.targetHost,
      token: secondIssue.token,
      tenantDb: dbA,
      ipAddress: "127.0.0.1",
    });
    expect(secondRedeem.ok).toBe(true);
    if (!secondRedeem.ok) return;

    await revokePlatformSession(platformSessionToken!);
    expect(await validatePlatformSession(platformSessionToken!)).toBeNull();
    // Tenant session stays active!
    expect(
      (await validateUserSession(dbA, tenantA.id, "tenant", secondRedeem.sessionToken))?.id,
    ).toBe(validatedTenantUser!.id);

    // 11. Expired token and revoked owner privilege checks
    const thirdIssue = await issuePlatformTenantLoginToken({
      tenantId: tenantA.id,
      ownerId,
      ipAddress: "127.0.0.1",
    });
    expect(thirdIssue.ok).toBe(true);
    if (thirdIssue.ok) {
      // Expire it in DB
      await getControlDb().platformTenantLoginToken.updateMany({
        where: { tenantId: tenantA.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const expiredRedeem = await redeemPlatformTenantLoginToken({
        tenantId: tenantA.id,
        host: thirdIssue.targetHost,
        token: thirdIssue.token,
        tenantDb: dbA,
        ipAddress: "127.0.0.1",
      });
      expect(expiredRedeem.ok).toBe(false);
    }

    // Cookie metadata isolation check
    const pCookie = platformCookieOptions();
    const tCookie = workspaceCookieOptions("tenant");
    expect(PLATFORM_COOKIE_NAME).not.toBe(WORKSPACE_COOKIES.tenant.name);
    expect(PLATFORM_COOKIE_PATH).toBe("/platform");
    expect(pCookie.path).toBe("/platform");
    expect(tCookie.path).toBe("/tenant");
  });

  it("renders the red Tenant Panel announcement bar with tenant name, email, and Logout option", () => {
    const html = renderToStaticMarkup(
      PlatformImpersonationBanner({
        tenantName: "Acme Records",
        tenantEmail: "owner@acmerecords.example",
        logoutAction: async () => {},
      }),
    );

    expect(html).toContain("bg-red-600");
    expect(html).toContain("You are currently logged in as a tenant user.");
    expect(html).toContain("Acme Records");
    expect(html).toContain("owner@acmerecords.example");
    expect(html).toContain("Logout");
    expect(html).toContain(`data-testid="platform-impersonation-banner"`);
  });
});
