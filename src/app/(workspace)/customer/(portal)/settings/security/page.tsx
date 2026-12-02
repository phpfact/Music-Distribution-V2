import type { Metadata } from "next";
import { TwoFactorManagementCard } from "@/components/auth/two-factor-management-card";
import { PageHeading } from "@/components/dashboard/page-heading";
import { getTenantUserTwoFactorStatus } from "@/lib/auth/two-factor-service";
import { requireCustomer } from "@/lib/workspace/guards";
import {
  cancelSelfCustomerTwoFactorAction,
  confirmSelfCustomerTwoFactorAction,
  disableSelfCustomerTwoFactorAction,
  startSelfCustomerTwoFactorAction,
} from "./actions";

export const metadata: Metadata = { title: "Security & 2FA" };

export const dynamic = "force-dynamic";

/**
 * Description: Render the Customer portal's personal Two-Factor Authentication management screen.
 * Input: None (tenant and user resolved from Host header and customer session).
 * Output: Security & 2FA settings card.
 * Use case: `/customer/settings/security` for Main Customers and Sub-Customers.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export default async function CustomerSecuritySettingsPage() {
  const area   = await requireCustomer();
  const status = (await getTenantUserTwoFactorStatus(area.db, area.user.id)) ?? {
    enabled: false,
    enabledAt: null,
    hasPendingSetup: false,
  };
  const label  = area.user.email ?? area.user.username ?? area.user.name;

  return (
    <>
      <PageHeading
        title="Security & Two-Factor Authentication"
        description={`Protect your ${area.tenant.name} customer portal sign-in with an authenticator app.`}
      />
      <div className="px-4 pb-6 lg:px-6">
        <TwoFactorManagementCard
          status={status}
          accountLabel={label}
          canManage={true}
          onStartSetup={startSelfCustomerTwoFactorAction}
          onVerifyEnable={confirmSelfCustomerTwoFactorAction}
          onCancelSetup={cancelSelfCustomerTwoFactorAction}
          onDisable={disableSelfCustomerTwoFactorAction}
        />
      </div>
    </>
  );
}
