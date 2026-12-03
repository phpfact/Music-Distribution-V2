import "server-only";
/**
 * Real-Time Private Chat Messaging, Keyset Pagination, Delivery Receipts
 * (Single Grey -> Double Grey -> Double Blue Check), and Unread Count Service
 * (.vibe/memory/support-tickets.md).
 */
import { randomUUID } from "node:crypto";
import { getControlDb } from "@/lib/db/control";
import { consumeRateLimit } from "@/lib/rate-limit";
import { StorageQuotaExceededError } from "@/lib/storage/errors";
import { commitStoredFileInTx } from "@/lib/storage/tracking";
import { isUuid } from "@/lib/uuid";
import {
  canReplyToSupportTicket,
  canViewSupportTicket,
  getActorIdentitySummary,
  type SupportActor,
  type TicketAuthSubject,
} from "./auth";
import { getActiveSupportFormConfig } from "./config-service";
import { dispatchSupportNotification } from "./notifications";
import {
  publishSupportEvent,
  type SupportMessagePayload,
} from "./realtime";
import { validateMessageBody, type SupportDeliveryStateValue } from "./rules";

const DEFAULT_PAGE_LIMIT = 40;
const MAX_PAGE_LIMIT     = 100;

function toTicketSubject(t: {
  id: string;
  tenantId: string;
  creatorUserId: string;
  creatorType: TicketAuthSubject["creatorType"];
  creatorCustomerId: string | null;
  creatorParentCustomerId: string | null;
  assignedOwnerId: string | null;
  assignedTenantStaffId: string | null;
  status: TicketAuthSubject["status"];
}): TicketAuthSubject {
  return {
    id: t.id,
    tenantId: t.tenantId,
    creatorUserId: t.creatorUserId,
    creatorType: t.creatorType,
    creatorCustomerId: t.creatorCustomerId,
    creatorParentCustomerId: t.creatorParentCustomerId,
    assignedOwnerId: t.assignedOwnerId,
    assignedTenantStaffId: t.assignedTenantStaffId,
    status: t.status,
  };
}

function serializeMessage(m: {
  id: string;
  ticketId: string;
  senderType: SupportMessagePayload["senderType"];
  senderUserId: string | null;
  senderNameSnapshot: string;
  senderRoleSnapshot: string | null;
  messageType: SupportMessagePayload["messageType"];
  body: string;
  clientMessageId: string | null;
  deliveryState: string;
  deliveredAt: Date | null;
  readAt: Date | null;
  createdAt: Date;
  attachments: Array<{
    id: string;
    originalFilename: string;
    mimeType: string;
    extension: string;
    sizeBytes: bigint;
    isImage: boolean;
    width: number | null;
    height: number | null;
  }>;
}): SupportMessagePayload {
  return {
    id: m.id,
    ticketId: m.ticketId,
    senderType: m.senderType,
    senderUserId: m.senderUserId,
    senderName: m.senderNameSnapshot,
    senderRole: m.senderRoleSnapshot,
    messageType: m.messageType,
    body: m.body,
    clientMessageId: m.clientMessageId,
    deliveryState: m.deliveryState as SupportDeliveryStateValue,
    deliveredAt: m.deliveredAt?.toISOString() ?? null,
    readAt: m.readAt?.toISOString() ?? null,
    createdAt: m.createdAt.toISOString(),
    attachments: m.attachments.map((att) => ({
      id: att.id,
      originalFilename: att.originalFilename,
      mimeType: att.mimeType,
      extension: att.extension,
      sizeBytes: Number(att.sizeBytes),
      isImage: att.isImage,
      width: att.width,
      height: att.height,
    })),
  };
}

