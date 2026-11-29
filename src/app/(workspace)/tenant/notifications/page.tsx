import type { Metadata } from "next";
import { PageHeading } from "@/components/dashboard/page-heading";
import { NotificationInboxView } from "@/components/notifications/notification-inbox-view";
import { requireTenantAccess } from "@/lib/authz/workspace";
import { listInboxNotifications } from "@/lib/notifications/inbox";

export const metadata: Metadata = {
  title: "Notifications",
};

/**
 * Description: Render the signed-in Tenant Staff user's dedicated Software Notification inbox.
 * Input: None (tenant from Host header, staff session from tenant cookie).
 * Output: Paginated NotificationInboxView isolated to the caller's tenant DB and staff user ID.
 * Use case: /tenant/notifications (opened via Bell Icon "View All Notifications" or sidebar).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export default async function TenantNotificationsPage() {
  const area        = await requireTenantAccess();
  const initialData = await listInboxNotifications(
    { scope: "tenant_user", tenantId: area.tenant.id, userId: area.user.id, area: "tenant", db: area.db },
    { filter: "all", page: 1, pageSize: 15 },
  );

  return (
    <>
      <PageHeading
        title="Notifications"
        description="All software notifications sent to your workspace staff account."
      />
      <div className="px-4 pb-8 lg:px-6">
        <NotificationInboxView panel="tenant" initialData={initialData} />
      </div>
    </>
  );
}
