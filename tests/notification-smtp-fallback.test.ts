/**
 * Email SMTP Configuration, Purpose Routing, Automatic Backup SMTP Fallback,
 * Status Distinction (Sent vs Delivered), and Secret Encryption Tests
 * (.vibe/memory/notification-engine.md).
 */
import { createHmac } from "node:crypto";
import type { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  listEmailConfigurations,
  saveEmailConfiguration,
  type EmailConfigurationWithSecret,
} from "@/lib/notifications/email/config";
import {
  processEmailDeliveryTrackingEvent,
  verifyDeliveryWebhookSignature,
} from "@/lib/notifications/email/delivery-webhook";
import {
  sendEmailWithFallback,
  sendPurposeEmail,
  setSmtpTransportFactoryForTests,
  type SmtpMailPayload,
} from "@/lib/notifications/email/mailer";
import { resolvePrimarySmtpPurpose } from "@/lib/notifications/email/router";
import { createAndDispatchNotification } from "@/lib/notifications/engine";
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
import { suffix } from "./support/rbac";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";

let control: Client;
let ownerId: string;

async function configureThreeSmtpSlots(): Promise<void> {
  await saveEmailConfiguration(ownerId, {
    purposeKey: "notification",
    accountName: "Notification Primary",
    senderName: "MusicDist Notifications",
    senderEmail: "notifications@platform.test",
    smtpHost: "smtp.notify.test",
    smtpPort: 587,
    smtpUsername: "notify_user",
    smtpPassword: "super-secret-notify-pass",
    encryption: "starttls",
    enabled: true,
  });

  await saveEmailConfiguration(ownerId, {
    purposeKey: "support",
    accountName: "Support Primary",
    senderName: "MusicDist Support",
    senderEmail: "support@platform.test",
    smtpHost: "smtp.support.test",
    smtpPort: 465,
    smtpUsername: "support_user",
    smtpPassword: "super-secret-support-pass",
    encryption: "ssl",
    enabled: true,
  });

  await saveEmailConfiguration(ownerId, {
    purposeKey: "backup",
    accountName: "Centralized Backup",
    senderName: "MusicDist Backup Relay",
    senderEmail: "backup-relay@platform.test",
    smtpHost: "smtp.backup.test",
    smtpPort: 587,
    smtpUsername: "backup_user",
    smtpPassword: "super-secret-backup-pass",
    encryption: "tls",
    enabled: true,
  });
}

beforeAll(async () => {
  control = await connectToTestDatabase();
  await clearPlatformTables(control);
  await clearTenantTables(control);
  await masterPlatformRoleId(control);

  ownerId = await insertOwner(control, { username: `vt-smtp-${suffix()}`, passwordHash: HASH });
  await control.query("UPDATE platform_owners SET is_primary = true, email = $2, full_name = 'SMTP Owner' WHERE id = $1", [
    ownerId,
    "recipient@platform.test",
  ]);
  await configureThreeSmtpSlots();
});

afterEach(() => {
  setSmtpTransportFactoryForTests(null);
});

afterAll(async () => {
  await clearTenantTables(control);
  await clearPlatformTables(control);
  await control.end();
  await closeAppDatabase();
});

describe("Email configuration encryption & purpose routing", () => {
  it("never returns plaintext SMTP passwords and preserves password when omitted on update", async () => {
    const configs = await listEmailConfigurations();
    expect(configs).toHaveLength(3);
    expect(configs.map((c) => c.purposeKey)).toEqual(["notification", "support", "backup"]);

    const serialized = JSON.stringify(configs);
    expect(serialized).not.toContain("super-secret-notify-pass");
    expect(serialized).not.toContain("super-secret-support-pass");
    expect(serialized).not.toContain("super-secret-backup-pass");

    // Partial update keeping existing password blank preserves functionality
    const update = await saveEmailConfiguration(ownerId, {
      purposeKey: "notification",
      accountName: "Notification Primary Renamed",
      senderName: "MusicDist Notifications",
      senderEmail: "notifications@platform.test",
      smtpHost: "smtp.notify.test",
      smtpPort: 587,
      smtpUsername: "notify_user",
      smtpPassword: "",
      encryption: "starttls",
      enabled: true,
    });
    expect(update.ok).toBe(true);
    if (update.ok) expect(update.config.hasPassword).toBe(true);
  });

  it("maps email purposes accurately to Notification vs Support primary SMTP", () => {
    expect(resolvePrimarySmtpPurpose("platform_notification")).toBe("notification");
    expect(resolvePrimarySmtpPurpose("announcement")).toBe("notification");
    expect(resolvePrimarySmtpPurpose("support")).toBe("support");
    expect(resolvePrimarySmtpPurpose("help")).toBe("support");
    expect(resolvePrimarySmtpPurpose("feedback")).toBe("support");
  });
});

