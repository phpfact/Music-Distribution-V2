import "server-only";
import { randomUUID } from "node:crypto";
import type { CouponDiscountType, Prisma } from "@/generated/prisma/control/client";
import { recordAudit, type AuditEntry } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { consumeRateLimit } from "@/lib/rate-limit";
import { ownerAudit, type TenantActor as PlatformActor } from "@/lib/tenants/service/common";
import { UUID_PATTERN } from "@/lib/uuid";

export type CouponRecord = {
  id: string;
  code: string;
  description: string | null;
  discountType: CouponDiscountType;
  discountValue: number;
  currency: string | null;
  isActive: boolean;
  validFrom: string | null;
  validUntil: string | null;
  maxRedemptions: number | null;
  redemptionCount: number;
  perTenantLimit: number | null;
  minPlanAmountMinor: number | null;
  appliesToAllPlans: boolean;
  applicablePlanIds: string[];
  createdAt: string;
  updatedAt: string;
};

export type CouponRedemptionRecord = {
  id: string;
  couponId: string;
  couponCodeSnapshot: string;
  tenantId: string;
  tenantName: string;
  subscriptionId: string;
  invoiceId: string | null;
  discountTypeSnapshot: CouponDiscountType;
  discountValueSnapshot: number;
  originalAmountMinor: number;
  discountAppliedMinor: number;
  finalAmountMinor: number;
  currency: string;
  redeemedAt: string;
};

export type CouponCreateInput = {
  code: string;
  description?: string | null;
  discountType: CouponDiscountType;
  discountValue: number;
  currency?: string | null;
  isActive?: boolean;
  validFrom?: Date | string | null;
  validUntil?: Date | string | null;
  maxRedemptions?: number | null;
  perTenantLimit?: number | null;
  minPlanAmountMinor?: number | null;
  appliesToAllPlans?: boolean;
  applicablePlanIds?: string[];
};

export type CouponFieldErrors = Partial<Record<keyof CouponCreateInput, string>>;

export type CouponMutationResult =
  | { ok: true; coupon: CouponRecord; message: string }
  | { ok: false; reason: "validation" | "conflict" | "not_found" | "unavailable"; error: string; fieldErrors?: CouponFieldErrors };

export type CouponEvaluation =
  | {
      ok: true;
      couponId: string;
      code: string;
      discountType: CouponDiscountType;
      discountValue: number;
      originalAmountMinor: number;
      discountAppliedMinor: number;
      finalAmountMinor: number;
      currency: string;
    }
  | {
      ok: false;
      reason: "invalid" | "rate_limited" | "unavailable";
      error: string;
    };

const COUPON_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,63}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const GENERIC_COUPON_ERROR = "This coupon code is invalid, expired, or not eligible for this plan.";

