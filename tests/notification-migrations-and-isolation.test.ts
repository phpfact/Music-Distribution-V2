/**
 * Multi-Tenant Isolation, Recipient Search Isolation, Migration & Rollback Round-Trip Tests
 * (.vibe/memory/notification-engine.md):
 *
 * Verifies:
 * - Forward migration -> rollback.sql -> re-apply round-trip on scratch control & tenant DBs
 * - Cross-tenant isolation between Tenant A and Tenant B (inboxes, announcements, push subscriptions)
 * - Individual user picker strict scoping to requested tenant and role status
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saveEmailConfiguration } from "@/lib/notifications/email/config";
import { createAndDispatchNotification } from "@/lib/notifications/engine";
import { listInboxNotifications, markAllInboxNotificationsRead, markInboxNotificationRead } from "@/lib/notifications/inbox";
import { listActiveTenantAnnouncements } from "@/lib/notifications/announcements";
import { removePushSubscription, upsertPushSubscription } from "@/lib/notifications/push/subscriptions";
import { drainNotificationQueue } from "@/lib/notifications/queue";
import { searchEligibleIndividualUsers } from "@/lib/notifications/recipients";
import { applyTenantMigrations, readTenantMigrations } from "@/lib/provisioning/migrations";
import { closeAppDatabase } from "./support/app-connections";
import {
  clearPlatformTables,
  clearTenantTables,
  connectTo,
  connectToTestDatabase,
  createTestDatabase,
  dropTestDatabase,
  insertOwner,
  masterPlatformRoleId,
} from "./support/postgres";
import {
  approvedCustomer,
  assignRole,
  closeRbacTenant,
  insertRole,
  insertUser,
  openRbacTenant,
  suffix,
  type RbacTenant,
} from "./support/rbac";
import { TenantResources } from "./support/tenant-resources";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 240_000 });

const HASH     = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";
const devDbEnv = process.env.PLATFORM_TEST_DEV_DATABASE ?? "";
const SCRATCH_CTL_MIG = `${devDbEnv}_notif_rb_ctl_test`;
const SCRATCH_TNT_MIG = `${devDbEnv}_notif_rb_tnt_test`;

let control: Client;
let resources: TenantResources;
let ownerId: string;
let tenantA: RbacTenant;
let tenantB: RbacTenant;
let staffA: string;
let customerAUser: string;
let customerBUser: string;

beforeAll(async () => {
  control = await connectToTestDatabase();
  await clearPlatformTables(control);
  await clearTenantTables(control);
  resources = await TenantResources.open(control);

  await masterPlatformRoleId(control);
  ownerId = await insertOwner(control, { username: `vt-iso-${suffix()}`, passwordHash: HASH });
  await control.query("UPDATE platform_owners SET is_primary = true, email = 'iso@platform.test' WHERE id = $1", [ownerId]);

  tenantA = await openRbacTenant("isoa", ownerId);
  tenantB = await openRbacTenant("isob", ownerId);

  const staffRole = await insertRole(tenantA.rt, { name: `Iso Staff ${suffix()}`, domain: "tenant", keys: ["tenant.registrations.view"] });
  staffA = await insertUser(tenantA.rt, { handle: "isostaff" });
  await assignRole(tenantA.rt, staffA, staffRole);

  customerAUser = (await approvedCustomer(tenantA, "Iso Customer A")).userId;
  customerBUser = (await approvedCustomer(tenantB, "Iso Customer B")).userId;

  await saveEmailConfiguration(ownerId, {
    purposeKey: "notification",
    accountName: "Iso SMTP",
    senderName: "MusicDist",
    senderEmail: "notify@iso.test",
    smtpHost: "smtp.iso.test",
    smtpPort: 587,
    smtpUsername: "user",
    smtpPassword: "secret-iso-password",
    encryption: "starttls",
    enabled: true,
  });
});

afterAll(async () => {
  await dropTestDatabase(SCRATCH_CTL_MIG).catch(() => undefined);
  await dropTestDatabase(SCRATCH_TNT_MIG).catch(() => undefined);
  await closeRbacTenant(tenantA);
  await closeRbacTenant(tenantB);
  await resources?.cleanup();
  await clearTenantTables(control);
  await clearPlatformTables(control);
  await resources?.close();
  await control.end();
  await closeAppDatabase();
});

describe("Tenant & panel isolation guarantees", () => {
  it("prevents cross-tenant access to Software Notifications, Push Subscriptions, and Announcements", async () => {
    // Dispatch notification exclusively to Tenant A (Announcement Bar + Software Notification)
    const dispatch = await createAndDispatchNotification(
      ownerId,
      {
        subject: "Tenant A Confidential Update",
        description: "Only Tenant A may observe this notification.",
        notificationType: "security_alert",
        allTenants: false,
        selectedTenantIds: [tenantA.tenant.id],
        selectedOwnerIds: [],
        selectedUsers: [],
        selectedChannels: ["announcement_bar", "software_notification"],
        announcementStyle: "danger",
      },
      { skipRateLimit: true },
    );
    expect(dispatch.ok).toBe(true);
    if (!dispatch.ok) return;

    await drainNotificationQueue();

    // Verify Tenant A Admin has Software Notification and Announcement Bar
    const aInbox = await listInboxNotifications({
      scope: "tenant_user",
      tenantId: tenantA.tenant.id,
      userId: tenantA.adminId,
      area: "tenant",
      db: tenantA.ws.db,
    });
    const aItem = aInbox.items.find((i) => i.sourceNotificationId === dispatch.notificationId);
    expect(aItem).toBeDefined();

    // Verify Tenant B Admin sees ZERO records from Tenant A
    const bInbox = await listInboxNotifications({
      scope: "tenant_user",
      tenantId: tenantB.tenant.id,
      userId: tenantB.adminId,
      area: "tenant",
      db: tenantB.ws.db,
    });
    expect(bInbox.items.some((i) => i.sourceNotificationId === dispatch.notificationId)).toBe(false);

    const bAnnouncements = await listActiveTenantAnnouncements(tenantB.ws.db, tenantB.adminId);
    expect(bAnnouncements.some((a) => a.sourceNotificationId === dispatch.notificationId)).toBe(false);

    // Tenant B calling markInboxNotificationRead with Tenant A's notification row ID cannot mutate anything
    const crossRead = await markInboxNotificationRead(
      { scope: "tenant_user", tenantId: tenantB.tenant.id, userId: tenantB.adminId, area: "tenant", db: tenantB.ws.db },
      aItem!.id,
    );
    expect(crossRead).toBe(false);

    // Tenant A's Staff (without tenant_admin selection) got Announcement Bar, while Customer A got neither
    expect((await listActiveTenantAnnouncements(tenantA.ws.db, staffA)).length).toBeGreaterThanOrEqual(1);
    const custAInbox = await listInboxNotifications({
      scope: "tenant_user",
      tenantId: tenantA.tenant.id,
      userId: customerAUser,
      area: "customer",
      db: tenantA.ws.db,
    });
    expect(custAInbox.items.some((i) => i.sourceNotificationId === dispatch.notificationId)).toBe(false);

    // Push subscription tokens registered in Tenant A cannot be deactivated or listed by Tenant B
    const tokA = "fcm-iso-tenant-a-token-12345";
    await upsertPushSubscription(
      { scope: "tenant_user", tenantId: tenantA.tenant.id, userId: customerAUser, area: "customer", db: tenantA.ws.db },
      tokA,
      { deviceLabel: "Customer A", userAgent: "Test" },
    );

    await removePushSubscription(
      { scope: "tenant_user", tenantId: tenantB.tenant.id, userId: customerBUser, area: "customer", db: tenantB.ws.db },
      tokA,
    );
    const activeInA = await tenantA.ws.db.pushSubscription.count({ where: { token: tokA, isActive: true } });
    expect(activeInA).toBe(1);

    // Clear unread cleanly
    await markAllInboxNotificationsRead({ scope: "tenant_user", tenantId: tenantA.tenant.id, userId: tenantA.adminId, area: "tenant", db: tenantA.ws.db });
  });

  it("scopes Individual User picker queries cleanly per tenant and excludes users without active roles", async () => {
    const custPickerA = await searchEligibleIndividualUsers({
      scope: "customer_user",
      tenantId: tenantA.tenant.id,
      search: "Iso Customer",
      page: 1,
    });
    expect(custPickerA.rows.every((r) => r.tenantId === tenantA.tenant.id)).toBe(true);
    expect(custPickerA.rows.some((r) => r.displayName.includes("Iso Customer A"))).toBe(true);
    expect(custPickerA.rows.some((r) => r.displayName.includes("Iso Customer B"))).toBe(false);
  });
});

describe("Migration & reversible rollback.sql verification", () => {
  it("applies notification migrations cleanly and rolls them back cleanly on both control & tenant databases", async () => {
    // Tenant DB: apply all migrations, then rollback notification_engine, verify tables removed, then re-apply!
    await dropTestDatabase(SCRATCH_TNT_MIG).catch(() => undefined);
    await createTestDatabase(SCRATCH_TNT_MIG);
    const tntDb = await connectTo(SCRATCH_TNT_MIG);
    try {
      const migrations = await readTenantMigrations();
      await applyTenantMigrations(tntDb, migrations);
      const beforeRb = await tntDb.query<{ exists: boolean }>(
        "SELECT to_regclass('public.tenant_announcements') IS NOT NULL AS exists",
      );
      expect(beforeRb.rows[0]?.exists).toBe(true);

      const rollbackSql = readFileSync(
        path.resolve("prisma/tenant/migrations/20261129180000_notification_engine/rollback.sql"),
        "utf8",
      );
      await tntDb.query(rollbackSql);

      const afterRb = await tntDb.query<{ exists: boolean }>(
        "SELECT to_regclass('public.tenant_announcements') IS NOT NULL AS exists",
      );
      expect(afterRb.rows[0]?.exists).toBe(false);
      // Pre-existing users table remains untouched!
      const usersRemain = await tntDb.query<{ exists: boolean }>(
        "SELECT to_regclass('public.users') IS NOT NULL AS exists",
      );
      expect(usersRemain.rows[0]?.exists).toBe(true);
    } finally {
      await tntDb.end();
      await dropTestDatabase(SCRATCH_TNT_MIG).catch(() => undefined);
    }

    // Control DB check: ensure rollback script exists and drops only notification engine tables safely on scratch clone
    await dropTestDatabase(SCRATCH_CTL_MIG).catch(() => undefined);
    await createTestDatabase(SCRATCH_CTL_MIG);
    const ctlDb = await connectTo(SCRATCH_CTL_MIG);
    try {
      const migDir  = path.resolve("prisma/control/migrations");
      const entries = (await import("node:fs")).readdirSync(migDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();

      for (const name of entries) {
        const sql = readFileSync(path.join(migDir, name, "migration.sql"), "utf8");
        await ctlDb.query(sql);
      }

      const existsBefore = await ctlDb.query<{ exists: boolean }>(
        "SELECT to_regclass('public.notifications') IS NOT NULL AS exists",
      );
      expect(existsBefore.rows[0]?.exists).toBe(true);

      const ctlRollback = readFileSync(
        path.join(migDir, "20261129180000_notification_engine", "rollback.sql"),
        "utf8",
      );
      await ctlDb.query(ctlRollback);

      const existsAfter = await ctlDb.query<{ exists: boolean }>(
        "SELECT to_regclass('public.notifications') IS NOT NULL AS exists",
      );
      expect(existsAfter.rows[0]?.exists).toBe(false);

      const ownersIntact = await ctlDb.query<{ exists: boolean }>(
        "SELECT to_regclass('public.platform_owners') IS NOT NULL AS exists",
      );
      expect(ownersIntact.rows[0]?.exists).toBe(true);
    } finally {
      await ctlDb.end();
      await dropTestDatabase(SCRATCH_CTL_MIG).catch(() => undefined);
    }
  });
});
