"use server";
/**
 * Server Actions of the Tenant panel's Sub-Tenants pages
 * (.vibe/memory/role-privilege-management.md, "Technical Notes" → "RBAC
 * pages (all panels)").
 *
 * Each action is a public HTTP endpoint and stays one line: it hands its
 * EXACT privilege (authorizeTenantActor, refusal audited as authz.denied) and the
 * panel's paths to the shared handler in src/lib/authz/management-actions.ts.
 * Create / edit read exactly ONE role id there (parseSingleRoleId; zero,
 * several or a malformed id → error under Role, nothing written) before the
 * ONE sub-user service call, which re-validates the role's scope, the ceiling
 * and identity uniqueness (this tenant's database).
 */
import type { RbacStatusFilter } from "@/components/rbac/list-href";
import type { RbacActionResult, RecordsResult, SubUserFormState, SubUserRowView, UserStatusChange } from "@/components/rbac/types";
import {
  beginTenantUserTwoFactorSetup,
  cancelTenantUserTwoFactorSetup,
  confirmAndEnableTenantUserTwoFactor,
  disableTenantUserTwoFactor,
  type TwoFactorSetupChallenge,
} from "@/lib/auth/two-factor-service";
import {
  handleCreateSubUser,
  handleLoadSubUserRecords,
  handleSetSubUserStatus,
  handleUpdateSubUser,
} from "@/lib/authz/management-actions";
import { getSubUserEditModel } from "@/lib/authz/sub-user-service";
import { requireTenantUser } from "@/lib/workspace/guards";
import { revalidatePath } from "next/cache";
import { authorizeTenantActor, TENANT_RBAC_PATHS } from "../rbac-actor";

