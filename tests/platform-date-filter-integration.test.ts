/**
 * Real-database integration tests verifying backend date-range filtering,
 * grouped status widget counts, directory listing parity, end-of-day UTC
 * inclusivity, RBAC authorization, and tenant isolation across:
 *   - Tenants (`tenants.created_at`)
 *   - Platform Owners (`platform_owners.created_at`)
 *   - Platform Roles (`platform_roles.updated_at` & filtered `usersAssigned`)
 *   - Customer Registrations (`customer_registrations.created_at`)
 */
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getRoleWidgetSummary, listRoleCountRecords, listRoles } from "@/lib/authz/role-service";
import { getSubUserWidgetSummary, listSubUsers } from "@/lib/authz/sub-user-service";
import { getTenantWidgetSummary, listTenants } from "@/lib/tenants/service";
import {
  getRegistrationWidgetSummary,
  listRegistrations,
  rejectRegistration,
  setCustomerAccountStatus,
} from "@/lib/workspace/registrations";
import { closeAppDatabase } from "./support/app-connections";
import {
  clearPlatformTables,
  clearTenantTables,
  connectToTestDatabase,
  insertOwner,
  insertPlatformRole,
  insertTenant,
} from "./support/postgres";
import {
  approvedCustomer,
  closeRbacTenant,
  one,
  openRbacTenant,
  platformActorOf,
  suffix,
  type RbacTenant,
} from "./support/rbac";
import { TenantResources } from "./support/tenant-resources";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 240_000 });

const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";

let control: Client;
let resources: TenantResources;
let tenantA: RbacTenant;
let tenantB: RbacTenant;

let masterOwnerId = "";
let deniedOwnerId = "";

let tenantSlugs: string[] = [];

beforeAll(async () => {
  control = await connectToTestDatabase();
  await clearPlatformTables(control);
  await clearTenantTables(control);
  resources = await TenantResources.open(control);

  masterOwnerId = await insertOwner(control, {
    username: `vt-df-m-${suffix()}`,
    passwordHash: HASH,
  });
  await control.query("UPDATE platform_owners SET is_primary = true WHERE id = $1", [masterOwnerId]);

  const noPrivRole = await insertPlatformRole(control, {
    name: `VT DF Denied ${suffix()}`,
    permissionKeys: ["platform.tenants.view"],
    status: "active",
  });
  deniedOwnerId = await insertOwner(control, {
    username: `vt-df-d-${suffix()}`,
    passwordHash: HASH,
    roleId: noPrivRole,
  });

  // Two real provisioned tenant DBs to verify Customer Registrations isolation & filtering.
  tenantA = await openRbacTenant("dfrega", masterOwnerId);
  tenantB = await openRbacTenant("dfregb", masterOwnerId);
});

afterAll(async () => {
  await closeRbacTenant(tenantA);
  await closeRbacTenant(tenantB);
  await resources?.cleanup();
  await clearTenantTables(control);
  await clearPlatformTables(control);
  await resources?.close();
  await control.end();
  await closeAppDatabase();
});

