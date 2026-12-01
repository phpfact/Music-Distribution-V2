import "server-only";
import { randomUUID } from "node:crypto";
import type {
  AuditActorType,
  BillingIntervalUnit,
  Prisma,
  SubscriptionInvoiceAction,
  SubscriptionStatus,
} from "@/generated/prisma/control/client";
import { recordAudit, type AuditAction, type AuditEntry } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { ownerAudit, type TenantActor as PlatformActor } from "@/lib/tenants/service/common";
import { UUID_PATTERN } from "@/lib/uuid";
import { lockAndApplyCouponInTx, recordCouponRedemptionInTx, type CouponEvaluation } from "./coupons";
import { BYTES_PER_GB, computeInitialPeriodUtc, computeRenewalPeriodUtc } from "./date-math";

export type EffectiveSubscriptionLimits = {
  storageLimitGb: number | null;
  storageLimitBytes: bigint | null;
  maxSubTenants: number | null;
  maxCustomers: number | null;
};

export type TenantSubscriptionSummary = {
  id: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  planId: string;
  status: SubscriptionStatus;
  effectiveStatus: SubscriptionStatus;
  startedAt: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  canceledAt: string | null;
  suspendedAt: string | null;
  statusReason: string | null;
  autoRenew: boolean;
  planCodeSnapshot: string;
  planNameSnapshot: string;
  priceMinorSnapshot: number;
  currencySnapshot: string;
  intervalUnitSnapshot: BillingIntervalUnit;
  intervalCountSnapshot: number;
  storageLimitGbSnapshot: number | null;
  maxSubTenantsSnapshot: number | null;
  maxCustomersSnapshot: number | null;
  storageLimitGbOverride: number | null;
  overrideStorageUnlimited: boolean;
  maxSubTenantsOverride: number | null;
  overrideSubTenantsUnlimited: boolean;
  maxCustomersOverride: number | null;
  overrideCustomersUnlimited: boolean;
  overrideNotes: string | null;
  effectiveLimits: {
    storageLimitGb: number | null;
    maxSubTenants: number | null;
    maxCustomers: number | null;
  };
  storageUsedBytes: string;
  storageReconciledAt: string | null;
};

export type SubscriptionInvoiceRecord = {
  id: string;
  tenantId: string;
  subscriptionId: string;
  planId: string;
  action: SubscriptionInvoiceAction;
  planCodeSnapshot: string;
  planNameSnapshot: string;
  currency: string;
  subtotalMinor: number;
  discountMinor: number;
  totalMinor: number;
  couponCodeSnapshot: string | null;
  periodStart: string;
  periodEnd: string;
  status: "paid" | "void";
  createdAt: string;
};

export type SubscriptionOverrideInput = {
  storageLimitGbOverride?: number | null;
  overrideStorageUnlimited?: boolean;
  maxSubTenantsOverride?: number | null;
  overrideSubTenantsUnlimited?: boolean;
  maxCustomersOverride?: number | null;
  overrideCustomersUnlimited?: boolean;
  overrideNotes?: string | null;
};

export type SubscriptionChangeResult =
  | {
      ok: true;
      subscriptionId: string;
      invoiceId: string;
      action: SubscriptionInvoiceAction;
      subtotalMinor: number;
      discountMinor: number;
      totalMinor: number;
      currency: string;
      message: string;
    }
  | {
      ok: false;
      reason: "validation" | "not_found" | "coupon_invalid" | "unavailable";
      error: string;
    };

class CouponRejectedRollbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CouponRejectedRollbackError";
  }
}

