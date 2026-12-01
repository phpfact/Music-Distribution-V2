import "server-only";
import { randomUUID } from "node:crypto";
import type { BillingIntervalUnit, PlanStatus, Prisma } from "@/generated/prisma/control/client";
import { recordAudit } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { ownerAudit, type TenantActor as PlatformActor } from "@/lib/tenants/service/common";
import { UUID_PATTERN } from "@/lib/uuid";

export type PlanRecord = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  status: PlanStatus;
  isDefault: boolean;
  priceMinor: number;
  currency: string;
  intervalUnit: BillingIntervalUnit;
  intervalCount: number;
  trialDays: number;
  storageLimitGb: number | null;
  maxSubTenants: number | null;
  maxCustomers: number | null;
  subscriberCount: number;
  createdAt: string;
  updatedAt: string;
};

export type PlanInput = {
  code: string;
  name: string;
  description?: string | null;
  priceMinor: number;
  currency: string;
  intervalUnit: BillingIntervalUnit;
  intervalCount: number;
  trialDays?: number;
  storageLimitGb?: number | null;
  maxSubTenants?: number | null;
  maxCustomers?: number | null;
  isDefault?: boolean;
};

export type PlanFieldErrors = Partial<Record<keyof PlanInput, string>>;

export type PlanMutationResult =
  | { ok: true; plan: PlanRecord; message: string }
  | { ok: false; reason: "validation" | "conflict" | "not_found" | "unavailable"; error: string; fieldErrors?: PlanFieldErrors };

const PLAN_CODE_PATTERN = /^[a-z0-9][a-z0-9_-]{1,49}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}

function toPlanRecord(
  row: {
    id: string;
    code: string;
    name: string;
    description: string | null;
    status: PlanStatus;
    isDefault: boolean;
    priceMinor: number;
    currency: string;
    intervalUnit: BillingIntervalUnit;
    intervalCount: number;
    trialDays: number;
    storageLimitGb: number | null;
    maxSubTenants: number | null;
    maxCustomers: number | null;
    createdAt: Date;
    updatedAt: Date;
    _count?: { subscriptions: number };
  },
): PlanRecord {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    status: row.status,
    isDefault: row.isDefault,
    priceMinor: row.priceMinor,
    currency: row.currency,
    intervalUnit: row.intervalUnit,
    intervalCount: row.intervalCount,
    trialDays: row.trialDays,
    storageLimitGb: row.storageLimitGb,
    maxSubTenants: row.maxSubTenants,
    maxCustomers: row.maxCustomers,
    subscriberCount: row._count?.subscriptions ?? 0,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function validateOptionalQuota(
  value: number | null | undefined,
  label: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (!Number.isInteger(value) || value < 0 || value > 1_000_000) {
    return { ok: false, error: `${label} must be a whole number 0 or greater, or leave blank for unlimited.` };
  }
  return { ok: true, value };
}

function validatePlanInput(
  input: PlanInput,
  requireCode: boolean,
): { ok: true; data: Omit<PlanInput, "isDefault"> & { description: string | null; trialDays: number; storageLimitGb: number | null; maxSubTenants: number | null; maxCustomers: number | null } } | { ok: false; fieldErrors: PlanFieldErrors } {
  const fieldErrors: PlanFieldErrors = {};

  const code = input.code.trim().toLowerCase();
  if (requireCode && !PLAN_CODE_PATTERN.test(code)) {
    fieldErrors.code = "Code must be 2–50 lowercase letters, digits, hyphens, or underscores.";
  }

  const name = input.name.trim();
  if (name.length < 2 || name.length > 100) {
    fieldErrors.name = "Plan name must be 2 to 100 characters.";
  }

  const description = input.description?.trim() ? input.description.trim() : null;
  if (description && description.length > 500) {
    fieldErrors.description = "Description cannot exceed 500 characters.";
  }

  if (!Number.isInteger(input.priceMinor) || input.priceMinor < 0 || input.priceMinor > 1_000_000_000) {
    fieldErrors.priceMinor = "Price must be a non-negative integer in minor currency units (e.g. cents).";
  }

  const currency = input.currency.trim().toUpperCase();
  if (!CURRENCY_PATTERN.test(currency)) {
    fieldErrors.currency = "Currency must be a 3-letter ISO code (e.g. USD, INR).";
  }

  if (input.intervalUnit !== "day" && input.intervalUnit !== "month" && input.intervalUnit !== "year") {
    fieldErrors.intervalUnit = "Interval unit must be day, month, or year.";
  }

  if (!Number.isInteger(input.intervalCount) || input.intervalCount < 1 || input.intervalCount > 3650) {
    fieldErrors.intervalCount = "Interval count must be a positive integer (1 to 3650).";
  }

  const trialDays = input.trialDays ?? 0;
  if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > 365) {
    fieldErrors.trialDays = "Trial days must be a whole number from 0 to 365.";
  }

  const storage = validateOptionalQuota(input.storageLimitGb, "Storage limit (GB)");
  if (!storage.ok) fieldErrors.storageLimitGb = storage.error;

  const subTenants = validateOptionalQuota(input.maxSubTenants, "Max sub-tenants");
  if (!subTenants.ok) fieldErrors.maxSubTenants = subTenants.error;

  const customers = validateOptionalQuota(input.maxCustomers, "Max customers");
  if (!customers.ok) fieldErrors.maxCustomers = customers.error;

  if (Object.keys(fieldErrors).length > 0 || !storage.ok || !subTenants.ok || !customers.ok) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    data: {
      code,
      name,
      description,
      priceMinor: input.priceMinor,
      currency,
      intervalUnit: input.intervalUnit,
      intervalCount: input.intervalCount,
      trialDays,
      storageLimitGb: storage.value,
      maxSubTenants: subTenants.value,
      maxCustomers: customers.value,
    },
  };
}