/**
 * Description: Load the Sub-Tenants behind a summary figure (Total / Active / Suspended).
 * Input: The figure's filter and the page (untrusted).
 * Output: One page of accounts, or a friendly error.
 * Use case: SubUsersSummary popups on /tenant/users (tenant.users.view).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export async function loadSubTenantRecordsAction(filter: RbacStatusFilter, page: number): Promise<RecordsResult<SubUserRowView>> {
  return handleLoadSubUserRecords(() => authorizeTenantActor("tenant.users.view"), filter, page);
}

/**
 * Description: Create a Sub-Tenant (staff user) with exactly one tenant role.
 * Input: The previous form state (unused) and the FormData (full name,
 *   username, email, password + confirmation, roleId).
 * Output: Field errors / a friendly refusal, or a redirect to /tenant/users
 *   with the "user-created" notice.
 * Use case: /tenant/users/new (tenant.users.create).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export async function createSubTenantAction(_state: SubUserFormState, formData: FormData): Promise<SubUserFormState> {
  return handleCreateSubUser(() => authorizeTenantActor("tenant.users.create"), formData, TENANT_RBAC_PATHS);
}

/**
 * Description: Save a Sub-Tenant: full name, the single role and an optional new password.
 * Input: The user id (bound on the server page; untrusted here), the previous
 *   state (unused) and the FormData.
 * Output: Field errors / a friendly refusal, or a redirect to /tenant/users
 *   with the "user-saved" notice.
 * Use case: /tenant/users/[id]/edit (tenant.users.edit).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export async function updateSubTenantAction(userId: string, _state: SubUserFormState, formData: FormData): Promise<SubUserFormState> {
  return handleUpdateSubUser(() => authorizeTenantActor("tenant.users.edit"), userId, formData, TENANT_RBAC_PATHS);
}

/**
 * Description: Suspend an active / reactivate a suspended Sub-Tenant.
 * Input: The user id and the change ("suspend" for an account shown active,
 *   "reactivate" for one shown suspended; computed by the shared row
 *   actions; both untrusted).
 * Output: The success message or a friendly error (already in that state —
 *   "refresh the page", own account, primary account, above the ceiling, not found).
 * Use case: Suspend/Reactivate confirmations of /tenant/users (tenant.users.suspend).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export async function setSubTenantStatusAction(userId: string, change: UserStatusChange): Promise<RbacActionResult> {
  return handleSetSubUserStatus(() => authorizeTenantActor("tenant.users.suspend"), userId, change, TENANT_RBAC_PATHS);
}

/**
 * Description: Authorize Sub-Tenant 2FA management on Edit Page via shared tenant RBAC checks.
 * Input: Target Sub-Tenant user ID.
 * Output: Scoped TenantArea + target identity or authorization refusal.
 * Use case: Shared RBAC gate across Sub-Tenant Edit Page 2FA lifecycle actions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
async function authorizeSubTenantTwoFactorEdit(userId: string) {
  const authorization = await authorizeTenantActor("tenant.users.edit");
  if (!authorization.ok) return { ok: false as const, error: authorization.error };

  const editModel = await getSubUserEditModel(authorization.actor, userId);
  if (!editModel.ok || !editModel.data.manageable) {
    return {
      ok: false as const,
      error: editModel.ok ? "You are not permitted to modify this user's 2FA." : editModel.error,
    };
  }

  const area = await requireTenantUser();
  const target = editModel.data.user;
  return {
    ok: true as const,
    area,
    targetId: target.id,
    accountLabel: target.email ?? target.username ?? target.fullName,
  };
}

/**
 * Description: Start pending TOTP setup for a manageable Sub-Tenant from Edit Page.
 * Input: Sub-Tenant userId.
 * Output: QR provisioning payload or refusal error.
 * Use case: `/tenant/users/[id]/edit`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function startSubTenantTwoFactorAction(
  userId: string,
): Promise<{ ok: true; setup: TwoFactorSetupChallenge } | { ok: false; error: string }> {
  const gate = await authorizeSubTenantTwoFactorEdit(userId);
  if (!gate.ok) return { ok: false, error: gate.error };

  try {
    const setup = await beginTenantUserTwoFactorSetup({
      tenantDb: gate.area.db,
      tenantId: gate.area.tenant.id,
      userId: gate.targetId,
      accountLabel: gate.accountLabel,
      issuer: gate.area.tenant.name,
    });
    return { ok: true, setup };
  } catch {
    return { ok: false, error: "Could not start 2FA setup right now." };
  }
}

/**
 * Description: Verify setup OTP and activate 2FA for a manageable Sub-Tenant.
 * Input: Sub-Tenant userId and 6-digit OTP code.
 * Output: Activation result (`ok: true` or error).
 * Use case: `/tenant/users/[id]/edit`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function confirmSubTenantTwoFactorAction(
  userId: string,
  otpCode: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await authorizeSubTenantTwoFactorEdit(userId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const res = await confirmAndEnableTenantUserTwoFactor({
    tenantDb: gate.area.db,
    tenantId: gate.area.tenant.id,
    userId: gate.targetId,
    otpCode,
  });
  if (!res.ok) return { ok: false, error: res.error };

  revalidatePath(`${TENANT_RBAC_PATHS.users}/${gate.targetId}/edit`);
  return { ok: true };
}

/**
 * Description: Cancel unverified pending 2FA setup for a manageable Sub-Tenant.
 * Input: Sub-Tenant userId.
 * Output: None.
 * Use case: `/tenant/users/[id]/edit`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function cancelSubTenantTwoFactorAction(userId: string): Promise<void> {
  const gate = await authorizeSubTenantTwoFactorEdit(userId);
  if (!gate.ok) return;
  await cancelTenantUserTwoFactorSetup(gate.area.db, gate.targetId);
}

/**
 * Description: Disable active 2FA for a manageable Sub-Tenant account.
 * Input: Sub-Tenant userId.
 * Output: `{ ok: true }` or refusal error.
 * Use case: `/tenant/users/[id]/edit`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function disableSubTenantTwoFactorAction(
  userId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await authorizeSubTenantTwoFactorEdit(userId);
  if (!gate.ok) return { ok: false, error: gate.error };

  await disableTenantUserTwoFactor(gate.area.db, gate.targetId);
  revalidatePath(`${TENANT_RBAC_PATHS.users}/${gate.targetId}/edit`);
  return { ok: true };
}
