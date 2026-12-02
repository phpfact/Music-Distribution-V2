import "server-only";
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { getEnv } from "../env";
import { getRedis } from "../redis";
import { withTimeout } from "../with-timeout";
import type { AuthScope } from "./captcha";

const PENDING_TTL_SECONDS = 300; // 5 minutes to complete 2FA after valid password
const REDIS_TIMEOUT_MS    = 3_000;
const HKDF_SALT           = "md-auth-pending-2fa";
const HKDF_INFO           = "pending-2fa-v1";

export const PLATFORM_PENDING_2FA_COOKIE  = "md_platform_2fa";
export const WORKSPACE_PENDING_2FA_COOKIE = "md_workspace_2fa";

export type PlatformPending2faState = {
  scope: "platform";
  ownerId: string;
  passwordHashSnapshot: string;
  createdAtMs: number;
};

export type WorkspacePending2faState = {
  scope: "tenant";
  tenantId: string;
  userId: string;
  area: "tenant" | "customer";
  passwordHashSnapshot: string;
  createdAtMs: number;
};

export type Pending2faState = PlatformPending2faState | WorkspacePending2faState;

let cachedPendingKey: { secret: string; key: Buffer } | undefined;

/**
 * Description: Derive an HMAC signing key for short-lived pending 2FA cookies.
 * Input: None.
 * Output: 32-byte key buffer.
 * Use case: Signing pending 2FA cookie tokens.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function getPendingKey(): Buffer {
  const secret = getEnv().tenantSecretsKey;
  if (cachedPendingKey?.secret !== secret) {
    cachedPendingKey = {
      secret,
      key: Buffer.from(hkdfSync("sha256", secret, HKDF_SALT, HKDF_INFO, 32)),
    };
  }
  return cachedPendingKey.key;
}

/**
 * Description: Produce a signed HMAC-SHA256 hex signature for a pending 2FA cookie.
 * Input: Scope and opaque pending token ID.
 * Output: Hex HMAC digest.
 * Use case: signPendingToken and verifyPendingToken.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function signPendingId(scope: AuthScope, pendingId: string): string {
  return createHmac("sha256", getPendingKey()).update(`${scope}:${pendingId}`).digest("hex");
}

/**
 * Description: Resolve cookie name and path per auth scope.
 * Input: Auth scope ("platform" | "tenant").
 * Output: Cookie name and tight path restriction.
 * Use case: Writing, reading, and clearing pending 2FA cookies.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function cookieMeta(scope: AuthScope): { name: string; path: string } {
  return scope === "platform"
    ? { name: PLATFORM_PENDING_2FA_COOKIE, path: "/platform" }
    : { name: WORKSPACE_PENDING_2FA_COOKIE, path: "/login" };
}

/**
 * Description: Verify the HMAC signature of a pending 2FA cookie token.
 * Input: Auth scope and raw cookie value.
 * Output: Validated pendingId string or null if tampered/malformed.
 * Use case: Reading and consuming pending 2FA state.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function parseSignedPendingToken(scope: AuthScope, raw: string | undefined): string | null {
  if (!raw) return null;
  const parts     = raw.split(".");
  const pendingId = parts[0];
  const sig       = parts[1];
  if (parts.length !== 2 || !pendingId || !sig) return null;
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(pendingId) || !/^[0-9a-f]{64}$/.test(sig)) {
    return null;
  }
  const expected = signPendingId(scope, pendingId);
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(sig, "hex"))
    ? pendingId
    : null;
}

/**
 * Description: Redis storage key for short-lived pending 2FA challenge state.
 * Input: Auth scope and pending token ID.
 * Output: Redis key string.
 * Use case: Persisting pending 2FA identity without issuing an authenticated session.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function pendingRedisKey(scope: AuthScope, pendingId: string): string {
  return `auth:2fa:pending:${scope}:${pendingId}`;
}

/**
 * Description: Create a short-lived pending 2FA state in Redis and bind it via an HttpOnly cookie.
 * Input: Pending state payload (without full dashboard privileges).
 * Output: Signed cookie token created (caller redirects to dedicated 2FA page).
 * Use case: Intermediate step after password verification when 2FA is enabled.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function createPending2faChallenge(state: Pending2faState): Promise<void> {
  const meta      = cookieMeta(state.scope);
  const jar       = await cookies();
  const prevId    = parseSignedPendingToken(state.scope, jar.get(meta.name)?.value);
  const pendingId = randomBytes(24).toString("base64url");
  const signed    = `${pendingId}.${signPendingId(state.scope, pendingId)}`;

  await withTimeout(
    async () => {
      const redis = await getRedis();
      if (prevId) {
        await redis.del(pendingRedisKey(state.scope, prevId));
      }
      await redis.set(pendingRedisKey(state.scope, pendingId), JSON.stringify(state), {
        EX: PENDING_TTL_SECONDS,
      });
    },
    REDIS_TIMEOUT_MS,
    () => new Error("Redis timeout storing pending 2FA challenge"),
  );

  jar.set(meta.name, signed, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: meta.path,
    maxAge: PENDING_TTL_SECONDS,
  });
}

/**
 * Description: Read the active pending 2FA challenge from cookie + Redis without consuming it.
 * Input: Auth scope ("platform" | "tenant").
 * Output: Validated pending state + pendingId, or null when missing/expired/tampered.
 * Use case: Guarding the 2FA verification page and OTP submission.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function readPending2faChallenge<T extends Pending2faState>(
  scope: T["scope"],
): Promise<{ pendingId: string; state: T } | null> {
  const meta      = cookieMeta(scope);
  const jar       = await cookies();
  const pendingId = parseSignedPendingToken(scope, jar.get(meta.name)?.value);
  if (!pendingId) return null;

  const raw = await withTimeout(
    async () => {
      const redis = await getRedis();
      return redis.get(pendingRedisKey(scope, pendingId));
    },
    REDIS_TIMEOUT_MS,
    () => new Error("Redis timeout reading pending 2FA challenge"),
  );

  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as T;
    if (parsed.scope !== scope) return null;
    return { pendingId, state: parsed };
  } catch {
    return null;
  }
}

/**
 * Description: Atomically delete pending 2FA state from Redis and clear the pending 2FA cookie.
 * Input: Auth scope and optional explicit pendingId (otherwise read from request cookie).
 * Output: None.
 * Use case: Successful OTP verification (before issuing real session) and 2FA page Logout.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function clearPending2faChallenge(
  scope: AuthScope,
  pendingId?: string,
): Promise<void> {
  const meta      = cookieMeta(scope);
  const jar       = await cookies();
  const resolved  = pendingId ?? parseSignedPendingToken(scope, jar.get(meta.name)?.value);

  if (resolved) {
    await withTimeout(
      async () => {
        const redis = await getRedis();
        await redis.del(pendingRedisKey(scope, resolved));
      },
      REDIS_TIMEOUT_MS,
      () => new Error("Redis timeout clearing pending 2FA challenge"),
    ).catch(() => undefined);
  }

  jar.delete({ name: meta.name, path: meta.path });
}
