import "server-only";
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
 * Description: Independent Announcement Bar channel driver writing once per selected tenant DB.
 * Input: Selected tenant recipient (`tenant_announcement`).
 * Output: NotificationChannelDriver implementation for `"announcement_bar"`.
 * Use case: Registered in ChannelRegistry for `"Announcement Bar"`. Retries are blocked (`supportsRetry: false`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export const announcementChannelDriver: NotificationChannelDriver = {
  key: "announcement_bar",
  displayName: "Announcement Bar",
  supportsRetry: false,
  isComingSoon: false,

  async getAvailability(ctx: DriverContext): Promise<ChannelAvailability> {
    return {
      key: "announcement_bar",
      displayName: "Announcement Bar",
      registered: true,
      enabled: ctx.enabledInRegistry,
      configured: true,
      available: ctx.enabledInRegistry,
      comingSoon: false,
      supportsRetry: false,
      reason: ctx.enabledInRegistry ? null : "Announcement Bar channel is disabled in channel settings.",
    };
  },

  async validateConfig(ctx: DriverContext): Promise<{ ok: boolean; message: string }> {
    const avail = await this.getAvailability(ctx);
    return { ok: avail.available, message: avail.reason ?? "Announcement Bar channel is ready." };
  },

  validatePayload(input: ChannelPayloadInput) {
    if (!input.subject.trim() || !input.description.trim()) {
      return { ok: false, error: "Subject and description are required for Announcement Bar." };
    }
    if (
      input.announcementStartAt &&
      input.announcementEndAt &&
      input.announcementStartAt.getTime() > input.announcementEndAt.getTime()
    ) {
      return { ok: false, error: "Announcement End Date cannot be earlier than Start Date." };
    }
    return { ok: true };
  },

  async sendDelivery(ctx: DeliveryExecutionContext): Promise<ChannelDeliveryResult> {
    if (ctx.recipient.recipientScope !== "tenant_announcement" || !ctx.recipient.tenantId || !isUuid(ctx.recipient.tenantId)) {
      const reason = "Announcement Bar targets eligible tenants only.";
      return {
        status: "skipped",
        providerName: "internal_announcement",
        failureReason: reason,
        errorMessage: reason,
        retryable: false,
        attempts: [],
      };
    }

    // Never recreate an announcement on retry or duplicate job runs.
    if (ctx.triggerSource === "manual_retry") {
      const reason = "Announcement Bar is not eligible for resend.";
      return {
        status: "skipped",
        providerName: "internal_announcement",
        failureReason: reason,
        errorMessage: reason,
        retryable: false,
        attempts: [],
      };
    }

    try {
      const tenantDb = await openTenantDatabase(ctx.recipient.tenantId);
      const existing = await tenantDb.tenantAnnouncement.findUnique({
        where: { sourceNotificationId: ctx.notification.id },
        select: { id: true },
      });

      if (existing) {
        return {
          status: "created",
          providerName: "internal_announcement",
          providerMessageId: existing.id,
          sentAt: new Date(),
          retryable: false,
          attempts: [
            {
              providerKey: "internal_announcement",
              isFallback: false,
              status: "succeeded",
              providerResponseId: existing.id,
            },
          ],
        };
      }

      const created = await tenantDb.tenantAnnouncement.create({
        data: {
          sourceNotificationId: ctx.notification.id,
          title: ctx.notification.subject.slice(0, 255),
          message: ctx.notification.description,
          style: ctx.notification.announcementStyle ?? "info",
          priority: ctx.notification.announcementPriority ?? 10,
          isActive: ctx.notification.announcementActive,
          dismissible: ctx.notification.announcementDismissible,
          startsAt: ctx.notification.announcementStartAt,
          endsAt: ctx.notification.announcementEndAt,
        },
        select: { id: true },
      });

      return {
        status: "created",
        providerName: "internal_announcement",
        providerMessageId: created.id,
        sentAt: new Date(),
        retryable: false,
        attempts: [
          {
            providerKey: "internal_announcement",
            isFallback: false,
            status: "succeeded",
            providerResponseId: created.id,
          },
        ],
        events: [{ eventType: "created", metadata: { announcementId: created.id } }],
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        status: "failed",
        providerName: "internal_announcement",
        failureReason: "Could not create announcement in tenant workspace.",
        errorMessage: detail.slice(0, 1000),
        retryable: false,
        attempts: [
          {
            providerKey: "internal_announcement",
            isFallback: false,
            status: "failed",
            failureReason: "Could not create announcement in tenant workspace.",
            errorMessage: detail.slice(0, 1000),
          },
        ],
        events: [{ eventType: "failed", metadata: { detail: detail.slice(0, 300) } }],
      };
    }
  },
};
