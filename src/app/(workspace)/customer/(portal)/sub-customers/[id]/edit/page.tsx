import type { Metadata } from "next";
import { TwoFactorManagementCard } from "@/components/auth/two-factor-management-card";
import { SubUserFormScreen } from "@/components/rbac/screens/sub-users-screens";
import { SUB_CUSTOMER_SCREENS } from "@/app/(workspace)/customer/(portal)/rbac-bindings";
import { getTenantUserTwoFactorStatus } from "@/lib/auth/two-factor-service";
import { requireCustomer } from "@/lib/workspace/guards";
import {
  cancelSubCustomerTwoFactorAction,
  confirmSubCustomerTwoFactorAction,
  disableSubCustomerTwoFactorAction,
  startSubCustomerTwoFactorAction,
} from "../../actions";

export const metadata: Metadata = { title: "Edit Sub-Customer" };

type PageProps = { params: Promise<{ id: string }> };

/**
 * Description: The Customer panel's edit page of one Sub-Customer including authorized 2FA management.
 * Input: Sub-Customer user ID from URL params.
 * Output: Shared sub-user edit form plus TwoFactorManagementCard.
 * Use case: `/customer/sub-customers/[id]/edit`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-12-02
 */
export default async function EditSubCustomerPage({ params }: PageProps) {
  const { id } = await params;

  /**
   * Description: Load Sub-Customer non-secret 2FA status and render management card inside edit screen.
   * Input: Target Sub-Customer metadata verified by SubUserFormScreen.
   * Output: Configured TwoFactorManagementCard.
   * Use case: Rendered beneath SubUserForm when manageable.
   * Author: Mr. Sachin Sharma
   * Created: 2026-12-02
   * Last modified: 2026-12-02
   */
  async function renderTwoFactor(user: {
    id: string;
    fullName: string;
    username: string | null;
    email: string | null;
  }) {
    const area   = await requireCustomer();
    const status = (await getTenantUserTwoFactorStatus(area.db, user.id)) ?? {
      enabled: false,
      enabledAt: null,
      hasPendingSetup: false,
    };

    return (
      <TwoFactorManagementCard
        status={status}
        accountLabel={user.email ?? user.username ?? user.fullName}
        canManage={true}
        onStartSetup={startSubCustomerTwoFactorAction.bind(null, user.id)}
        onVerifyEnable={confirmSubCustomerTwoFactorAction.bind(null, user.id)}
        onCancelSetup={cancelSubCustomerTwoFactorAction.bind(null, user.id)}
        onDisable={disableSubCustomerTwoFactorAction.bind(null, user.id)}
      />
    );
  }

  return (
    <SubUserFormScreen
      binding={SUB_CUSTOMER_SCREENS}
      mode="edit"
      userId={id}
      renderTwoFactor={renderTwoFactor}
    />
  );
}
