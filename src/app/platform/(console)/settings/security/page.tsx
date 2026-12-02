import type { Metadata } from "next";
import { TwoFactorManagementCard } from "@/components/auth/two-factor-management-card";
import { getPlatformOwnerTwoFactorStatus } from "@/lib/auth/two-factor-service";
import { getControlDb } from "@/lib/db/control";
import { requirePlatformOwner } from "@/lib/platform-auth/dal";
import { PageHeader } from "../../_components/page-header";
import {
  cancelSelfPlatformTwoFactorAction,
  confirmSelfPlatformTwoFactorAction,
  disableSelfPlatformTwoFactorAction,
  startSelfPlatformTwoFactorAction,
} from "./actions";

export const metadata: Metadata = {
  title: "Security & Two-Factor Authentication",
};

export const dynamic = "force-dynamic";

/**
 * Description: Allow the authenticated Platform Owner (including Primary Owner) to configure their own TOTP 2FA safely.
 * Input: None (resolved from active server session).
 * Output: Platform security settings view with TwoFactorManagementCard.
 * Use case: `/platform/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export default async function PlatformSecuritySettingsPage() {
  const session = await requirePlatformOwner();
  const [status, owner] = await Promise.all([
    getPlatformOwnerTwoFactorStatus(session.owner.id),
    getControlDb().platformOwner.findUnique({
      where: { id: session.owner.id },
      select: { email: true, username: true },
    }),
  ]);
  const resolvedStatus = status ?? {
    enabled: false,
    enabledAt: null,
    hasPendingSetup: false,
  };
  const label = owner?.email ?? owner?.username ?? session.owner.username;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Account settings"
        title="Security & Two-Factor Authentication"
        description="Manage authenticator app protection for your Platform Owner account."
      />

      <TwoFactorManagementCard
        status={resolvedStatus}
        accountLabel={label}
        canManage={true}
        onStartSetup={startSelfPlatformTwoFactorAction}
        onVerifyEnable={confirmSelfPlatformTwoFactorAction}
        onCancelSetup={cancelSelfPlatformTwoFactorAction}
        onDisable={disableSelfPlatformTwoFactorAction}
      />
    </div>
  );
}
