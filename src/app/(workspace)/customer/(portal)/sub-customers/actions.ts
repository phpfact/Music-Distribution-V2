"use server";
/**
 * Server Actions of the Customer panel's Sub-Customers pages
 * (.vibe/memory/role-privilege-management.md, "Technical Notes" → "RBAC
 * pages (all panels)").
 *
 * Each action is a public HTTP endpoint and stays one line: it hands its
 * EXACT privilege (authorizeCustomerActor, refusal audited as authz.denied) and the
 * panel's paths to the shared handler in src/lib/authz/management-actions.ts.
 * Create / edit read exactly ONE role id there (parseSingleRoleId; zero,
 * several or a malformed id → error under Role, nothing written) before the
 * ONE sub-user service call, which re-validates the role's scope, the ceiling
 * and identity uniqueness (sub-customers of the session user's main customer only).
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
import { requireCustomer } from "@/lib/workspace/guards";
import { revalidatePath } from "next/cache";
import { authorizeCustomerActor, CUSTOMER_RBAC_PATHS } from "../rbac-actor";

/**
 * Description: Load the Sub-Customers behind a summary figure (Total / Active / Suspended).
 * Input: The figure's filter and the page (untrusted).
 * Output: One page of accounts, or a friendly error.
 * Use case: SubUsersSummary popups on /customer/sub-customers (customer.sub_customers.view).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export async function loadSubCustomerRecordsAction(filter: RbacStatusFilter, page: number): Promise<RecordsResult<SubUserRowView>> {
  return handleLoadSubUserRecords(() => authorizeCustomerActor("customer.sub_customers.view"), filter, page);
}

/**
 * Description: Create a Sub-Customer (a customer row whose parent is the session
 *   user's MAIN customer, its login user and exactly one customer role).
 * Input: The previous form state (unused) and the FormData (full name, account
 *   type, username, email, password + confirmation, roleId).
 * Output: Field errors / a friendly refusal, or a redirect to /customer/sub-customers
 *   with the "user-created" notice.
 * Use case: /customer/sub-customers/new (customer.sub_customers.create).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export async function createSubCustomerAction(_state: SubUserFormState, formData: FormData): Promise<SubUserFormState> {
  return handleCreateSubUser(() => authorizeCustomerActor("customer.sub_customers.create"), formData, CUSTOMER_RBAC_PATHS);
}

/**
 * Description: Save a Sub-Customer: full name, the single role and an optional new password.
 * Input: The user id (bound on the server page; untrusted here), the previous
 *   state (unused) and the FormData.
 * Output: Field errors / a friendly refusal, or a redirect to /customer/sub-customers
 *   with the "user-saved" notice.
 * Use case: /customer/sub-customers/[id]/edit (customer.sub_customers.edit).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export async function updateSubCustomerAction(userId: string, _state: SubUserFormState, formData: FormData): Promise<SubUserFormState> {
  return handleUpdateSubUser(() => authorizeCustomerActor("customer.sub_customers.edit"), userId, formData, CUSTOMER_RBAC_PATHS);
}

/**
 * Description: Suspend an active / reactivate a suspended Sub-Customer.
 * Input: The user id and the change ("suspend" for an account shown active,
 *   "reactivate" for one shown suspended; computed by the shared row
 *   actions; both untrusted).
 * Output: The success message or a friendly error (already in that state —
 *   "refresh the page", own account, primary account, above the ceiling, not found).
 * Use case: Suspend/Reactivate confirmations of /customer/sub-customers (customer.sub_customers.suspend).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export async function setSubCustomerStatusAction(userId: string, change: UserStatusChange): Promise<RbacActionResult> {
  return handleSetSubUserStatus(() => authorizeCustomerActor("customer.sub_customers.suspend"), userId, change, CUSTOMER_RBAC_PATHS);
}

/**
 * Description: Authorize Sub-Customer 2FA management on Edit Page within main customer scope.
 * Input: Target Sub-Customer userId.
 * Output: Scoped CustomerArea + target metadata or authorization refusal.
 * Use case: Shared RBAC gate across Sub-Customer Edit Page 2FA actions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
async function authorizeSubCustomerTwoFactorEdit(userId: string) {
  const authorization = await authorizeCustomerActor("customer.sub_customers.edit");
  if (!authorization.ok) return { ok: false as const, error: authorization.error };

  const editModel = await getSubUserEditModel(authorization.actor, userId);
  if (!editModel.ok || !editModel.data.manageable) {
    return {
      ok: false as const,
      error: editModel.ok ? "You are not permitted to modify this sub-customer's 2FA." : editModel.error,
    };
  }

  const area = await requireCustomer();
  const target = editModel.data.user;
  return {
    ok: true as const,
    area,
    targetId: target.id,
    accountLabel: target.email ?? target.username ?? target.fullName,
  };
}

/**
 * Description: Start pending TOTP setup for a manageable Sub-Customer from Edit Page.
 * Input: Sub-Customer userId.
 * Output: QR provisioning payload or refusal error.
 * Use case: `/customer/sub-customers/[id]/edit`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function startSubCustomerTwoFactorAction(
  userId: string,
): Promise<{ ok: true; setup: TwoFactorSetupChallenge } | { ok: false; error: string }> {
  const gate = await authorizeSubCustomerTwoFactorEdit(userId);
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
 * Description: Verify setup OTP and activate 2FA for a manageable Sub-Customer.
 * Input: Sub-Customer userId and 6-digit OTP code.
 * Output: Activation result (`ok: true` or error).
 * Use case: `/customer/sub-customers/[id]/edit`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function confirmSubCustomerTwoFactorAction(
  userId: string,
  otpCode: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await authorizeSubCustomerTwoFactorEdit(userId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const res = await confirmAndEnableTenantUserTwoFactor({
    tenantDb: gate.area.db,
    tenantId: gate.area.tenant.id,
    userId: gate.targetId,
    otpCode,
  });
  if (!res.ok) return { ok: false, error: res.error };

  revalidatePath(`${CUSTOMER_RBAC_PATHS.users}/${gate.targetId}/edit`);
  return { ok: true };
}

/**
 * Description: Cancel incomplete pending 2FA setup for a manageable Sub-Customer.
 * Input: Sub-Customer userId.
 * Output: None.
 * Use case: `/customer/sub-customers/[id]/edit`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function cancelSubCustomerTwoFactorAction(userId: string): Promise<void> {
  const gate = await authorizeSubCustomerTwoFactorEdit(userId);
  if (!gate.ok) return;
  await cancelTenantUserTwoFactorSetup(gate.area.db, gate.targetId);
}

/**
 * Description: Disable active 2FA for a manageable Sub-Customer account.
 * Input: Sub-Customer userId.
 * Output: `{ ok: true }` or authorization refusal.
 * Use case: `/customer/sub-customers/[id]/edit`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function disableSubCustomerTwoFactorAction(
  userId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await authorizeSubCustomerTwoFactorEdit(userId);
  if (!gate.ok) return { ok: false, error: gate.error };

  await disableTenantUserTwoFactor(gate.area.db, gate.targetId);
  revalidatePath(`${CUSTOMER_RBAC_PATHS.users}/${gate.targetId}/edit`);
  return { ok: true };
}
