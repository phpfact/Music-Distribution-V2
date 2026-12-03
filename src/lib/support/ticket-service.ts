import "server-only";
/**
 * Core Support Ticket Lifecycle, Listing, Dashboard Statistics, Assignment,
 * Status Management, and Activity Timeline Service
 * (.vibe/memory/support-tickets.md).
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/control/client";
import { recordAudit } from "@/lib/audit";
import { loadPlatformAccess } from "@/lib/authz/platform-access";
import { getControlDb } from "@/lib/db/control";
import { toUtcDateRangeBounds, type DateRangeInput } from "@/lib/platform/date-range";
import { StorageQuotaExceededError } from "@/lib/storage/errors";
import { commitStoredFileInTx } from "@/lib/storage/tracking";
import { isUuid } from "@/lib/uuid";
import { openTenantDatabase } from "@/lib/workspace/context";
import {
  buildSupportActorKey,
  type SupportRealtimeEvent,
  getPresenceStatusMap,
  publishSupportEvent,
} from "./realtime";
import {
  canAssignSupportTicketPlatform,
  canAssignSupportTicketTenantStaff,
  canManageSupportTicketStatus,
  canReplyToSupportTicket,
  canRequestTicketReopen,
  canViewSupportTicket,
  getActorIdentitySummary,
  type PlatformSupportActor,
  type SupportActor,
  type TicketAuthSubject,
} from "./auth";
import { getActiveSupportFormConfig } from "./config-service";
import { dispatchSupportNotification } from "./notifications";
import {
  SUPPORT_STATUS_LABELS,
  validateDynamicTicketSubmission,
  validateStatusTransition,
  type SupportConfigScopeValue,
  type SupportCreatorTypeValue,
  type SupportTicketStatusValue,
} from "./rules";

export type SupportTicketListItem = {
  id: string;
  ticketNumber: string;
  tenantId: string;
  tenantName: string;
  tenantDomain: string;
  creatorUserId: string;
  creatorType: SupportCreatorTypeValue;
  creatorName: string;
  creatorEmail: string;
  subject: string;
  categoryId: string;
  categoryName: string;
  priorityName: string | null;
  priorityTone: string | null;
  ticketTypeName: string | null;
  departmentName: string | null;
  status: SupportTicketStatusValue;
  assignedOwnerId: string | null;
  assignedOwnerName: string | null;
  assignedTenantStaffId: string | null;
  assignedTenantStaffName: string | null;
  unreadCount: number;
  lastMessageAt: string | null;
  lastResponseAt: string | null;
  lastMessagePreview: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SupportDashboardStats = {
  total: number;
  newCount: number;
  pendingCount: number;
  inProgressCount: number;
  settledCount: number;
  rejectedCount: number;
  unassignedCount: number;
  assignedToMeCount: number;
  unreadConversationsCount: number;
};

export type SupportTicketFilterInput = {
  search?: string;
  status?: string;
  categoryId?: string;
  priorityOptionId?: string;
  tenantId?: string;
  creatorQuery?: string;
  assignedOwnerId?: string;
  unassignedOnly?: boolean;
  assignedToMe?: boolean;
  unreadOnly?: boolean;
  awaitingResponse?: boolean;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: "createdAt" | "updatedAt" | "lastMessageAt";
  sortDir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
};

function actorTicketWhere(actor: SupportActor): Prisma.SupportTicketWhereInput {
  if (actor.kind === "platform_owner") {
    return actor.canViewAll ? {} : { assignedOwnerId: actor.ownerId };
  }
  if (actor.kind === "tenant_user") {
    if (actor.isPrimary) {
      return { tenantId: actor.tenantId };
    }
    if (actor.canManage) {
      return {
        tenantId: actor.tenantId,
        creatorType: { not: "tenant_admin" },
      };
    }
    return {
      tenantId: actor.tenantId,
      creatorType: { not: "tenant_admin" },
      OR: [
        { creatorUserId: actor.userId },
        { assignedTenantStaffId: actor.userId },
      ],
    };
  }

  // Customer / Sub-Customer
  if (actor.parentCustomerId === null) {
    return {
      tenantId: actor.tenantId,
      creatorType: { in: ["customer", "sub_customer"] },
      OR: [
        { creatorCustomerId: actor.customerId },
        { creatorParentCustomerId: actor.customerId },
      ],
    };
  }
  return {
    tenantId: actor.tenantId,
    creatorType: "sub_customer",
    creatorCustomerId: actor.customerId,
  };
}

function buildFilterWhere(
  baseWhere: Prisma.SupportTicketWhereInput,
  filters: SupportTicketFilterInput,
  actor: SupportActor,
): Prisma.SupportTicketWhereInput {
  const andClauses: Prisma.SupportTicketWhereInput[] = [baseWhere];

  const q = filters.search?.trim();
  if (q) {
    andClauses.push({
      OR: [
        { ticketNumber: { contains: q, mode: "insensitive" } },
        { subject: { contains: q, mode: "insensitive" } },
        { tenantNameSnapshot: { contains: q, mode: "insensitive" } },
        { creatorNameSnapshot: { contains: q, mode: "insensitive" } },
        { creatorEmailSnapshot: { contains: q, mode: "insensitive" } },
      ],
    });
  }

  const creatorQ = filters.creatorQuery?.trim();
  if (creatorQ) {
    andClauses.push({
      OR: [
        { creatorNameSnapshot: { contains: creatorQ, mode: "insensitive" } },
        { creatorEmailSnapshot: { contains: creatorQ, mode: "insensitive" } },
      ],
    });
  }

  if (
    filters.status &&
    ["new", "pending", "in_progress", "settled", "rejected"].includes(filters.status)
  ) {
    andClauses.push({ status: filters.status as SupportTicketStatusValue });
  }

  if (filters.categoryId && isUuid(filters.categoryId)) {
    andClauses.push({ categoryId: filters.categoryId });
  }

  if (filters.priorityOptionId && isUuid(filters.priorityOptionId)) {
    andClauses.push({ priorityOptionId: filters.priorityOptionId });
  }

  if (actor.kind === "platform_owner" && filters.tenantId && isUuid(filters.tenantId)) {
    andClauses.push({ tenantId: filters.tenantId });
  }

  if (actor.kind === "platform_owner") {
    if (filters.unassignedOnly) {
      andClauses.push({ assignedOwnerId: null });
    } else if (filters.assignedToMe) {
      andClauses.push({ assignedOwnerId: actor.ownerId });
    } else if (filters.assignedOwnerId && isUuid(filters.assignedOwnerId)) {
      andClauses.push({ assignedOwnerId: filters.assignedOwnerId });
    }
  }

  if (filters.awaitingResponse) {
    andClauses.push({
      status: { in: ["new", "pending", "in_progress"] },
      OR: [{ lastResponseAt: null }, { lastMessageAt: { gt: new Date(0) } }],
    });
  }

  const bounds = toUtcDateRangeBounds({
    from: filters.dateFrom ?? undefined,
    to: filters.dateTo ?? undefined,
  });
  if (bounds) {
    andClauses.push({ createdAt: bounds });
  }

  return andClauses.length === 1 ? andClauses[0]! : { AND: andClauses };
}

/**
 * Compute per-ticket unread message counts in one batched SQL query for a given actor.
 */
