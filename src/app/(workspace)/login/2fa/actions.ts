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
import {
  clearPending2faChallenge,
  readPending2faChallenge,
  type WorkspacePending2faState,
} from "@/lib/auth/pending-2fa";
import { verifyTenantUserLoginTotp } from "@/lib/auth/two-factor-service";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { currentRequestContext } from "@/lib/request-context-server";
import { recordAuthenticationEvent } from "@/lib/security-events";
import { WORKSPACE_COOKIES, workspaceCookieOptions } from "@/lib/workspace/cookies";
import { CUSTOMER_HOME_PATH, requireReadyWorkspace, TENANT_HOME_PATH } from "@/lib/workspace/guards";
import { createUserSession } from "@/lib/workspace/sessions";

/**
 * Description: Verify a Tenant Staff or Customer 6-digit TOTP OTP, issue a fresh workspace session, and reset IP tracking.
 * Input: Previous verification state and FormData containing `otp`.
 * Output: Redirects to workspace home when valid, `/login` if pending state is invalid/expired,
 *   or returns TwoFactorVerifyState with remaining attempts or progressive block duration.
 * Use case: `/login/2fa` verification form.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function verifyWorkspaceTwoFactorAction(
  _prevState: TwoFactorVerifyState,
  formData: FormData,
): Promise<TwoFactorVerifyState> {
  const workspace      = await requireReadyWorkspace();
  const clientIp       = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  const requestContext = await currentRequestContext();

  let ipStatus;
  try {
    ipStatus = await getIpBlockStatus("tenant", clientIp);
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

  const pending = await readPending2faChallenge<WorkspacePending2faState>("tenant");
  if (!pending || pending.state.tenantId !== workspace.tenant.id) {
    redirect("/login");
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
    const lease = await acquireIpAuthAttempt("tenant", clientIp);
    if (!lease.allowed) {
      recordAuthenticationEvent({
        operation: "login",
        area: pending.state.area,
        tenantId: workspace.tenant.id,
        outcome: "denied",
        reason: "rate_limited",
        actorId: pending.state.userId,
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

      const user = await workspace.db.user.findUnique({
        where: { id: pending.state.userId },
        select: {
          id: true,
          status: true,
          customerId: true,
          passwordHash: true,
          twoFactorEnabled: true,
          customer: { select: { status: true, parentId: true, parent: { select: { status: true } } } },
        },
      });

      const isCustomer = user?.customerId !== null;
      const suspended  =
        !user ||
        user.status !== "active" ||
        (isCustomer &&
          (user.customer?.status !== "active" ||
            (user.customer.parentId !== null && user.customer.parent?.status !== "active")));

      if (
        !user ||
        suspended ||
        !user.twoFactorEnabled ||
        !user.passwordHash ||
        user.passwordHash !== pending.state.passwordHashSnapshot
      ) {
        await releaseIpAuthSlot("tenant", clientIp, leaseToken);
        leaseToken = undefined;
        await clearPending2faChallenge("tenant", pending.pendingId);
        redirectPath = "/login";
      } else {
        const area     = isCustomer ? "customer" : "tenant";
        const verified = await verifyTenantUserLoginTotp({
          tenantDb: workspace.db,
          tenantId: workspace.tenant.id,
          userId: user.id,
          otpCode: otp,
        });

        if (!verified.ok) {
          const fail = await recordIpAuthFailure("tenant", clientIp, Date.now(), leaseToken);
          leaseToken = undefined;
          recordAuthenticationEvent({
            operation: "login",
            area,
            tenantId: workspace.tenant.id,
            outcome: "failure",
            reason: fail.blocked ? "rate_limited" : "invalid_credentials",
            actorId: user.id,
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
          const token = await createUserSession(
            workspace.db,
            workspace.tenant.id,
            user.id,
            area,
            user.passwordHash,
          );
          if (!token) {
            await releaseIpAuthSlot("tenant", clientIp, leaseToken);
            leaseToken = undefined;
            await clearPending2faChallenge("tenant", pending.pendingId);
            redirectPath = "/login";
          } else {
            await clearPending2faChallenge("tenant", pending.pendingId);
            await resetIpAuthFailures("tenant", clientIp, leaseToken);
            leaseToken = undefined;

            const cookieStore = await cookies();
            const cookie      = WORKSPACE_COOKIES[area];
            cookieStore.set(cookie.name, token, workspaceCookieOptions(area));

            recordAuthenticationEvent({
              operation: "login",
              area,
              tenantId: workspace.tenant.id,
              outcome: "success",
              reason: "authenticated",
              actorId: user.id,
              clientIp,
              requestContext,
            });

            redirectPath = area === "customer" ? CUSTOMER_HOME_PATH : TENANT_HOME_PATH;
          }
        }
      }
    }
  } catch {
    await releaseIpAuthSlot("tenant", clientIp, leaseToken);
    return { error: "Verification is temporarily unavailable. Try again shortly.", nonce: Date.now() };
  }

  if (redirectPath) {
    redirect(redirectPath);
  }

  return resultState ?? { error: "Verification failed. Please try again.", nonce: Date.now() };
}

/**
 * Description: Terminate an incomplete tenant/customer 2FA verification flow and clear pending state.
 * Input: None.
 * Output: Redirects cleanly back to `/login`.
 * Use case: Logout button on `/login/2fa`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function logoutPendingWorkspaceTwoFactorAction(): Promise<void> {
  await clearPending2faChallenge("tenant");
  redirect("/login");
}
