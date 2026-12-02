import "server-only";
import { recordAuthenticationEvent, type AuthenticationEvent } from "../security-events";
import type { AuditRequestContext } from "../request-context";
import { getControlDb } from "../db/control";
import { PASSWORD_MAX_LENGTH, verifyAgainstDummy, verifyPassword } from "./password";
import {
  acquireIpAuthAttempt,
  recordIpAuthFailure,
  releaseIpAuthSlot,
  resetIpAuthFailures,
} from "../auth/ip-blocker";
import { createSession, describeError } from "./session";
import { isValidUsername, normalizeUsername } from "./username";

/** As read from the submitted form: anything that is not a string counts as empty. */
export type LoginInput = { username: unknown; password: unknown };

export type LoginFieldErrors = { username?: string; password?: string };

export type LoginResult =
  | { ok: true; requiresTwoFactor: false; token: string; ownerId: string }
  | {
      ok: true;
      requiresTwoFactor: true;
      ownerId: string;
      passwordHashSnapshot: string;
      accountLabel: string;
    }
  | { ok: false; reason: "validation"; fieldErrors: LoginFieldErrors }
  | {
      ok: false;
      reason: "invalid_credentials";
      remainingAttempts: number;
      blocked: boolean;
      remainingSeconds: number;
      blockedUntilMs: number | null;
    }
  | {
      ok: false;
      reason: "rate_limited";
      remainingSeconds: number;
      blockedUntilMs: number | null;
      remainingAttempts: 0;
    }
  | { ok: false; reason: "unavailable" };

type VerifiedOwner = {
  id: string;
  username: string;
  passwordHash: string;
  accountLabel: string;
  twoFactorEnabled: boolean;
};

/**
 * Description: Find the active owner these credentials belong to.
 * Input: The normalized username or email and the password exactly as typed.
 * Output: The owner's id, username, hash, label, and 2FA status, or null for any wrong
 *   credential. Every way of being wrong costs one password verification, so timing
 *   does not leak account existence or status.
 * Use case: authenticatePlatformOwner, after validation and IP block checks.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-12-02
 */
async function verifyCredentials(
  identifier: string,
  password: string,
): Promise<VerifiedOwner | null> {
  // Support both username format and email address format
  const isEmail = identifier.includes("@");
  if ((!isEmail && !isValidUsername(identifier)) || password.length > PASSWORD_MAX_LENGTH) {
    await verifyAgainstDummy(password);
    return null;
  }

  const owner = isEmail
    ? await getControlDb().platformOwner.findFirst({
        where: { email: { equals: identifier, mode: "insensitive" } },
        select: {
          id: true,
          username: true,
          email: true,
          passwordHash: true,
          status: true,
          twoFactorEnabled: true,
        },
      })
    : await getControlDb().platformOwner.findUnique({
        where: { username: identifier },
        select: {
          id: true,
          username: true,
          email: true,
          passwordHash: true,
          status: true,
          twoFactorEnabled: true,
        },
      });

  if (!owner) {
    await verifyAgainstDummy(password);
    return null;
  }

  // Verified before status is checked, so disabled accounts match active timing.
  const passwordMatches = await verifyPassword(owner.passwordHash, password);
  if (!passwordMatches || owner.status !== "active") return null;

  return {
    id: owner.id,
    username: owner.username,
    passwordHash: owner.passwordHash,
    accountLabel: owner.email ?? owner.username,
    twoFactorEnabled: owner.twoFactorEnabled,
  };
}

/**
 * Description: Record successful authentication timestamp safely when sign-in completes.
 * Input: Platform Owner ID.
 * Output: None.
 * Use case: Non-2FA password completion and post-OTP 2FA verification completion.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function recordPlatformOwnerLastLogin(ownerId: string): Promise<void> {
  try {
    await getControlDb().platformOwner.update({
      where: { id: ownerId },
      data: { lastLoginAt: new Date() },
    });
  } catch {
    // Non-fatal telemetry update
  }
}

/**
 * Description: Decide a platform sign-in attempt, enforcing IP blocking and branching to 2FA when enabled.
 * Input: Submitted username/email and password (untrusted) and client IP.
 * Output: Direct session token when 2FA is disabled, pending-2FA handoff when enabled,
 *   field validation errors, or progressive IP block/failure details.
 * Use case: loginAction (after backend CAPTCHA validation).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-12-02
 */
