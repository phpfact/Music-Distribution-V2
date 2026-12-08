/**
 * HTTP & API End-to-End Verification for the Centralized Notification Engine
 * (.vibe/memory/notification-engine.md):
 *
 * Covers against the running Next.js server (`E2E_BASE_URL` or `http://127.0.0.1:3000`):
 * - Platform Notification pages RBAC (`/platform/notifications`, `/platform/notifications/new`, `/platform/settings/notifications`)
 * - Universal Bell Inbox UI & API (`/platform/notifications/inbox`, `/api/notifications/inbox?panel=...`)
 * - Service worker route (`/firebase-messaging-sw.js`)
 * - Public Push Config endpoint (`/api/notifications/push/client-config`) never leaks private keys
 * - Tenant Announcement Bar API & Layout rendering strictly limited to Tenant Staff (`/tenant/dashboard`)
 *   and refused/absent on Customer Portal (`/customer/dashboard`, `/api/workspace/announcements` 403)
 * - Signed Email Delivery Webhook endpoint (`/api/notifications/email/delivery-webhook`)
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { request } from "node:http";
import type { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeAppDatabase } from "./support/app-connections";
import {
  clearPlatformTables,
  clearTenantTables,
  connectTo,
  connectToTestDatabase,
  insertOwner,
  insertPlatformRole,
  insertSession,
  masterPlatformRoleId,
  sha256Hex,
} from "./support/postgres";
import { approvedCustomer, closeRbacTenant, openRbacTenant, type RbacTenant } from "./support/rbac";
import { TenantResources } from "./support/tenant-resources";
import { createTestUserSession } from "./support/workspace-session";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 240_000 });

const BASE_URL    = new URL(process.env.E2E_BASE_URL?.trim() || "http://127.0.0.1:3000");
const BASE_DOMAIN = process.env.PLATFORM_BASE_DOMAIN?.trim() || "localhost";
const PORT_SUFFIX = BASE_URL.port ? `:${BASE_URL.port}` : "";
const HASH        = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";
const DENIED      = "You don&#x27;t have access to this page";

let control: Client;
let devDb: Client | undefined;
let resources: TenantResources;
let tenant: RbacTenant;
let tenantHost = "";
let setupError: unknown;

const devCreated = {
  owners: [] as string[],
  roles: [] as string[],
  tenantId: "",
  secretId: "",
  domainIds: [] as string[],
};

let deniedPlatformToken = "";
let fullPlatformToken   = "";
let staffSessionToken   = "";
let customerToken       = "";
let announcementId      = "";
let swNotificationTitle = "";

function sendHttp(opts: {
  hostname?: string;
  path: string;
  method?: string;
  hostHeader?: string;
  cookie?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; location: string | null; body: string; contentType: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: BASE_URL.hostname,
        port: BASE_URL.port || 80,
        path: opts.path,
        method: opts.method ?? "GET",
        headers: {
          Host: opts.hostHeader ?? `${BASE_DOMAIN}${PORT_SUFFIX}`,
          ...(opts.cookie ? { Cookie: opts.cookie } : {}),
          ...(opts.body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(opts.body) } : {}),
          ...(opts.headers ?? {}),
        },
        timeout: 85_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            location: (res.headers.location as string | undefined) ?? null,
            body: Buffer.concat(chunks).toString("utf8"),
            contentType: String(res.headers["content-type"] ?? ""),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("HTTP request timed out")));
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function copyTenantToDev(db: Client): Promise<void> {
  const tRow = (await control.query<{ database_secret_ref: string }>("SELECT database_secret_ref FROM tenants WHERE id = $1", [tenant.tenant.id])).rows[0];
  if (!tRow) throw new Error("tenant row missing");
  const secret = (await control.query("SELECT id, purpose, key_version, nonce, ciphertext, auth_tag FROM secrets WHERE id = $1", [tRow.database_secret_ref])).rows[0];
  await db.query(
    "INSERT INTO secrets (id, purpose, key_version, nonce, ciphertext, auth_tag) VALUES ($1, $2, $3, $4, $5, $6)",
    [secret.id, secret.purpose, secret.key_version, secret.nonce, secret.ciphertext, secret.auth_tag],
  );
  devCreated.secretId = secret.id as string;

  const plan = (await db.query<{ id: string }>("SELECT id FROM plans WHERE is_default LIMIT 1")).rows[0];
  if (!plan) throw new Error("dev DB missing default plan");
  const row     = (await control.query("SELECT * FROM tenants WHERE id = $1", [tenant.tenant.id])).rows[0] as Record<string, unknown>;
  const columns = Object.keys(row);
  await db.query(
    `INSERT INTO tenants (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
    columns.map((c) => (c === "plan_id" ? plan.id : row[c])),
  );
  devCreated.tenantId = tenant.tenant.id;

  const domains = (await control.query("SELECT * FROM tenant_domains WHERE tenant_id = $1", [tenant.tenant.id])).rows as Record<string, unknown>[];
  for (const domain of domains) {
    const keys = Object.keys(domain);
    await db.query(
      `INSERT INTO tenant_domains (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
      keys.map((k) => domain[k]),
    );
    devCreated.domainIds.push(domain.id as string);
    if (domain.type === "subdomain") tenantHost = `${String(domain.hostname)}.${BASE_DOMAIN}${PORT_SUFFIX}`;
  }
  if (!tenantHost) throw new Error("tenant subdomain missing");
}

beforeAll(async () => {
  try {
    if (process.env.PLATFORM_TEST_ORIGINAL_NODE_ENV === "production") {
      throw new Error("refusing to run HTTP suite with NODE_ENV=production");
    }
    const devDatabase = process.env.PLATFORM_TEST_DEV_DATABASE ?? "";
    if (!devDatabase) throw new Error("PLATFORM_TEST_DEV_DATABASE is not set");

    control = await connectToTestDatabase();
    await clearPlatformTables(control);
    await clearTenantTables(control);
    resources = await TenantResources.open(control);

    devDb = await connectTo(devDatabase);
    await masterPlatformRoleId(devDb);

    // 1. Throwaway platform owners in devDb (sessions cleaned up cleanly in afterAll)
    const deniedRoleId = await insertPlatformRole(devDb, {
      name: `E2E Notif Denied ${randomBytes(4).toString("hex")}`,
      permissionKeys: ["platform.tenants.view"],
    });
    devCreated.roles.push(deniedRoleId);

    const deniedOwnerId = await insertOwner(devDb, {
      username: `e2e-notif-denied-${randomBytes(4).toString("hex")}`,
      passwordHash: HASH,
      roleId: deniedRoleId,
    });
    const fullOwnerId = await insertOwner(devDb, {
      username: `e2e-notif-full-${randomBytes(4).toString("hex")}`,
      passwordHash: HASH,
    });
    devCreated.owners.push(deniedOwnerId, fullOwnerId);

    deniedPlatformToken = randomBytes(32).toString("base64url");
    fullPlatformToken   = randomBytes(32).toString("base64url");
    await insertSession(devDb, { ownerId: deniedOwnerId, tokenHash: sha256Hex(deniedPlatformToken) });
    await insertSession(devDb, { ownerId: fullOwnerId, tokenHash: sha256Hex(fullPlatformToken) });

    // 2. Real provisioned scratch tenant copied temporarily into devDb
    tenant = await openRbacTenant("nhttp", fullOwnerId);
    const cust = await approvedCustomer(tenant, "HTTP Customer");
    await copyTenantToDev(devDb);

    staffSessionToken = await createTestUserSession(tenant.ws.db, tenant.tenant.id, tenant.adminId, "tenant");
    customerToken     = await createTestUserSession(tenant.ws.db, tenant.tenant.id, cust.userId, "customer");

    // 3. Seed one isolated Tenant Announcement Bar + one Customer Software Notification directly inside scratch tenant DB
    announcementId      = randomUUID();
    swNotificationTitle = `HTTP Bell Item ${randomBytes(3).toString("hex")}`;
    await tenant.ws.db.tenantAnnouncement.create({
      data: {
        id: announcementId,
        sourceNotificationId: randomUUID(),
        title: "HTTP Tenant Staff Banner Only",
        message: "Visible exclusively on tenant staff workspace.",
        style: "warning",
        priority: 10,
        dismissible: true,
        isActive: true,
      },
    });

    await tenant.ws.db.softwareNotification.create({
      data: {
        sourceNotificationId: randomUUID(),
        userId: cust.userId,
        area: "customer",
        subject: swNotificationTitle,
        description: "Customer-specific software inbox item.",
        notificationType: "general",
        isRead: false,
      },
    });
  } catch (err) {
    setupError = err;
  }
});

beforeEach(() => {
  if (setupError) throw setupError;
});

afterAll(async () => {
  try {
    if (devDb) {
      if (devCreated.domainIds.length > 0) {
        await devDb.query("DELETE FROM tenant_domains WHERE id = ANY($1::uuid[])", [devCreated.domainIds]);
      }
      if (devCreated.tenantId) await devDb.query("DELETE FROM tenants WHERE id = $1", [devCreated.tenantId]);
      if (devCreated.secretId) await devDb.query("DELETE FROM secrets WHERE id = $1", [devCreated.secretId]);
      for (const id of devCreated.owners) await devDb.query("DELETE FROM platform_owners WHERE id = $1", [id]);
      for (const id of devCreated.roles) {
        await devDb.query("DELETE FROM platform_roles WHERE id = $1 AND system_key IS NULL", [id]);
      }
      await devDb.end();
    }
    await closeRbacTenant(tenant);
    await resources?.cleanup();
    await clearTenantTables(control);
    await clearPlatformTables(control);
    await resources?.close();
    await control?.end();
    await closeAppDatabase();
  } catch {
    // Ensure cleanup continues across resources.
  }
});

describe("Platform Console RBAC & Notification Pages", () => {
  it("shows AccessDenied on notification console pages without privileges, but allows Bell Inbox", async () => {
    const deniedCookie = `md_platform_session=${deniedPlatformToken}`;
    for (const path of ["/platform/notifications", "/platform/notifications/new", "/platform/settings/notifications"]) {
      const res = await sendHttp({ path, cookie: deniedCookie });
      expect(res.status).toBe(200);
      expect(res.body).toContain(DENIED);
    }

    const inboxPage = await sendHttp({ path: "/platform/notifications/inbox", cookie: deniedCookie });
    expect(inboxPage.status).toBe(200);
    expect(inboxPage.body).not.toContain(DENIED);

    const inboxApi = await sendHttp({ path: "/api/notifications/inbox?panel=platform", cookie: deniedCookie });
    expect(inboxApi.status).toBe(200);
    expect(JSON.parse(inboxApi.body)).toHaveProperty("unreadCount");
  });

  it("renders Notifications, Create Notification, and Notification Settings for authorized Master Platform owner", async () => {
    const masterCookie = `md_platform_session=${fullPlatformToken}`;
    const listPage     = await sendHttp({ path: "/platform/notifications", cookie: masterCookie });
    expect(listPage.status).toBe(200);
    expect(listPage.body).toContain("Notifications");

    const createPage = await sendHttp({ path: "/platform/notifications/new", cookie: masterCookie });
    expect(createPage.status).toBe(200);
    expect(createPage.body).toContain("Coming Soon");
    expect(createPage.body).toContain("Push Notification");

    const settingsPage = await sendHttp({ path: "/platform/settings/notifications", cookie: masterCookie });
    expect(settingsPage.status).toBe(200);
    expect(settingsPage.body).toContain("Notification Email");
    expect(settingsPage.body).toContain("Support Email");
    expect(settingsPage.body).toContain("Backup Email");
    expect(settingsPage.body).toContain("Push Notification Configuration");
    expect(settingsPage.body).not.toContain("BEGIN PRIVATE KEY");
    expect(settingsPage.body).not.toContain("serviceAccountSecretRef");
  });
});

describe("Tenant vs Customer Panel Isolation & Public Push/Webhook Routes", () => {
  it("serves Firebase Messaging Service Worker and public non-secret push config cleanly", async () => {
    const sw = await sendHttp({ path: "/firebase-messaging-sw.js", hostHeader: tenantHost });
    expect(sw.status).toBe(200);
    expect(sw.contentType).toContain("application/javascript");
    expect(sw.body).toContain("Firebase FCM");

    const unauthInbox = await sendHttp({ path: "/api/notifications/inbox?panel=tenant", hostHeader: tenantHost });
    expect(unauthInbox.status).toBe(401);

    const cfgRes = await sendHttp({
      path: "/api/notifications/push/client-config?panel=customer",
      hostHeader: tenantHost,
      cookie: `md_customer_session=${customerToken}`,
    });
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body).not.toContain("private_key");
  });

  it("shows Announcement Bar to Tenant Staff ONLY and completely hides/blocks it from Customer Portal", async () => {
    const staffCookieStr = `md_tenant_session=${staffSessionToken}`;
    const custCookieStr  = `md_customer_session=${customerToken}`;

    // Tenant staff workspace renders announcement strip & API succeeds
    const tenantDash = await sendHttp({ path: "/tenant/dashboard", hostHeader: tenantHost, cookie: staffCookieStr });
    expect(tenantDash.status).toBe(200);
    expect(tenantDash.body).toContain("HTTP Tenant Staff Banner Only");

    const staffAnnApi = await sendHttp({ path: "/api/workspace/announcements", hostHeader: tenantHost, cookie: staffCookieStr });
    expect(staffAnnApi.status).toBe(200);
    expect(staffAnnApi.body).toContain("HTTP Tenant Staff Banner Only");

    // Customer portal NEVER sees Announcement Bar in HTML and /api/workspace/announcements refuses Customer sessions (401/403)
    const custDash = await sendHttp({ path: "/customer/dashboard", hostHeader: tenantHost, cookie: custCookieStr });
    expect(custDash.status).toBe(200);
    expect(custDash.body).not.toContain("HTTP Tenant Staff Banner Only");

    const custAnnApi = await sendHttp({ path: "/api/workspace/announcements", hostHeader: tenantHost, cookie: custCookieStr });
    expect([401, 403]).toContain(custAnnApi.status);
    expect(custAnnApi.body).not.toContain("HTTP Tenant Staff Banner Only");

    // Customer STILL accesses their own Software Notification Bell inbox page and API
    const custInboxPage = await sendHttp({ path: "/customer/notifications", hostHeader: tenantHost, cookie: custCookieStr });
    expect(custInboxPage.status).toBe(200);
    expect(custInboxPage.body).toContain(swNotificationTitle);

    const custInboxApi = await sendHttp({
      path: "/api/notifications/inbox?panel=customer",
      hostHeader: tenantHost,
      cookie: custCookieStr,
    });
    expect(custInboxApi.status).toBe(200);
    expect(custInboxApi.body).toContain(swNotificationTitle);
  });

  it("rejects unsigned email delivery webhooks cleanly", async () => {
    const payload = JSON.stringify({ providerMessageId: "<nonexistent@msg.test>", event: "delivered" });
    const badRes  = await sendHttp({
      path: "/api/notifications/email/delivery-webhook",
      method: "POST",
      body: payload,
      headers: { "x-notification-signature": "sha256=invalid" },
    });

    const configuredSecret = process.env.EMAIL_DELIVERY_WEBHOOK_SECRET;
    if (configuredSecret && configuredSecret.trim().length >= 16) {
      expect(badRes.status).toBe(401);
      const goodSig = `sha256=${createHmac("sha256", configuredSecret).update(payload, "utf8").digest("hex")}`;
      const goodRes = await sendHttp({
        path: "/api/notifications/email/delivery-webhook",
        method: "POST",
        body: payload,
        headers: { "x-notification-signature": goodSig },
      });
      expect(goodRes.status).toBe(200);
    } else {
      expect(badRes.status).toBe(503);
    }
  });
});

describe("Notification API CSRF, Payload Validation & Same-Origin Guards", () => {
  it("blocks cross-origin mutations (403) and malformed non-object JSON payloads (400)", async () => {
    const platformOrigin = `http://${BASE_DOMAIN}${PORT_SUFFIX}`;
    const staffCookieStr = `md_tenant_session=${staffSessionToken}`;
    const deniedCookie   = `md_platform_session=${deniedPlatformToken}`;

    // Cross-origin CSRF attempts rejected 403 across Inbox, Push, and Announcement Dismiss routes
    const crossInbox = await sendHttp({
      path: "/api/notifications/inbox",
      method: "PATCH",
      cookie: deniedCookie,
      headers: { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
      body: JSON.stringify({ panel: "platform", action: "mark_all_read" }),
    });
    expect(crossInbox.status).toBe(403);

    const crossPush = await sendHttp({
      path: "/api/notifications/push/subscriptions",
      method: "POST",
      hostHeader: tenantHost,
      cookie: staffCookieStr,
      headers: { Origin: "https://evil.example" },
      body: JSON.stringify({ panel: "tenant", token: "valid-token-example-1234567890" }),
    });
    expect(crossPush.status).toBe(403);

    const crossDismiss = await sendHttp({
      path: `/api/workspace/announcements/${encodeURIComponent(announcementId)}/dismiss`,
      method: "POST",
      hostHeader: tenantHost,
      cookie: staffCookieStr,
      headers: { Origin: "https://evil.example" },
    });
    expect(crossDismiss.status).toBe(403);

    // Non-object JSON array rejected 400 cleanly (never 500)
    const nonObjectInbox = await sendHttp({
      path: "/api/notifications/inbox",
      method: "PATCH",
      cookie: deniedCookie,
      headers: { Origin: platformOrigin },
      body: JSON.stringify(["not-an-object"]),
    });
    expect(nonObjectInbox.status).toBe(400);

    // Same-origin valid mutations succeed
    const sameOriginInbox = await sendHttp({
      path: "/api/notifications/inbox",
      method: "PATCH",
      cookie: deniedCookie,
      headers: { Origin: platformOrigin },
      body: JSON.stringify({ panel: "platform", action: "mark_all_read" }),
    });
    expect(sameOriginInbox.status).toBe(200);

    const sameOriginDismiss = await sendHttp({
      path: `/api/workspace/announcements/${encodeURIComponent(announcementId)}/dismiss`,
      method: "POST",
      hostHeader: tenantHost,
      cookie: staffCookieStr,
      headers: { Origin: `http://${tenantHost}` },
    });
    expect(sameOriginDismiss.status).toBe(200);
  });
});

describe("Panel-Scoped Notification & Announcement API Routes (Cookie-Path Safe)", () => {
  it("serves /platform/api/notifications/* on platform host and blocks it on tenant hosts", async () => {
    const masterCookie = `md_platform_session=${fullPlatformToken}`;

    const inboxOk = await sendHttp({ path: "/platform/api/notifications/inbox?page=1&pageSize=6", cookie: masterCookie });
    expect(inboxOk.status).toBe(200);
    expect(JSON.parse(inboxOk.body)).toHaveProperty("unreadCount");

    const pushOk = await sendHttp({ path: "/platform/api/notifications/push/client-config", cookie: masterCookie });
    expect(pushOk.status).toBe(200);
    expect(pushOk.body).not.toContain("private_key");

    const wrongHost = await sendHttp({
      path: "/platform/api/notifications/inbox",
      hostHeader: tenantHost,
      cookie: masterCookie,
    });
    expect(wrongHost.status).toBe(404);
  });

  it("serves /tenant/api/* and /customer/api/* on tenant host with strict panel isolation", async () => {
    const staffCookieStr = `md_tenant_session=${staffSessionToken}`;
    const custCookieStr  = `md_customer_session=${customerToken}`;

    const custInbox = await sendHttp({
      path: "/customer/api/notifications/inbox?page=1&pageSize=6",
      hostHeader: tenantHost,
      cookie: custCookieStr,
    });
    expect(custInbox.status).toBe(200);
    expect(custInbox.body).toContain(swNotificationTitle);

    const custPush = await sendHttp({
      path: "/customer/api/notifications/push/client-config",
      hostHeader: tenantHost,
      cookie: custCookieStr,
    });
    expect(custPush.status).toBe(200);

    // Customer cookie cannot access tenant notifications or tenant announcements
    const custOnTenant = await sendHttp({
      path: "/tenant/api/notifications/inbox",
      hostHeader: tenantHost,
      cookie: custCookieStr,
    });
    expect(custOnTenant.status).toBe(401);

    const custOnTenantAnn = await sendHttp({
      path: "/tenant/api/workspace/announcements",
      hostHeader: tenantHost,
      cookie: custCookieStr,
    });
    expect(custOnTenantAnn.status).toBe(403);

    const staffInbox = await sendHttp({
      path: "/tenant/api/notifications/inbox",
      hostHeader: tenantHost,
      cookie: staffCookieStr,
    });
    expect(staffInbox.status).toBe(200);
  });
});
