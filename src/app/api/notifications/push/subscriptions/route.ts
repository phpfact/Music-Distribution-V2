import { NextRequest, NextResponse } from "next/server";
import { resolveAuthenticatedNotificationCaller } from "@/lib/notifications/caller";
import {
  countCallerActivePushSubscriptions,
  parsePushToken,
  removePushSubscription,
  upsertPushSubscription,
  type PushSubscriberIdentity,
} from "@/lib/notifications/push/subscriptions";

export const dynamic = "force-dynamic";

function toSubscriberIdentity(
  caller: NonNullable<Awaited<ReturnType<typeof resolveAuthenticatedNotificationCaller>>>,
): PushSubscriberIdentity {
  if (caller.scope === "platform_owner") {
    return { scope: "platform_owner", ownerId: caller.ownerId };
  }
  return {
    scope: "tenant_user",
    tenantId: caller.tenantId,
    userId: caller.userId,
    area: caller.area,
    db: caller.db,
  };
}

/**
 * Description: Register or refresh a browser FCM token strictly under the caller's verified tenant, panel, and user.
 * Input: JSON `{ panel, token, deviceLabel? }`.
 * Output: Subscription id and current active device count.
 * Use case: Browser Push Notification permission grant & token refresh.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const caller = await resolveAuthenticatedNotificationCaller(
    typeof body.panel === "string" ? body.panel : null,
  );
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const token = parsePushToken(body.token);
  if (!token) {
    return NextResponse.json({ error: "Invalid FCM registration token" }, { status: 400 });
  }

  const identity          = toSubscriberIdentity(caller);
  const deviceLabel       = typeof body.deviceLabel === "string" ? body.deviceLabel : null;
  const userAgent         = request.headers.get("user-agent");
  const { id }            = await upsertPushSubscription(identity, token, { deviceLabel, userAgent });
  const activeDeviceCount = await countCallerActivePushSubscriptions(identity);

  return NextResponse.json(
    { ok: true, id, activeDeviceCount },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * Description: Remove a browser FCM token owned by the verified caller.
 * Input: JSON `{ panel, token }`.
 * Output: Deleted count and remaining active device count.
 * Use case: User unsubscribes their device from Web Push notifications.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function DELETE(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const caller = await resolveAuthenticatedNotificationCaller(
    typeof body.panel === "string" ? body.panel : null,
  );
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const token = parsePushToken(body.token);
  if (!token) {
    return NextResponse.json({ error: "Invalid FCM registration token" }, { status: 400 });
  }

  const identity          = toSubscriberIdentity(caller);
  const removed           = await removePushSubscription(identity, token);
  const activeDeviceCount = await countCallerActivePushSubscriptions(identity);

  return NextResponse.json(
    { ok: true, removed, activeDeviceCount },
    { headers: { "Cache-Control": "no-store" } },
  );
}
