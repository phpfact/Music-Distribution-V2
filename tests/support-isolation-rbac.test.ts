/**
 * Enterprise Multi-Tenant & 4-Tier Support RBAC / Isolation Tests:
 * - Scenario 1 (Tenant Admin creator): strict isolation from Sub-Tenants, Customers, Sub-Customers, & other Tenants.
 * - Scenario 2 (Sub-Tenant / Customer / Sub-Customer): shared access with Tenant Admin + Platform Owners.
 * - Sub-Customer hierarchy: Main Customer can view & reply to own Sub-Customers' tickets (cannot settle/reject/assign).
 * - Platform Owner assignment & reassignment: restricted owner gains access on assign and IMMEDIATELY loses access on reassign.
 * - Status lifecycle: mandatory settlement summary & rejection reason, locked chat on settled/rejected, reopen request + reopen flow.
 */
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildSupportActorKey } from "@/lib/support/realtime";
import type {
  CustomerSupportActor,
  PlatformSupportActor,
  TenantSupportActor,
} from "@/lib/support/auth";
import { getActiveSupportFormConfig, invalidateSupportConfigCache } from "@/lib/support/config-service";
import { sendSupportMessage } from "@/lib/support/chat-service";
import {
  assignSupportTicketPlatformOwner,
  createSupportTicket,
  getSupportTicketDetail,
  listSupportTickets,
  requestSupportTicketReopen,
  transitionSupportTicketStatus,
} from "@/lib/support/ticket-service";
import { closeAppDatabase, closeAppRedis } from "./support/app-connections";
import {
  clearPlatformTables,
  clearTenantTables,
  connectToTestDatabase,
  insertOwner,
  insertPlatformRole,
  masterPlatformRoleId,
} from "./support/postgres";
import { closeRbacTenant, insertCustomer, insertUser, openRbacTenant, suffix, type RbacTenant } from "./support/rbac";
import { TenantResources } from "./support/tenant-resources";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 240_000 });

const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";

let control: Client;
let resources: TenantResources;
let ownerSuperId: string;
let ownerAgent1Id: string;
let ownerAgent2Id: string;
let tenantA: RbacTenant;
let tenantB: RbacTenant;

function makePlatformActor(id: string, username: string, viewAll: boolean): PlatformSupportActor {
  return {
    kind: "platform_owner",
    participantType: "platform_owner",
    actorKey: buildSupportActorKey("platform_owner", id, null),
    sessionId: randomUUID(),
    ownerId: id,
    username,
    displayName: username,
    email: `${username}@platform.test`,
    roleName: viewAll ? "Master Platform" : "Support Agent",
    canViewAll: viewAll,
    canReply: true,
    canAssign: viewAll,
    canManageStatus: viewAll,
    canConfig: viewAll,
  };
}

function makeTenantActor(
  t: RbacTenant,
  userId: string,
  name: string,
  opts: { isPrimary: boolean; canManage?: boolean },
): TenantSupportActor {
  return {
    kind: "tenant_user",
    participantType: "tenant_user",
    actorKey: buildSupportActorKey("tenant_user", userId, t.tenant.id),
    sessionId: randomUUID(),
    tenantId: t.tenant.id,
    tenantName: t.tenant.name,
    tenantDomain: `${t.tenant.id.slice(0, 8)}.test`,
    userId,
    name,
    email: `${userId.slice(0, 8)}@tenant.test`,
    isPrimary: opts.isPrimary,
    roleName: opts.isPrimary ? "Master Tenant" : "Staff",
    canCreate: true,
    canReply: true,
    canManage: opts.canManage ?? opts.isPrimary,
    canConfig: opts.isPrimary,
  };
}

function makeCustomerActor(
  t: RbacTenant,
  userId: string,
  customerId: string,
  parentCustomerId: string | null,
  name: string,
): CustomerSupportActor {
  return {
    kind: "customer_user",
    participantType: "customer_user",
    actorKey: buildSupportActorKey("customer_user", userId, t.tenant.id),
    sessionId: randomUUID(),
    tenantId: t.tenant.id,
    tenantName: t.tenant.name,
    tenantDomain: `${t.tenant.id.slice(0, 8)}.test`,
    userId,
    name,
    email: `${userId.slice(0, 8)}@cust.test`,
    customerId,
    customerName: name,
    parentCustomerId,
    roleName: parentCustomerId ? "Sub-Customer" : "Master Customer",
    canCreate: true,
    canReply: true,
  };
}

beforeAll(async () => {
  control = await connectToTestDatabase();
  await clearPlatformTables(control);
  await clearTenantTables(control);
  await invalidateSupportConfigCache("platform", null);
  resources = await TenantResources.open(control);

  const masterRoleId = await masterPlatformRoleId(control);
  const agentRoleId  = await insertPlatformRole(control, {
    name: `Agent-${suffix()}`,
    permissionKeys: ["platform.support.view", "platform.support.reply"],
  });

  ownerSuperId  = await insertOwner(control, { username: `sup-m-${suffix()}`, passwordHash: HASH, roleId: masterRoleId });
  ownerAgent1Id = await insertOwner(control, { username: `sup-a1-${suffix()}`, passwordHash: HASH, roleId: agentRoleId });
  ownerAgent2Id = await insertOwner(control, { username: `sup-a2-${suffix()}`, passwordHash: HASH, roleId: agentRoleId });

  tenantA = await openRbacTenant("isoa", ownerSuperId);
  tenantB = await openRbacTenant("isob", ownerSuperId);
});