export async function authenticatePlatformOwner(
  input: LoginInput,
  clientIp: string,
  requestContext?: AuditRequestContext | null,
): Promise<LoginResult> {
  const username = normalizeUsername(typeof input.username === "string" ? input.username : "");
  /**
   * Description: Attach this attempt's safe correlation to a fixed outcome.
   * Input: Outcome/reason and a verified owner ID when available.
   * Output: One structured authentication event without a raw submitted name.
   * Use case: Every terminal platform login decision.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-17
   * Last modified: 2026-10-17
   */
  function report(outcome: AuthenticationEvent["outcome"], reason: AuthenticationEvent["reason"], actorId?: string): void {
    recordAuthenticationEvent({ operation: "login", area: "platform", tenantId: null,
      outcome, reason, actorId, submittedIdentifier: username, clientIp, requestContext });
  }
  const password = typeof input.password === "string" ? input.password : "";

  const fieldErrors: LoginFieldErrors = {};
  if (!username) fieldErrors.username = "Enter your email address or username.";
  if (password.trim().length === 0) fieldErrors.password = "Enter your password.";
  if (fieldErrors.username || fieldErrors.password) {
    report("denied", "validation");
    return { ok: false, reason: "validation", fieldErrors };
  }

  let leaseToken: string | undefined;
  try {
    const lease = await acquireIpAuthAttempt("platform", clientIp);
    if (!lease.allowed) {
      report("denied", "rate_limited");
      return {
        ok: false,
        reason: "rate_limited",
        remainingSeconds: lease.status.remainingSeconds,
        blockedUntilMs: lease.status.blockedUntilMs,
        remainingAttempts: 0,
      };
    }
    leaseToken = lease.leaseToken;

    const owner = await verifyCredentials(username, password);
    if (!owner) {
      const failure = await recordIpAuthFailure("platform", clientIp, Date.now(), leaseToken);
      leaseToken = undefined;
      if (failure.blocked && !failure.justBlocked) {
        report("denied", "rate_limited");
        return {
          ok: false,
          reason: "rate_limited",
          remainingSeconds: failure.remainingSeconds,
          blockedUntilMs: failure.blockedUntilMs,
          remainingAttempts: 0,
        };
      }
      report("failure", failure.blocked ? "rate_limited" : "invalid_credentials");
      return {
        ok: false,
        reason: "invalid_credentials",
        remainingAttempts: failure.attemptsLeft,
        blocked: failure.blocked,
        remainingSeconds: failure.remainingSeconds,
        blockedUntilMs: failure.blockedUntilMs,
      };
    }

    // When 2FA is active, release slot without clearing IP failure count until OTP succeeds.
    if (owner.twoFactorEnabled) {
      await releaseIpAuthSlot("platform", clientIp, leaseToken);
      leaseToken = undefined;
      return {
        ok: true,
        requiresTwoFactor: true,
        ownerId: owner.id,
        passwordHashSnapshot: owner.passwordHash,
        accountLabel: owner.accountLabel,
      };
    }

    const token = await createSession(owner.id, owner.passwordHash);
    if (!token) {
      const failure = await recordIpAuthFailure("platform", clientIp, Date.now(), leaseToken);
      leaseToken = undefined;
      report("failure", "invalid_credentials");
      return {
        ok: false,
        reason: "invalid_credentials",
        remainingAttempts: failure.attemptsLeft,
        blocked: failure.blocked,
        remainingSeconds: failure.remainingSeconds,
        blockedUntilMs: failure.blockedUntilMs,
      };
    }

    await recordPlatformOwnerLastLogin(owner.id);
    await resetIpAuthFailures("platform", clientIp, leaseToken);
    leaseToken = undefined;
    report("success", "authenticated", owner.id);
    return { ok: true, requiresTwoFactor: false, token, ownerId: owner.id };
  } catch (error) {
    await releaseIpAuthSlot("platform", clientIp, leaseToken);
    report("unavailable", "unavailable");
    console.error(`[platform-auth] login failed: ${describeError(error)}`);
    return { ok: false, reason: "unavailable" };
  }
}
