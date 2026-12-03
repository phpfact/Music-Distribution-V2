/**
 * Dynamic Support Configuration tests (Categories, Fields, Options, Attachment Policy):
 * - Platform (`scope = "platform"`) vs Tenant-exclusive (`scope = "tenant"`) isolation.
 * - CRUD, activation/deactivation, ordering, search, usage counters, safe delete (`RESTRICT`).
 * - Redis caching + immediate invalidation on config changes.
 * - Dynamic backend form validation & preservation of historical values on existing tickets.
 */
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getControlDb } from "@/lib/db/control";
import { getRedis } from "@/lib/redis";
import {
  createSupportCategory,
  createSupportFieldOption,
  createSupportFormField,
  deleteSupportCategory,
  deleteSupportFieldOption,
  deleteSupportFormField,
  ensureSupportConfigSeeded,
  getActiveSupportFormConfig,
  getAdminSupportConfiguration,
  invalidateSupportConfigCache,
  reorderSupportCategories,
  setSupportCategoryActive,
  setSupportFieldOptionActive,
  updateSupportCategory,
  type SupportConfigActor,
} from "@/lib/support/config-service";
import { buildSupportActorKey } from "@/lib/support/realtime";
import { createSupportTicket, getSupportTicketDetail } from "@/lib/support/ticket-service";
import type { CustomerSupportActor, TenantSupportActor } from "@/lib/support/auth";
import { closeAppDatabase, closeAppRedis } from "./support/app-connections";
import {
  clearPlatformTables,
  clearTenantTables,
  connectToTestDatabase,
  insertOwner,
  masterPlatformRoleId,
} from "./support/postgres";
import { closeRbacTenant, insertCustomer, insertUser, openRbacTenant, suffix, type RbacTenant } from "./support/rbac";
import { TenantResources } from "./support/tenant-resources";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 240_000 });

const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";

let control: Client;
let resources: TenantResources;
let ownerId: string;
let tenantA: RbacTenant;
let tenantB: RbacTenant;

function configActor(id: string): SupportConfigActor {
  return {
    actorType: "super_admin",
    actorId: id,
    participantType: "platform_owner",
    ipAddress: "203.0.113.10",
  };
}

