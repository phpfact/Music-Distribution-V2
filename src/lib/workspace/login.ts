import "server-only";
/**
 * The one sign-in decision of the tenant portal (/login), for tenant staff,
 * customers and applicants (.vibe/memory/workspace-auth.md).
 *
 * A Server Action is a public HTTP endpoint, so everything is decided here on
 * the server: validation, progressive IP blocking, password checks, and
 * mandatory 2FA branch decisions.
 */
import {
  acquireIpAuthAttempt,
  recordIpAuthFailure,
  releaseIpAuthSlot,
  resetIpAuthFailures,
} from "@/lib/auth/ip-blocker";
import { verifyAgainstDummy, verifyPassword } from "@/lib/platform-auth/password";
import { describeError } from "@/lib/platform-auth/session";
import type { AuditRequestContext } from "@/lib/request-context";
import { recordAuthenticationEvent, type AuthenticationEvent } from "@/lib/security-events";
import type { ReadyWorkspace } from "./context";
import {
  isEmailIdentifier,
  normalizeLoginIdentifier,
  textOf,
  validateLoginFields,
  type LoginFieldErrors,
} from "./rules";
import { createRegistrationSession, createUserSession } from "./sessions";

export type WorkspaceLoginResult =
  | {
      ok: true;
      requiresTwoFactor: false;
      destination: "tenant" | "customer" | "registration";
      token: string;
    }
  | {
      ok: true;
      requiresTwoFactor: true;
      destination: "tenant" | "customer";
      tenantId: string;
      userId: string;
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
  | { ok: false; reason: "pending" | "suspended" | "unavailable" };

/**
 * Description: Decide a portal sign-in attempt, enforcing tenant progressive IP blocking and branching to 2FA when active.
 * Input: Ready workspace (tenant + DB), untrusted identifier and password, and client IP.
 * Output: Direct session token (2FA off or applicant registration), pending 2FA handoff (2FA on),
 *   validation errors, or progressive IP block/failure metadata.
 * Use case: workspaceLoginAction (after backend CAPTCHA validation).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-15
 * Last modified: 2026-12-02
 */
export async function authenticateWorkspaceUser(
  workspace: ReadyWorkspace,
  input: { identifier: unknown; password: unknown },
  clientIp: string,
  requestContext?: AuditRequestContext | null,
): Promise<WorkspaceLoginResult> {
  const { tenant, db } = workspace;
  const identifier     = normalizeLoginIdentifier(textOf(input.identifier));

  /**
   * Description: Emit one sanitized authentication telemetry event scoped to this tenant.
   * Input: Outcome, reason, optional actor ID, and portal area.
   * Output: Structured audit log entry without raw credentials.
   * Use case: Every workspace login decision.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-17
   * Last modified: 2026-10-17
   */
  function report(
    outcome: AuthenticationEvent["outcome"],
    reason: AuthenticationEvent["reason"],
    actorId?: string,
    area: AuthenticationEvent["area"] = "workspace",
  ): void {
    recordAuthenticationEvent({
      operation: "login",
      area,
      tenantId: tenant.id,
      outcome,
      reason,
      actorId,
      submittedIdentifier: identifier,
      clientIp,
      requestContext,
    });
  }

  let leaseToken: string | undefined;

  /**
   * Description: Increment tenant progressive IP failures and return uniform wrong-credential state.
   * Input: None.
   * Output: Invalid-credentials or rate-limited result carrying remaining attempts or block expiration.
   * Use case: Unknown users, bad passwords, and failed session creation.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-17
   * Last modified: 2026-12-02
   */
  async function invalidCredentials(): Promise<WorkspaceLoginResult> {
    const tokenForCommit = leaseToken ?? "";
    leaseToken           = undefined;
    const fail           = await recordIpAuthFailure("tenant", clientIp, Date.now(), tokenForCommit);
    if (fail.blocked && !fail.justBlocked) {
      report("denied", "rate_limited");
      return {
        ok: false,
        reason: "rate_limited",
        remainingSeconds: fail.remainingSeconds,
        blockedUntilMs: fail.blockedUntilMs,
        remainingAttempts: 0,
      };
    }
    report("failure", fail.blocked ? "rate_limited" : "invalid_credentials");
    return {
      ok: false,
      reason: "invalid_credentials",
      remainingAttempts: fail.attemptsLeft,
      blocked: fail.blocked,
      remainingSeconds: fail.remainingSeconds,
      blockedUntilMs: fail.blockedUntilMs,
    };
  }

  const password    = textOf(input.password);
  const fieldErrors = validateLoginFields({ identifier, password });
  if (fieldErrors.identifier || fieldErrors.password) {
    report("denied", "validation");
    return { ok: false, reason: "validation", fieldErrors };
  }

  try {
    const lease = await acquireIpAuthAttempt("tenant", clientIp);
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

    const lookup = isEmailIdentifier(identifier) ? { email: identifier } : { username: identifier };
    const user   = await db.user.findFirst({
      where: lookup,
      select: {
        id: true,
        email: true,
        username: true,
        passwordHash: true,
        status: true,
        customerId: true,
        twoFactorEnabled: true,
        customer: { select: { status: true, parentId: true, parent: { select: { status: true } } } },
      },
    });

    if (user) {
      if (!user.passwordHash) {
        await verifyAgainstDummy(password);
        return invalidCredentials();
      }
      if (!(await verifyPassword(user.passwordHash, password))) {
        return invalidCredentials();
      }

      const isCustomer = user.customerId !== null;
      const customer   = user.customer;
      const suspended  =
        user.status !== "active" ||
        (isCustomer &&
          (customer?.status !== "active" ||
            (customer.parentId !== null && customer.parent?.status !== "active")));

      if (suspended) {
        await releaseIpAuthSlot("tenant", clientIp, leaseToken);
        leaseToken = undefined;
        report("denied", "suspended", user.id, isCustomer ? "customer" : "tenant");
        return { ok: false, reason: "suspended" };
      }

      const area = isCustomer ? "customer" : "tenant";
      if (user.twoFactorEnabled) {
        // Hold session issuance and keep current IP attempt state until OTP passes.
        await releaseIpAuthSlot("tenant", clientIp, leaseToken);
        leaseToken = undefined;
        return {
          ok: true,
          requiresTwoFactor: true,
          destination: area,
          tenantId: tenant.id,
          userId: user.id,
          passwordHashSnapshot: user.passwordHash,
          accountLabel: user.email ?? user.username ?? "account",
        };
      }

      const token = await createUserSession(db, tenant.id, user.id, area, user.passwordHash);
      if (!token) return invalidCredentials();

      await resetIpAuthFailures("tenant", clientIp, leaseToken);
      leaseToken = undefined;
      report("success", "authenticated", user.id, area);
      return { ok: true, requiresTwoFactor: false, destination: area, token };
    }

    // Applicant registration status check (no account yet).
    const registration = await db.customerRegistration.findFirst({
      where: { ...lookup, status: { in: ["pending", "rejected"] } },
      select: { id: true, passwordHash: true, status: true },
    });
    if (!registration) {
      await verifyAgainstDummy(password);
      return invalidCredentials();
    }
    if (!(await verifyPassword(registration.passwordHash, password))) {
      return invalidCredentials();
    }

    if (registration.status === "pending") {
      await releaseIpAuthSlot("tenant", clientIp, leaseToken);
      leaseToken = undefined;
      report("denied", "pending", registration.id, "registration");
      return { ok: false, reason: "pending" };
    }

    const token = await createRegistrationSession(db, tenant.id, registration.id);
    await resetIpAuthFailures("tenant", clientIp, leaseToken);
    leaseToken = undefined;
    report("success", "authenticated", registration.id, "registration");
    return { ok: true, requiresTwoFactor: false, destination: "registration", token };
  } catch (error) {
    await releaseIpAuthSlot("tenant", clientIp, leaseToken);
    report("unavailable", "unavailable");
    console.error(`[workspace-auth] tenant ${tenant.id}: login failed: ${describeError(error)}`);
    return { ok: false, reason: "unavailable" };
  }
}