describe("Mandatory Automatic Backup SMTP fallback & delivery semantics", () => {
  it.each([
    ["authentication failure", { message: "535 Invalid credentials", code: "EAUTH", responseCode: 535 }],
    ["unavailable server", { message: "connect ECONNREFUSED 10.0.0.2:587", code: "ECONNREFUSED" }],
    ["connection timeout", { message: "Connection timeout before greeting", code: "ETIMEDOUT", command: "CONN" }],
    ["rate limit / quota exceeded", { message: "429 Too many requests per hour", responseCode: 429 }],
  ])("automatically falls back to Backup SMTP with Reply-To preservation on %s", async (_label, failureProps) => {
    const sentPayloads: Array<{ host: string; from: string; replyTo?: string; html: string; text: string }> = [];

    const outcome = await sendEmailWithFallback({
      purpose: "platform_notification",
      to: "user@tenant.test",
      recipientName: "Alice",
      subject: "Important Billing Update",
      description: "Your invoice is ready for review.",
      typeLabel: "Billing Notice",
      transportFactory: (cfg) => ({
        verify: async () => undefined,
        sendMail: async (mail) => {
          if (cfg.purposeKey === "notification") {
            throw Object.assign(new Error(failureProps.message), failureProps);
          }
          sentPayloads.push({
            host: cfg.smtpHost,
            from: mail.from,
            replyTo: mail.replyTo,
            html: mail.html,
            text: mail.text,
          });
          return { messageId: mail.messageId, response: "250 Accepted by Backup" };
        },
      }),
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBe("sent");
    expect(outcome.usedFallback).toBe(true);
    expect(outcome.providerName).toBe("smtp:backup");
    expect(outcome.attempts).toHaveLength(2);
    expect(outcome.attempts[0]).toMatchObject({ providerKey: "smtp:notification", isFallback: false, status: "failed" });
    expect(outcome.attempts[1]).toMatchObject({ providerKey: "smtp:backup", isFallback: true, status: "succeeded" });

    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0]?.host).toBe("smtp.backup.test");
    expect(sentPayloads[0]?.replyTo).toContain("notifications@platform.test");
    expect(sentPayloads[0]?.html).toContain("Important Billing Update");
    expect(sentPayloads[0]?.text).toContain("Your invoice is ready for review.");
  });

  it("supports standalone Support/Help/Feedback emails with automatic Backup SMTP fallback", async () => {
    const logRes = await sendPurposeEmail({
      purpose: "support",
      to: "customer@example.com",
      subject: "Support Ticket #104",
      description: "We are investigating your release ingestion ticket.",
      actorId: ownerId,
      transportFactory: (cfg: EmailConfigurationWithSecret) => ({
        verify: async () => undefined,
        sendMail: async (mail: SmtpMailPayload) => {
          if (cfg.purposeKey === "support") {
            throw Object.assign(new Error("Support SMTP temporarily down"), { responseCode: 451 });
          }
          return { messageId: mail.messageId, response: "250 Backup OK" };
        },
      }),
    });

    expect(logRes.ok).toBe(true);
    expect(logRes.usedFallback).toBe(true);
    expect(logRes.attempts.map((a) => a.providerKey)).toEqual(["smtp:support", "smtp:backup"]);

    const row = await control.query<{
      used_fallback: boolean;
      primary_config_purpose: string;
      status: string;
    }>(
      "SELECT used_fallback, primary_config_purpose, status FROM email_dispatch_logs WHERE id = $1",
      [logRes.dispatchLogId],
    );
    expect(row.rows[0]).toMatchObject({
      used_fallback: true,
      primary_config_purpose: "support",
      status: "sent",
    });
  });

  it("records BOTH primary and backup failures separately without infinite fallback loops", async () => {
    let calls = 0;
    const outcome = await sendEmailWithFallback({
      purpose: "platform_notification",
      to: "user@tenant.test",
      subject: "Both Fail",
      description: "Testing double failure.",
      transportFactory: (cfg) => ({
        verify: async () => undefined,
        sendMail: async () => {
          calls += 1;
          throw Object.assign(new Error(`${cfg.purposeKey} exploded`), { responseCode: 550 });
        },
      }),
    });

    expect(calls).toBe(2);
    expect(outcome.ok).toBe(false);
    expect(outcome.status).toBe("failed");
    expect(outcome.usedFallback).toBe(true);
    expect(outcome.attempts).toHaveLength(2);
    expect(outcome.attempts[0]?.errorMessage).toContain("notification exploded");
    expect(outcome.attempts[1]?.errorMessage).toContain("backup exploded");
    expect(outcome.failureReason).toContain("Backup failed");
    expect(outcome.errorMessage).toContain("Backup:");
  });

  it("suppresses Backup SMTP fallback on ambiguous post-DATA timeout to prevent duplicate email sends", async () => {
    let backupInvoked = false;
    const outcome = await sendEmailWithFallback({
      purpose: "platform_notification",
      to: "user@tenant.test",
      subject: "Post-DATA Timeout Safety",
      description: "Must not duplicate email.",
      transportFactory: (cfg) => ({
        verify: async () => undefined,
        sendMail: async () => {
          if (cfg.purposeKey === "backup") backupInvoked = true;
          throw Object.assign(new Error("Socket timeout waiting after DATA"), {
            command: "DATA",
            code: "ETIMEDOUT",
            responseCode: null,
          });
        },
      }),
    });

    expect(backupInvoked).toBe(false);
    expect(outcome.ok).toBe(false);
    expect(outcome.usedFallback).toBe(false);
    expect(outcome.failureReason).toMatch(/post-DATA timeout/i);
  });

  it("keeps status as Sent after SMTP 250 OK and transitions to Delivered only after valid signed webhook confirmation", async () => {
    setSmtpTransportFactoryForTests(() => ({
      verify: async () => undefined,
      sendMail: async (mail) => ({ messageId: mail.messageId, response: "250 Queued" }),
    }));

    const created = await createAndDispatchNotification(
      ownerId,
      {
        subject: "Sent vs Delivered Tracking",
        description: "Confirming delivery webhook state machine.",
        notificationType: "general",
        allTenants: false,
        selectedTenantIds: [],
        selectedOwnerIds: [ownerId],
        selectedUsers: [],
        selectedChannels: ["email"],
      },
      { skipRateLimit: true },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await drainNotificationQueue();

    const afterSmtp = await getNotificationDetails(created.notificationId);
    const emailRow  = afterSmtp?.deliveries.rows.find((r) => r.channelKey === "email");
    expect(emailRow?.status).toBe("sent");
    expect(emailRow?.deliveredAt).toBeNull();
    expect(emailRow?.providerMessageId).toBeTruthy();

    // Tampered signature must be rejected
    const webhookSecret = "unit-test-webhook-secret-key-2026";
    const rawBody = JSON.stringify({
      providerMessageId: emailRow!.providerMessageId!,
      event: "delivered",
    });
    expect(verifyDeliveryWebhookSignature(rawBody, "sha256=deadbeef", webhookSecret)).toBe(false);

    // Authentic HMAC-SHA256 webhook transitions `sent` -> `delivered`
    const sig = `sha256=${createHmac("sha256", webhookSecret).update(rawBody, "utf8").digest("hex")}`;
    expect(verifyDeliveryWebhookSignature(rawBody, sig, webhookSecret)).toBe(true);
    const validHook = await processEmailDeliveryTrackingEvent({
      providerMessageId: emailRow!.providerMessageId!,
      event: "delivered",
    });
    expect(validHook.updatedDeliveries).toBe(1);

    const afterWebhook = await getNotificationDetails(created.notificationId);
    const deliveredRow = afterWebhook?.deliveries.rows.find((r) => r.channelKey === "email");
    expect(deliveredRow?.status).toBe("delivered");
    expect(deliveredRow?.deliveredAt).not.toBeNull();
  });
});