afterAll(async () => {
  await closeRbacTenant(tenantA);
  await closeRbacTenant(tenantB);
  await clearTenantTables(control);
  await clearPlatformTables(control);
  await resources.cleanup();
  await control.end();
  await closeAppDatabase();
  await closeAppRedis();
});

describe("multi-tenant 4-tier isolation & RBAC", () => {
  it("enforces Scenario 1: Tenant Admin ticket is visible only to creator Tenant Admin and Platform Owners", async () => {
    const tAdminA = makeTenantActor(tenantA, tenantA.adminId, "Tenant A Admin", { isPrimary: true });
    const tAdminB = makeTenantActor(tenantB, tenantB.adminId, "Tenant B Admin", { isPrimary: true });

    const subTenantAId = await insertUser(tenantA.rt, { handle: "subta" });
    const subTenantA   = makeTenantActor(tenantA, subTenantAId, "Sub-Tenant A", { isPrimary: false, canManage: true });

    const custAId     = await insertCustomer(tenantA.rt, "Customer A", null);
    const custAUserId = await insertUser(tenantA.rt, { handle: "custa", customerId: custAId });
    const custA       = makeCustomerActor(tenantA, custAUserId, custAId, null, "Customer A");

    const superOwner  = makePlatformActor(ownerSuperId, "master", true);

    const platCfg = await getActiveSupportFormConfig("platform", null);
    const created = await createSupportTicket(tAdminA, {
      subject: "Platform payout delay on Tenant A",
      description: "Scenario 1 confidential admin support request.",
      categoryId: platCfg.categories[0]!.id,
      fields: { priority: "urgent", ticket_type: "payment-issue" },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.ticketNumber).toMatch(/^SUP-\d{4}-\d{6}$/);

    // Creator (Tenant A Admin) & Super Platform Owner CAN access.
    const adminDetail = await getSupportTicketDetail(tAdminA, created.ticketId);
    expect(adminDetail?.ticket.configScope).toBe("platform");
    expect(adminDetail?.capabilities.canManageStatus).toBe(false); // Tenant Admin cannot settle own Scenario 1 ticket!
    expect(adminDetail?.capabilities.canReply).toBe(true);

    const ownerDetail = await getSupportTicketDetail(superOwner, created.ticketId);
    expect(ownerDetail?.ticket.id).toBe(created.ticketId);
    expect(ownerDetail?.capabilities.canManageStatus).toBe(true);

    // Strictly HIDDEN from Tenant A Sub-Tenant (even with canManage!), Tenant A Customer, and Tenant B!
    expect(await getSupportTicketDetail(subTenantA, created.ticketId)).toBeNull();
    expect(await getSupportTicketDetail(custA, created.ticketId)).toBeNull();
    expect(await getSupportTicketDetail(tAdminB, created.ticketId)).toBeNull();

    expect((await sendSupportMessage(subTenantA, created.ticketId, { body: "snooping" })).ok).toBe(false);
    expect((await sendSupportMessage(custA, created.ticketId, { body: "snooping" })).ok).toBe(false);
    expect((await sendSupportMessage(tAdminB, created.ticketId, { body: "snooping" })).ok).toBe(false);

    const subList = await listSupportTickets(subTenantA);
    expect(subList.items.some((t) => t.id === created.ticketId)).toBe(false);
  });

  it("enforces Scenario 2 + Customer Hierarchy + Immediate Assignment Revocation + Settled Reopen Workflow", async () => {
    const tAdminA = makeTenantActor(tenantA, tenantA.adminId, "Tenant A Admin", { isPrimary: true });
    const superOwner = makePlatformActor(ownerSuperId, "master", true);
    const agent1     = makePlatformActor(ownerAgent1Id, "agent1", false);
    const agent2     = makePlatformActor(ownerAgent2Id, "agent2", false);

    const mainCustId     = await insertCustomer(tenantA.rt, "Label Main", null);
    const mainCustUserId = await insertUser(tenantA.rt, { handle: "labelmain", customerId: mainCustId });
    const mainCust       = makeCustomerActor(tenantA, mainCustUserId, mainCustId, null, "Label Main");

    const subCustId     = await insertCustomer(tenantA.rt, "Artist Sub", mainCustId);
    const subCustUserId = await insertUser(tenantA.rt, { handle: "artistsub", customerId: subCustId });
    const subCust       = makeCustomerActor(tenantA, subCustUserId, subCustId, mainCustId, "Artist Sub");

    const otherCustId     = await insertCustomer(tenantA.rt, "Other Label", null);
    const otherCustUserId = await insertUser(tenantA.rt, { handle: "otherlbl", customerId: otherCustId });
    const otherCust       = makeCustomerActor(tenantA, otherCustUserId, otherCustId, null, "Other Label");

    // Sub-Customer creates ticket -> uses Tenant A's exclusive config
    const tCfgA = await getActiveSupportFormConfig("tenant", tenantA.tenant.id);
    const res   = await createSupportTicket(subCust, {
      subject: "UPC barcode error on my single",
      description: "Cannot upload track due to UPC conflict.",
      categoryId: tCfgA.categories[2]!.id,
      fields: { priority: "high", ticket_type: "technical-issue" },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Visible to: Sub-Customer, Parent Main Customer, Tenant A Admin, Super Platform Owner.
    // Hidden from: Other Label in Tenant A, AND Unassigned Restricted Agent 1!
    expect((await getSupportTicketDetail(subCust, res.ticketId))?.ticket.id).toBe(res.ticketId);

    const parentDetail = await getSupportTicketDetail(mainCust, res.ticketId);
    expect(parentDetail?.capabilities.canReply).toBe(true);
    expect(parentDetail?.capabilities.canManageStatus).toBe(false);

    expect((await getSupportTicketDetail(tAdminA, res.ticketId))?.capabilities.canManageStatus).toBe(true);
    expect((await getSupportTicketDetail(otherCust, res.ticketId))).toBeNull();
    expect((await getSupportTicketDetail(agent1, res.ticketId))).toBeNull();

    // Assign to Restricted Agent 1 -> Agent 1 immediately gains access!
    const assign1 = await assignSupportTicketPlatformOwner(superOwner, res.ticketId, {
      ownerId: ownerAgent1Id,
      reason: "Routing to Tech Agent 1",
    });
    expect(assign1.ok).toBe(true);
    expect((await getSupportTicketDetail(agent1, res.ticketId))?.capabilities.canReply).toBe(true);
    expect((await sendSupportMessage(agent1, res.ticketId, { body: "Investigating now." })).ok).toBe(true);

    // Reassign to Restricted Agent 2 -> Agent 1 IMMEDIATELY loses access!
    const assign2 = await assignSupportTicketPlatformOwner(superOwner, res.ticketId, {
      ownerId: ownerAgent2Id,
      reason: "Escalating to Agent 2",
    });
    expect(assign2.ok).toBe(true);
    expect(await getSupportTicketDetail(agent1, res.ticketId)).toBeNull();
    expect((await sendSupportMessage(agent1, res.ticketId, { body: "Should be blocked!" })).ok).toBe(false);
    expect((await getSupportTicketDetail(agent2, res.ticketId))?.ticket.id).toBe(res.ticketId);

    // Settle ticket (requires non-empty resolution summary)
    expect(
      (await transitionSupportTicketStatus(tAdminA, res.ticketId, { targetStatus: "settled", reason: "" })).ok,
    ).toBe(false);
    expect(
      (
        await transitionSupportTicketStatus(tAdminA, res.ticketId, {
          targetStatus: "settled",
          reason: "Cleared UPC conflict and reprocessed audio.",
        })
      ).ok,
    ).toBe(true);

    // Chat MUST be locked while settled!
    const blockedReply = await sendSupportMessage(subCust, res.ticketId, { body: "Hello after settle" });
    expect(blockedReply.ok).toBe(false);

    // Direct status change without isReopen must fail
    expect(
      (await transitionSupportTicketStatus(tAdminA, res.ticketId, { targetStatus: "in_progress" })).ok,
    ).toBe(false);

    // Creator requests reopen -> Tenant Admin or Platform Owner reopens cleanly -> chat unlocks!
    expect((await requestSupportTicketReopen(subCust, res.ticketId, "UPC recurred on side B track")).ok).toBe(true);
    expect(
      (
        await transitionSupportTicketStatus(superOwner, res.ticketId, {
          targetStatus: "in_progress",
          isReopen: true,
          reason: "Reopened after customer report.",
        })
      ).ok,
    ).toBe(true);

    const unlockedReply = await sendSupportMessage(subCust, res.ticketId, { body: "Thanks for reopening!" });
    expect(unlockedReply.ok).toBe(true);

    // Rejected tickets remain permanently locked!
    const rejRes = await createSupportTicket(subCust, {
      subject: "Duplicate spam test ticket",
      description: "Will be rejected permanently.",
      categoryId: tCfgA.categories[0]!.id,
      fields: { priority: "low", ticket_type: "question" },
    });
    expect(rejRes.ok).toBe(true);
    if (!rejRes.ok) return;

    expect(
      (
        await transitionSupportTicketStatus(superOwner, rejRes.ticketId, {
          targetStatus: "rejected",
          reason: "Duplicate ticket already handled.",
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await transitionSupportTicketStatus(superOwner, rejRes.ticketId, {
          targetStatus: "in_progress",
          isReopen: true,
          reason: "Cannot reopen rejected",
        })
      ).ok,
    ).toBe(false);
  });
});
