/**
 * Support Live Chat & Receipt Lifecycle Tests:
 * - Single Grey Check ("sent") -> Double Grey Check ("delivered") -> Double Blue Check ("read").
 * - Idempotency (`clientMessageId`), Unicode emoji & plain text preservation, empty message rejection.
 * - Sender opening own conversation never self-marks own messages as delivered/read.
 * - Unread count calculations & cursor-based message pagination.
 */
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getControlDb } from "@/lib/db/control";
import { buildSupportActorKey } from "@/lib/support/realtime";
import type { PlatformSupportActor, TenantSupportActor } from "@/lib/support/auth";
import {
  acknowledgeMessagesDelivered,
  getSupportUnreadSummary,
  listSupportMessages,
  markTicketConversationRead,
  sendSupportMessage,
} from "@/lib/support/chat-service";
import { getActiveSupportFormConfig, invalidateSupportConfigCache } from "@/lib/support/config-service";
import { createSupportTicket } from "@/lib/support/ticket-service";
import { closeAppDatabase, closeAppRedis } from "./support/app-connections";
import {
  clearPlatformTables,
  clearTenantTables,
  connectToTestDatabase,
  insertOwner,
  masterPlatformRoleId,
} from "./support/postgres";
import { closeRbacTenant, openRbacTenant, suffix, type RbacTenant } from "./support/rbac";
import { TenantResources } from "./support/tenant-resources";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 240_000 });

const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";

let control: Client;
let resources: TenantResources;
let ownerId: string;
let tenantA: RbacTenant;

beforeAll(async () => {
  control = await connectToTestDatabase();
  await clearPlatformTables(control);
  await clearTenantTables(control);
  await invalidateSupportConfigCache("platform", null);
  resources = await TenantResources.open(control);

  const roleId = await masterPlatformRoleId(control);
  ownerId      = await insertOwner(control, { username: `chat-own-${suffix()}`, passwordHash: HASH, roleId });
  tenantA      = await openRbacTenant("chata", ownerId);
});

afterAll(async () => {
  await closeRbacTenant(tenantA);
  await clearTenantTables(control);
  await clearPlatformTables(control);
  await resources.cleanup();
  await control.end();
  await closeAppDatabase();
  await closeAppRedis();
});

