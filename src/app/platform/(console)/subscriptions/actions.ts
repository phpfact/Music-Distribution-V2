"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { authorizePlatformAction } from "@/lib/authz/platform";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";

async function currentRequestIp(): Promise<string | null> {
  return clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
}
import {
  createCoupon,
  listCouponRedemptions,
  setCouponActive,
  type CouponCreateInput,
} from "@/lib/subscriptions/coupons";
import {
  archivePlan,
  createPlan,
  restorePlan,
  setDefaultPlan,
  updatePlan,
  type PlanInput,
} from "@/lib/subscriptions/plans";
import { reconcileTenantStorageUsage } from "@/lib/subscriptions/quotas";
import {
  cancelTenantSubscription,
  changeTenantSubscription,
  getTenantSubscriptionDetails,
  suspendTenantSubscription,
  updateSubscriptionOverrides,
  type SubscriptionOverrideInput,
} from "@/lib/subscriptions/subscriptions";

export async function createPlanAction(input: PlanInput) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.plans", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await createPlan({ ownerId: auth.session.owner.id, ipAddress }, input);
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}

export async function updatePlanAction(planId: string, input: Omit<PlanInput, "code">) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.plans", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await updatePlan({ ownerId: auth.session.owner.id, ipAddress }, planId, input);
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}

export async function archivePlanAction(planId: string) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.plans", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await archivePlan({ ownerId: auth.session.owner.id, ipAddress }, planId);
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}

export async function restorePlanAction(planId: string) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.plans", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await restorePlan({ ownerId: auth.session.owner.id, ipAddress }, planId);
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}

export async function setDefaultPlanAction(planId: string) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.plans", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await setDefaultPlan({ ownerId: auth.session.owner.id, ipAddress }, planId);
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}

export async function assignOrChangeSubscriptionAction(input: {
  tenantId: string;
  planId: string;
  couponCode?: string | null;
}) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.manage", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await changeTenantSubscription({
    tenantId: input.tenantId,
    planId: input.planId,
    couponCode: input.couponCode,
    actor: { actorType: "super_admin", actorId: auth.session.owner.id },
  });
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}

export async function suspendSubscriptionAction(tenantId: string, reason?: string) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.manage", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await suspendTenantSubscription(
    { ownerId: auth.session.owner.id, ipAddress },
    tenantId,
    reason,
  );
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}

export async function cancelSubscriptionAction(tenantId: string, reason?: string) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.manage", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await cancelTenantSubscription(
    { actorType: "super_admin", actorId: auth.session.owner.id },
    tenantId,
    reason,
  );
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}

export async function updateOverridesAction(tenantId: string, input: SubscriptionOverrideInput) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.manage", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await updateSubscriptionOverrides(
    { ownerId: auth.session.owner.id, ipAddress },
    tenantId,
    input,
  );
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}

export async function reconcileStorageAction(tenantId: string) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.manage", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await reconcileTenantStorageUsage(
    { actorType: "super_admin", actorId: auth.session.owner.id },
    tenantId,
  );
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}

export async function getTenantBillingHistoryAction(tenantId: string) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.view", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const [details, redemptions] = await Promise.all([
    getTenantSubscriptionDetails(tenantId),
    listCouponRedemptions({ tenantId, limit: 25 }),
  ]);
  return { ok: true as const, invoices: details.invoices, redemptions };
}

export async function createCouponAction(input: CouponCreateInput) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.coupons", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await createCoupon({ ownerId: auth.session.owner.id, ipAddress }, input);
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}

export async function toggleCouponActiveAction(couponId: string, isActive: boolean) {
  const ipAddress = await currentRequestIp();
  const auth = await authorizePlatformAction("platform.subscriptions.coupons", { ipAddress });
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const result = await setCouponActive({ ownerId: auth.session.owner.id, ipAddress }, couponId, isActive);
  if (result.ok) revalidatePath("/platform/subscriptions");
  return result;
}
