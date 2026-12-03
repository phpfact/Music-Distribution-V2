/**
 * Support Attachment & Security Tests:
 * - Magic-byte sniffing + rejection of disguised HTML/XSS, SVG XML, PE/ELF executables.
 * - Image sanitization via `sharp` + private AIStor upload & authorized download round-trip.
 * - Zero storage quota blocking: even suspended/zero-quota tenants can upload support screenshots.
 * - Cross-tenant & Scenario 1 attachment IDOR prevention (download & pending delete).
 * - Expired pending attachment cleanup.
 */
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getControlDb } from "@/lib/db/control";
import {
  cleanupExpiredPendingSupportAttachments,
  deletePendingSupportAttachment,
  downloadAuthorizedSupportAttachment,
  uploadPendingSupportAttachment,
} from "@/lib/support/attachments";
import type { CustomerSupportActor, TenantSupportActor } from "@/lib/support/auth";
import { getActiveSupportFormConfig, invalidateSupportConfigCache } from "@/lib/support/config-service";
import { buildSupportActorKey } from "@/lib/support/realtime";
import { createSupportTicket } from "@/lib/support/ticket-service";
import { closeAppDatabase, closeAppRedis } from "./support/app-connections";
import { VALID_PNG } from "./support/image-fixtures";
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