describe("Platform Tenants date range & consolidated widget aggregation", () => {
  it("filters tenants and widget counts consistently across all 4 date range cases and includes late-night end-date rows", async () => {
    const specs: Array<{ status: "active" | "pending" | "provisioning" | "failed" | "suspended" | "deprovisioning"; at: string }> = [
      { status: "active", at: "2025-10-31T23:59:59.999Z" },
      { status: "pending", at: "2025-11-01T00:00:00.000Z" },
      { status: "provisioning", at: "2025-11-08T12:00:00.000Z" },
      { status: "failed", at: "2025-11-15T23:59:59.999Z" }, // Late-night boundary on End Date
      { status: "suspended", at: "2025-11-16T00:00:00.000Z" },
      { status: "deprovisioning", at: "2025-11-20T09:30:00.000Z" },
    ];

    tenantSlugs = [];
    for (const spec of specs) {
      const slug = `vt-df-${spec.status}-${suffix()}`;
      tenantSlugs.push(slug);
      const id = await insertTenant(control, { slug });
      await control.query("UPDATE tenants SET status = $2::tenant_status, created_at = $3::timestamptz WHERE id = $1", [
        id,
        spec.status,
        spec.at,
      ]);
    }

    // 1. Empty dates => complete dataset (no automatic year/month/today default restriction).
    const allSummary = await getTenantWidgetSummary({ from: "", to: "" });
    const allList    = await listTenants({ q: "", status: "all", page: 1 });
    expect(allSummary.total).toBe(allList.total);
    expect(allSummary.active).toBeGreaterThanOrEqual(1);
    expect(allSummary.pending).toBeGreaterThanOrEqual(1);
    expect(allSummary.provisioning).toBeGreaterThanOrEqual(1);
    expect(allSummary.failed).toBeGreaterThanOrEqual(1);
    expect(allSummary.suspended).toBeGreaterThanOrEqual(1);
    expect(allSummary.deprovisioning).toBeGreaterThanOrEqual(1);
    expect(allSummary.statuses.map((s) => s.status)).toEqual([
      "active",
      "pending",
      "provisioning",
      "failed",
      "suspended",
      "deprovisioning",
    ]);

    // 2. Both Start and End Date (2025-11-01 to 2025-11-15 inclusive):
    // Includes Nov 01 pending, Nov 08 provisioning, AND Nov 15 23:59:59.999Z failed!
    const bothRange = { from: "2025-11-01", to: "2025-11-15" };
    const bothSummary = await getTenantWidgetSummary(bothRange);
    const bothList    = await listTenants({ q: "", status: "all", page: 1, ...bothRange });
    expect(bothSummary.total).toBe(3);
    expect(bothList.total).toBe(3);
    expect(bothSummary.active).toBe(0);
    expect(bothSummary.pending).toBe(1);
    expect(bothSummary.provisioning).toBe(1);
    expect(bothSummary.failed).toBe(1);
    expect(bothSummary.suspended).toBe(0);
    expect(bothSummary.deprovisioning).toBe(0);

    // 3. Start Date only (from 2025-11-08 onwards => provisioning, failed, suspended, deprovisioning + 2 provisioned tenants in 2026)
    const startOnlySummary = await getTenantWidgetSummary({ from: "2025-11-08", to: "" });
    const startOnlyList    = await listTenants({ q: "", status: "all", page: 1, from: "2025-11-08" });
    expect(startOnlySummary.total).toBe(startOnlyList.total);
    expect(startOnlySummary.total).toBe(allSummary.total - 2); // Excludes Oct 31 + Nov 01

    // 4. End Date only (up to 2025-11-15 => Oct 31 active, Nov 01 pending, Nov 08 provisioning, Nov 15 23:59:59.999Z failed)
    const endOnlySummary = await getTenantWidgetSummary({ from: "", to: "2025-11-15" });
    const endOnlyList    = await listTenants({ q: "", status: "all", page: 1, to: "2025-11-15" });
    expect(endOnlySummary.total).toBe(4);
    expect(endOnlyList.total).toBe(4);
    expect(endOnlySummary.active).toBe(1);
    expect(endOnlySummary.failed).toBe(1);
  });
});

