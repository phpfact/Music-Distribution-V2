import type { Metadata } from "next";
import { PageHeading } from "@/components/dashboard/page-heading";
import { NotificationInboxView } from "@/components/notifications/notification-inbox-view";
import { requireCustomerAccess } from "@/lib/authz/workspace";
import { listInboxNotifications } from "@/lib/notifications/inbox";

export const metadata: Metadata = {
  title: "Notifications",
};

/**
 * Description: Render the signed-in Customer / Sub-Customer's dedicated Software Notification inbox.
 * Input: None (tenant from Host header, customer session from customer cookie).
 * Output: Paginated NotificationInboxView isolated to the caller's tenant DB and customer user ID.
 * Use case: /customer/notifications (opened via Bell Icon "View All Notifications" or sidebar).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export default async function CustomerNotificationsPage() {
  const area        = await requireCustomerAccess();
  const initialData = await listInboxNotifications(
    { scope: "tenant_user", tenantId: area.tenant.id, userId: area.user.id, area: "customer", db: area.db },
    { filter: "all", page: 1, pageSize: 15 },
  );

  return (
    <>
      <PageHeading
        title="Notifications"
        description="All software notifications delivered to your customer portal account."
      />
      <div className="px-4 pb-8 lg:px-6">
        <NotificationInboxView panel="customer" initialData={initialData} />
      </div>
    </>
  );
}
