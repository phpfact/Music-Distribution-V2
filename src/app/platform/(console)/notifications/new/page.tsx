import type { Metadata } from "next";
import { AccessDenied } from "@/components/shared";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { searchEligiblePlatformOwners, searchEligibleTenants } from "@/lib/notifications/recipients";
import { listChannelAvailability } from "@/lib/notifications/registry";
import { CreateNotificationForm } from "./create-notification-form";

export const metadata: Metadata = {
  title: "Create Notification",
};

/**
 * Description: Platform Owner Create Notification screen for multi-tenant, multi-channel dispatch.
 * Input: None (reads authorized session, channel availabilities, and initial picker pages server-side).
 * Output: AccessDenied without `platform.notifications.create`, or CreateNotificationForm.
 * Use case: /platform/notifications/new.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export default async function CreatePlatformNotificationPage() {
  const { access } = await requirePlatformAccess();
  if (!access.can("platform.notifications.create")) {
    return (
      <div className="space-y-6">
        <PageHeader
          backHref="/platform/notifications"
          backLabel="Notifications"
          eyebrow="Platform management"
          title="Create Notification"
        />
        <AccessDenied homeHref="/platform/dashboard" />
      </div>
    );
  }

  const [channels, initialTenants, initialOwners] = await Promise.all([
    listChannelAvailability(),
    searchEligibleTenants("", 1),
    searchEligiblePlatformOwners("", 1),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        backHref="/platform/notifications"
        backLabel="Notifications"
        eyebrow="Platform management"
        title="Create Notification"
        description="Send coordinated notifications across tenants, Platform Owners, and eligible individual users with independent channel execution."
      />
      <CreateNotificationForm
        channels={channels}
        initialTenants={initialTenants}
        initialOwners={initialOwners}
      />
    </div>
  );
}
