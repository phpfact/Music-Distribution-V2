"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { authorizeTenantAction } from "@/lib/authz/workspace";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";

async function currentRequestIp(): Promise<string | null> {
  return clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
}
import { previewCouponForTenant } from "@/lib/subscriptions/coupons";
import {
  changeTenantSubscription,
  updateSubscriptionAutoRenew,
} from "@/lib/subscriptions/subscriptions";

export async function previewCouponAction(planId: string, couponCode: string) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizeTenantAction("tenant.subscription.manage", { ipAddress });
  if (!auth.ok) return { ok: false as const, reason: "invalid" as const, error: auth.error };

  return previewCouponForTenant(auth.area.tenant.id, planId, couponCode);
}

export async function applySubscriptionPlanAction(planId: string, couponCode?: string | null) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizeTenantAction("tenant.subscription.manage", { ipAddress });
  if (!auth.ok) return { ok: false as const, reason: "unavailable" as const, error: auth.error };

  const result = await changeTenantSubscription({
    tenantId: auth.area.tenant.id,
    planId,
    couponCode,
    actor: { actorType: "tenant_user", actorId: auth.area.user.id },
  });
  if (result.ok) {
    revalidatePath("/tenant/subscription");
    revalidatePath("/tenant/dashboard");
  }
  return result;
}

export async function toggleTenantAutoRenewAction(autoRenew: boolean) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizeTenantAction("tenant.subscription.manage", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await updateSubscriptionAutoRenew(
    { actorType: "tenant_user", actorId: auth.area.user.id },
    auth.area.tenant.id,
    autoRenew,
  );
  if (result.ok) revalidatePath("/tenant/subscription");
  return result;
}
