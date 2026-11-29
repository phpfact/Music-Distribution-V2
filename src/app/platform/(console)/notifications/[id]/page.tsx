import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/shared";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { getNotificationDetails } from "@/lib/notifications/queries";
import { NotificationDetailClient } from "./_components/notification-detail-client";

export const metadata: Metadata = {
  title: "Notification Details",
};

/**
 * Description: Render full delivery breakdown, attempt logs, announcement lifecycle controls, and selective retry for one notification.
 * Input: Route `params.id` and optional `searchParams` (`channel`, `status`, `page`).
 * Output: AccessDenied without `platform.notifications.view`, 404 if unknown ID, or NotificationDetailClient.
 * Use case: /platform/notifications/[id].
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export default async function PlatformNotificationDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { access } = await requirePlatformAccess();
  if (!access.can("platform.notifications.view")) {
    return (
      <div className="space-y-6">
        <PageHeader
          backHref="/platform/notifications"
          backLabel="Notifications"
          eyebrow="Platform management"
          title="Notification Details"
        />
        <AccessDenied homeHref="/platform/dashboard" />
      </div>
    );
  }

  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const first        = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const channel      = first(sp.channel) || "all";
  const status       = first(sp.status) || "all";
  const pgRaw        = first(sp.page);
  const page         = /^[0-9]{1,5}$/.test(pgRaw) ? Number(pgRaw) : 1;

  const detail = await getNotificationDetails(id, { channel, status, page });
  if (!detail) notFound();

  return (
    <div className="space-y-6">
      <PageHeader
        backHref="/platform/notifications"
        backLabel="Notifications"
        eyebrow="Platform management"
        title="Notification Details"
        description="Channel breakdown, recipient-specific delivery status, SMTP fallback audit, and selective manual retry."
      />
      <NotificationDetailClient
        detail={detail}
        channelFilter={channel}
        statusFilter={status}
        canRetry={access.can("platform.notifications.retry")}
        canManageAnnouncement={access.can("platform.notifications.create")}
      />
    </div>
  );
}
