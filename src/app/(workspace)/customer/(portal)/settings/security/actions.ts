"use server";

import { revalidatePath } from "next/cache";
import type { TwoFactorSetupChallenge } from "@/lib/auth/two-factor-service";
import {
  beginTenantUserTwoFactorSetup,
  cancelTenantUserTwoFactorSetup,
  confirmAndEnableTenantUserTwoFactor,
  disableTenantUserTwoFactor,
} from "@/lib/auth/two-factor-service";
import { requireCustomer } from "@/lib/workspace/guards";

/**
 * Description: Initialize TOTP 2FA QR setup for the signed-in Customer user without activating yet.
 * Input: None (identity resolved from tenant host and customer session).
 * Output: Pending QR challenge payload or friendly error.
 * Use case: `/customer/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function startSelfCustomerTwoFactorAction(): Promise<
  { ok: true; setup: TwoFactorSetupChallenge } | { ok: false; error: string }
> {
  const area = await requireCustomer();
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
 * Description: Verify the signed-in Customer user's 6-digit OTP against pending setup and enable 2FA.
 * Input: 6-digit OTP code.
 * Output: Activation result (`ok: true` or error).
 * Use case: `/customer/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function confirmSelfCustomerTwoFactorAction(
  otpCode: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const area = await requireCustomer();
  const res  = await confirmAndEnableTenantUserTwoFactor({
    tenantDb: area.db,
    tenantId: area.tenant.id,
    userId: area.user.id,
    otpCode,
  });
  if (!res.ok) return { ok: false, error: res.error };
  revalidatePath("/customer/settings/security");
  return { ok: true };
}

/**
 * Description: Cancel any unverified pending 2FA setup on the signed-in Customer account.
 * Input: None.
 * Output: None.
 * Use case: `/customer/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function cancelSelfCustomerTwoFactorAction(): Promise<void> {
  const area = await requireCustomer();
  await cancelTenantUserTwoFactorSetup(area.db, area.user.id);
}

/**
 * Description: Disable active TOTP 2FA on the signed-in Customer user's own account.
 * Input: None.
 * Output: `{ ok: true }`.
 * Use case: Confirmed Disable 2FA action on `/customer/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function disableSelfCustomerTwoFactorAction(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  const area = await requireCustomer();
  await disableTenantUserTwoFactor(area.db, area.user.id);
  revalidatePath("/customer/settings/security");
  return { ok: true };
}
