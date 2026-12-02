"use server";

import { revalidatePath } from "next/cache";
import type { TwoFactorSetupChallenge } from "@/lib/auth/two-factor-service";
import {
  beginTenantUserTwoFactorSetup,
  cancelTenantUserTwoFactorSetup,
  confirmAndEnableTenantUserTwoFactor,
  disableTenantUserTwoFactor,
} from "@/lib/auth/two-factor-service";
import { requireTenantUser } from "@/lib/workspace/guards";

/**
 * Description: Initialize TOTP 2FA QR setup for the signed-in Tenant Portal user without enabling 2FA yet.
 * Input: None (identity resolved from tenant host and tenant session).
 * Output: Pending QR challenge payload or friendly error.
 * Use case: `/tenant/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function startSelfTenantTwoFactorAction(): Promise<
  { ok: true; setup: TwoFactorSetupChallenge } | { ok: false; error: string }
> {
  const area = await requireTenantUser();
  try {
    const setup = await beginTenantUserTwoFactorSetup({
      tenantDb: area.db,
      tenantId: area.tenant.id,
      userId: area.user.id,
      accountLabel: area.user.email ?? area.user.username ?? area.user.name,
      issuer: area.tenant.name,
    });
    return { ok: true, setup };
  } catch {
    return { ok: false, error: "Could not initialize 2FA setup right now." };
  }
}

/**
 * Description: Verify the signed-in Tenant user's 6-digit OTP against their pending secret and activate 2FA.
 * Input: 6-digit OTP code.
 * Output: Activation result (`ok: true` or error).
 * Use case: `/tenant/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function confirmSelfTenantTwoFactorAction(
  otpCode: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const area = await requireTenantUser();
  const res  = await confirmAndEnableTenantUserTwoFactor({
    tenantDb: area.db,
    tenantId: area.tenant.id,
    userId: area.user.id,
    otpCode,
  });
  if (!res.ok) return { ok: false, error: res.error };
  revalidatePath("/tenant/settings/security");
  return { ok: true };
}

/**
 * Description: Cancel any incomplete pending 2FA setup on the signed-in Tenant user account.
 * Input: None.
 * Output: None.
 * Use case: `/tenant/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function cancelSelfTenantTwoFactorAction(): Promise<void> {
  const area = await requireTenantUser();
  await cancelTenantUserTwoFactorSetup(area.db, area.user.id);
}

/**
 * Description: Disable active TOTP 2FA on the signed-in Tenant user's own account.
 * Input: None.
 * Output: `{ ok: true }`.
 * Use case: Confirmed Disable 2FA action on `/tenant/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function disableSelfTenantTwoFactorAction(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  const area = await requireTenantUser();
  await disableTenantUserTwoFactor(area.db, area.user.id);
  revalidatePath("/tenant/settings/security");
  return { ok: true };
}
