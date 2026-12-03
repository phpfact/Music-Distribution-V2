"use server";

import type { ConfigMutationResult } from "@/components/support/support-config-manager";
import { authorizePlatformAction } from "@/lib/authz/platform";
import { getRequestClientIp, revalidateSupportPaths, toSupportConfigActor } from "@/lib/support/action-helpers";
import { resolvePlatformSupportActor } from "@/lib/support/auth";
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
  assignSupportTicketPlatformOwner,
  transitionSupportTicketStatus,
} from "@/lib/support/ticket-service";

async function requirePlatformConfigActor() {
  const ip   = await getRequestClientIp();
  const auth = await authorizePlatformAction("platform.support.config", { ipAddress: ip });
  if (!auth.ok) return { ok: false as const, error: auth.error };
  const actor = await resolvePlatformSupportActor();
  if (!actor || !actor.canConfig) {
    return { ok: false as const, error: "You do not have permission to configure support settings." };
  }
  return { ok: true as const, configActor: toSupportConfigActor(actor, ip) };
}

export async function platformCreateCategoryAction(input: {
  name: string;
  description: string;
  isActive: boolean;
}): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await createSupportCategory("platform", null, guard.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function platformUpdateCategoryAction(
  id: string,
  input: { name: string; description: string; isActive: boolean },
): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await updateSupportCategory("platform", null, id, guard.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function platformToggleCategoryAction(id: string, isActive: boolean): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await setSupportCategoryActive("platform", null, id, isActive, guard.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function platformDeleteCategoryAction(id: string): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await deleteSupportCategory("platform", null, id, guard.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function platformReorderCategoriesAction(orderedIds: string[]): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await reorderSupportCategories("platform", null, orderedIds, guard.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function platformCreateFieldAction(input: {
  label: string;
  fieldType: SupportFieldTypeValue;
  isRequired: boolean;
  helpText: string;
  isActive: boolean;
}): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await createSupportFormField("platform", null, guard.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function platformUpdateFieldAction(
  id: string,
  input: { label: string; isRequired: boolean; helpText: string; isActive: boolean },
): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await updateSupportFormField("platform", null, id, guard.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function platformToggleFieldAction(id: string, isActive: boolean): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await setSupportFormFieldActive("platform", null, id, isActive, guard.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function platformDeleteFieldAction(id: string): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await deleteSupportFormField("platform", null, id, guard.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function platformReorderFieldsAction(orderedIds: string[]): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await reorderSupportFormFields("platform", null, orderedIds, guard.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function platformCreateOptionAction(
  fieldId: string,
  input: { label: string; colorTone: OptionColorTone; isDefault: boolean; isActive: boolean },
): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await createSupportFieldOption("platform", null, fieldId, guard.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function platformUpdateOptionAction(
  optionId: string,
  input: { label: string; colorTone: OptionColorTone; isDefault: boolean; isActive: boolean },
): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await updateSupportFieldOption("platform", null, optionId, guard.configActor, input);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateSupportPaths();
  return { ok: true };
}

export async function platformToggleOptionAction(optionId: string, isActive: boolean): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await setSupportFieldOptionActive("platform", null, optionId, isActive, guard.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function platformDeleteOptionAction(optionId: string): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await deleteSupportFieldOption("platform", null, optionId, guard.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function platformReorderOptionsAction(fieldId: string, orderedIds: string[]): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await reorderSupportFieldOptions("platform", null, fieldId, orderedIds, guard.configActor);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function platformUpdateSettingsAction(input: {
  maxAttachmentSizeBytes: number;
  maxAttachmentsPerMessage: number;
  allowedImageMimeTypes: string[];
  allowedFileExtensions: string[];
}): Promise<ConfigMutationResult> {
  const guard = await requirePlatformConfigActor();
  if (!guard.ok) return { ok: false, error: guard.error };
  const res = await updateSupportSettings("platform", null, guard.configActor, input);
  if (res.ok) revalidateSupportPaths();
  return res;
}

export async function platformAssignTicketAction(
  ticketId: string,
  ownerId: string | null,
  reason?: string,
): Promise<ConfigMutationResult> {
  const ip   = await getRequestClientIp();
  const auth = await authorizePlatformAction("platform.support.assign", { ipAddress: ip });
  if (!auth.ok) return { ok: false, error: auth.error };
  const actor = await resolvePlatformSupportActor();
  if (!actor) return { ok: false, error: "Unauthorized." };
  const res = await assignSupportTicketPlatformOwner(actor, ticketId, { ownerId, reason, ipAddress: ip });
  if (res.ok) revalidateSupportPaths(ticketId);
  return res;
}

export async function platformUpdateTicketStatusAction(
  ticketId: string,
  input: { nextStatus: SupportTicketStatusValue; reason?: string; isReopen?: boolean },
): Promise<ConfigMutationResult> {
  const ip   = await getRequestClientIp();
  const auth = await authorizePlatformAction("platform.support.manage_status", { ipAddress: ip });
  if (!auth.ok) return { ok: false, error: auth.error };
  const actor = await resolvePlatformSupportActor();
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
