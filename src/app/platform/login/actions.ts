"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { CaptchaChallengeData } from "@/components/auth/captcha-field";
import { CAPTCHA_BIND_COOKIE } from "@/app/api/auth/captcha/route";
import { createCaptchaChallenge, verifyAndConsumeCaptcha } from "@/lib/auth/captcha";
import { buildAttemptStatusMessage, getIpBlockStatus } from "@/lib/auth/ip-blocker";
import { createPending2faChallenge } from "@/lib/auth/pending-2fa";
import {
  authenticatePlatformOwner,
  type LoginFieldErrors,
} from "@/lib/platform-auth/login";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import {
  describeError,
  revokeSession,
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from "@/lib/platform-auth/session";
import { USERNAME_MAX_LENGTH } from "@/lib/platform-auth/username";
import { currentRequestContext } from "@/lib/request-context-server";

/** What the login form renders after a failed or blocked attempt. Never exposes password or CAPTCHA answer. */
export type LoginFormState = {
  formError?: string;
  fieldErrors?: LoginFieldErrors;
  captchaError?: string;
  nextCaptcha?: CaptchaChallengeData;
  remainingAttempts?: number;
  blockedUntilMs?: number | null;
  username: string;
};

/**
 * Description: Mint a fresh Platform CAPTCHA challenge cleanly for post-attempt form state updates.
 * Input: Optional browser CAPTCHA binding cookie string.
 * Output: CaptchaChallengeData or undefined if Redis is momentarily unavailable.
 * Use case: loginAction responses so the browser receives a new unconsumed CAPTCHA immediately.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
async function freshPlatformCaptcha(bindingId: string | null): Promise<CaptchaChallengeData | undefined> {
  try {
    const next = await createCaptchaChallenge("platform", { bindingId });
    return { challengeToken: next.challengeToken, imageDataUrl: next.imageDataUrl };
  } catch {
    return undefined;
  }
}

/**
 * Description: Authenticate a Platform Owner sign-in with backend CAPTCHA verification, progressive IP protection, and mandatory 2FA handoff.
 * Input: Previous form state and untrusted FormData (`username`, `password`, `captchaToken`, `captchaAnswer`).
 * Output: Redirect to `/platform/dashboard` or `/platform/login/2fa` on valid credentials, or updated LoginFormState.
 * Use case: Platform Owner sign-in form (`/platform/login`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-12-02
 */
export async function loginAction(
  _previousState: LoginFormState,
  formData: FormData,
): Promise<LoginFormState> {
  const field = (name: string): unknown =>
    formData instanceof FormData ? formData.get(name) : null;

  const submittedUsername = field("username");
  const submittedPassword = field("password");
  const submittedCapToken = field("captchaToken");
  const submittedCapAns   = field("captchaAnswer");

  const username =
    typeof submittedUsername === "string" ? submittedUsername.slice(0, USERNAME_MAX_LENGTH) : "";

  const cookieStore = await cookies();
  const bindingId   = cookieStore.get(CAPTCHA_BIND_COOKIE)?.value ?? null;
  const clientIp    = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));

  // Step 1: Reject blocked IPs before checking CAPTCHA or password.
  let currentIpStatus;
  try {
    currentIpStatus = await getIpBlockStatus("platform", clientIp);
  } catch {
    return {
      formError: "Sign-in is temporarily unavailable. Try again shortly.",
      username,
    };
  }

  if (currentIpStatus.blocked) {
    const nextCaptcha = await freshPlatformCaptcha(bindingId);
    const msg         = buildAttemptStatusMessage(currentIpStatus, "Sign-in blocked.");
    return {
      formError: msg.error,
      remainingAttempts: 0,
      blockedUntilMs: currentIpStatus.blockedUntilMs,
      nextCaptcha,
      username,
    };
  }

  // Step 2: Check required form fields before consuming CAPTCHA or touching DB.
  const fieldErrors: LoginFieldErrors = {};
  if (!username.trim()) fieldErrors.username = "Enter your email address or username.";
  if (typeof submittedPassword !== "string" || submittedPassword.trim().length === 0) {
    fieldErrors.password = "Enter your password.";
  }
  const captchaAnswerStr = typeof submittedCapAns === "string" ? submittedCapAns : "";
  const captchaTokenStr  = typeof submittedCapToken === "string" ? submittedCapToken : "";

  if (fieldErrors.username || fieldErrors.password || !captchaAnswerStr.trim()) {
    return {
      fieldErrors: Object.keys(fieldErrors).length > 0 ? fieldErrors : undefined,
      captchaError: !captchaAnswerStr.trim() ? "Enter the security CAPTCHA characters." : undefined,
      remainingAttempts:
        currentIpStatus.attemptsLeft < 3 ? currentIpStatus.attemptsLeft : undefined,
      blockedUntilMs: currentIpStatus.blockedUntilMs,
      username,
    };
  }

  // Step 3: Strict backend CAPTCHA verification BEFORE authenticating credentials.
  const captchaCheck = await verifyAndConsumeCaptcha({
    scope: "platform",
    challengeToken: captchaTokenStr,
    answer: captchaAnswerStr,
    bindingId,
  });

  if (!captchaCheck.valid) {
    const nextCaptcha = await freshPlatformCaptcha(bindingId);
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
      username,
    };
  }

  // Step 4: Authenticate Platform Owner credentials and track progressive IP failures.
  const result = await authenticatePlatformOwner(
    { username: submittedUsername, password: submittedPassword },
    clientIp,
    await currentRequestContext(),
  );

  if (!result.ok) {
    const nextCaptcha = await freshPlatformCaptcha(bindingId);
    if (result.reason === "validation") {
      return { fieldErrors: result.fieldErrors, nextCaptcha, username };
    }
    if (result.reason === "unavailable") {
      return {
        formError: "Sign-in is temporarily unavailable. Try again shortly.",
        nextCaptcha,
        username,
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
        username,
      };
    }

    const msg = buildAttemptStatusMessage(
      {
        blocked: result.blocked,
        attemptsLeft: result.remainingAttempts,
        remainingSeconds: result.remainingSeconds,
      },
      "Invalid email/username or password.",
    );
    return {
      formError: msg.error,
      remainingAttempts: result.remainingAttempts,
      blockedUntilMs: result.blockedUntilMs,
      nextCaptcha,
      username,
    };
  }

  // Step 5: Mandatory 2FA handoff before issuing any authenticated session.
  if (result.requiresTwoFactor) {
    await createPending2faChallenge({
      scope: "platform",
      ownerId: result.ownerId,
      passwordHashSnapshot: result.passwordHashSnapshot,
      createdAtMs: Date.now(),
    });
    redirect("/platform/login/2fa");
  }

  // Step 6: 2FA disabled — revoke any prior session and issue a fresh authenticated session.
  const previousToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (previousToken) {
    try {
      await revokeSession(previousToken);
    } catch (error) {
      console.error(
        `[platform-auth] could not revoke the previous session: ${describeError(error)}`,
      );
    }
  }
  cookieStore.set(SESSION_COOKIE_NAME, result.token, sessionCookieOptions());

  redirect("/platform/dashboard");
}
