import "server-only";
import { FIREBASE_FCM_PROVIDER } from "../push/config";
import { firebaseFcmProvider } from "../push/firebase-fcm.provider";
import { getPushProvider } from "../push/provider";
import { deactivateInvalidPushTokens, listActiveTokensForRecipient } from "../push/subscriptions";
import type {
  ChannelAvailability,
  ChannelDeliveryResult,
  ChannelPayloadInput,
  DeliveryExecutionContext,
  DriverContext,
  NotificationChannelDriver,
} from "./contract";

/**
 * Description: Resolve the appropriate target inbox URL for a push notification click by recipient scope.
 * Input: Recipient scope.
 * Output: Relative dashboard inbox path.
 * Use case: PushNotificationDriver click action URL.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
function targetLinkForScope(
  scope: DeliveryExecutionContext["recipient"]["recipientScope"],
): string {
  if (scope === "platform_owner") return "/platform/notifications/inbox";
  if (scope === "customer_user") return "/customer/notifications";
  return "/tenant/notifications";
}

/**
 * Description: Independent Push Notification driver backed by the extensible PushProvider registry (default: Firebase FCM).
 * Input: Firebase FCM provider configuration and per-user push subscriptions.
 * Output: NotificationChannelDriver implementation for `"push_notification"`.
 * Use case: Registered in ChannelRegistry for `"Push Notification"`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export const pushChannelDriver: NotificationChannelDriver = {
  key: "push_notification",
  displayName: "Push Notification",
  supportsRetry: true,
  isComingSoon: false,

  async getAvailability(ctx: DriverContext): Promise<ChannelAvailability> {
    if (!ctx.enabledInRegistry) {
      return {
        key: "push_notification",
        displayName: "Push Notification",
        registered: true,
        enabled: false,
        configured: false,
        available: false,
        comingSoon: false,
        supportsRetry: true,
        reason: "Push Notification channel is disabled in channel settings.",
      };
    }

    const provider = getPushProvider(FIREBASE_FCM_PROVIDER) ?? firebaseFcmProvider;
    const avail    = await provider.getAvailability();
    return {
      key: "push_notification",
      displayName: "Push Notification",
      registered: true,
      enabled: avail.enabled,
      configured: avail.configured,
      available: avail.available,
      comingSoon: false,
      supportsRetry: true,
      reason: avail.reason,
    };
  },

  async validateConfig(ctx: DriverContext): Promise<{ ok: boolean; message: string }> {
    const avail = await this.getAvailability(ctx);
    return { ok: avail.available, message: avail.reason ?? "Firebase FCM push provider is ready." };
  },

  validatePayload(input: ChannelPayloadInput) {
    if (!input.subject.trim() || !input.description.trim()) {
      return { ok: false, error: "Subject and description are required for Push Notification." };
    }
    return { ok: true };
  },

  async sendDelivery(ctx: DeliveryExecutionContext): Promise<ChannelDeliveryResult> {
    if (ctx.delivery.sentAt !== null && !ctx.explicitResend) {
      return {
        status: "sent",
        providerName: FIREBASE_FCM_PROVIDER,
        sentAt: ctx.delivery.sentAt,
        retryable: false,
        attempts: [],
      };
    }

    const provider = getPushProvider(FIREBASE_FCM_PROVIDER) ?? firebaseFcmProvider;
    const avail    = await provider.getAvailability();
    if (!avail.available) {
      const reason = avail.reason ?? "Push Notification provider is not configured or enabled.";
      return {
        status: "failed",
        providerName: FIREBASE_FCM_PROVIDER,
        failureReason: reason,
        errorMessage: reason,
        retryable: true,
        attempts: [
          {
            providerKey: FIREBASE_FCM_PROVIDER,
            isFallback: false,
            status: "failed",
            failureReason: reason,
            errorMessage: reason,
          },
        ],
      };
    }

    const tokens = await listActiveTokensForRecipient(ctx.recipient);
    if (tokens.length === 0) {
      const reason = "Recipient has no active browser push subscription.";
      return {
        status: "skipped",
        providerName: FIREBASE_FCM_PROVIDER,
        failureReason: reason,
        errorMessage: reason,
        retryable: true,
        attempts: [
          {
            providerKey: FIREBASE_FCM_PROVIDER,
            isFallback: false,
            status: "failed",
            failureReason: reason,
            errorMessage: reason,
          },
        ],
        events: [{ eventType: "skipped_no_subscription", metadata: { reason } }],
      };
    }

    const link   = targetLinkForScope(ctx.recipient.recipientScope);
    const result = await provider.sendToTokens(tokens, {
      title: ctx.notification.subject,
      body: ctx.notification.description,
      link,
      data: {
        notificationId: ctx.notification.id,
        deliveryId: ctx.delivery.id,
        type: ctx.notification.notificationType,
        url: link,
      },
    });

    if (result.invalidTokens.length > 0) {
      await deactivateInvalidPushTokens(ctx.recipient, result.invalidTokens);
    }

    const events: ChannelDeliveryResult["events"] = [];
    if (result.invalidTokens.length > 0) {
      events.push({
        eventType: "token_invalidated",
        metadata: { count: result.invalidTokens.length },
      });
    }

    if (result.ok) {
      const firstId = result.results.find((item) => item.ok && item.messageId)?.messageId ?? null;
      events.push({
        eventType: "sent",
        metadata: { sentCount: result.sentCount, failedCount: result.failedCount },
      });
      return {
        status: "sent",
        providerName: FIREBASE_FCM_PROVIDER,
        providerMessageId: firstId,
        sentAt: new Date(),
        retryable: false,
        attempts: [
          {
            providerKey: FIREBASE_FCM_PROVIDER,
            isFallback: false,
            status: "succeeded",
            providerResponseId: firstId,
          },
        ],
        events,
      };
    }

    const errorDetail =
      result.fatalError ||
      result.results.find((item) => !item.ok)?.errorMessage ||
      "Firebase FCM delivery failed.";
    const failureReason =
      result.invalidTokens.length === tokens.length
        ? "All registered push tokens were invalid or expired and were deactivated."
        : errorDetail.slice(0, 500);

    events.push({
      eventType: "failed",
      metadata: { reason: failureReason, failedCount: result.failedCount },
    });

    return {
      status: "failed",
      providerName: FIREBASE_FCM_PROVIDER,
      failureReason,
      errorMessage: errorDetail.slice(0, 1000),
      retryable: true,
      attempts: [
        {
          providerKey: FIREBASE_FCM_PROVIDER,
          isFallback: false,
          status: "failed",
          failureReason,
          errorMessage: errorDetail.slice(0, 1000),
        },
      ],
      events,
    };
  },
};
