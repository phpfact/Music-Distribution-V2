import { NextRequest, NextResponse } from "next/server";
import {
  checkNotificationRateLimit,
  isPlainObject,
  resolveAuthenticatedNotificationCaller,
  toNotificationUserIdentity,
  verifySameOriginMutationRequest,
} from "@/lib/notifications/caller";
import {
  listInboxNotifications,
  markAllInboxNotificationsRead,
  markInboxNotificationRead,
} from "@/lib/notifications/inbox";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * Description: Read recent/paginated Software Notifications and unread count for the authenticated caller.
 * Input: Query parameters `panel`, `filter`, `page`, `pageSize`.
 * Output: JSON InboxPageResult or 401/400.
 * Use case: Bell Icon dropdown & live refresh across Platform, Tenant, and Customer panels.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const caller = await resolveAuthenticatedNotificationCaller(searchParams.get("panel"));
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }

  const filterRaw = searchParams.get("filter");
  const filter    = filterRaw === "unread" || filterRaw === "read" ? filterRaw : "all";
  const page      = Number(searchParams.get("page") || "1");
  const pageSize  = Number(searchParams.get("pageSize") || "8");

  const result = await listInboxNotifications(toNotificationUserIdentity(caller), {
    filter,
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    pageSize: Number.isInteger(pageSize) && pageSize >= 1 ? Math.min(50, pageSize) : 8,
  });

  return NextResponse.json(result, { headers: NO_STORE });
}

/**
 * Description: Mark one software notification or all unread notifications as read for the authenticated caller.
 * Input: JSON body `{ panel, action: "mark_read" | "mark_all_read", id? }`.
 * Output: Updated unread count and confirmation JSON.
 * Use case: Bell Icon dropdown and inbox read actions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function PATCH(request: NextRequest) {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return NextResponse.json({ error: "Forbidden cross-origin request" }, { status: 403, headers: NO_STORE });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400, headers: NO_STORE });
  }
  if (!isPlainObject(rawBody)) {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400, headers: NO_STORE });
  }

  const caller = await resolveAuthenticatedNotificationCaller(
    typeof rawBody.panel === "string" ? rawBody.panel : null,
  );
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }

  const guard = await checkNotificationRateLimit({
    bucket: "inbox-patch",
    actor: caller,
    limit: 60,
    windowSeconds: 60,
  });
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error }, { status: guard.status, headers: NO_STORE });
  }

  const identity = toNotificationUserIdentity(caller);
  if (rawBody.action === "mark_all_read") {
    const count   = await markAllInboxNotificationsRead(identity);
    const updated = await listInboxNotifications(identity, { page: 1, pageSize: 1 });
    return NextResponse.json({ ok: true, count, unreadCount: updated.unreadCount }, { headers: NO_STORE });
  }

  const id = typeof rawBody.id === "string" ? rawBody.id.trim() : "";
  if (rawBody.action === "mark_read" && id.length > 0 && id.length <= 128) {
    const marked = await markInboxNotificationRead(identity, id);
    if (!marked) {
      return NextResponse.json({ error: "Notification not found" }, { status: 404, headers: NO_STORE });
    }
    const updated = await listInboxNotifications(identity, { page: 1, pageSize: 1 });
    return NextResponse.json({ ok: true, unreadCount: updated.unreadCount }, { headers: NO_STORE });
  }

  return NextResponse.json({ error: "Unsupported inbox action" }, { status: 400, headers: NO_STORE });
}
