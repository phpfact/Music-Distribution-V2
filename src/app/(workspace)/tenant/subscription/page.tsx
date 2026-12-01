import type { Metadata } from "next";
import { AccessDenied } from "@/components/shared";
import { requireTenantAccess } from "@/lib/authz/workspace";
import { listPlans } from "@/lib/subscriptions/plans";
import { getTenantQuotaUsage } from "@/lib/subscriptions/quotas";
import { getTenantSubscriptionDetails } from "@/lib/subscriptions/subscriptions";
import { openTenantDatabase } from "@/lib/workspace/context";
import { TenantSubscriptionView } from "./_components/tenant-subscription-view";

export const metadata: Metadata = { title: "Subscription & Billing" };

/**
 * Description: Tenant-facing Subscription & Usage view showing active plan snapshot,
 *   visual resource meters, interactive coupon validation, and plan upgrades/renewals.
 *   Accessible even when the subscription is expired so tenants can renew/upgrade.
 * Input: None (tenant session and privileges are checked on the server).
 * Output: AccessDenied without `tenant.subscription.view`, or full billing view.
 * Use case: /tenant/subscription.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export default async function TenantSubscriptionPage() {
  const area = await requireTenantAccess();

  if (!area.authz.can("tenant.subscription.view")) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">Subscription & Billing</h1>
        <AccessDenied homeHref="/tenant/dashboard" />
      </div>
    );
  }

  const tenantDb = await openTenantDatabase(area.tenant.id);
  const [details, usage, activePlans] = await Promise.all([
    getTenantSubscriptionDetails(area.tenant.id),
    getTenantQuotaUsage(area.tenant.id, tenantDb),
    listPlans("active"),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Subscription & Billing</h1>
        <p className="text-sm text-muted-foreground">
          Monitor your workspace resource quotas, renew or upgrade your plan, and apply coupon codes.
        </p>
      </div>
      <TenantSubscriptionView
        subscription={details.subscription}
        usage={usage}
        availablePlans={activePlans}
        invoices={details.invoices}
        canManage={area.authz.can("tenant.subscription.manage")}
      />
    </div>
  );
}
