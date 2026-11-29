import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { NotificationInboxView } from "@/components/notifications/notification-inbox-view";
import { Button } from "@/components/ui/button";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { listInboxNotifications } from "@/lib/notifications/inbox";

export const metadata: Metadata = {
  title: "My Notifications",
};

/**
 * Description: Render the signed-in Platform Owner's Software Notification inbox.
 * Input: None (reads authenticated Platform Owner session server-side).
 * Output: PageHeader + paginated NotificationInboxView scoped to the current owner.
 * Use case: /platform/notifications/inbox (opened via sidebar or Bell Icon "View All Notifications").
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export default async function PlatformNotificationInboxPage() {
  const { session, access } = await requirePlatformAccess();
  const initialData           = await listInboxNotifications(
    { scope: "platform_owner", ownerId: session.owner.id },
    { filter: "all", page: 1, pageSize: 15 },
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Notifications"
        title="My Inbox"
        description="In-app software notifications delivered to your Platform Owner account."
        actions={
          access.can("platform.notifications.view") ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/platform/notifications">Notification History</Link>
            </Button>
          ) : undefined
        }
      />
      <NotificationInboxView panel="platform" initialData={initialData} />
    </div>
  );
}
