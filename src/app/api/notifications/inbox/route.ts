import { NextRequest, NextResponse } from "next/server";
import { resolveAuthenticatedNotificationCaller } from "@/lib/notifications/caller";
import {
  listInboxNotifications,
  markAllInboxNotificationsRead,
  markInboxNotificationRead,
  type InboxIdentity,
} from "@/lib/notifications/inbox";

export const dynamic = "force-dynamic";

function toInboxIdentity(
  caller: NonNullable<Awaited<ReturnType<typeof resolveAuthenticatedNotificationCaller>>>,
): InboxIdentity {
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
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const filterRaw = searchParams.get("filter");
  const filter    = filterRaw === "unread" || filterRaw === "read" ? filterRaw : "all";
  const page      = Number(searchParams.get("page") || "1");
  const pageSize  = Number(searchParams.get("pageSize") || "8");

  const result = await listInboxNotifications(toInboxIdentity(caller), {
    filter,
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    pageSize: Number.isInteger(pageSize) && pageSize >= 1 ? Math.min(50, pageSize) : 8,
  });

  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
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

  const identity = toInboxIdentity(caller);
  if (body.action === "mark_all_read") {
    const count   = await markAllInboxNotificationsRead(identity);
    const updated = await listInboxNotifications(identity, { page: 1, pageSize: 1 });
    return NextResponse.json({ ok: true, count, unreadCount: updated.unreadCount });
  }

  if (body.action === "mark_read" && typeof body.id === "string") {
    const marked  = await markInboxNotificationRead(identity, body.id);
    if (!marked) {
      return NextResponse.json({ error: "Notification not found" }, { status: 404 });
    }
    const updated = await listInboxNotifications(identity, { page: 1, pageSize: 1 });
    return NextResponse.json({ ok: true, unreadCount: updated.unreadCount });
  }

  return NextResponse.json({ error: "Unsupported inbox action" }, { status: 400 });
}
