import "server-only";
/**
 * Delivery confirmation handler for external email delivery-tracking webhooks/DSN.
 *
 * SMTP acceptance sets status to `sent`. A delivery record transitions to `delivered`
 * ONLY when an authenticated delivery-tracking callback confirms delivery.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { getControlDb } from "@/lib/db/control";
import { computeOverallNotificationStatus, type DeliveryStatusValue } from "../types";

export type DeliveryWebhookEvent = {
  providerMessageId: string;
  event: "delivered" | "bounced" | "failed";
  reason?: string;
  occurredAt?: string;
};

/**
 * Description: Verify the HMAC-SHA256 webhook signature using constant-time comparison.
 * Input: Raw body string, `x-notification-signature` header, and configured shared secret.
 * Output: True when the signature matches.
 * Use case: POST /api/notifications/email/delivery-webhook.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function verifyDeliveryWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string | undefined,
): boolean {
  if (!secret || secret.trim().length < 16 || !signatureHeader) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const supplied = signatureHeader.replace(/^sha256=/i, "").trim().toLowerCase();
  if (expected.length !== supplied.length) return false;
  return timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(supplied, "utf8"));
}

/**
 * Description: Apply a verified delivery-tracking confirmation (`delivered` or `failed`) by providerMessageId.
 * Input: Verified webhook payload.
 * Output: Count of updated notification deliveries and dispatch logs.
 * Use case: Email delivery tracking webhook endpoint and automated tests.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function processEmailDeliveryTrackingEvent(
  payload: DeliveryWebhookEvent,
): Promise<{ updatedDeliveries: number; updatedDispatchLogs: number }> {
  const messageId  = payload.providerMessageId.trim();
  const occurredAt = payload.occurredAt ? new Date(payload.occurredAt) : new Date();
  const safeTime   = Number.isNaN(occurredAt.getTime()) ? new Date() : occurredAt;
  const db         = getControlDb();

  const deliveries = await db.notificationDelivery.findMany({
    where: { providerMessageId: messageId, channelKey: "email" },
    select: { id: true, notificationId: true, tenantId: true, status: true },
  });

  let updatedDeliveries = 0;
  const touchedNotifications = new Set<string>();

  for (const delivery of deliveries) {
    if (payload.event === "delivered") {
      await db.notificationDelivery.update({
        where: { id: delivery.id },
        data: { status: "delivered", deliveredAt: safeTime, failureReason: null },
      });
      await db.notificationEvent.create({
        data: {
          notificationId: delivery.notificationId,
          deliveryId: delivery.id,
          tenantId: delivery.tenantId,
          actorScope: "webhook",
          channelKey: "email",
          eventType: "delivered",
          metadata: { providerMessageId: messageId },
          occurredAt: safeTime,
        },
      });
      updatedDeliveries += 1;
      touchedNotifications.add(delivery.notificationId);
    } else if (delivery.status === "sent") {
      const reason = payload.reason?.slice(0, 500) || "Reported bounced/failed by delivery tracker";
      await db.notificationDelivery.update({
        where: { id: delivery.id },
        data: { status: "failed", failureReason: reason, lastError: reason },
      });
      await db.notificationEvent.create({
        data: {
          notificationId: delivery.notificationId,
          deliveryId: delivery.id,
          tenantId: delivery.tenantId,
          actorScope: "webhook",
          channelKey: "email",
          eventType: "bounce_failed",
          metadata: { providerMessageId: messageId, reason },
          occurredAt: safeTime,
        },
      });
      updatedDeliveries += 1;
      touchedNotifications.add(delivery.notificationId);
    }
  }

  for (const notificationId of touchedNotifications) {
    const allDeliveries = await db.notificationDelivery.findMany({
      where: { notificationId },
      select: { status: true },
    });
    const overallStatus = computeOverallNotificationStatus(
      allDeliveries.map((d) => d.status as DeliveryStatusValue),
    );
    await db.notification.update({
      where: { id: notificationId },
      data: { overallStatus },
    });
  }

  const dispatchResult = await db.emailDispatchLog.updateMany({
    where: { providerMessageId: messageId },
    data:
      payload.event === "delivered"
        ? { status: "delivered", deliveredAt: safeTime }
        : { status: "failed" },
  });

  return { updatedDeliveries, updatedDispatchLogs: dispatchResult.count };
}