describe("Platform Owners & Roles date range + grouped aggregation + authorization", () => {
  it("filters Platform Owners on created_at and preserves RBAC view checks", async () => {
    const master = await platformActorOf(masterOwnerId);
    const denied = await platformActorOf(deniedOwnerId);

    const o1 = await insertOwner(control, { username: `vt-df-o1-${suffix()}`, passwordHash: HASH, status: "active" });
    const o2 = await insertOwner(control, { username: `vt-df-o2-${suffix()}`, passwordHash: HASH, status: "disabled" });
    const o3 = await insertOwner(control, { username: `vt-df-o3-${suffix()}`, passwordHash: HASH, status: "active" });

    await control.query("UPDATE platform_owners SET created_at = '2025-10-20T10:00:00.000Z' WHERE id = $1", [o1]);
    await control.query("UPDATE platform_owners SET created_at = '2025-11-15T23:59:59.999Z' WHERE id = $1", [o2]);
    await control.query("UPDATE platform_owners SET created_at = '2025-11-16T00:00:00.000Z' WHERE id = $1", [o3]);

    // Authorization check: owner without platform.users.view is refused.
    expect(await getSubUserWidgetSummary(denied, { from: "2025-11-01", to: "2025-11-15" })).toMatchObject({
      ok: false,
      reason: "forbidden",
    });

    const filteredSummary = await getSubUserWidgetSummary(master, { from: "2025-11-01", to: "2025-11-15" });
    const filteredList    = await listSubUsers(master, { q: "", status: "all", roleId: null, page: 1, from: "2025-11-01", to: "2025-11-15" });
    expect(filteredSummary.ok && filteredList.ok).toBe(true);
    if (filteredSummary.ok && filteredList.ok) {
      expect(filteredSummary.data.total).toBe(1);
      expect(filteredSummary.data.active).toBe(0);
      expect(filteredSummary.data.suspended).toBe(1);
      expect(filteredList.data.total).toBe(1);
      expect(filteredList.data.rows[0]?.id).toBe(o2);
    }

    // Reset (empty dates) restores complete Platform Owners dataset.
    const resetSummary = await getSubUserWidgetSummary(master, { from: "", to: "" });
    expect(resetSummary.ok && resetSummary.data.total).toBe(
      Number(await one(control, "SELECT count(*)::text AS id FROM platform_owners")),
    );
  });

  it("filters Platform Roles by updated_at and counts assigned users holding matching roles", async () => {
    const master = await platformActorOf(masterOwnerId);

    const roleNovActive = await insertPlatformRole(control, {
      name: `VT DF Role Nov Active ${suffix()}`,
      permissionKeys: ["platform.tenants.view"],
      status: "active",
    });
    const roleNovDisabled = await insertPlatformRole(control, {
      name: `VT DF Role Nov Disabled ${suffix()}`,
      permissionKeys: ["platform.tenants.view"],
      status: "disabled",
    });
    const roleOct = await insertPlatformRole(control, {
      name: `VT DF Role Oct ${suffix()}`,
      permissionKeys: ["platform.tenants.view"],
      status: "active",
    });

    // Created in Oct, updated in Nov (Proves updated_at is filtered rather than created_at).
    await control.query(
      "UPDATE platform_roles SET created_at = '2025-10-01T00:00:00.000Z', updated_at = '2025-11-15T23:59:59.999Z' WHERE id = $1",
      [roleNovActive],
    );
    await control.query(
      "UPDATE platform_roles SET created_at = '2025-10-01T00:00:00.000Z', updated_at = '2025-11-05T14:00:00.000Z' WHERE id = $1",
      [roleNovDisabled],
    );
    await control.query(
      "UPDATE platform_roles SET created_at = '2025-10-01T00:00:00.000Z', updated_at = '2025-10-28T23:59:59.999Z' WHERE id = $1",
      [roleOct],
    );

    const holderInPeriod = await insertOwner(control, {
      username: `vt-df-rh1-${suffix()}`,
      passwordHash: HASH,
      roleId: roleNovActive,
    });
    await insertOwner(control, {
      username: `vt-df-rh2-${suffix()}`,
      passwordHash: HASH,
      roleId: roleOct,
    });

    const range = { from: "2025-11-01", to: "2025-11-15" };
    const summary = await getRoleWidgetSummary(master, range);
    const list    = await listRoles(master, { q: "", status: "all", page: 1, ...range });
    const assignedRecords = await listRoleCountRecords(master, "users_assigned", 1, range);

    expect(summary.ok && list.ok && assignedRecords.ok).toBe(true);
    if (summary.ok && list.ok && assignedRecords.ok && assignedRecords.data.kind === "users") {
      expect(summary.data.total).toBe(2);
      expect(summary.data.active).toBe(1);
      expect(summary.data.disabled).toBe(1);
      expect(list.data.total).toBe(2);
      // Only holderInPeriod holds a role whose updated_at is within Nov 1-15, 2025.
      expect(summary.data.usersAssigned).toBe(1);
      expect(assignedRecords.data.page.total).toBe(1);
      expect(assignedRecords.data.page.rows[0]?.id).toBe(holderInPeriod);
    }
  });
});

