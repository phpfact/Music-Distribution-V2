/**
 * Firebase FCM Web Push Integration & Channel-Selective Retry Tests
 * (.vibe/memory/notification-engine.md):
 *
 * Verifies:
 * - Encrypted Firebase Service Account storage & zero credential leakage to public config APIs
 * - Credential & project ID validation
 * - Multi-device browser subscriptions & auto-deactivation of expired/unregistered FCM tokens
 * - Graceful skipping when targeted recipients have zero valid subscriptions
 * - Manual Retry popup eligibility (blocks Announcement Bar & Software Notification & unsubscribed Push)
 * - Retrying ONLY Email, ONLY Push, or BOTH without duplicating Announcement Bar or Software Notification
 * - Duplicate `retryRequestId` idempotency guard
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { saveEmailConfiguration } from "@/lib/notifications/email/config";
import { setSmtpTransportFactoryForTests } from "@/lib/notifications/email/mailer";
import {
  createAndDispatchNotification,
  getRetryPopupModel,
  retryNotificationChannels,
} from "@/lib/notifications/engine";
import {
  getPublicFirebaseWebConfig,
  getPushProviderConfigView,
  savePushProviderConfig,
} from "@/lib/notifications/push/config";
import { createFirebaseFcmProvider, firebaseFcmProvider } from "@/lib/notifications/push/firebase-fcm.provider";
import { registerPushProvider } from "@/lib/notifications/push/provider";
import { countCallerActivePushSubscriptions, upsertPushSubscription } from "@/lib/notifications/push/subscriptions";
import { drainNotificationQueue } from "@/lib/notifications/queue";
import { getNotificationDetails } from "@/lib/notifications/queries";
import { closeAppDatabase } from "./support/app-connections";
import {
  clearPlatformTables,
  clearTenantTables,
  connectToTestDatabase,
  insertOwner,
  masterPlatformRoleId,
} from "./support/postgres";
import { closeRbacTenant, openRbacTenant, suffix, type RbacTenant } from "./support/rbac";
import { TenantResources } from "./support/tenant-resources";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 240_000 });

const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";

let control: Client;
let resources: TenantResources;
let ownerId: string;
let ownerNoPushId: string;
let tenantA: RbacTenant;

const TEST_RSA_PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

const SERVICE_ACCOUNT_JSON = JSON.stringify({
  type: "service_account",
  project_id: "md-push-prod",
  private_key_id: "key-abc",
  private_key: TEST_RSA_PRIVATE_KEY,
  client_email: "fcm-sender@md-push-prod.iam.gserviceaccount.com",
  client_id: "99887766",
});

beforeAll(async () => {
  control = await connectToTestDatabase();
  await clearPlatformTables(control);
  await clearTenantTables(control);
  resources = await TenantResources.open(control);

  await masterPlatformRoleId(control);
  ownerId       = await insertOwner(control, { username: `vt-fcm-1-${suffix()}`, passwordHash: HASH });
  ownerNoPushId = await insertOwner(control, { username: `vt-fcm-2-${suffix()}`, passwordHash: HASH });
  await control.query("UPDATE platform_owners SET is_primary = true, email = 'fcm1@platform.test', full_name = 'FCM Admin' WHERE id = $1", [
    ownerId,
  ]);
  await control.query("UPDATE platform_owners SET email = 'fcm2@platform.test', full_name = 'NoSub Admin' WHERE id = $1", [
    ownerNoPushId,
  ]);

  tenantA = await openRbacTenant("fcmtnt", ownerId);

  await saveEmailConfiguration(ownerId, {
    purposeKey: "notification",
    accountName: "Notify SMTP",
    senderName: "MusicDist",
    senderEmail: "notify@fcm.test",
    smtpHost: "smtp.fcm.test",
    smtpPort: 587,
    smtpUsername: "user",
    smtpPassword: "password-fcm",
    encryption: "starttls",
    enabled: true,
  });
});

afterEach(() => {
  setSmtpTransportFactoryForTests(null);
  registerPushProvider(firebaseFcmProvider);
});

afterAll(async () => {
  await closeRbacTenant(tenantA);
  await resources?.cleanup();
  await clearTenantTables(control);
  await clearPlatformTables(control);
  await resources?.close();
  await control.end();
  await closeAppDatabase();
});

describe("Firebase FCM config encryption, validation, multi-device send & invalid-token cleanup", () => {
  it("rejects mismatched Service Account project_id and never exposes private keys", async () => {
    const mismatch = await savePushProviderConfig(ownerId, {
      enabled: true,
      projectId: "wrong-project-id",
      webApiKey: "AIzaSyValidApiKey123",
      messagingSenderId: "1234567890",
      appId: "1:1234567890:web:feedface",
      vapidPublicKey: "BVapidKeyPublic1234567890123456",
      serviceAccountJson: SERVICE_ACCOUNT_JSON,
    });
    expect(mismatch.ok).toBe(false);

    const saved = await savePushProviderConfig(ownerId, {
      enabled: true,
      projectId: "md-push-prod",
      webApiKey: "AIzaSyValidApiKey123",
      authDomain: "md-push-prod.firebaseapp.com",
      messagingSenderId: "1234567890",
      appId: "1:1234567890:web:feedface",
      vapidPublicKey: "BVapidKeyPublic1234567890123456",
      serviceAccountJson: SERVICE_ACCOUNT_JSON,
    });
    expect(saved.ok).toBe(true);

    const view       = await getPushProviderConfigView();
    const publicView = await getPublicFirebaseWebConfig();
    const rawText    = JSON.stringify({ view, publicView });

    expect(rawText).not.toContain("PRIVATE KEY");
    expect(rawText).not.toContain("private_key");
    expect(view.hasServiceAccount).toBe(true);
    expect(publicView.firebaseConfig?.projectId).toBe("md-push-prod");

    const check = await firebaseFcmProvider.validateStoredConfiguration();
    expect(check.ok).toBe(true);
  });

  it("registers multiple device tokens per user, delivers to valid ones, deactivates expired tokens, and skips unsubscribed users", async () => {
    const validTok1  = "fcm-token-valid-device-1-abcdef";
    const expiredTok = "fcm-token-expired-device-2-xyz";

    const sub1 = await upsertPushSubscription(
      { scope: "platform_owner", ownerId },
      validTok1,
      { deviceLabel: "Chrome Desktop", userAgent: "Chrome/130" },
    );
    const sub2 = await upsertPushSubscription(
      { scope: "platform_owner", ownerId },
      expiredTok,
      { deviceLabel: "Old Firefox", userAgent: "Firefox/120" },
    );
    expect(sub1.id).toBeTruthy();
    expect(sub2.id).toBeTruthy();
    expect(await countCallerActivePushSubscriptions({ scope: "platform_owner", ownerId })).toBe(2);

    registerPushProvider(
      createFirebaseFcmProvider({
        sender: async (_app, msg) => ({
          responses: msg.tokens.map((token) =>
            token === expiredTok
              ? {
                  success: false,
                  error: {
                    code: "messaging/registration-token-not-registered",
                    message: "Requested entity was not found.",
                  },
                }
              : { success: true, messageId: "projects/md-push-prod/messages/ok-1" },
          ),
        }),
      }),
    );

    const created = await createAndDispatchNotification(
      ownerId,
      {
        subject: "Multi-Device FCM Check",
        description: "Deliver to active tokens and deactivate expired token.",
        notificationType: "security_alert",
        allTenants: false,
        selectedTenantIds: [],
        selectedOwnerIds: [ownerId, ownerNoPushId],
        selectedUsers: [],
        selectedChannels: ["push_notification"],
      },
      { skipRateLimit: true },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await drainNotificationQueue();

    const detail = await getNotificationDetails(created.notificationId);
    const delForSub = detail?.deliveries.rows.find((d) => d.recipientEmail === "fcm1@platform.test");
    const delForNoSub = detail?.deliveries.rows.find((d) => d.recipientEmail === "fcm2@platform.test");

    // Partial device success keeps recipient delivery as `sent` AND cleans up invalid token!
    expect(delForSub?.status).toBe("sent");
    expect(delForNoSub?.status).toBe("skipped");
    expect(delForNoSub?.failureReason).toMatch(/no active.*push subscription/i);
    expect(await countCallerActivePushSubscriptions({ scope: "platform_owner", ownerId })).toBe(1);
  });
});

describe("Channel-selective manual Retry popup & duplicate-creation guards", () => {
  it("retries ONLY checked eligible channels and never duplicates Announcement Bar or Software Notification", async () => {
    let allowEmail = false;
    let allowPush  = false;

    setSmtpTransportFactoryForTests(() => ({
      verify: async () => undefined,
      sendMail: async (mail) => {
        if (!allowEmail) {
          throw Object.assign(new Error("Temporary SMTP downtime"), { code: "ECONNREFUSED" });
        }
        return { messageId: mail.messageId, response: "250 Recovered" };
      },
    }));

    registerPushProvider(
      createFirebaseFcmProvider({
        sender: async (_app, msg) => ({
          responses: msg.tokens.map(() =>
            allowPush
              ? { success: true, messageId: "fcm-recovered-1" }
              : { success: false, error: { code: "messaging/internal-error", message: "FCM upstream 503" } },
          ),
        }),
      }),
    );

    await upsertPushSubscription(
      { scope: "tenant_user", tenantId: tenantA.tenant.id, userId: tenantA.adminId, area: "tenant", db: tenantA.ws.db },
      "fcm-tenant-admin-valid-token-999",
      { deviceLabel: "Tenant Chrome", userAgent: "Chrome" },
    );

    const created = await createAndDispatchNotification(
      ownerId,
      {
        subject: "Full Multi-Channel Retry Scenario",
        description: "Email & Push fail initially while Announcement Bar & Software succeed.",
        notificationType: "important_announcement",
        allTenants: false,
        selectedTenantIds: [tenantA.tenant.id],
        selectedOwnerIds: [],
        selectedUsers: [],
        selectedChannels: ["email", "push_notification", "announcement_bar", "software_notification"],
      },
      { skipRateLimit: true },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await drainNotificationQueue();

    const annBefore = await tenantA.ws.db.tenantAnnouncement.count({
      where: { sourceNotificationId: created.notificationId },
    });
    const swBefore = await tenantA.ws.db.softwareNotification.count({
      where: { sourceNotificationId: created.notificationId },
    });
    expect(annBefore).toBe(1);
    expect(swBefore).toBe(1);

    // Verify Retry Popup eligibility flags
    const popupModel = await getRetryPopupModel(created.notificationId);
    expect(popupModel).not.toBeNull();
    expect(popupModel?.channels.find((c) => c.channelKey === "email")).toMatchObject({
      eligibleForRetry: true,
      failedOrPendingCount: 1,
    });
    expect(popupModel?.channels.find((c) => c.channelKey === "push_notification")).toMatchObject({
      eligibleForRetry: true,
      failedOrPendingCount: 1,
    });
    expect(popupModel?.channels.find((c) => c.channelKey === "announcement_bar")).toMatchObject({
      eligibleForRetry: false,
    });
    expect(popupModel?.channels.find((c) => c.channelKey === "software_notification")).toMatchObject({
      eligibleForRetry: false,
    });

    // Attempting to inject Announcement Bar into retry payload is rejected on server!
    const blockedRetry = await retryNotificationChannels(
      ownerId,
      created.notificationId,
      { selectedChannels: ["announcement_bar"], retryRequestId: randomUUID() },
      { skipRateLimit: true },
    );
    expect(blockedRetry.ok).toBe(false);

    // Case A: Retry ONLY Email (Push deselected, stays failed)
    allowEmail = true;
    const reqEmailOnly = randomUUID();
    const retryEmail = await retryNotificationChannels(
      ownerId,
      created.notificationId,
      { selectedChannels: ["email"], retryRequestId: reqEmailOnly },
      { skipRateLimit: true },
    );
    expect(retryEmail).toMatchObject({ ok: true, deduplicated: false, queuedChannels: ["email"] });

    // Duplicate retryRequestId is safely deduplicated!
    const dupSubmit = await retryNotificationChannels(
      ownerId,
      created.notificationId,
      { selectedChannels: ["email"], retryRequestId: reqEmailOnly },
      { skipRateLimit: true },
    );
    expect(dupSubmit).toMatchObject({ ok: true, deduplicated: true });

    await drainNotificationQueue();

    const afterEmailRetry = await getNotificationDetails(created.notificationId);
    expect(afterEmailRetry?.deliveries.rows.find((d) => d.channelKey === "email")?.status).toBe("sent");
    expect(afterEmailRetry?.deliveries.rows.find((d) => d.channelKey === "push_notification")?.status).toBe("failed");
    expect(afterEmailRetry?.overallStatus).toBe("partially_failed");

    // Case B: Retry ONLY Push Notification (Email NOT resent again!)
    const emailAttemptsBefore =
      afterEmailRetry?.deliveries.rows.find((d) => d.channelKey === "email")?.attempts.length ?? 0;

    allowPush = true;
    const retryPush = await retryNotificationChannels(
      ownerId,
      created.notificationId,
      { selectedChannels: ["push_notification"], retryRequestId: randomUUID() },
      { skipRateLimit: true },
    );
    expect(retryPush).toMatchObject({ ok: true, deduplicated: false, queuedChannels: ["push_notification"] });

    await drainNotificationQueue();

    const afterBoth = await getNotificationDetails(created.notificationId);
    expect(afterBoth?.deliveries.rows.find((d) => d.channelKey === "push_notification")?.status).toBe("sent");
    expect(afterBoth?.deliveries.rows.find((d) => d.channelKey === "email")?.attempts.length).toBe(emailAttemptsBefore);
    expect(afterBoth?.overallStatus).toBe("completed");

    // Announcement Bar and Software Notification were NEVER duplicated across any retry!
    const annAfter = await tenantA.ws.db.tenantAnnouncement.count({
      where: { sourceNotificationId: created.notificationId },
    });
    const swAfter = await tenantA.ws.db.softwareNotification.count({
      where: { sourceNotificationId: created.notificationId },
    });
    expect(annAfter).toBe(1);
    expect(swAfter).toBe(1);
  });

  it("computes batched Push retry eligibility accurately across unsubscribed and mixed-subscription recipient sets", async () => {
    setSmtpTransportFactoryForTests(() => ({
      verify: async () => undefined,
      sendMail: async () => {
        throw new Error("Simulated transient SMTP failure");
      },
    }));

    const unsubOnly = await createAndDispatchNotification(
      ownerId,
      {
        subject: "Unsubscribed Owner Push Check",
        description: "Verify batched subscription check marks Push ineligible for retry when no target subscribes.",
        notificationType: "security_alert",
        allTenants: false,
        selectedTenantIds: [],
        selectedOwnerIds: [ownerNoPushId],
        selectedUsers: [],
        selectedChannels: ["email", "push_notification"],
      },
      { skipRateLimit: true },
    );
    expect(unsubOnly.ok).toBe(true);
    if (!unsubOnly.ok) return;

    await drainNotificationQueue();

    const unsubPopup = await getRetryPopupModel(unsubOnly.notificationId);
    expect(unsubPopup?.channels.find((c) => c.channelKey === "email")).toMatchObject({
      eligibleForRetry: true,
    });
    expect(unsubPopup?.channels.find((c) => c.channelKey === "push_notification")).toMatchObject({
      eligibleForRetry: false,
    });

    // Mixed targets: unsubscribed owner + subscribed tenant staff -> batched query still detects eligible push subscription!
    const mixed = await createAndDispatchNotification(
      ownerId,
      {
        subject: "Mixed Push Eligibility Check",
        description: "Verify batched subscription lookup returns true when at least one recipient is subscribed.",
        notificationType: "security_alert",
        allTenants: false,
        selectedTenantIds: [tenantA.tenant.id],
        selectedOwnerIds: [ownerNoPushId],
        selectedUsers: [],
        selectedChannels: ["email", "push_notification"],
      },
      { skipRateLimit: true },
    );
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;

    await drainNotificationQueue();

    const mixedPopup = await getRetryPopupModel(mixed.notificationId);
    expect(mixedPopup?.channels.find((c) => c.channelKey === "push_notification")).toMatchObject({
      eligibleForRetry: true,
    });
  });
});