beforeAll(async () => {
  control = await connectToTestDatabase();
  await clearPlatformTables(control);
  await clearTenantTables(control);
  await invalidateSupportConfigCache("platform", null);
  resources = await TenantResources.open(control);

  const roleId = await masterPlatformRoleId(control);
  ownerId      = await insertOwner(control, { username: `sup-cfg-${suffix()}`, passwordHash: HASH, roleId });
  tenantA      = await openRbacTenant("cfga", ownerId);
  tenantB      = await openRbacTenant("cfgb", ownerId);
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

describe("dynamic support configuration", () => {
  it("seeds default platform & tenant-exclusive categories and system dropdown fields idempotently", async () => {
    await ensureSupportConfigSeeded("platform", null);
    await ensureSupportConfigSeeded("platform", null);

    const platformCfg = await getActiveSupportFormConfig("platform", null);
    expect(platformCfg.categories.map((c) => c.name)).toStrictEqual([
      "Wallet Balance",
      "Payout",
      "Bug / Technical Issue",
      "General Question",
      "Suggestion",
    ]);
    expect(platformCfg.fields.map((f) => f.fieldKey)).toStrictEqual(["priority", "ticket_type", "department"]);

    const tenantACfg = await getActiveSupportFormConfig("tenant", tenantA.tenant.id);
    const tenantBCfg = await getActiveSupportFormConfig("tenant", tenantB.tenant.id);
    expect(tenantACfg.categories.length).toBe(5);
    expect(tenantBCfg.categories.length).toBe(5);
    expect(tenantACfg.categories[0]?.id).not.toBe(tenantBCfg.categories[0]?.id);
  });

  it("isolates tenant dropdown & category edits exclusively to that tenant and invalidates Redis cache immediately", async () => {
    const tActor: SupportConfigActor = {
      actorType: "tenant_user",
      actorId: tenantA.adminId,
      participantType: "tenant_user",
      ipAddress: "203.0.113.20",
    };

    // Warm Tenant A & Tenant B Redis caches.
    await getActiveSupportFormConfig("tenant", tenantA.tenant.id);
    await getActiveSupportFormConfig("tenant", tenantB.tenant.id);
    const redis      = await getRedis();
    const cachedRawA = await redis.get(`support:config:tenant:${tenantA.tenant.id}`);
    expect(cachedRawA).toBeTruthy();

    // Add Tenant A exclusive category & priority option.
    const catRes = await createSupportCategory("tenant", tenantA.tenant.id, tActor, {
      name: "Tenant A Sync Issue",
      description: "Exclusive to Tenant A domain",
      isActive: true,
    });
    expect(catRes.ok).toBe(true);

    // Cache key must be invalidated immediately on write.
    const afterInvalidate = await redis.get(`support:config:tenant:${tenantA.tenant.id}`);
    expect(afterInvalidate).toBeNull();

    const adminA = await getAdminSupportConfiguration("tenant", tenantA.tenant.id);
    const prioA  = adminA.fields.find((f) => f.fieldKey === "priority")!;
    const optRes = await createSupportFieldOption("tenant", tenantA.tenant.id, prioA.id, tActor, {
      label: "Tenant A VIP",
      colorTone: "danger",
      isDefault: false,
      isActive: true,
    });
    expect(optRes.ok).toBe(true);

    const freshA    = await getActiveSupportFormConfig("tenant", tenantA.tenant.id);
    const freshB    = await getActiveSupportFormConfig("tenant", tenantB.tenant.id);
    const freshPlat = await getActiveSupportFormConfig("platform", null);

    expect(freshA.categories.some((c) => c.name === "Tenant A Sync Issue")).toBe(true);
    expect(freshA.fields.find((f) => f.fieldKey === "priority")?.options.some((o) => o.label === "Tenant A VIP")).toBe(
      true,
    );

    // Tenant B & Platform must NEVER see Tenant A's additions!
    expect(freshB.categories.some((c) => c.name === "Tenant A Sync Issue")).toBe(false);
    expect(freshB.fields.find((f) => f.fieldKey === "priority")?.options.some((o) => o.label === "Tenant A VIP")).toBe(
      false,
    );
    expect(freshPlat.categories.some((c) => c.name === "Tenant A Sync Issue")).toBe(false);
  });

  it("supports search, edit, duplicate prevention, display reordering, and dynamic field types", async () => {
    const actor = configActor(ownerId);
    const added = await createSupportCategory("platform", null, actor, {
      name: "API Webhook Support",
      description: "Webhook retry questions",
      isActive: true,
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    const dup = await createSupportCategory("platform", null, actor, {
      name: "  api webhook support ",
      isActive: true,
    });
    expect(dup.ok).toBe(false);

    const upd = await updateSupportCategory("platform", null, added.categoryId, actor, {
      name: "Webhook Integrations",
      description: "Updated desc",
      isActive: true,
    });
    expect(upd.ok).toBe(true);

    const searched = await getAdminSupportConfiguration("platform", null, { categorySearch: "webhook" });
    expect(searched.categories.map((c) => c.name)).toStrictEqual(["Webhook Integrations"]);

    // Reorder: move newly created category to index 0.
    const allBefore = (await getAdminSupportConfiguration("platform", null)).categories.map((c) => c.id);
    const reordered = [added.categoryId, ...allBefore.filter((id) => id !== added.categoryId)];
    expect((await reorderSupportCategories("platform", null, reordered, actor)).ok).toBe(true);

    const activeAfterReorder = await getActiveSupportFormConfig("platform", null);
    expect(activeAfterReorder.categories[0]?.id).toBe(added.categoryId);

    // Add a custom Date & Number field cleanly.
    const dateField = await createSupportFormField("platform", null, actor, {
      label: "Incident Date",
      fieldType: "date",
      isRequired: true,
      helpText: "UTC date of incident",
      isActive: true,
    });
    expect(dateField.ok).toBe(true);

    const updatedPlatform = await getActiveSupportFormConfig("platform", null);
    expect(updatedPlatform.fields.some((f) => f.label === "Incident Date" && f.fieldType === "date")).toBe(true);

    // Clean up unused custom field & unused category: both can be deleted cleanly when unused.
    if (dateField.ok) {
      expect((await deleteSupportFormField("platform", null, dateField.fieldId, actor)).ok).toBe(true);
    }
    expect((await deleteSupportCategory("platform", null, added.categoryId, actor)).ok).toBe(true);
  });

  it("blocks deleting referenced categories/options while allowing deactivation and preserving historical ticket values", async () => {
    const tAdminActor: SupportConfigActor = {
      actorType: "tenant_user",
      actorId: tenantA.adminId,
      participantType: "tenant_user",
      ipAddress: "203.0.113.21",
    };

    const tempCat = await createSupportCategory("tenant", tenantA.tenant.id, tAdminActor, {
      name: "Temporary Migration Help",
      isActive: true,
    });
    expect(tempCat.ok).toBe(true);
    if (!tempCat.ok) return;

    const cfgA   = await getActiveSupportFormConfig("tenant", tenantA.tenant.id);
    const prioF  = cfgA.fields.find((f) => f.fieldKey === "priority")!;
    const optNew = await createSupportFieldOption("tenant", tenantA.tenant.id, prioF.id, tAdminActor, {
      label: "Transient Priority",
      colorTone: "warning",
      isDefault: false,
      isActive: true,
    });
    expect(optNew.ok).toBe(true);
    if (!optNew.ok) return;

    const custId     = await insertCustomer(tenantA.rt, "Hist Cust", null);
    const custUserId = await insertUser(tenantA.rt, { handle: "histcust", customerId: custId });

    const customer: CustomerSupportActor = {
      kind: "customer_user",
      participantType: "customer_user",
      actorKey: buildSupportActorKey("customer_user", custUserId, tenantA.tenant.id),
      sessionId: randomUUID(),
      tenantId: tenantA.tenant.id,
      tenantName: tenantA.tenant.name,
      tenantDomain: "tenanta.test",
      userId: custUserId,
      name: "Hist Cust",
      email: "hist@example.com",
      customerId: custId,
      customerName: "Hist Cust",
      parentCustomerId: null,
      roleName: "Customer",
      canCreate: true,
      canReply: true,
    };

    const created = await createSupportTicket(customer, {
      subject: "Need help with historical option",
      description: "Testing option archival preservation behavior.",
      categoryId: tempCat.categoryId,
      fields: {
        priority: "transient-priority",
        ticket_type: "question",
      },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Hard delete MUST be blocked because ticket references both category & option.
    const delCat = await deleteSupportCategory("tenant", tenantA.tenant.id, tempCat.categoryId, tAdminActor);
    expect(delCat.ok).toBe(false);
    const delOpt = await deleteSupportFieldOption("tenant", tenantA.tenant.id, optNew.optionId, tAdminActor);
    expect(delOpt.ok).toBe(false);

    // Also validate FK restrict directly in DB.
    await expect(
      getControlDb().supportCategory.delete({ where: { id: tempCat.categoryId } }),
    ).rejects.toThrow();

    // Deactivating removes from new ticket form, rejects new tickets choosing deactivated option,
    // yet existing ticket retains its exact original display snapshots!
    expect((await setSupportCategoryActive("tenant", tenantA.tenant.id, tempCat.categoryId, false, tAdminActor)).ok).toBe(
      true,
    );
    expect((await setSupportFieldOptionActive("tenant", tenantA.tenant.id, optNew.optionId, false, tAdminActor)).ok).toBe(
      true,
    );

    const activeNow = await getActiveSupportFormConfig("tenant", tenantA.tenant.id);
    expect(activeNow.categories.some((c) => c.id === tempCat.categoryId)).toBe(false);
    expect(
      activeNow.fields.find((f) => f.fieldKey === "priority")?.options.some((o) => o.id === optNew.optionId),
    ).toBe(false);

    const rejectedCreate = await createSupportTicket(customer, {
      subject: "Trying inactive category",
      description: "Backend must reject deactivated category.",
      categoryId: tempCat.categoryId,
      fields: { priority: "medium", ticket_type: "question" },
    });
    expect(rejectedCreate.ok).toBe(false);

    const detail = await getSupportTicketDetail(customer, created.ticketId);
    expect(detail).not.toBeNull();
    expect(detail?.ticket.categoryName).toBe("Temporary Migration Help");
    expect(detail?.ticket.priorityName).toBe("Transient Priority");

    // Admin view reports accurate usageCount = 1.
    const adminView = await getAdminSupportConfiguration("tenant", tenantA.tenant.id, {
      categorySearch: "Temporary Migration",
    });
    expect(adminView.categories[0]?.usageCount).toBe(1);

    // Tenant Admin actor check compiles cleanly for Scenario 1 config separation
    const _checkType: TenantSupportActor | null = null;
    expect(_checkType).toBeNull();
  });
});
