import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/shared";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { Button } from "@/components/ui/button";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { listEmailConfigurations } from "@/lib/notifications/email/config";
import { getPushProviderConfigView } from "@/lib/notifications/push/config";
import { listChannelAvailability } from "@/lib/notifications/registry";
import { NotificationsSettingsClient } from "./notifications-settings-client";

export const metadata: Metadata = {
  title: "Notification Settings",
};

/**
 * Description: Platform Owner Settings screen for Notification SMTP routing, Firebase FCM Push, and channel controls.
 * Input: None (reads authorized session and masked notification configs server-side).
 * Output: AccessDenied when missing `platform.notifications.settings`, or NotificationsSettingsClient.
 * Use case: /platform/settings/notifications.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export default async function PlatformNotificationSettingsPage() {
  const { access } = await requirePlatformAccess();
  if (!access.can("platform.notifications.settings")) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Settings"
          title="Notifications"
          description="Email SMTP routing and Firebase Cloud Messaging configuration."
        />
        <AccessDenied homeHref="/platform/dashboard" />
      </div>
    );
  }

  const [emailConfigs, pushConfig, channels] = await Promise.all([
    listEmailConfigurations(),
    getPushProviderConfigView(),
    listChannelAvailability(),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Settings"
        title="Notification Settings"
        description="Manage centralized SMTP accounts, Firebase Cloud Messaging Web Push credentials, and channel availability."
        actions={
          access.can("platform.notifications.view") ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/platform/notifications">Notification History</Link>
            </Button>
          ) : undefined
        }
      />

      <NotificationsSettingsClient
        initialEmailConfigs={emailConfigs}
        initialPushConfig={pushConfig}
        initialChannels={channels}
      />
    </div>
  );
}