/**
 * Description: Normalize a user-supplied coupon code to trimmed uppercase.
 * Input: Raw coupon string.
 * Output: Trimmed uppercase code string.
 * Use case: Coupon creation, validation, and redemption lookup.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function normalizeCouponCode(raw: string): string {
  return raw.trim().toUpperCase();
}

/**
 * Description: Compute clamped discount and final payable minor amount.
 * Input: Subtotal minor amount, discount type, and discount value.
 * Output: Clamped discountAppliedMinor and non-negative finalAmountMinor.
 * Use case: Coupon preview and atomic server-side redemption.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function calculateDiscountAmounts(
  subtotalMinor: number,
  discountType: CouponDiscountType,
  discountValue: number,
): { discountAppliedMinor: number; finalAmountMinor: number } {
  const safeSubtotal = Math.max(0, Math.trunc(subtotalMinor));
  const rawDiscount =
    discountType === "percentage"
      ? Math.floor((safeSubtotal * discountValue) / 100)
      : discountValue;
  const discountAppliedMinor = Math.min(Math.max(0, rawDiscount), safeSubtotal);
  const finalAmountMinor = safeSubtotal - discountAppliedMinor;
  return { discountAppliedMinor, finalAmountMinor };
}

function toCouponRecord(row: {
  id: string;
  code: string;
  description: string | null;
  discountType: CouponDiscountType;
  discountValue: number;
  currency: string | null;
  isActive: boolean;
  validFrom: Date | null;
  validUntil: Date | null;
  maxRedemptions: number | null;
  redemptionCount: number;
  perTenantLimit: number | null;
  minPlanAmountMinor: number | null;
  appliesToAllPlans: boolean;
  createdAt: Date;
  updatedAt: Date;
  applicablePlans: { planId: string }[];
}): CouponRecord {
  return {
    id: row.id,
    code: row.code,
    description: row.description,
    discountType: row.discountType,
    discountValue: row.discountValue,
    currency: row.currency,
    isActive: row.isActive,
    validFrom: row.validFrom ? row.validFrom.toISOString() : null,
    validUntil: row.validUntil ? row.validUntil.toISOString() : null,
    maxRedemptions: row.maxRedemptions,
    redemptionCount: row.redemptionCount,
    perTenantLimit: row.perTenantLimit,
    minPlanAmountMinor: row.minPlanAmountMinor,
    appliesToAllPlans: row.appliesToAllPlans,
    applicablePlanIds: row.applicablePlans.map((entry) => entry.planId),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function parseOptionalDate(raw: Date | string | null | undefined): Date | null | "invalid" {
  if (raw === null || raw === undefined || raw === "") return null;
  const date = raw instanceof Date ? raw : new Date(raw);
  return Number.isNaN(date.getTime()) ? "invalid" : date;
}

/**
 * Description: List all coupons with their applicable plan IDs for the platform console.
 * Input: None.
 * Output: Array of CouponRecord sorted newest first.
 * Use case: Platform Admin Console -> Coupons tab.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function listCoupons(): Promise<CouponRecord[]> {
  const rows = await getControlDb().coupon.findMany({
    include: { applicablePlans: { select: { planId: true } } },
    orderBy: [{ createdAt: "desc" }],
  });
  return rows.map(toCouponRecord);
}

/**
 * Description: List immutable coupon redemption logs, optionally filtered by coupon or tenant.
 * Input: Optional couponId or tenantId filter and limit.
 * Output: Array of CouponRedemptionRecord.
 * Use case: Platform Admin Console -> Coupons usage log & Tenant billing history.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function listCouponRedemptions(filter: {
  couponId?: string;
  tenantId?: string;
  limit?: number;
} = {}): Promise<CouponRedemptionRecord[]> {
  const where: Prisma.CouponRedemptionWhereInput = {};
  if (filter.couponId && UUID_PATTERN.test(filter.couponId)) where.couponId = filter.couponId;
  if (filter.tenantId && UUID_PATTERN.test(filter.tenantId)) where.tenantId = filter.tenantId;

  const rows = await getControlDb().couponRedemption.findMany({
    where,
    include: { tenant: { select: { name: true } } },
    orderBy: [{ redeemedAt: "desc" }],
    take: filter.limit ?? 100,
  });

  return rows.map((row) => ({
    id: row.id,
    couponId: row.couponId,
    couponCodeSnapshot: row.couponCodeSnapshot,
    tenantId: row.tenantId,
    tenantName: row.tenant.name,
    subscriptionId: row.subscriptionId,
    invoiceId: row.invoiceId,
    discountTypeSnapshot: row.discountTypeSnapshot,
    discountValueSnapshot: row.discountValueSnapshot,
    originalAmountMinor: row.originalAmountMinor,
    discountAppliedMinor: row.discountAppliedMinor,
    finalAmountMinor: row.finalAmountMinor,
    currency: row.currency,
    redeemedAt: row.redeemedAt.toISOString(),
  }));
}

/**
 * Description: Create a new coupon code with normalized uppercase code and eligibility rules.
 * Input: PlatformActor and CouponCreateInput.
 * Output: CouponMutationResult.
 * Use case: Platform Admin Console -> Coupons -> Create Coupon.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function createCoupon(
  actor: PlatformActor,
  input: CouponCreateInput,
): Promise<CouponMutationResult> {
  const fieldErrors: CouponFieldErrors = {};
  const code = normalizeCouponCode(input.code ?? "");
  if (!COUPON_CODE_PATTERN.test(code)) {
    fieldErrors.code = "Code must be 3–64 characters using A-Z, 0-9, hyphens, or underscores.";
  }

  const description = input.description?.trim() ? input.description.trim() : null;
  if (description && description.length > 500) {
    fieldErrors.description = "Description cannot exceed 500 characters.";
  }

  if (input.discountType !== "percentage" && input.discountType !== "fixed_amount") {
    fieldErrors.discountType = "Discount type must be percentage or fixed_amount.";
  }

  if (!Number.isInteger(input.discountValue) || input.discountValue <= 0) {
    fieldErrors.discountValue = "Discount value must be a positive integer.";
  } else if (input.discountType === "percentage" && input.discountValue > 100) {
    fieldErrors.discountValue = "Percentage discount cannot exceed 100%.";
  }

  const currency = input.currency?.trim() ? input.currency.trim().toUpperCase() : null;
  if (currency !== null && !CURRENCY_PATTERN.test(currency)) {
    fieldErrors.currency = "Currency must be a 3-letter ISO code (e.g. USD, INR).";
  }
  if (input.discountType === "percentage" && currency !== null) {
    fieldErrors.currency = "Currency restriction applies only to fixed-amount coupons.";
  }

  const validFrom = parseOptionalDate(input.validFrom);
  if (validFrom === "invalid") fieldErrors.validFrom = "Invalid valid-from date.";
  const validUntil = parseOptionalDate(input.validUntil);
  if (validUntil === "invalid") fieldErrors.validUntil = "Invalid valid-until date.";
  if (
    validFrom !== "invalid" &&
    validUntil !== "invalid" &&
    validFrom &&
    validUntil &&
    validUntil.getTime() < validFrom.getTime()
  ) {
    fieldErrors.validUntil = "Valid-until date must be on or after valid-from date.";
  }

  if (
    input.maxRedemptions !== null &&
    input.maxRedemptions !== undefined &&
    (!Number.isInteger(input.maxRedemptions) || input.maxRedemptions < 1)
  ) {
    fieldErrors.maxRedemptions = "Global redemption limit must be at least 1, or blank for unlimited.";
  }

  const perTenantLimit = input.perTenantLimit === undefined ? 1 : input.perTenantLimit;
  if (
    perTenantLimit !== null &&
    (!Number.isInteger(perTenantLimit) || perTenantLimit < 1)
  ) {
    fieldErrors.perTenantLimit = "Per-tenant limit must be at least 1, or blank for unlimited.";
  }

  if (
    input.minPlanAmountMinor !== null &&
    input.minPlanAmountMinor !== undefined &&
    (!Number.isInteger(input.minPlanAmountMinor) || input.minPlanAmountMinor < 0)
  ) {
    fieldErrors.minPlanAmountMinor = "Minimum plan amount must be 0 or greater.";
  }

  const appliesToAllPlans = input.appliesToAllPlans ?? true;
  const planIds = Array.from(new Set((input.applicablePlanIds ?? []).filter((id) => UUID_PATTERN.test(id))));
  if (!appliesToAllPlans && planIds.length === 0) {
    fieldErrors.applicablePlanIds = "Select at least one plan or enable Applies to all plans.";
  }

  if (Object.keys(fieldErrors).length > 0 || validFrom === "invalid" || validUntil === "invalid") {
    return { ok: false, reason: "validation", error: "Please check the highlighted coupon fields.", fieldErrors };
  }

  try {
    const outcome = await getControlDb().$transaction(async (tx) => {
      const existing = await tx.coupon.findUnique({ where: { code }, select: { id: true } });
      if (existing) return { conflict: true as const };

      if (!appliesToAllPlans) {
        const count = await tx.plan.count({ where: { id: { in: planIds } } });
        if (count !== planIds.length) {
          return { invalidPlans: true as const };
        }
      }

      const coupon = await tx.coupon.create({
        data: {
          id: randomUUID(),
          code,
          description,
          discountType: input.discountType,
          discountValue: input.discountValue,
          currency: input.discountType === "fixed_amount" ? currency : null,
          isActive: input.isActive ?? true,
          validFrom,
          validUntil,
          maxRedemptions: input.maxRedemptions ?? null,
          perTenantLimit,
          minPlanAmountMinor: input.minPlanAmountMinor ?? null,
          appliesToAllPlans,
          createdById: actor.ownerId,
          applicablePlans:
            !appliesToAllPlans && planIds.length > 0
              ? { createMany: { data: planIds.map((planId) => ({ planId })) } }
              : undefined,
        },
        include: { applicablePlans: { select: { planId: true } } },
      });

      await recordAudit(tx, {
        ...ownerAudit(actor),
        tenantId: null,
        action: "coupon.created",
        targetType: "coupon",
        targetId: coupon.id,
        metadata: {
          code: coupon.code,
          discountType: coupon.discountType,
          discountValue: coupon.discountValue,
          appliesToAllPlans: coupon.appliesToAllPlans,
        },
      });

      return { coupon };
    });

    if ("conflict" in outcome) {
      return {
        ok: false,
        reason: "conflict",
        error: "A coupon with this code already exists.",
        fieldErrors: { code: "This coupon code is already in use." },
      };
    }
    if ("invalidPlans" in outcome) {
      return {
        ok: false,
        reason: "validation",
        error: "One or more selected plans do not exist.",
        fieldErrors: { applicablePlanIds: "Selected plans must exist." },
      };
    }

    return { ok: true, coupon: toCouponRecord(outcome.coupon), message: `Coupon "${outcome.coupon.code}" created.` };
  } catch (error) {
    console.error("[subscriptions] createCoupon failed:", error);
    return { ok: false, reason: "unavailable", error: "Unable to create coupon right now." };
  }
}

/**
 * Description: Activate or deactivate an existing coupon code.
 * Input: PlatformActor, coupon UUID, and desired active boolean.
 * Output: CouponMutationResult.
 * Use case: Platform Admin Console -> Coupons -> Toggle Status.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function setCouponActive(
  actor: PlatformActor,
  couponId: string,
  isActive: boolean,
): Promise<CouponMutationResult> {
  if (!UUID_PATTERN.test(couponId)) {
    return { ok: false, reason: "not_found", error: "Coupon was not found." };
  }

  const updated = await getControlDb().$transaction(async (tx) => {
    const existing = await tx.coupon.findUnique({ where: { id: couponId } });
    if (!existing) return null;

    const coupon = await tx.coupon.update({
      where: { id: couponId },
      data: { isActive },
      include: { applicablePlans: { select: { planId: true } } },
    });

    await recordAudit(tx, {
      ...ownerAudit(actor),
      tenantId: null,
      action: isActive ? "coupon.activated" : "coupon.deactivated",
      targetType: "coupon",
      targetId: coupon.id,
      metadata: { code: coupon.code },
    });

    return coupon;
  });

  if (!updated) return { ok: false, reason: "not_found", error: "Coupon was not found." };
  return {
    ok: true,
    coupon: toCouponRecord(updated),
    message: `Coupon "${updated.code}" ${isActive ? "activated" : "deactivated"}.`,
  };
}

/**
 * Description: Evaluate coupon eligibility inside a transaction (with optional row lock)
 *   without leaking internal failure reasons to untrusted callers.
 * Input: Prisma TransactionClient, tenantId, plan summary, raw coupon code, and now Date.
 * Output: CouponEvaluation (with server-computed clamped discount) or generic refusal.
 * Use case: Shared by previewCouponForTenant and redeemCouponInTx.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
async function evaluateCouponInternal(
  tx: Prisma.TransactionClient,
  tenantId: string,
  plan: { id: string; priceMinor: number; currency: string },
  rawCode: string,
  now: Date,
  lockRow: boolean,
): Promise<CouponEvaluation> {
  const code = normalizeCouponCode(rawCode);
  if (!COUPON_CODE_PATTERN.test(code)) {
    return { ok: false, reason: "invalid", error: GENERIC_COUPON_ERROR };
  }

  if (lockRow) {
    await tx.$queryRaw`SELECT "id" FROM "coupons" WHERE "code" = ${code} FOR UPDATE`;
  }

  const coupon = await tx.coupon.findUnique({
    where: { code },
    include: { applicablePlans: { select: { planId: true } } },
  });

  if (!coupon || !coupon.isActive) {
    return { ok: false, reason: "invalid", error: GENERIC_COUPON_ERROR };
  }
  if (coupon.validFrom && now.getTime() < coupon.validFrom.getTime()) {
    return { ok: false, reason: "invalid", error: GENERIC_COUPON_ERROR };
  }
  if (coupon.validUntil && now.getTime() > coupon.validUntil.getTime()) {
    return { ok: false, reason: "invalid", error: GENERIC_COUPON_ERROR };
  }
  if (coupon.maxRedemptions !== null && coupon.redemptionCount >= coupon.maxRedemptions) {
    return { ok: false, reason: "invalid", error: GENERIC_COUPON_ERROR };
  }

  if (coupon.perTenantLimit !== null) {
    const tenantRedemptions = await tx.couponRedemption.count({
      where: { couponId: coupon.id, tenantId },
    });
    if (tenantRedemptions >= coupon.perTenantLimit) {
      return { ok: false, reason: "invalid", error: GENERIC_COUPON_ERROR };
    }
  }

  if (coupon.minPlanAmountMinor !== null && plan.priceMinor < coupon.minPlanAmountMinor) {
    return { ok: false, reason: "invalid", error: GENERIC_COUPON_ERROR };
  }

  if (
    coupon.discountType === "fixed_amount" &&
    coupon.currency !== null &&
    coupon.currency !== plan.currency
  ) {
    return { ok: false, reason: "invalid", error: GENERIC_COUPON_ERROR };
  }

  if (
    !coupon.appliesToAllPlans &&
    !coupon.applicablePlans.some((entry) => entry.planId === plan.id)
  ) {
    return { ok: false, reason: "invalid", error: GENERIC_COUPON_ERROR };
  }

  const { discountAppliedMinor, finalAmountMinor } = calculateDiscountAmounts(
    plan.priceMinor,
    coupon.discountType,
    coupon.discountValue,
  );

  return {
    ok: true,
    couponId: coupon.id,
    code: coupon.code,
    discountType: coupon.discountType,
    discountValue: coupon.discountValue,
    originalAmountMinor: plan.priceMinor,
    discountAppliedMinor,
    finalAmountMinor,
    currency: plan.currency,
  };
}

/**
 * Description: Rate-limited server-side coupon preview for a tenant selecting a plan.
 * Input: Tenant UUID, target plan UUID, and raw coupon code.
 * Output: CouponEvaluation with discount breakdown or generic rejection.
 * Use case: Tenant Subscription & Usage view interactive coupon input.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function previewCouponForTenant(
  tenantId: string,
  planId: string,
  rawCode: string,
): Promise<CouponEvaluation> {
  if (!UUID_PATTERN.test(tenantId) || !UUID_PATTERN.test(planId)) {
    return { ok: false, reason: "invalid", error: GENERIC_COUPON_ERROR };
  }

  // Rate-limit coupon validation per tenant to prevent brute-force code guessing.
  const limitOutcome = await consumeRateLimit({
    key: `coupon-validate:${tenantId}`,
    limit: 20,
    windowSeconds: 60,
  });
  if (limitOutcome === "limited") {
    return {
      ok: false,
      reason: "rate_limited",
      error: "Too many coupon validation attempts. Please wait a minute and try again.",
    };
  }
  if (limitOutcome === "unavailable") {
    return {
      ok: false,
      reason: "unavailable",
      error: "Coupon validation is temporarily unavailable. Please try again.",
    };
  }

  const db = getControlDb();
  const plan = await db.plan.findUnique({
    where: { id: planId },
    select: { id: true, status: true, priceMinor: true, currency: true },
  });
  if (!plan || plan.status !== "active") {
    return { ok: false, reason: "invalid", error: GENERIC_COUPON_ERROR };
  }

  return db.$transaction((tx) =>
    evaluateCouponInternal(tx, tenantId, plan, rawCode, new Date(), false),
  );
}

/**
 * Description: Atomically lock, validate, increment, and record a coupon redemption
 *   inside an active subscription transaction.
 * Input: Control-plane TransactionClient, tenantId, plan, subscriptionId, invoiceId,
 *   rawCode, audit actor info, and current UTC timestamp.
 * Output: CouponEvaluation (ok with applied amounts, or invalid).
 * Use case: Subscription assignment, upgrade, renewal, and reactivation with coupon.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function lockAndApplyCouponInTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantId: string;
    plan: { id: string; priceMinor: number; currency: string };
    rawCode: string;
    now: Date;
  },
): Promise<CouponEvaluation> {
  const evaluation = await evaluateCouponInternal(
    tx,
    params.tenantId,
    params.plan,
    params.rawCode,
    params.now,
    true,
  );
  if (!evaluation.ok) return evaluation;

  await tx.coupon.update({
    where: { id: evaluation.couponId },
    data: { redemptionCount: { increment: 1 } },
  });

  return evaluation;
}

/**
 * Description: Insert the immutable CouponRedemption record and audit log after
 *   the SubscriptionInvoice row has been created in the same transaction.
 * Input: Control-plane TransactionClient, tenantId, subscriptionId, invoiceId,
 *   CouponEvaluation (ok), actor info, and now Date.
 * Output: Nothing.
 * Use case: changeTenantSubscription after creating SubscriptionInvoice.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function recordCouponRedemptionInTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantId: string;
    subscriptionId: string;
    invoiceId: string;
    evaluation: Extract<CouponEvaluation, { ok: true }>;
    actor: Pick<AuditEntry, "actorType" | "actorId">;
    now: Date;
  },
): Promise<void> {
  const { evaluation } = params;

  await tx.couponRedemption.create({
    data: {
      id: randomUUID(),
      couponId: evaluation.couponId,
      tenantId: params.tenantId,
      subscriptionId: params.subscriptionId,
      invoiceId: params.invoiceId,
      couponCodeSnapshot: evaluation.code,
      discountTypeSnapshot: evaluation.discountType,
      discountValueSnapshot: evaluation.discountValue,
      originalAmountMinor: evaluation.originalAmountMinor,
      discountAppliedMinor: evaluation.discountAppliedMinor,
      finalAmountMinor: evaluation.finalAmountMinor,
      currency: evaluation.currency,
      redeemedAt: params.now,
    },
  });

  await recordAudit(tx, {
    actorType: params.actor.actorType,
    actorId: params.actor.actorId,
    tenantId: params.tenantId,
    action: "coupon.redeemed",
    targetType: "coupon",
    targetId: evaluation.couponId,
    metadata: {
      code: evaluation.code,
      subscriptionId: params.subscriptionId,
      invoiceId: params.invoiceId,
      originalAmountMinor: evaluation.originalAmountMinor,
      discountAppliedMinor: evaluation.discountAppliedMinor,
      finalAmountMinor: evaluation.finalAmountMinor,
      currency: evaluation.currency,
    },
  });
}
