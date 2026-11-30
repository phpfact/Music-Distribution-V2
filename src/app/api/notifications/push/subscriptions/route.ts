import { NextRequest, NextResponse } from "next/server";
import {
  checkNotificationRateLimit,
  isPlainObject,
  resolveAuthenticatedNotificationCaller,
  toNotificationUserIdentity,
  verifySameOriginMutationRequest,
} from "@/lib/notifications/caller";
import {
  countCallerActivePushSubscriptions,
  parsePushToken,
  removePushSubscription,
  upsertPushSubscription,
} from "@/lib/notifications/push/subscriptions";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

type SubscriptionMutationContext = {
  caller: NonNullable<Awaited<ReturnType<typeof resolveAuthenticatedNotificationCaller>>>;
  body: Record<string, unknown>;
  token: string;
};

async function authenticateSubscriptionMutation(
  request: NextRequest,
  bucket: string,
): Promise<{ ok: true; ctx: SubscriptionMutationContext } | { ok: false; response: NextResponse }> {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Forbidden cross-origin request" }, { status: 403, headers: NO_STORE }),
    };
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid JSON payload" }, { status: 400, headers: NO_STORE }),
    };
  }
  if (!isPlainObject(rawBody)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid JSON payload" }, { status: 400, headers: NO_STORE }),
    };
  }

  const caller = await resolveAuthenticatedNotificationCaller(
    typeof rawBody.panel === "string" ? rawBody.panel : null,
  );
  if (!caller) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE }),
    };
  }

  const guard = await checkNotificationRateLimit({
    bucket,
    actor: caller,
    limit: 30,
    windowSeconds: 60,
  });
  if (!guard.ok) {
    return {
      ok: false,
      response: NextResponse.json({ error: guard.error }, { status: guard.status, headers: NO_STORE }),
    };
  }

  const token = parsePushToken(rawBody.token);
  if (!token) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid FCM registration token" }, { status: 400, headers: NO_STORE }),
    };
  }

  return { ok: true, ctx: { caller, body: rawBody, token } };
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
  const auth = await authenticateSubscriptionMutation(request, "push-sub-upsert");
  if (!auth.ok) return auth.response;

  const { caller, body, token } = auth.ctx;
  const identity                = toNotificationUserIdentity(caller);
  const deviceLabel             = typeof body.deviceLabel === "string" ? body.deviceLabel : null;
  const userAgent               = request.headers.get("user-agent");
  const { id }                  = await upsertPushSubscription(identity, token, { deviceLabel, userAgent });
  const activeDeviceCount       = await countCallerActivePushSubscriptions(identity);

  return NextResponse.json({ ok: true, id, activeDeviceCount }, { headers: NO_STORE });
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
  const auth = await authenticateSubscriptionMutation(request, "push-sub-delete");
  if (!auth.ok) return auth.response;

  const { caller, token } = auth.ctx;
  const identity          = toNotificationUserIdentity(caller);
  const removed           = await removePushSubscription(identity, token);
  const activeDeviceCount = await countCallerActivePushSubscriptions(identity);

  return NextResponse.json({ ok: true, removed, activeDeviceCount }, { headers: NO_STORE });
}
