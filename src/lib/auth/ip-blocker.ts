import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { getRedis } from "../redis";
import { withTimeout } from "../with-timeout";
import type { AuthScope } from "./captcha";

const REDIS_TIMEOUT_MS          = 3_000;
const ATTEMPTS_PER_GROUP        = 3;
const ESCALATION_RETENTION_SECS = 24 * 60 * 60;
const LEASE_TTL_MS              = 15_000;

export type IpBlockStatus = {
  blocked: boolean;
  attemptsLeft: number;
  blockLevel: number;
  groupFailures: number;
  remainingSeconds: number;
  blockedUntilMs: number | null;
};

export type IpFailureRecordResult = IpBlockStatus & {
  justBlocked: boolean;
  blockMinutes: number;
};

export type IpAttemptLease =
  | {
      allowed: true;
      leaseToken: string;
    }
  | {
      allowed: false;
      status: IpBlockStatus;
    };

// Check block status and lazily clear expired timestamps cleanly.
const CHECK_IP_BLOCK_LUA = `
local key = KEYS[1]
local nowMs = tonumber(ARGV[1])
local perGroup = tonumber(ARGV[2])

local vals = redis.call("HMGET", key, "groupFailures", "blockLevel", "blockedUntilMs")
local groupFailures = tonumber(vals[1]) or 0
local blockLevel = tonumber(vals[2]) or 0
local blockedUntilMs = tonumber(vals[3]) or 0

if blockedUntilMs > nowMs then
  local remainingSec = math.ceil((blockedUntilMs - nowMs) / 1000)
  return {1, 0, blockLevel, groupFailures, remainingSec, tostring(blockedUntilMs)}
end

if blockedUntilMs > 0 and blockedUntilMs <= nowMs then
  redis.call("HSET", key, "blockedUntilMs", "0")
  blockedUntilMs = 0
end

local attemptsLeft = math.max(0, perGroup - groupFailures)
return {0, attemptsLeft, blockLevel, groupFailures, 0, "0"}
`;

// Reserve one concurrent verification slot before touching DB/Argon2 so floods cannot bypass the 3-failure cap.
const ACQUIRE_ATTEMPT_LUA = `
local key = KEYS[1]
local inflightKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local perGroup = tonumber(ARGV[2])
local leaseToken = ARGV[3]
local leaseTtlMs = tonumber(ARGV[4])

local vals = redis.call("HMGET", key, "groupFailures", "blockLevel", "blockedUntilMs")
local groupFailures = tonumber(vals[1]) or 0
local blockLevel = tonumber(vals[2]) or 0
local blockedUntilMs = tonumber(vals[3]) or 0

if blockedUntilMs > nowMs then
  local remainingSec = math.ceil((blockedUntilMs - nowMs) / 1000)
  return {0, blockLevel, groupFailures, remainingSec, tostring(blockedUntilMs)}
end

if blockedUntilMs > 0 and blockedUntilMs <= nowMs then
  redis.call("HSET", key, "blockedUntilMs", "0")
  blockedUntilMs = 0
end

redis.call("ZREMRANGEBYSCORE", inflightKey, "-inf", nowMs)
local inFlight = redis.call("ZCARD", inflightKey)

if (groupFailures + inFlight) >= perGroup then
  return {0, blockLevel, groupFailures, 1, tostring(nowMs + 1000)}
end

redis.call("ZADD", inflightKey, nowMs + leaseTtlMs, leaseToken)
redis.call("PEXPIRE", inflightKey, leaseTtlMs + 5000)
return {1, blockLevel, groupFailures, 0, "0"}
`;

// Release an active verification slot when auth finishes without failure (or errored before decision).
const RELEASE_SLOT_LUA = `
local inflightKey = KEYS[1]
local leaseToken = ARGV[1]
if leaseToken ~= "" then
  redis.call("ZREM", inflightKey, leaseToken)
end
return 1
`;