describe("Tenant Customer Registrations date range, grouped widget counts & tenant isolation", () => {
  it("filters grouped status counts and listings on created_at inside each tenant database", async () => {
    // 1. Active approved customer at Nov 01 start of day
    const act = await approvedCustomer(tenantA, "DF Active Nov");
    await tenantA.rt.query("UPDATE customer_registrations SET created_at = '2025-11-01T00:00:00.000Z' WHERE id = $1", [
      act.registrationId,
    ]);

    // 2. Suspended approved customer at Nov 15 late night (23:59:59.999Z)
    const susp = await approvedCustomer(tenantA, "DF Suspended Nov");
    await setCustomerAccountStatus(tenantA.ws.db, tenantA.tenant.id, susp.registrationId, "suspend", {
      type: "platform_owner",
      id: masterOwnerId,
    }, null);
    await tenantA.rt.query("UPDATE customer_registrations SET created_at = '2025-11-15T23:59:59.999Z' WHERE id = $1", [
      susp.registrationId,
    ]);

    // 3. Rejected registration on Nov 10
    const rejHandle = `vt-df-rej-${suffix()}`;
    const rejId = await one(
      tenantA.rt,
      `INSERT INTO customer_registrations (id, full_name, email, username, password_hash, account_type, created_at, updated_at)
       VALUES (gen_random_uuid(), 'DF Rejected Nov', $1, $2, '$argon2id$placeholder', 'artist', '2025-11-10T10:00:00.000Z', now()) RETURNING id`,
      [`${rejHandle}@example.com`, rejHandle],
    );
    await rejectRegistration(
      tenantA.ws.db,
      tenantA.tenant.id,
      rejId,
      "Test rejection reason",
      { type: "platform_owner", id: masterOwnerId },
      null,
    );

    // 4. Pending registration outside range (Oct 25 & Nov 16)
    const pendOct = `vt-df-p1-${suffix()}`;
    await one(
      tenantA.rt,
      `INSERT INTO customer_registrations (id, full_name, email, username, password_hash, account_type, created_at, updated_at)
       VALUES (gen_random_uuid(), 'DF Pending Oct', $1, $2, '$argon2id$placeholder', 'artist', '2025-10-25T12:00:00.000Z', now()) RETURNING id`,
      [`${pendOct}@example.com`, pendOct],
    );
    const pendAfter = `vt-df-p2-${suffix()}`;
    await one(
      tenantA.rt,
      `INSERT INTO customer_registrations (id, full_name, email, username, password_hash, account_type, created_at, updated_at)
       VALUES (gen_random_uuid(), 'DF Pending Nov After', $1, $2, '$argon2id$placeholder', 'artist', '2025-11-16T00:00:00.000Z', now()) RETURNING id`,
      [`${pendAfter}@example.com`, pendAfter],
    );

    // Filtered range [2025-11-01, 2025-11-15]
    const range = { from: "2025-11-01", to: "2025-11-15" };
    const filteredSummary = await getRegistrationWidgetSummary(tenantA.ws.db, range);
    const filteredPage    = await listRegistrations(tenantA.ws.db, { q: "", status: "all", page: 1, ...range });

    expect(filteredSummary).toMatchObject({
      pending: 0,
      active: 1,
      suspended: 1,
      rejected: 1,
      total: 3,
    });
    expect(filteredPage.total).toBe(3);

    // Tenant isolation: Tenant B has zero rows in that range (and zero total overall).
    const tenantBSummary = await getRegistrationWidgetSummary(tenantB.ws.db, range);
    const tenantBPage    = await listRegistrations(tenantB.ws.db, { q: "", status: "all", page: 1, ...range });
    expect(tenantBSummary.total).toBe(0);
    expect(tenantBPage.total).toBe(0);

    // Unfiltered (empty dates) shows all 5 Tenant A registrations.
    const fullSummary = await getRegistrationWidgetSummary(tenantA.ws.db);
    const fullPage    = await listRegistrations(tenantA.ws.db, { q: "", status: "all", page: 1 });
    expect(fullSummary).toMatchObject({
      pending: 2,
      active: 1,
      suspended: 1,
      rejected: 1,
      total: 5,
    });
    expect(fullPage.total).toBe(5);
  });
});
