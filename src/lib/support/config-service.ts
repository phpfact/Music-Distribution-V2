import "server-only";
/**
 * Dynamic Support Configuration Service (Categories, Dropdown Fields, Options,
 * Custom Fields, and Attachment Policy) with strict scope/tenant isolation and
 * Redis caching + immediate cache invalidation (.vibe/memory/support-tickets.md).
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/control/client";
import { recordAudit, type AuditEntry } from "@/lib/audit";
import { getControlDb, type ControlDb } from "@/lib/db/control";
import { getRedis } from "@/lib/redis";
import { isUuid } from "@/lib/uuid";
import {
  ALLOWED_FILE_EXTENSION_CATALOG,
  ALLOWED_IMAGE_MIME_CATALOG,
  validateCategoryInput,
  validateFieldOptionInput,
  validateFormFieldInput,
  validateSupportSettingsInput,
  type ActiveSupportFormConfig,
  type OptionColorTone,
  type SupportConfigScopeValue,
  type SupportFieldTypeValue,
  type SupportParticipantTypeValue,
  type SupportSettingsDTO,
} from "./rules";

const CONFIG_CACHE_TTL_SECONDS = 300;
const SEED_LOCK_NAMESPACE      = "support_config_seed";

function configCacheKey(scope: SupportConfigScopeValue, tenantId: string | null): string {
  return scope === "platform" ? "support:config:platform" : `support:config:tenant:${tenantId}`;
}

export type SupportConfigActor = Pick<AuditEntry, "actorType" | "actorId" | "ipAddress"> & {
  participantType: SupportParticipantTypeValue;
};

export type SupportCategoryAdminView = {
  id: string;
  scope: SupportConfigScopeValue;
  tenantId: string | null;
  name: string;
  slug: string;
  description: string | null;
  isActive: boolean;
  displayOrder: number;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
};

export type SupportOptionAdminView = {
  id: string;
  fieldId: string;
  label: string;
  value: string;
  colorTone: string | null;
  isDefault: boolean;
  isActive: boolean;
  displayOrder: number;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
};

export type SupportFieldAdminView = {
  id: string;
  scope: SupportConfigScopeValue;
  tenantId: string | null;
  fieldKey: string;
  label: string;
  fieldType: SupportFieldTypeValue;
  isSystem: boolean;
  isRequired: boolean;
  isActive: boolean;
  displayOrder: number;
  helpText: string | null;
  usageCount: number;
  options: SupportOptionAdminView[];
  createdAt: string;
  updatedAt: string;
};

const DEFAULT_CATEGORIES = [
  { name: "Wallet Balance", slug: "wallet-balance", description: "Questions or discrepancies regarding wallet credits and balances.", order: 10 },
  { name: "Payout", slug: "payout", description: "Withdrawal requests, payout schedules, bank settlements, and tax details.", order: 20 },
  { name: "Bug / Technical Issue", slug: "bug-technical-issue", description: "Software defects, API failures, upload problems, or system errors.", order: 30 },
  { name: "General Question", slug: "general-question", description: "General inquiries about account usage or onboarding.", order: 40 },
  { name: "Suggestion", slug: "suggestion", description: "Product feedback, workflow ideas, and enhancement requests.", order: 50 },
] as const;

const DEFAULT_FIELDS = [
  {
    fieldKey: "priority",
    label: "Ticket Priority",
    fieldType: "dropdown" as const,
    isRequired: true,
    order: 10,
    helpText: "Select the urgency level for this support ticket.",
    options: [
      { label: "Low", value: "low", tone: "neutral", isDefault: false, order: 10 },
      { label: "Medium", value: "medium", tone: "info", isDefault: true, order: 20 },
      { label: "High", value: "high", tone: "warning", isDefault: false, order: 30 },
      { label: "Urgent", value: "urgent", tone: "danger", isDefault: false, order: 40 },
    ],
  },
  {
    fieldKey: "ticket_type",
    label: "Ticket Type",
    fieldType: "dropdown" as const,
    isRequired: true,
    order: 20,
    helpText: "Choose the type of support request.",
    options: [
      { label: "Question", value: "question", tone: "neutral", isDefault: true, order: 10 },
      { label: "Technical Issue", value: "technical-issue", tone: "warning", isDefault: false, order: 20 },
      { label: "Account Issue", value: "account-issue", tone: "info", isDefault: false, order: 30 },
      { label: "Payment Issue", value: "payment-issue", tone: "danger", isDefault: false, order: 40 },
      { label: "Feature Request", value: "feature-request", tone: "success", isDefault: false, order: 50 },
    ],
  },
  {
    fieldKey: "department",
    label: "Support Department",
    fieldType: "dropdown" as const,
    isRequired: false,
    order: 30,
    helpText: "Route this request to the relevant support team.",
    options: [
      { label: "Technical Support", value: "technical-support", tone: "info", isDefault: false, order: 10 },
      { label: "Payment Support", value: "payment-support", tone: "warning", isDefault: false, order: 20 },
      { label: "Account Support", value: "account-support", tone: "neutral", isDefault: false, order: 30 },
      { label: "General Support", value: "general-support", tone: "neutral", isDefault: true, order: 40 },
    ],
  },
] as const;

function normalizeScopeTarget(
  scope: SupportConfigScopeValue,
  tenantId: string | null | undefined,
): { scope: SupportConfigScopeValue; tenantId: string | null } {
  if (scope === "platform") return { scope: "platform", tenantId: null };
  if (!tenantId || !isUuid(tenantId)) {
    throw new Error("A valid tenant ID is required for tenant-scoped support configuration.");
  }
  return { scope: "tenant", tenantId };
}

function whereScope(scope: SupportConfigScopeValue, tenantId: string | null) {
  return scope === "platform"
    ? { scope: "platform" as const, tenantId: null }
    : { scope: "tenant" as const, tenantId: tenantId as string };
}

/**
 * Description: Immediately evict cached active Support Form Configuration in Redis after any change.
 * Input: Config scope (`platform` | `tenant`) and tenantId (null for platform).
 * Output: Nothing.
 * Use case: Called immediately after every category, field, option, or setting mutation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function invalidateSupportConfigCache(
  scope: SupportConfigScopeValue,
  tenantId: string | null,
): Promise<void> {
  try {
    const redis = await getRedis();
    await redis.del(configCacheKey(scope, tenantId));
  } catch {
    // Non-fatal: cache TTL will also expire cleanly.
  }
}

/**
 * Description: Ensure starter support settings, categories, and system dropdown fields exist for a scope/tenant.
 * Input: Config scope, tenantId, and optional Prisma transaction client.
 * Output: Nothing (idempotent and concurrency-safe via PostgreSQL advisory lock).
 * Use case: Tenant creation, lazy backfill, and clean test provisioning.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function ensureSupportConfigSeeded(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null = null,
  txClient?: Prisma.TransactionClient,
): Promise<void> {
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const run = async (tx: Prisma.TransactionClient | ControlDb) => {
    const lockScope = `${SEED_LOCK_NAMESPACE}:${scope}:${tenantId ?? "platform"}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockScope}))`;

    const scopeWhere = whereScope(scope, tenantId);
    const existingSettings = await tx.supportSetting.findFirst({
      where: scopeWhere,
      select: { id: true },
    });
    if (!existingSettings) {
      await tx.supportSetting.create({
        data: {
          id: randomUUID(),
          scope,
          tenantId,
          allowedImageMimeTypes: [...ALLOWED_IMAGE_MIME_CATALOG],
          allowedFileExtensions: [...ALLOWED_FILE_EXTENSION_CATALOG],
          maxAttachmentSizeBytes: 10 * 1024 * 1024,
          maxAttachmentsPerMessage: 5,
        },
      });
    }

    const existingCatCount = await tx.supportCategory.count({ where: scopeWhere });
    if (existingCatCount === 0) {
      await tx.supportCategory.createMany({
        data: DEFAULT_CATEGORIES.map((cat) => ({
          id: randomUUID(),
          scope,
          tenantId,
          name: cat.name,
          slug: cat.slug,
          description: cat.description,
          isActive: true,
          displayOrder: cat.order,
        })),
        skipDuplicates: true,
      });
    }

    const existingFields = await tx.supportFormField.findMany({
      where: scopeWhere,
      select: { fieldKey: true },
    });
    const presentKeys = new Set(existingFields.map((f) => f.fieldKey.toLowerCase()));

    for (const def of DEFAULT_FIELDS) {
      if (presentKeys.has(def.fieldKey)) continue;
      const fieldId = randomUUID();
      await tx.supportFormField.create({
        data: {
          id: fieldId,
          scope,
          tenantId,
          fieldKey: def.fieldKey,
          label: def.label,
          fieldType: def.fieldType,
          isSystem: true,
          isRequired: def.isRequired,
          isActive: true,
          displayOrder: def.order,
          helpText: def.helpText,
        },
      });
      await tx.supportFieldOption.createMany({
        data: def.options.map((opt) => ({
          id: randomUUID(),
          fieldId,
          label: opt.label,
          value: opt.value,
          colorTone: opt.tone,
          isDefault: opt.isDefault,
          isActive: true,
          displayOrder: opt.order,
        })),
        skipDuplicates: true,
      });
    }
  };

  if (txClient) {
    await run(txClient);
    return;
  }
  await getControlDb().$transaction(async (tx) => {
    await run(tx);
  });
}

function parseSettingsRecord(row: {
  allowedImageMimeTypes: unknown;
  allowedFileExtensions: unknown;
  maxAttachmentSizeBytes: number;
  maxAttachmentsPerMessage: number;
} | null): SupportSettingsDTO {
  const images = Array.isArray(row?.allowedImageMimeTypes)
    ? row.allowedImageMimeTypes.filter((v): v is string => typeof v === "string")
    : [...ALLOWED_IMAGE_MIME_CATALOG];
  const exts = Array.isArray(row?.allowedFileExtensions)
    ? row.allowedFileExtensions.filter((v): v is string => typeof v === "string")
    : [...ALLOWED_FILE_EXTENSION_CATALOG];
  return {
    allowedImageMimeTypes: images,
    allowedFileExtensions: exts,
    maxAttachmentSizeBytes: row?.maxAttachmentSizeBytes ?? 10 * 1024 * 1024,
    maxAttachmentsPerMessage: row?.maxAttachmentsPerMessage ?? 5,
  };
}

/**
 * Description: Load active Support Form Configuration for ticket creation (with Redis cache).
 * Input: Config scope (`platform` for Tenant Admin tickets, `tenant` for Tenant internal/customer tickets) and tenantId.
 * Output: ActiveSupportFormConfig containing only active categories, active fields, active options, and attachment rules.
 * Use case: Dynamic Ticket Creation UI and backend submission validation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function getActiveSupportFormConfig(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null = null,
): Promise<ActiveSupportFormConfig> {
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const key = configCacheKey(scope, tenantId);

  try {
    const redis  = await getRedis();
    const cached = await redis.get(key);
    if (cached) {
      return JSON.parse(cached) as ActiveSupportFormConfig;
    }
  } catch {
    // Fall back directly to PostgreSQL when Redis is unavailable.
  }

  await ensureSupportConfigSeeded(scope, tenantId);
  const db         = getControlDb();
  const scopeWhere = whereScope(scope, tenantId);

  const [settingsRow, categories, fields] = await Promise.all([
    db.supportSetting.findFirst({ where: scopeWhere }),
    db.supportCategory.findMany({
      where: { ...scopeWhere, isActive: true },
      orderBy: [{ displayOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, slug: true, description: true, displayOrder: true },
    }),
    db.supportFormField.findMany({
      where: { ...scopeWhere, isActive: true },
      orderBy: [{ displayOrder: "asc" }, { label: "asc" }],
      include: {
        options: {
          where: { isActive: true },
          orderBy: [{ displayOrder: "asc" }, { label: "asc" }],
          select: {
            id: true,
            label: true,
            value: true,
            colorTone: true,
            isDefault: true,
            displayOrder: true,
          },
        },
      },
    }),
  ]);

  const result: ActiveSupportFormConfig = {
    scope,
    tenantId,
    categories,
    fields: fields.map((f) => ({
      id: f.id,
      fieldKey: f.fieldKey,
      label: f.label,
      fieldType: f.fieldType,
      isSystem: f.isSystem,
      isRequired: f.isRequired,
      displayOrder: f.displayOrder,
      helpText: f.helpText,
      options: f.options,
    })),
    settings: parseSettingsRecord(settingsRow),
  };

  try {
    const redis = await getRedis();
    await redis.set(key, JSON.stringify(result), { EX: CONFIG_CACHE_TTL_SECONDS });
  } catch {
    // Non-fatal cache write failure.
  }

  return result;
}

/**
 * Description: Load full administrative Support Configuration view (active + inactive items + usage counts).
 * Input: Config scope, tenantId, and optional category search term.
 * Output: Categories with usage counts, all configurable fields & options with usage counts, and settings.
 * Use case: `/platform/support/settings` and `/tenant/support/settings`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function getAdminSupportConfiguration(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null = null,
  options: { categorySearch?: string } = {},
): Promise<{
  scope: SupportConfigScopeValue;
  tenantId: string | null;
  categories: SupportCategoryAdminView[];
  fields: SupportFieldAdminView[];
  settings: SupportSettingsDTO;
}> {
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  await ensureSupportConfigSeeded(scope, tenantId);

  const db         = getControlDb();
  const scopeWhere = whereScope(scope, tenantId);
  const search     = options.categorySearch?.trim() ?? "";

  const [settingsRow, categories, fields] = await Promise.all([
    db.supportSetting.findFirst({ where: scopeWhere }),
    db.supportCategory.findMany({
      where: {
        ...scopeWhere,
        ...(search
          ? {
              OR: [
                { name: { contains: search, mode: "insensitive" } },
                { description: { contains: search, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: [{ displayOrder: "asc" }, { name: "asc" }],
      include: { _count: { select: { tickets: true } } },
    }),
    db.supportFormField.findMany({
      where: scopeWhere,
      orderBy: [{ displayOrder: "asc" }, { label: "asc" }],
      include: {
        _count: { select: { fieldValues: true } },
        options: {
          orderBy: [{ displayOrder: "asc" }, { label: "asc" }],
          include: {
            _count: {
              select: {
                priorityTickets: true,
                ticketTypeTickets: true,
                departmentTickets: true,
                fieldValues: true,
              },
            },
          },
        },
      },
    }),
  ]);

  return {
    scope,
    tenantId,
    categories: categories.map((c) => ({
      id: c.id,
      scope: c.scope,
      tenantId: c.tenantId,
      name: c.name,
      slug: c.slug,
      description: c.description,
      isActive: c.isActive,
      displayOrder: c.displayOrder,
      usageCount: c._count.tickets,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    })),
    fields: fields.map((f) => ({
      id: f.id,
      scope: f.scope,
      tenantId: f.tenantId,
      fieldKey: f.fieldKey,
      label: f.label,
      fieldType: f.fieldType,
      isSystem: f.isSystem,
      isRequired: f.isRequired,
      isActive: f.isActive,
      displayOrder: f.displayOrder,
      helpText: f.helpText,
      usageCount: f._count.fieldValues,
      createdAt: f.createdAt.toISOString(),
      updatedAt: f.updatedAt.toISOString(),
      options: f.options.map((opt) => ({
        id: opt.id,
        fieldId: opt.fieldId,
        label: opt.label,
        value: opt.value,
        colorTone: opt.colorTone,
        isDefault: opt.isDefault,
        isActive: opt.isActive,
        displayOrder: opt.displayOrder,
        usageCount:
          opt._count.priorityTickets +
          opt._count.ticketTypeTickets +
          opt._count.departmentTickets +
          opt._count.fieldValues,
        createdAt: opt.createdAt.toISOString(),
        updatedAt: opt.updatedAt.toISOString(),
      })),
    })),
    settings: parseSettingsRecord(settingsRow),
  };
}

// ---------------------------------------------------------------------------
// Category CRUD

function isUniqueError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "P2002";
}

function isRestrictError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "P2003";
}

export async function createSupportCategory(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  actor: SupportConfigActor,
  rawInput: { name: unknown; description?: unknown; displayOrder?: unknown; isActive?: unknown },
): Promise<{ ok: true; categoryId: string } | { ok: false; error: string; fieldErrors?: Record<string, string> }> {
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const check               = validateCategoryInput(rawInput);
  if (!check.ok) return { ok: false, error: check.error, fieldErrors: check.fieldErrors };

  await ensureSupportConfigSeeded(scope, tenantId);
  const db         = getControlDb();
  const scopeWhere = whereScope(scope, tenantId);

  const duplicate = await db.supportCategory.findFirst({
    where: {
      ...scopeWhere,
      OR: [
        { name: { equals: check.value.name, mode: "insensitive" } },
        { slug: { equals: check.value.slug, mode: "insensitive" } },
      ],
    },
    select: { id: true },
  });
  if (duplicate) {
    return {
      ok: false,
      error: "A category with this name already exists.",
      fieldErrors: { name: "A category with this name already exists." },
    };
  }

  try {
    const id = randomUUID();
    await db.$transaction(async (tx) => {
      await tx.supportCategory.create({
        data: {
          id,
          scope,
          tenantId,
          name: check.value.name,
          slug: check.value.slug,
          description: check.value.description,
          isActive: check.value.isActive,
          displayOrder: check.value.displayOrder,
          createdByType: actor.participantType,
          createdById: actor.actorId && isUuid(actor.actorId) ? actor.actorId : null,
        },
      });
      await recordAudit(tx, {
        actorType: actor.actorType,
        actorId: actor.actorId,
        tenantId,
        action: "support_category.created",
        targetType: "support_category",
        targetId: id,
        metadata: { scope, name: check.value.name },
        ipAddress: actor.ipAddress,
      });
    });
    await invalidateSupportConfigCache(scope, tenantId);
    return { ok: true, categoryId: id };
  } catch (err) {
    if (isUniqueError(err)) {
      return { ok: false, error: "A category with this name already exists.", fieldErrors: { name: "Already exists." } };
    }
    throw err;
  }
}

export async function updateSupportCategory(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  categoryId: string,
  actor: SupportConfigActor,
  rawInput: { name: unknown; description?: unknown; displayOrder?: unknown; isActive?: unknown },
): Promise<{ ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string> }> {
  if (!isUuid(categoryId)) return { ok: false, error: "Category was not found." };
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const check               = validateCategoryInput(rawInput);
  if (!check.ok) return { ok: false, error: check.error, fieldErrors: check.fieldErrors };

  const db         = getControlDb();
  const scopeWhere = whereScope(scope, tenantId);
  const existing   = await db.supportCategory.findFirst({
    where: { id: categoryId, ...scopeWhere },
    select: { id: true, name: true },
  });
  if (!existing) return { ok: false, error: "Category was not found." };

  const duplicate = await db.supportCategory.findFirst({
    where: {
      ...scopeWhere,
      id: { not: categoryId },
      OR: [
        { name: { equals: check.value.name, mode: "insensitive" } },
        { slug: { equals: check.value.slug, mode: "insensitive" } },
      ],
    },
    select: { id: true },
  });
  if (duplicate) {
    return {
      ok: false,
      error: "Another category with this name already exists.",
      fieldErrors: { name: "Another category already uses this name." },
    };
  }

  try {
    await db.$transaction(async (tx) => {
      await tx.supportCategory.update({
        where: { id: categoryId },
        data: {
          name: check.value.name,
          slug: check.value.slug,
          description: check.value.description,
          displayOrder: check.value.displayOrder,
          isActive: check.value.isActive,
        },
      });
      await recordAudit(tx, {
        actorType: actor.actorType,
        actorId: actor.actorId,
        tenantId,
        action: "support_category.updated",
        targetType: "support_category",
        targetId: categoryId,
        metadata: { scope, previousName: existing.name, newName: check.value.name },
        ipAddress: actor.ipAddress,
      });
    });
    await invalidateSupportConfigCache(scope, tenantId);
    return { ok: true };
  } catch (err) {
    if (isUniqueError(err)) {
      return { ok: false, error: "Another category with this name already exists." };
    }
    throw err;
  }
}

export async function setSupportCategoryActive(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  categoryId: string,
  isActive: boolean,
  actor: SupportConfigActor,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(categoryId)) return { ok: false, error: "Category was not found." };
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const db                  = getControlDb();
  const existing            = await db.supportCategory.findFirst({
    where: { id: categoryId, ...whereScope(scope, tenantId) },
    select: { id: true, name: true, isActive: true },
  });
  if (!existing) return { ok: false, error: "Category was not found." };

  await db.$transaction(async (tx) => {
    await tx.supportCategory.update({ where: { id: categoryId }, data: { isActive } });
    await recordAudit(tx, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      tenantId,
      action: "support_category.status_changed",
      targetType: "support_category",
      targetId: categoryId,
      metadata: { scope, name: existing.name, isActive },
      ipAddress: actor.ipAddress,
    });
  });
  await invalidateSupportConfigCache(scope, tenantId);
  return { ok: true };
}

export async function deleteSupportCategory(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  categoryId: string,
  actor: SupportConfigActor,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(categoryId)) return { ok: false, error: "Category was not found." };
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const db                  = getControlDb();

  const existing = await db.supportCategory.findFirst({
    where: { id: categoryId, ...whereScope(scope, tenantId) },
    include: { _count: { select: { tickets: true } } },
  });
  if (!existing) return { ok: false, error: "Category was not found." };

  if (existing._count.tickets > 0) {
    return {
      ok: false,
      error: `Cannot delete "${existing.name}" because ${existing._count.tickets} existing ticket(s) reference it. Deactivate it instead so historical tickets stay intact.`,
    };
  }

  try {
    await db.$transaction(async (tx) => {
      const refCount = await tx.supportTicket.count({ where: { categoryId } });
      if (refCount > 0) {
        throw new Error("CATEGORY_IN_USE");
      }
      await tx.supportCategory.delete({ where: { id: categoryId } });
      await recordAudit(tx, {
        actorType: actor.actorType,
        actorId: actor.actorId,
        tenantId,
        action: "support_category.deleted",
        targetType: "support_category",
        targetId: categoryId,
        metadata: { scope, name: existing.name },
        ipAddress: actor.ipAddress,
      });
    });
    await invalidateSupportConfigCache(scope, tenantId);
    return { ok: true };
  } catch (err) {
    if ((err instanceof Error && err.message === "CATEGORY_IN_USE") || isRestrictError(err)) {
      return {
        ok: false,
        error: "Cannot delete this category because existing tickets reference it. Deactivate it instead.",
      };
    }
    throw err;
  }
}

export async function reorderSupportCategories(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  orderedIds: readonly string[],
  actor: SupportConfigActor,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const validIds            = orderedIds.filter((id) => isUuid(id));
  if (validIds.length === 0) return { ok: false, error: "Provide valid categories to reorder." };

  const db         = getControlDb();
  const scopeWhere = whereScope(scope, tenantId);
  const owned      = await db.supportCategory.findMany({
    where: { ...scopeWhere, id: { in: validIds } },
    select: { id: true },
  });
  if (owned.length !== validIds.length) {
    return { ok: false, error: "One or more categories do not belong to this scope." };
  }

  await db.$transaction(async (tx) => {
    for (let i = 0; i < validIds.length; i += 1) {
      await tx.supportCategory.update({
        where: { id: validIds[i] },
        data: { displayOrder: (i + 1) * 10 },
      });
    }
    await recordAudit(tx, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      tenantId,
      action: "support_category.reordered",
      targetType: "support_category",
      targetId: null,
      metadata: { scope, count: validIds.length },
      ipAddress: actor.ipAddress,
    });
  });
  await invalidateSupportConfigCache(scope, tenantId);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Configurable Form Fields CRUD

export async function createSupportFormField(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  actor: SupportConfigActor,
  rawInput: {
    label: unknown;
    fieldKey?: unknown;
    fieldType: unknown;
    isRequired?: unknown;
    isActive?: unknown;
    displayOrder?: unknown;
    helpText?: unknown;
  },
): Promise<{ ok: true; fieldId: string } | { ok: false; error: string; fieldErrors?: Record<string, string> }> {
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const check               = validateFormFieldInput(rawInput);
  if (!check.ok) return { ok: false, error: check.error, fieldErrors: check.fieldErrors };

  await ensureSupportConfigSeeded(scope, tenantId);
  const db         = getControlDb();
  const scopeWhere = whereScope(scope, tenantId);

  const duplicate = await db.supportFormField.findFirst({
    where: {
      ...scopeWhere,
      OR: [
        { fieldKey: { equals: check.value.fieldKey, mode: "insensitive" } },
        { label: { equals: check.value.label, mode: "insensitive" } },
      ],
    },
    select: { id: true, label: true, fieldKey: true },
  });
  if (duplicate) {
    const isLabel = duplicate.label.toLowerCase() === check.value.label.toLowerCase();
    return {
      ok: false,
      error: isLabel ? "A field with this label already exists." : "A field with this key already exists.",
      fieldErrors: { [isLabel ? "label" : "fieldKey"]: "Already exists in this configuration." },
    };
  }

  try {
    const id = randomUUID();
    await db.$transaction(async (tx) => {
      await tx.supportFormField.create({
        data: {
          id,
          scope,
          tenantId,
          fieldKey: check.value.fieldKey,
          label: check.value.label,
          fieldType: check.value.fieldType,
          isSystem: false,
          isRequired: check.value.isRequired,
          isActive: check.value.isActive,
          displayOrder: check.value.displayOrder,
          helpText: check.value.helpText,
        },
      });
      await recordAudit(tx, {
        actorType: actor.actorType,
        actorId: actor.actorId,
        tenantId,
        action: "support_field.created",
        targetType: "support_form_field",
        targetId: id,
        metadata: { scope, fieldKey: check.value.fieldKey, fieldType: check.value.fieldType },
        ipAddress: actor.ipAddress,
      });
    });
    await invalidateSupportConfigCache(scope, tenantId);
    return { ok: true, fieldId: id };
  } catch (err) {
    if (isUniqueError(err)) {
      return { ok: false, error: "A field with this label or key already exists." };
    }
    throw err;
  }
}

export async function updateSupportFormField(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  fieldId: string,
  actor: SupportConfigActor,
  rawInput: {
    label: unknown;
    fieldType?: unknown;
    isRequired?: unknown;
    isActive?: unknown;
    displayOrder?: unknown;
    helpText?: unknown;
  },
): Promise<{ ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string> }> {
  if (!isUuid(fieldId)) return { ok: false, error: "Field was not found." };
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const db                  = getControlDb();
  const scopeWhere          = whereScope(scope, tenantId);

  const existing = await db.supportFormField.findFirst({
    where: { id: fieldId, ...scopeWhere },
    include: { _count: { select: { fieldValues: true } } },
  });
  if (!existing) return { ok: false, error: "Field was not found." };

  const targetType = existing.isSystem ? existing.fieldType : (rawInput.fieldType ?? existing.fieldType);
  const check      = validateFormFieldInput({
    label: rawInput.label,
    fieldKey: existing.fieldKey,
    fieldType: targetType,
    isRequired: rawInput.isRequired ?? existing.isRequired,
    isActive: rawInput.isActive ?? existing.isActive,
    displayOrder: rawInput.displayOrder ?? existing.displayOrder,
    helpText: rawInput.helpText,
  });
  if (!check.ok) return { ok: false, error: check.error, fieldErrors: check.fieldErrors };

  if (existing.fieldType !== check.value.fieldType && existing._count.fieldValues > 0) {
    return {
      ok: false,
      error: "Cannot change field type after existing tickets have stored values for this field.",
    };
  }

  const duplicate = await db.supportFormField.findFirst({
    where: {
      ...scopeWhere,
      id: { not: fieldId },
      label: { equals: check.value.label, mode: "insensitive" },
    },
    select: { id: true },
  });
  if (duplicate) {
    return {
      ok: false,
      error: "Another field already uses this label.",
      fieldErrors: { label: "Already exists in this configuration." },
    };
  }

  await db.$transaction(async (tx) => {
    await tx.supportFormField.update({
      where: { id: fieldId },
      data: {
        label: check.value.label,
        fieldType: check.value.fieldType,
        isRequired: check.value.isRequired,
        isActive: check.value.isActive,
        displayOrder: check.value.displayOrder,
        helpText: check.value.helpText,
      },
    });
    await recordAudit(tx, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      tenantId,
      action: "support_field.updated",
      targetType: "support_form_field",
      targetId: fieldId,
      metadata: { scope, fieldKey: existing.fieldKey, label: check.value.label },
      ipAddress: actor.ipAddress,
    });
  });
  await invalidateSupportConfigCache(scope, tenantId);
  return { ok: true };
}

export async function setSupportFormFieldActive(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  fieldId: string,
  isActive: boolean,
  actor: SupportConfigActor,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(fieldId)) return { ok: false, error: "Field was not found." };
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const db                  = getControlDb();
  const existing            = await db.supportFormField.findFirst({
    where: { id: fieldId, ...whereScope(scope, tenantId) },
    select: { id: true, fieldKey: true },
  });
  if (!existing) return { ok: false, error: "Field was not found." };

  await db.$transaction(async (tx) => {
    await tx.supportFormField.update({ where: { id: fieldId }, data: { isActive } });
    await recordAudit(tx, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      tenantId,
      action: "support_field.status_changed",
      targetType: "support_form_field",
      targetId: fieldId,
      metadata: { scope, fieldKey: existing.fieldKey, isActive },
      ipAddress: actor.ipAddress,
    });
  });
  await invalidateSupportConfigCache(scope, tenantId);
  return { ok: true };
}

export async function reorderSupportFormFields(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  orderedIds: readonly string[],
  actor: SupportConfigActor,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const validIds            = orderedIds.filter((id) => isUuid(id));
  if (validIds.length === 0) return { ok: false, error: "Provide valid fields to reorder." };

  const db         = getControlDb();
  const scopeWhere = whereScope(scope, tenantId);
  const owned      = await db.supportFormField.findMany({
    where: { ...scopeWhere, id: { in: validIds } },
    select: { id: true },
  });
  if (owned.length !== validIds.length) {
    return { ok: false, error: "One or more fields do not belong to this scope." };
  }

  await db.$transaction(async (tx) => {
    for (let i = 0; i < validIds.length; i += 1) {
      await tx.supportFormField.update({
        where: { id: validIds[i] },
        data: { displayOrder: (i + 1) * 10 },
      });
    }
    await recordAudit(tx, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      tenantId,
      action: "support_field.reordered",
      targetType: "support_form_field",
      targetId: null,
      metadata: { scope, count: validIds.length },
      ipAddress: actor.ipAddress,
    });
  });
  await invalidateSupportConfigCache(scope, tenantId);
  return { ok: true };
}

export async function deleteSupportFormField(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  fieldId: string,
  actor: SupportConfigActor,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(fieldId)) return { ok: false, error: "Field was not found." };
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const db                  = getControlDb();

  const existing = await db.supportFormField.findFirst({
    where: { id: fieldId, ...whereScope(scope, tenantId) },
    include: {
      _count: { select: { fieldValues: true } },
      options: { select: { id: true } },
    },
  });
  if (!existing) return { ok: false, error: "Field was not found." };
  if (existing.isSystem) {
    return {
      ok: false,
      error: `System field "${existing.label}" cannot be deleted. You can deactivate it or edit its options.`,
    };
  }
  if (existing._count.fieldValues > 0) {
    return {
      ok: false,
      error: `Cannot delete "${existing.label}" because ${existing._count.fieldValues} existing ticket(s) reference it. Deactivate it instead.`,
    };
  }

  try {
    await db.$transaction(async (tx) => {
      const refs = await tx.supportTicketFieldValue.count({ where: { fieldId } });
      if (refs > 0) throw new Error("FIELD_IN_USE");
      await tx.supportFormField.delete({ where: { id: fieldId } });
      await recordAudit(tx, {
        actorType: actor.actorType,
        actorId: actor.actorId,
        tenantId,
        action: "support_field.deleted",
        targetType: "support_form_field",
        targetId: fieldId,
        metadata: { scope, fieldKey: existing.fieldKey },
        ipAddress: actor.ipAddress,
      });
    });
    await invalidateSupportConfigCache(scope, tenantId);
    return { ok: true };
  } catch (err) {
    if ((err instanceof Error && err.message === "FIELD_IN_USE") || isRestrictError(err)) {
      return {
        ok: false,
        error: "Cannot delete this field because existing tickets reference it. Deactivate it instead.",
      };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Dropdown Field Options CRUD

export async function createSupportFieldOption(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  fieldId: string,
  actor: SupportConfigActor,
  rawInput: {
    label: unknown;
    value?: unknown;
    colorTone?: unknown;
    isDefault?: unknown;
    isActive?: unknown;
    displayOrder?: unknown;
  },
): Promise<{ ok: true; optionId: string } | { ok: false; error: string; fieldErrors?: Record<string, string> }> {
  if (!isUuid(fieldId)) return { ok: false, error: "Field was not found." };
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const db                  = getControlDb();

  const field = await db.supportFormField.findFirst({
    where: { id: fieldId, ...whereScope(scope, tenantId) },
    select: { id: true, fieldKey: true, fieldType: true },
  });
  if (!field) return { ok: false, error: "Field was not found." };
  if (field.fieldType !== "dropdown") {
    return { ok: false, error: "Options can only be added to dropdown fields." };
  }

  const check = validateFieldOptionInput(rawInput);
  if (!check.ok) return { ok: false, error: check.error, fieldErrors: check.fieldErrors };

  const duplicate = await db.supportFieldOption.findFirst({
    where: {
      fieldId,
      OR: [
        { label: { equals: check.value.label, mode: "insensitive" } },
        { value: { equals: check.value.value, mode: "insensitive" } },
      ],
    },
    select: { id: true, label: true },
  });
  if (duplicate) {
    const isLabel = duplicate.label.toLowerCase() === check.value.label.toLowerCase();
    return {
      ok: false,
      error: "An option with this label or value already exists for this field.",
      fieldErrors: { [isLabel ? "label" : "value"]: "Duplicate option value." },
    };
  }

  try {
    const optionId = randomUUID();
    await db.$transaction(async (tx) => {
      if (check.value.isDefault) {
        await tx.supportFieldOption.updateMany({ where: { fieldId }, data: { isDefault: false } });
      }
      await tx.supportFieldOption.create({
        data: {
          id: optionId,
          fieldId,
          label: check.value.label,
          value: check.value.value,
          colorTone: check.value.colorTone as OptionColorTone,
          isDefault: check.value.isDefault,
          isActive: check.value.isActive,
          displayOrder: check.value.displayOrder,
        },
      });
      await recordAudit(tx, {
        actorType: actor.actorType,
        actorId: actor.actorId,
        tenantId,
        action: "support_option.created",
        targetType: "support_field_option",
        targetId: optionId,
        metadata: { scope, fieldKey: field.fieldKey, label: check.value.label },
        ipAddress: actor.ipAddress,
      });
    });
    await invalidateSupportConfigCache(scope, tenantId);
    return { ok: true, optionId };
  } catch (err) {
    if (isUniqueError(err)) {
      return { ok: false, error: "Duplicate option label or value." };
    }
    throw err;
  }
}

export async function updateSupportFieldOption(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  optionId: string,
  actor: SupportConfigActor,
  rawInput: {
    label: unknown;
    value?: unknown;
    colorTone?: unknown;
    isDefault?: unknown;
    isActive?: unknown;
    displayOrder?: unknown;
  },
): Promise<{ ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string> }> {
  if (!isUuid(optionId)) return { ok: false, error: "Option was not found." };
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const db                  = getControlDb();

  const existing = await db.supportFieldOption.findFirst({
    where: { id: optionId, field: whereScope(scope, tenantId) },
    include: { field: { select: { id: true, fieldKey: true } } },
  });
  if (!existing) return { ok: false, error: "Option was not found." };

  const check = validateFieldOptionInput({
    ...rawInput,
    value: rawInput.value ?? existing.value,
  });
  if (!check.ok) return { ok: false, error: check.error, fieldErrors: check.fieldErrors };

  const duplicate = await db.supportFieldOption.findFirst({
    where: {
      fieldId: existing.fieldId,
      id: { not: optionId },
      OR: [
        { label: { equals: check.value.label, mode: "insensitive" } },
        { value: { equals: check.value.value, mode: "insensitive" } },
      ],
    },
    select: { id: true },
  });
  if (duplicate) {
    return {
      ok: false,
      error: "Another option already uses this label or value.",
      fieldErrors: { label: "Duplicate option." },
    };
  }

  try {
    await db.$transaction(async (tx) => {
      if (check.value.isDefault) {
        await tx.supportFieldOption.updateMany({
          where: { fieldId: existing.fieldId, id: { not: optionId } },
          data: { isDefault: false },
        });
      }
      await tx.supportFieldOption.update({
        where: { id: optionId },
        data: {
          label: check.value.label,
          value: check.value.value,
          colorTone: check.value.colorTone,
          isDefault: check.value.isDefault,
          isActive: check.value.isActive,
          displayOrder: check.value.displayOrder,
        },
      });
      await recordAudit(tx, {
        actorType: actor.actorType,
        actorId: actor.actorId,
        tenantId,
        action: "support_option.updated",
        targetType: "support_field_option",
        targetId: optionId,
        metadata: { scope, fieldKey: existing.field.fieldKey, label: check.value.label },
        ipAddress: actor.ipAddress,
      });
    });
    await invalidateSupportConfigCache(scope, tenantId);
    return { ok: true };
  } catch (err) {
    if (isUniqueError(err)) {
      return { ok: false, error: "Duplicate option label or value." };
    }
    throw err;
  }
}

export async function setSupportFieldOptionActive(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  optionId: string,
  isActive: boolean,
  actor: SupportConfigActor,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(optionId)) return { ok: false, error: "Option was not found." };
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const db                  = getControlDb();

  const existing = await db.supportFieldOption.findFirst({
    where: { id: optionId, field: whereScope(scope, tenantId) },
    include: { field: { select: { fieldKey: true } } },
  });
  if (!existing) return { ok: false, error: "Option was not found." };

  await db.$transaction(async (tx) => {
    await tx.supportFieldOption.update({ where: { id: optionId }, data: { isActive } });
    await recordAudit(tx, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      tenantId,
      action: "support_option.status_changed",
      targetType: "support_field_option",
      targetId: optionId,
      metadata: { scope, fieldKey: existing.field.fieldKey, label: existing.label, isActive },
      ipAddress: actor.ipAddress,
    });
  });
  await invalidateSupportConfigCache(scope, tenantId);
  return { ok: true };
}

export async function deleteSupportFieldOption(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  optionId: string,
  actor: SupportConfigActor,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(optionId)) return { ok: false, error: "Option was not found." };
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const db                  = getControlDb();

  const existing = await db.supportFieldOption.findFirst({
    where: { id: optionId, field: whereScope(scope, tenantId) },
    include: {
      field: { select: { fieldKey: true } },
      _count: {
        select: {
          priorityTickets: true,
          ticketTypeTickets: true,
          departmentTickets: true,
          fieldValues: true,
        },
      },
    },
  });
  if (!existing) return { ok: false, error: "Option was not found." };

  const totalRefs =
    existing._count.priorityTickets +
    existing._count.ticketTypeTickets +
    existing._count.departmentTickets +
    existing._count.fieldValues;

  if (totalRefs > 0) {
    return {
      ok: false,
      error: `Cannot delete "${existing.label}" because ${totalRefs} existing ticket(s) reference it. Deactivate it instead.`,
    };
  }

  try {
    await db.$transaction(async (tx) => {
      const [tRefs, fvRefs] = await Promise.all([
        tx.supportTicket.count({
          where: {
            OR: [
              { priorityOptionId: optionId },
              { ticketTypeOptionId: optionId },
              { departmentOptionId: optionId },
            ],
          },
        }),
        tx.supportTicketFieldValue.count({ where: { optionId } }),
      ]);
      if (tRefs + fvRefs > 0) throw new Error("OPTION_IN_USE");
      await tx.supportFieldOption.delete({ where: { id: optionId } });
      await recordAudit(tx, {
        actorType: actor.actorType,
        actorId: actor.actorId,
        tenantId,
        action: "support_option.deleted",
        targetType: "support_field_option",
        targetId: optionId,
        metadata: { scope, fieldKey: existing.field.fieldKey, label: existing.label },
        ipAddress: actor.ipAddress,
      });
    });
    await invalidateSupportConfigCache(scope, tenantId);
    return { ok: true };
  } catch (err) {
    if ((err instanceof Error && err.message === "OPTION_IN_USE") || isRestrictError(err)) {
      return {
        ok: false,
        error: "Cannot delete this option because existing tickets reference it. Deactivate it instead.",
      };
    }
    throw err;
  }
}

export async function reorderSupportFieldOptions(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  fieldId: string,
  orderedIds: readonly string[],
  actor: SupportConfigActor,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(fieldId)) return { ok: false, error: "Field was not found." };
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const validIds            = orderedIds.filter((id) => isUuid(id));
  if (validIds.length === 0) return { ok: false, error: "Provide valid options to reorder." };

  const db    = getControlDb();
  const field = await db.supportFormField.findFirst({
    where: { id: fieldId, ...whereScope(scope, tenantId) },
    select: { id: true, fieldKey: true },
  });
  if (!field) return { ok: false, error: "Field was not found." };

  const owned = await db.supportFieldOption.findMany({
    where: { fieldId, id: { in: validIds } },
    select: { id: true },
  });
  if (owned.length !== validIds.length) {
    return { ok: false, error: "One or more options do not belong to this field." };
  }

  await db.$transaction(async (tx) => {
    for (let i = 0; i < validIds.length; i += 1) {
      await tx.supportFieldOption.update({
        where: { id: validIds[i] },
        data: { displayOrder: (i + 1) * 10 },
      });
    }
    await recordAudit(tx, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      tenantId,
      action: "support_option.reordered",
      targetType: "support_form_field",
      targetId: fieldId,
      metadata: { scope, fieldKey: field.fieldKey, count: validIds.length },
      ipAddress: actor.ipAddress,
    });
  });
  await invalidateSupportConfigCache(scope, tenantId);
  return { ok: true };
}

export async function updateSupportSettings(
  rawScope: SupportConfigScopeValue,
  rawTenantId: string | null,
  actor: SupportConfigActor,
  rawInput: {
    allowedImageMimeTypes: unknown;
    allowedFileExtensions: unknown;
    maxAttachmentSizeBytes: unknown;
    maxAttachmentsPerMessage: unknown;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { scope, tenantId } = normalizeScopeTarget(rawScope, rawTenantId);
  const check               = validateSupportSettingsInput(rawInput);
  if (!check.ok) return { ok: false, error: check.error };

  await ensureSupportConfigSeeded(scope, tenantId);
  const db         = getControlDb();
  const scopeWhere = whereScope(scope, tenantId);
  const existing   = await db.supportSetting.findFirst({ where: scopeWhere, select: { id: true } });
  if (!existing) return { ok: false, error: "Support settings record not found." };

  await db.$transaction(async (tx) => {
    await tx.supportSetting.update({
      where: { id: existing.id },
      data: {
        allowedImageMimeTypes: check.value.allowedImageMimeTypes,
        allowedFileExtensions: check.value.allowedFileExtensions,
        maxAttachmentSizeBytes: check.value.maxAttachmentSizeBytes,
        maxAttachmentsPerMessage: check.value.maxAttachmentsPerMessage,
        updatedByType: actor.participantType,
        updatedById: actor.actorId && isUuid(actor.actorId) ? actor.actorId : null,
      },
    });
    await recordAudit(tx, {
      actorType: actor.actorType,
      actorId: actor.actorId,
      tenantId,
      action: "support_setting.updated",
      targetType: "support_setting",
      targetId: existing.id,
      metadata: {
        scope,
        maxAttachmentSizeBytes: check.value.maxAttachmentSizeBytes,
        maxAttachmentsPerMessage: check.value.maxAttachmentsPerMessage,
      },
      ipAddress: actor.ipAddress,
    });
  });
  await invalidateSupportConfigCache(scope, tenantId);
  return { ok: true };
}
