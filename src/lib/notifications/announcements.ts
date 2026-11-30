import "server-only";
/**
 * Tenant-isolated Announcement Bar service (.vibe/memory/notification-engine.md).
 *
 * Strict visibility rules:
 * - Displayed ONLY to Tenant Staff (/tenant/**) inside that tenant's database.
 * - NEVER exposed to Customers/Sub-Customers (/customer/**) or other tenants.
 */
import { getControlDb } from "@/lib/db/control";
import type { TenantDb } from "@/lib/db/tenant";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import { isUuid } from "@/lib/uuid";
import type { AnnouncementStyleValue } from "./types";

export type TenantAnnouncementView = {
  id: string;
  sourceNotificationId: string;
  title: string;
  message: string;
  style: AnnouncementStyleValue;
  priority: number;
  dismissible: boolean;
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
};

/**
 * Description: List currently active, schedule-eligible, non-dismissed announcements for a Tenant Staff user.
 * Input: Tenant database client and verified Tenant Staff user id.
 * Output: Ordered array of active announcements (highest priority first).
 * Use case: Tenant Layout and GET /api/workspace/announcements.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function listActiveTenantAnnouncements(
  tenantDb: TenantDb,
  staffUserId: string,
): Promise<TenantAnnouncementView[]> {
  if (!isUuid(staffUserId)) return [];
  const now = new Date();

  const rows = await tenantDb.tenantAnnouncement.findMany({
    where: {
      isActive: true,
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
      ],
      dismissals: {
        none: { userId: staffUserId },
      },
    },
    orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
    take: 5,
  });

  return rows.map((row) => ({
    id: row.id,
    sourceNotificationId: row.sourceNotificationId,
    title: row.title,
    message: row.message,
    style: row.style as AnnouncementStyleValue,
    priority: row.priority,
    dismissible: row.dismissible,
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

/**
 * Description: Dismiss an announcement for the current Tenant Staff user only.
 * Input: Tenant DB client, tenant id, staff user id, and announcement id.
 * Output: `{ ok: true }` or `{ ok: false, error }`.
 * Use case: POST /api/workspace/announcements/[id]/dismiss.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function dismissTenantAnnouncement(
  tenantDb: TenantDb,
  tenantId: string,
  staffUserId: string,
  announcementId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(announcementId) || !isUuid(staffUserId)) {
    return { ok: false, error: "Announcement not found." };
  }

  const row = await tenantDb.tenantAnnouncement.findUnique({
    where: { id: announcementId },
    select: { id: true, sourceNotificationId: true, dismissible: true },
  });
  if (!row) return { ok: false, error: "Announcement not found." };
  if (!row.dismissible) return { ok: false, error: "This announcement cannot be dismissed." };

  const now = new Date();
  await tenantDb.tenantAnnouncementDismissal.upsert({
    where: {
      announcementId_userId: { announcementId: row.id, userId: staffUserId },
    },
    create: {
      announcementId: row.id,
      userId: staffUserId,
      dismissedAt: now,
    },
    update: {
      dismissedAt: now,
    },
  });

  try {
    await getControlDb().notificationEvent.create({
      data: {
        notificationId: row.sourceNotificationId,
        tenantId,
        actorScope: "tenant_staff",
        actorId: staffUserId,
        channelKey: "announcement_bar",
        eventType: "dismissed",
        occurredAt: now,
      },
    });
  } catch (err) {
    console.warn(
      "[notifications:announcement] failed to record dismiss telemetry",
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }

  return { ok: true };
}
