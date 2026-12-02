"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { TwoFactorSetupChallenge } from "@/lib/auth/two-factor-service";
import {
  beginPlatformOwnerTwoFactorSetup,
  cancelPlatformOwnerTwoFactorSetup,
  confirmAndEnablePlatformOwnerTwoFactor,
  disablePlatformOwnerTwoFactor,
} from "@/lib/auth/two-factor-service";
import { getControlDb } from "@/lib/db/control";
import { requirePlatformOwner } from "@/lib/platform-auth/dal";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";

/**
 * Description: Start Two-Factor Authentication setup for the currently signed-in Platform Owner.
 * Input: None (identity resolved from authenticated session).
 * Output: Pending QR challenge payload without enabling 2FA yet.
 * Use case: `/platform/settings/security` Enable 2FA workflow.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function startSelfPlatformTwoFactorAction(): Promise<
  { ok: true; setup: TwoFactorSetupChallenge } | { ok: false; error: string }
> {
  const session = await requirePlatformOwner();
  const owner   = await getControlDb().platformOwner.findUnique({
    where: { id: session.owner.id },
    select: { email: true, username: true },
  });
  const accountLabel = owner?.email ?? owner?.username ?? session.owner.username;

  try {
    const setup = await beginPlatformOwnerTwoFactorSetup({
      ownerId: session.owner.id,
      accountLabel,
    });
    return { ok: true, setup };
  } catch {
    return { ok: false, error: "Could not initialize 2FA setup right now." };
  }
}

/**
 * Description: Verify the signed-in Platform Owner's setup OTP and activate 2FA on their own account.
 * Input: 6-digit OTP code from authenticator app.
 * Output: Activation result (`ok: true` or error).
 * Use case: `/platform/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function confirmSelfPlatformTwoFactorAction(
  otpCode: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const session  = await requirePlatformOwner();
  const clientIp = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));

  const res = await confirmAndEnablePlatformOwnerTwoFactor({
    ownerId: session.owner.id,
    otpCode,
  });
  if (!res.ok) {
    return { ok: false, error: res.error };
  }

  await getControlDb().auditEvent.create({
    data: {
      actorType: "super_admin",
      actorId: session.owner.id,
      action: "platform_owner.two_factor_enabled",
      targetType: "platform_owner",
      targetId: session.owner.id,
      ipAddress: clientIp === "unknown" ? null : clientIp,
    },
  });

  revalidatePath("/platform/settings/security");
  return { ok: true };
}

/**
 * Description: Discard an unverified pending 2FA setup on the signed-in Platform Owner account.
 * Input: None.
 * Output: None.
 * Use case: Cancel Setup button on `/platform/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function cancelSelfPlatformTwoFactorAction(): Promise<void> {
  const session = await requirePlatformOwner();
  await cancelPlatformOwnerTwoFactorSetup(session.owner.id);
}

/**
 * Description: Disable active 2FA on the signed-in Platform Owner's own account.
 * Input: None.
 * Output: `{ ok: true }` or friendly error.
 * Use case: Confirmed Disable 2FA action on `/platform/settings/security`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function disableSelfPlatformTwoFactorAction(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  const session  = await requirePlatformOwner();
  const clientIp = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));

  await disablePlatformOwnerTwoFactor(session.owner.id);
  await getControlDb().auditEvent.create({
    data: {
      actorType: "super_admin",
      actorId: session.owner.id,
      action: "platform_owner.two_factor_disabled",
      targetType: "platform_owner",
      targetId: session.owner.id,
      ipAddress: clientIp === "unknown" ? null : clientIp,
    },
  });

  revalidatePath("/platform/settings/security");
  return { ok: true };
}
