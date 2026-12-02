"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { CAPTCHA_BIND_COOKIE } from "@/app/api/auth/captcha/route";
import type { CaptchaChallengeData } from "@/components/auth/captcha-field";
import { createCaptchaChallenge, verifyAndConsumeCaptcha } from "@/lib/auth/captcha";
import { buildAttemptStatusMessage, getIpBlockStatus } from "@/lib/auth/ip-blocker";
import { createPending2faChallenge } from "@/lib/auth/pending-2fa";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { currentRequestContext } from "@/lib/request-context-server";
import { WORKSPACE_COOKIES, workspaceCookieOptions } from "@/lib/workspace/cookies";
import {
  CUSTOMER_HOME_PATH,
  REGISTRATION_STATUS_PATH,
  requireReadyWorkspace,
  TENANT_HOME_PATH,
} from "@/lib/workspace/guards";
import { authenticateWorkspaceUser } from "@/lib/workspace/login";
import {
  LOGIN_IDENTIFIER_MAX_LENGTH,
  textOf,
  type LoginFieldErrors,
} from "@/lib/workspace/rules";

/** What the workspace login form receives after a failed or blocked attempt. */
export type WorkspaceLoginState = {
  formError?: string;
  formNotice?: string;
  fieldErrors?: LoginFieldErrors;
  captchaError?: string;
  nextCaptcha?: CaptchaChallengeData;
  remainingAttempts?: number;
  blockedUntilMs?: number | null;
  identifier: string;
};

const DESTINATIONS = {
  tenant: TENANT_HOME_PATH,
  customer: CUSTOMER_HOME_PATH,
  registration: REGISTRATION_STATUS_PATH,
} as const;

/**
 * Description: Mint a fresh Tenant-scoped CAPTCHA challenge for failed login form states.
 * Input: Optional browser CAPTCHA binding cookie string.
 * Output: CaptchaChallengeData or undefined if Redis fails.
 * Use case: Returning an unconsumed replacement CAPTCHA from workspaceLoginAction.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
async function freshTenantCaptcha(bindingId: string | null): Promise<CaptchaChallengeData | undefined> {
  try {
    const next = await createCaptchaChallenge("tenant", { bindingId });
    return { challengeToken: next.challengeToken, imageDataUrl: next.imageDataUrl };
  } catch {
    return undefined;
  }
}

/**
 * Description: Authenticate a tenant staff member, customer, or applicant with CAPTCHA, progressive IP blocking, and 2FA enforcement.
 * Input: Previous form state and FormData (`identifier`, `password`, `captchaToken`, `captchaAnswer`).
 * Output: Redirect to `/login/2fa` when 2FA is active, target portal home when disabled, or WorkspaceLoginState with errors/nextCaptcha.
 * Use case: Tenant portal login page (`/login`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-15
 * Last modified: 2026-12-02
 */
