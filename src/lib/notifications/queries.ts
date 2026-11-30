import "server-only";
/**
 * Server-side paginated history, filtering, and detail queries for the
 * Platform Owner Notification Management console (.vibe/memory/notification-engine.md).
 */
import { getControlDb } from "@/lib/db/control";
import { isUuid } from "@/lib/uuid";
import type {
  ChannelKey,
  DeliveryStatusValue,
  NotificationTypeValue,
  OverallStatusValue,
} from "./types";

export const HISTORY_PAGE_SIZE = 20;

export type NotificationHistoryQuery = {
  q: string;
  status: OverallStatusValue | "all";
  type: NotificationTypeValue | "all";
  channel: ChannelKey | "all";
  page: number;
};

export type NotificationHistoryRow = {
  id: string;
  subject: string;
  notificationType: NotificationTypeValue;
  overallStatus: OverallStatusValue;
  createdAt: string;
  createdByName: string;
  recipientCount: number;
  tenantCount: number;
  selectedChannels: Array<{ key: ChannelKey; name: string }>;
  channelSummaries: Array<{
    channelKey: ChannelKey;
    channelName: string;
    total: number;
    succeeded: number;
    failed: number;
    pending: number;
    skipped: number;
  }>;
};

export type NotificationHistoryPage = {
  rows: NotificationHistoryRow[];
  total: number;
  page: number;
  pageCount: number;
  summaryCounts: {
    total: number;
    completed: number;
    partiallyFailed: number;
    failed: number;
    queuedOrProcessing: number;
  };
};

export type NotificationDetailView = {
  id: string;
  subject: string;
  description: string;
  notificationType: NotificationTypeValue;
  targetMode: string;
  overallStatus: OverallStatusValue;
  announcementActive: boolean;
  announcementStyle: string | null;
  announcementPriority: number | null;
  announcementStartAt: string | null;
  announcementEndAt: string | null;
  announcementDismissible: boolean;
  createdByName: string;
  createdAt: string;
  completedAt: string | null;
  selectedTenants: Array<{ tenantId: string; name: string }>;
  selectedChannels: Array<{ key: ChannelKey; name: string }>;
  channelBreakdown: Array<{
    channelKey: ChannelKey;
    channelName: string;
    total: number;
    pending: number;
    sent: number;
    delivered: number;
    created: number;
    failed: number;
    skipped: number;
  }>;
  deliveries: {
    rows: Array<{
      id: string;
      recipientName: string;
      recipientEmail: string | null;
      recipientScope: string;
      tenantId: string | null;
      tenantName: string | null;
      channelKey: ChannelKey;
      channelName: string;
      status: DeliveryStatusValue;
      attemptCount: number;
      lastAttemptAt: string | null;
      providerName: string | null;
      providerMessageId: string | null;
      failureReason: string | null;
      lastError: string | null;
      sentAt: string | null;
      deliveredAt: string | null;
      attempts: Array<{
        id: string;
        attemptNumber: number;
        triggerSource: string;
        providerKey: string;
        isFallback: boolean;
        status: string;
        providerResponseId: string | null;
        failureReason: string | null;
        errorMessage: string | null;
        startedAt: string;
        finishedAt: string | null;
      }>;
    }>;
    total: number;
    page: number;
    pageCount: number;
  };
  events: Array<{
    id: string;
    channelKey: string;
    eventType: string;
    actorScope: string | null;
    occurredAt: string;
    metadata: unknown;
  }>;
};