// Atomically release optional lease and commit one auth failure; trigger progressive block every 3 failures.
const RECORD_IP_FAILURE_LUA = `
local key = KEYS[1]
local inflightKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local perGroup = tonumber(ARGV[2])
local baseTtlSec = tonumber(ARGV[3])
local leaseToken = ARGV[4]

if leaseToken ~= "" then
  redis.call("ZREM", inflightKey, leaseToken)
end

local vals = redis.call("HMGET", key, "groupFailures", "blockLevel", "blockedUntilMs")
local groupFailures = tonumber(vals[1]) or 0
local blockLevel = tonumber(vals[2]) or 0
local blockedUntilMs = tonumber(vals[3]) or 0

if blockedUntilMs > nowMs then
  local remainingSec = math.ceil((blockedUntilMs - nowMs) / 1000)
  return {1, 0, 0, blockLevel, groupFailures, remainingSec, tostring(blockedUntilMs), blockLevel}
end

if blockedUntilMs > 0 then
  blockedUntilMs = 0
end

groupFailures = groupFailures + 1

if groupFailures >= perGroup then
  blockLevel = blockLevel + 1
  local blockMinutes = blockLevel
  blockedUntilMs = nowMs + (blockMinutes * 60000)
  groupFailures = 0

  redis.call("HSET", key,
    "groupFailures", "0",
    "blockLevel", tostring(blockLevel),
    "blockedUntilMs", tostring(blockedUntilMs)
  )
  local ttl = math.max(baseTtlSec, blockMinutes * 60 + 3600)
  redis.call("EXPIRE", key, ttl)

  return {1, 1, 0, blockLevel, 0, blockMinutes * 60, tostring(blockedUntilMs), blockMinutes}
end

redis.call("HSET", key,
  "groupFailures", tostring(groupFailures),
  "blockLevel", tostring(blockLevel),
  "blockedUntilMs", "0"
)
redis.call("EXPIRE", key, baseTtlSec)

local attemptsLeft = math.max(0, perGroup - groupFailures)
return {0, 0, attemptsLeft, blockLevel, groupFailures, 0, "0", 0}
`;

// Clear failure history and optionally release slot on complete successful login.
const RESET_ON_SUCCESS_LUA = `
local key = KEYS[1]
local inflightKey = KEYS[2]
local leaseToken = ARGV[1]
if leaseToken ~= "" then
  redis.call("ZREM", inflightKey, leaseToken)
end
redis.call("DEL", key)
return 1
`;

