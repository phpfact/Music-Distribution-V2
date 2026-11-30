import "server-only";
/**
 * Central Plug & Play Notification Engine (.vibe/memory/notification-engine.md).
 *
 * Orchestrates notification creation, validation, recipient eligibility,
 * independent channel job scheduling, failure-isolated execution, overall
 * status recalculation, and idempotent manual retry.
 *
 * Zero hardcoded channel sending logic lives here — every channel runs through
 * its registered NotificationChannelDriver in ChannelRegistry.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/control/client";
import { recordAudit } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import { consumeRateLimit } from "@/lib/rate-limit";
import { isUuid } from "@/lib/uuid";
import { openTenantDatabase } from "@/lib/workspace/context";
import type { DeliveryExecutionContext } from "./drivers/contract";
import { FIREBASE_FCM_PROVIDER } from "./push/config";
import { firebaseFcmProvider } from "./push/firebase-fcm.provider";
import { getPushProvider } from "./push/provider";
import { hasAnyActiveSubscriptionForRecipients } from "./push/subscriptions";
import {
  kickNotificationQueue,
  registerNotificationJobHandler,
  type ClaimedJob,
} from "./queue";
import {
  resolveNotificationTargets,
  type SelectedIndividualUserInput,
} from "./recipients";
import {
  getChannelDriver,
  listChannelAvailability,
  readChannelRegistryFlags,
} from "./registry";
import {
  ANNOUNCEMENT_PRIORITY_DEFAULT,
  ANNOUNCEMENT_PRIORITY_MAX,
  ANNOUNCEMENT_PRIORITY_MIN,
  ANNOUNCEMENT_STYLES,
  CHANNEL_CATALOG,
  computeOverallNotificationStatus,
  isKnownChannelKey,
  NOTIFICATION_TYPES,
  validateNotificationDescription,
  validateNotificationSubject,
  type AnnouncementStyleValue,
  type ChannelKey,
  type DeliveryStatusValue,
  type NotificationTypeValue,
} from "./types";

const EXECUTION_BATCH_SIZE = 25;

export type CreateNotificationInput = {
  subject: unknown;
  description: unknown;
  notificationType: unknown;
  allTenants: unknown;
  selectedTenantIds: unknown;
  selectedOwnerIds: unknown;
  selectedUsers: unknown;
  selectedChannels: unknown;
  announcementStyle?: unknown;
  announcementPriority?: unknown;
  announcementStartAt?: unknown;
  announcementEndAt?: unknown;
  announcementDismissible?: unknown;
};

export type NotificationFieldErrors = Partial<
  Record<
    | "subject"
    | "description"
    | "notificationType"
    | "recipients"
    | "channels"
    | "announcementPriority"
    | "announcementStartAt"
    | "announcementEndAt",
    string
  >
>;

export type CreateNotificationResult =
  | {
      ok: true;
      notificationId: string;
      overallStatus: string;
      recipientCount: number;
      deliveryCount: number;
      message: string;
    }
  | {
      ok: false;
      error: string;
      fieldErrors?: NotificationFieldErrors;
    };

function parseOptionalDate(raw: unknown): { ok: true; value: Date | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === "") return { ok: true, value: null };
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? { ok: false, error: "Invalid date value." } : { ok: true, value: raw };
  }
  if (typeof raw !== "string") return { ok: false, error: "Invalid date format." };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return { ok: false, error: "Invalid date/time value." };
  return { ok: true, value: parsed };
}

function parseSelectedUsers(raw: unknown): SelectedIndividualUserInput[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const out: SelectedIndividualUserInput[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const obj   = item as Record<string, unknown>;
    const scope = obj.scope;
    if (
      scope !== "platform_owner" &&
      scope !== "tenant_admin" &&
      scope !== "tenant_staff" &&
      scope !== "customer_user"
    ) {
      return null;
    }
    const tenantId = typeof obj.tenantId === "string" && obj.tenantId.trim() ? obj.tenantId.trim() : null;
    const userId   = typeof obj.userId === "string" ? obj.userId.trim() : "";
    if (!userId) return null;
    out.push({ scope, tenantId, userId });
  }
  return out;
}

/**
 * Description: Recalculate and persist `Notification.overallStatus` from its independent delivery rows.
 * Input: Notification UUID.
 * Output: Updated OverallStatusValue.
 * Use case: Called after each channel execution batch completes.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function recalculateNotificationOverallStatus(notificationId: string): Promise<string> {
  const db         = getControlDb();
  const deliveries = await db.notificationDelivery.findMany({
    where: { notificationId },
    select: { status: true },
  });

  const overallStatus = computeOverallNotificationStatus(
    deliveries.map((d) => d.status as DeliveryStatusValue),
  );

  const isTerminal =
    overallStatus === "completed" ||
    overallStatus === "partially_failed" ||
    overallStatus === "failed";

  await db.notification.update({
    where: { id: notificationId },
    data: {
      overallStatus,
      ...(isTerminal ? { completedAt: new Date() } : {}),
    },
  });

  return overallStatus;
}

/**
 * Description: Validate, persist, and queue a multi-channel notification for asynchronous independent execution.
 * Input: Initiating Platform Owner id, untrusted submission payload, and client IP.
 * Output: Notification summary with `"queued"` status or validation/availability error.
 * Use case: Create Notification Server Action & automated tests.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function createAndDispatchNotification(
  actorOwnerId: string,
  input: CreateNotificationInput,
  options: { ipAddress?: string | null; skipRateLimit?: boolean } = {},
): Promise<CreateNotificationResult> {
  // Step 1: Rate limit creation requests (unless disabled in direct unit tests).
  if (!options.skipRateLimit) {
    const rl = await consumeRateLimit({
      key: `notification-create:${actorOwnerId}`,
      limit: 20,
      windowSeconds: 60,
    });
    if (rl === "limited") {
      return { ok: false, error: "Too many notifications created in a short period. Please wait a minute." };
    }
    if (rl === "unavailable") {
      return { ok: false, error: "Rate limiter unavailable. Try again shortly." };
    }
  }

  // Step 2: Validate notification fields.
  const fieldErrors: NotificationFieldErrors = {};

  const subjectCheck = validateNotificationSubject(input.subject);
  if (!subjectCheck.ok) fieldErrors.subject = subjectCheck.error;

  const descriptionCheck = validateNotificationDescription(input.description);
  if (!descriptionCheck.ok) fieldErrors.description = descriptionCheck.error;

  const notificationType = NOTIFICATION_TYPES.find((item) => item === input.notificationType);
  if (!notificationType) fieldErrors.notificationType = "Select a valid notification type.";

  const rawChannels = Array.isArray(input.selectedChannels) ? input.selectedChannels : [];
  const channelSet  = new Set<ChannelKey>();
  for (const ch of rawChannels) {
    if (!isKnownChannelKey(ch)) {
      fieldErrors.channels = "One or more selected channels are invalid.";
      break;
    }
    channelSet.add(ch);
  }
  if (channelSet.size === 0 && !fieldErrors.channels) {
    fieldErrors.channels = "Select at least one active notification channel.";
  }
  if (channelSet.has("sms")) {
    fieldErrors.channels = "SMS is Coming Soon and cannot be selected or executed.";
  }

  const allTenants        = input.allTenants === true;
  const selectedTenantIds = Array.isArray(input.selectedTenantIds)
    ? input.selectedTenantIds.filter((item): item is string => typeof item === "string")
    : [];
  const selectedOwnerIds = Array.isArray(input.selectedOwnerIds)
    ? input.selectedOwnerIds.filter((item): item is string => typeof item === "string")
    : [];
  const selectedUsers = parseSelectedUsers(input.selectedUsers);
  if (selectedUsers === null) {
    fieldErrors.recipients = "Invalid individual recipient selection.";
  }

  if (
    !allTenants &&
    selectedTenantIds.length === 0 &&
    selectedOwnerIds.length === 0 &&
    (selectedUsers?.length ?? 0) === 0
  ) {
    fieldErrors.recipients = "Select at least one tenant, Platform Owner, or eligible individual user.";
  }

  const startDateCheck = parseOptionalDate(input.announcementStartAt);
  if (!startDateCheck.ok) fieldErrors.announcementStartAt = startDateCheck.error;
  const endDateCheck = parseOptionalDate(input.announcementEndAt);
  if (!endDateCheck.ok) fieldErrors.announcementEndAt = endDateCheck.error;
  if (
    startDateCheck.ok &&
    endDateCheck.ok &&
    startDateCheck.value &&
    endDateCheck.value &&
    startDateCheck.value.getTime() > endDateCheck.value.getTime()
  ) {
    fieldErrors.announcementEndAt = "End Date cannot be earlier than Start Date.";
  }

  if (
    Object.keys(fieldErrors).length > 0 ||
    !subjectCheck.ok ||
    !descriptionCheck.ok ||
    !notificationType ||
    !selectedUsers ||
    !startDateCheck.ok ||
    !endDateCheck.ok
  ) {
    return { ok: false, error: "Fix the highlighted validation errors.", fieldErrors };
  }

  // Step 3: Check channel availability in registry (separate from static catalog).
  const selectedChannels = [...channelSet];
  const availability     = await listChannelAvailability();
  const availByKey       = new Map(availability.map((item) => [item.key, item]));

  for (const ch of selectedChannels) {
    const status = availByKey.get(ch);
    if (!status || status.comingSoon || !status.registered || !status.enabled || !status.available) {
      return {
        ok: false,
        error: status?.reason ?? `Channel "${ch}" is currently unavailable.`,
        fieldErrors: { channels: status?.reason ?? `Channel "${ch}" is unavailable.` },
      };
    }
    const driver = getChannelDriver(ch);
    if (driver) {
      const payloadValid = driver.validatePayload({
        subject: subjectCheck.value,
        description: descriptionCheck.value,
        notificationType,
        announcementStartAt: startDateCheck.value,
        announcementEndAt: endDateCheck.value,
      });
      if (!payloadValid.ok) {
        return { ok: false, error: payloadValid.error };
      }
    }
  }

  // Step 4: Server-side recipient & tenant verification + channel eligibility expansion.
  const resolved = await resolveNotificationTargets({
    allTenants,
    selectedTenantIds,
    selectedOwnerIds,
    selectedUsers,
    selectedChannels,
  });
  if (!resolved.ok) {
    return { ok: false, error: resolved.error, fieldErrors: { recipients: resolved.error } };
  }
  if (resolved.recipients.length === 0) {
    return {
      ok: false,
      error: "No active eligible recipients matched your selection.",
      fieldErrors: { recipients: "No active eligible recipients matched your selection." },
    };
  }

  // Step 5: Match eligible recipients to each selected channel independently.
  const hasAnnouncement = selectedChannels.includes("announcement_bar");
  const announcementStyle: AnnouncementStyleValue =
    ANNOUNCEMENT_STYLES.find((s) => s === input.announcementStyle) ?? "info";
  let announcementPriority = ANNOUNCEMENT_PRIORITY_DEFAULT;
  if (hasAnnouncement && input.announcementPriority !== undefined && input.announcementPriority !== null && input.announcementPriority !== "") {
    const rawPriority = Number(input.announcementPriority);
    if (!Number.isInteger(rawPriority) || rawPriority < ANNOUNCEMENT_PRIORITY_MIN || rawPriority > ANNOUNCEMENT_PRIORITY_MAX) {
      return {
        ok: false,
        error: `Announcement priority must be a whole number between ${ANNOUNCEMENT_PRIORITY_MIN} and ${ANNOUNCEMENT_PRIORITY_MAX}.`,
        fieldErrors: {
          announcementPriority: `Enter a priority between ${ANNOUNCEMENT_PRIORITY_MIN} and ${ANNOUNCEMENT_PRIORITY_MAX}.`,
        },
      };
    }
    announcementPriority = rawPriority;
  }
  const announcementDismissible =
    typeof input.announcementDismissible === "boolean" ? input.announcementDismissible : true;

  const notificationId = randomUUID();
  const recipientRows  = resolved.recipients.map((rec) => ({
    id: randomUUID(),
    ...rec,
  }));

  const deliveryRows: Array<{
    id: string;
    recipientId: string;
    tenantId: string | null;
    channelKey: ChannelKey;
    channelNameSnapshot: string;
    idempotencyKey: string;
  }> = [];

  for (const ch of selectedChannels) {
    const channelDef = CHANNEL_CATALOG.find((item) => item.key === ch)!;
    for (const rec of recipientRows) {
      // Announcement Bar only targets tenant_announcement rows; all other channels target user rows.
      if (ch === "announcement_bar" && rec.recipientScope !== "tenant_announcement") continue;
      if (ch !== "announcement_bar" && rec.recipientScope === "tenant_announcement") continue;

      deliveryRows.push({
        id: randomUUID(),
        recipientId: rec.id,
        tenantId: rec.tenantId,
        channelKey: ch,
        channelNameSnapshot: channelDef.displayName,
        idempotencyKey: `${notificationId}:${rec.id}:${ch}`,
      });
    }
  }

  if (deliveryRows.length === 0) {
    return {
      ok: false,
      error: "No selected channels are eligible for the chosen recipients (e.g., Announcement Bar requires at least one tenant).",
      fieldErrors: { channels: "Selected channels have no eligible recipients." },
    };
  }

  // Step 6: Persist notification, recipients, independent deliveries, and per-channel queue jobs.
  const db = getControlDb();
  const activeChannelsForJobs = [...new Set(deliveryRows.map((d) => d.channelKey))];

  await db.$transaction(async (tx) => {
    await tx.notification.create({
      data: {
        id: notificationId,
        subject: subjectCheck.value,
        description: descriptionCheck.value,
        notificationType: notificationType as NotificationTypeValue,
        targetMode: resolved.targetMode,
        overallStatus: "queued",
        announcementActive: true,
        announcementStyle: hasAnnouncement ? announcementStyle : null,
        announcementPriority: hasAnnouncement ? announcementPriority : null,
        announcementStartAt: hasAnnouncement ? startDateCheck.value : null,
        announcementEndAt: hasAnnouncement ? endDateCheck.value : null,
        announcementDismissible: hasAnnouncement ? announcementDismissible : true,
        createdById: actorOwnerId,
      },
    });

    if (resolved.selectedTenants.length > 0) {
      await tx.notificationSelectedTenant.createMany({
        data: resolved.selectedTenants.map((tenant) => ({
          id: randomUUID(),
          notificationId,
          tenantId: tenant.id,
          tenantNameSnapshot: tenant.name,
        })),
      });
    }

    await tx.notificationSelectedChannel.createMany({
      data: selectedChannels.map((ch) => {
        const def = CHANNEL_CATALOG.find((c) => c.key === ch)!;
        return {
          id: randomUUID(),
          notificationId,
          channelKey: ch,
          channelNameSnapshot: def.displayName,
        };
      }),
    });

    await tx.notificationRecipient.createMany({
      data: recipientRows.map((rec) => ({
        id: rec.id,
        notificationId,
        recipientScope: rec.recipientScope,
        tenantId: rec.tenantId,
        tenantNameSnapshot: rec.tenantNameSnapshot,
        userId: rec.userId,
        displayName: rec.displayName,
        email: rec.email,
        eligibilityKey: rec.eligibilityKey,
      })),
    });

    await tx.notificationDelivery.createMany({
      data: deliveryRows.map((d) => ({
        id: d.id,
        notificationId,
        recipientId: d.recipientId,
        tenantId: d.tenantId,
        channelKey: d.channelKey,
        channelNameSnapshot: d.channelNameSnapshot,
        status: "queued",
        idempotencyKey: d.idempotencyKey,
      })),
    });

    await tx.notificationJob.createMany({
      data: activeChannelsForJobs.map((ch) => ({
        id: randomUUID(),
        notificationId,
        channelKey: ch,
        jobType: "dispatch_channel",
        payload: { triggerSource: "initial" },
        dedupeKey: `initial:${notificationId}:${ch}`,
        status: "queued",
      })),
    });

    await tx.notificationEvent.createMany({
      data: activeChannelsForJobs.map((ch) => ({
        id: randomUUID(),
        notificationId,
        actorScope: "platform_owner",
        actorId: actorOwnerId,
        channelKey: ch,
        eventType: "queued",
        metadata: { recipientDeliveries: deliveryRows.filter((d) => d.channelKey === ch).length },
      })),
    });

    await recordAudit(tx, {
      actorType: "super_admin",
      actorId: actorOwnerId,
      tenantId: null,
      action: "notification.created",
      targetType: "notification",
      targetId: notificationId,
      metadata: {
        notificationType,
        targetMode: resolved.targetMode,
        channels: selectedChannels,
        recipientCount: recipientRows.length,
        tenantCount: resolved.selectedTenants.length,
      },
      ipAddress: options.ipAddress ?? null,
    });
  });

  // Wake up background workers independently without blocking the HTTP response.
  kickNotificationQueue();

  return {
    ok: true,
    notificationId,
    overallStatus: "queued",
    recipientCount: recipientRows.length,
    deliveryCount: deliveryRows.length,
    message: "Notification queued for independent channel delivery.",
  };
}

/**
 * Description: Execute one independent per-channel job in batches without coupling channels.
 * Input: ClaimedJob from PostgreSQL queue.
 * Output: Nothing; updates delivery rows, attempt history, events, and overall status.
 * Use case: Queue worker handler registered on startup.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
async function executeChannelJob(job: ClaimedJob): Promise<void> {
  const db           = getControlDb();
  const notification = await db.notification.findUnique({
    where: { id: job.notificationId },
  });
  if (!notification) return;

  await db.notification.updateMany({
    where: { id: notification.id, overallStatus: "queued" },
    data: { overallStatus: "processing" },
  });

  const triggerSource =
    job.payload.triggerSource === "manual_retry"
      ? "manual_retry"
      : job.payload.triggerSource === "auto_retry"
        ? "auto_retry"
        : "initial";
  const retryRequestId = typeof job.payload.retryRequestId === "string" ? job.payload.retryRequestId : null;
  const explicitResend = job.payload.explicitResend === true;
  const deliveryIdsFilter = Array.isArray(job.payload.deliveryIds)
    ? job.payload.deliveryIds.filter((id): id is string => typeof id === "string")
    : null;

  const driver = getChannelDriver(job.channelKey);
  const flags  = await readChannelRegistryFlags();
  const flag   = flags.get(job.channelKey);
  const enabledInRegistry = flag ? flag.enabled && !flag.isComingSoon : !CHANNEL_CATALOG.find((c) => c.key === job.channelKey)?.isComingSoon;

  let lastSeenId: string | null = null;
  for (;;) {
    const batch: Array<{
      id: string;
      tenantId: string | null;
      channelNameSnapshot: string;
      attemptCount: number;
      sentAt: Date | null;
      deliveredAt: Date | null;
      idempotencyKey: string;
      status: string;
      recipient: {
        id: string;
        recipientScope: "platform_owner" | "tenant_admin" | "tenant_staff" | "customer_user" | "tenant_announcement";
        tenantId: string | null;
        tenantNameSnapshot: string | null;
        userId: string;
        displayName: string;
        email: string | null;
      };
    }> = await db.notificationDelivery.findMany({
      where: {
        notificationId: notification.id,
        channelKey: job.channelKey,
        ...(deliveryIdsFilter
          ? { id: { in: deliveryIdsFilter } }
          : { status: { in: ["queued", "pending", "retrying"] } }),
        ...(lastSeenId ? { id: { gt: lastSeenId } } : {}),
      },
      include: {
        recipient: true,
      },
      orderBy: { id: "asc" },
      take: EXECUTION_BATCH_SIZE,
    });

    if (batch.length === 0) break;
    lastSeenId = batch.at(-1)!.id;

    for (const delivery of batch) {
      if (!driver || !enabledInRegistry) {
        const reason = !driver
          ? `Channel driver "${job.channelKey}" is no longer registered.`
          : `Channel "${delivery.channelNameSnapshot}" is disabled.`;
        const nextAttemptNo = delivery.attemptCount + 1;
        await db.$transaction([
          db.notificationDelivery.update({
            where: { id: delivery.id },
            data: {
              status: "failed",
              attemptCount: nextAttemptNo,
              lastAttemptAt: new Date(),
              failureReason: reason,
              lastError: reason,
            },
          }),
          db.notificationDeliveryAttempt.create({
            data: {
              deliveryId: delivery.id,
              notificationId: notification.id,
              attemptNumber: nextAttemptNo,
              triggerSource,
              retryRequestId,
              providerKey: job.channelKey,
              isFallback: false,
              status: "failed",
              failureReason: reason,
              errorMessage: reason,
              finishedAt: new Date(),
            },
          }),
        ]);
        continue;
      }

      try {
        await db.notificationDelivery.update({
          where: { id: delivery.id },
          data: { status: "sending" },
        });

        const ctx: DeliveryExecutionContext = {
          notification: {
            id: notification.id,
            subject: notification.subject,
            description: notification.description,
            notificationType: notification.notificationType,
            announcementActive: notification.announcementActive,
            announcementStyle: notification.announcementStyle,
            announcementPriority: notification.announcementPriority,
            announcementStartAt: notification.announcementStartAt,
            announcementEndAt: notification.announcementEndAt,
            announcementDismissible: notification.announcementDismissible,
          },
          recipient: delivery.recipient,
          delivery: {
            id: delivery.id,
            attemptCount: delivery.attemptCount,
            sentAt: delivery.sentAt,
            deliveredAt: delivery.deliveredAt,
            idempotencyKey: delivery.idempotencyKey,
          },
          triggerSource,
          retryRequestId,
          explicitResend,
        };

        const result      = await driver.sendDelivery(ctx);
        let attemptCursor = delivery.attemptCount;
        const now         = new Date();

        await db.$transaction(async (tx) => {
          for (const attempt of result.attempts) {
            attemptCursor += 1;
            await tx.notificationDeliveryAttempt.create({
              data: {
                deliveryId: delivery.id,
                notificationId: notification.id,
                attemptNumber: attemptCursor,
                triggerSource: attempt.isFallback ? "smtp_fallback" : triggerSource,
                retryRequestId,
                providerKey: attempt.providerKey,
                isFallback: attempt.isFallback,
                status: attempt.status,
                providerResponseId: attempt.providerResponseId ?? null,
                failureReason: attempt.failureReason ?? null,
                errorMessage: attempt.errorMessage ?? null,
                finishedAt: now,
              },
            });
          }

          await tx.notificationDelivery.update({
            where: { id: delivery.id },
            data: {
              status: result.status,
              attemptCount: attemptCursor,
              lastAttemptAt: now,
              providerName: result.providerName,
              ...(result.providerMessageId !== undefined ? { providerMessageId: result.providerMessageId } : {}),
              failureReason: result.failureReason ?? null,
              lastError: result.errorMessage ?? null,
              ...(result.sentAt ? { sentAt: result.sentAt } : {}),
              ...(result.deliveredAt ? { deliveredAt: result.deliveredAt } : {}),
            },
          });

          if (result.events && result.events.length > 0) {
            await tx.notificationEvent.createMany({
              data: result.events.map((event) => ({
                notificationId: notification.id,
                deliveryId: delivery.id,
                tenantId: delivery.tenantId,
                actorScope: "system",
                channelKey: job.channelKey,
                eventType: event.eventType,
                metadata: (event.metadata ?? {}) as Prisma.InputJsonValue,
                occurredAt: now,
              })),
            });
          }
        });
      } catch (error) {
        const message = sanitizeLogMessage(error instanceof Error ? error.message : String(error)).slice(0, 950);
        const nextAttemptNo = delivery.attemptCount + 1;
        await db.$transaction([
          db.notificationDelivery.update({
            where: { id: delivery.id },
            data: {
              status: "failed",
              attemptCount: nextAttemptNo,
              lastAttemptAt: new Date(),
              failureReason: "Unexpected channel driver error",
              lastError: message,
            },
          }),
          db.notificationDeliveryAttempt.create({
            data: {
              deliveryId: delivery.id,
              notificationId: notification.id,
              attemptNumber: nextAttemptNo,
              triggerSource,
              retryRequestId,
              providerKey: job.channelKey,
              isFallback: false,
              status: "failed",
              failureReason: "Unexpected channel driver error",
              errorMessage: message,
              finishedAt: new Date(),
            },
          }),
        ]);
      }
    }

    if (deliveryIdsFilter) break;
  }

  await recalculateNotificationOverallStatus(notification.id);
}

registerNotificationJobHandler(executeChannelJob);

// ---------------------------------------------------------------------------
// Manual Retry & Eligibility Inspection

export type RetryChannelOption = {
  channelKey: ChannelKey;
  displayName: string;
  originallySelected: boolean;
  eligibleForRetry: boolean;
  disabledReason: string | null;
  failedOrPendingCount: number;
  succeededCount: number;
};

export type RetryPopupModel = {
  notificationId: string;
  subject: string;
  channels: RetryChannelOption[];
};

/**
 * Description: Build the channel-selection popup state for retrying a historical notification.
 * Input: Notification UUID.
 * Output: RetryPopupModel showing eligible/ineligible channels (`Announcement Bar` & `Software Notification` disabled).
 * Use case: Opening the manual Retry dialog from Notification History or Details.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function getRetryPopupModel(notificationId: string): Promise<RetryPopupModel | null> {
  if (!isUuid(notificationId)) return null;
  const db           = getControlDb();
  const notification = await db.notification.findUnique({
    where: { id: notificationId },
    select: {
      id: true,
      subject: true,
      selectedChannels: { select: { channelKey: true, channelNameSnapshot: true } },
      recipients: { select: { id: true, recipientScope: true, tenantId: true, userId: true } },
      deliveries: { select: { channelKey: true, status: true } },
    },
  });
  if (!notification) return null;

  const availability = await listChannelAvailability();
  const availByKey   = new Map(availability.map((item) => [item.key, item]));

  // Check FCM availability & batched subscription presence ONLY if Push Notification was part of this notification.
  const hasPushChannel = notification.selectedChannels.some((c) => c.channelKey === "push_notification");
  const pushProvider   = getPushProvider(FIREBASE_FCM_PROVIDER) ?? firebaseFcmProvider;
  const pushAvail      = hasPushChannel ? await pushProvider.getAvailability() : { available: false };
  const hasAnyPushSub  =
    hasPushChannel && pushAvail.available
      ? await hasAnyActiveSubscriptionForRecipients(notification.recipients)
      : false;

  const channels: RetryChannelOption[] = notification.selectedChannels.map((ch) => {
    const key      = ch.channelKey as ChannelKey;
    const def      = CHANNEL_CATALOG.find((c) => c.key === key);
    const chAvail  = availByKey.get(key);
    const chDels   = notification.deliveries.filter((d) => d.channelKey === key);
    const failedOrPendingCount = chDels.filter(
      (d) => d.status === "failed" || d.status === "pending" || d.status === "queued" || d.status === "skipped",
    ).length;
    const succeededCount = chDels.filter(
      (d) => d.status === "sent" || d.status === "delivered" || d.status === "created",
    ).length;

    let eligibleForRetry = true;
    let disabledReason: string | null = null;

    if (key === "announcement_bar" || key === "software_notification") {
      eligibleForRetry = false;
      disabledReason   = `${ch.channelNameSnapshot} is not eligible for resend.`;
    } else if (def?.isComingSoon || chAvail?.comingSoon) {
      eligibleForRetry = false;
      disabledReason   = "Channel is Coming Soon.";
    } else if (!chAvail?.available) {
      eligibleForRetry = false;
      disabledReason   = chAvail?.reason ?? "Channel is currently unavailable.";
    } else if (key === "push_notification" && !hasAnyPushSub) {
      eligibleForRetry = false;
      disabledReason   = "No targeted recipients currently have valid active FCM subscriptions.";
    }

    return {
      channelKey: key,
      displayName: ch.channelNameSnapshot,
      originallySelected: true,
      eligibleForRetry,
      disabledReason,
      failedOrPendingCount,
      succeededCount,
    };
  });

  return {
    notificationId: notification.id,
    subject: notification.subject,
    channels,
  };
}

export type RetryNotificationResult =
  | { ok: true; deduplicated: boolean; queuedChannels: ChannelKey[]; queuedDeliveryCount: number; message: string }
  | { ok: false; error: string };

/**
 * Description: Retry only the Platform Owner-selected eligible channels of a historical notification.
 * Input: Owner id, notification id, selected channels, idempotency `retryRequestId`, and optional `includeSucceeded`.
 * Output: Queued channel summary (deduplicating duplicate submissions of the same `retryRequestId`).
 * Use case: Manual Retry popup submission.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function retryNotificationChannels(
  actorOwnerId: string,
  notificationId: string,
  rawInput: {
    selectedChannels: unknown;
    retryRequestId: unknown;
    includeSucceeded?: unknown;
  },
  options: { ipAddress?: string | null; skipRateLimit?: boolean } = {},
): Promise<RetryNotificationResult> {
  if (!isUuid(notificationId)) return { ok: false, error: "Notification not found." };

  if (!options.skipRateLimit) {
    const rl = await consumeRateLimit({
      key: `notification-retry:${actorOwnerId}`,
      limit: 30,
      windowSeconds: 60,
    });
    if (rl === "limited") {
      return { ok: false, error: "Too many retry requests. Please wait a moment." };
    }
    if (rl === "unavailable") {
      return { ok: false, error: "Rate limiter unavailable. Try again shortly." };
    }
  }

  const retryRequestId = typeof rawInput.retryRequestId === "string" ? rawInput.retryRequestId.trim() : "";
  if (!retryRequestId || retryRequestId.length > 100) {
    return { ok: false, error: "Invalid retry request token." };
  }

  const selectedChannels = Array.isArray(rawInput.selectedChannels)
    ? [...new Set(rawInput.selectedChannels.filter((c): c is ChannelKey => isKnownChannelKey(c)))]
    : [];
  if (selectedChannels.length === 0) {
    return { ok: false, error: "Select at least one eligible channel to retry." };
  }

  // Strictly block Announcement Bar, Software Notification, and SMS from retry.
  for (const ch of selectedChannels) {
    if (ch === "announcement_bar" || ch === "software_notification" || ch === "sms") {
      return { ok: false, error: `Channel "${ch}" is not eligible for retry.` };
    }
  }

  const includeSucceeded = rawInput.includeSucceeded === true;
  const model            = await getRetryPopupModel(notificationId);
  if (!model) return { ok: false, error: "Notification not found." };

  const modelByKey = new Map(model.channels.map((item) => [item.channelKey, item]));
  for (const ch of selectedChannels) {
    const entry = modelByKey.get(ch);
    if (!entry) {
      return { ok: false, error: `Channel "${ch}" was not part of the original notification.` };
    }
    if (!entry.eligibleForRetry) {
      return { ok: false, error: entry.disabledReason ?? `Channel "${entry.displayName}" is not eligible for retry.` };
    }
  }

  const db                 = getControlDb();
  const idempotencyKey     = `${notificationId}:${retryRequestId}`;
  const existingRequest    = await db.notificationRetryRequest.findUnique({
    where: { idempotencyKey },
    select: { id: true },
  });
  if (existingRequest) {
    return {
      ok: true,
      deduplicated: true,
      queuedChannels: [],
      queuedDeliveryCount: 0,
      message: "This retry request was already processed.",
    };
  }

  const targetDeliveries = await db.notificationDelivery.findMany({
    where: {
      notificationId,
      channelKey: { in: selectedChannels },
      ...(includeSucceeded ? {} : { status: { in: ["failed", "pending", "queued", "skipped"] } }),
    },
    select: { id: true, channelKey: true },
  });

  if (targetDeliveries.length === 0) {
    return {
      ok: false,
      error: "Selected channels have no failed or pending deliveries left to retry (enable explicit resend to re-send successful deliveries).",
    };
  }

  const deliveriesByChannel = new Map<ChannelKey, string[]>();
  for (const del of targetDeliveries) {
    const ch   = del.channelKey as ChannelKey;
    const list = deliveriesByChannel.get(ch) ?? [];
    list.push(del.id);
    deliveriesByChannel.set(ch, list);
  }

  const queuedChannels = [...deliveriesByChannel.keys()];

  try {
    await db.$transaction(async (tx) => {
      await tx.notificationRetryRequest.create({
        data: {
          notificationId,
          idempotencyKey,
          selectedChannels: queuedChannels,
          includeSucceeded,
          requestedById: actorOwnerId,
        },
      });

      await tx.notificationDelivery.updateMany({
        where: { id: { in: targetDeliveries.map((d) => d.id) } },
        data: { status: "retrying", nextRetryAt: null },
      });

      await tx.notification.update({
        where: { id: notificationId },
        data: { overallStatus: "processing" },
      });

      await tx.notificationJob.createMany({
        data: queuedChannels.map((ch) => ({
          id: randomUUID(),
          notificationId,
          channelKey: ch,
          jobType: "retry_channel",
          payload: {
            triggerSource: "manual_retry",
            retryRequestId,
            explicitResend: includeSucceeded,
            deliveryIds: deliveriesByChannel.get(ch) ?? [],
          },
          dedupeKey: `retry:${notificationId}:${retryRequestId}:${ch}`,
          status: "queued",
        })),
      });

      await tx.notificationEvent.createMany({
        data: queuedChannels.map((ch) => ({
          id: randomUUID(),
          notificationId,
          actorScope: "platform_owner",
          actorId: actorOwnerId,
          channelKey: ch,
          eventType: "retried",
          metadata: {
            retryRequestId,
            deliveryCount: deliveriesByChannel.get(ch)?.length ?? 0,
            includeSucceeded,
          },
        })),
      });

      await recordAudit(tx, {
        actorType: "super_admin",
        actorId: actorOwnerId,
        tenantId: null,
        action: "notification.retried",
        targetType: "notification",
        targetId: notificationId,
        metadata: {
          channels: queuedChannels,
          deliveryCount: targetDeliveries.length,
          includeSucceeded,
        },
        ipAddress: options.ipAddress ?? null,
      });
    });
  } catch (error) {
    // Handle concurrent duplicate submit racing at the UNIQUE index cleanly.
    if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "P2002") {
      return {
        ok: true,
        deduplicated: true,
        queuedChannels: [],
        queuedDeliveryCount: 0,
        message: "This retry request was already processed.",
      };
    }
    throw error;
  }

  kickNotificationQueue();

  return {
    ok: true,
    deduplicated: false,
    queuedChannels,
    queuedDeliveryCount: targetDeliveries.length,
    message: `Queued retry for ${queuedChannels.length} channel${queuedChannels.length === 1 ? "" : "s"} (${targetDeliveries.length} deliveries).`,
  };
}

/**
 * Description: Update an Announcement Bar's active status or schedule across targeted tenant DBs without recreating records.
 * Input: Platform owner id, notification id, new `active` flag, and client IP.
 * Output: Success flag and count of updated tenant databases.
 * Use case: Announcement Bar lifecycle management from Notification Details page.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function setNotificationAnnouncementActive(
  actorOwnerId: string,
  notificationId: string,
  active: boolean,
  ipAddress: string | null = null,
): Promise<{ ok: true; updatedTenants: number } | { ok: false; error: string }> {
  if (!isUuid(notificationId)) return { ok: false, error: "Notification not found." };
  const db           = getControlDb();
  const notification = await db.notification.findUnique({
    where: { id: notificationId },
    select: {
      id: true,
      selectedChannels: { select: { channelKey: true } },
      selectedTenants: { select: { tenantId: true } },
    },
  });
  if (!notification || !notification.selectedChannels.some((c) => c.channelKey === "announcement_bar")) {
    return { ok: false, error: "This notification does not have an Announcement Bar." };
  }

  await db.notification.update({
    where: { id: notificationId },
    data: { announcementActive: active },
  });

  let updatedTenants = 0;
  for (let i = 0; i < notification.selectedTenants.length; i += 5) {
    const slice   = notification.selectedTenants.slice(i, i + 5);
    const results = await Promise.all(
      slice.map(async (target) => {
        try {
          const tenantDb = await openTenantDatabase(target.tenantId);
          const res      = await tenantDb.tenantAnnouncement.updateMany({
            where: { sourceNotificationId: notificationId },
            data: { isActive: active },
          });
          return res.count > 0 ? 1 : 0;
        } catch (error) {
          console.error(
            `[announcement] failed syncing active=${active} for tenant ${target.tenantId}: ${sanitizeLogMessage(
              error instanceof Error ? error.message : String(error),
            )}`,
          );
          return 0;
        }
      }),
    );
    for (const count of results) updatedTenants += count;
  }

  await recordAudit(db, {
    actorType: "super_admin",
    actorId: actorOwnerId,
    tenantId: null,
    action: "notification.announcement_updated",
    targetType: "notification",
    targetId: notificationId,
    metadata: { active, updatedTenants },
    ipAddress,
  });

  return { ok: true, updatedTenants };
}
