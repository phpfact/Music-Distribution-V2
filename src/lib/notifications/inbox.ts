import "server-only";
/**
 * Software Notification (Bell Icon + Inbox) service across all three panels
 * (.vibe/memory/notification-engine.md).
 *
 * Strictly enforces panel, tenant, and user isolation:
 * - Platform Owners query only `platform_software_notifications` for `ownerId`.
 * - Tenant Staff and Customers query only `software_notifications` inside their
 *   own tenant database for `(userId, area)`.
 */
import { getControlDb } from "@/lib/db/control";
import type { TenantDb } from "@/lib/db/tenant";
import { isUuid } from "@/lib/uuid";

export type InboxIdentity =
  | { scope: "platform_owner"; ownerId: string }
  | { scope: "tenant_user"; tenantId: string; userId: string; area: "tenant" | "customer"; db: TenantDb };

export type InboxItemView = {
  id: string;
  sourceNotificationId: string;
  subject: string;
  description: string;
  notificationType: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
};

export type InboxPageResult = {
  items: InboxItemView[];
  unreadCount: number;
  total: number;
  page: number;
  pageCount: number;
};

/**
 * Description: Fetch paginated Software Notifications and unread count for the authenticated caller.
 * Input: Verified InboxIdentity and query options (`filter`, `page`, `pageSize`).
 * Output: InboxPageResult strictly scoped to the caller.
 * Use case: Bell Icon dropdown (recent 8) and "View All Notifications" inbox pages.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function listInboxNotifications(
  identity: InboxIdentity,
  options: { filter?: "all" | "unread" | "read"; page?: number; pageSize?: number } = {},
): Promise<InboxPageResult> {
  const filter   = options.filter ?? "all";
  const pageSize = Math.min(50, Math.max(1, options.pageSize ?? 20));
  const pageReq  = Math.max(1, options.page ?? 1);

  if (identity.scope === "platform_owner") {
    const db        = getControlDb();
    const baseWhere = { ownerId: identity.ownerId };
    const where     = {
      ...baseWhere,
      ...(filter === "unread" ? { isRead: false } : filter === "read" ? { isRead: true } : {}),
    };

    const [unreadCount, total] = await Promise.all([
      db.platformSoftwareNotification.count({ where: { ...baseWhere, isRead: false } }),
      db.platformSoftwareNotification.count({ where }),
    ]);
    const pageCount   = Math.max(1, Math.ceil(total / pageSize));
    const clampedPage = Math.min(pageReq, pageCount);
    const rows        = await db.platformSoftwareNotification.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (clampedPage - 1) * pageSize,
      take: pageSize,
    });

    return {
      items: rows.map((row) => ({
        id: row.id,
        sourceNotificationId: row.notificationId,
        subject: row.subject,
        description: row.description,
        notificationType: row.notificationType,
        isRead: row.isRead,
        readAt: row.readAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
      unreadCount,
      total,
      page: clampedPage,
      pageCount,
    };
  }

  const baseWhere = { userId: identity.userId, area: identity.area };
  const where     = {
    ...baseWhere,
    ...(filter === "unread" ? { isRead: false } : filter === "read" ? { isRead: true } : {}),
  };

  const [unreadCount, total] = await Promise.all([
    identity.db.softwareNotification.count({ where: { ...baseWhere, isRead: false } }),
    identity.db.softwareNotification.count({ where }),
  ]);
  const pageCount   = Math.max(1, Math.ceil(total / pageSize));
  const clampedPage = Math.min(pageReq, pageCount);
  const rows        = await identity.db.softwareNotification.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (clampedPage - 1) * pageSize,
    take: pageSize,
  });

  return {
    items: rows.map((row) => ({
      id: row.id,
      sourceNotificationId: row.sourceNotificationId,
      subject: row.subject,
      description: row.description,
      notificationType: row.notificationType,
      isRead: row.isRead,
      readAt: row.readAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
    unreadCount,
    total,
    page: clampedPage,
    pageCount,
  };
}

/**
 * Description: Mark one software notification as read (owned strictly by caller) and record a read event.
 * Input: Verified InboxIdentity and inbox item UUID.
 * Output: Boolean indicating whether an unread item was updated.
 * Use case: Bell Icon dropdown item click or inbox page "Mark as Read" action.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function markInboxNotificationRead(
  identity: InboxIdentity,
  itemId: string,
): Promise<boolean> {
  if (!isUuid(itemId)) return false;
  const now = new Date();

  if (identity.scope === "platform_owner") {
    const db   = getControlDb();
    const item = await db.platformSoftwareNotification.findFirst({
      where: { id: itemId, ownerId: identity.ownerId },
      select: { id: true, notificationId: true, deliveryId: true, isRead: true },
    });
    if (!item) return false;
    if (item.isRead) return true;

    await db.platformSoftwareNotification.update({
      where: { id: item.id },
      data: { isRead: true, readAt: now },
    });
    await db.notificationEvent.create({
      data: {
        notificationId: item.notificationId,
        deliveryId: item.deliveryId,
        actorScope: "platform_owner",
        actorId: identity.ownerId,
        channelKey: "software_notification",
        eventType: "read",
        occurredAt: now,
      },
    });
    return true;
  }

  const item = await identity.db.softwareNotification.findFirst({
    where: { id: itemId, userId: identity.userId, area: identity.area },
    select: { id: true, sourceNotificationId: true, isRead: true },
  });
  if (!item) return false;
  if (item.isRead) return true;

  await identity.db.softwareNotification.update({
    where: { id: item.id },
    data: { isRead: true, readAt: now },
  });

  await getControlDb().notificationEvent.create({
    data: {
      notificationId: item.sourceNotificationId,
      tenantId: identity.tenantId,
      actorScope: identity.area === "customer" ? "customer_user" : "tenant_staff",
      actorId: identity.userId,
      channelKey: "software_notification",
      eventType: "read",
      occurredAt: now,
    },
  });
  return true;
}

/**
 * Description: Mark all unread software notifications for the authenticated caller as read.
 * Input: Verified InboxIdentity.
 * Output: Number of rows marked as read.
 * Use case: "Mark All as Read" button in Bell dropdown and inbox pages.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function markAllInboxNotificationsRead(identity: InboxIdentity): Promise<number> {
  const now = new Date();

  if (identity.scope === "platform_owner") {
    const db  = getControlDb();
    const res = await db.platformSoftwareNotification.updateMany({
      where: { ownerId: identity.ownerId, isRead: false },
      data: { isRead: true, readAt: now },
    });
    if (res.count > 0) {
      await db.notificationEvent.create({
        data: {
          actorScope: "platform_owner",
          actorId: identity.ownerId,
          channelKey: "software_notification",
          eventType: "marked_all_read",
          metadata: { count: res.count },
          occurredAt: now,
        },
      });
    }
    return res.count;
  }

  const res = await identity.db.softwareNotification.updateMany({
    where: { userId: identity.userId, area: identity.area, isRead: false },
    data: { isRead: true, readAt: now },
  });
  if (res.count > 0) {
    await getControlDb().notificationEvent.create({
      data: {
        tenantId: identity.tenantId,
        actorScope: identity.area === "customer" ? "customer_user" : "tenant_staff",
        actorId: identity.userId,
        channelKey: "software_notification",
        eventType: "marked_all_read",
        metadata: { count: res.count },
        occurredAt: now,
      },
    });
  }
  return res.count;
}
