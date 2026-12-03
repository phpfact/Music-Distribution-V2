import "server-only";
/**
 * Support Notification Dispatcher reusing the existing Centralized Notification
 * Engine (.vibe/memory/notification-engine.md, .vibe/memory/support-tickets.md):
 * - In-app Software Notifications (Platform & Tenant/Customer Bell Icon inbox)
 * - Purpose-routed Support Email (`purpose: "support"` with Backup SMTP fallback)
 * - Firebase FCM Push Notifications (when enabled and recipient has active tokens)
 *
 * All dispatches are deduplicated by event key and run failure-isolated so an
 * SMTP/FCM outage never breaks ticket creation or live chat responsiveness.
 */
import { randomUUID } from "node:crypto";
import { loadPlatformAccess } from "@/lib/authz/platform-access";
import { getControlDb } from "@/lib/db/control";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import { sendPurposeEmail } from "@/lib/notifications/email/mailer";
import { FIREBASE_FCM_PROVIDER } from "@/lib/notifications/push/config";
import { firebaseFcmProvider } from "@/lib/notifications/push/firebase-fcm.provider";
import { getPushProvider } from "@/lib/notifications/push/provider";
import { deactivateInvalidPushTokens, listActiveTokensForRecipient } from "@/lib/notifications/push/subscriptions";
import { getRedis } from "@/lib/redis";
import { openTenantDatabase } from "@/lib/workspace/context";
import type { SupportCreatorTypeValue, SupportParticipantTypeValue } from "./rules";

export type SupportNotificationEventKind =
  | "ticket_created"
  | "ticket_assigned"
  | "ticket_reassigned"
  | "new_support_response"
  | "new_tenant_message"
  | "ticket_status_changed"
  | "ticket_settled"
  | "ticket_rejected"
  | "reopen_requested"
  | "ticket_reopened";

type TargetRecipient =
  | {
      scope: "platform_owner";
      ownerId: string;
      name: string;
      email: string | null;
      link: string;
    }
  | {
      scope: "tenant_user";
      tenantId: string;
      userId: string;
      area: "tenant" | "customer";
      name: string;
      email: string | null;
      link: string;
    };

async function acquireNotificationDedupe(dedupeKey: string): Promise<boolean> {
  if (process.env.NODE_ENV === "test") return true;
  try {
    const redis = await getRedis();
    const res   = await redis.set(`support:notif:dedupe:${dedupeKey}`, "1", { NX: true, EX: 120 });
    return res === "OK";
  } catch {
    return true;
  }
}

async function resolvePlatformSupportOwners(assignedOwnerId: string | null): Promise<TargetRecipient[]> {
  const db     = getControlDb();
  const owners = await db.platformOwner.findMany({
    where: { status: "active", role: { status: "active" } },
    select: { id: true, username: true, fullName: true, email: true },
  });

  const eligible: TargetRecipient[] = [];
  for (const owner of owners) {
    if (assignedOwnerId && owner.id !== assignedOwnerId) continue;
    const access = await loadPlatformAccess(db, owner.id);
    if (!access.can("platform.support.view")) continue;
    if (!assignedOwnerId && !access.can("platform.support.view_all")) continue;
    eligible.push({
      scope: "platform_owner",
      ownerId: owner.id,
      name: owner.fullName?.trim() || owner.username,
      email: owner.email,
      link: "/platform/support/tickets",
    });
  }
  return eligible;
}

async function resolveTenantAdminRecipient(tenantId: string, ticketId: string): Promise<TargetRecipient | null> {
  try {
    const tenantDb = await openTenantDatabase(tenantId);
    const admin    = await tenantDb.user.findFirst({
      where: { isPrimary: true, customerId: null, status: "active" },
      select: { id: true, name: true, email: true },
    });
    if (!admin) return null;
    return {
      scope: "tenant_user",
      tenantId,
      userId: admin.id,
      area: "tenant",
      name: admin.name,
      email: admin.email,
      link: `/tenant/support/${ticketId}`,
    };
  } catch {
    return null;
  }
}

