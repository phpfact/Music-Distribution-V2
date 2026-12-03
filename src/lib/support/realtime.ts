import "server-only";
/**
 * Real-time WebSocket token cryptography, Redis Pub/Sub event broadcasting,
 * and distributed multi-instance Redis presence tracking
 * (.vibe/memory/support-tickets.md).
 */
import { createHmac, hkdfSync, randomUUID, timingSafeEqual } from "node:crypto";
import { getEnv } from "@/lib/env";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import { getRedis } from "@/lib/redis";
import type {
  SupportDeliveryStateValue,
  SupportParticipantTypeValue,
  SupportTicketStatusValue,
} from "./rules";

export const SUPPORT_EVENTS_CHANNEL       = "md:support:events";
export const SUPPORT_WS_TOKEN_TTL_SECONDS = 60;
export const SUPPORT_PRESENCE_TTL_SECONDS = 45;

const PRESENCE_ACTOR_PREFIX = "support:presence:actor:";
const PRESENCE_CONN_PREFIX  = "support:presence:conn:";
const PRESENCE_ACTORS_SET   = "support:presence:actors";

export type SupportPanel = "platform" | "tenant" | "customer";

export type WsAuthTokenClaims = {
  jti: string;
  panel: SupportPanel;
  host: string;
  sessionId: string;
  userId: string;
  tenantId: string | null;
  iat: number;
  exp: number;
};

export type SupportMessagePayload = {
  id: string;
  ticketId: string;
  senderType: SupportParticipantTypeValue;
  senderUserId: string | null;
  senderName: string;
  senderRole: string | null;
  messageType: "text" | "image" | "file" | "system";
  body: string;
  clientMessageId: string | null;
  deliveryState: SupportDeliveryStateValue;
  deliveredAt: string | null;
  readAt: string | null;
  createdAt: string;
  attachments: Array<{
    id: string;
    originalFilename: string;
    mimeType: string;
    extension: string;
    sizeBytes: number;
    isImage: boolean;
    width: number | null;
    height: number | null;
  }>;
};

export type SupportRealtimeEvent =
  | {
      type: "MessageSent";
      ticketId: string;
      tenantId: string;
      message: SupportMessagePayload;
      targetActorKeys?: string[];
    }
  | {
      type: "MessageDelivered";
      ticketId: string;
      messageIds: string[];
      deliveredAt: string;
      deliveredByKey: string;
    }
  | {
      type: "MessageRead";
      ticketId: string;
      messageIds: string[];
      readAt: string;
      readByKey: string;
    }
  | {
      type: "UserOnline";
      actorKey: string;
      participantType: SupportParticipantTypeValue;
      userId: string;
      ticketIds: string[];
    }
  | {
      type: "UserOffline";
      actorKey: string;
      participantType: SupportParticipantTypeValue;
      userId: string;
      ticketIds: string[];
    }
  | {
      type: "UserTyping";
      ticketId: string;
      actorKey: string;
      participantType: SupportParticipantTypeValue;
      userId: string;
      displayName: string;
    }
  | {
      type: "UserStoppedTyping";
      ticketId: string;
      actorKey: string;
      participantType: SupportParticipantTypeValue;
      userId: string;
    }
  | {
      type: "TicketAssigned";
      ticketId: string;
      tenantId: string;
      previousOwnerId: string | null;
      newOwnerId: string | null;
      newOwnerName: string | null;
      assignedTenantStaffId: string | null;
      assignedTenantStaffName: string | null;
    }
  | {
      type: "TicketStatusChanged";
      ticketId: string;
      tenantId: string;
      previousStatus: SupportTicketStatusValue;
      newStatus: SupportTicketStatusValue;
      reason: string | null;
      changedByName: string;
    }
  | {
      type: "UnreadCountUpdated";
      ticketId: string;
      tenantId: string;
      targetActorKeys?: string[];
    }
  | {
      type: "AttachmentUploaded";
      ticketId: string;
      attachmentId: string;
      messageId: string | null;
    }
  | {
      type: "AccessRevoked";
      ticketId: string;
      targetActorKeys: string[];
    };