/**
 * Description: Compute the effective subscription status in UTC, treating active or
 *   trialing subscriptions past `currentPeriodEnd` as `expired`.
 * Input: Stored status, currentPeriodEnd Date, and optional reference Date.
 * Output: Effective SubscriptionStatus.
 * Use case: Quota enforcement, billing UI badges, and renewal base-date logic.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function resolveEffectiveStatus(
  status: SubscriptionStatus,
  currentPeriodEnd: Date,
  now: Date = new Date(),
): SubscriptionStatus {
  if ((status === "active" || status === "trialing") && currentPeriodEnd.getTime() <= now.getTime()) {
    return "expired";
  }
  return status;
}

/**
 * Description: Resolve effective resource limits from plan snapshots + enterprise overrides.
 * Input: Snapshot and override fields from TenantSubscription.
 * Output: Effective limits in GB/counts and exact bytes.
 * Use case: Server-side quota enforcement and usage meters.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function resolveEffectiveLimits(sub: {
  storageLimitGbSnapshot: number | null;
  maxSubTenantsSnapshot: number | null;
  maxCustomersSnapshot: number | null;
  storageLimitGbOverride: number | null;
  overrideStorageUnlimited: boolean;
  maxSubTenantsOverride: number | null;
  overrideSubTenantsUnlimited: boolean;
  maxCustomersOverride: number | null;
  overrideCustomersUnlimited: boolean;
}): EffectiveSubscriptionLimits {
  const storageLimitGb = sub.overrideStorageUnlimited
    ? null
    : sub.storageLimitGbOverride !== null
      ? sub.storageLimitGbOverride
      : sub.storageLimitGbSnapshot;

  const maxSubTenants = sub.overrideSubTenantsUnlimited
    ? null
    : sub.maxSubTenantsOverride !== null
      ? sub.maxSubTenantsOverride
      : sub.maxSubTenantsSnapshot;

  const maxCustomers = sub.overrideCustomersUnlimited
    ? null
    : sub.maxCustomersOverride !== null
      ? sub.maxCustomersOverride
      : sub.maxCustomersSnapshot;

  return {
    storageLimitGb,
    storageLimitBytes: storageLimitGb === null ? null : BigInt(storageLimitGb) * BigInt(BYTES_PER_GB),
    maxSubTenants,
    maxCustomers,
  };
}

/**
 * Description: Create the initial TenantSubscription snapshot inside tenant creation.
 * Input: Control-plane TransactionClient, tenantId, default Plan row, and now Date.
 * Output: Created subscription UUID.
 * Use case: src/lib/tenants/service/create.ts during tenant provisioning.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function createInitialSubscriptionInTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantId: string;
    plan: {
      id: string;
      code: string;
      name: string;
      priceMinor: number;
      currency: string;
      intervalUnit: BillingIntervalUnit;
      intervalCount: number;
      trialDays: number;
      storageLimitGb: number | null;
      maxSubTenants: number | null;
      maxCustomers: number | null;
    };
    now?: Date;
  },
): Promise<string> {
  const now = params.now ?? new Date();
  const { periodStart, periodEnd, isTrialing } = computeInitialPeriodUtc(
    now,
    params.plan.intervalUnit,
    params.plan.intervalCount,
    params.plan.trialDays,
  );

  const sub = await tx.tenantSubscription.create({
    data: {
      id: randomUUID(),
      tenantId: params.tenantId,
      planId: params.plan.id,
      status: isTrialing ? "trialing" : "active",
      startedAt: now,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      autoRenew: true,
      planCodeSnapshot: params.plan.code,
      planNameSnapshot: params.plan.name,
      priceMinorSnapshot: params.plan.priceMinor,
      currencySnapshot: params.plan.currency,
      intervalUnitSnapshot: params.plan.intervalUnit,
      intervalCountSnapshot: params.plan.intervalCount,
      storageLimitGbSnapshot: params.plan.storageLimitGb,
      maxSubTenantsSnapshot: params.plan.maxSubTenants,
      maxCustomersSnapshot: params.plan.maxCustomers,
    },
    select: { id: true },
  });

  return sub.id;
}

function toSummary(
  row: {
    id: string;
    tenantId: string;
    planId: string;
    status: SubscriptionStatus;
    startedAt: Date;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    canceledAt: Date | null;
    suspendedAt: Date | null;
    statusReason: string | null;
    autoRenew: boolean;
    planCodeSnapshot: string;
    planNameSnapshot: string;
    priceMinorSnapshot: number;
    currencySnapshot: string;
    intervalUnitSnapshot: BillingIntervalUnit;
    intervalCountSnapshot: number;
    storageLimitGbSnapshot: number | null;
    maxSubTenantsSnapshot: number | null;
    maxCustomersSnapshot: number | null;
    storageLimitGbOverride: number | null;
    overrideStorageUnlimited: boolean;
    maxSubTenantsOverride: number | null;
    overrideSubTenantsUnlimited: boolean;
    maxCustomersOverride: number | null;
    overrideCustomersUnlimited: boolean;
    overrideNotes: string | null;
    tenant: { name: string; slug: string; storageUsedBytes: bigint; storageReconciledAt: Date | null };
  },
  now: Date = new Date(),
): TenantSubscriptionSummary {
  const limits = resolveEffectiveLimits(row);
  return {
    id: row.id,
    tenantId: row.tenantId,
    tenantName: row.tenant.name,
    tenantSlug: row.tenant.slug,
    planId: row.planId,
    status: row.status,
    effectiveStatus: resolveEffectiveStatus(row.status, row.currentPeriodEnd, now),
    startedAt: row.startedAt.toISOString(),
    currentPeriodStart: row.currentPeriodStart.toISOString(),
    currentPeriodEnd: row.currentPeriodEnd.toISOString(),
    canceledAt: row.canceledAt ? row.canceledAt.toISOString() : null,
    suspendedAt: row.suspendedAt ? row.suspendedAt.toISOString() : null,
    statusReason: row.statusReason,
    autoRenew: row.autoRenew,
    planCodeSnapshot: row.planCodeSnapshot,
    planNameSnapshot: row.planNameSnapshot,
    priceMinorSnapshot: row.priceMinorSnapshot,
    currencySnapshot: row.currencySnapshot,
    intervalUnitSnapshot: row.intervalUnitSnapshot,
    intervalCountSnapshot: row.intervalCountSnapshot,
    storageLimitGbSnapshot: row.storageLimitGbSnapshot,
    maxSubTenantsSnapshot: row.maxSubTenantsSnapshot,
    maxCustomersSnapshot: row.maxCustomersSnapshot,
    storageLimitGbOverride: row.storageLimitGbOverride,
    overrideStorageUnlimited: row.overrideStorageUnlimited,
    maxSubTenantsOverride: row.maxSubTenantsOverride,
    overrideSubTenantsUnlimited: row.overrideSubTenantsUnlimited,
    maxCustomersOverride: row.maxCustomersOverride,
    overrideCustomersUnlimited: row.overrideCustomersUnlimited,
    overrideNotes: row.overrideNotes,
    effectiveLimits: {
      storageLimitGb: limits.storageLimitGb,
      maxSubTenants: limits.maxSubTenants,
      maxCustomers: limits.maxCustomers,
    },
    storageUsedBytes: row.tenant.storageUsedBytes.toString(),
    storageReconciledAt: row.tenant.storageReconciledAt ? row.tenant.storageReconciledAt.toISOString() : null,
  };
}

/**
 * Description: List all tenant subscriptions for the Platform Admin Console.
 * Input: None.
 * Output: Array of TenantSubscriptionSummary sorted by tenant name.
 * Use case: Platform Admin Console -> Tenant Subscriptions tab.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function listTenantSubscriptionsForPlatform(): Promise<TenantSubscriptionSummary[]> {
  const now = new Date();
  const rows = await getControlDb().tenantSubscription.findMany({
    include: {
      tenant: {
        select: { name: true, slug: true, storageUsedBytes: true, storageReconciledAt: true },
      },
    },
    orderBy: [{ tenant: { name: "asc" } }],
  });
  return rows.map((row) => toSummary(row, now));
}

/**
 * Description: Fetch a single tenant's subscription summary and recent invoices.
 * Input: Tenant UUID.
 * Output: Subscription summary + invoices, or null if missing.
 * Use case: Tenant Subscription & Usage page and Platform tenant subscription detail.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function getTenantSubscriptionDetails(tenantId: string): Promise<{
  subscription: TenantSubscriptionSummary | null;
  invoices: SubscriptionInvoiceRecord[];
}> {
  if (!UUID_PATTERN.test(tenantId)) return { subscription: null, invoices: [] };
  const now = new Date();
  const db = getControlDb();

  const [row, invoiceRows] = await Promise.all([
    db.tenantSubscription.findUnique({
      where: { tenantId },
      include: {
        tenant: {
          select: { name: true, slug: true, storageUsedBytes: true, storageReconciledAt: true },
        },
      },
    }),
    db.subscriptionInvoice.findMany({
      where: { tenantId },
      orderBy: [{ createdAt: "desc" }],
      take: 25,
    }),
  ]);

  return {
    subscription: row ? toSummary(row, now) : null,
    invoices: invoiceRows.map((inv) => ({
      id: inv.id,
      tenantId: inv.tenantId,
      subscriptionId: inv.subscriptionId,
      planId: inv.planId,
      action: inv.action,
      planCodeSnapshot: inv.planCodeSnapshot,
      planNameSnapshot: inv.planNameSnapshot,
      currency: inv.currency,
      subtotalMinor: inv.subtotalMinor,
      discountMinor: inv.discountMinor,
      totalMinor: inv.totalMinor,
      couponCodeSnapshot: inv.couponCodeSnapshot,
      periodStart: inv.periodStart.toISOString(),
      periodEnd: inv.periodEnd.toISOString(),
      status: inv.status,
      createdAt: inv.createdAt.toISOString(),
    })),
  };
}

function auditActionForInvoice(action: SubscriptionInvoiceAction): AuditAction {
  switch (action) {
    case "assign":
      return "subscription.assigned";
    case "upgrade":
      return "subscription.upgraded";
    case "downgrade":
      return "subscription.downgraded";
    case "renew":
      return "subscription.renewed";
    case "reactivate":
      return "subscription.reactivated";
  }
}

/**
 * Description: Atomically assign, upgrade, downgrade, renew, or reactivate a tenant's
 *   subscription, snapshotting the plan, optionally redeeming a coupon, and issuing
 *   an invoice record (including zero-value 100% discount settlements).
 * Input: Tenant ID, target plan ID, optional coupon code, actor info, and optional now Date.
 * Output: SubscriptionChangeResult.
 * Use case: Platform Admin subscription assignment/change and Tenant self-service billing.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function changeTenantSubscription(params: {
  tenantId: string;
  planId: string;
  couponCode?: string | null;
  actor: Pick<AuditEntry, "actorType" | "actorId">;
  autoRenew?: boolean;
  now?: Date;
}): Promise<SubscriptionChangeResult> {
  if (!UUID_PATTERN.test(params.tenantId) || !UUID_PATTERN.test(params.planId)) {
    return { ok: false, reason: "not_found", error: "Tenant or plan was not found." };
  }

  const now = params.now ?? new Date();
  const trimmedCoupon = params.couponCode?.trim() ?? "";

  try {
    const result = await getControlDb().$transaction(async (tx) => {
      const tenant = await tx.tenant.findUnique({
        where: { id: params.tenantId },
        select: { id: true, name: true },
      });
      if (!tenant) return { kind: "not_found" as const, error: "Tenant was not found." };

      // Lock existing subscription row if present to serialize concurrent plan changes.
      await tx.$queryRaw`SELECT "id" FROM "tenant_subscriptions" WHERE "tenant_id" = ${params.tenantId}::uuid FOR UPDATE`;

      const existing = await tx.tenantSubscription.findUnique({
        where: { tenantId: params.tenantId },
      });

      const plan = await tx.plan.findUnique({
        where: { id: params.planId },
      });
      if (!plan) return { kind: "not_found" as const, error: "Selected plan was not found." };

      const isSamePlan = existing?.planId === plan.id;
      if (plan.status === "archived" && !isSamePlan) {
        return { kind: "validation" as const, error: "Archived plans cannot be assigned to tenants." };
      }

      let action: SubscriptionInvoiceAction = "assign";
      let periodStart: Date;
      let periodEnd: Date;
      let nextStatus: SubscriptionStatus = "active";

      if (!existing) {
        action = "assign";
        const initial = computeInitialPeriodUtc(now, plan.intervalUnit, plan.intervalCount, plan.trialDays);
        periodStart = initial.periodStart;
        periodEnd = initial.periodEnd;
        nextStatus = initial.isTrialing ? "trialing" : "active";
      } else {
        const effectiveStatus = resolveEffectiveStatus(existing.status, existing.currentPeriodEnd, now);
        const isUnexpired = effectiveStatus === "active" || effectiveStatus === "trialing";

        if (isSamePlan && isUnexpired) {
          action = "renew";
          const renewed = computeRenewalPeriodUtc(
            effectiveStatus,
            existing.currentPeriodEnd,
            now,
            plan.intervalUnit,
            plan.intervalCount,
          );
          periodStart = renewed.periodStart;
          periodEnd = renewed.periodEnd;
        } else if (!isUnexpired && isSamePlan) {
          action = "reactivate";
          const reactivated = computeInitialPeriodUtc(now, plan.intervalUnit, plan.intervalCount, 0);
          periodStart = reactivated.periodStart;
          periodEnd = reactivated.periodEnd;
        } else {
          action =
            !isUnexpired
              ? "reactivate"
              : plan.priceMinor >= existing.priceMinorSnapshot
                ? "upgrade"
                : "downgrade";
          const switched = computeInitialPeriodUtc(now, plan.intervalUnit, plan.intervalCount, 0);
          periodStart = switched.periodStart;
          periodEnd = switched.periodEnd;
        }
      }

      const subscriptionId = existing?.id ?? randomUUID();
      const autoRenewValue = params.autoRenew ?? existing?.autoRenew ?? true;

      if (!existing) {
        await tx.tenantSubscription.create({
          data: {
            id: subscriptionId,
            tenantId: params.tenantId,
            planId: plan.id,
            status: nextStatus,
            startedAt: now,
            currentPeriodStart: periodStart,
            currentPeriodEnd: periodEnd,
            autoRenew: autoRenewValue,
            planCodeSnapshot: plan.code,
            planNameSnapshot: plan.name,
            priceMinorSnapshot: plan.priceMinor,
            currencySnapshot: plan.currency,
            intervalUnitSnapshot: plan.intervalUnit,
            intervalCountSnapshot: plan.intervalCount,
            storageLimitGbSnapshot: plan.storageLimitGb,
            maxSubTenantsSnapshot: plan.maxSubTenants,
            maxCustomersSnapshot: plan.maxCustomers,
          },
        });
      } else {
        await tx.tenantSubscription.update({
          where: { id: subscriptionId },
          data: {
            planId: plan.id,
            status: nextStatus,
            currentPeriodStart: periodStart,
            currentPeriodEnd: periodEnd,
            canceledAt: null,
            suspendedAt: null,
            statusReason: null,
            autoRenew: autoRenewValue,
            planCodeSnapshot: plan.code,
            planNameSnapshot: plan.name,
            priceMinorSnapshot: plan.priceMinor,
            currencySnapshot: plan.currency,
            intervalUnitSnapshot: plan.intervalUnit,
            intervalCountSnapshot: plan.intervalCount,
            storageLimitGbSnapshot: plan.storageLimitGb,
            maxSubTenantsSnapshot: plan.maxSubTenants,
            maxCustomersSnapshot: plan.maxCustomers,
          },
        });
      }

      await tx.tenant.update({
        where: { id: params.tenantId },
        data: { planId: plan.id },
      });

      const invoiceId = randomUUID();
      let subtotalMinor = plan.priceMinor;
      let discountMinor = 0;
      let totalMinor = plan.priceMinor;
      let couponId: string | null = null;
      let couponCodeSnapshot: string | null = null;
      let appliedCoupon: Extract<CouponEvaluation, { ok: true }> | null = null;

      if (trimmedCoupon.length > 0) {
        const couponEval = await lockAndApplyCouponInTx(tx, {
          tenantId: params.tenantId,
          plan: { id: plan.id, priceMinor: plan.priceMinor, currency: plan.currency },
          rawCode: trimmedCoupon,
          now,
        });
        if (!couponEval.ok) {
          throw new CouponRejectedRollbackError(couponEval.error);
        }
        appliedCoupon = couponEval;
        subtotalMinor = couponEval.originalAmountMinor;
        discountMinor = couponEval.discountAppliedMinor;
        totalMinor = couponEval.finalAmountMinor;
        couponId = couponEval.couponId;
        couponCodeSnapshot = couponEval.code;
      }

      await tx.subscriptionInvoice.create({
        data: {
          id: invoiceId,
          tenantId: params.tenantId,
          subscriptionId,
          planId: plan.id,
          action,
          planCodeSnapshot: plan.code,
          planNameSnapshot: plan.name,
          currency: plan.currency,
          subtotalMinor,
          discountMinor,
          totalMinor,
          couponId,
          couponCodeSnapshot,
          periodStart,
          periodEnd,
          status: "paid",
          issuedByActorType: params.actor.actorType as AuditActorType,
          issuedByActorId: params.actor.actorId,
        },
      });

      if (appliedCoupon) {
        await recordCouponRedemptionInTx(tx, {
          tenantId: params.tenantId,
          subscriptionId,
          invoiceId,
          evaluation: appliedCoupon,
          actor: params.actor,
          now,
        });
      }

      await recordAudit(tx, {
        actorType: params.actor.actorType,
        actorId: params.actor.actorId,
        tenantId: params.tenantId,
        action: auditActionForInvoice(action),
        targetType: "tenant_subscription",
        targetId: subscriptionId,
        metadata: {
          planId: plan.id,
          planCode: plan.code,
          subtotalMinor,
          discountMinor,
          totalMinor,
          currency: plan.currency,
          couponCode: couponCodeSnapshot,
        },
      });

      return {
        kind: "ok" as const,
        subscriptionId,
        invoiceId,
        action,
        subtotalMinor,
        discountMinor,
        totalMinor,
        currency: plan.currency,
        planName: plan.name,
      };
    });

    if (result.kind === "not_found") return { ok: false, reason: "not_found", error: result.error };
    if (result.kind === "validation") return { ok: false, reason: "validation", error: result.error };

    return {
      ok: true,
      subscriptionId: result.subscriptionId,
      invoiceId: result.invoiceId,
      action: result.action,
      subtotalMinor: result.subtotalMinor,
      discountMinor: result.discountMinor,
      totalMinor: result.totalMinor,
      currency: result.currency,
      message: `Subscription ${result.action} completed for "${result.planName}".`,
    };
  } catch (error) {
    if (error instanceof CouponRejectedRollbackError) {
      return { ok: false, reason: "coupon_invalid", error: error.message };
    }
    console.error("[subscriptions] changeTenantSubscription failed:", error);
    return { ok: false, reason: "unavailable", error: "Unable to update subscription right now." };
  }
}

/**
 * Description: Suspend a tenant's subscription (marks status past_due) with audit log.
 * Input: PlatformActor, tenant UUID, and optional reason.
 * Output: Result object.
 * Use case: Platform Admin Console -> Tenant Subscriptions -> Suspend.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function suspendTenantSubscription(
  actor: PlatformActor,
  tenantId: string,
  reason?: string | null,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  if (!UUID_PATTERN.test(tenantId)) return { ok: false, error: "Tenant was not found." };
  const now = new Date();
  const cleanReason = reason?.trim() ? reason.trim().slice(0, 500) : "Suspended by platform administrator.";

  const updated = await getControlDb().$transaction(async (tx) => {
    const existing = await tx.tenantSubscription.findUnique({ where: { tenantId } });
    if (!existing) return null;

    const sub = await tx.tenantSubscription.update({
      where: { id: existing.id },
      data: { status: "past_due", suspendedAt: now, statusReason: cleanReason },
    });

    await recordAudit(tx, {
      ...ownerAudit(actor),
      tenantId,
      action: "subscription.suspended",
      targetType: "tenant_subscription",
      targetId: sub.id,
      metadata: { reason: cleanReason },
    });

    return sub;
  });

  if (!updated) return { ok: false, error: "Subscription was not found." };
  return { ok: true, message: "Tenant subscription suspended (past due)." };
}

/**
 * Description: Cancel a tenant's subscription (disables autoRenew and sets canceledAt).
 * Input: Audit actor, tenant UUID, and optional reason.
 * Output: Result object.
 * Use case: Platform Admin Console or Tenant cancellation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function cancelTenantSubscription(
  actor: Pick<AuditEntry, "actorType" | "actorId">,
  tenantId: string,
  reason?: string | null,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  if (!UUID_PATTERN.test(tenantId)) return { ok: false, error: "Tenant was not found." };
  const now = new Date();
  const cleanReason = reason?.trim() ? reason.trim().slice(0, 500) : "Canceled.";

  const updated = await getControlDb().$transaction(async (tx) => {
    const existing = await tx.tenantSubscription.findUnique({ where: { tenantId } });
    if (!existing) return null;

    const sub = await tx.tenantSubscription.update({
      where: { id: existing.id },
      data: {
        status: "canceled",
        canceledAt: now,
        autoRenew: false,
        statusReason: cleanReason,
      },
    });

    await recordAudit(tx, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      tenantId,
      action: "subscription.canceled",
      targetType: "tenant_subscription",
      targetId: sub.id,
      metadata: { reason: cleanReason },
    });

    return sub;
  });

  if (!updated) return { ok: false, error: "Subscription was not found." };
  return { ok: true, message: "Subscription canceled." };
}

/**
 * Description: Apply or clear per-tenant custom quota overrides on an existing subscription.
 * Input: PlatformActor, tenant UUID, and SubscriptionOverrideInput.
 * Output: Result object.
 * Use case: Platform Admin Console -> Tenant Subscriptions -> Custom Quota Overrides.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function updateSubscriptionOverrides(
  actor: PlatformActor,
  tenantId: string,
  input: SubscriptionOverrideInput,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  if (!UUID_PATTERN.test(tenantId)) return { ok: false, error: "Tenant was not found." };

  const overrideStorageUnlimited = Boolean(input.overrideStorageUnlimited);
  const overrideSubTenantsUnlimited = Boolean(input.overrideSubTenantsUnlimited);
  const overrideCustomersUnlimited = Boolean(input.overrideCustomersUnlimited);

  const storageLimitGbOverride = overrideStorageUnlimited ? null : (input.storageLimitGbOverride ?? null);
  const maxSubTenantsOverride = overrideSubTenantsUnlimited ? null : (input.maxSubTenantsOverride ?? null);
  const maxCustomersOverride = overrideCustomersUnlimited ? null : (input.maxCustomersOverride ?? null);

  for (const [label, val] of [
    ["Storage override", storageLimitGbOverride],
    ["Max sub-tenants override", maxSubTenantsOverride],
    ["Max customers override", maxCustomersOverride],
  ] as const) {
    if (val !== null && (!Number.isInteger(val) || val < 0)) {
      return { ok: false, error: `${label} must be a non-negative integer.` };
    }
  }

  const overrideNotes = input.overrideNotes?.trim() ? input.overrideNotes.trim().slice(0, 500) : null;

  const updated = await getControlDb().$transaction(async (tx) => {
    const existing = await tx.tenantSubscription.findUnique({ where: { tenantId } });
    if (!existing) return null;

    const sub = await tx.tenantSubscription.update({
      where: { id: existing.id },
      data: {
        storageLimitGbOverride,
        overrideStorageUnlimited,
        maxSubTenantsOverride,
        overrideSubTenantsUnlimited,
        maxCustomersOverride,
        overrideCustomersUnlimited,
        overrideNotes,
      },
    });

    await recordAudit(tx, {
      ...ownerAudit(actor),
      tenantId,
      action: "subscription.override_updated",
      targetType: "tenant_subscription",
      targetId: sub.id,
      metadata: {
        storageLimitGbOverride,
        overrideStorageUnlimited,
        maxSubTenantsOverride,
        overrideSubTenantsUnlimited,
        maxCustomersOverride,
        overrideCustomersUnlimited,
      },
    });

    return sub;
  });

  if (!updated) return { ok: false, error: "Subscription was not found." };
  return { ok: true, message: "Custom quota overrides saved." };
}

/**
 * Description: Toggle auto-renewal on a tenant subscription.
 * Input: Audit actor, tenant UUID, and boolean autoRenew.
 * Output: Result object.
 * Use case: Tenant billing settings or Platform admin subscription controls.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function updateSubscriptionAutoRenew(
  actor: Pick<AuditEntry, "actorType" | "actorId">,
  tenantId: string,
  autoRenew: boolean,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  if (!UUID_PATTERN.test(tenantId)) return { ok: false, error: "Tenant was not found." };

  const updated = await getControlDb().$transaction(async (tx) => {
    const existing = await tx.tenantSubscription.findUnique({ where: { tenantId } });
    if (!existing) return null;

    const sub = await tx.tenantSubscription.update({
      where: { id: existing.id },
      data: { autoRenew },
    });

    await recordAudit(tx, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      tenantId,
      action: "subscription.auto_renew_updated",
      targetType: "tenant_subscription",
      targetId: sub.id,
      metadata: { autoRenew },
    });

    return sub;
  });

  if (!updated) return { ok: false, error: "Subscription was not found." };
  return { ok: true, message: `Auto-renewal ${autoRenew ? "enabled" : "disabled"}.` };
}
