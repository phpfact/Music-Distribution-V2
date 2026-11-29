import "server-only";
import { getControlDb } from "@/lib/db/control";
import { openTenantDatabase } from "@/lib/workspace/context";
import { isUuid } from "@/lib/uuid";
import type {
  ChannelAvailability,
  ChannelDeliveryResult,
  ChannelPayloadInput,
  DeliveryExecutionContext,
  DriverContext,
  NotificationChannelDriver,
} from "./contract";

/**
 * Description: Independent Software Notification (Bell Icon inbox) channel driver.
 * Input: Eligible Platform Owner or Tenant/Customer user recipient.
 * Output: NotificationChannelDriver implementation for `"software_notification"`.
 * Use case: Registered in ChannelRegistry for `"Software Notification"`. Retries never duplicate rows.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export const softwareChannelDriver: NotificationChannelDriver = {
  key: "software_notification",
  displayName: "Software Notification",
  supportsRetry: false,
  isComingSoon: false,

  async getAvailability(ctx: DriverContext): Promise<ChannelAvailability> {
    return {
      key: "software_notification",
      displayName: "Software Notification",
      registered: true,
      enabled: ctx.enabledInRegistry,
      configured: true,
      available: ctx.enabledInRegistry,
      comingSoon: false,
      supportsRetry: false,
      reason: ctx.enabledInRegistry ? null : "Software Notification channel is disabled in channel settings.",
    };
  },

  async validateConfig(ctx: DriverContext): Promise<{ ok: boolean; message: string }> {
    const avail = await this.getAvailability(ctx);
    return { ok: avail.available, message: avail.reason ?? "Software Notification channel is ready." };
  },

  validatePayload(input: ChannelPayloadInput) {
    if (!input.subject.trim() || !input.description.trim()) {
      return { ok: false, error: "Subject and description are required for Software Notification." };
    }
    return { ok: true };
  },

  async sendDelivery(ctx: DeliveryExecutionContext): Promise<ChannelDeliveryResult> {
    if (ctx.triggerSource === "manual_retry") {
      const reason = "Software Notification is not eligible for resend.";
      return {
        status: "skipped",
        providerName: "internal_software",
        failureReason: reason,
        errorMessage: reason,
        retryable: false,
        attempts: [],
      };
    }

    if (ctx.recipient.recipientScope === "tenant_announcement") {
      return {
        status: "skipped",
        providerName: "internal_software",
        failureReason: "Recipient scope is announcement-only.",
        errorMessage: "Recipient scope is announcement-only.",
        retryable: false,
        attempts: [],
      };
    }

    try {
      if (ctx.recipient.recipientScope === "platform_owner") {
        if (!isUuid(ctx.recipient.userId)) throw new Error("Invalid Platform Owner recipient id.");
        const db       = getControlDb();
        const existing = await db.platformSoftwareNotification.findUnique({
          where: {
            notificationId_ownerId: {
              notificationId: ctx.notification.id,
              ownerId: ctx.recipient.userId,
            },
          },
          select: { id: true },
        });
        const row =
          existing ??
          (await db.platformSoftwareNotification.create({
            data: {
              notificationId: ctx.notification.id,
              deliveryId: ctx.delivery.id,
              ownerId: ctx.recipient.userId,
              subject: ctx.notification.subject.slice(0, 255),
              description: ctx.notification.description,
              notificationType: ctx.notification.notificationType,
            },
            select: { id: true },
          }));

        return {
          status: "created",
          providerName: "internal_software",
          providerMessageId: row.id,
          sentAt: new Date(),
          retryable: false,
          attempts: [
            {
              providerKey: "internal_software",
              isFallback: false,
              status: "succeeded",
              providerResponseId: row.id,
            },
          ],
          events: existing ? [] : [{ eventType: "created", metadata: { inboxItemId: row.id } }],
        };
      }

      if (!ctx.recipient.tenantId || !isUuid(ctx.recipient.tenantId) || !isUuid(ctx.recipient.userId)) {
        throw new Error("Invalid tenant recipient identifiers.");
      }

      const area     = ctx.recipient.recipientScope === "customer_user" ? "customer" : "tenant";
      const tenantDb = await openTenantDatabase(ctx.recipient.tenantId);
      const existing = await tenantDb.softwareNotification.findUnique({
        where: {
          sourceNotificationId_userId_area: {
            sourceNotificationId: ctx.notification.id,
            userId: ctx.recipient.userId,
            area,
          },
        },
        select: { id: true },
      });

      const row =
        existing ??
        (await tenantDb.softwareNotification.create({
          data: {
            sourceNotificationId: ctx.notification.id,
            userId: ctx.recipient.userId,
            area,
            subject: ctx.notification.subject.slice(0, 255),
            description: ctx.notification.description,
            notificationType: ctx.notification.notificationType,
          },
          select: { id: true },
        }));

      return {
        status: "created",
        providerName: "internal_software",
        providerMessageId: row.id,
        sentAt: new Date(),
        retryable: false,
        attempts: [
          {
            providerKey: "internal_software",
            isFallback: false,
            status: "succeeded",
            providerResponseId: row.id,
          },
        ],
        events: existing ? [] : [{ eventType: "created", metadata: { inboxItemId: row.id, area } }],
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        status: "failed",
        providerName: "internal_software",
        failureReason: "Could not deliver in-app software notification.",
        errorMessage: detail.slice(0, 1000),
        retryable: false,
        attempts: [
          {
            providerKey: "internal_software",
            isFallback: false,
            status: "failed",
            failureReason: "Could not deliver in-app software notification.",
            errorMessage: detail.slice(0, 1000),
          },
        ],
        events: [{ eventType: "failed", metadata: { detail: detail.slice(0, 300) } }],
      };
    }
  },
};