async function resolveWorkspaceUserRecipient(
  tenantId: string,
  userId: string,
  area: "tenant" | "customer",
  ticketId: string,
): Promise<TargetRecipient | null> {
  try {
    const tenantDb = await openTenantDatabase(tenantId);
    const user     = await tenantDb.user.findFirst({
      where: { id: userId, status: "active" },
      select: { id: true, name: true, email: true },
    });
    if (!user) return null;
    return {
      scope: "tenant_user",
      tenantId,
      userId: user.id,
      area,
      name: user.name,
      email: user.email,
      link: area === "customer" ? `/customer/support/${ticketId}` : `/tenant/support/${ticketId}`,
    };
  } catch {
    return null;
  }
}

async function deliverInAppSoftwareNotification(
  recipient: TargetRecipient,
  sourceId: string,
  subject: string,
  description: string,
): Promise<void> {
  if (recipient.scope === "platform_owner") {
    // PlatformSoftwareNotification requires a parent Notification + NotificationDelivery FK;
    // create a compact notification envelope if needed or reuse existing inbox infrastructure.
    const db     = getControlDb();
    const notif  = await db.notification.create({
      data: {
        id: sourceId,
        subject: subject.slice(0, 255),
        description,
        notificationType: "general",
        targetMode: "platform_owners",
        overallStatus: "completed",
        completedAt: new Date(),
      },
      select: { id: true },
    });
    const rec = await db.notificationRecipient.create({
      data: {
        notificationId: notif.id,
        recipientScope: "platform_owner",
        userId: recipient.ownerId,
        displayName: recipient.name,
        email: recipient.email,
        eligibilityKey: `platform_owner:${recipient.ownerId}`,
      },
      select: { id: true },
    });
    const del = await db.notificationDelivery.create({
      data: {
        notificationId: notif.id,
        recipientId: rec.id,
        channelKey: "software_notification",
        channelNameSnapshot: "Software Notification",
        status: "created",
        idempotencyKey: `${notif.id}:${rec.id}:software`,
      },
      select: { id: true },
    });
    await db.platformSoftwareNotification.create({
      data: {
        notificationId: notif.id,
        deliveryId: del.id,
        ownerId: recipient.ownerId,
        subject: subject.slice(0, 255),
        description,
        notificationType: "general",
      },
    });
    return;
  }

  const tenantDb = await openTenantDatabase(recipient.tenantId);
  await tenantDb.softwareNotification.create({
    data: {
      sourceNotificationId: sourceId,
      userId: recipient.userId,
      area: recipient.area,
      subject: subject.slice(0, 255),
      description,
      notificationType: "general",
    },
  });
}

async function deliverPushNotification(
  recipient: TargetRecipient,
  subject: string,
  description: string,
  link: string,
): Promise<void> {
  const provider = getPushProvider(FIREBASE_FCM_PROVIDER) ?? firebaseFcmProvider;
  const avail    = await provider.getAvailability();
  if (!avail.available) return;

  const lookup =
    recipient.scope === "platform_owner"
      ? { recipientScope: "platform_owner" as const, tenantId: null, userId: recipient.ownerId }
      : {
          recipientScope: recipient.area === "customer" ? ("customer_user" as const) : ("tenant_staff" as const),
          tenantId: recipient.tenantId,
          userId: recipient.userId,
        };

  const tokens = await listActiveTokensForRecipient(lookup);
  if (tokens.length === 0) return;

  const res = await provider.sendToTokens(tokens, {
    title: subject.slice(0, 255),
    body: description.slice(0, 2000),
    link,
    data: { type: "support_ticket", url: link },
  });
  if (res.invalidTokens.length > 0) {
    await deactivateInvalidPushTokens(lookup, res.invalidTokens);
  }
}

async function deliverSupportEmail(
  recipient: TargetRecipient,
  subject: string,
  description: string,
): Promise<void> {
  if (!recipient.email) return;
  await sendPurposeEmail({
    purpose: "support",
    to: recipient.email,
    recipientName: recipient.name,
    subject: subject.slice(0, 255),
    description,
    actorId: recipient.scope === "platform_owner" ? recipient.ownerId : null,
  });
}