/**
 * Description: Derive a fixed-length key-safe IP digest isolated per auth scope.
 * Input: Auth scope ("platform" | "tenant") and normalized IP string.
 * Output: Scoped Redis hash key (`auth:ipblock:<scope>:<sha256>`).
 * Use case: Isolating Platform Owner vs Tenant progressive IP blocks.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function ipBlockKey(scope: AuthScope, clientIp: string): string {
  const normalized = clientIp.trim().toLowerCase() || "unknown";
  const digest     = createHash("sha256").update(`${scope}:${normalized}`).digest("hex");
  return `auth:ipblock:${scope}:${digest}`;
}

/**
 * Description: Redis sorted-set key holding short-lived in-flight attempt leases for an IP.
 * Input: Auth scope and normalized client IP.
 * Output: Scoped Redis key string.
 * Use case: Preventing concurrent password-check floods from exceeding the 3-attempt group.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function ipInflightKey(scope: AuthScope, clientIp: string): string {
  return `${ipBlockKey(scope, clientIp)}:inflight`;
}

/**
 * Description: Inspect whether a client IP is currently under a temporary progressive block.
 * Input: Auth scope, client IP, and optional server timestamp in ms.
 * Output: Current IpBlockStatus including remaining block seconds and remaining group attempts.
 * Use case: Rendering initial block state and rejecting blocked submissions early.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function getIpBlockStatus(
  scope: AuthScope,
  clientIp: string,
  nowMs: number = Date.now(),
): Promise<IpBlockStatus> {
  const key = ipBlockKey(scope, clientIp);
  const raw = (await withTimeout(
    async () => {
      const redis = await getRedis();
      return redis.eval(CHECK_IP_BLOCK_LUA, {
        keys: [key],
        arguments: [String(nowMs), String(ATTEMPTS_PER_GROUP)],
      });
    },
    REDIS_TIMEOUT_MS,
    () => new Error("Redis timeout checking IP block state"),
  )) as Array<string | number>;

  const blocked          = Number(raw[0]) === 1;
  const attemptsLeft     = Number(raw[1]);
  const blockLevel       = Number(raw[2]);
  const groupFailures    = Number(raw[3]);
  const remainingSeconds = Number(raw[4]);
  const untilRaw         = Number(raw[5]);

  return {
    blocked,
    attemptsLeft,
    blockLevel,
    groupFailures,
    remainingSeconds,
    blockedUntilMs: blocked && untilRaw > 0 ? untilRaw : null,
  };
}

/**
 * Description: Atomically claim an authentication attempt slot against the IP's remaining 3-attempt budget before hitting DB/Argon2.
 * Input: Auth scope, client IP, and optional timestamp in ms.
 * Output: Lease token when permitted, or current block status when exhausted/blocked.
 * Use case: Credential authentication and 2FA OTP verification concurrency protection.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function acquireIpAuthAttempt(
  scope: AuthScope,
  clientIp: string,
  nowMs: number = Date.now(),
): Promise<IpAttemptLease> {
  const leaseToken = randomBytes(12).toString("hex");
  const raw        = (await withTimeout(
    async () => {
      const redis = await getRedis();
      return redis.eval(ACQUIRE_ATTEMPT_LUA, {
        keys: [ipBlockKey(scope, clientIp), ipInflightKey(scope, clientIp)],
        arguments: [
          String(nowMs),
          String(ATTEMPTS_PER_GROUP),
          leaseToken,
          String(LEASE_TTL_MS),
        ],
      });
    },
    REDIS_TIMEOUT_MS,
    () => new Error("Redis timeout acquiring IP auth attempt slot"),
  )) as Array<string | number>;

  const allowed          = Number(raw[0]) === 1;
  const blockLevel       = Number(raw[1]);
  const groupFailures    = Number(raw[2]);
  const remainingSeconds = Number(raw[3]);
  const untilRaw         = Number(raw[4]);

  if (allowed) {
    return { allowed: true, leaseToken };
  }

  return {
    allowed: false,
    status: {
      blocked: true,
      attemptsLeft: 0,
      blockLevel,
      groupFailures,
      remainingSeconds,
      blockedUntilMs: untilRaw > 0 ? untilRaw : null,
    },
  };
}

/**
 * Description: Release an active attempt slot without counting a failure (e.g., 2FA intermediate step or transient error).
 * Input: Auth scope, client IP, and lease token from acquireIpAuthAttempt.
 * Output: None.
 * Use case: Preserving attempt count untouched across 2FA handoffs or transient failures.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function releaseIpAuthSlot(
  scope: AuthScope,
  clientIp: string,
  leaseToken: string | undefined,
): Promise<void> {
  if (!leaseToken) return;
  await withTimeout(
    async () => {
      const redis = await getRedis();
      await redis.eval(RELEASE_SLOT_LUA, {
        keys: [ipInflightKey(scope, clientIp)],
        arguments: [leaseToken],
      });
    },
    REDIS_TIMEOUT_MS,
    () => new Error("Redis timeout releasing IP auth attempt slot"),
  ).catch(() => undefined);
}

/**
 * Description: Atomically record one failed credential or 2FA OTP attempt for an IP and trigger progressive blocks every 3 failures.
 * Input: Auth scope, client IP, optional server timestamp in ms, and optional lease token to release.
 * Output: Updated block status including attempts left (2, 1, or 0 + block minutes when exhausted).
 * Use case: Invalid password/identifier on login or invalid OTP on 2FA verification.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function recordIpAuthFailure(
  scope: AuthScope,
  clientIp: string,
  nowMs: number = Date.now(),
  leaseToken = "",
): Promise<IpFailureRecordResult> {
  const raw = (await withTimeout(
    async () => {
      const redis = await getRedis();
      return redis.eval(RECORD_IP_FAILURE_LUA, {
        keys: [ipBlockKey(scope, clientIp), ipInflightKey(scope, clientIp)],
        arguments: [
          String(nowMs),
          String(ATTEMPTS_PER_GROUP),
          String(ESCALATION_RETENTION_SECS),
          leaseToken,
        ],
      });
    },
    REDIS_TIMEOUT_MS,
    () => new Error("Redis timeout recording failed auth attempt"),
  )) as Array<string | number>;

  const blocked          = Number(raw[0]) === 1;
  const justBlocked      = Number(raw[1]) === 1;
  const attemptsLeft     = Number(raw[2]);
  const blockLevel       = Number(raw[3]);
  const groupFailures    = Number(raw[4]);
  const remainingSeconds = Number(raw[5]);
  const untilRaw         = Number(raw[6]);
  const blockMinutes     = Number(raw[7]);

  return {
    blocked,
    justBlocked,
    attemptsLeft,
    blockLevel,
    groupFailures,
    remainingSeconds,
    blockedUntilMs: blocked && untilRaw > 0 ? untilRaw : null,
    blockMinutes,
  };
}

/**
 * Description: Clear all IP failure counters and escalation history after complete authentication succeeds.
 * Input: Auth scope, client IP, and optional lease token to clear simultaneously.
 * Output: None.
 * Use case: Resetting IP tracking strictly after full sign-in completes.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function resetIpAuthFailures(
  scope: AuthScope,
  clientIp: string,
  leaseToken = "",
): Promise<void> {
  await withTimeout(
    async () => {
      const redis = await getRedis();
      await redis.eval(RESET_ON_SUCCESS_LUA, {
        keys: [ipBlockKey(scope, clientIp), ipInflightKey(scope, clientIp)],
        arguments: [leaseToken],
      });
    },
    REDIS_TIMEOUT_MS,
    () => new Error("Redis timeout resetting IP failure counters"),
  );
}

/**
 * Description: Format a positive second count into a concise human-readable duration (e.g. "1m 45s").
 * Input: Total remaining seconds.
 * Output: Human-readable remaining duration string.
 * Use case: IP block countdown messages returned by auth actions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function formatRemainingDuration(remainingSeconds: number): string {
  const safeSec = Math.max(1, Math.ceil(remainingSeconds));
  const mins    = Math.floor(safeSec / 60);
  const secs    = safeSec % 60;
  if (mins === 0) return `${secs}s`;
  if (secs === 0) return `${mins}m`;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

/**
 * Description: Build consistent user-facing feedback text for remaining attempts or active temporary IP blocks.
 * Input: Result from getIpBlockStatus or recordIpAuthFailure and context label.
 * Output: Clear error text mentioning remaining attempts ("2 attempts left", "1 attempt left") or remaining block duration.
 * Use case: Platform Owner and Tenant login / 2FA verification actions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function buildAttemptStatusMessage(
  status: Pick<IpBlockStatus, "blocked" | "attemptsLeft" | "remainingSeconds">,
  failurePrefix: string,
): { error: string; remainingAttempts: number; blockedUntilMs?: number } {
  if (status.blocked) {
    const wait = formatRemainingDuration(status.remainingSeconds);
    return {
      error: `3 attempts exhausted. Too many failed attempts from your IP address. Please wait ${wait} before trying again.`,
      remainingAttempts: 0,
    };
  }

  const leftText = status.attemptsLeft === 1 ? "1 attempt left" : `${status.attemptsLeft} attempts left`;
  return {
    error: `${failurePrefix} (${leftText}).`,
    remainingAttempts: status.attemptsLeft,
  };
}