/**
 * Description: Parse URL search parameters into a sanitized NotificationHistoryQuery.
 * Input: Raw searchParams object from Next.js page props.
 * Output: Validated query object with clamped page number.
 * Use case: /platform/notifications history list page.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function parseNotificationHistoryQuery(
  searchParams: Record<string, string | string[] | undefined>,
): NotificationHistoryQuery {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const q     = first(searchParams.q).trim().slice(0, 100);
  const st    = first(searchParams.status);
  const tp    = first(searchParams.type);
  const ch    = first(searchParams.channel);
  const pgRaw = first(searchParams.page);
  const pgNum = /^[0-9]{1,5}$/.test(pgRaw) ? Number(pgRaw) : 1;

  const validStatuses = new Set(["draft", "queued", "processing", "completed", "partially_failed", "failed"]);
  const validTypes    = new Set([
    "general",
    "important_announcement",
    "scheduled_maintenance",
    "new_feature",
    "security_alert",
    "billing_notice",
    "system_update",
  ]);
  const validChannels = new Set([
    "email",
    "sms",
    "push_notification",
    "announcement_bar",
    "software_notification",
  ]);

  return {
    q,
    status: validStatuses.has(st) ? (st as OverallStatusValue) : "all",
    type: validTypes.has(tp) ? (tp as NotificationTypeValue) : "all",
    channel: validChannels.has(ch) ? (ch as ChannelKey) : "all",
    page: Math.max(1, pgNum),
  };
}

/**
 * Description: Query one paginated page of notification history with per-channel status breakdowns.
 * Input: Validated NotificationHistoryQuery.
 * Output: NotificationHistoryPage with rows, totals, and global status summary counts.
 * Use case: /platform/notifications.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function listNotificationHistory(
  query: NotificationHistoryQuery,
): Promise<NotificationHistoryPage> {
  const db    = getControlDb();
  const where = {
    ...(query.q
      ? {
          OR: [
            { subject: { contains: query.q, mode: "insensitive" as const } },
            { description: { contains: query.q, mode: "insensitive" as const } },
          ],
        }
      : {}),
    ...(query.status !== "all" ? { overallStatus: query.status } : {}),
    ...(query.type !== "all" ? { notificationType: query.type } : {}),
    ...(query.channel !== "all"
      ? { selectedChannels: { some: { channelKey: query.channel } } }
      : {}),
  };

  const [total, grouped] = await Promise.all([
    db.notification.count({ where }),
    db.notification.groupBy({
      by: ["overallStatus"],
      _count: { _all: true },
    }),
  ]);

  const pageCount   = Math.max(1, Math.ceil(total / HISTORY_PAGE_SIZE));
  const clampedPage = Math.min(query.page, pageCount);
  const rows        = await db.notification.findMany({
    where,
    select: {
      id: true,
      subject: true,
      notificationType: true,
      overallStatus: true,
      createdAt: true,
      createdBy: { select: { fullName: true, username: true } },
      selectedChannels: { select: { channelKey: true, channelNameSnapshot: true } },
      _count: { select: { recipients: true, selectedTenants: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (clampedPage - 1) * HISTORY_PAGE_SIZE,
    take: HISTORY_PAGE_SIZE,
  });

  const ids = rows.map((row) => row.id);

  // Aggregate per-channel delivery statuses in ONE grouped query (avoids N+1).
  const groupedDeliveries =
    ids.length > 0
      ? await db.notificationDelivery.groupBy({
          by: ["notificationId", "channelKey", "channelNameSnapshot", "status"],
          where: { notificationId: { in: ids } },
          _count: { _all: true },
        })
      : [];

  const summaryMap = new Map<
    string,
    Map<
      string,
      { channelKey: ChannelKey; channelName: string; total: number; succeeded: number; failed: number; pending: number; skipped: number }
    >
  >();

  for (const item of groupedDeliveries) {
    const chMap = summaryMap.get(item.notificationId) ?? new Map();
    const cur   = chMap.get(item.channelKey) ?? {
      channelKey: item.channelKey as ChannelKey,
      channelName: item.channelNameSnapshot,
      total: 0,
      succeeded: 0,
      failed: 0,
      pending: 0,
      skipped: 0,
    };
    const c = item._count._all;
    cur.total += c;
    if (item.status === "sent" || item.status === "delivered" || item.status === "created") {
      cur.succeeded += c;
    } else if (item.status === "failed") {
      cur.failed += c;
    } else if (item.status === "skipped") {
      cur.skipped += c;
    } else {
      cur.pending += c;
    }
    chMap.set(item.channelKey, cur);
    summaryMap.set(item.notificationId, chMap);
  }

  const countByOverall = new Map(grouped.map((g) => [g.overallStatus, g._count._all]));
  const totalAll       = grouped.reduce((acc, g) => acc + g._count._all, 0);

  return {
    rows: rows.map((row) => ({
      id: row.id,
      subject: row.subject,
      notificationType: row.notificationType as NotificationTypeValue,
      overallStatus: row.overallStatus as OverallStatusValue,
      createdAt: row.createdAt.toISOString(),
      createdByName: row.createdBy?.fullName || row.createdBy?.username || "System",
      recipientCount: row._count.recipients,
      tenantCount: row._count.selectedTenants,
      selectedChannels: row.selectedChannels.map((ch) => ({
        key: ch.channelKey as ChannelKey,
        name: ch.channelNameSnapshot,
      })),
      channelSummaries: [...(summaryMap.get(row.id)?.values() ?? [])],
    })),
    total,
    page: clampedPage,
    pageCount,
    summaryCounts: {
      total: totalAll,
      completed: countByOverall.get("completed") ?? 0,
      partiallyFailed: countByOverall.get("partially_failed") ?? 0,
      failed: countByOverall.get("failed") ?? 0,
      queuedOrProcessing:
        (countByOverall.get("queued") ?? 0) + (countByOverall.get("processing") ?? 0),
    },
  };
}

/**
 * Description: Load full details, channel breakdowns, paginated deliveries + attempt histories, and events for one notification.
 * Input: Notification UUID and delivery filter/page options.
 * Output: NotificationDetailView or null if not found.
 * Use case: /platform/notifications/[id].
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function getNotificationDetails(
  notificationId: string,
  options: { channel?: string; status?: string; page?: number } = {},
): Promise<NotificationDetailView | null> {
  if (!isUuid(notificationId)) return null;
  const db           = getControlDb();
  const notification = await db.notification.findUnique({
    where: { id: notificationId },
    include: {
      createdBy: { select: { fullName: true, username: true } },
      selectedTenants: { select: { tenantId: true, tenantNameSnapshot: true }, orderBy: { tenantNameSnapshot: "asc" } },
      selectedChannels: { select: { channelKey: true, channelNameSnapshot: true } },
    },
  });
  if (!notification) return null;

  const grouped = await db.notificationDelivery.groupBy({
    by: ["channelKey", "channelNameSnapshot", "status"],
    where: { notificationId },
    _count: { _all: true },
  });

  const breakdownMap = new Map<
    string,
    NotificationDetailView["channelBreakdown"][number]
  >();

  for (const ch of notification.selectedChannels) {
    breakdownMap.set(ch.channelKey, {
      channelKey: ch.channelKey as ChannelKey,
      channelName: ch.channelNameSnapshot,
      total: 0,
      pending: 0,
      sent: 0,
      delivered: 0,
      created: 0,
      failed: 0,
      skipped: 0,
    });
  }

  for (const row of grouped) {
    const entry = breakdownMap.get(row.channelKey) ?? {
      channelKey: row.channelKey as ChannelKey,
      channelName: row.channelNameSnapshot,
      total: 0,
      pending: 0,
      sent: 0,
      delivered: 0,
      created: 0,
      failed: 0,
      skipped: 0,
    };
    const count = row._count._all;
    entry.total += count;
    if (row.status === "sent") entry.sent += count;
    else if (row.status === "delivered") entry.delivered += count;
    else if (row.status === "created") entry.created += count;
    else if (row.status === "failed") entry.failed += count;
    else if (row.status === "skipped") entry.skipped += count;
    else entry.pending += count;
    breakdownMap.set(row.channelKey, entry);
  }

  const deliveryWhere = {
    notificationId,
    ...(options.channel && options.channel !== "all" ? { channelKey: options.channel } : {}),
    ...(options.status && options.status !== "all"
      ? { status: options.status as DeliveryStatusValue }
      : {}),
  };
  const page          = Math.max(1, options.page ?? 1);
  const delTotal      = await db.notificationDelivery.count({ where: deliveryWhere });
  const delPageCount  = Math.max(1, Math.ceil(delTotal / HISTORY_PAGE_SIZE));
  const clampedPage   = Math.min(page, delPageCount);

  const [deliveries, events] = await Promise.all([
    db.notificationDelivery.findMany({
      where: deliveryWhere,
      include: {
        recipient: true,
        attempts: { orderBy: { attemptNumber: "desc" } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      skip: (clampedPage - 1) * HISTORY_PAGE_SIZE,
      take: HISTORY_PAGE_SIZE,
    }),
    db.notificationEvent.findMany({
      where: { notificationId },
      orderBy: { occurredAt: "desc" },
      take: 40,
    }),
  ]);

  return {
    id: notification.id,
    subject: notification.subject,
    description: notification.description,
    notificationType: notification.notificationType as NotificationTypeValue,
    targetMode: notification.targetMode,
    overallStatus: notification.overallStatus as OverallStatusValue,
    announcementActive: notification.announcementActive,
    announcementStyle: notification.announcementStyle,
    announcementPriority: notification.announcementPriority,
    announcementStartAt: notification.announcementStartAt?.toISOString() ?? null,
    announcementEndAt: notification.announcementEndAt?.toISOString() ?? null,
    announcementDismissible: notification.announcementDismissible,
    createdByName: notification.createdBy?.fullName || notification.createdBy?.username || "System",
    createdAt: notification.createdAt.toISOString(),
    completedAt: notification.completedAt?.toISOString() ?? null,
    selectedTenants: notification.selectedTenants.map((t) => ({
      tenantId: t.tenantId,
      name: t.tenantNameSnapshot,
    })),
    selectedChannels: notification.selectedChannels.map((ch) => ({
      key: ch.channelKey as ChannelKey,
      name: ch.channelNameSnapshot,
    })),
    channelBreakdown: [...breakdownMap.values()],
    deliveries: {
      rows: deliveries.map((d) => ({
        id: d.id,
        recipientName: d.recipient.displayName,
        recipientEmail: d.recipient.email,
        recipientScope: d.recipient.recipientScope,
        tenantId: d.tenantId,
        tenantName: d.recipient.tenantNameSnapshot,
        channelKey: d.channelKey as ChannelKey,
        channelName: d.channelNameSnapshot,
        status: d.status as DeliveryStatusValue,
        attemptCount: d.attemptCount,
        lastAttemptAt: d.lastAttemptAt?.toISOString() ?? null,
        providerName: d.providerName,
        providerMessageId: d.providerMessageId,
        failureReason: d.failureReason,
        lastError: d.lastError,
        sentAt: d.sentAt?.toISOString() ?? null,
        deliveredAt: d.deliveredAt?.toISOString() ?? null,
        attempts: d.attempts.map((a) => ({
          id: a.id,
          attemptNumber: a.attemptNumber,
          triggerSource: a.triggerSource,
          providerKey: a.providerKey,
          isFallback: a.isFallback,
          status: a.status,
          providerResponseId: a.providerResponseId,
          failureReason: a.failureReason,
          errorMessage: a.errorMessage,
          startedAt: a.startedAt.toISOString(),
          finishedAt: a.finishedAt?.toISOString() ?? null,
        })),
      })),
      total: delTotal,
      page: clampedPage,
      pageCount: delPageCount,
    },
    events: events.map((e) => ({
      id: e.id,
      channelKey: e.channelKey,
      eventType: e.eventType,
      actorScope: e.actorScope,
      occurredAt: e.occurredAt.toISOString(),
      metadata: e.metadata,
    })),
  };
}

export type NotificationTargetBreakdown = {
  recipients: Array<{
    id: string;
    displayName: string;
    email: string | null;
    recipientScope: string;
    tenantName: string | null;
  }>;
  tenants: Array<{
    tenantId: string;
    name: string;
  }>;
};

/**
 * Description: Load recipients and selected tenants behind a notification's count figures for CountDetails popups.
 * Input: Notification UUID.
 * Output: NotificationTargetBreakdown or null if notification does not exist.
 * Use case: Lazy-loaded CountDetails popup on Notification History rows.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function listNotificationTargetBreakdown(
  notificationId: string,
): Promise<NotificationTargetBreakdown | null> {
  if (!isUuid(notificationId)) return null;
  const db  = getControlDb();
  const row = await db.notification.findUnique({
    where: { id: notificationId },
    select: {
      recipients: {
        select: {
          id: true,
          displayName: true,
          email: true,
          recipientScope: true,
          tenantNameSnapshot: true,
        },
        orderBy: [{ createdAt: "asc" }],
        take: 100,
      },
      selectedTenants: {
        select: { tenantId: true, tenantNameSnapshot: true },
        orderBy: [{ tenantNameSnapshot: "asc" }],
        take: 100,
      },
    },
  });
  if (!row) return null;

  return {
    recipients: row.recipients.map((r) => ({
      id: r.id,
      displayName: r.displayName,
      email: r.email,
      recipientScope: r.recipientScope,
      tenantName: r.tenantNameSnapshot,
    })),
    tenants: row.selectedTenants.map((t) => ({
      tenantId: t.tenantId,
      name: t.tenantNameSnapshot,
    })),
  };
}