export async function workspaceLoginAction(
  _previousState: WorkspaceLoginState,
  formData: FormData,
): Promise<WorkspaceLoginState> {
  const workspace       = await requireReadyWorkspace();
  const field           = (name: string): unknown =>
    formData instanceof FormData ? formData.get(name) : null;
  const identifierInput = field("identifier");
  const passwordInput   = field("password");
  const capTokenInput   = field("captchaToken");
  const capAnswerInput  = field("captchaAnswer");
  const identifier      = textOf(identifierInput).slice(0, LOGIN_IDENTIFIER_MAX_LENGTH);

  const cookieStore = await cookies();
  const bindingId   = cookieStore.get(CAPTCHA_BIND_COOKIE)?.value ?? null;
  const clientIp    = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));

  // Step 1: Enforce active IP block before verifying CAPTCHA or password.
  let currentIpStatus;
  try {
    currentIpStatus = await getIpBlockStatus("tenant", clientIp);
  } catch {
    return {
      formError: "Sign-in is temporarily unavailable. Please try again shortly.",
      identifier,
    };
  }

  if (currentIpStatus.blocked) {
    const nextCaptcha = await freshTenantCaptcha(bindingId);
    const msg         = buildAttemptStatusMessage(currentIpStatus, "Sign-in blocked.");
    return {
      formError: msg.error,
      remainingAttempts: 0,
      blockedUntilMs: currentIpStatus.blockedUntilMs,
      nextCaptcha,
      identifier,
    };
  }

  // Step 2: Check field presence before consuming single-use CAPTCHA.
  const capAnswerStr = typeof capAnswerInput === "string" ? capAnswerInput : "";
  const capTokenStr  = typeof capTokenInput === "string" ? capTokenInput : "";
  const fieldErrors: LoginFieldErrors = {};
  if (!identifier.trim()) fieldErrors.identifier = "Enter your username or email.";
  if (typeof passwordInput !== "string" || passwordInput.trim().length === 0) {
    fieldErrors.password = "Enter your password.";
  }

  if (fieldErrors.identifier || fieldErrors.password || !capAnswerStr.trim()) {
    return {
      fieldErrors: Object.keys(fieldErrors).length > 0 ? fieldErrors : undefined,
      captchaError: !capAnswerStr.trim() ? "Enter the security CAPTCHA characters." : undefined,
      remainingAttempts:
        currentIpStatus.attemptsLeft < 3 ? currentIpStatus.attemptsLeft : undefined,
      blockedUntilMs: currentIpStatus.blockedUntilMs,
      identifier,
    };
  }

  // Step 3: Strict backend CAPTCHA verification BEFORE authenticating credentials.
  const captchaCheck = await verifyAndConsumeCaptcha({
    scope: "tenant",
    challengeToken: capTokenStr,
    answer: capAnswerStr,
    bindingId,
  });

  if (!captchaCheck.valid) {
    const nextCaptcha = await freshTenantCaptcha(bindingId);
    const captchaError =
      captchaCheck.reason === "unavailable"
        ? "Security verification service is unavailable. Please try again."
        : "Incorrect or expired CAPTCHA code. Please try the new image (case-sensitive).";
    return {
      captchaError,
      nextCaptcha,
      remainingAttempts:
        currentIpStatus.attemptsLeft < 3 ? currentIpStatus.attemptsLeft : undefined,
      blockedUntilMs: currentIpStatus.blockedUntilMs,
      identifier,
    };
  }

  // Step 4: Verify workspace account credentials & progressive IP tracking.
  const result = await authenticateWorkspaceUser(
    workspace,
    { identifier: identifierInput, password: passwordInput },
    clientIp,
    await currentRequestContext(),
  );

  if (!result.ok) {
    const nextCaptcha = await freshTenantCaptcha(bindingId);
    if (result.reason === "validation") {
      return { fieldErrors: result.fieldErrors, nextCaptcha, identifier };
    }
    if (result.reason === "pending") {
      return {
        formNotice: `Your registration is waiting for approval by ${workspace.tenant.name}. You can log in as soon as it has been approved.`,
        nextCaptcha,
        identifier,
      };
    }
    if (result.reason === "suspended") {
      return {
        formError: "This account is suspended. Please contact the workspace administrator.",
        nextCaptcha,
        identifier,
      };
    }
    if (result.reason === "unavailable") {
      return {
        formError: "Sign-in is temporarily unavailable. Please try again shortly.",
        nextCaptcha,
        identifier,
      };
    }
    if (result.reason === "rate_limited") {
      const msg = buildAttemptStatusMessage(
        { blocked: true, attemptsLeft: 0, remainingSeconds: result.remainingSeconds },
        "Sign-in blocked.",
      );
      return {
        formError: msg.error,
        remainingAttempts: 0,
        blockedUntilMs: result.blockedUntilMs,
        nextCaptcha,
        identifier,
      };
    }

    if (result.reason === "invalid_credentials") {
      const msg = buildAttemptStatusMessage(
        {
          blocked: result.blocked,
          attemptsLeft: result.remainingAttempts,
          remainingSeconds: result.remainingSeconds,
        },
        "Invalid username/email or password.",
      );
      return {
        formError: msg.error,
        remainingAttempts: result.remainingAttempts,
        blockedUntilMs: result.blockedUntilMs,
        nextCaptcha,
        identifier,
      };
    }

    return {
      formError: "Invalid username/email or password.",
      nextCaptcha,
      identifier,
    };
  }

  // Step 5: Mandatory 2FA handoff before issuing any authenticated session.
  if (result.requiresTwoFactor) {
    await createPending2faChallenge({
      scope: "tenant",
      tenantId: result.tenantId,
      userId: result.userId,
      area: result.destination,
      passwordHashSnapshot: result.passwordHashSnapshot,
      createdAtMs: Date.now(),
    });
    redirect("/login/2fa");
  }

  // Step 6: 2FA disabled — set destination session cookie and redirect.
  const cookie = WORKSPACE_COOKIES[result.destination];
  cookieStore.set(cookie.name, result.token, workspaceCookieOptions(result.destination));

  redirect(DESTINATIONS[result.destination]);
}
