import "server-only";
/**
 * Shared server helpers for Platform, Tenant, and Customer Support pages & actions.
 */
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { SupportTicketTableFilters } from "@/components/support/support-tickets-table";
import { getControlDb } from "@/lib/db/control";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { isUuid } from "@/lib/uuid";
import type { PlatformSupportActor, TenantSupportActor } from "./auth";
import { getAdminSupportConfiguration, type SupportConfigActor } from "./config-service";
import type { SupportConfigScopeValue } from "./rules";
import type { SupportTicketFilterInput } from "./ticket-service";

export async function getRequestClientIp(): Promise<string | null> {
  return clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
}

export function toSupportConfigActor(
  actor: PlatformSupportActor | TenantSupportActor,
  ipAddress: string | null,
): SupportConfigActor {
  if (actor.kind === "platform_owner") {
    return {
      actorType: "super_admin",
      actorId: actor.ownerId,
      participantType: "platform_owner",
      ipAddress,
    };
  }
  return {
    actorType: "tenant_user",
    actorId: actor.userId,
    participantType: "tenant_user",
    ipAddress,
  };
}

export function revalidateSupportPaths(ticketId?: string): void {
  revalidatePath("/platform/support");
  revalidatePath("/platform/support/tickets");
  revalidatePath("/platform/support/settings");
  revalidatePath("/platform/dashboard");
  revalidatePath("/tenant/support");
  revalidatePath("/tenant/support/new");
  revalidatePath("/tenant/support/settings");
  revalidatePath("/customer/support");
  revalidatePath("/customer/support/new");
  if (ticketId) {
    revalidatePath(`/platform/support/tickets/${ticketId}`);
    revalidatePath(`/tenant/support/${ticketId}`);
    revalidatePath(`/customer/support/${ticketId}`);
  }
}

function readSingleParam(val: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(val) ? val[0] : val;
  if (!raw) return undefined;
  const trimmed = raw.trim();
  return trimmed || undefined;
}

export function parseTicketListSearchParams(
  rawParams: Record<string, string | string[] | undefined>,
): {
  tableFilters: SupportTicketTableFilters;
  serviceFilters: SupportTicketFilterInput;
} {
  const search          = readSingleParam(rawParams.q);
  const status          = readSingleParam(rawParams.status);
  const categoryId      = readSingleParam(rawParams.categoryId);
  const priorityId      = readSingleParam(rawParams.priority);
  const assignedOwnerId = readSingleParam(rawParams.assignedOwnerId);
  const assignedFlag    = readSingleParam(rawParams.assigned);
  const awaitingFlag    = readSingleParam(rawParams.awaiting);
  const from            = readSingleParam(rawParams.from);
  const to              = readSingleParam(rawParams.to);
  const sortByRaw       = readSingleParam(rawParams.sortBy);
  const sortDirRaw      = readSingleParam(rawParams.sortDir);
  const pageRaw         = Number(readSingleParam(rawParams.page) || "1");

  const sortBy: "createdAt" | "updatedAt" | "lastMessageAt" =
    sortByRaw === "createdAt" || sortByRaw === "updatedAt" ? sortByRaw : "lastMessageAt";
  const sortDir: "asc" | "desc" = sortDirRaw === "asc" ? "asc" : "desc";
  const page = Number.isInteger(pageRaw) && pageRaw >= 1 ? pageRaw : 1;

  const tableFilters: SupportTicketTableFilters = {
    search,
    status,
    categoryId: categoryId && isUuid(categoryId) ? categoryId : undefined,
    priorityOptionId: priorityId && isUuid(priorityId) ? priorityId : undefined,
    assignedOwnerId: assignedOwnerId && isUuid(assignedOwnerId) ? assignedOwnerId : undefined,
    assignedToMe: assignedFlag === "me",
    unassignedOnly: assignedFlag === "unassigned",
    awaitingResponse: awaitingFlag === "1",
    from,
    to,
    sortBy,
    sortDir,
  };

  const serviceFilters: SupportTicketFilterInput = {
    search: tableFilters.search,
    status: tableFilters.status,
    categoryId: tableFilters.categoryId,
    priorityOptionId: tableFilters.priorityOptionId,
    assignedOwnerId: tableFilters.assignedOwnerId,
    assignedToMe: tableFilters.assignedToMe,
    unassignedOnly: tableFilters.unassignedOnly,
    awaitingResponse: tableFilters.awaitingResponse,
    dateFrom: tableFilters.from,
    dateTo: tableFilters.to,
    sortBy,
    sortDir,
    page,
    pageSize: 20,
  };

  return { tableFilters, serviceFilters };
}

export async function getSupportFilterOptions(
  scope: SupportConfigScopeValue,
  tenantId: string | null,
  includePlatformOwners = false,
): Promise<{
  categories: Array<{ id: string; name: string }>;
  priorities: Array<{ id: string; label: string }>;
  owners?: Array<{ id: string; name: string }>;
}> {
  const adminCfg = await getAdminSupportConfiguration(scope, tenantId);
  const priority = adminCfg.fields.find((f) => f.fieldKey === "priority");

  let owners: Array<{ id: string; name: string }> | undefined;
  if (includePlatformOwners) {
    const ownerRows = await getControlDb().platformOwner.findMany({
      where: { status: "active" },
      orderBy: { username: "asc" },
      select: { id: true, username: true },
    });
    owners = ownerRows.map((o) => ({ id: o.id, name: o.username }));
  }

  return {
    categories: adminCfg.categories.map((c) => ({ id: c.id, name: c.name })),
    priorities: (priority?.options ?? []).map((o) => ({ id: o.id, label: o.label })),
    owners,
  };
}