/**
 * Description: Build the canonical Redis/WebSocket actor key for a participant.
 * Input: Participant type (`platform_owner` | `tenant_user` | `customer_user`), user UUID, and tenant UUID (null for platform owners).
 * Output: Unique scoped actor key string.
 * Use case: Presence sets, private user channels, and targeted access revocation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function buildSupportActorKey(
  participantType: "platform_owner" | "tenant_user" | "customer_user",
  userId: string,
  tenantId: string | null,
): string {
  if (participantType === "platform_owner") return `platform_owner:${userId}`;
  return `${participantType}:${tenantId ?? "none"}:${userId}`;
}

function deriveWsSigningKey(): Buffer {
  const master = getEnv().tenantSecretsKey;
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(master, "utf8"),
      Buffer.alloc(0),
      Buffer.from("md:support-ws-token:v1", "utf8"),
      32,
    ),
  );
}

/**
 * Description: Mint a short-lived HMAC-SHA256 WebSocket auth token bound to panel, host, and session.
 * Input: Claims excluding `jti`, `iat`, and `exp`.
 * Output: Compact `<base64url-payload>.<base64url-hmac>` token string.
 * Use case: `/platform|tenant|customer/api/support/ws-token`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function mintWsAuthToken(
  input: Omit<WsAuthTokenClaims, "jti" | "iat" | "exp">,
): { token: string; expiresInSeconds: number } {
  const now    = Math.floor(Date.now() / 1000);
  const claims: WsAuthTokenClaims = {
    ...input,
    jti: randomUUID(),
    iat: now,
    exp: now + SUPPORT_WS_TOKEN_TTL_SECONDS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const sig            = createHmac("sha256", deriveWsSigningKey())
    .update(encodedPayload, "utf8")
    .digest("base64url");
  return { token: `${encodedPayload}.${sig}`, expiresInSeconds: SUPPORT_WS_TOKEN_TTL_SECONDS };
}

/**
 * Description: Verify signature, structure, and expiration of a WebSocket auth token.
 * Input: Raw token string.
 * Output: Parsed WsAuthTokenClaims or null when invalid or expired.
 * Use case: WebSocket server `auth` handshake verification.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function verifyWsAuthToken(token: string): WsAuthTokenClaims | null {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts as [string, string];
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = createHmac("sha256", deriveWsSigningKey())
    .update(payloadB64, "utf8")
    .digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigB64, "base64url");
  } catch {
    return null;
  }
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const now = Math.floor(Date.now() / 1000);
  if (
    typeof obj.jti !== "string" ||
    (obj.panel !== "platform" && obj.panel !== "tenant" && obj.panel !== "customer") ||
    typeof obj.host !== "string" ||
    typeof obj.sessionId !== "string" ||
    typeof obj.userId !== "string" ||
    (obj.tenantId !== null && typeof obj.tenantId !== "string") ||
    typeof obj.iat !== "number" ||
    typeof obj.exp !== "number" ||
    obj.exp < now
  ) {
    return null;
  }

  return obj as WsAuthTokenClaims;
}

/**
 * Description: Publish a real-time support event over Redis Pub/Sub after DB commits.
 * Input: Typed SupportRealtimeEvent.
 * Output: Nothing; errors are logged safely without failing HTTP requests.
 * Use case: Message creation, delivery/read acks, assignment changes, status updates, access revocation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function publishSupportEvent(event: SupportRealtimeEvent): Promise<void> {
  try {
    const redis = await getRedis();
    await redis.publish(SUPPORT_EVENTS_CHANNEL, JSON.stringify(event));
  } catch (error) {
    console.error(
      `[support-realtime] publish failed (${event.type}): ${sanitizeLogMessage(
        error instanceof Error ? error.message : String(error),
      )}`,
    );
  }
}

/**
 * Description: Register or refresh a WebSocket connection in the distributed Redis presence store.
 * Input: Connection UUID, actorKey, metadata.
 * Output: `{ becameOnline: boolean }` indicating transition from 0 -> 1 active connections.
 * Use case: WebSocket server on auth & heartbeat.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function registerSupportPresenceConnection(
  connId: string,
  meta: {
    actorKey: string;
    participantType: "platform_owner" | "tenant_user" | "customer_user";
    userId: string;
    tenantId: string | null;
  },
): Promise<{ becameOnline: boolean }> {
  const redis    = await getRedis();
  const actorSet = `${PRESENCE_ACTOR_PREFIX}${meta.actorKey}`;
  const connKey  = `${PRESENCE_CONN_PREFIX}${connId}`;

  // Prune any stale connection IDs from crashed instances first.
  const existingConns = await redis.sMembers(actorSet);
  let liveBefore      = 0;
  for (const id of existingConns) {
    const alive = await redis.exists(`${PRESENCE_CONN_PREFIX}${id}`);
    if (alive === 1) {
      liveBefore += 1;
    } else {
      await redis.sRem(actorSet, id);
    }
  }

  await redis.set(
    connKey,
    JSON.stringify({ ...meta, lastSeenAt: Date.now() }),
    { EX: SUPPORT_PRESENCE_TTL_SECONDS },
  );
  await redis.sAdd(actorSet, connId);
  await redis.expire(actorSet, SUPPORT_PRESENCE_TTL_SECONDS * 2);
  await redis.sAdd(PRESENCE_ACTORS_SET, meta.actorKey);

  return { becameOnline: liveBefore === 0 };
}

/**
 * Description: Refresh TTL on a live WebSocket presence connection.
 * Input: Connection UUID and actorKey.
 * Output: Nothing.
 * Use case: WebSocket client heartbeat handler.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function refreshSupportPresenceConnection(connId: string, actorKey: string): Promise<void> {
  const redis = await getRedis();
  await Promise.all([
    redis.expire(`${PRESENCE_CONN_PREFIX}${connId}`, SUPPORT_PRESENCE_TTL_SECONDS),
    redis.expire(`${PRESENCE_ACTOR_PREFIX}${actorKey}`, SUPPORT_PRESENCE_TTL_SECONDS * 2),
  ]);
}

/**
 * Description: Remove a WebSocket presence connection and detect when no active sessions remain.
 * Input: Connection UUID and actorKey.
 * Output: `{ becameOffline: boolean }`.
 * Use case: Clean socket close or stale presence sweep.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function unregisterSupportPresenceConnection(
  connId: string,
  actorKey: string,
): Promise<{ becameOffline: boolean }> {
  const redis    = await getRedis();
  const actorSet = `${PRESENCE_ACTOR_PREFIX}${actorKey}`;
  await redis.del(`${PRESENCE_CONN_PREFIX}${connId}`);
  await redis.sRem(actorSet, connId);

  const remaining = await redis.sMembers(actorSet);
  let liveAfter   = 0;
  for (const id of remaining) {
    const alive = await redis.exists(`${PRESENCE_CONN_PREFIX}${id}`);
    if (alive === 1) {
      liveAfter += 1;
    } else {
      await redis.sRem(actorSet, id);
    }
  }

  if (liveAfter === 0) {
    await redis.sRem(PRESENCE_ACTORS_SET, actorKey);
    await redis.del(actorSet);
    return { becameOffline: true };
  }
  return { becameOffline: false };
}

/**
 * Description: Check online status for a batch of scoped participant actor keys.
 * Input: Array of actor keys (`platform_owner:<id>`, etc.).
 * Output: Map<actorKey, boolean>.
 * Use case: Ticket detail header presence indicator (strictly scoped to ticket participants).
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function getPresenceStatusMap(
  actorKeys: readonly string[],
): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  if (actorKeys.length === 0) return out;

  try {
    const redis = await getRedis();
    for (const actorKey of actorKeys) {
      const members = await redis.sMembers(`${PRESENCE_ACTOR_PREFIX}${actorKey}`);
      let online    = false;
      for (const connId of members) {
        const alive = await redis.exists(`${PRESENCE_CONN_PREFIX}${connId}`);
        if (alive === 1) {
          online = true;
          break;
        }
      }
      out.set(actorKey, online);
    }
  } catch {
    for (const k of actorKeys) out.set(k, false);
  }
  return out;
}

/**
 * Description: Sweep tracked online actor keys to detect crashed/disconnected sessions whose TTL expired.
 * Input: Callback invoked for each actor that dropped to 0 live connections.
 * Output: Number of actors transitioned to offline.
 * Use case: Periodic background presence cleanup inside `ws-server`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function sweepExpiredPresenceActors(
  onBecameOffline: (actorKey: string) => Promise<void>,
): Promise<number> {
  const redis  = await getRedis();
  const actors = await redis.sMembers(PRESENCE_ACTORS_SET);
  let swept    = 0;

  for (const actorKey of actors) {
    const actorSet = `${PRESENCE_ACTOR_PREFIX}${actorKey}`;
    const members  = await redis.sMembers(actorSet);
    let live       = 0;
    for (const connId of members) {
      const alive = await redis.exists(`${PRESENCE_CONN_PREFIX}${connId}`);
      if (alive === 1) {
        live += 1;
      } else {
        await redis.sRem(actorSet, connId);
      }
    }
    if (live === 0) {
      await redis.sRem(PRESENCE_ACTORS_SET, actorKey);
      await redis.del(actorSet);
      swept += 1;
      await onBecameOffline(actorKey);
    }
  }
  return swept;
}
