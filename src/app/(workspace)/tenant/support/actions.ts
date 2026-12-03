"use server";

import type { CreateTicketFormActionResult } from "@/components/support/dynamic-ticket-form";
import type { ConfigMutationResult } from "@/components/support/support-config-manager";
import { authorizeTenantAction } from "@/lib/authz/workspace";
import { getRequestClientIp, revalidateSupportPaths, toSupportConfigActor } from "@/lib/support/action-helpers";
import { resolveTenantSupportActor } from "@/lib/support/auth";
import {
  createSupportCategory,
  createSupportFieldOption,
  createSupportFormField,
  deleteSupportCategory,
  deleteSupportFieldOption,
  deleteSupportFormField,
  reorderSupportCategories,
  reorderSupportFieldOptions,
  reorderSupportFormFields,
  setSupportCategoryActive,
  setSupportFieldOptionActive,
  setSupportFormFieldActive,
  updateSupportCategory,
  updateSupportFieldOption,
  updateSupportFormField,
  updateSupportSettings,
} from "@/lib/support/config-service";
import type { OptionColorTone, SupportFieldTypeValue, SupportTicketStatusValue } from "@/lib/support/rules";
import {
  assignSupportTicketTenantStaff,
  createSupportTicket,
  requestSupportTicketReopen,
  transitionSupportTicketStatus,
} from "@/lib/support/ticket-service";

async function requireTenantConfigContext() {
  const ip   = await getRequestClientIp();
  const auth = await authorizeTenantAction("tenant.support.config", { ipAddress: ip });
  if (!auth.ok) return { ok: false as const, error: auth.error };
  const actor = await resolveTenantSupportActor();
  if (!actor || !actor.canConfig) {
    return { ok: false as const, error: "You do not have permission to manage tenant support configuration." };
  }
  return { ok: true as const, actor, configActor: toSupportConfigActor(actor, ip) };
}