export async function computeUnreadCountsForTickets(
  actor: SupportActor,
  ticketIds: readonly string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (ticketIds.length === 0) return counts;

  const identity = getActorIdentitySummary(actor);
  const rows     = await getControlDb().$queryRaw<Array<{ ticket_id: string; unread_count: bigint }>>`
    SELECT m."ticket_id", COUNT(*)::bigint AS "unread_count"
    FROM "support_messages" m
    WHERE m."ticket_id" = ANY(${ticketIds as string[]}::uuid[])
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
    GROUP BY m."ticket_id"
  `;

  for (const row of rows) {
    counts.set(row.ticket_id, Number(row.unread_count));
  }
  return counts;
}

/**
 * Description: Create a new support ticket dynamically validated against the caller's active configuration.
 * Input: Authenticated Tenant/Customer SupportActor and untrusted creation payload.
 * Output: Created ticket ID & ticket number, or validation/error response.
 * Use case: Tenant Support Center & Customer Support Center ticket submission.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function createSupportTicket(
  actor: SupportActor,
  rawInput: {
    subject: unknown;
    description: unknown;
    categoryId: unknown;
    fields?: Record<string, unknown>;
    attachmentIds?: unknown;
    idempotencyKey?: unknown;
    ipAddress?: string | null;
  },
): Promise<
  | { ok: true; ticketId: string; ticketNumber: string; deduplicated?: boolean }
  | { ok: false; error: string; fieldErrors?: Record<string, string> }
> {
  if (actor.kind === "platform_owner") {
    return { ok: false, error: "Platform Owners cannot create tenant support tickets." };
  }
  if (!actor.canCreate) {
    return { ok: false, error: "You do not have permission to create support tickets." };
  }

  const creatorType: SupportCreatorTypeValue =
    actor.kind === "tenant_user"
      ? actor.isPrimary
        ? "tenant_admin"
        : "sub_tenant"
      : actor.parentCustomerId === null
        ? "customer"
        : "sub_customer";

  const configScope: SupportConfigScopeValue = creatorType === "tenant_admin" ? "platform" : "tenant";
  const config                               = await getActiveSupportFormConfig(
    configScope,
    configScope === "platform" ? null : actor.tenantId,
  );

  const validation = validateDynamicTicketSubmission(config, {
    subject: rawInput.subject,
    description: rawInput.description,
    categoryId: rawInput.categoryId,
    fields: rawInput.fields ?? {},
  });
  if (!validation.ok) {
    return { ok: false, error: validation.error, fieldErrors: validation.fieldErrors };
  }

  const db       = getControlDb();
  const identity = getActorIdentitySummary(actor);

  const idempotencyKey =
    typeof rawInput.idempotencyKey === "string" && rawInput.idempotencyKey.trim().length > 0
      ? rawInput.idempotencyKey.trim().slice(0, 128)
      : null;

  if (idempotencyKey) {
    const existing = await db.supportTicket.findFirst({
      where: {
        tenantId: actor.tenantId,
        creatorUserId: actor.userId,
        idempotencyKey,
      },
      select: { id: true, ticketNumber: true },
    });
    if (existing) {
      return { ok: true, ticketId: existing.id, ticketNumber: existing.ticketNumber, deduplicated: true };
    }
  }

  const attachmentIds = Array.isArray(rawInput.attachmentIds)
    ? [...new Set(rawInput.attachmentIds.filter((id): id is string => typeof id === "string" && isUuid(id)))]
    : [];

  if (attachmentIds.length > config.settings.maxAttachmentsPerMessage) {
    return {
      ok: false,
      error: `You can attach at most ${config.settings.maxAttachmentsPerMessage} files when creating a ticket.`,
    };
  }

  // Gather reliable tenant & creator records from Control DB & Tenant DB.
  const tenantRecord = await db.tenant.findUnique({
    where: { id: actor.tenantId },
    include: {
      domains: {
        where: { status: "active" },
        orderBy: { type: "asc" },
        select: { type: true, hostname: true },
      },
    },
  });
  if (!tenantRecord || tenantRecord.status !== "active") {
    return { ok: false, error: "Tenant account is not active." };
  }
  const preferredDomain =
    tenantRecord.domains.find((d) => d.type === "custom")?.hostname ??
    tenantRecord.domains.find((d) => d.type === "subdomain")?.hostname ??
    actor.tenantDomain;

  const tenantDb  = await openTenantDatabase(actor.tenantId);
  const liveUser  = await tenantDb.user.findUnique({
    where: { id: actor.userId },
    select: { id: true, name: true, email: true, status: true, customerId: true },
  });
  if (!liveUser || liveUser.status !== "active") {
    return { ok: false, error: "Your account is inactive and cannot create support tickets." };
  }

  const ticketId = randomUUID();
  const now      = new Date();
  const year     = now.getUTCFullYear();

  try {
    const createdTicket = await db.$transaction(async (tx) => {
      // Verify pending attachments ownership atomically.
      let pendingAtts: Array<{
        id: string;
        bucketName: string;
        storageKey: string;
        sizeBytes: bigint;
        mimeType: string;
        originalFilename: string;
      }> = [];
      if (attachmentIds.length > 0) {
        pendingAtts = await tx.supportAttachment.findMany({
          where: {
            id: { in: attachmentIds },
            tenantId: actor.tenantId,
            uploaderType: identity.participantType,
            uploaderUserId: identity.userId,
            status: "pending",
          },
          select: {
            id: true,
            bucketName: true,
            storageKey: true,
            sizeBytes: true,
            mimeType: true,
            originalFilename: true,
          },
        });
        if (pendingAtts.length !== attachmentIds.length) {
          throw new Error("INVALID_ATTACHMENTS");
        }
      }

      const seqRows = await tx.$queryRaw<Array<{ last_number: number }>>`
        INSERT INTO "support_ticket_sequences" ("year", "last_number")
        VALUES (${year}, 1)
        ON CONFLICT ("year") DO UPDATE
          SET "last_number" = "support_ticket_sequences"."last_number" + 1
        RETURNING "last_number"
      `;
      const seq          = seqRows[0]?.last_number ?? 1;
      const ticketNumber = `SUP-${year}-${String(seq).padStart(6, "0")}`;

      const ticket = await tx.supportTicket.create({
        data: {
          id: ticketId,
          ticketNumber,
          idempotencyKey,
          tenantId: actor.tenantId,
          tenantNameSnapshot: tenantRecord.name,
          tenantDomainSnapshot: preferredDomain,
          configScope,
          creatorUserId: actor.userId,
          creatorType,
          creatorArea: actor.kind === "customer_user" ? "customer" : "tenant",
          creatorCustomerId: actor.kind === "customer_user" ? actor.customerId : null,
          creatorParentCustomerId: actor.kind === "customer_user" ? actor.parentCustomerId : null,
          creatorNameSnapshot: liveUser.name,
          creatorEmailSnapshot: liveUser.email,
          creatorPhoneSnapshot: actor.kind === "tenant_user" && actor.isPrimary ? tenantRecord.phone : null,
          creatorRoleSnapshot: actor.roleName,
          creatorStatusSnapshot: liveUser.status,
          subject: validation.value.subject,
          description: validation.value.description,
          categoryId: validation.value.category.id,
          categoryNameSnapshot: validation.value.category.name,
          priorityOptionId: validation.value.priorityOption?.id ?? null,
          priorityNameSnapshot: validation.value.priorityOption?.label ?? null,
          ticketTypeOptionId: validation.value.ticketTypeOption?.id ?? null,
          ticketTypeNameSnapshot: validation.value.ticketTypeOption?.label ?? null,
          departmentOptionId: validation.value.departmentOption?.id ?? null,
          departmentNameSnapshot: validation.value.departmentOption?.label ?? null,
          status: "new",
          lastMessageAt: now,
          lastMessagePreview: validation.value.description.slice(0, 200),
        },
        select: { id: true, ticketNumber: true },
      });

      if (validation.value.customFieldValues.length > 0) {
        await tx.supportTicketFieldValue.createMany({
          data: validation.value.customFieldValues.map((fv) => ({
            id: randomUUID(),
            ticketId,
            fieldId: fv.fieldId,
            fieldKeySnapshot: fv.fieldKey,
            fieldLabelSnapshot: fv.fieldLabel,
            fieldTypeSnapshot: fv.fieldType,
            optionId: fv.optionId,
            valueText: fv.valueText,
            displayValueSnapshot: fv.displayValue.slice(0, 1000),
          })),
        });
      }

      if (pendingAtts.length > 0) {
        const updated = await tx.supportAttachment.updateMany({
          where: { id: { in: attachmentIds }, status: "pending" },
          data: { ticketId, status: "attached", expiresAt: null },
        });
        if (updated.count !== pendingAtts.length) {
          throw new Error("INVALID_ATTACHMENTS");
        }
        for (const att of pendingAtts) {
          await commitStoredFileInTx(tx, {
            tenantId: actor.tenantId,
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

      await tx.supportTicketStatusHistory.create({
        data: {
          id: randomUUID(),
          ticketId,
          previousStatus: null,
          newStatus: "new",
          changedByType: identity.participantType,
          changedById: identity.userId,
          changedByName: identity.displayName,
          reason: "Ticket created.",
        },
      });

      await tx.supportTicketActivity.create({
        data: {
          id: randomUUID(),
          ticketId,
          actionType: "ticket_created",
          performedByType: identity.participantType,
          performedById: identity.userId,
          performedByName: identity.displayName,
          newValue: "new",
          description: `Ticket ${ticketNumber} created by ${identity.displayName}.`,
        },
      });

      await recordAudit(tx, {
        actorType: actor.kind,
        actorId: identity.userId,
        tenantId: actor.tenantId,
        action: "support_ticket.created",
        targetType: "support_ticket",
        targetId: ticketId,
        metadata: {
          ticketNumber,
          creatorType,
          category: validation.value.category.name,
          attachmentCount: attachmentIds.length,
        },
        ipAddress: rawInput.ipAddress ?? null,
      });

      return ticket;
    });

    await publishSupportEvent({
      type: "UnreadCountUpdated",
      ticketId: createdTicket.id,
      tenantId: actor.tenantId,
    });

    void dispatchSupportNotification({
      dedupeKey: `ticket_created:${createdTicket.id}`,
      eventKind: "ticket_created",
      ticket: {
        id: createdTicket.id,
        ticketNumber: createdTicket.ticketNumber,
        tenantId: actor.tenantId,
        creatorUserId: actor.userId,
        creatorType,
        creatorArea: actor.kind === "customer_user" ? "customer" : "tenant",
        assignedOwnerId: null,
      },
      excludeActorType: identity.participantType,
      excludeActorId: identity.userId,
      subject: `New Support Ticket ${createdTicket.ticketNumber}: ${validation.value.subject}`,
      description: `${liveUser.name} (${tenantRecord.name}) opened a support request in "${validation.value.category.name}".`,
    });

    return { ok: true, ticketId: createdTicket.id, ticketNumber: createdTicket.ticketNumber };
  } catch (err) {
    if (err instanceof StorageQuotaExceededError) {
      return { ok: false, error: err.message };
    }
    if (err instanceof Error && err.message === "INVALID_ATTACHMENTS") {
      return { ok: false, error: "One or more attached files expired or are invalid. Re-upload and try again." };
    }
    throw err;
  }
}

/**
 * Description: Compute real-time Platform Support Dashboard statistics and highlights respecting permissions.
 * Input: PlatformSupportActor and optional UTC date range.
 * Output: Stats, recently created/updated tickets, awaiting-response tickets, assigned-to-me, recent activities.
 * Use case: `/platform/support` Support Dashboard.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function getPlatformSupportDashboard(
  actor: PlatformSupportActor,
  dateRange?: DateRangeInput | null,
): Promise<{
  stats: SupportDashboardStats;
  recentCreated: SupportTicketListItem[];
  recentUpdated: SupportTicketListItem[];
  awaitingResponse: SupportTicketListItem[];
  assignedToMe: SupportTicketListItem[];
  recentActivities: Array<{
    id: string;
    ticketId: string;
    ticketNumber: string;
    description: string;
    performedByName: string;
    createdAt: string;
  }>;
}> {
  const db        = getControlDb();
  const baseWhere = actorTicketWhere(actor);
  const bounds    = toUtcDateRangeBounds(dateRange);
  const scoped    = bounds ? { AND: [baseWhere, { createdAt: bounds }] } : baseWhere;

  const [statusGroups, unassignedCount, assignedToMeCount] = await Promise.all([
    db.supportTicket.groupBy({
      where: scoped,
      by: ["status"],
      _count: { _all: true },
    }),
    db.supportTicket.count({ where: { AND: [scoped, { assignedOwnerId: null }] } }),
    db.supportTicket.count({ where: { AND: [scoped, { assignedOwnerId: actor.ownerId }] } }),
  ]);

  const countOf = (st: SupportTicketStatusValue) =>
    statusGroups.find((g) => g.status === st)?._count._all ?? 0;
  const total = statusGroups.reduce((acc, g) => acc + g._count._all, 0);

  // Count unread conversations for this Platform Owner accurately in SQL.
  const unreadRows = await db.$queryRaw<Array<{ unread_conversations: bigint }>>`
    SELECT COUNT(DISTINCT m."ticket_id")::bigint AS "unread_conversations"
    FROM "support_messages" m
    JOIN "support_tickets" t ON t."id" = m."ticket_id"
    WHERE (${actor.canViewAll}::boolean OR t."assigned_owner_id" = ${actor.ownerId}::uuid)
      AND m."sender_type"::text <> 'system'
      AND NOT (m."sender_type"::text = 'platform_owner' AND m."sender_user_id" = ${actor.ownerId}::uuid)
      AND NOT EXISTS (
        SELECT 1
        FROM "support_message_receipts" r
        WHERE r."message_id" = m."id"
          AND r."recipient_type"::text = 'platform_owner'
          AND r."recipient_user_id" = ${actor.ownerId}::uuid
          AND r."read_at" IS NOT NULL
      )
  `;

  const [recentCreatedRows, recentUpdatedRows, awaitingRows, mineRows, activityRows] = await Promise.all([
    db.supportTicket.findMany({
      where: baseWhere,
      orderBy: [{ createdAt: "desc" }],
      take: 5,
      include: { priorityOption: { select: { colorTone: true } } },
    }),
    db.supportTicket.findMany({
      where: baseWhere,
      orderBy: [{ updatedAt: "desc" }],
      take: 5,
      include: { priorityOption: { select: { colorTone: true } } },
    }),
    db.supportTicket.findMany({
      where: {
        AND: [
          baseWhere,
          { status: { in: ["new", "pending", "in_progress"] } },
        ],
      },
      orderBy: [{ lastMessageAt: "desc" }, { createdAt: "asc" }],
      take: 5,
      include: { priorityOption: { select: { colorTone: true } } },
    }),
    db.supportTicket.findMany({
      where: {
        AND: [
          baseWhere,
          { assignedOwnerId: actor.ownerId, status: { in: ["new", "pending", "in_progress"] } },
        ],
      },
      orderBy: [{ updatedAt: "desc" }],
      take: 5,
      include: { priorityOption: { select: { colorTone: true } } },
    }),
    db.supportTicketActivity.findMany({
      where: { ticket: baseWhere },
      orderBy: [{ createdAt: "desc" }],
      take: 10,
      include: { ticket: { select: { ticketNumber: true } } },
    }),
  ]);

  const allIds = [
    ...new Set([
      ...recentCreatedRows.map((t) => t.id),
      ...recentUpdatedRows.map((t) => t.id),
      ...awaitingRows.map((t) => t.id),
      ...mineRows.map((t) => t.id),
    ]),
  ];
  const unreadMap = await computeUnreadCountsForTickets(actor, allIds);
  const mapRow    = (t: (typeof recentCreatedRows)[number]): SupportTicketListItem => ({
    id: t.id,
    ticketNumber: t.ticketNumber,
    tenantId: t.tenantId,
    tenantName: t.tenantNameSnapshot,
    tenantDomain: t.tenantDomainSnapshot,
    creatorUserId: t.creatorUserId,
    creatorType: t.creatorType,
    creatorName: t.creatorNameSnapshot,
    creatorEmail: t.creatorEmailSnapshot,
    subject: t.subject,
    categoryId: t.categoryId,
    categoryName: t.categoryNameSnapshot,
    priorityName: t.priorityNameSnapshot,
    priorityTone: t.priorityOption?.colorTone ?? null,
    ticketTypeName: t.ticketTypeNameSnapshot,
    departmentName: t.departmentNameSnapshot,
    status: t.status,
    assignedOwnerId: t.assignedOwnerId,
    assignedOwnerName: t.assignedOwnerNameSnapshot,
    assignedTenantStaffId: t.assignedTenantStaffId,
    assignedTenantStaffName: t.assignedTenantStaffName,
    unreadCount: unreadMap.get(t.id) ?? 0,
    lastMessageAt: t.lastMessageAt?.toISOString() ?? null,
    lastResponseAt: t.lastResponseAt?.toISOString() ?? null,
    lastMessagePreview: t.lastMessagePreview,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  });

  return {
    stats: {
      total,
      newCount: countOf("new"),
      pendingCount: countOf("pending"),
      inProgressCount: countOf("in_progress"),
      settledCount: countOf("settled"),
      rejectedCount: countOf("rejected"),
      unassignedCount,
      assignedToMeCount,
      unreadConversationsCount: Number(unreadRows[0]?.unread_conversations ?? 0),
    },
    recentCreated: recentCreatedRows.map(mapRow),
    recentUpdated: recentUpdatedRows.map(mapRow),
    awaitingResponse: awaitingRows.map(mapRow),
    assignedToMe: mineRows.map(mapRow),
    recentActivities: activityRows.map((a) => ({
      id: a.id,
      ticketId: a.ticketId,
      ticketNumber: a.ticket.ticketNumber,
      description: a.description,
      performedByName: a.performedByName,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}

/**
 * Description: List support tickets with DB-level pagination, search, sorting, filtering, and unread counts.
 * Input: Verified SupportActor and filter parameters.
 * Output: Paginated SupportTicketListItem result strictly filtered by actor visibility.
 * Use case: Platform Ticket Listing, Tenant My Support Tickets, Customer Support Tickets.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function listSupportTickets(
  actor: SupportActor,
  filters: SupportTicketFilterInput = {},
): Promise<{
  items: SupportTicketListItem[];
  total: number;
  page: number;
  pageCount: number;
}> {
  const db       = getControlDb();
  const base     = actorTicketWhere(actor);
  const where    = buildFilterWhere(base, filters, actor);
  const pageSize = Math.min(50, Math.max(1, filters.pageSize ?? 20));
  const pageReq  = Math.max(1, filters.page ?? 1);

  const identity = getActorIdentitySummary(actor);
  let unreadFilterIds: string[] | null = null;
  if (filters.unreadOnly) {
    const unreadTicketRows = await db.$queryRaw<Array<{ ticket_id: string }>>`
      SELECT DISTINCT m."ticket_id"
      FROM "support_messages" m
      WHERE m."sender_type"::text <> 'system'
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
    unreadFilterIds = unreadTicketRows.map((r) => r.ticket_id);
  }

  const finalWhere: Prisma.SupportTicketWhereInput =
    unreadFilterIds !== null ? { AND: [where, { id: { in: unreadFilterIds } }] } : where;

  const total       = await db.supportTicket.count({ where: finalWhere });
  const pageCount   = Math.max(1, Math.ceil(total / pageSize));
  const clampedPage = Math.min(pageReq, pageCount);

  const sortBy  = filters.sortBy ?? "updatedAt";
  const sortDir = filters.sortDir === "asc" ? "asc" : "desc";
  const orderBy: Prisma.SupportTicketOrderByWithRelationInput[] =
    sortBy === "createdAt"
      ? [{ createdAt: sortDir }, { id: "desc" }]
      : sortBy === "lastMessageAt"
        ? [{ lastMessageAt: { sort: sortDir, nulls: "last" } }, { createdAt: "desc" }]
        : [{ updatedAt: sortDir }, { createdAt: "desc" }];

  const rows = await db.supportTicket.findMany({
    where: finalWhere,
    orderBy,
    skip: (clampedPage - 1) * pageSize,
    take: pageSize,
    include: { priorityOption: { select: { colorTone: true } } },
  });

  const unreadMap = await computeUnreadCountsForTickets(
    actor,
    rows.map((r) => r.id),
  );

  return {
    items: rows.map((t) => ({
      id: t.id,
      ticketNumber: t.ticketNumber,
      tenantId: t.tenantId,
      tenantName: t.tenantNameSnapshot,
      tenantDomain: t.tenantDomainSnapshot,
      creatorUserId: t.creatorUserId,
      creatorType: t.creatorType,
      creatorName: t.creatorNameSnapshot,
      creatorEmail: t.creatorEmailSnapshot,
      subject: t.subject,
      categoryId: t.categoryId,
      categoryName: t.categoryNameSnapshot,
      priorityName: t.priorityNameSnapshot,
      priorityTone: t.priorityOption?.colorTone ?? null,
      ticketTypeName: t.ticketTypeNameSnapshot,
      departmentName: t.departmentNameSnapshot,
      status: t.status,
      assignedOwnerId: t.assignedOwnerId,
      assignedOwnerName: t.assignedOwnerNameSnapshot,
      assignedTenantStaffId: t.assignedTenantStaffId,
      assignedTenantStaffName: t.assignedTenantStaffName,
      unreadCount: unreadMap.get(t.id) ?? 0,
      lastMessageAt: t.lastMessageAt?.toISOString() ?? null,
      lastResponseAt: t.lastResponseAt?.toISOString() ?? null,
      lastMessagePreview: t.lastMessagePreview,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    })),
    total,
    page: clampedPage,
    pageCount,
  };
}

/**
 * Description: Load complete Support Ticket detail view including Tenant Info, Creator Info,
 *   Custom Fields, Attachments, Assignment History, Status History, Activity Timeline, and Presence.
 * Input: SupportActor and ticket UUID.
 * Output: Full TicketDetailDTO or null when not found / forbidden.
 * Use case: `/platform/support/tickets/[id]`, `/tenant/support/[id]`, `/customer/support/[id]`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function getSupportTicketDetail(actor: SupportActor, ticketId: string) {
  if (!isUuid(ticketId)) return null;
  const db     = getControlDb();
  const ticket = await db.supportTicket.findUnique({
    where: { id: ticketId },
    include: {
      tenant: {
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
          contactEmail: true,
          phone: true,
          createdAt: true,
          domains: {
            where: { status: "active" },
            orderBy: { type: "asc" },
            select: { type: true, hostname: true },
          },
        },
      },
      priorityOption: { select: { colorTone: true } },
      fieldValues: { orderBy: { createdAt: "asc" } },
      attachments: {
        where: { messageId: null, status: "attached" },
        orderBy: { createdAt: "asc" },
      },
      assignments: { orderBy: { createdAt: "desc" } },
      statusHistory: { orderBy: { createdAt: "desc" } },
      activities: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!ticket) return null;

  const subject: TicketAuthSubject = {
    id: ticket.id,
    tenantId: ticket.tenantId,
    creatorUserId: ticket.creatorUserId,
    creatorType: ticket.creatorType,
    creatorCustomerId: ticket.creatorCustomerId,
    creatorParentCustomerId: ticket.creatorParentCustomerId,
    assignedOwnerId: ticket.assignedOwnerId,
    assignedTenantStaffId: ticket.assignedTenantStaffId,
    status: ticket.status,
  };
  if (!canViewSupportTicket(actor, subject)) return null;

  // Refresh live creator status/email/role from Tenant DB safely (no sensitive credentials exposed).
  let creatorLive = {
    fullName: ticket.creatorNameSnapshot,
    email: ticket.creatorEmailSnapshot,
    phone: ticket.creatorPhoneSnapshot,
    role: ticket.creatorRoleSnapshot ?? "User",
    status: ticket.creatorStatusSnapshot,
  };
  try {
    const tenantDb = await openTenantDatabase(ticket.tenantId);
    const u        = await tenantDb.user.findUnique({
      where: { id: ticket.creatorUserId },
      select: {
        name: true,
        email: true,
        status: true,
        roleAssignment: { select: { role: { select: { name: true } } } },
      },
    });
    if (u) {
      creatorLive = {
        fullName: u.name,
        email: u.email,
        phone: ticket.creatorPhoneSnapshot,
        role: u.roleAssignment?.role?.name ?? creatorLive.role,
        status: u.status,
      };
    }
  } catch {
    // Fallback to immutable snapshots if tenant DB is temporarily offline.
  }

  // Eligible Platform Owners for assignment dropdown (only when actor can assign).
  const eligibleOwners: Array<{ id: string; displayName: string; username: string; roleName: string }> = [];
  if (canAssignSupportTicketPlatform(actor, subject)) {
    const owners = await db.platformOwner.findMany({
      where: { status: "active", role: { status: "active" } },
      select: { id: true, username: true, fullName: true, role: { select: { name: true } } },
      orderBy: [{ isPrimary: "desc" }, { username: "asc" }],
    });
    for (const owner of owners) {
      const access = await loadPlatformAccess(db, owner.id);
      if (access.can("platform.support.view")) {
        eligibleOwners.push({
          id: owner.id,
          displayName: owner.fullName?.trim() || owner.username,
          username: owner.username,
          roleName: owner.role.name,
        });
      }
    }
  }

  // Eligible Tenant Staff for Scenario 2 internal assignment (only for authorized tenant handlers).
  let eligibleTenantStaff: Array<{ id: string; name: string; email: string }> = [];
  if (canAssignSupportTicketTenantStaff(actor, subject)) {
    try {
      const tenantDb = await openTenantDatabase(ticket.tenantId);
      const staff    = await tenantDb.user.findMany({
        where: { customerId: null, status: "active" },
        select: { id: true, name: true, email: true },
        orderBy: [{ isPrimary: "desc" }, { name: "asc" }],
      });
      eligibleTenantStaff = staff;
    } catch {
      eligibleTenantStaff = [];
    }
  }

  // Determine counterpart presence keys cleanly (never leaks global user list).
  const creatorParticipantType =
    ticket.creatorArea === "customer" ? ("customer_user" as const) : ("tenant_user" as const);
  const creatorActorKey = buildSupportActorKey(
    creatorParticipantType,
    ticket.creatorUserId,
    ticket.tenantId,
  );
  const assignedOwnerActorKey = ticket.assignedOwnerId
    ? buildSupportActorKey("platform_owner", ticket.assignedOwnerId, null)
    : null;
  const presenceKeys = [creatorActorKey, ...(assignedOwnerActorKey ? [assignedOwnerActorKey] : [])];
  const presenceMap  = await getPresenceStatusMap(presenceKeys);

  const primaryDomain =
    ticket.tenant.domains.find((d) => d.type === "custom")?.hostname ??
    ticket.tenant.domains.find((d) => d.type === "subdomain")?.hostname ??
    ticket.tenantDomainSnapshot;

  return {
    ticket: {
      id: ticket.id,
      ticketNumber: ticket.ticketNumber,
      configScope: ticket.configScope,
      subject: ticket.subject,
      description: ticket.description,
      categoryId: ticket.categoryId,
      categoryName: ticket.categoryNameSnapshot,
      priorityName: ticket.priorityNameSnapshot,
      priorityTone: ticket.priorityOption?.colorTone ?? null,
      ticketTypeName: ticket.ticketTypeNameSnapshot,
      departmentName: ticket.departmentNameSnapshot,
      status: ticket.status,
      statusLabel: SUPPORT_STATUS_LABELS[ticket.status],
      pendingReason: ticket.pendingReason,
      pendingAt: ticket.pendingAt?.toISOString() ?? null,
      resolutionSummary: ticket.resolutionSummary,
      settledByName: ticket.settledByNameSnapshot,
      settledAt: ticket.settledAt?.toISOString() ?? null,
      rejectionReason: ticket.rejectionReason,
      rejectedByName: ticket.rejectedByNameSnapshot,
      rejectedAt: ticket.rejectedAt?.toISOString() ?? null,
      reopenRequestedAt: ticket.reopenRequestedAt?.toISOString() ?? null,
      reopenRequestReason: ticket.reopenRequestReason,
      reopenRequestedByName: ticket.reopenRequestedByName,
      assignedOwnerId: ticket.assignedOwnerId,
      assignedOwnerName: ticket.assignedOwnerNameSnapshot,
      assignedAt: ticket.assignedAt?.toISOString() ?? null,
      assignedTenantStaffId: ticket.assignedTenantStaffId,
      assignedTenantStaffName: ticket.assignedTenantStaffName,
      createdAt: ticket.createdAt.toISOString(),
      updatedAt: ticket.updatedAt.toISOString(),
      lastMessageAt: ticket.lastMessageAt?.toISOString() ?? null,
      lastResponseAt: ticket.lastResponseAt?.toISOString() ?? null,
    },
    tenantInfo: {
      id: ticket.tenant.id,
      name: ticket.tenant.name,
      domain: primaryDomain,
      contactEmail: ticket.tenant.contactEmail,
      phone: ticket.tenant.phone,
      status: ticket.tenant.status,
      createdAt: ticket.tenant.createdAt.toISOString(),
    },
    creatorInfo: {
      userId: ticket.creatorUserId,
      creatorType: ticket.creatorType,
      fullName: creatorLive.fullName,
      email: creatorLive.email,
      phone: creatorLive.phone,
      role: creatorLive.role,
      status: creatorLive.status,
      createdAt: ticket.createdAt.toISOString(),
    },
    customFields: ticket.fieldValues.map((fv) => ({
      id: fv.id,
      fieldKey: fv.fieldKeySnapshot,
      label: fv.fieldLabelSnapshot,
      fieldType: fv.fieldTypeSnapshot,
      displayValue: fv.displayValueSnapshot,
    })),
    attachments: ticket.attachments.map((att) => ({
      id: att.id,
      originalFilename: att.originalFilename,
      mimeType: att.mimeType,
      extension: att.extension,
      sizeBytes: Number(att.sizeBytes),
      isImage: att.isImage,
      width: att.width,
      height: att.height,
      createdAt: att.createdAt.toISOString(),
    })),
    assignments: ticket.assignments.map((a) => ({
      id: a.id,
      assignmentScope: a.assignmentScope,
      previousOwnerId: a.previousOwnerId,
      previousOwnerName: a.previousOwnerName,
      newOwnerId: a.newOwnerId,
      newOwnerName: a.newOwnerName,
      previousTenantUserName: a.previousTenantUserName,
      newTenantUserName: a.newTenantUserName,
      assignedByName: a.assignedByName,
      reason: a.reason,
      createdAt: a.createdAt.toISOString(),
    })),
    statusHistory: ticket.statusHistory.map((h) => ({
      id: h.id,
      previousStatus: h.previousStatus,
      newStatus: h.newStatus,
      changedByName: h.changedByName,
      changedByType: h.changedByType,
      reason: h.reason,
      isReopen: h.isReopen,
      createdAt: h.createdAt.toISOString(),
    })),
    activities: ticket.activities.map((act) => ({
      id: act.id,
      actionType: act.actionType,
      performedByName: act.performedByName,
      performedByType: act.performedByType,
      previousValue: act.previousValue,
      newValue: act.newValue,
      description: act.description,
      createdAt: act.createdAt.toISOString(),
    })),
    eligibleOwners,
    eligibleTenantStaff,
    presence: {
      creatorActorKey,
      creatorOnline: presenceMap.get(creatorActorKey) ?? false,
      assignedOwnerActorKey,
      assignedOwnerOnline: assignedOwnerActorKey ? (presenceMap.get(assignedOwnerActorKey) ?? false) : false,
    },
    capabilities: {
      canReply: canReplyToSupportTicket(actor, subject),
      canAssignPlatform: canAssignSupportTicketPlatform(actor, subject),
      canAssignTenantStaff: canAssignSupportTicketTenantStaff(actor, subject),
      canManageStatus: canManageSupportTicketStatus(actor, subject),
      canRequestReopen: canRequestTicketReopen(actor, subject),
    },
  };
}

/**
 * Description: Assign or reassign a support ticket to an eligible active Platform Owner.
 * Input: PlatformSupportActor, ticket UUID, target owner UUID (or null to unassign), optional reason, IP.
 * Output: Success or error; immediately revokes previous assignee's WS access unless they hold `view_all`.
 * Use case: Platform Owner ticket assignment & reassignment workflow.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function assignSupportTicketPlatformOwner(
  actor: SupportActor,
  ticketId: string,
  input: { ownerId: string | null; reason?: unknown; ipAddress?: string | null },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(ticketId)) return { ok: false, error: "Ticket not found." };
  if (actor.kind !== "platform_owner") {
    return { ok: false, error: "Only authorized Platform Owners can assign Platform Owners." };
  }

  const db     = getControlDb();
  const ticket = await db.supportTicket.findUnique({ where: { id: ticketId } });
  if (!ticket) return { ok: false, error: "Ticket not found." };

  const subject: TicketAuthSubject = {
    id: ticket.id,
    tenantId: ticket.tenantId,
    creatorUserId: ticket.creatorUserId,
    creatorType: ticket.creatorType,
    creatorCustomerId: ticket.creatorCustomerId,
    creatorParentCustomerId: ticket.creatorParentCustomerId,
    assignedOwnerId: ticket.assignedOwnerId,
    assignedTenantStaffId: ticket.assignedTenantStaffId,
    status: ticket.status,
  };
  if (!canAssignSupportTicketPlatform(actor, subject)) {
    return { ok: false, error: "You are not authorized to assign this ticket." };
  }

  const targetOwnerId = input.ownerId && input.ownerId.trim() ? input.ownerId.trim() : null;
  if (targetOwnerId !== null && !isUuid(targetOwnerId)) {
    return { ok: false, error: "Select a valid Platform Owner." };
  }

  let newOwnerName: string | null = null;
  if (targetOwnerId) {
    const owner = await db.platformOwner.findUnique({
      where: { id: targetOwnerId },
      select: { id: true, username: true, fullName: true, status: true, role: { select: { status: true } } },
    });
    if (!owner || owner.status !== "active" || owner.role.status !== "active") {
      return { ok: false, error: "Selected Platform Owner account is inactive or disabled." };
    }
    const targetAccess = await loadPlatformAccess(db, owner.id);
    if (!targetAccess.can("platform.support.view")) {
      return { ok: false, error: "Selected Platform Owner does not have Support permissions." };
    }
    newOwnerName = owner.fullName?.trim() || owner.username;
  }

  const reasonText = typeof input.reason === "string" ? input.reason.trim().slice(0, 500) || null : null;
  const identity   = getActorIdentitySummary(actor);
  const now        = new Date();
  const isReassign = Boolean(ticket.assignedOwnerId && ticket.assignedOwnerId !== targetOwnerId);

  await db.$transaction(async (tx) => {
    await tx.supportTicket.update({
      where: { id: ticketId },
      data: {
        assignedOwnerId: targetOwnerId,
        assignedOwnerNameSnapshot: newOwnerName,
        assignedAt: targetOwnerId ? now : null,
      },
    });
    await tx.supportTicketAssignment.create({
      data: {
        id: randomUUID(),
        ticketId,
        assignmentScope: "platform",
        previousOwnerId: ticket.assignedOwnerId,
        previousOwnerName: ticket.assignedOwnerNameSnapshot,
        newOwnerId: targetOwnerId,
        newOwnerName,
        assignedByType: identity.participantType,
        assignedById: identity.userId,
        assignedByName: identity.displayName,
        reason: reasonText,
      },
    });
    await tx.supportTicketActivity.create({
      data: {
        id: randomUUID(),
        ticketId,
        actionType: isReassign ? "ticket_reassigned" : "ticket_assigned",
        performedByType: identity.participantType,
        performedById: identity.userId,
        performedByName: identity.displayName,
        previousValue: ticket.assignedOwnerNameSnapshot ?? "Unassigned",
        newValue: newOwnerName ?? "Unassigned",
        description: targetOwnerId
          ? `${isReassign ? "Reassigned" : "Assigned"} ticket to ${newOwnerName}${reasonText ? ` (${reasonText})` : ""}.`
          : `Unassigned ticket from ${ticket.assignedOwnerNameSnapshot ?? "previous owner"}.`,
      },
    });
    await recordAudit(tx, {
      actorType: "super_admin",
      actorId: identity.userId,
      tenantId: ticket.tenantId,
      action: isReassign ? "support_ticket.reassigned" : "support_ticket.assigned",
      targetType: "support_ticket",
      targetId: ticketId,
      metadata: {
        previousOwnerId: ticket.assignedOwnerId,
        newOwnerId: targetOwnerId,
      },
      ipAddress: input.ipAddress ?? null,
    });
  });

  const events: SupportRealtimeEvent[] = [
    {
      type: "TicketAssigned",
      ticketId,
      tenantId: ticket.tenantId,
      previousOwnerId: ticket.assignedOwnerId,
      newOwnerId: targetOwnerId,
      newOwnerName,
      assignedTenantStaffId: ticket.assignedTenantStaffId,
      assignedTenantStaffName: ticket.assignedTenantStaffName,
    },
  ];

  // Immediately revoke previous assignee's WS subscription if they lack `platform.support.view_all`.
  if (ticket.assignedOwnerId && ticket.assignedOwnerId !== targetOwnerId) {
    const prevAccess = await loadPlatformAccess(db, ticket.assignedOwnerId);
    if (!prevAccess.can("platform.support.view_all")) {
      events.push({
        type: "AccessRevoked",
        ticketId,
        targetActorKeys: [buildSupportActorKey("platform_owner", ticket.assignedOwnerId, null)],
      });
    }
  }

  for (const ev of events) {
    await publishSupportEvent(ev);
  }

  if (targetOwnerId && targetOwnerId !== actor.ownerId) {
    void dispatchSupportNotification({
      dedupeKey: `ticket_assigned:${ticketId}:${targetOwnerId}:${now.getTime()}`,
      eventKind: isReassign ? "ticket_reassigned" : "ticket_assigned",
      ticket: {
        id: ticket.id,
        ticketNumber: ticket.ticketNumber,
        tenantId: ticket.tenantId,
        creatorUserId: ticket.creatorUserId,
        creatorType: ticket.creatorType,
        creatorArea: ticket.creatorArea as "tenant" | "customer",
        assignedOwnerId: targetOwnerId,
      },
      explicitOwnerIds: [targetOwnerId],
      subject: `Ticket ${ticket.ticketNumber} assigned to you`,
      description: `${identity.displayName} assigned support ticket "${ticket.subject}" (${ticket.tenantNameSnapshot}) to you.`,
    });
  }

  // Notify tenant/creator of support assignment when assigned to a Platform Owner.
  if (targetOwnerId) {
    void dispatchSupportNotification({
      dedupeKey: `ticket_assigned_requester:${ticketId}:${targetOwnerId}:${now.getTime()}`,
      eventKind: "ticket_assigned",
      ticket: {
        id: ticket.id,
        ticketNumber: ticket.ticketNumber,
        tenantId: ticket.tenantId,
        creatorUserId: ticket.creatorUserId,
        creatorType: ticket.creatorType,
        creatorArea: ticket.creatorArea as "tenant" | "customer",
        assignedOwnerId: targetOwnerId,
      },
      excludeActorType: identity.participantType,
      excludeActorId: identity.userId,
      subject: `Support Representative Assigned to ${ticket.ticketNumber}`,
      description: `${newOwnerName} is now handling your ticket "${ticket.subject}".`,
    });
  }

  return { ok: true };
}

/**
 * Description: Assign a Scenario 2 ticket internally to an active Tenant Staff user.
 * Input: TenantSupportActor, ticket UUID, target staff userId, optional reason, IP.
 * Output: Success or error.
 * Use case: Tenant Admin routing Sub-Tenant/Customer tickets internally.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function assignSupportTicketTenantStaff(
  actor: SupportActor,
  ticketId: string,
  input: { userId: string | null; reason?: unknown; ipAddress?: string | null },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(ticketId)) return { ok: false, error: "Ticket not found." };
  if (actor.kind !== "tenant_user") return { ok: false, error: "Forbidden." };

  const db     = getControlDb();
  const ticket = await db.supportTicket.findUnique({ where: { id: ticketId } });
  if (!ticket) return { ok: false, error: "Ticket not found." };

  const subject: TicketAuthSubject = {
    id: ticket.id,
    tenantId: ticket.tenantId,
    creatorUserId: ticket.creatorUserId,
    creatorType: ticket.creatorType,
    creatorCustomerId: ticket.creatorCustomerId,
    creatorParentCustomerId: ticket.creatorParentCustomerId,
    assignedOwnerId: ticket.assignedOwnerId,
    assignedTenantStaffId: ticket.assignedTenantStaffId,
    status: ticket.status,
  };
  if (!canAssignSupportTicketTenantStaff(actor, subject)) {
    return { ok: false, error: "You are not authorized to assign this ticket." };
  }

  const targetUserId = input.userId && input.userId.trim() ? input.userId.trim() : null;
  let newStaffName: string | null = null;
  if (targetUserId) {
    if (!isUuid(targetUserId)) return { ok: false, error: "Select a valid staff member." };
    const tenantDb = await openTenantDatabase(actor.tenantId);
    const staff    = await tenantDb.user.findFirst({
      where: { id: targetUserId, customerId: null, status: "active" },
      select: { id: true, name: true },
    });
    if (!staff) return { ok: false, error: "Selected staff user is inactive or not found." };
    newStaffName = staff.name;
  }

  const reasonText = typeof input.reason === "string" ? input.reason.trim().slice(0, 500) || null : null;
  const identity   = getActorIdentitySummary(actor);

  await db.$transaction(async (tx) => {
    await tx.supportTicket.update({
      where: { id: ticketId },
      data: {
        assignedTenantStaffId: targetUserId,
        assignedTenantStaffName: newStaffName,
      },
    });
    await tx.supportTicketAssignment.create({
      data: {
        id: randomUUID(),
        ticketId,
        assignmentScope: "tenant_staff",
        previousTenantUserId: ticket.assignedTenantStaffId,
        previousTenantUserName: ticket.assignedTenantStaffName,
        newTenantUserId: targetUserId,
        newTenantUserName: newStaffName,
        assignedByType: identity.participantType,
        assignedById: identity.userId,
        assignedByName: identity.displayName,
        reason: reasonText,
      },
    });
    await tx.supportTicketActivity.create({
      data: {
        id: randomUUID(),
        ticketId,
        actionType: "ticket_assigned",
        performedByType: identity.participantType,
        performedById: identity.userId,
        performedByName: identity.displayName,
        previousValue: ticket.assignedTenantStaffName ?? "Unassigned",
        newValue: newStaffName ?? "Unassigned",
        description: targetUserId
          ? `Assigned ticket internally to ${newStaffName}${reasonText ? ` (${reasonText})` : ""}.`
          : `Cleared internal staff assignment.`,
      },
    });
    await recordAudit(tx, {
      actorType: "tenant_user",
      actorId: identity.userId,
      tenantId: ticket.tenantId,
      action: "support_ticket.assigned",
      targetType: "support_ticket",
      targetId: ticketId,
      metadata: { assignmentScope: "tenant_staff", newStaffId: targetUserId },
      ipAddress: input.ipAddress ?? null,
    });
  });

  await publishSupportEvent({
    type: "TicketAssigned",
    ticketId,
    tenantId: ticket.tenantId,
    previousOwnerId: ticket.assignedOwnerId,
    newOwnerId: ticket.assignedOwnerId,
    newOwnerName: ticket.assignedOwnerNameSnapshot,
    assignedTenantStaffId: targetUserId,
    assignedTenantStaffName: newStaffName,
  });

  return { ok: true };
}

/**
 * Description: Transition ticket status (Pending, In Progress, Settled, Rejected) or reopen a Settled ticket.
 * Input: SupportActor, ticket UUID, targetStatus, reason/summary, isReopen flag, IP.
 * Output: Success or validation/permission error.
 * Use case: Platform Owner & Tenant Admin lifecycle transitions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function transitionSupportTicketStatus(
  actor: SupportActor,
  ticketId: string,
  input: {
    targetStatus: SupportTicketStatusValue;
    reason?: unknown;
    isReopen?: boolean;
    ipAddress?: string | null;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(ticketId)) return { ok: false, error: "Ticket not found." };
  const db     = getControlDb();
  const ticket = await db.supportTicket.findUnique({ where: { id: ticketId } });
  if (!ticket) return { ok: false, error: "Ticket not found." };

  const subject: TicketAuthSubject = {
    id: ticket.id,
    tenantId: ticket.tenantId,
    creatorUserId: ticket.creatorUserId,
    creatorType: ticket.creatorType,
    creatorCustomerId: ticket.creatorCustomerId,
    creatorParentCustomerId: ticket.creatorParentCustomerId,
    assignedOwnerId: ticket.assignedOwnerId,
    assignedTenantStaffId: ticket.assignedTenantStaffId,
    status: ticket.status,
  };
  if (!canManageSupportTicketStatus(actor, subject)) {
    return { ok: false, error: "You are not authorized to update this ticket's status." };
  }

  const check = validateStatusTransition({
    currentStatus: ticket.status,
    targetStatus: input.targetStatus,
    reason: input.reason,
    isReopen: input.isReopen,
  });
  if (!check.ok) return { ok: false, error: check.error };

  const identity = getActorIdentitySummary(actor);
  const now      = new Date();

  const updateData: Prisma.SupportTicketUpdateInput = {
    status: input.targetStatus,
    ...(input.targetStatus === "pending"
      ? {
          pendingReason: check.value.reason,
          pendingByType: identity.participantType,
          pendingById: identity.userId,
          pendingAt: now,
        }
      : {}),
    ...(input.targetStatus === "settled"
      ? {
          resolutionSummary: check.value.reason,
          settledByType: identity.participantType,
          settledById: identity.userId,
          settledByNameSnapshot: identity.displayName,
          settledAt: now,
        }
      : {}),
    ...(input.targetStatus === "rejected"
      ? {
          rejectionReason: check.value.reason,
          rejectedByType: identity.participantType,
          rejectedById: identity.userId,
          rejectedByNameSnapshot: identity.displayName,
          rejectedAt: now,
        }
      : {}),
    ...(check.value.isReopen
      ? {
          reopenRequestedAt: null,
          reopenRequestReason: null,
        }
      : {}),
  };

  await db.$transaction(async (tx) => {
    await tx.supportTicket.update({ where: { id: ticketId }, data: updateData });
    await tx.supportTicketStatusHistory.create({
      data: {
        id: randomUUID(),
        ticketId,
        previousStatus: ticket.status,
        newStatus: input.targetStatus,
        changedByType: identity.participantType,
        changedById: identity.userId,
        changedByName: identity.displayName,
        reason: check.value.reason,
        isReopen: check.value.isReopen,
      },
    });
    await tx.supportTicketActivity.create({
      data: {
        id: randomUUID(),
        ticketId,
        actionType: check.value.isReopen
          ? "ticket_reopened"
          : input.targetStatus === "settled"
            ? "ticket_settled"
            : input.targetStatus === "rejected"
              ? "ticket_rejected"
              : "status_changed",
        performedByType: identity.participantType,
        performedById: identity.userId,
        performedByName: identity.displayName,
        previousValue: SUPPORT_STATUS_LABELS[ticket.status],
        newValue: SUPPORT_STATUS_LABELS[input.targetStatus],
        description: check.value.isReopen
          ? `Ticket reopened from Settled to ${SUPPORT_STATUS_LABELS[input.targetStatus]} by ${identity.displayName}: ${check.value.reason}`
          : `Status changed from ${SUPPORT_STATUS_LABELS[ticket.status]} to ${SUPPORT_STATUS_LABELS[input.targetStatus]} by ${identity.displayName}${check.value.reason ? `: ${check.value.reason}` : "."}`,
      },
    });
    await recordAudit(tx, {
      actorType: actor.kind === "platform_owner" ? "super_admin" : actor.kind,
      actorId: identity.userId,
      tenantId: ticket.tenantId,
      action: check.value.isReopen ? "support_ticket.reopened" : "support_ticket.status_changed",
      targetType: "support_ticket",
      targetId: ticketId,
      metadata: {
        previousStatus: ticket.status,
        newStatus: input.targetStatus,
        isReopen: check.value.isReopen,
      },
      ipAddress: input.ipAddress ?? null,
    });
  });

  await publishSupportEvent({
    type: "TicketStatusChanged",
    ticketId,
    tenantId: ticket.tenantId,
    previousStatus: ticket.status,
    newStatus: input.targetStatus,
    reason: check.value.reason,
    changedByName: identity.displayName,
  });

  const eventKind =
    check.value.isReopen
      ? "ticket_reopened"
      : input.targetStatus === "settled"
        ? "ticket_settled"
        : input.targetStatus === "rejected"
          ? "ticket_rejected"
          : "ticket_status_changed";

  void dispatchSupportNotification({
    dedupeKey: `status:${ticketId}:${input.targetStatus}:${now.getTime()}`,
    eventKind,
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
    subject: `Ticket ${ticket.ticketNumber} is now ${SUPPORT_STATUS_LABELS[input.targetStatus]}`,
    description: `${identity.displayName} updated ticket "${ticket.subject}" to ${SUPPORT_STATUS_LABELS[input.targetStatus]}${check.value.reason ? `: ${check.value.reason}` : "."}`,
  });

  return { ok: true };
}

/**
 * Description: Submit a Reopen Request on a Settled ticket without silently altering ticket status.
 * Input: Creator SupportActor, ticket UUID, reason string, IP.
 * Output: Success or error.
 * Use case: Controlled reopening workflow when a Settled ticket requires further help.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function requestSupportTicketReopen(
  actor: SupportActor,
  ticketId: string,
  rawReason: unknown,
  ipAddress?: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isUuid(ticketId)) return { ok: false, error: "Ticket not found." };
  const reason = typeof rawReason === "string" ? rawReason.trim() : "";
  if (reason.length < 3 || reason.length > 1000) {
    return { ok: false, error: "Enter a reason (3–1000 characters) explaining why this ticket needs reopening." };
  }

  const db     = getControlDb();
  const ticket = await db.supportTicket.findUnique({ where: { id: ticketId } });
  if (!ticket) return { ok: false, error: "Ticket not found." };

  const subject: TicketAuthSubject = {
    id: ticket.id,
    tenantId: ticket.tenantId,
    creatorUserId: ticket.creatorUserId,
    creatorType: ticket.creatorType,
    creatorCustomerId: ticket.creatorCustomerId,
    creatorParentCustomerId: ticket.creatorParentCustomerId,
    assignedOwnerId: ticket.assignedOwnerId,
    assignedTenantStaffId: ticket.assignedTenantStaffId,
    status: ticket.status,
  };
  if (!canRequestTicketReopen(actor, subject)) {
    return { ok: false, error: "Only the requester of a settled ticket may request reopening." };
  }

  const identity = getActorIdentitySummary(actor);
  const now      = new Date();

  await db.$transaction(async (tx) => {
    await tx.supportTicket.update({
      where: { id: ticketId },
      data: {
        reopenRequestedAt: now,
        reopenRequestReason: reason,
        reopenRequestedById: identity.userId,
        reopenRequestedByName: identity.displayName,
      },
    });
    await tx.supportTicketActivity.create({
      data: {
        id: randomUUID(),
        ticketId,
        actionType: "reopen_requested",
        performedByType: identity.participantType,
        performedById: identity.userId,
        performedByName: identity.displayName,
        description: `${identity.displayName} requested to reopen this settled ticket: ${reason}`,
      },
    });
    await recordAudit(tx, {
      actorType: actor.kind === "platform_owner" ? "super_admin" : actor.kind,
      actorId: identity.userId,
      tenantId: ticket.tenantId,
      action: "support_ticket.reopen_requested",
      targetType: "support_ticket",
      targetId: ticketId,
      metadata: { reasonLength: reason.length },
      ipAddress: ipAddress ?? null,
    });
  });

  void dispatchSupportNotification({
    dedupeKey: `reopen_req:${ticketId}:${now.getTime()}`,
    eventKind: "reopen_requested",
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
    subject: `Reopen Requested for ${ticket.ticketNumber}`,
    description: `${identity.displayName} requested to reopen settled ticket "${ticket.subject}": ${reason}`,
  });

  return { ok: true };
}