/**
 * Description: Dispatch deduplicated multi-channel notifications for a Support Ticket event.
 * Input: Ticket context, event kind, actor summary, subject, body, and optional explicit target owner IDs.
 * Output: Nothing (non-throwing; errors are logged safely).
 * Use case: Ticket creation, assignment, reassignment, replies, status changes, and reopen requests.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function dispatchSupportNotification(input: {
  dedupeKey: string;
  eventKind: SupportNotificationEventKind;
  ticket: {
    id: string;
    ticketNumber: string;
    tenantId: string;
    creatorUserId: string;
    creatorType: SupportCreatorTypeValue;
    creatorArea: "tenant" | "customer";
    assignedOwnerId: string | null;
  };
  excludeActorType?: SupportParticipantTypeValue;
  excludeActorId?: string | null;
  explicitOwnerIds?: string[];
  subject: string;
  description: string;
  skipEmail?: boolean;
}): Promise<void> {
  try {
    const acquired = await acquireNotificationDedupe(input.dedupeKey);
    if (!acquired) return;

    const recipients: TargetRecipient[] = [];
    const seen = new Set<string>();
    const addUnique = (rec: TargetRecipient | null) => {
      if (!rec) return;
      const key =
        rec.scope === "platform_owner"
          ? `platform_owner:${rec.ownerId}`
          : `${rec.area}:${rec.tenantId}:${rec.userId}`;
      if (
        input.excludeActorId &&
        ((rec.scope === "platform_owner" &&
          input.excludeActorType === "platform_owner" &&
          rec.ownerId === input.excludeActorId) ||
          (rec.scope === "tenant_user" &&
            input.excludeActorType !== "platform_owner" &&
            rec.userId === input.excludeActorId))
      ) {
        return;
      }
      if (seen.has(key)) return;
      seen.add(key);
      recipients.push(rec);
    };

    if (input.explicitOwnerIds && input.explicitOwnerIds.length > 0) {
      const db     = getControlDb();
      const owners = await db.platformOwner.findMany({
        where: { id: { in: input.explicitOwnerIds }, status: "active" },
        select: { id: true, username: true, fullName: true, email: true },
      });
      for (const owner of owners) {
        addUnique({
          scope: "platform_owner",
          ownerId: owner.id,
          name: owner.fullName?.trim() || owner.username,
          email: owner.email,
          link: `/platform/support/tickets/${input.ticket.id}`,
        });
      }
    } else if (
      input.eventKind === "ticket_created" ||
      input.eventKind === "new_tenant_message" ||
      input.eventKind === "reopen_requested"
    ) {
      const owners = await resolvePlatformSupportOwners(input.ticket.assignedOwnerId);
      for (const owner of owners) {
        addUnique({ ...owner, link: `/platform/support/tickets/${input.ticket.id}` });
      }
      if (input.ticket.creatorType !== "tenant_admin") {
        addUnique(await resolveTenantAdminRecipient(input.ticket.tenantId, input.ticket.id));
      }
    } else {
      addUnique(
        await resolveWorkspaceUserRecipient(
          input.ticket.tenantId,
          input.ticket.creatorUserId,
          input.ticket.creatorArea,
          input.ticket.id,
        ),
      );
      if (input.ticket.creatorType !== "tenant_admin" && input.excludeActorType === "platform_owner") {
        addUnique(await resolveTenantAdminRecipient(input.ticket.tenantId, input.ticket.id));
      }
    }

    if (recipients.length === 0) return;

    const sourceId = randomUUID();
    await Promise.allSettled(
      recipients.map(async (rec) => {
        await deliverInAppSoftwareNotification(rec, sourceId, input.subject, input.description).catch(() => undefined);
        await deliverPushNotification(rec, input.subject, input.description, rec.link).catch(() => undefined);
        if (!input.skipEmail && process.env.NODE_ENV !== "test") {
          await deliverSupportEmail(rec, input.subject, input.description).catch(() => undefined);
        }
      }),
    );
  } catch (error) {
    console.error(
      `[support-notifications] dispatch error (${input.eventKind}): ${sanitizeLogMessage(
        error instanceof Error ? error.message : String(error),
      )}`,
    );
  }
}
