import { NextRequest, NextResponse } from "next/server";
import {
  processEmailDeliveryTrackingEvent,
  verifyDeliveryWebhookSignature,
  type DeliveryWebhookEvent,
} from "@/lib/notifications/email/delivery-webhook";

export const dynamic = "force-dynamic";

/**
 * Description: Authenticated delivery-tracking webhook converting SMTP `sent` records to `delivered` ONLY upon verified confirmation.
 * Input: HMAC-SHA256 signed JSON `{ providerMessageId, event: "delivered" | "bounced" | "failed", reason?, occurredAt? }`.
 * Output: Counts of updated deliveries and dispatch logs.
 * Use case: Supported delivery-tracking mechanism required before marking email as `Delivered`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function POST(request: NextRequest) {
  const secret = process.env.EMAIL_DELIVERY_WEBHOOK_SECRET;
  if (!secret || secret.trim().length < 16) {
    return NextResponse.json(
      { error: "Email delivery webhook verification secret is not configured." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const rawBody   = await request.text();
  const signature = request.headers.get("x-notification-signature");
  if (!verifyDeliveryWebhookSignature(rawBody, signature, secret)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let parsed: Partial<DeliveryWebhookEvent>;
  try {
    parsed = JSON.parse(rawBody) as Partial<DeliveryWebhookEvent>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  if (
    typeof parsed.providerMessageId !== "string" ||
    !parsed.providerMessageId.trim() ||
    (parsed.event !== "delivered" && parsed.event !== "bounced" && parsed.event !== "failed")
  ) {
    return NextResponse.json({ error: "Invalid delivery event payload" }, { status: 400 });
  }

  const outcome = await processEmailDeliveryTrackingEvent({
    providerMessageId: parsed.providerMessageId,
    event: parsed.event,
    reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
    occurredAt: typeof parsed.occurredAt === "string" ? parsed.occurredAt : undefined,
  });

  return NextResponse.json({ ok: true, ...outcome }, { headers: { "Cache-Control": "no-store" } });
}
