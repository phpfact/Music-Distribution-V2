import "server-only";
/**
 * Tenant-isolated and panel-isolated FCM Push Subscription management
 * (.vibe/memory/notification-engine.md).
 */
import { recordAudit } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { openTenantDatabase } from "@/lib/workspace/context";
import type { TenantDb } from "@/lib/db/tenant";
import { isUuid } from "@/lib/uuid";
import { FIREBASE_FCM_PROVIDER } from "./config";
import { firebaseFcmProvider } from "./firebase-fcm.provider";
import { getPushProvider } from "./provider";

export type PushSubscriberIdentity =
  | { scope: "platform_owner"; ownerId: string }
  | { scope: "tenant_user"; tenantId: string; userId: string; area: "tenant" | "customer"; db: TenantDb };

const FCM_TOKEN_MAX_LENGTH = 512;

/**
 * Description: Validate an FCM registration token supplied by the browser.
 * Input: Untrusted token string.
 * Output: Trimmed token or null when malformed.
 * Use case: Push subscription registration and deletion routes.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function parsePushToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < 20 || trimmed.length > FCM_TOKEN_MAX_LENGTH) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Description: Register or refresh a browser FCM subscription strictly inside the caller's verified identity and tenant.
 * Input: Verified PushSubscriberIdentity, token, optional deviceLabel and userAgent.
 * Output: Subscription id.
 * Use case: POST /api/notifications/push/subscriptions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function upsertPushSubscription(
  identity: PushSubscriberIdentity,
  token: string,
  options: { deviceLabel?: string | null; userAgent?: string | null } = {},
): Promise<{ id: string }> {
  const deviceLabel = options.deviceLabel?.trim().slice(0, 200) || null;
  const userAgent   = options.userAgent?.trim().slice(0, 500) || null;
  const now         = new Date();

  if (identity.scope === "platform_owner") {
    const row = await getControlDb().platformPushSubscription.upsert({
      where: { token },
      create: {
        ownerId: identity.ownerId,
        token,
        deviceLabel,
        userAgent,
        isActive: true,
        invalidReason: null,
        lastSeenAt: now,
      },
      update: {
        ownerId: identity.ownerId,
        deviceLabel,
        userAgent,
        isActive: true,
        invalidReason: null,
        lastSeenAt: now,
      },
      select: { id: true },
    });
    return { id: row.id };
  }

  const row = await identity.db.pushSubscription.upsert({
    where: { token },
    create: {
      userId: identity.userId,
      area: identity.area,
      token,
      deviceLabel,
      userAgent,
      isActive: true,
      invalidReason: null,
      lastSeenAt: now,
    },
    update: {
      userId: identity.userId,
      area: identity.area,
      deviceLabel,
      userAgent,
      isActive: true,
      invalidReason: null,
      lastSeenAt: now,
    },
    select: { id: true },
  });
  return { id: row.id };
}

/**
 * Description: Unsubscribe / remove a push token owned by the verified caller.
 * Input: Verified PushSubscriberIdentity and token.
 * Output: Count of deleted subscriptions.
 * Use case: DELETE /api/notifications/push/subscriptions or user opt-out.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function removePushSubscription(
  identity: PushSubscriberIdentity,
  token: string,
): Promise<number> {
  if (identity.scope === "platform_owner") {
    const res = await getControlDb().platformPushSubscription.deleteMany({
      where: { token, ownerId: identity.ownerId },
    });
    return res.count;
  }
  const res = await identity.db.pushSubscription.deleteMany({
    where: { token, userId: identity.userId, area: identity.area },
  });
  return res.count;
}

/**
 * Description: List active device subscription tokens for a recipient (strictly scoped to their DB & area).
 * Input: Recipient scope, optional tenantId, and userId.
 * Output: Array of active FCM registration tokens.
 * Use case: PushDriver sending and retry eligibility checks.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function listActiveTokensForRecipient(recipient: {
  recipientScope: "platform_owner" | "tenant_admin" | "tenant_staff" | "customer_user" | "tenant_announcement";
  tenantId: string | null;
  userId: string;
}): Promise<string[]> {
  if (recipient.recipientScope === "tenant_announcement") return [];

  if (recipient.recipientScope === "platform_owner") {
    if (!isUuid(recipient.userId)) return [];
    const rows = await getControlDb().platformPushSubscription.findMany({
      where: { ownerId: recipient.userId, isActive: true },
      select: { token: true },
    });
    return rows.map((row) => row.token);
  }

  if (!recipient.tenantId || !isUuid(recipient.tenantId) || !isUuid(recipient.userId)) return [];
  const area = recipient.recipientScope === "customer_user" ? "customer" : "tenant";
  const db   = await openTenantDatabase(recipient.tenantId);
  const rows = await db.pushSubscription.findMany({
    where: { userId: recipient.userId, area, isActive: true },
    select: { token: true },
  });
  return rows.map((row) => row.token);
}

/**
 * Description: Mark expired or unregistered FCM tokens inactive so future sends skip them cleanly.
 * Input: Recipient metadata and invalidTokens returned by FCM.
 * Output: Nothing.
 * Use case: PushDriver post-send cleanup.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function deactivateInvalidPushTokens(
  recipient: {
    recipientScope: "platform_owner" | "tenant_admin" | "tenant_staff" | "customer_user" | "tenant_announcement";
    tenantId: string | null;
    userId: string;
  },
  invalidTokens: readonly { token: string; reason: string }[],
): Promise<void> {
  if (invalidTokens.length === 0) return;

  if (recipient.recipientScope === "platform_owner") {
    const db = getControlDb();
    for (const item of invalidTokens) {
      await db.platformPushSubscription.updateMany({
        where: { token: item.token, ownerId: recipient.userId },
        data: { isActive: false, invalidReason: item.reason.slice(0, 255) },
      });
    }
    return;
  }

  if (!recipient.tenantId) return;
  const area = recipient.recipientScope === "customer_user" ? "customer" : "tenant";
  const db   = await openTenantDatabase(recipient.tenantId);
  for (const item of invalidTokens) {
    await db.pushSubscription.updateMany({
      where: { token: item.token, userId: recipient.userId, area },
      data: { isActive: false, invalidReason: item.reason.slice(0, 255) },
    });
  }
}

/**
 * Description: Count active push subscriptions for a caller (to show status in Bell / Settings UI).
 * Input: Verified PushSubscriberIdentity.
 * Output: Count of active device tokens for this user and area.
 * Use case: Push opt-in status indicator and Settings Test Push button.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function countCallerActivePushSubscriptions(
  identity: PushSubscriberIdentity,
): Promise<number> {
  if (identity.scope === "platform_owner") {
    return getControlDb().platformPushSubscription.count({
      where: { ownerId: identity.ownerId, isActive: true },
    });
  }
  return identity.db.pushSubscription.count({
    where: { userId: identity.userId, area: identity.area, isActive: true },
  });
}

/**
 * Description: Efficiently determine in batched queries whether any recipient holds an active FCM push subscription.
 * Input: List of NotificationRecipient records (`recipientScope`, `tenantId`, `userId`).
 * Output: True when at least one eligible recipient has an active device token.
 * Use case: Eliminating sequential N+1 queries when opening Retry Notification eligibility dialog.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function hasAnyActiveSubscriptionForRecipients(
  recipients: ReadonlyArray<{
    recipientScope: "platform_owner" | "tenant_admin" | "tenant_staff" | "customer_user" | "tenant_announcement";
    tenantId: string | null;
    userId: string;
  }>,
): Promise<boolean> {
  const ownerIds: string[] = [];
  const tenantBuckets    = new Map<string, { tenantId: string; area: "tenant" | "customer"; userIds: string[] }>();

  for (const rec of recipients) {
    if (rec.recipientScope === "tenant_announcement" || !isUuid(rec.userId)) continue;
    if (rec.recipientScope === "platform_owner") {
      ownerIds.push(rec.userId);
      continue;
    }
    if (!rec.tenantId || !isUuid(rec.tenantId)) continue;
    const area   = rec.recipientScope === "customer_user" ? "customer" : "tenant";
    const key    = `${rec.tenantId}:${area}`;
    const bucket = tenantBuckets.get(key) ?? { tenantId: rec.tenantId, area, userIds: [] };
    bucket.userIds.push(rec.userId);
    tenantBuckets.set(key, bucket);
  }

  if (ownerIds.length > 0) {
    const count = await getControlDb().platformPushSubscription.count({
      where: { ownerId: { in: ownerIds }, isActive: true },
    });
    if (count > 0) return true;
  }

  const buckets = [...tenantBuckets.values()];
  for (let i = 0; i < buckets.length; i += 5) {
    const slice   = buckets.slice(i, i + 5);
    const matches = await Promise.all(
      slice.map(async (bucket) => {
        try {
          const tenantDb = await openTenantDatabase(bucket.tenantId);
          const count    = await tenantDb.pushSubscription.count({
            where: { area: bucket.area, userId: { in: bucket.userIds }, isActive: true },
          });
          return count > 0;
        } catch {
          return false;
        }
      }),
    );
    if (matches.some(Boolean)) return true;
  }

  return false;
}

/**
 * Description: Send a live Test Push Notification via Firebase FCM to the owner's subscribed browsers (or a specific token).
 * Input: Initiating owner id, optional explicit token, and client IP.
 * Output: `{ ok, message }`.
 * Use case: "Send Test Push Notification" button in Push Settings.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function sendTestPushNotification(
  actorOwnerId: string,
  explicitToken: string | null,
  ipAddress: string | null = null,
): Promise<{ ok: boolean; message: string }> {
  const provider = getPushProvider(FIREBASE_FCM_PROVIDER) ?? firebaseFcmProvider;
  const avail    = await provider.getAvailability();
  if (!avail.available) {
    return { ok: false, message: avail.reason ?? "Push notifications are not available." };
  }

  let tokens: string[];
  if (explicitToken) {
    const parsed = parsePushToken(explicitToken);
    if (!parsed) return { ok: false, message: "Enter a valid FCM registration token." };
    tokens = [parsed];
  } else {
    const subs = await getControlDb().platformPushSubscription.findMany({
      where: { ownerId: actorOwnerId, isActive: true },
      select: { token: true },
    });
    tokens = subs.map((item) => item.token);
  }

  if (tokens.length === 0) {
    return {
      ok: false,
      message: "Enable browser notifications on this device first (or provide a test FCM token).",
    };
  }

  const result = await provider.sendToTokens(tokens, {
    title: "Test Push Notification",
    body: "Firebase Cloud Messaging is active and delivering Web Push notifications.",
    link: "/platform/settings/notifications",
    data: { type: "test", url: "/platform/settings/notifications" },
  });

  if (result.invalidTokens.length > 0 && !explicitToken) {
    await deactivateInvalidPushTokens(
      { recipientScope: "platform_owner", tenantId: null, userId: actorOwnerId },
      result.invalidTokens,
    );
  }

  await recordAudit(getControlDb(), {
    actorType: "super_admin",
    actorId: actorOwnerId,
    tenantId: null,
    action: "notification.push_test_sent",
    targetType: "push_provider_config",
    targetId: FIREBASE_FCM_PROVIDER,
    metadata: {
      ok: result.ok,
      sentCount: result.sentCount,
      failedCount: result.failedCount,
    },
    ipAddress,
  });

  if (!result.ok) {
    const firstErr = result.fatalError || result.results.find((r) => !r.ok)?.errorMessage || "Test push failed.";
    return { ok: false, message: firstErr };
  }
  return {
    ok: true,
    message: `Test push sent to ${result.sentCount} registered device${result.sentCount === 1 ? "" : "s"}.`,
  };
}
