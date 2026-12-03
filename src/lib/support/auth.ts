import "server-only";
/**
 * Centralized Support Ticket & Chat Authorization Layer
 * (.vibe/memory/support-tickets.md).
 *
 * Enforces:
 * - Host-bound panel authentication across Platform, Tenant, and Customer panels.
 * - Strict 4-tier visibility & action matrix (Scenario 1 vs Scenario 2).
 * - Platform Owner assignment + `platform.support.view_all` administrative access.
 * - Immediate revocation on reassignment, role changes, suspension, or disabled modules.
 * - Identical rules shared by SSR pages, Server Actions, REST APIs, attachment downloads,
 *   and the standalone WebSocket server.
 */
import { cookies, headers } from "next/headers";
import { loadPlatformAccess } from "@/lib/authz/platform-access";
import { getDisabledTenantModules, resolveWorkspaceAccess } from "@/lib/authz/workspace-access";
import { getControlDb } from "@/lib/db/control";
import { parseHostHeader } from "@/lib/domains/rules";
import { resolveHost, tenantAccessOf } from "@/lib/domains/resolve";
import { getEnv } from "@/lib/env";
import { getPlatformSession } from "@/lib/platform-auth/dal";
import { isPlatformHost } from "@/proxy";
import { openTenantDatabase } from "@/lib/workspace/context";
import { WORKSPACE_COOKIES } from "@/lib/workspace/cookies";
import { validateUserSession } from "@/lib/workspace/sessions";
import { buildSupportActorKey, type SupportPanel, type WsAuthTokenClaims } from "./realtime";
import type { SupportCreatorTypeValue, SupportParticipantTypeValue, SupportTicketStatusValue } from "./rules";

export type PlatformSupportActor = {
  kind: "platform_owner";
  participantType: "platform_owner";
  actorKey: string;
  sessionId: string;
  ownerId: string;
  username: string;
  displayName: string;
  email: string | null;
  roleName: string;
  canViewAll: boolean;
  canReply: boolean;
  canAssign: boolean;
  canManageStatus: boolean;
  canConfig: boolean;
};

export type TenantSupportActor = {
  kind: "tenant_user";
  participantType: "tenant_user";
  actorKey: string;
  sessionId: string;
  tenantId: string;
  tenantName: string;
  tenantDomain: string;
  userId: string;
  name: string;
  email: string;
  isPrimary: boolean;
  roleName: string;
  canCreate: boolean;
  canReply: boolean;
  canManage: boolean;
  canConfig: boolean;
};

export type CustomerSupportActor = {
  kind: "customer_user";
  participantType: "customer_user";
  actorKey: string;
  sessionId: string;
  tenantId: string;
  tenantName: string;
  tenantDomain: string;
  userId: string;
  name: string;
  email: string;
  customerId: string;
  customerName: string;
  parentCustomerId: string | null;
  roleName: string;
  canCreate: boolean;
  canReply: boolean;
};

export type SupportActor = PlatformSupportActor | TenantSupportActor | CustomerSupportActor;

export type TicketAuthSubject = {
  id: string;
  tenantId: string;
  creatorUserId: string;
  creatorType: SupportCreatorTypeValue;
  creatorCustomerId: string | null;
  creatorParentCustomerId: string | null;
  assignedOwnerId: string | null;
  assignedTenantStaffId: string | null;
  status: SupportTicketStatusValue;
};

async function buildPlatformActorFromOwner(
  ownerId: string,
  sessionId: string,
): Promise<PlatformSupportActor | null> {
  const db     = getControlDb();
  const access = await loadPlatformAccess(db, ownerId);
  if (!access.can("platform.support.view")) return null;

  const owner = await db.platformOwner.findUnique({
    where: { id: ownerId },
    select: { id: true, username: true, fullName: true, email: true, status: true },
  });
  if (!owner || owner.status !== "active") return null;

  return {
    kind: "platform_owner",
    participantType: "platform_owner",
    actorKey: buildSupportActorKey("platform_owner", owner.id, null),
    sessionId,
    ownerId: owner.id,
    username: owner.username,
    displayName: owner.fullName?.trim() || owner.username,
    email: owner.email,
    roleName: access.roleName ?? "Platform Owner",
    canViewAll: access.can("platform.support.view_all"),
    canReply: access.can("platform.support.reply"),
    canAssign: access.can("platform.support.assign"),
    canManageStatus: access.can("platform.support.manage_status"),
    canConfig: access.can("platform.support.config"),
  };
}