export async function tenantCreateCategoryAction(input: {
  name: string;
  description: string;
  isActive: boolean;
}): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await createSupportCategory("tenant", ctx.actor.tenantId, ctx.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function tenantUpdateCategoryAction(
  id: string,
  input: { name: string; description: string; isActive: boolean },
): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await updateSupportCategory("tenant", ctx.actor.tenantId, id, ctx.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function tenantToggleCategoryAction(id: string, isActive: boolean): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await setSupportCategoryActive("tenant", ctx.actor.tenantId, id, isActive, ctx.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function tenantDeleteCategoryAction(id: string): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await deleteSupportCategory("tenant", ctx.actor.tenantId, id, ctx.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function tenantReorderCategoriesAction(orderedIds: string[]): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await reorderSupportCategories("tenant", ctx.actor.tenantId, orderedIds, ctx.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function tenantCreateFieldAction(input: {
  label: string;
  fieldType: SupportFieldTypeValue;
  isRequired: boolean;
  helpText: string;
  isActive: boolean;
}): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await createSupportFormField("tenant", ctx.actor.tenantId, ctx.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function tenantUpdateFieldAction(
  id: string,
  input: { label: string; isRequired: boolean; helpText: string; isActive: boolean },
): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await updateSupportFormField("tenant", ctx.actor.tenantId, id, ctx.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function tenantToggleFieldAction(id: string, isActive: boolean): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await setSupportFormFieldActive("tenant", ctx.actor.tenantId, id, isActive, ctx.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function tenantDeleteFieldAction(id: string): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await deleteSupportFormField("tenant", ctx.actor.tenantId, id, ctx.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function tenantReorderFieldsAction(orderedIds: string[]): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await reorderSupportFormFields("tenant", ctx.actor.tenantId, orderedIds, ctx.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function tenantCreateOptionAction(
  fieldId: string,
  input: { label: string; colorTone: OptionColorTone; isDefault: boolean; isActive: boolean },
): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await createSupportFieldOption("tenant", ctx.actor.tenantId, fieldId, ctx.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function tenantUpdateOptionAction(
  optionId: string,
  input: { label: string; colorTone: OptionColorTone; isDefault: boolean; isActive: boolean },
): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await updateSupportFieldOption("tenant", ctx.actor.tenantId, optionId, ctx.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function tenantToggleOptionAction(optionId: string, isActive: boolean): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await setSupportFieldOptionActive("tenant", ctx.actor.tenantId, optionId, isActive, ctx.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function tenantDeleteOptionAction(optionId: string): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await deleteSupportFieldOption("tenant", ctx.actor.tenantId, optionId, ctx.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function tenantReorderOptionsAction(fieldId: string, orderedIds: string[]): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await reorderSupportFieldOptions("tenant", ctx.actor.tenantId, fieldId, orderedIds, ctx.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function tenantUpdateSettingsAction(input: {
  maxAttachmentSizeBytes: number;
  maxAttachmentsPerMessage: number;
  allowedImageMimeTypes: string[];
  allowedFileExtensions: string[];
}): Promise<ConfigMutationResult> {
  const ctx = await requireTenantConfigContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const res = await updateSupportSettings("tenant", ctx.actor.tenantId, ctx.configActor, input);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function tenantCreateTicketAction(payload: {
  clientSubmissionKey: string;
  subject: string;
  categoryId: string;
  description: string;
  fieldValues: Record<string, string>;
  attachmentIds: string[];
}): Promise<CreateTicketFormActionResult> {
  const ip   = await getRequestClientIp();
  const auth = await authorizeTenantAction("tenant.support.create", { ipAddress: ip });
  if (!auth.ok) return { ok: false, error: auth.error };
  const actor = await resolveTenantSupportActor();
  if (!actor || !actor.canCreate) {
    return { ok: false, error: "You do not have permission to create support tickets." };
  }
  const res = await createSupportTicket(actor, {
    subject: payload.subject,
    description: payload.description,
    categoryId: payload.categoryId,
    fields: payload.fieldValues,
    attachmentIds: payload.attachmentIds,
    idempotencyKey: payload.clientSubmissionKey,
    ipAddress: ip,
  });
  if (!res.ok) return { ok: false, error: res.error, fieldErrors: res.fieldErrors };
  revalidateSupportPaths(res.ticketId);
  return { ok: true, ticketId: res.ticketId, ticketNumber: res.ticketNumber };
}

export async function tenantAssignStaffAction(
  ticketId: string,
  userId: string | null,
  reason?: string,
): Promise<ConfigMutationResult> {
  const ip   = await getRequestClientIp();
  const auth = await authorizeTenantAction("tenant.support.manage", { ipAddress: ip });
  if (!auth.ok) return { ok: false, error: auth.error };
  const actor = await resolveTenantSupportActor();
  if (!actor) return { ok: false, error: "Unauthorized." };
  const res = await assignSupportTicketTenantStaff(actor, ticketId, { userId, reason, ipAddress: ip });
  if (res.ok) revalidateSupportPaths(ticketId);
  return res;
}

export async function tenantUpdateTicketStatusAction(
  ticketId: string,
  input: { nextStatus: SupportTicketStatusValue; reason?: string; isReopen?: boolean },
): Promise<ConfigMutationResult> {
  const ip   = await getRequestClientIp();
  const auth = await authorizeTenantAction("tenant.support.manage", { ipAddress: ip });
  if (!auth.ok) return { ok: false, error: auth.error };
  const actor = await resolveTenantSupportActor();
  if (!actor) return { ok: false, error: "Unauthorized." };
  const res = await transitionSupportTicketStatus(actor, ticketId, {
    targetStatus: input.nextStatus,
    reason: input.reason,
    isReopen: input.isReopen,
    ipAddress: ip,
  });
  if (res.ok) revalidateSupportPaths(ticketId);
  return res;
}

export async function tenantRequestReopenAction(ticketId: string, reason: string): Promise<ConfigMutationResult> {
  const ip   = await getRequestClientIp();
  const auth = await authorizeTenantAction("tenant.support.view", { ipAddress: ip });
  if (!auth.ok) return { ok: false, error: auth.error };
  const actor = await resolveTenantSupportActor();
  if (!actor) return { ok: false, error: "Unauthorized." };
  const res = await requestSupportTicketReopen(actor, ticketId, reason, ip);
  if (res.ok) revalidateSupportPaths(ticketId);
  return res;
}
