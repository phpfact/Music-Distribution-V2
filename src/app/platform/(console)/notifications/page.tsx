import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/shared";
import { ConsolidatedEntityWidget } from "@/app/platform/(console)/_components/consolidated-entity-widget";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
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

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <ConsolidatedEntityWidget
          title="Notifications"
          totalLabel="Total Notifications"
          total={page.summaryCounts.total}
          icon="bell"
          statuses={[
            { status: "completed", count: page.summaryCounts.completed, label: "Completed" },
            { status: "partially_failed", count: page.summaryCounts.partiallyFailed, label: "Partially Failed" },
            { status: "failed", count: page.summaryCounts.failed, label: "Failed" },
            { status: "queued", count: page.summaryCounts.queuedOrProcessing, label: "Queued / Processing" },
          ]}
        />
      </div>

      <NotificationHistoryDirectory
        initialPage={page}
        query={query}
        canCreate={access.can("platform.notifications.create")}
        canRetry={access.can("platform.notifications.retry")}
      />
    </div>
  );
}