describe("support live chat messages, receipts, and unread counts", () => {
  it("transitions receipts sent -> delivered -> read accurately and enforces sender exclusion & idempotency", async () => {
    const tAdmin: TenantSupportActor = {
      kind: "tenant_user",
      participantType: "tenant_user",
      actorKey: buildSupportActorKey("tenant_user", tenantA.adminId, tenantA.tenant.id),
      sessionId: randomUUID(),
      tenantId: tenantA.tenant.id,
      tenantName: tenantA.tenant.name,
      tenantDomain: "chata.test",
      userId: tenantA.adminId,
      name: "Chat Tenant Admin",
      email: "chat-t@example.com",
      isPrimary: true,
      roleName: "Master Tenant",
      canCreate: true,
      canReply: true,
      canManage: true,
      canConfig: true,
    };

    const platformOwner: PlatformSupportActor = {
      kind: "platform_owner",
      participantType: "platform_owner",
      actorKey: buildSupportActorKey("platform_owner", ownerId, null),
      sessionId: randomUUID(),
      ownerId,
      username: "platowner",
      displayName: "Platform Support Lead",
      email: "plat@example.com",
      roleName: "Master Platform",
      canViewAll: true,
      canReply: true,
      canAssign: true,
      canManageStatus: true,
      canConfig: true,
    };

    const platCfg = await getActiveSupportFormConfig("platform", null);
    const created = await createSupportTicket(tAdmin, {
      subject: "Royalty calculation emoji test 🎵",
      description: "Checking receipts and emojis 😊",
      categoryId: platCfg.categories[0]!.id,
      fields: { priority: "medium", ticket_type: "question" },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Empty message without attachments rejected.
    const emptyMsg = await sendSupportMessage(tAdmin, created.ticketId, { body: "   " });
    expect(emptyMsg.ok).toBe(false);

    // Send message with clientMessageId + emojis.
    const clientMsgId = randomUUID();
    const sent1 = await sendSupportMessage(tAdmin, created.ticketId, {
      body: "Hi support 🙏 Please check <script>bad</script> balance 💰",
      clientMessageId: clientMsgId,
    });
    expect(sent1.ok).toBe(true);
    if (!sent1.ok) return;
    expect(sent1.message.deliveryState).toBe("sent");
    expect(sent1.message.deliveredAt).toBeNull();
    expect(sent1.message.readAt).toBeNull();
    expect(sent1.message.body).toContain("🙏");

    // Duplicate retry with identical clientMessageId deduplicates cleanly.
    const sentDup = await sendSupportMessage(tAdmin, created.ticketId, {
      body: "Hi support 🙏 Please check <script>bad</script> balance 💰",
      clientMessageId: clientMsgId,
    });
    expect(sentDup.ok).toBe(true);
    if (sentDup.ok) {
      expect(sentDup.deduplicated).toBe(true);
      expect(sentDup.message.id).toBe(sent1.message.id);
    }

    // Sender opening/acknowledging own conversation MUST NOT turn sent -> delivered or read!
    const selfDelivered = await acknowledgeMessagesDelivered(tAdmin, created.ticketId, [sent1.message.id]);
    expect(selfDelivered.ok).toBe(true);
    if (selfDelivered.ok) expect(selfDelivered.updatedIds).toStrictEqual([]);

    const selfRead = await markTicketConversationRead(tAdmin, created.ticketId);
    expect(selfRead.ok).toBe(true);
    if (selfRead.ok) expect(selfRead.readMessageIds).toStrictEqual([]);

    // Recipient unread summary must include the tenant's sent message!
    const unreadBefore = await getSupportUnreadSummary(platformOwner);
    expect(unreadBefore.totalUnreadMessages).toBe(1);
    expect(unreadBefore.unreadConversations).toBe(1);

    // Recipient connects -> Double Grey Check ("delivered")
    const deliv = await acknowledgeMessagesDelivered(platformOwner, created.ticketId, [sent1.message.id]);
    expect(deliv.ok).toBe(true);
    if (deliv.ok) expect(deliv.updatedIds).toStrictEqual([sent1.message.id]);

    const afterDeliver = await getControlDb().supportMessage.findUnique({ where: { id: sent1.message.id } });
    expect(afterDeliver?.deliveryState).toBe("delivered");
    expect(afterDeliver?.deliveredAt).not.toBeNull();
    expect(afterDeliver?.readAt).toBeNull();

    // Recipient actively views conversation -> Double Blue Check ("read") & unread clears to 0
    const readRes = await markTicketConversationRead(platformOwner, created.ticketId);
    expect(readRes.ok).toBe(true);
    if (readRes.ok) expect(readRes.readMessageIds).toContain(sent1.message.id);

    const afterRead = await getControlDb().supportMessage.findUnique({ where: { id: sent1.message.id } });
    expect(afterRead?.deliveryState).toBe("read");
    expect(afterRead?.readAt).not.toBeNull();

    const unreadAfter = await getSupportUnreadSummary(platformOwner);
    expect(unreadAfter.totalUnreadMessages).toBe(0);
    expect(unreadAfter.unreadConversations).toBe(0);

    // Cursor pagination check: send 2 more replies and fetch with limit=2.
    await sendSupportMessage(platformOwner, created.ticketId, { body: "Reply 1 ✅" });
    await sendSupportMessage(platformOwner, created.ticketId, { body: "Reply 2 👍" });

    const page1 = await listSupportMessages(tAdmin, created.ticketId, { limit: 2 });
    expect(page1.ok).toBe(true);
    if (!page1.ok) return;
    expect(page1.messages.length).toBe(2);
    expect(page1.hasMoreOlder).toBe(true);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await listSupportMessages(tAdmin, created.ticketId, {
      limit: 10,
      beforeCreatedAt: page1.nextCursor!.beforeCreatedAt,
      beforeId: page1.nextCursor!.beforeId,
    });
    expect(page2.ok).toBe(true);
    if (page2.ok) {
      expect(page2.messages.length).toBeGreaterThanOrEqual(1);
    }
  });
});
