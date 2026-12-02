"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { TwoFactorVerifyState } from "@/components/auth/two-factor-verify-card";
import {
  acquireIpAuthAttempt,
  buildAttemptStatusMessage,
  getIpBlockStatus,
  recordIpAuthFailure,
  releaseIpAuthSlot,
  resetIpAuthFailures,
} from "@/lib/auth/ip-blocker";
import { clearPending2faChallenge, type PlatformPending2faState, readPending2faChallenge } from "@/lib/auth/pending-2fa";
import { verifyPlatformOwnerLoginTotp } from "@/lib/auth/two-factor-service";
import { getControlDb } from "@/lib/db/control";
import { recordPlatformOwnerLastLogin } from "@/lib/platform-auth/login";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import {
  createSession,
  describeError,
  revokeSession,
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from "@/lib/platform-auth/session";
import { currentRequestContext } from "@/lib/request-context-server";
import { recordAuthenticationEvent } from "@/lib/security-events";

/**
 * Description: Verify the Platform Owner's 6-digit authenticator OTP, finalize full session creation, and reset IP tracking.
 * Input: Previous verification state and FormData containing `otp`.
 * Output: Redirect to `/platform/dashboard` on valid OTP, redirect to `/platform/login` when pending state is missing/expired,
 *   or TwoFactorVerifyState with remaining attempts / temporary IP block countdown.
 * Use case: `/platform/login/2fa` verification form.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function verifyPlatformTwoFactorAction(
  _prevState: TwoFactorVerifyState,
  formData: FormData,
): Promise<TwoFactorVerifyState> {
  const clientIp       = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  const requestContext = await currentRequestContext();

  let ipStatus;
  try {
    ipStatus = await getIpBlockStatus("platform", clientIp);
  } catch {
    return { error: "Verification is temporarily unavailable. Try again shortly.", nonce: Date.now() };
  }

  if (ipStatus.blocked) {
    const msg = buildAttemptStatusMessage(ipStatus, "Verification blocked.");
    return {
      error: msg.error,
      blocked: true,
      remainingAttempts: 0,
      remainingSeconds: ipStatus.remainingSeconds,
      blockedUntilMs: ipStatus.blockedUntilMs,
      nonce: Date.now(),
    };
  }

  const pending = await readPending2faChallenge<PlatformPending2faState>("platform");
  if (!pending) {
    redirect("/platform/login");
  }

  const otpRaw = formData instanceof FormData ? formData.get("otp") : null;
  const otp    = typeof otpRaw === "string" ? otpRaw.trim() : "";
  if (!/^\d{6}$/.test(otp)) {
    return {
      fieldError: "Enter the 6-digit code from your authenticator app.",
      remainingAttempts: ipStatus.attemptsLeft < 3 ? ipStatus.attemptsLeft : undefined,
      blockedUntilMs: ipStatus.blockedUntilMs,
      nonce: Date.now(),
    };
  }

  let leaseToken: string | undefined;
  let redirectPath: string | null            = null;
  let resultState: TwoFactorVerifyState | null = null;

  try {
    const lease = await acquireIpAuthAttempt("platform", clientIp);
    if (!lease.allowed) {
      recordAuthenticationEvent({
        operation: "login",
        area: "platform",
        tenantId: null,
        outcome: "denied",
        reason: "rate_limited",
        actorId: pending.state.ownerId,
        clientIp,
        requestContext,
      });
      const msg = buildAttemptStatusMessage(lease.status, "Verification blocked.");
      resultState = {
        error: msg.error,
        blocked: true,
        remainingAttempts: 0,
        remainingSeconds: lease.status.remainingSeconds,
        blockedUntilMs: lease.status.blockedUntilMs,
        nonce: Date.now(),
      };
    } else {
      leaseToken = lease.leaseToken;

      const owner = await getControlDb().platformOwner.findUnique({
        where: { id: pending.state.ownerId },
        select: {
          id: true,
          username: true,
          status: true,
          passwordHash: true,
          twoFactorEnabled: true,
        },
      });

      if (
        !owner ||
        owner.status !== "active" ||
        !owner.twoFactorEnabled ||
        owner.passwordHash !== pending.state.passwordHashSnapshot
      ) {
        await releaseIpAuthSlot("platform", clientIp, leaseToken);
        leaseToken = undefined;
        await clearPending2faChallenge("platform", pending.pendingId);
        redirectPath = "/platform/login";
      } else {
        const verified = await verifyPlatformOwnerLoginTotp({
          ownerId: owner.id,
          otpCode: otp,
        });

        if (!verified.ok) {
          const fail = await recordIpAuthFailure("platform", clientIp, Date.now(), leaseToken);
          leaseToken = undefined;
          recordAuthenticationEvent({
            operation: "login",
            area: "platform",
            tenantId: null,
            outcome: "failure",
            reason: fail.blocked ? "rate_limited" : "invalid_credentials",
            actorId: owner.id,
            clientIp,
            requestContext,
          });
          const msg = buildAttemptStatusMessage(fail, "Invalid verification code.");
          resultState = {
            error: msg.error,
            blocked: fail.blocked,
            remainingAttempts: fail.attemptsLeft,
            remainingSeconds: fail.remainingSeconds,
            blockedUntilMs: fail.blockedUntilMs,
            nonce: Date.now(),
          };
        } else {
          const token = await createSession(owner.id, owner.passwordHash);
          if (!token) {
            await releaseIpAuthSlot("platform", clientIp, leaseToken);
            leaseToken = undefined;
            await clearPending2faChallenge("platform", pending.pendingId);
            redirectPath = "/platform/login";
          } else {
            // Full authentication succeeded: destroy pending token, clear IP tracking, issue fresh session.
            await clearPending2faChallenge("platform", pending.pendingId);
            await resetIpAuthFailures("platform", clientIp, leaseToken);
            leaseToken = undefined;

            const cookieStore   = await cookies();
            const previousToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
            if (previousToken) {
              try {
                await revokeSession(previousToken);
              } catch (error) {
                console.error(
                  `[platform-auth] could not revoke stale session during 2FA: ${describeError(error)}`,
                );
              }
            }
            cookieStore.set(SESSION_COOKIE_NAME, token, sessionCookieOptions());

            await recordPlatformOwnerLastLogin(owner.id);
            recordAuthenticationEvent({
              operation: "login",
              area: "platform",
              tenantId: null,
              outcome: "success",
              reason: "authenticated",
              actorId: owner.id,
              clientIp,
              requestContext,
            });

            redirectPath = "/platform/dashboard";
          }
        }
      }
    }
  } catch {
    await releaseIpAuthSlot("platform", clientIp, leaseToken);
    return { error: "Verification is temporarily unavailable. Try again shortly.", nonce: Date.now() };
  }

  if (redirectPath) {
    redirect(redirectPath);
  }

  return resultState ?? { error: "Verification failed. Please try again.", nonce: Date.now() };
}

/**
 * Description: Cancel incomplete Platform Owner 2FA authentication, purge pending challenge state, and return to login.
 * Input: None.
 * Output: Redirects cleanly to `/platform/login`.
 * Use case: Logout button on `/platform/login/2fa`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function logoutPendingPlatformTwoFactorAction(): Promise<void> {
  await clearPending2faChallenge("platform");
  const cookieStore   = await cookies();
  const previousToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (previousToken) {
    await revokeSession(previousToken).catch(() => undefined);
    cookieStore.delete({ name: SESSION_COOKIE_NAME, path: "/platform" });
  }
  redirect("/platform/login");
}