/**
 * Description: Load paginated chat message history (recent first, cursor-based upward pagination).
 * Input: SupportActor, ticket UUID, optional cursor (`beforeCreatedAt` + `beforeId`), and `limit`.
 * Output: Chronologically ordered message slice, `hasMoreOlder`, `nextCursor`, and `firstUnreadMessageId`.
 * Use case: Chat thread initial load and scroll-up historical message fetch.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function listSupportMessages(
  actor: SupportActor,
  ticketId: string,
  options: { beforeCreatedAt?: string; beforeId?: string; limit?: number } = {},
): Promise<
  | {
      ok: true;
      messages: SupportMessagePayload[];
      hasMoreOlder: boolean;
      nextCursor: { beforeCreatedAt: string; beforeId: string } | null;
      firstUnreadMessageId: string | null;
    }
  | { ok: false; status: 403 | 404; error: string }
> {
  if (!isUuid(ticketId)) return { ok: false, status: 404, error: "Ticket not found." };

  const db     = getControlDb();
  const ticket = await db.supportTicket.findUnique({ where: { id: ticketId } });
  if (!ticket) return { ok: false, status: 404, error: "Ticket not found." };
  if (!canViewSupportTicket(actor, toTicketSubject(ticket))) {
    return { ok: false, status: 403, error: "Forbidden." };
  }

  const limit = Math.min(MAX_PAGE_LIMIT, Math.max(1, options.limit ?? DEFAULT_PAGE_LIMIT));
  let cursorFilter: object = {};
  if (options.beforeCreatedAt && options.beforeId && isUuid(options.beforeId)) {
    const dt = new Date(options.beforeCreatedAt);
    if (!Number.isNaN(dt.getTime())) {
      cursorFilter = {
        OR: [
          { createdAt: { lt: dt } },
          { createdAt: dt, id: { lt: options.beforeId } },
        ],
      };
    }
  }

  const rowsDesc = await db.supportMessage.findMany({
    where: { ticketId, ...cursorFilter },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    include: {
      attachments: {
        where: { status: "attached" },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          originalFilename: true,
          mimeType: true,
          extension: true,
          sizeBytes: true,
          isImage: true,
          width: true,
          height: true,
        },
      },
    },
  });

  const hasMoreOlder = rowsDesc.length > limit;
  const pageDesc     = hasMoreOlder ? rowsDesc.slice(0, limit) : rowsDesc;
  const chronological = pageDesc.reverse().map(serializeMessage);

  const oldest = chronological[0];
  const nextCursor =
    hasMoreOlder && oldest
      ? { beforeCreatedAt: oldest.createdAt, beforeId: oldest.id }
      : null;

  // Locate first unread incoming message for unread divider rendering.
  let firstUnreadMessageId: string | null = null;
  if (!options.beforeId && chronological.length > 0) {
    const identity   = getActorIdentitySummary(actor);
    const firstUnread = await db.$queryRaw<Array<{ id: string }>>`
      SELECT m."id"
      FROM "support_messages" m
      WHERE m."ticket_id" = ${ticketId}::uuid
        AND m."sender_type"::text <> 'system'
        AND NOT (m."sender_type"::text = ${identity.participantType} AND m."sender_user_id" = ${identity.userId}::uuid)
        AND NOT EXISTS (
          SELECT 1
          FROM "support_message_receipts" r
          WHERE r."message_id" = m."id"
            AND r."recipient_type"::text = ${identity.participantType}
            AND r."recipient_user_id" = ${identity.userId}::uuid
            AND r."read_at" IS NOT NULL
        )
      ORDER BY m."created_at" ASC, m."id" ASC
      LIMIT 1
    `;
    firstUnreadMessageId = firstUnread[0]?.id ?? null;
  }

  return {
    ok: true,
    messages: chronological,
    hasMoreOlder,
    nextCursor,
    firstUnreadMessageId,
  };
}

/**
 * Description: Validate, store, and broadcast a new support chat message (with optional attachments).
 * Input: SupportActor, ticket UUID, message body, pending attachment IDs, clientMessageId.
 * Output: Persisted SupportMessagePayload (`deliveryState: "sent"`) or error.
 * Use case: Real-time chat composer submission (`POST /<panel>/api/support/tickets/[id]/messages`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function sendSupportMessage(
  actor: SupportActor,
  ticketId: string,
  input: {
    body: unknown;
    attachmentIds?: unknown;
    clientMessageId?: unknown;
    skipRateLimit?: boolean;
  },
): Promise<
  | { ok: true; message: SupportMessagePayload; deduplicated?: boolean }
  | { ok: false; status: 400 | 403 | 404 | 429 | 503; error: string }
> {
  if (!isUuid(ticketId)) return { ok: false, status: 404, error: "Ticket not found." };

  const db     = getControlDb();
  const ticket = await db.supportTicket.findUnique({ where: { id: ticketId } });
  if (!ticket) return { ok: false, status: 404, error: "Ticket not found." };

  const subject = toTicketSubject(ticket);
  if (!canViewSupportTicket(actor, subject)) {
    return { ok: false, status: 403, error: "Forbidden." };
  }
  if (!canReplyToSupportTicket(actor, subject)) {
    return {
      ok: false,
      status: 403,
      error:
        ticket.status === "settled" || ticket.status === "rejected"
          ? `This ticket is ${ticket.status} and chat is closed.`
          : "You do not have permission to reply in this conversation.",
    };
  }

  if (!input.skipRateLimit && process.env.NODE_ENV !== "test") {
    const rl = await consumeRateLimit({
      key: `support:msg:${actor.actorKey}`,
      limit: 60,
      windowSeconds: 60,
    });
    if (rl === "limited") {
      return { ok: false, status: 429, error: "You are sending messages too quickly. Please wait a moment." };
    }
    if (rl === "unavailable") {
      return { ok: false, status: 503, error: "Rate limiter unavailable. Try again shortly." };
    }
  }

  const identity        = getActorIdentitySummary(actor);
  const clientMessageId =
    typeof input.clientMessageId === "string" && input.clientMessageId.trim().length > 0
      ? input.clientMessageId.trim().slice(0, 100)
      : null;

  if (clientMessageId) {
    const existing = await db.supportMessage.findFirst({
      where: {
        ticketId,
        senderType: identity.participantType,
        senderUserId: identity.userId,
        clientMessageId,
      },
      include: {
        attachments: {
          where: { status: "attached" },
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            originalFilename: true,
            mimeType: true,
            extension: true,
            sizeBytes: true,
            isImage: true,
            width: true,
            height: true,
          },
        },
      },
    });
    if (existing) {
      return { ok: true, message: serializeMessage(existing), deduplicated: true };
    }
  }

  const attachmentIds = Array.isArray(input.attachmentIds)
    ? [...new Set(input.attachmentIds.filter((id): id is string => typeof id === "string" && isUuid(id)))]
    : [];

  const config = await getActiveSupportFormConfig(
    ticket.configScope,
    ticket.configScope === "platform" ? null : ticket.tenantId,
  );
  if (attachmentIds.length > config.settings.maxAttachmentsPerMessage) {
    return {
      ok: false,
      status: 400,
      error: `At most ${config.settings.maxAttachmentsPerMessage} attachments can be sent per message.`,
    };
  }

  const bodyCheck = validateMessageBody(input.body, attachmentIds.length);
  if (!bodyCheck.ok) {
    return { ok: false, status: 400, error: bodyCheck.error };
  }

  const messageId = randomUUID();
  const now       = new Date();

  try {
    const saved = await db.$transaction(async (tx) => {
      let attachedRows: Array<{
        id: string;
        isImage: boolean;
        originalFilename: string;
        bucketName: string;
        storageKey: string;
        sizeBytes: bigint;
        mimeType: string;
      }> = [];

      if (attachmentIds.length > 0) {
        const pending = await tx.supportAttachment.findMany({
          where: {
            id: { in: attachmentIds },
            tenantId: ticket.tenantId,
            uploaderType: identity.participantType,
            uploaderUserId: identity.userId,
            status: "pending",
          },
          select: {
            id: true,
            isImage: true,
            originalFilename: true,
            bucketName: true,
            storageKey: true,
            sizeBytes: true,
            mimeType: true,
          },
        });
        if (pending.length !== attachmentIds.length) {
          throw new Error("INVALID_ATTACHMENTS");
        }
        attachedRows = pending;
      }

      const messageType =
        attachedRows.length === 0
          ? "text"
          : attachedRows.every((a) => a.isImage)
            ? "image"
            : "file";

      const created = await tx.supportMessage.create({
        data: {
          id: messageId,
          ticketId,
          senderType: identity.participantType,
          senderUserId: identity.userId,
          senderNameSnapshot: identity.displayName,
          senderRoleSnapshot: identity.roleName,
          messageType,
          body: bodyCheck.value,
          clientMessageId,
          deliveryState: "sent",
          createdAt: now,
        },
        include: {
          attachments: {
            select: {
              id: true,
              originalFilename: true,
              mimeType: true,
              extension: true,
              sizeBytes: true,
              isImage: true,
              width: true,
              height: true,
            },
          },
        },
      });

      if (attachedRows.length > 0) {
        const updated = await tx.supportAttachment.updateMany({
          where: { id: { in: attachmentIds }, status: "pending" },
          data: { ticketId, messageId, status: "attached", expiresAt: null },
        });
        if (updated.count !== attachedRows.length) {
          throw new Error("INVALID_ATTACHMENTS");
        }
        for (const att of attachedRows) {
          await commitStoredFileInTx(tx, {
            tenantId: ticket.tenantId,
            bucketName: att.bucketName,
            storageKey: att.storageKey,
            sizeBytes: Number(att.sizeBytes),
            source: "support_attachment",
            mimeType: att.mimeType,
            originalFilename: att.originalFilename,
            enforceQuota: true,
            allowExpiredSubscription: true,
          });
        }
      }

      const hydrated = await tx.supportMessage.findUniqueOrThrow({
        where: { id: created.id },
        include: {
          attachments: {
            where: { status: "attached" },
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              originalFilename: true,
              mimeType: true,
              extension: true,
              sizeBytes: true,
              isImage: true,
              width: true,
              height: true,
            },
          },
        },
      });

      const isSupportHandler =
        actor.kind === "platform_owner" ||
        (actor.kind === "tenant_user" && ticket.creatorType !== "tenant_admin" && (actor.isPrimary || actor.canManage));

      const preview =
        bodyCheck.value.length > 0
          ? bodyCheck.value.slice(0, 200)
          : `Sent ${attachedRows.length} attachment(s)`;

      await tx.supportTicket.update({
        where: { id: ticketId },
        data: {
          lastMessageAt: now,
          lastMessagePreview: preview,
          ...(isSupportHandler ? { lastResponseAt: now } : {}),
        },
      });

      await tx.supportTicketActivity.create({
        data: {
          id: randomUUID(),
          ticketId,
          actionType: attachedRows.length > 0 && bodyCheck.value.length === 0 ? "attachment_uploaded" : "message_sent",
          performedByType: identity.participantType,
          performedById: identity.userId,
          performedByName: identity.displayName,
          description:
            attachedRows.length > 0
              ? `${identity.displayName} sent a message with ${attachedRows.length} attachment(s).`
              : `${identity.displayName} sent a message.`,
        },
      });

      return hydrated;
    });

    const payload = serializeMessage(saved);
    await publishSupportEvent({
      type: "MessageSent",
      ticketId,
      tenantId: ticket.tenantId,
      message: payload,
    });
    await publishSupportEvent({
      type: "UnreadCountUpdated",
      ticketId,
      tenantId: ticket.tenantId,
    });
    if (payload.attachments.length > 0) {
      await publishSupportEvent({
        type: "AttachmentUploaded",
        ticketId,
        attachmentId: payload.attachments[0]!.id,
        messageId: payload.id,
      });
    }

    const isFromHandler =
      actor.kind === "platform_owner" ||
      (actor.kind === "tenant_user" && ticket.creatorType !== "tenant_admin" && actor.isPrimary);

    void dispatchSupportNotification({
      dedupeKey: `msg:${ticketId}:${payload.id}`,
      eventKind: isFromHandler ? "new_support_response" : "new_tenant_message",
      ticket: {
        id: ticket.id,
        ticketNumber: ticket.ticketNumber,
        tenantId: ticket.tenantId,
        creatorUserId: ticket.creatorUserId,
        creatorType: ticket.creatorType,
        creatorArea: ticket.creatorArea as "tenant" | "customer",
        assignedOwnerId: ticket.assignedOwnerId,
      },
      excludeActorType: identity.participantType,
      excludeActorId: identity.userId,
      subject: `New reply on ${ticket.ticketNumber}: ${ticket.subject}`,
      description: `${identity.displayName}: ${payload.body || "Sent attachment(s)"}`,
      skipEmail: false,
    });

    return { ok: true, message: payload };
  } catch (err) {
    if (err instanceof StorageQuotaExceededError) {
      return { ok: false, status: 400, error: err.message };
    }
    if (err instanceof Error && err.message === "INVALID_ATTACHMENTS") {
      return {
        ok: false,
        status: 400,
        error: "One or more attached files expired or do not belong to you.",
      };
    }
    throw err;
  }
}

/**
 * Description: Record delivery acknowledgement (Double Grey Check) for recipient's active session.
 * Input: SupportActor, ticket UUID, and array of message IDs received by the recipient.
 * Output: Array of message IDs transitioned to `delivered` and timestamp.
 * Use case: WebSocket `ack_delivered` and initial sync when an active session receives new messages.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function acknowledgeMessagesDelivered(
  actor: SupportActor,
  ticketId: string,
  rawMessageIds: readonly string[],
): Promise<{ ok: true; updatedIds: string[]; deliveredAt: string } | { ok: false; error: string }> {
  if (!isUuid(ticketId)) return { ok: false, error: "Ticket not found." };
  const messageIds = [...new Set(rawMessageIds.filter((id) => isUuid(id)))].slice(0, 100);
  if (messageIds.length === 0) return { ok: true, updatedIds: [], deliveredAt: new Date().toISOString() };

  const db     = getControlDb();
  const ticket = await db.supportTicket.findUnique({ where: { id: ticketId } });
  if (!ticket) return { ok: false, error: "Ticket not found." };
  if (!canViewSupportTicket(actor, toTicketSubject(ticket))) {
    return { ok: false, error: "Forbidden." };
  }

  const identity = getActorIdentitySummary(actor);
  const now      = new Date();

  const updatedIds = await db.$transaction(async (tx) => {
    // Only incoming non-system messages not authored by the acknowledging user are eligible.
    const eligible = await tx.supportMessage.findMany({
      where: {
        id: { in: messageIds },
        ticketId,
        senderType: { not: "system" },
        NOT: {
          AND: [
            { senderType: identity.participantType },
            { senderUserId: identity.userId },
          ],
        },
      },
      select: { id: true, deliveryState: true, deliveredAt: true },
    });

    if (eligible.length === 0) return [];

    const eligibleIds = eligible.map((m) => m.id);
    const receiptIds  = eligible.map(() => randomUUID());

    // Atomic set-based insert prevents P2002 races across concurrent tabs/devices.
    await tx.$executeRaw`
      INSERT INTO "support_message_receipts"
        ("id", "message_id", "ticket_id", "recipient_type", "recipient_user_id", "delivered_at", "created_at", "updated_at")
      SELECT
        t.r_id,
        t.m_id,
        ${ticketId}::uuid,
        ${identity.participantType}::"support_participant_type",
        ${identity.userId}::uuid,
        ${now},
        ${now},
        ${now}
      FROM unnest(${receiptIds}::uuid[], ${eligibleIds}::uuid[]) AS t(r_id, m_id)
      ON CONFLICT ("message_id", "recipient_type", "recipient_user_id") DO NOTHING
    `;

    const toPromote = eligible.filter((m) => m.deliveryState === "sent").map((m) => m.id);
    if (toPromote.length > 0) {
      await tx.supportMessage.updateMany({
        where: { id: { in: toPromote }, deliveryState: "sent" },
        data: { deliveryState: "delivered", deliveredAt: now },
      });
    }
    return toPromote;
  });

  if (updatedIds.length > 0) {
    await publishSupportEvent({
      type: "MessageDelivered",
      ticketId,
      messageIds: updatedIds,
      deliveredAt: now.toISOString(),
      deliveredByKey: actor.actorKey,
    });
  }

  return { ok: true, updatedIds, deliveredAt: now.toISOString() };
}

/**
 * Description: Mark incoming messages in a ticket conversation as Read (Double Blue Check).
 * Input: SupportActor and ticket UUID.
 * Output: Newly-read message IDs and read timestamp.
 * Use case: Called ONLY when an authorized recipient actively opens/views the conversation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function markTicketConversationRead(
  actor: SupportActor,
  ticketId: string,
): Promise<{ ok: true; readMessageIds: string[]; readAt: string } | { ok: false; error: string }> {
  if (!isUuid(ticketId)) return { ok: false, error: "Ticket not found." };
  const db     = getControlDb();
  const ticket = await db.supportTicket.findUnique({ where: { id: ticketId } });
  if (!ticket) return { ok: false, error: "Ticket not found." };
  if (!canViewSupportTicket(actor, toTicketSubject(ticket))) {
    return { ok: false, error: "Forbidden." };
  }

  const identity = getActorIdentitySummary(actor);
  const now      = new Date();

  const readMessageIds = await db.$transaction(async (tx) => {
    const unread = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT m."id"
      FROM "support_messages" m
      WHERE m."ticket_id" = ${ticketId}::uuid
        AND m."sender_type"::text <> 'system'
        AND NOT (m."sender_type"::text = ${identity.participantType} AND m."sender_user_id" = ${identity.userId}::uuid)
        AND NOT EXISTS (
          SELECT 1
          FROM "support_message_receipts" r
          WHERE r."message_id" = m."id"
            AND r."recipient_type"::text = ${identity.participantType}
            AND r."recipient_user_id" = ${identity.userId}::uuid
            AND r."read_at" IS NOT NULL
        )
    `;

    const ids = unread.map((u) => u.id);
    if (ids.length === 0) return [];

    const receiptIds = ids.map(() => randomUUID());

    // Atomic set-based upsert guarantees concurrent reads never hit P2002 or clobber timestamps.
    await tx.$executeRaw`
      INSERT INTO "support_message_receipts"
        ("id", "message_id", "ticket_id", "recipient_type", "recipient_user_id", "delivered_at", "read_at", "created_at", "updated_at")
      SELECT
        t.r_id,
        t.m_id,
        ${ticketId}::uuid,
        ${identity.participantType}::"support_participant_type",
        ${identity.userId}::uuid,
        ${now},
        ${now},
        ${now},
        ${now}
      FROM unnest(${receiptIds}::uuid[], ${ids}::uuid[]) AS t(r_id, m_id)
      ON CONFLICT ("message_id", "recipient_type", "recipient_user_id") DO UPDATE SET
        "delivered_at" = COALESCE("support_message_receipts"."delivered_at", EXCLUDED."delivered_at"),
        "read_at"      = COALESCE("support_message_receipts"."read_at", EXCLUDED."read_at"),
        "updated_at"   = EXCLUDED."updated_at"
    `;

    // Ensure delivered_at is populated where null, then promote to read.
    await tx.supportMessage.updateMany({
      where: { id: { in: ids }, deliveredAt: null },
      data: { deliveredAt: now },
    });
    await tx.supportMessage.updateMany({
      where: { id: { in: ids }, deliveryState: { in: ["sent", "delivered"] } },
      data: { deliveryState: "read", readAt: now },
    });

    return ids;
  });

  if (readMessageIds.length > 0) {
    await publishSupportEvent({
      type: "MessageRead",
      ticketId,
      messageIds: readMessageIds,
      readAt: now.toISOString(),
      readByKey: actor.actorKey,
    });
    await publishSupportEvent({
      type: "UnreadCountUpdated",
      ticketId,
      tenantId: ticket.tenantId,
      targetActorKeys: [actor.actorKey],
    });
  }

  return { ok: true, readMessageIds, readAt: now.toISOString() };
}

/**
 * Description: Compute total unread support messages and conversations for navigation badges.
 * Input: SupportActor.
 * Output: `{ totalUnreadMessages, unreadConversations }`.
 * Use case: Sidebar badges and `/<panel>/api/support/unread`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function getSupportUnreadSummary(actor: SupportActor): Promise<{
  totalUnreadMessages: number;
  unreadConversations: number;
}> {
  const db       = getControlDb();
  const identity = getActorIdentitySummary(actor);

  let rows: Array<{ msg_count: bigint; conv_count: bigint }>;
  if (actor.kind === "platform_owner") {
    rows = await db.$queryRaw`
      SELECT COUNT(*)::bigint AS "msg_count", COUNT(DISTINCT m."ticket_id")::bigint AS "conv_count"
      FROM "support_messages" m
      JOIN "support_tickets" t ON t."id" = m."ticket_id"
      WHERE (${actor.canViewAll}::boolean OR t."assigned_owner_id" = ${actor.ownerId}::uuid)
        AND m."sender_type"::text <> 'system'
        AND NOT (m."sender_type"::text = 'platform_owner' AND m."sender_user_id" = ${actor.ownerId}::uuid)
        AND NOT EXISTS (
          SELECT 1 FROM "support_message_receipts" r
          WHERE r."message_id" = m."id"
            AND r."recipient_type"::text = 'platform_owner'
            AND r."recipient_user_id" = ${actor.ownerId}::uuid
            AND r."read_at" IS NOT NULL
        )
    `;
  } else if (actor.kind === "tenant_user") {
    rows = await db.$queryRaw`
      SELECT COUNT(*)::bigint AS "msg_count", COUNT(DISTINCT m."ticket_id")::bigint AS "conv_count"
      FROM "support_messages" m
      JOIN "support_tickets" t ON t."id" = m."ticket_id"
      WHERE t."tenant_id" = ${actor.tenantId}::uuid
        AND (
          ${actor.isPrimary}::boolean
          OR (
            t."creator_type"::text <> 'tenant_admin'
            AND (${actor.canManage}::boolean OR t."creator_user_id" = ${actor.userId}::uuid OR t."assigned_tenant_staff_id" = ${actor.userId}::uuid)
          )
        )
        AND m."sender_type"::text <> 'system'
        AND NOT (m."sender_type"::text = 'tenant_user' AND m."sender_user_id" = ${actor.userId}::uuid)
        AND NOT EXISTS (
          SELECT 1 FROM "support_message_receipts" r
          WHERE r."message_id" = m."id"
            AND r."recipient_type"::text = 'tenant_user'
            AND r."recipient_user_id" = ${actor.userId}::uuid
            AND r."read_at" IS NOT NULL
        )
    `;
  } else if (actor.parentCustomerId === null) {
    rows = await db.$queryRaw`
      SELECT COUNT(*)::bigint AS "msg_count", COUNT(DISTINCT m."ticket_id")::bigint AS "conv_count"
      FROM "support_messages" m
      JOIN "support_tickets" t ON t."id" = m."ticket_id"
      WHERE t."tenant_id" = ${actor.tenantId}::uuid
        AND t."creator_type"::text IN ('customer', 'sub_customer')
        AND (t."creator_customer_id" = ${actor.customerId}::uuid OR t."creator_parent_customer_id" = ${actor.customerId}::uuid)
        AND m."sender_type"::text <> 'system'
        AND NOT (m."sender_type"::text = 'customer_user' AND m."sender_user_id" = ${actor.userId}::uuid)
        AND NOT EXISTS (
          SELECT 1 FROM "support_message_receipts" r
          WHERE r."message_id" = m."id"
            AND r."recipient_type"::text = 'customer_user'
            AND r."recipient_user_id" = ${actor.userId}::uuid
            AND r."read_at" IS NOT NULL
        )
    `;
  } else {
    rows = await db.$queryRaw`
      SELECT COUNT(*)::bigint AS "msg_count", COUNT(DISTINCT m."ticket_id")::bigint AS "conv_count"
      FROM "support_messages" m
      JOIN "support_tickets" t ON t."id" = m."ticket_id"
      WHERE t."tenant_id" = ${actor.tenantId}::uuid
        AND t."creator_type"::text = 'sub_customer'
        AND t."creator_customer_id" = ${actor.customerId}::uuid
        AND m."sender_type"::text <> 'system'
        AND NOT (m."sender_type"::text = 'customer_user' AND m."sender_user_id" = ${actor.userId}::uuid)
        AND NOT EXISTS (
          SELECT 1 FROM "support_message_receipts" r
          WHERE r."message_id" = m."id"
            AND r."recipient_type"::text = 'customer_user'
            AND r."recipient_user_id" = ${actor.userId}::uuid
            AND r."read_at" IS NOT NULL
        )
    `;
  }

  void identity;
  return {
    totalUnreadMessages: Number(rows[0]?.msg_count ?? 0),
    unreadConversations: Number(rows[0]?.conv_count ?? 0),
  };
}