/**
 * Description: List all subscription plans ordered with default first, then active, then price.
 * Input: Optional status filter ("active" | "archived" | "all").
 * Output: Array of PlanRecord with subscriber counts.
 * Use case: Platform Plans console and Tenant upgrade/downgrade plan picker.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function listPlans(status: PlanStatus | "all" = "all"): Promise<PlanRecord[]> {
  const where: Prisma.PlanWhereInput = status === "all" ? {} : { status };
  const rows = await getControlDb().plan.findMany({
    where,
    include: { _count: { select: { subscriptions: true } } },
    orderBy: [{ isDefault: "desc" }, { status: "asc" }, { priceMinor: "asc" }, { createdAt: "asc" }],
  });
  return rows.map(toPlanRecord);
}

/**
 * Description: Fetch a single plan by UUID.
 * Input: Plan UUID.
 * Output: PlanRecord or null if missing/invalid UUID.
 * Use case: Plan editing and subscription assignment validation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function getPlanById(planId: string): Promise<PlanRecord | null> {
  if (!UUID_PATTERN.test(planId)) return null;
  const row = await getControlDb().plan.findUnique({
    where: { id: planId },
    include: { _count: { select: { subscriptions: true } } },
  });
  return row ? toPlanRecord(row) : null;
}

/**
 * Description: Create a new subscription plan (and optionally mark it default).
 * Input: PlatformActor and PlanInput.
 * Output: PlanMutationResult with created PlanRecord or field errors.
 * Use case: Platform Admin Console -> Plans -> Create Plan.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function createPlan(actor: PlatformActor, input: PlanInput): Promise<PlanMutationResult> {
  const parsed = validatePlanInput(input, true);
  if (!parsed.ok) {
    return { ok: false, reason: "validation", error: "Please check the highlighted plan fields.", fieldErrors: parsed.fieldErrors };
  }

  try {
    const created = await getControlDb().$transaction(async (tx) => {
      const existing = await tx.plan.findUnique({ where: { code: parsed.data.code }, select: { id: true } });
      if (existing) {
        return { conflict: true as const };
      }

      if (input.isDefault) {
        await tx.plan.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      }

      const plan = await tx.plan.create({
        data: {
          id: randomUUID(),
          code: parsed.data.code,
          name: parsed.data.name,
          description: parsed.data.description,
          status: "active",
          isDefault: Boolean(input.isDefault),
          priceMinor: parsed.data.priceMinor,
          currency: parsed.data.currency,
          intervalUnit: parsed.data.intervalUnit,
          intervalCount: parsed.data.intervalCount,
          trialDays: parsed.data.trialDays,
          storageLimitGb: parsed.data.storageLimitGb,
          maxSubTenants: parsed.data.maxSubTenants,
          maxCustomers: parsed.data.maxCustomers,
        },
        include: { _count: { select: { subscriptions: true } } },
      });

      await recordAudit(tx, {
        ...ownerAudit(actor),
        tenantId: null,
        action: "plan.created",
        targetType: "plan",
        targetId: plan.id,
        metadata: {
          code: plan.code,
          currency: plan.currency,
          priceMinor: plan.priceMinor,
          intervalUnit: plan.intervalUnit,
          intervalCount: plan.intervalCount,
          isDefault: plan.isDefault,
        },
      });

      return { conflict: false as const, plan };
    });

    if (created.conflict) {
      return {
        ok: false,
        reason: "conflict",
        error: "A plan with this code already exists.",
        fieldErrors: { code: "This plan code is already in use." },
      };
    }

    return { ok: true, plan: toPlanRecord(created.plan), message: `Plan "${created.plan.name}" created.` };
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        reason: "conflict",
        error: "A plan with this code already exists.",
        fieldErrors: { code: "This plan code is already in use." },
      };
    }
    console.error("[subscriptions] createPlan failed:", error);
    return { ok: false, reason: "unavailable", error: "Unable to create plan right now." };
  }
}

/**
 * Description: Update a plan template without mutating existing tenant subscription snapshots.
 * Input: PlatformActor, plan UUID, and updated PlanInput (code is immutable after creation).
 * Output: PlanMutationResult.
 * Use case: Platform Admin Console -> Plans -> Edit Plan.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function updatePlan(
  actor: PlatformActor,
  planId: string,
  input: Omit<PlanInput, "code"> & { code?: string },
): Promise<PlanMutationResult> {
  if (!UUID_PATTERN.test(planId)) {
    return { ok: false, reason: "not_found", error: "Plan was not found." };
  }

  const parsed = validatePlanInput({ ...input, code: input.code ?? "placeholder" }, false);
  if (!parsed.ok) {
    return { ok: false, reason: "validation", error: "Please check the highlighted plan fields.", fieldErrors: parsed.fieldErrors };
  }

  try {
    const updated = await getControlDb().$transaction(async (tx) => {
      const existing = await tx.plan.findUnique({ where: { id: planId } });
      if (!existing) return { notFound: true as const };

      if (input.isDefault && existing.status === "archived") {
        return { archivedDefaultError: true as const };
      }

      if (input.isDefault && !existing.isDefault) {
        await tx.plan.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      }

      const plan = await tx.plan.update({
        where: { id: planId },
        data: {
          name: parsed.data.name,
          description: parsed.data.description,
          priceMinor: parsed.data.priceMinor,
          currency: parsed.data.currency,
          intervalUnit: parsed.data.intervalUnit,
          intervalCount: parsed.data.intervalCount,
          trialDays: parsed.data.trialDays,
          storageLimitGb: parsed.data.storageLimitGb,
          maxSubTenants: parsed.data.maxSubTenants,
          maxCustomers: parsed.data.maxCustomers,
          ...(input.isDefault !== undefined ? { isDefault: Boolean(input.isDefault) } : {}),
        },
        include: { _count: { select: { subscriptions: true } } },
      });

      await recordAudit(tx, {
        ...ownerAudit(actor),
        tenantId: null,
        action: "plan.updated",
        targetType: "plan",
        targetId: plan.id,
        metadata: {
          code: plan.code,
          priceMinor: plan.priceMinor,
          currency: plan.currency,
          intervalUnit: plan.intervalUnit,
          intervalCount: plan.intervalCount,
        },
      });

      return { notFound: false as const, plan };
    });

    if ("notFound" in updated && updated.notFound) {
      return { ok: false, reason: "not_found", error: "Plan was not found." };
    }
    if ("archivedDefaultError" in updated) {
      return { ok: false, reason: "validation", error: "An archived plan cannot be set as the default plan." };
    }

    return { ok: true, plan: toPlanRecord(updated.plan), message: `Plan "${updated.plan.name}" updated.` };
  } catch (error) {
    console.error("[subscriptions] updatePlan failed:", error);
    return { ok: false, reason: "unavailable", error: "Unable to update plan right now." };
  }
}

/**
 * Description: Archive a non-default plan so it cannot be assigned to new subscribers.
 * Input: PlatformActor and plan UUID.
 * Output: PlanMutationResult.
 * Use case: Platform Admin Console -> Plans -> Archive.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function archivePlan(actor: PlatformActor, planId: string): Promise<PlanMutationResult> {
  if (!UUID_PATTERN.test(planId)) {
    return { ok: false, reason: "not_found", error: "Plan was not found." };
  }

  const result = await getControlDb().$transaction(async (tx) => {
    const existing = await tx.plan.findUnique({ where: { id: planId } });
    if (!existing) return { status: "not_found" as const };
    if (existing.isDefault) return { status: "is_default" as const };

    const plan = await tx.plan.update({
      where: { id: planId },
      data: { status: "archived" },
      include: { _count: { select: { subscriptions: true } } },
    });

    await recordAudit(tx, {
      ...ownerAudit(actor),
      tenantId: null,
      action: "plan.archived",
      targetType: "plan",
      targetId: plan.id,
      metadata: { code: plan.code },
    });

    return { status: "ok" as const, plan };
  });

  if (result.status === "not_found") return { ok: false, reason: "not_found", error: "Plan was not found." };
  if (result.status === "is_default") {
    return { ok: false, reason: "validation", error: "Set another active plan as default before archiving this plan." };
  }
  return { ok: true, plan: toPlanRecord(result.plan), message: `Plan "${result.plan.name}" archived.` };
}

/**
 * Description: Restore an archived plan back to active status.
 * Input: PlatformActor and plan UUID.
 * Output: PlanMutationResult.
 * Use case: Platform Admin Console -> Plans -> Restore.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function restorePlan(actor: PlatformActor, planId: string): Promise<PlanMutationResult> {
  if (!UUID_PATTERN.test(planId)) {
    return { ok: false, reason: "not_found", error: "Plan was not found." };
  }

  const result = await getControlDb().$transaction(async (tx) => {
    const existing = await tx.plan.findUnique({ where: { id: planId } });
    if (!existing) return null;

    const plan = await tx.plan.update({
      where: { id: planId },
      data: { status: "active" },
      include: { _count: { select: { subscriptions: true } } },
    });

    await recordAudit(tx, {
      ...ownerAudit(actor),
      tenantId: null,
      action: "plan.restored",
      targetType: "plan",
      targetId: plan.id,
      metadata: { code: plan.code },
    });

    return plan;
  });

  if (!result) return { ok: false, reason: "not_found", error: "Plan was not found." };
  return { ok: true, plan: toPlanRecord(result), message: `Plan "${result.name}" restored.` };
}

/**
 * Description: Set an active plan as the platform's single default plan for new tenants.
 * Input: PlatformActor and plan UUID.
 * Output: PlanMutationResult.
 * Use case: Platform Admin Console -> Plans -> Set as Default.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export async function setDefaultPlan(actor: PlatformActor, planId: string): Promise<PlanMutationResult> {
  if (!UUID_PATTERN.test(planId)) {
    return { ok: false, reason: "not_found", error: "Plan was not found." };
  }

  const result = await getControlDb().$transaction(async (tx) => {
    const existing = await tx.plan.findUnique({ where: { id: planId } });
    if (!existing) return { status: "not_found" as const };
    if (existing.status === "archived") return { status: "archived" as const };

    await tx.plan.updateMany({ where: { isDefault: true, id: { not: planId } }, data: { isDefault: false } });
    const plan = await tx.plan.update({
      where: { id: planId },
      data: { isDefault: true },
      include: { _count: { select: { subscriptions: true } } },
    });

    await recordAudit(tx, {
      ...ownerAudit(actor),
      tenantId: null,
      action: "plan.default_changed",
      targetType: "plan",
      targetId: plan.id,
      metadata: { code: plan.code },
    });

    return { status: "ok" as const, plan };
  });

  if (result.status === "not_found") return { ok: false, reason: "not_found", error: "Plan was not found." };
  if (result.status === "archived") return { ok: false, reason: "validation", error: "Archived plans cannot be set as default." };
  return { ok: true, plan: toPlanRecord(result.plan), message: `"${result.plan.name}" is now the default plan.` };
}
