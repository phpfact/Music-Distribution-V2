import { NextRequest, NextResponse } from "next/server";
import { resolveAuthenticatedNotificationCaller } from "@/lib/notifications/caller";
import { getPublicFirebaseWebConfig } from "@/lib/notifications/push/config";
import { countCallerActivePushSubscriptions } from "@/lib/notifications/push/subscriptions";

export const dynamic = "force-dynamic";

/**
 * Description: Return ONLY public browser-safe Firebase Web SDK configuration and active subscription count.
 * Input: Query parameter `panel` (`platform` | `tenant` | `customer`).
 * Output: JSON `{ enabled, configured, firebaseConfig, vapidPublicKey, activeDeviceCount }` — never Service Account credentials.
 * Use case: PushClientManager browser initialization across all 3 panels.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function GET(request: NextRequest) {
  const caller = await resolveAuthenticatedNotificationCaller(request.nextUrl.searchParams.get("panel"));
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const publicConfig = await getPublicFirebaseWebConfig();
  const activeDeviceCount = await countCallerActivePushSubscriptions(
    caller.scope === "platform_owner"
      ? { scope: "platform_owner", ownerId: caller.ownerId }
      : { scope: "tenant_user", tenantId: caller.tenantId, userId: caller.userId, area: caller.area, db: caller.db },
  );

  return NextResponse.json(
    {
      ...publicConfig,
      activeDeviceCount,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