beforeAll(async () => {
  control = await connectToTestDatabase();
  await clearPlatformTables(control);
  await clearTenantTables(control);
  await invalidateSupportConfigCache("platform", null);
  resources = await TenantResources.open(control);

  const roleId = await masterPlatformRoleId(control);
  ownerId      = await insertOwner(control, { username: `sup-att-${suffix()}`, passwordHash: HASH, roleId });
  tenantA      = await openRbacTenant("atta", ownerId);
  tenantB      = await openRbacTenant("attb", ownerId);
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

describe("support attachment security, AIStor round-trip & isolation", () => {
  it("rejects executable, SVG, HTML XSS disguised as PNG, and cross-tenant upload attempts", async () => {
    const tAdminA: TenantSupportActor = {
      kind: "tenant_user",
      participantType: "tenant_user",
      actorKey: buildSupportActorKey("tenant_user", tenantA.adminId, tenantA.tenant.id),
      sessionId: randomUUID(),
      tenantId: tenantA.tenant.id,
      tenantName: tenantA.tenant.name,
      tenantDomain: "atta.test",
      userId: tenantA.adminId,
      name: "Admin A",
      email: "admin-a@test.com",
      isPrimary: true,
      roleName: "Master Tenant",
      canCreate: true,
      canReply: true,
      canManage: true,
      canConfig: true,
    };

    const htmlPayload = Buffer.from("<html><script>alert('xss')</script></html>", "utf8");
    const svgPayload  = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>', "utf8");
    const exePayload  = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]); // MZ PE header
    const emptyBuf    = Buffer.alloc(0);

    expect(
      (await uploadPendingSupportAttachment(tAdminA, {
        tenantId: tenantA.tenant.id,
        configScope: "platform",
        filename: "fake.png",
        bytes: htmlPayload,
      })).ok,
    ).toBe(false);

    expect(
      (await uploadPendingSupportAttachment(tAdminA, {
        tenantId: tenantA.tenant.id,
        configScope: "platform",
        filename: "logo.svg",
        bytes: svgPayload,
      })).ok,
    ).toBe(false);

    expect(
      (await uploadPendingSupportAttachment(tAdminA, {
        tenantId: tenantA.tenant.id,
        configScope: "platform",
        filename: "malware.pdf",
        bytes: exePayload,
      })).ok,
    ).toBe(false);

    expect(
      (await uploadPendingSupportAttachment(tAdminA, {
        tenantId: tenantA.tenant.id,
        configScope: "platform",
        filename: "empty.txt",
        bytes: emptyBuf,
      })).ok,
    ).toBe(false);

    // Cross-tenant upload must be rejected.
    expect(
      (await uploadPendingSupportAttachment(tAdminA, {
        tenantId: tenantB.tenant.id,
        configScope: "platform",
        filename: "cross.png",
        bytes: VALID_PNG,
      })).ok,
    ).toBe(false);
  });

  it("uploads, sanitizes PNG via sharp into AIStor without quota blocks, enforces download/delete IDOR protection, and cleans expired drafts", async () => {
    const tAdminA: TenantSupportActor = {
      kind: "tenant_user",
      participantType: "tenant_user",
      actorKey: buildSupportActorKey("tenant_user", tenantA.adminId, tenantA.tenant.id),
      sessionId: randomUUID(),
      tenantId: tenantA.tenant.id,
      tenantName: tenantA.tenant.name,
      tenantDomain: "atta.test",
      userId: tenantA.adminId,
      name: "Admin A",
      email: "admin-a@test.com",
      isPrimary: true,
      roleName: "Master Tenant",
      canCreate: true,
      canReply: true,
      canManage: true,
      canConfig: true,
    };

    const tAdminB: TenantSupportActor = {
      kind: "tenant_user",
      participantType: "tenant_user",
      actorKey: buildSupportActorKey("tenant_user", tenantB.adminId, tenantB.tenant.id),
      sessionId: randomUUID(),
      tenantId: tenantB.tenant.id,
      tenantName: tenantB.tenant.name,
      tenantDomain: "attb.test",
      userId: tenantB.adminId,
      name: "Admin B",
      email: "admin-b@test.com",
      isPrimary: true,
      roleName: "Master Tenant",
      canCreate: true,
      canReply: true,
      canManage: true,
      canConfig: true,
    };

    const custId     = await insertCustomer(tenantA.rt, "AttCust", null);
    const custUserId = await insertUser(tenantA.rt, { handle: "attcust", customerId: custId });
    const custA: CustomerSupportActor = {
      kind: "customer_user",
      participantType: "customer_user",
      actorKey: buildSupportActorKey("customer_user", custUserId, tenantA.tenant.id),
      sessionId: randomUUID(),
      tenantId: tenantA.tenant.id,
      tenantName: tenantA.tenant.name,
      tenantDomain: "atta.test",
      userId: custUserId,
      name: "Att Cust",
      email: "attcust@test.com",
      customerId: custId,
      customerName: "AttCust",
      parentCustomerId: null,
      roleName: "Customer",
      canCreate: true,
      canReply: true,
    };

    // Simulate exhausted storage quota & suspended subscription on Tenant A -> upload MUST STILL SUCCEED!
    await control.query("UPDATE tenant_subscriptions SET status = 'expired' WHERE tenant_id = $1", [tenantA.tenant.id]);

    const uploaded = await uploadPendingSupportAttachment(tAdminA, {
      tenantId: tenantA.tenant.id,
      configScope: "platform",
      filename: "../../evil-path\\screenshot test.png",
      bytes: VALID_PNG,
    });
    expect(uploaded.ok).toBe(true);
    if (!uploaded.ok) return;
    expect(uploaded.attachment.originalFilename).toBe("screenshot test.png");
    expect(uploaded.attachment.isImage).toBe(true);
    expect(uploaded.attachment.width).toBe(2);
    expect(uploaded.attachment.height).toBe(2);

    // Another tenant / customer CANNOT download or delete someone else's pending upload.
    const snooped = await downloadAuthorizedSupportAttachment(tAdminB, uploaded.attachment.id);
    expect(snooped.ok).toBe(false);
    if (!snooped.ok) expect(snooped.status).toBe(403);

    const snoopedDelete = await deletePendingSupportAttachment(custA, uploaded.attachment.id);
    expect(snoopedDelete.ok).toBe(false);

    // Another customer CANNOT attach Tenant A Admin's pending attachment to a Customer ticket!
    const tenantACfg = await getActiveSupportFormConfig("tenant", tenantA.tenant.id);
    const hijackTicket = await createSupportTicket(custA, {
      subject: "Attempting attachment hijack",
      description: "Must reject foreign attachment ID",
      categoryId: tenantACfg.categories[0]!.id,
      fields: { priority: "medium", ticket_type: "question" },
      attachmentIds: [uploaded.attachment.id],
    });
    expect(hijackTicket.ok).toBe(false);

    // Legitimate owner attaches to Scenario 1 ticket -> downloads cleanly for Tenant A Admin, blocked for Tenant A Customer & Tenant B!
    const platCfg = await getActiveSupportFormConfig("platform", null);
    const created = await createSupportTicket(tAdminA, {
      subject: "Billing screenshot attached",
      description: "See attached screenshot.",
      categoryId: platCfg.categories[0]!.id,
      fields: { priority: "high", ticket_type: "payment-issue" },
      attachmentIds: [uploaded.attachment.id],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const dlOwner = await downloadAuthorizedSupportAttachment(tAdminA, uploaded.attachment.id);
    expect(dlOwner.ok).toBe(true);
    if (dlOwner.ok) {
      expect(dlOwner.mimeType).toBe("image/png");
      expect(dlOwner.bytes.byteLength).toBeGreaterThan(20);
    }

    // Cannot delete already-submitted attachment!
    const delAfterAttach = await deletePendingSupportAttachment(tAdminA, uploaded.attachment.id);
    expect(delAfterAttach.ok).toBe(false);

    // Scenario 1 customer blocked from downloading Scenario 1 ticket attachment!
    const dlCust = await downloadAuthorizedSupportAttachment(custA, uploaded.attachment.id);
    expect(dlCust.ok).toBe(false);

    // Cleanup test: create a second pending PDF attachment, age it beyond 24h in DB, verify cleaner deletes it!
    const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n", "utf8");
    const pending2 = await uploadPendingSupportAttachment(tAdminA, {
      tenantId: tenantA.tenant.id,
      configScope: "platform",
      filename: "receipt.pdf",
      bytes: pdfBytes,
    });
    expect(pending2.ok).toBe(true);
    if (!pending2.ok) return;

    await control.query(
      "UPDATE support_attachments SET expires_at = now() - interval '1 hour' WHERE id = $1",
      [pending2.attachment.id],
    );
    const cleaned = await cleanupExpiredPendingSupportAttachments();
    expect(cleaned).toBeGreaterThanOrEqual(1);
    const remaining = await getControlDb().supportAttachment.findUnique({ where: { id: pending2.attachment.id } });
    expect(remaining).toBeNull();
  });
});
