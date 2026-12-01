import type { Metadata } from "next";
import { AccessDenied } from "@/components/shared";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { listCouponRedemptions, listCoupons } from "@/lib/subscriptions/coupons";
import { listPlans } from "@/lib/subscriptions/plans";
import { listTenantSubscriptionsForPlatform } from "@/lib/subscriptions/subscriptions";
import { getNavItem } from "../navigation";
import { SubscriptionsConsole } from "./_components/subscriptions-console";

export const metadata: Metadata = { title: getNavItem("subscriptions").label };

/**
 * Description: Platform Administration Console for managing subscription plans,
 *   tenant subscriptions, quota overrides, and coupon codes.
 * Input: None (session and permissions are checked on the server).
 * Output: AccessDenied without `platform.subscriptions.view`, or the full console.
 * Use case: /platform/subscriptions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-11-30
 */
export default async function PlatformSubscriptionsPage() {
  const { access } = await requirePlatformAccess();
  if (!access.can("platform.subscriptions.view")) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Platform management"
          title="Subscription & Plans"
          description="Configure subscription plans, manage tenant billing snapshots, and monitor coupon codes."
        />
        <AccessDenied homeHref="/platform/dashboard" />
      </div>
    );
  }

  const [plans, subscriptions, coupons, redemptions] = await Promise.all([
    listPlans("all"),
    listTenantSubscriptionsForPlatform(),
    listCoupons(),
    listCouponRedemptions({ limit: 50 }),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Platform management"
        title="Subscription & Plans"
        description="Manage flexible billing plans, tenant subscriptions, custom quota overrides, and coupon codes."
      />
      <SubscriptionsConsole
        plans={plans}
        subscriptions={subscriptions}
        coupons={coupons}
        redemptions={redemptions}
        permissions={{
          canManagePlans: access.can("platform.subscriptions.plans"),
          canManageSubscriptions: access.can("platform.subscriptions.manage"),
          canManageCoupons: access.can("platform.subscriptions.coupons"),
        }}
      />
    </div>
  );
}
