/**
 * Core Multi-Tenant Notification Engine integration tests
 * (.vibe/memory/notification-engine.md):
 *
 * Verifies:
 * - Plug & Play Driver Registry (disabling/unregistering one channel preserves others & history)
 * - Exact channel names & SMS permanently disabled ("Coming Soon")
 * - Independent channel failure isolation (Email failing does not block Announcement Bar or Software Notification)
 * - Recipient targeting modes (All Tenants, Single/Multi Tenants, Platform Owners, Individual Users)
 * - Strict Announcement Bar visibility (Tenant Staff ONLY, never Customers, never foreign tenants)
 * - Strict separation & independent tracking between Software Notification (Bell inbox) and Announcement Bar
 * - History filtering & detail queries
 */
import { generateKeyPairSync } from "node:crypto";
import type { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { saveEmailConfiguration } from "@/lib/notifications/email/config";
import { setSmtpTransportFactoryForTests } from "@/lib/notifications/email/mailer";
import {
  createAndDispatchNotification,
  setNotificationAnnouncementActive,
} from "@/lib/notifications/engine";
import { listInboxNotifications, markAllInboxNotificationsRead, markInboxNotificationRead } from "@/lib/notifications/inbox";
import { dismissTenantAnnouncement, listActiveTenantAnnouncements } from "@/lib/notifications/announcements";
import { savePushProviderConfig } from "@/lib/notifications/push/config";
import { createFirebaseFcmProvider, firebaseFcmProvider } from "@/lib/notifications/push/firebase-fcm.provider";
import { registerPushProvider } from "@/lib/notifications/push/provider";
import { upsertPushSubscription } from "@/lib/notifications/push/subscriptions";
import { drainNotificationQueue } from "@/lib/notifications/queue";
import { getNotificationDetails, listNotificationHistory } from "@/lib/notifications/queries";
import {
  listChannelAvailability,
  registerDefaultChannelDrivers,
  setChannelEnabled,
  unregisterChannelDriver,
} from "@/lib/notifications/registry";
import { CHANNEL_CATALOG } from "@/lib/notifications/types";
import { closeAppDatabase } from "./support/app-connections";
import {
  clearPlatformTables,
  clearTenantTables,
  connectToTestDatabase,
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

const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";

let control: Client;
let resources: TenantResources;
let ownerPrimary: string;
let ownerSecondary: string;
let tenantA: RbacTenant;
let tenantB: RbacTenant;
let tenantAStaffId: string;
let tenantACustomerUserId: string;

const TEST_RSA_PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

const FAKE_SA_JSON = JSON.stringify({
  type: "service_account",
  project_id: "md-test-project",
  private_key_id: "key-1",
  private_key: TEST_RSA_PRIVATE_KEY,
  client_email: "firebase-adminsdk@md-test-project.iam.gserviceaccount.com",
  client_id: "1234567890",
});

async function seedWorkingChannels(): Promise<void> {
  await saveEmailConfiguration(ownerPrimary, {
    purposeKey: "notification",
    accountName: "Notification SMTP",
    senderName: "MusicDist Platform",
    senderEmail: "notify@example.com",
    smtpHost: "smtp.primary.test",
    smtpPort: 587,
    smtpUsername: "notify-user",
    smtpPassword: "secret-primary-password",
    encryption: "starttls",
    enabled: true,
  });

  await savePushProviderConfig(ownerPrimary, {
    enabled: true,
    projectId: "md-test-project",
    webApiKey: "AIzaSyTestWebKey",
    authDomain: "md-test-project.firebaseapp.com",
    messagingSenderId: "100200300400",
    appId: "1:100200300400:web:abc123",
    vapidPublicKey: "BEl6testVapidPublicKeyValue1234567890",
    serviceAccountJson: FAKE_SA_JSON,
  });
}

beforeAll(async () => {
  control = await connectToTestDatabase();
  await clearPlatformTables(control);
  await clearTenantTables(control);
  resources = await TenantResources.open(control);

  await masterPlatformRoleId(control);
  ownerPrimary   = await insertOwner(control, { username: `vt-notif-p1-${suffix()}`, passwordHash: HASH });
  ownerSecondary = await insertOwner(control, { username: `vt-notif-p2-${suffix()}`, passwordHash: HASH });
  await control.query("UPDATE platform_owners SET is_primary = true, email = $2, full_name = 'Primary Owner' WHERE id = $1", [
    ownerPrimary,
    "owner1@platform.test",
  ]);
  await control.query("UPDATE platform_owners SET email = $2, full_name = 'Second Owner' WHERE id = $1", [
    ownerSecondary,
    "owner2@platform.test",
  ]);

  tenantA = await openRbacTenant("nenga", ownerPrimary);
  tenantB = await openRbacTenant("nengb", ownerPrimary);

  // Add an extra staff member and an approved customer in Tenant A.
  const staffRoleId = await insertRole(tenantA.rt, {
    name: `Staff ${suffix()}`,
    domain: "tenant",
    keys: ["tenant.registrations.view"],
  });
  tenantAStaffId = await insertUser(tenantA.rt, { handle: "staffa" });
  await assignRole(tenantA.rt, tenantAStaffId, staffRoleId);

  const custA = await approvedCustomer(tenantA, "Label Alpha");
  tenantACustomerUserId = custA.userId;

  await seedWorkingChannels();
});

afterEach(() => {
  setSmtpTransportFactoryForTests(null);
  registerPushProvider(firebaseFcmProvider);
  registerDefaultChannelDrivers();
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

describe("Channel catalog, availability, and plug-and-play isolation", () => {
  it("enforces exact channel display names and marks SMS strictly Coming Soon", async () => {
    expect(CHANNEL_CATALOG.map((c) => c.displayName)).toEqual([
      "Email",
      "SMS",
      "Push Notification",
      "Announcement Bar",
      "Software Notification",
    ]);

    const avail = await listChannelAvailability();
    const sms   = avail.find((c) => c.key === "sms");
    expect(sms).toMatchObject({
      displayName: "SMS",
      comingSoon: true,
      enabled: false,
      available: false,
    });

    const toggleSms = await setChannelEnabled("sms", true, ownerPrimary);
    expect(toggleSms.ok).toBe(false);
    if (!toggleSms.ok) expect(toggleSms.error).toMatch(/Coming Soon/i);

    const rejected = await createAndDispatchNotification(
      ownerPrimary,
      {
        subject: "Blocked SMS Attempt",
        description: "Trying to send SMS should be refused.",
        notificationType: "general",
        allTenants: false,
        selectedTenantIds: [],
        selectedOwnerIds: [ownerSecondary],
        selectedUsers: [],
        selectedChannels: ["sms"],
      },
      { skipRateLimit: true },
    );
    expect(rejected.ok).toBe(false);
  });

  it("allows disabling or unregistering a driver without affecting remaining channels or historical reads", async () => {
    setSmtpTransportFactoryForTests(() => ({
      verify: async () => undefined,
      sendMail: async (mail) => ({ messageId: mail.messageId, response: "250 OK" }),
    }));

    const created = await createAndDispatchNotification(
      ownerPrimary,
      {
        subject: "Driver Baseline Notice",
        description: "Baseline email + software message.",
        notificationType: "system_update",
        allTenants: false,
        selectedTenantIds: [],
        selectedOwnerIds: [ownerSecondary],
        selectedUsers: [],
        selectedChannels: ["email", "software_notification"],
      },
      { skipRateLimit: true },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await drainNotificationQueue();

    // Now unregister the Email driver at runtime!
    expect(unregisterChannelDriver("email")).toBe(true);

    const next = await createAndDispatchNotification(
      ownerPrimary,
      {
        subject: "Software Only After Email Unregister",
        description: "Software Notification must continue working when Email driver is removed.",
        notificationType: "general",
        allTenants: false,
        selectedTenantIds: [],
        selectedOwnerIds: [ownerSecondary],
        selectedUsers: [],
        selectedChannels: ["software_notification"],
      },
      { skipRateLimit: true },
    );
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    await drainNotificationQueue();

    const detailAfterRemoval = await getNotificationDetails(created.notificationId);
    expect(detailAfterRemoval?.deliveries.rows.some((d) => d.channelKey === "email" && d.status === "sent")).toBe(true);

    const nextDetail = await getNotificationDetails(next.notificationId);
    expect(nextDetail?.overallStatus).toBe("completed");
  });

  it("validates notification inputs and rejects invalid Announcement schedules", async () => {
    const emptyRes = await createAndDispatchNotification(
      ownerPrimary,
      {
        subject: " ",
        description: "",
        notificationType: "invalid_type",
        allTenants: false,
        selectedTenantIds: [],
        selectedOwnerIds: [],
        selectedUsers: [],
        selectedChannels: [],
      },
      { skipRateLimit: true },
    );
    expect(emptyRes.ok).toBe(false);

    const badWindow = await createAndDispatchNotification(
      ownerPrimary,
      {
        subject: "Invalid Schedule",
        description: "End before start",
        notificationType: "scheduled_maintenance",
        allTenants: false,
        selectedTenantIds: [tenantA.tenant.id],
        selectedOwnerIds: [],
        selectedUsers: [],
        selectedChannels: ["announcement_bar"],
        announcementStartAt: "2026-12-10T10:00:00.000Z",
        announcementEndAt: "2026-12-09T10:00:00.000Z",
      },
      { skipRateLimit: true },
    );
    expect(badWindow.ok).toBe(false);
    if (!badWindow.ok) expect(badWindow.fieldErrors?.announcementEndAt).toBeTruthy();
  });
});

describe("Independent failure isolation, recipient eligibility, and Announcement vs Software separation", () => {
  it("keeps Announcement Bar & Software Notification successful when Email SMTP fails (`partially_failed`)", async () => {
    setSmtpTransportFactoryForTests(() => ({
      verify: async () => undefined,
      sendMail: async () => {
        const err = new Error("535 Authentication failed") as Error & { code?: string; responseCode?: number };
        err.code = "EAUTH";
        err.responseCode = 535;
        throw err;
      },
    }));

    const res = await createAndDispatchNotification(
      ownerPrimary,
      {
        subject: "Partial Failure Isolation Check",
        description: "Email will fail on primary & unconfigured backup, but Announcement Bar & Software Notification must succeed.",
        notificationType: "important_announcement",
        allTenants: false,
        selectedTenantIds: [tenantA.tenant.id],
        selectedOwnerIds: [],
        selectedUsers: [],
        selectedChannels: ["email", "announcement_bar", "software_notification"],
        announcementStyle: "warning",
        announcementPriority: 200,
        announcementDismissible: true,
      },
      { skipRateLimit: true },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    await drainNotificationQueue();

    const detail = await getNotificationDetails(res.notificationId);
    expect(detail).not.toBeNull();
    expect(detail?.overallStatus).toBe("partially_failed");

    const emailBreakdown = detail?.channelBreakdown.find((b) => b.channelKey === "email");
    const annBreakdown   = detail?.channelBreakdown.find((b) => b.channelKey === "announcement_bar");
    const softBreakdown  = detail?.channelBreakdown.find((b) => b.channelKey === "software_notification");

    expect(emailBreakdown?.failed).toBe(1);
    expect(annBreakdown?.created).toBe(1);
    expect(softBreakdown?.created).toBe(1);

    // Tenant Admin gets Software Notification; Tenant B & Customer of Tenant A do NOT!
    const adminInbox = await listInboxNotifications(
      { scope: "tenant_user", tenantId: tenantA.tenant.id, userId: tenantA.adminId, area: "tenant", db: tenantA.ws.db },
    );
    expect(adminInbox.items.some((item) => item.sourceNotificationId === res.notificationId)).toBe(true);

    const tenantBInbox = await listInboxNotifications(
      { scope: "tenant_user", tenantId: tenantB.tenant.id, userId: tenantB.adminId, area: "tenant", db: tenantB.ws.db },
    );
    expect(tenantBInbox.items.some((item) => item.sourceNotificationId === res.notificationId)).toBe(false);

    const customerInbox = await listInboxNotifications(
      { scope: "tenant_user", tenantId: tenantA.tenant.id, userId: tenantACustomerUserId, area: "customer", db: tenantA.ws.db },
    );
    expect(customerInbox.items.some((item) => item.sourceNotificationId === res.notificationId)).toBe(false);

    // Announcement Bar: visible to ALL staff inside Tenant A (admin & staffA), NEVER Tenant B!
    const adminAnnouncements = await listActiveTenantAnnouncements(tenantA.ws.db, tenantA.adminId);
    const staffAnnouncements = await listActiveTenantAnnouncements(tenantA.ws.db, tenantAStaffId);
    const foreignAnnouncements = await listActiveTenantAnnouncements(tenantB.ws.db, tenantB.adminId);

    expect(adminAnnouncements.some((a) => a.sourceNotificationId === res.notificationId)).toBe(true);
    expect(staffAnnouncements.some((a) => a.sourceNotificationId === res.notificationId)).toBe(true);
    expect(foreignAnnouncements.some((a) => a.sourceNotificationId === res.notificationId)).toBe(false);

    // Staff dismissal hides banner only for the dismissing staff member, keeping Software Notification intact.
    const staffAnn = staffAnnouncements.find((a) => a.sourceNotificationId === res.notificationId)!;
    const dismissed = await dismissTenantAnnouncement(tenantA.ws.db, tenantA.tenant.id, tenantAStaffId, staffAnn.id);
    expect(dismissed.ok).toBe(true);
    expect((await listActiveTenantAnnouncements(tenantA.ws.db, tenantAStaffId)).some((a) => a.id === staffAnn.id)).toBe(false);
    expect((await listActiveTenantAnnouncements(tenantA.ws.db, tenantA.adminId)).some((a) => a.id === staffAnn.id)).toBe(true);

    // Platform Owner pausing the announcement removes it cleanly for admin too without affecting Software inbox.
    const paused = await setNotificationAnnouncementActive(ownerPrimary, res.notificationId, false);
    expect(paused.ok).toBe(true);
    expect((await listActiveTenantAnnouncements(tenantA.ws.db, tenantA.adminId)).some((a) => a.id === staffAnn.id)).toBe(false);

    // History filters
    const history = await listNotificationHistory({
      q: "Partial Failure Isolation",
      status: "partially_failed",
      type: "important_announcement",
      channel: "announcement_bar",
      page: 1,
    });
    expect(history.rows.some((r) => r.id === res.notificationId)).toBe(true);
  });

  it("delivers Push + Email + Software to explicitly chosen Individual Users (Platform Owner, Staff, Customer) while blocking Announcement Bar for Customers", async () => {
    const sentEmails: string[] = [];
    setSmtpTransportFactoryForTests(() => ({
      verify: async () => undefined,
      sendMail: async (mail) => {
        sentEmails.push(mail.to);
        return { messageId: mail.messageId, response: "250 OK" };
      },
    }));

    const pushedTokens: string[] = [];
    registerPushProvider(
      createFirebaseFcmProvider({
        sender: async (_app, msg) => {
          pushedTokens.push(...msg.tokens);
          return {
            responses: msg.tokens.map((_t, i) => ({ success: true, messageId: `fcm-ind-${i}` })),
          };
        },
      }),
    );

    await upsertPushSubscription(
      { scope: "tenant_user", tenantId: tenantA.tenant.id, userId: tenantACustomerUserId, area: "customer", db: tenantA.ws.db },
      "fcm-customer-token-1234567890",
      { deviceLabel: "Customer Browser", userAgent: "Vitest" },
    );

    const res = await createAndDispatchNotification(
      ownerPrimary,
      {
        subject: "Individual Target & Customer Isolation",
        description: "Testing mixed target: Customer + Platform Owner + Tenant Staff.",
        notificationType: "new_feature",
        allTenants: false,
        selectedTenantIds: [],
        selectedOwnerIds: [],
        selectedUsers: [
          { scope: "platform_owner", tenantId: null, userId: ownerSecondary },
          { scope: "tenant_staff", tenantId: tenantA.tenant.id, userId: tenantAStaffId },
          { scope: "customer_user", tenantId: tenantA.tenant.id, userId: tenantACustomerUserId },
        ],
        selectedChannels: ["email", "push_notification", "announcement_bar", "software_notification"],
      },
      { skipRateLimit: true },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    await drainNotificationQueue();

    expect(sentEmails.length).toBe(3);
    expect(pushedTokens).toEqual(["fcm-customer-token-1234567890"]);

    // Customer received Software Notification (Bell inbox)
    const custInbox = await listInboxNotifications(
      { scope: "tenant_user", tenantId: tenantA.tenant.id, userId: tenantACustomerUserId, area: "customer", db: tenantA.ws.db },
    );
    const custItem = custInbox.items.find((i) => i.sourceNotificationId === res.notificationId);
    expect(custItem).toBeDefined();
    expect(custItem?.isRead).toBe(false);

    await markInboxNotificationRead(
      { scope: "tenant_user", tenantId: tenantA.tenant.id, userId: tenantACustomerUserId, area: "customer", db: tenantA.ws.db },
      custItem!.id,
    );
    const afterRead = await listInboxNotifications(
      { scope: "tenant_user", tenantId: tenantA.tenant.id, userId: tenantACustomerUserId, area: "customer", db: tenantA.ws.db },
      { filter: "unread" },
    );
    expect(afterRead.items.some((i) => i.id === custItem!.id)).toBe(false);

    // Platform Owner received Software Notification in control-plane inbox
    const poInbox = await listInboxNotifications({ scope: "platform_owner", ownerId: ownerSecondary });
    expect(poInbox.items.some((i) => i.sourceNotificationId === res.notificationId)).toBe(true);
    await markAllInboxNotificationsRead({ scope: "platform_owner", ownerId: ownerSecondary });
    const poAfter = await listInboxNotifications({ scope: "platform_owner", ownerId: ownerSecondary });
    expect(poAfter.unreadCount).toBe(0);

    // Because selectedTenants was empty (customer_user never triggers Announcement Bar), Tenant A gets NO new announcement!
    const detail = await getNotificationDetails(res.notificationId);
    const annBreakdown = detail?.channelBreakdown.find((b) => b.channelKey === "announcement_bar");
    expect((annBreakdown?.created ?? 0)).toBe(0);

    // Cross-tenant All Tenants test covers both Tenant A and Tenant B
    const allRes = await createAndDispatchNotification(
      ownerPrimary,
      {
        subject: "All Active Tenants Broadcast",
        description: "Broadcast across every active tenant.",
        notificationType: "general",
        allTenants: true,
        selectedTenantIds: [],
        selectedOwnerIds: [],
        selectedUsers: [],
        selectedChannels: ["software_notification"],
      },
      { skipRateLimit: true },
    );
    expect(allRes.ok).toBe(true);
    if (!allRes.ok) return;
    await drainNotificationQueue();

    const tenantBInboxAfterAll = await listInboxNotifications(
      { scope: "tenant_user", tenantId: tenantB.tenant.id, userId: tenantB.adminId, area: "tenant", db: tenantB.ws.db },
    );
    expect(tenantBInboxAfterAll.items.some((i) => i.sourceNotificationId === allRes.notificationId)).toBe(true);
  });

  it("validates announcement priority bounds (1..1000) and clamps out-of-range pagination cleanly", async () => {
    const badTooHigh = await createAndDispatchNotification(
      ownerPrimary,
      {
        subject: "Priority Overflow Check",
        description: "Priority above 1000 should be rejected explicitly.",
        notificationType: "important_announcement",
        allTenants: false,
        selectedTenantIds: [tenantA.tenant.id],
        selectedOwnerIds: [],
        selectedUsers: [],
        selectedChannels: ["announcement_bar"],
        announcementPriority: 1001,
      },
      { skipRateLimit: true },
    );
    expect(badTooHigh.ok).toBe(false);
    if (!badTooHigh.ok) {
      expect(badTooHigh.fieldErrors?.announcementPriority).toBeTruthy();
    }

    const badZero = await createAndDispatchNotification(
      ownerPrimary,
      {
        subject: "Priority Zero Check",
        description: "Priority below 1 should be rejected explicitly.",
        notificationType: "important_announcement",
        allTenants: false,
        selectedTenantIds: [tenantA.tenant.id],
        selectedOwnerIds: [],
        selectedUsers: [],
        selectedChannels: ["announcement_bar"],
        announcementPriority: 0,
      },
      { skipRateLimit: true },
    );
    expect(badZero.ok).toBe(false);
    if (!badZero.ok) {
      expect(badZero.fieldErrors?.announcementPriority).toBeTruthy();
    }

    const validHigh = await createAndDispatchNotification(
      ownerPrimary,
      {
        subject: "Priority 500 Preservation",
        description: "Priority 500 must be preserved without clamping to 10.",
        notificationType: "important_announcement",
        allTenants: false,
        selectedTenantIds: [tenantA.tenant.id],
        selectedOwnerIds: [],
        selectedUsers: [],
        selectedChannels: ["announcement_bar", "software_notification"],
        announcementPriority: 500,
      },
      { skipRateLimit: true },
    );
    expect(validHigh.ok).toBe(true);
    if (!validHigh.ok) return;

    await drainNotificationQueue();

    const detail = await getNotificationDetails(validHigh.notificationId);
    expect(detail?.announcementPriority).toBe(500);

    const annRow = await tenantA.ws.db.tenantAnnouncement.findFirst({
      where: { sourceNotificationId: validHigh.notificationId },
    });
    expect(annRow?.priority).toBe(500);

    // Out-of-bounds page number clamps cleanly to last valid page without returning empty rows
    const overPageHistory = await listNotificationHistory({
      q: "",
      status: "all",
      type: "all",
      channel: "all",
      page: 99,
    });
    expect(overPageHistory.page).toBe(overPageHistory.pageCount);
    expect(overPageHistory.rows.length).toBeGreaterThan(0);

    const overPageInbox = await listInboxNotifications(
      { scope: "tenant_user", tenantId: tenantA.tenant.id, userId: tenantA.adminId, area: "tenant", db: tenantA.ws.db },
      { page: 99, pageSize: 20 },
    );
    expect(overPageInbox.page).toBe(overPageInbox.pageCount);
    expect(overPageInbox.items.length).toBeGreaterThan(0);
  });
});
