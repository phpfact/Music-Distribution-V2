/**
 * End-to-end SSR HTTP verification over plain HTTP against the running dev
 * server (`http://127.0.0.1:3000`) for all 5 Platform Owner pages:
 *   - /platform/dashboard
 *   - /platform/tenants
 *   - /platform/users
 *   - /platform/roles
 *   - /platform/tenants/<id>/registrations (when an active dev tenant exists)
 *
 * Verifies DateRangeFilter trigger & active label rendering, separated individual
 * StatCards / summary widgets (zero consolidated widgets or colored status bars),
 * preservation of unrelated cards (`Subscription Plans`, `Open Support Requests`,
 * `Users assigned`), and cleanup of throwaway owner/session.
 */
import { randomBytes } from "node:crypto";
import type { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectTo, insertOwner, insertSession, sha256Hex } from "./support/postgres";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const BASE_URL       = (process.env.E2E_BASE_URL?.trim() || "http://127.0.0.1:3000").replace(/\/+$/, "");
const SESSION_COOKIE = "md_platform_session";
const HASH           = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";

let devDb: Client | undefined;
let setupError: unknown;
let masterOwnerId = "";
let masterToken   = "";
let activeTenantId: string | null = null;

async function getHtml(pathname: string): Promise<{ status: number; body: string }> {
  const response = await fetch(`${BASE_URL}${pathname}`, {
    headers: { Cookie: `${SESSION_COOKIE}=${masterToken}` },
    redirect: "manual",
    signal: AbortSignal.timeout(85_000),
  });
  return { status: response.status, body: await response.text() };
}

beforeAll(async () => {
  try {
    if (process.env.PLATFORM_TEST_ORIGINAL_NODE_ENV === "production") {
      throw new Error("refusing to run HTTP suite with NODE_ENV=production");
    }
    const devDatabase = process.env.PLATFORM_TEST_DEV_DATABASE ?? "";
    if (!devDatabase) throw new Error("PLATFORM_TEST_DEV_DATABASE is not set");
    devDb = await connectTo(devDatabase);

    masterOwnerId = await insertOwner(devDb, {
      username: `e2e-df-${randomBytes(5).toString("hex")}`,
      passwordHash: HASH,
    });
    masterToken = randomBytes(32).toString("base64url");
    await insertSession(devDb, { ownerId: masterOwnerId, tokenHash: sha256Hex(masterToken) });

    const tenantRow = await devDb.query<{ id: string }>(
      "SELECT id FROM tenants WHERE status = 'active' AND schema_status = 'current' ORDER BY created_at DESC LIMIT 1",
    );
    activeTenantId = tenantRow.rows[0]?.id ?? null;
  } catch (error) {
    setupError = error;
  }
});

beforeEach(() => {
  if (setupError) throw setupError;
});

afterAll(async () => {
  try {
    if (devDb && masterOwnerId) {
      await devDb.query("DELETE FROM platform_owners WHERE id = $1", [masterOwnerId]);
    }
  } finally {
    await devDb?.end();
  }
});

describe("Platform Owner SSR routes render DateRangeFilter & separate individual metric cards cleanly", () => {
  it("renders /platform/dashboard with separate tenant StatCards, DateRangeFilter, and preserved unrelated metrics", async () => {
    const res = await getHtml("/platform/dashboard?from=2025-11-01&to=2025-11-15");
    expect(res.status).toBe(200);
    expect(res.body).toContain('data-testid="date-range-trigger"');
    expect(res.body).toContain("01 Nov 2025 – 15 Nov 2025");
    expect(res.body).not.toContain('data-testid="consolidated-entity-widget"');
    expect(res.body).not.toContain('data-testid="status-progress-bar"');
    expect(res.body).toContain("Total Tenants");
    expect(res.body).toContain("Active Tenants");
    expect(res.body).toContain("Subscription Plans");
    expect(res.body).toContain("Open Support Requests");
  });

  it("renders /platform/tenants with DateRangeFilter and 4 separate tenant StatCards", async () => {
    const res = await getHtml("/platform/tenants?from=2025-11-01&to=2025-11-15");
    expect(res.status).toBe(200);
    expect(res.body).toContain('data-testid="date-range-trigger"');
    expect(res.body).toContain("01 Nov 2025 – 15 Nov 2025");
    expect(res.body).not.toContain('data-testid="consolidated-entity-widget"');
    expect(res.body).toContain("Total tenants");
    expect(res.body).toContain("Active");
    expect(res.body).toContain("Suspended");
    expect(res.body).toContain("Pending setup");
  });

  it("renders /platform/users with DateRangeFilter and separate Sub-Platform Owners cards", async () => {
    const res = await getHtml("/platform/users?from=2025-11-01&to=2025-11-15");
    expect(res.status).toBe(200);
    expect(res.body).toContain('data-testid="date-range-trigger"');
    expect(res.body).toContain("01 Nov 2025 – 15 Nov 2025");
    expect(res.body).not.toContain('data-testid="consolidated-entity-widget"');
    expect(res.body).toContain("Total Sub-Platform Owners");
    expect(res.body).toContain("Active");
    expect(res.body).toContain("Suspended");
  });

  it("renders /platform/roles with DateRangeFilter and 4 separate RolesSummary cards", async () => {
    const res = await getHtml("/platform/roles?from=2025-11-01&to=2025-11-15");
    expect(res.status).toBe(200);
    expect(res.body).toContain('data-testid="date-range-trigger"');
    expect(res.body).toContain("01 Nov 2025 – 15 Nov 2025");
    expect(res.body).not.toContain('data-testid="consolidated-entity-widget"');
    expect(res.body).toContain("Total roles");
    expect(res.body).toContain("Active");
    expect(res.body).toContain("Disabled");
    expect(res.body).toContain("Users assigned");
    expect(res.body).toContain("Holders of roles in period");

    const unfiltered = await getHtml("/platform/roles");
    expect(unfiltered.status).toBe(200);
    expect(unfiltered.body).toContain("Every user holds exactly one role");
    expect(unfiltered.body).toContain("Master Platform");
  });

  it("renders /platform/tenants/<id>/registrations with DateRangeFilter and 5 separate RegistrationSummaryCards", async () => {
    if (!activeTenantId) return;
    const res = await getHtml(`/platform/tenants/${activeTenantId}/registrations?from=2025-11-01&to=2025-11-15`);
    expect(res.status).toBe(200);
    expect(res.body).toContain('data-testid="date-range-trigger"');
    expect(res.body).toContain("01 Nov 2025 – 15 Nov 2025");
    expect(res.body).not.toContain('data-testid="consolidated-entity-widget"');
    expect(res.body).toContain("Pending");
    expect(res.body).toContain("Active");
    expect(res.body).toContain("Suspended");
    expect(res.body).toContain("Rejected");
    expect(res.body).toContain("Total");
  });

  it("renders /platform/notifications with 5 separate notification StatCards", async () => {
    const res = await getHtml("/platform/notifications");
    expect(res.status).toBe(200);
    expect(res.body).not.toContain('data-testid="consolidated-entity-widget"');
    expect(res.body).toContain("Total Notifications");
    expect(res.body).toContain("Completed");
    expect(res.body).toContain("Partially Failed");
    expect(res.body).toContain("Failed");
    expect(res.body).toContain("Queued / Processing");
  });
});
