import "server-only";
import { validateEmail } from "@/lib/tenants/rules";
import { NOTIFICATION_TYPE_LABELS } from "../types";
import { listEmailConfigurations } from "../email/config";
import { sendEmailWithFallback } from "../email/mailer";
import type {
  ChannelAvailability,
  ChannelDeliveryResult,
  ChannelPayloadInput,
  DeliveryExecutionContext,
  DriverContext,
  NotificationChannelDriver,
} from "./contract";

/**
 * Description: Independent Email channel driver using purpose-routed SMTP and Backup SMTP fallback.
 * Input: Configured in `email_configurations` (`notification` + centralized `backup`).
 * Output: NotificationChannelDriver implementation for `"email"`.
 * Use case: Registered in ChannelRegistry for `"Email"`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export const emailChannelDriver: NotificationChannelDriver = {
  key: "email",
  displayName: "Email",
  supportsRetry: true,
  isComingSoon: false,

  async getAvailability(ctx: DriverContext): Promise<ChannelAvailability> {
    if (!ctx.enabledInRegistry) {
      return {
        key: "email",
        displayName: "Email",
        registered: true,
        enabled: false,
        configured: false,
        available: false,
        comingSoon: false,
        supportsRetry: true,
        reason: "Email channel is disabled in channel settings.",
      };
    }

    const configs = await listEmailConfigurations();
    const primary = configs.find((c) => c.purposeKey === "notification");
    const backup  = configs.find((c) => c.purposeKey === "backup");

    const primaryReady = Boolean(primary?.configured && primary.enabled);
    const backupReady  = Boolean(backup?.configured && backup.enabled);
    const configured   = primaryReady || backupReady;

    return {
      key: "email",
      displayName: "Email",
      registered: true,
      enabled: true,
      configured,
      available: configured,
      comingSoon: false,
      supportsRetry: true,
      reason: primaryReady
        ? null
        : backupReady
          ? "Primary Notification Email SMTP is disabled or unconfigured; Backup Email will be used."
          : "Configure and enable Notification Email (or Backup Email) SMTP in Settings.",
    };
  },

  async validateConfig(ctx: DriverContext): Promise<{ ok: boolean; message: string }> {
    const avail = await this.getAvailability(ctx);
    return { ok: avail.available, message: avail.reason ?? "Email SMTP configuration is ready." };
  },

  validatePayload(input: ChannelPayloadInput) {
    if (!input.subject.trim() || !input.description.trim()) {
      return { ok: false, error: "Subject and description are required for Email." };
    }
    return { ok: true };
  },

  async sendDelivery(ctx: DeliveryExecutionContext): Promise<ChannelDeliveryResult> {
    if (ctx.delivery.sentAt !== null && !ctx.explicitResend) {
      return {
        status: "sent",
        providerName: "smtp:notification",
        sentAt: ctx.delivery.sentAt,
        deliveredAt: ctx.delivery.deliveredAt,
        retryable: false,
        attempts: [],
      };
    }

    if (!ctx.recipient.email) {
      return {
        status: "failed",
        providerName: "smtp:notification",
        failureReason: "Recipient has no email address.",
        errorMessage: "Recipient has no email address.",
        retryable: false,
        attempts: [
          {
            providerKey: "smtp:notification",
            isFallback: false,
            status: "failed",
            failureReason: "Recipient has no email address.",
            errorMessage: "Recipient has no email address.",
          },
        ],
      };
    }

    const emailCheck = validateEmail(ctx.recipient.email);
    if (!emailCheck.ok) {
      return {
        status: "failed",
        providerName: "smtp:notification",
        failureReason: emailCheck.error,
        errorMessage: emailCheck.error,
        retryable: false,
        attempts: [
          {
            providerKey: "smtp:notification",
            isFallback: false,
            status: "failed",
            failureReason: emailCheck.error,
            errorMessage: emailCheck.error,
          },
        ],
      };
    }

    const seed = ctx.retryRequestId
      ? `${ctx.delivery.id}-${ctx.retryRequestId}`
      : `${ctx.delivery.id}-initial`;

    const outcome = await sendEmailWithFallback({
      purpose: "platform_notification",
      to: emailCheck.value,
      recipientName: ctx.recipient.displayName,
      subject: ctx.notification.subject,
      description: ctx.notification.description,
      typeLabel: NOTIFICATION_TYPE_LABELS[ctx.notification.notificationType],
      idempotencySeed: seed,
    });

    const events: ChannelDeliveryResult["events"] = [];
    if (outcome.usedFallback) {
      events.push({
        eventType: "fallback_triggered",
        metadata: {
          primaryProvider: "smtp:notification",
          backupSucceeded: outcome.ok,
        },
      });
    }
    if (outcome.ok) {
      events.push({
        eventType: "sent",
        metadata: {
          provider: outcome.providerName,
          providerMessageId: outcome.providerMessageId,
          usedFallback: outcome.usedFallback,
        },
      });
    } else {
      events.push({
        eventType: "failed",
        metadata: {
          provider: outcome.providerName,
          reason: outcome.failureReason,
        },
      });
    }

    return {
      status: outcome.status,
      providerName: outcome.providerName,
      providerMessageId: outcome.providerMessageId,
      failureReason: outcome.failureReason,
      errorMessage: outcome.errorMessage,
      sentAt: outcome.sentAt,
      retryable: !outcome.ok,
      attempts: outcome.attempts.map((attempt) => ({
        providerKey: attempt.providerKey,
        isFallback: attempt.isFallback,
        status: attempt.status,
        providerResponseId: attempt.providerResponseId,
        failureReason: attempt.failureReason,
        errorMessage: attempt.errorMessage,
      })),
      events,
    };
  },
};
