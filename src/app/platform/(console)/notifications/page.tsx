import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/shared";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { StatCard } from "@/app/platform/(console)/_components/stat-card";
import { Button } from "@/components/ui/button";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { listNotificationHistory, parseNotificationHistoryQuery } from "@/lib/notifications/queries";
import { NotificationHistoryDirectory } from "./_components/history-directory";

export const metadata: Metadata = {
  title: "Notifications",
};

/**
 * Description: Platform Owner Notification History directory with consolidated summary counts, filtering, and manual retry popup.
 * Input: Next.js searchParams promise (`q`, `status`, `type`, `channel`, `page`).
 * Output: AccessDenied without `platform.notifications.view`, or full history directory.
 * Use case: /platform/notifications.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export default async function PlatformNotificationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { access } = await requirePlatformAccess();
  if (!access.can("platform.notifications.view")) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Platform management"
          title="Notifications"
          description="Monitor, audit, and retry multi-channel platform notifications."
        />
        <AccessDenied homeHref="/platform/dashboard" />
      </div>
    );
  }

  const query = parseNotificationHistoryQuery(await searchParams);
  const page  = await listNotificationHistory(query);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Platform management"
        title="Notifications"
        description="Monitor multi-channel notifications, inspect delivery status, and selectively retry failed channels."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {access.can("platform.notifications.settings") ? (
              <Button asChild variant="outline" size="sm">
                <Link href="/platform/settings/notifications">Settings</Link>
              </Button>
            ) : null}
            {access.can("platform.notifications.create") ? (
              <Button asChild size="sm">
                <Link href="/platform/notifications/new">Create Notification</Link>
              </Button>
            ) : null}
          </div>
        }
      />

      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <StatCard
          label="Total Notifications"
          icon="bell"
          value={page.summaryCounts.total}
          note="All sent and queued notices"
        />
        <StatCard
          label="Completed"
          icon="circle-check"
          value={page.summaryCounts.completed}
          note="Delivered across channels"
        />
        <StatCard
          label="Partially Failed"
          icon="alert-triangle"
          value={page.summaryCounts.partiallyFailed}
          note="Some deliveries failed"
        />
        <StatCard
          label="Failed"
          icon="circle-x"
          value={page.summaryCounts.failed}
          note="All deliveries failed"
        />
        <StatCard
          label="Queued / Processing"
          icon="clock"
          value={page.summaryCounts.queuedOrProcessing}
          note="Pending or in progress"
        />
      </dl>

      <NotificationHistoryDirectory
        initialPage={page}
        query={query}
        canCreate={access.can("platform.notifications.create")}
        canRetry={access.can("platform.notifications.retry")}
      />
    </div>
  );
}
