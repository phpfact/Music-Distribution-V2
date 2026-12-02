import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TwoFactorManagementCard } from "@/components/auth/two-factor-management-card";
import { SUB_PLATFORM_OWNER_SCREENS } from "@/app/platform/(console)/rbac-bindings";
import { ActorFallback, DeniedScreen, LoadFailed, ScreenFrame } from "@/components/rbac/screens/screen-parts";
import { getPlatformOwnerTwoFactorStatus } from "@/lib/auth/two-factor-service";
import { toRoleOptionView } from "@/lib/authz/management-view";
import { POLICY_DENIAL_MESSAGES } from "@/lib/authz/policy";
import { listAssignableRoles } from "@/lib/authz/role-service";
import { getSubUserEditModel } from "@/lib/authz/sub-user-service";
import { PlatformOwnerForm } from "../../_components/platform-owner-form";
import {
  cancelPlatformOwnerTwoFactorAction,
  confirmPlatformOwnerTwoFactorAction,
  disablePlatformOwnerTwoFactorAction,
  startPlatformOwnerTwoFactorAction,
  updateSubPlatformOwnerAction,
} from "../../actions";

export const metadata: Metadata = { title: "Edit Platform Owner" };

type PageProps = {
  params: Promise<{ id: string }>;
};

/**
 * Description: Dedicated Edit Platform Owner Page.
 * Input: Platform owner ID from route params.
 * Output: Pre-filled PlatformOwnerForm with authorized roles.
 * Use case: /platform/users/[id]/edit
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-24
 * Last modified: 2026-11-24
 */
export default async function EditPlatformOwnerPage({ params }: PageProps) {
  const { id } = await params;
  const binding = SUB_PLATFORM_OWNER_SCREENS;
  const access = await binding.pageActor("usersEdit");
  if (!access.ok) {
    return <ActorFallback binding={binding} result={access} title="Edit Platform Owner" />;
  }

  const actor = access.actor;
  const [modelResult, rolesResult, twoFactorStatus] = await Promise.all([
    getSubUserEditModel(actor, id),
    listAssignableRoles(actor),
    getPlatformOwnerTwoFactorStatus(id),
  ]);

  if (!modelResult.ok) {
    if (modelResult.reason === "validation") notFound();
    return (
      <ScreenFrame
        gutterClassName={binding.gutterClassName}
        title="Edit Platform Owner"
        eyebrow={binding.eyebrow}
      >
        {modelResult.reason === "forbidden" ? (
          <DeniedScreen
            gutterClassName={binding.gutterClassName}
            homeHref={binding.home}
            description={modelResult.error}
          />
        ) : (
          <LoadFailed message={modelResult.error} />
        )}
      </ScreenFrame>
    );
  }

  if (!rolesResult.ok) {
    return (
      <ScreenFrame
        gutterClassName={binding.gutterClassName}
        title="Edit Platform Owner"
        eyebrow={binding.eyebrow}
      >
        <LoadFailed message="Assignable roles could not be loaded. Please refresh the page." />
      </ScreenFrame>
    );
  }

  if (!modelResult.data.manageable) {
    return (
      <ScreenFrame
        gutterClassName={binding.gutterClassName}
        title="Edit Platform Owner"
        eyebrow={binding.eyebrow}
      >
        <DeniedScreen
          gutterClassName={binding.gutterClassName}
          homeHref={binding.home}
          description={POLICY_DENIAL_MESSAGES[modelResult.data.manageableReason ?? "out_of_scope"]}
        />
      </ScreenFrame>
    );
  }

  const roleOptions = rolesResult.data.map(toRoleOptionView);
  const targetUser = modelResult.data.user;
  const resolvedTwoFactor = twoFactorStatus ?? {
    enabled: false,
    enabledAt: null,
    hasPendingSetup: false,
  };
  const targetAccountLabel = targetUser.email ?? targetUser.username ?? targetUser.fullName;

  // Bind userId to update and 2FA lifecycle actions.
  const boundUpdateAction      = updateSubPlatformOwnerAction.bind(null, id);
  const boundStartTwoFactor    = startPlatformOwnerTwoFactorAction.bind(null, id);
  const boundConfirmTwoFactor  = confirmPlatformOwnerTwoFactorAction.bind(null, id);
  const boundCancelTwoFactor   = cancelPlatformOwnerTwoFactorAction.bind(null, id);
  const boundDisableTwoFactor  = disablePlatformOwnerTwoFactorAction.bind(null, id);

  return (
    <ScreenFrame
      gutterClassName={binding.gutterClassName}
      title={`Edit ${targetUser.fullName}`}
      description="Update profile details, password, role assignment, and 2FA security."
      eyebrow={binding.eyebrow}
    >
      <PlatformOwnerForm
        mode="edit"
        roles={roleOptions}
        action={boundUpdateAction}
        cancelHref={binding.list}
        initial={{
          fullName: targetUser.fullName,
          email: targetUser.email,
          phone: targetUser.phone ?? null,
          roleId: targetUser.roleId ?? "",
          status: targetUser.status === "active" ? "active" : "disabled",
        }}
        twoFactorSection={
          <TwoFactorManagementCard
            status={resolvedTwoFactor}
            accountLabel={targetAccountLabel}
            canManage={modelResult.data.manageable}
            onStartSetup={boundStartTwoFactor}
            onVerifyEnable={boundConfirmTwoFactor}
            onCancelSetup={boundCancelTwoFactor}
            onDisable={boundDisableTwoFactor}
          />
        }
      />
    </ScreenFrame>
  );
}
