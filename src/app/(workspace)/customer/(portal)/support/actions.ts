"use server";

import type { CreateTicketFormActionResult } from "@/components/support/dynamic-ticket-form";
import type { ConfigMutationResult } from "@/components/support/support-config-manager";
import { authorizeCustomerAction } from "@/lib/authz/workspace";
import { getRequestClientIp, revalidateSupportPaths } from "@/lib/support/action-helpers";
import { resolveCustomerSupportActor } from "@/lib/support/auth";
import { createSupportTicket, requestSupportTicketReopen } from "@/lib/support/ticket-service";

export async function customerCreateTicketAction(payload: {
  clientSubmissionKey: string;
  subject: string;
  categoryId: string;
  description: string;
  fieldValues: Record<string, string>;
  attachmentIds: string[];
}): Promise<CreateTicketFormActionResult> {
  const ip   = await getRequestClientIp();
  const auth = await authorizeCustomerAction("customer.support.create", { ipAddress: ip });
  if (!auth.ok) return { ok: false, error: auth.error };
  const actor = await resolveCustomerSupportActor();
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

export async function customerRequestReopenAction(ticketId: string, reason: string): Promise<ConfigMutationResult> {
  const ip   = await getRequestClientIp();
  const auth = await authorizeCustomerAction("customer.support.view", { ipAddress: ip });
  if (!auth.ok) return { ok: false, error: auth.error };
  const actor = await resolveCustomerSupportActor();
  if (!actor) return { ok: false, error: "Unauthorized." };
  const res = await requestSupportTicketReopen(actor, ticketId, reason, ip);
  if (res.ok) revalidateSupportPaths(ticketId);
  return res;
}
