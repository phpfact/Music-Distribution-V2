import type { Metadata } from "next";
import { TwoFactorManagementCard } from "@/components/auth/two-factor-management-card";
import { SubUserFormScreen } from "@/components/rbac/screens/sub-users-screens";
import { SUB_TENANT_SCREENS } from "@/app/(workspace)/tenant/rbac-bindings";
import { getTenantUserTwoFactorStatus } from "@/lib/auth/two-factor-service";
import { requireTenantUser } from "@/lib/workspace/guards";
import {
  cancelSubTenantTwoFactorAction,
  confirmSubTenantTwoFactorAction,
  disableSubTenantTwoFactorAction,
  startSubTenantTwoFactorAction,
} from "../../actions";

export const metadata: Metadata = { title: "Edit Sub-Tenant" };

type PageProps = { params: Promise<{ id: string }> };

/**
 * Description: The Tenant panel's edit page for a Sub-Tenant including authorized 2FA management.
 * Input: Target Sub-Tenant user ID from route params.
 * Output: Shared sub-user edit form plus TwoFactorManagementCard.
 * Use case: `/tenant/users/[id]/edit`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-12-02
 */
export default async function EditSubTenantPage({ params }: PageProps) {
  const { id } = await params;

  /**
   * Description: Load Sub-Tenant non-secret 2FA status and render management card inside edit screen.
   * Input: Target Sub-Tenant user metadata verified by SubUserFormScreen.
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
    const area   = await requireTenantUser();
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
        onStartSetup={startSubTenantTwoFactorAction.bind(null, user.id)}
        onVerifyEnable={confirmSubTenantTwoFactorAction.bind(null, user.id)}
        onCancelSetup={cancelSubTenantTwoFactorAction.bind(null, user.id)}
        onDisable={disableSubTenantTwoFactorAction.bind(null, user.id)}
      />
    );
  }

  return (
    <SubUserFormScreen
      binding={SUB_TENANT_SCREENS}
      mode="edit"
      userId={id}
      renderTwoFactor={renderTwoFactor}
    />
  );
}