/**
 * Description: Resolve an authenticated Platform Owner authorized for Support API/pages.
 * Input: None (reads host & `md_platform_session` cookie).
 * Output: PlatformSupportActor or null.
 * Use case: `/platform/support/**` and `/platform/api/support/**`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function resolvePlatformSupportActor(): Promise<PlatformSupportActor | null> {
  const host = (await headers()).get("host");
  if (!isPlatformHost(host, getEnv().platformBaseDomain)) return null;
  const session = await getPlatformSession();
  if (!session) return null;
  return buildPlatformActorFromOwner(session.owner.id, session.sessionId);
}

/**
 * Description: Resolve an authenticated Tenant Staff user (Tenant Admin or Sub-Tenant) authorized for Support.
 * Input: None (reads Host header & `md_tenant_session` cookie).
 * Output: TenantSupportActor or null.
 * Use case: `/tenant/support/**` and `/tenant/api/support/**`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function resolveTenantSupportActor(): Promise<TenantSupportActor | null> {
  const host = (await headers()).get("host");
  if (isPlatformHost(host, getEnv().platformBaseDomain)) return null;

  const accessHost = tenantAccessOf(await resolveHost(host));
  if (accessHost.access !== "allowed") return null;

  const token = (await cookies()).get(WORKSPACE_COOKIES.tenant.name)?.value;
  if (!token) return null;

  const tenantDb = await openTenantDatabase(accessHost.tenant.id);
  const user     = await validateUserSession(tenantDb, accessHost.tenant.id, "tenant", token);
  if (!user || user.customer) return null;

  const disabledModules = await getDisabledTenantModules(accessHost.tenant.id);
  const authz           = resolveWorkspaceAccess(user, "tenant", disabledModules);
  if (!authz.can("tenant.support.view")) return null;

  return {
    kind: "tenant_user",
    participantType: "tenant_user",
    actorKey: buildSupportActorKey("tenant_user", user.id, accessHost.tenant.id),
    sessionId: user.sessionId,
    tenantId: accessHost.tenant.id,
    tenantName: accessHost.tenant.name,
    tenantDomain: parseHostHeader(host) ?? accessHost.tenant.name,
    userId: user.id,
    name: user.name,
    email: user.email,
    isPrimary: user.isPrimary,
    roleName: user.role?.name ?? "Staff",
    canCreate: authz.can("tenant.support.create"),
    canReply: authz.can("tenant.support.reply"),
    canManage: authz.can("tenant.support.manage"),
    canConfig: authz.can("tenant.support.config"),
  };
}

/**
 * Description: Resolve an authenticated Customer or Sub-Customer authorized for Support.
 * Input: None (reads Host header & `md_customer_session` cookie).
 * Output: CustomerSupportActor or null.
 * Use case: `/customer/support/**` and `/customer/api/support/**`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function resolveCustomerSupportActor(): Promise<CustomerSupportActor | null> {
  const host = (await headers()).get("host");
  if (isPlatformHost(host, getEnv().platformBaseDomain)) return null;

  const accessHost = tenantAccessOf(await resolveHost(host));
  if (accessHost.access !== "allowed") return null;

  const token = (await cookies()).get(WORKSPACE_COOKIES.customer.name)?.value;
  if (!token) return null;

  const tenantDb = await openTenantDatabase(accessHost.tenant.id);
  const user     = await validateUserSession(tenantDb, accessHost.tenant.id, "customer", token);
  if (!user || !user.customer) return null;

  const disabledModules = await getDisabledTenantModules(accessHost.tenant.id);
  const authz           = resolveWorkspaceAccess(user, "customer", disabledModules);
  if (!authz.can("customer.support.view")) return null;

  return {
    kind: "customer_user",
    participantType: "customer_user",
    actorKey: buildSupportActorKey("customer_user", user.id, accessHost.tenant.id),
    sessionId: user.sessionId,
    tenantId: accessHost.tenant.id,
    tenantName: accessHost.tenant.name,
    tenantDomain: parseHostHeader(host) ?? accessHost.tenant.name,
    userId: user.id,
    name: user.name,
    email: user.email,
    customerId: user.customer.id,
    customerName: user.customer.name,
    parentCustomerId: user.customer.parentId,
    roleName: user.role?.name ?? "Customer",
    canCreate: authz.can("customer.support.create"),
    canReply: authz.can("customer.support.reply"),
  };
}

/**
 * Description: Resolve any panel's authenticated SupportActor given a declared panel string.
 * Input: Panel name (`platform` | `tenant` | `customer`).
 * Output: Verified SupportActor or null.
 * Use case: Shared API helpers & WS token minting endpoints.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function resolveSupportActorByPanel(panel: SupportPanel): Promise<SupportActor | null> {
  if (panel === "platform") return resolvePlatformSupportActor();
  if (panel === "tenant") return resolveTenantSupportActor();
  return resolveCustomerSupportActor();
}

/**
 * Description: Re-validate a WebSocket auth token live against PostgreSQL session, role, status, and module state.
 * Input: Verified WsAuthTokenClaims and normalized WebSocket HTTP Host header.
 * Output: Live SupportActor or null when session expired, suspended, wrong host, or permission revoked.
 * Use case: Standalone `ws` server authentication & periodic permission revalidation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function resolveLiveSupportActorFromClaims(
  claims: WsAuthTokenClaims,
  requestHost: string,
): Promise<SupportActor | null> {
  if (claims.host !== requestHost) return null;
  const now = new Date();
  const db  = getControlDb();

  if (claims.panel === "platform") {
    if (!isPlatformHost(requestHost, getEnv().platformBaseDomain)) return null;
    const idleCutoff = new Date(now.getTime() - 30 * 60 * 1000);
    const session    = await db.platformOwnerSession.findFirst({
      where: {
        id: claims.sessionId,
        ownerId: claims.userId,
        expiresAt: { gt: now },
        lastUsedAt: { gt: idleCutoff },
        owner: { status: "active" },
      },
      select: { id: true, ownerId: true },
    });
    if (!session) return null;
    return buildPlatformActorFromOwner(session.ownerId, session.id);
  }

  if (!claims.tenantId || isPlatformHost(requestHost, getEnv().platformBaseDomain)) return null;
  const hostResolution = await resolveHost(requestHost);
  const tenantAccess   = tenantAccessOf(hostResolution);
  if (tenantAccess.access !== "allowed" || tenantAccess.tenant.id !== claims.tenantId) return null;

  const tenantDb   = await openTenantDatabase(claims.tenantId);
  const idleCutoff = new Date(now.getTime() - 30 * 60 * 1000);
  const area       = claims.panel;
  const session    = await tenantDb.userSession.findFirst({
    where: {
      id: claims.sessionId,
      userId: claims.userId,
      area,
      expiresAt: { gt: now },
      lastUsedAt: { gt: idleCutoff },
      user:
        area === "tenant"
          ? { status: "active", customerId: null }
          : {
              status: "active",
              customer: {
                is: {
                  status: "active",
                  OR: [{ parentId: null }, { parent: { is: { status: "active" } } }],
                },
              },
            },
    },
    select: {
      id: true,
      impersonatedByOwnerId: true,
      user: {
        select: {
          id: true,
          name: true,
          username: true,
          email: true,
          createdAt: true,
          isPrimary: true,
          customer: { select: { id: true, type: true, name: true, parentId: true } },
          roleAssignment: {
            select: {
              role: {
                select: {
                  id: true,
                  name: true,
                  domain: true,
                  status: true,
                  systemKey: true,
                  ownerCustomerId: true,
                  permissions: { select: { permission: { select: { key: true } } } },
                },
              },
            },
          },
        },
      },
    },
  });
  if (!session) return null;

  const assigned        = session.user.roleAssignment?.role ?? null;
  const disabledModules = await getDisabledTenantModules(claims.tenantId);
  const workspaceUser   = {
    sessionId: session.id,
    id: session.user.id,
    name: session.user.name,
    username: session.user.username,
    email: session.user.email,
    createdAt: session.user.createdAt,
    isPrimary: session.user.isPrimary,
    impersonatedByOwnerId: area === "tenant" ? session.impersonatedByOwnerId : null,
    role: assigned
      ? {
          id: assigned.id,
          name: assigned.name,
          domain: assigned.domain,
          status: assigned.status,
          systemKey: assigned.systemKey,
          ownerCustomerId: assigned.ownerCustomerId,
          permissionKeys: assigned.permissions.map((p) => p.permission.key),
        }
      : null,
    customer: area === "customer" && session.user.customer ? session.user.customer : null,
  };

  if (area === "tenant") {
    const authz = resolveWorkspaceAccess(workspaceUser, "tenant", disabledModules);
    if (!authz.can("tenant.support.view")) return null;
    return {
      kind: "tenant_user",
      participantType: "tenant_user",
      actorKey: buildSupportActorKey("tenant_user", workspaceUser.id, claims.tenantId),
      sessionId: session.id,
      tenantId: claims.tenantId,
      tenantName: tenantAccess.tenant.name,
      tenantDomain: requestHost,
      userId: workspaceUser.id,
      name: workspaceUser.name,
      email: workspaceUser.email,
      isPrimary: workspaceUser.isPrimary,
      roleName: workspaceUser.role?.name ?? "Staff",
      canCreate: authz.can("tenant.support.create"),
      canReply: authz.can("tenant.support.reply"),
      canManage: authz.can("tenant.support.manage"),
      canConfig: authz.can("tenant.support.config"),
    };
  }

  if (!workspaceUser.customer) return null;
  const authz = resolveWorkspaceAccess(workspaceUser, "customer", disabledModules);
  if (!authz.can("customer.support.view")) return null;
  return {
    kind: "customer_user",
    participantType: "customer_user",
    actorKey: buildSupportActorKey("customer_user", workspaceUser.id, claims.tenantId),
    sessionId: session.id,
    tenantId: claims.tenantId,
    tenantName: tenantAccess.tenant.name,
    tenantDomain: requestHost,
    userId: workspaceUser.id,
    name: workspaceUser.name,
    email: workspaceUser.email,
    customerId: workspaceUser.customer.id,
    customerName: workspaceUser.customer.name,
    parentCustomerId: workspaceUser.customer.parentId,
    roleName: workspaceUser.role?.name ?? "Customer",
    canCreate: authz.can("customer.support.create"),
    canReply: authz.can("customer.support.reply"),
  };
}

// ---------------------------------------------------------------------------
// Ticket Authorization Predicates

/**
 * Description: Determine whether an actor may view a ticket and its private chat conversation.
 * Input: SupportActor and TicketAuthSubject.
 * Output: True ONLY if tenant, hierarchy (Scenario 1 vs 2), assignment, and RBAC rules allow access.
 * Use case: Every ticket read, chat subscribe, message send, receipt ack, and attachment download.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function canViewSupportTicket(actor: SupportActor, ticket: TicketAuthSubject): boolean {
  if (actor.kind === "platform_owner") {
    return actor.canViewAll || ticket.assignedOwnerId === actor.ownerId;
  }

  // Absolute tenant isolation across all tenant and customer portals.
  if (ticket.tenantId !== actor.tenantId) return false;

  if (actor.kind === "tenant_user") {
    // Scenario 1: Tenant Admin tickets are strictly private to the Tenant Admin + Platform Owners.
    if (ticket.creatorType === "tenant_admin") {
      return actor.isPrimary;
    }
    // Scenario 2: Sub-Tenant / Customer / Sub-Customer tickets.
    if (actor.isPrimary) return true;
    if (ticket.creatorUserId === actor.userId) return true;
    if (ticket.assignedTenantStaffId === actor.userId) return true;
    return actor.canManage;
  }

  // Customer / Sub-Customer: NEVER sees Tenant Admin or Sub-Tenant tickets.
  if (ticket.creatorType === "tenant_admin" || ticket.creatorType === "sub_tenant") {
    return false;
  }

  if (actor.parentCustomerId === null) {
    // Main Customer sees own tickets and their own Sub-Customers' tickets.
    return (
      ticket.creatorCustomerId === actor.customerId ||
      ticket.creatorParentCustomerId === actor.customerId
    );
  }

  // Sub-Customer sees only their own Sub-Customer tickets.
  return ticket.creatorCustomerId === actor.customerId;
}

/**
 * Description: Determine whether an actor may post a message in a ticket's chat.
 * Input: SupportActor and TicketAuthSubject.
 * Output: True when actor can view the ticket, holds reply permission, and ticket is not settled/rejected.
 * Use case: Chat composer enablement and message POST backend enforcement.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function canReplyToSupportTicket(actor: SupportActor, ticket: TicketAuthSubject): boolean {
  if (!canViewSupportTicket(actor, ticket)) return false;
  if (ticket.status === "settled" || ticket.status === "rejected") return false;
  return actor.canReply;
}

/**
 * Description: Determine whether an actor may transition a ticket's status or reopen a settled ticket.
 * Input: SupportActor and TicketAuthSubject.
 * Output: True for authorized Platform Owners, and for Tenant Admin / `tenant.support.manage` on Scenario 2 tickets.
 * Use case: Status controls and reopen approval.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function canManageSupportTicketStatus(actor: SupportActor, ticket: TicketAuthSubject): boolean {
  if (!canViewSupportTicket(actor, ticket)) return false;
  if (actor.kind === "platform_owner") return actor.canManageStatus;
  if (actor.kind === "tenant_user") {
    if (ticket.creatorType === "tenant_admin") return false;
    return actor.isPrimary || actor.canManage;
  }
  return false;
}

/**
 * Description: Determine whether an actor may assign/reassign the Platform Owner on a ticket.
 * Input: SupportActor and TicketAuthSubject.
 * Output: True only for authorized Platform Owners with `platform.support.assign`.
 * Use case: Platform Owner ticket assignment & reassignment.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function canAssignSupportTicketPlatform(actor: SupportActor, ticket: TicketAuthSubject): boolean {
  return actor.kind === "platform_owner" && canViewSupportTicket(actor, ticket) && actor.canAssign;
}

/**
 * Description: Determine whether an actor may assign an internal Tenant Staff member on a Scenario 2 ticket.
 * Input: SupportActor and TicketAuthSubject.
 * Output: True for Tenant Admin / `tenant.support.manage` on non-Tenant-Admin tickets.
 * Use case: Scenario 2 sub-tenant routing.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function canAssignSupportTicketTenantStaff(actor: SupportActor, ticket: TicketAuthSubject): boolean {
  if (actor.kind !== "tenant_user") return false;
  if (!canViewSupportTicket(actor, ticket)) return false;
  if (ticket.creatorType === "tenant_admin") return false;
  return actor.isPrimary || actor.canManage;
}

/**
 * Description: Determine whether the ticket requester side may request reopening a settled ticket.
 * Input: SupportActor and TicketAuthSubject.
 * Output: True when ticket is `settled` and actor is the creator (or Main Customer of Sub-Customer creator).
 * Use case: Controlled reopening workflow for settled tickets.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function canRequestTicketReopen(actor: SupportActor, ticket: TicketAuthSubject): boolean {
  if (ticket.status !== "settled") return false;
  if (!canViewSupportTicket(actor, ticket)) return false;
  if (actor.kind === "platform_owner") return false;
  if (actor.kind === "tenant_user") {
    return ticket.creatorUserId === actor.userId;
  }
  return (
    ticket.creatorUserId === actor.userId ||
    ticket.creatorCustomerId === actor.customerId ||
    (actor.parentCustomerId === null && ticket.creatorParentCustomerId === actor.customerId)
  );
}

/**
 * Description: Map a SupportActor to its SupportParticipantTypeValue and user UUID.
 * Input: SupportActor.
 * Output: `{ participantType, userId, displayName, roleName }`.
 * Use case: Recording message senders, receipts, activity entries, and assignments.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function getActorIdentitySummary(actor: SupportActor): {
  participantType: Exclude<SupportParticipantTypeValue, "system">;
  userId: string;
  displayName: string;
  roleName: string;
} {
  if (actor.kind === "platform_owner") {
    return {
      participantType: "platform_owner",
      userId: actor.ownerId,
      displayName: actor.displayName,
      roleName: actor.roleName,
    };
  }
  return {
    participantType: actor.participantType,
    userId: actor.userId,
    displayName: actor.name,
    roleName: actor.roleName,
  };
}
