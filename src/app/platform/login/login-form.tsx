"use client";

import { type FormEvent, useActionState, useEffect, useId, useRef, useState } from "react";
import { AuthSecurityAlert, useIpBlockCountdown } from "@/components/auth/auth-security-alert";
import { CaptchaField, type CaptchaChallengeData, type CaptchaFieldHandle } from "@/components/auth/captcha-field";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "../(console)/_components/password-input";
import { SensitiveInput } from "../(console)/_components/sensitive-input";
import { Spinner } from "../(console)/_components/spinner";
import { loginAction, type LoginFormState } from "./actions";
import {
  type LoginClientErrors,
  type LoginField,
  trimUsername,
  validateLoginField,
  validateLoginForm,
} from "./login-model";

const initialState: LoginFormState = { username: "" };
const FIELD_ERROR_CLASS            = "text-sm text-destructive";

type LoginFormProps = {
  usernameMaxLength: number;
  passwordMaxLength: number;
  initialCaptcha: CaptchaChallengeData;
  initialBlockState: {
    blocked: boolean;
    attemptsLeft: number;
    blockedUntilMs: number | null;
  };
};

/**
 * Description: Render the Platform Owner sign-in form with CAPTCHA, progressive IP blocking, and field validation.
 * Input: Server field length limits, initial backend CAPTCHA challenge, and current IP block status.
 * Output: Accessible login form enforcing CAPTCHA entry and preventing duplicate/blocked submissions.
 * Use case: /platform/login.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-12-02
 */
export function LoginForm({
  usernameMaxLength,
  passwordMaxLength,
  initialCaptcha,
  initialBlockState,
}: LoginFormProps) {
  const [state, formAction, pending] = useActionState(loginAction, initialState);
  const limits                       = { usernameMaxLength, passwordMaxLength };

  const id              = useId();
  const usernameId      = `${id}-username`;
  const usernameErrorId = `${id}-username-error`;
  const passwordId      = `${id}-password`;
  const passwordErrorId = `${id}-password-error`;

  const usernameRef      = useRef<HTMLInputElement>(null);
  const passwordRef      = useRef<HTMLInputElement>(null);
  const captchaRef       = useRef<CaptchaFieldHandle>(null);

  const [captcha, setCaptcha]               = useState<CaptchaChallengeData>(initialCaptcha);
  const [clientCaptchaError, setClientCaptchaError] = useState<string | undefined>();
  const [serverCaptchaError, setServerCaptchaError] = useState<string | undefined>(state.captchaError);
  const [clientErrors, setClientErrors]     = useState<LoginClientErrors>({});
  const [serverErrors, setServerErrors]     = useState<LoginClientErrors>(state.fieldErrors ?? {});
  const [handledState, setHandledState]     = useState(state);

  if (state !== handledState) {
    setHandledState(state);
    setServerErrors(state.fieldErrors ?? {});
    setServerCaptchaError(state.captchaError);
    setClientErrors({});
    setClientCaptchaError(undefined);
    if (state.nextCaptcha) {
      setCaptcha(state.nextCaptcha);
    }
  }

  const effectiveBlockedUntilMs =
    state.blockedUntilMs !== undefined ? state.blockedUntilMs : initialBlockState.blockedUntilMs;
  const effectiveAttemptsLeft =
    state.remainingAttempts !== undefined ? state.remainingAttempts : initialBlockState.attemptsLeft;

  const blockSecondsLeft = useIpBlockCountdown(effectiveBlockedUntilMs);
  const isBlocked        = blockSecondsLeft > 0;

  const usernameError = clientErrors.username ?? serverErrors.username;
  const passwordError = clientErrors.password ?? serverErrors.password;
  const captchaError  = clientCaptchaError ?? serverCaptchaError;

  useEffect(() => {
    if (state === initialState) return;
    if (state.fieldErrors?.username) usernameRef.current?.focus();
    else if (state.fieldErrors?.password) passwordRef.current?.focus();
    else if (state.captchaError) captchaRef.current?.clearAndFocus();
    else passwordRef.current?.focus();
  }, [state]);

  /**
   * Description: Store or clear a credential field validation message cleanly.
   * Input: Target field and optional message.
   * Output: Updated client/server error states.
   * Use case: Blur and onChange validation.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-15
   * Last modified: 2026-10-15
   */
  function setFieldError(field: LoginField, error: string | undefined) {
    setClientErrors((current) => {
      const next = { ...current };
      if (error) next[field] = error;
      else delete next[field];
      return next;
    });
    setServerErrors((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
  }

  /**
   * Description: Validate identifier or password when the input loses focus.
   * Input: Field key and DOM input element.
   * Output: Sets or clears field validation feedback.
   * Use case: onBlur validation.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-15
   * Last modified: 2026-10-15
   */
  function validateOnBlur(field: LoginField, input: HTMLInputElement) {
    if (field === "username") input.value = trimUsername(input.value);
    setFieldError(field, validateLoginField(field, input.value, limits));
  }

  /**
   * Description: Re-validate a field as soon as an error is already displayed.
   * Input: Field key and updated input string.
   * Output: Clears error immediately once valid.
   * Use case: onChange feedback.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-15
   * Last modified: 2026-10-15
   */
  function validateWhileTyping(field: LoginField, value: string) {
    const shownError = field === "username" ? usernameError : passwordError;
    if (!shownError) return;
    setFieldError(field, validateLoginField(field, value, limits));
  }

  /**
   * Description: Guard form submission against empty fields, missing CAPTCHA, double clicks, or active IP block.
   * Input: Form submit event.
   * Output: Allows valid submission or focuses first invalid field cleanly.
   * Use case: Form onSubmit.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-15
   * Last modified: 2026-12-02
   */
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (pending || isBlocked) {
      event.preventDefault();
      return;
    }

    const usernameInput = usernameRef.current;
    const passwordInput = passwordRef.current;
    if (!usernameInput || !passwordInput) return;

    usernameInput.value = trimUsername(usernameInput.value);

    const found      = validateLoginForm(
      { username: usernameInput.value, password: passwordInput.value },
      limits,
    );
    const capInput   = event.currentTarget.elements.namedItem("captchaAnswer") as HTMLInputElement | null;
    const capMissing = !capInput || capInput.value.trim().length === 0;

    if (Object.keys(found).length === 0 && !capMissing) {
      setClientErrors({});
      setClientCaptchaError(undefined);
      return;
    }

    event.preventDefault();
    setClientErrors(found);
    setServerErrors({});
    if (capMissing) {
      setClientCaptchaError("Enter the security CAPTCHA characters.");
    }

    if (found.username) {
      usernameInput.scrollIntoView({ block: "center" });
      usernameInput.focus({ preventScroll: true });
    } else if (found.password) {
      passwordInput.scrollIntoView({ block: "center" });
      passwordInput.focus({ preventScroll: true });
    } else {
      captchaRef.current?.focus();
    }
  }

  return (
    <form action={formAction} onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
      <AuthSecurityAlert
        error={state.formError}
        remainingAttempts={effectiveAttemptsLeft}
        blockedUntilMs={effectiveBlockedUntilMs}
      />

      <div className="flex flex-col gap-2">
        <Label htmlFor={usernameId} className="text-sm font-medium text-fg">
          Email Address or Username <span aria-hidden="true" className="text-destructive">*</span>
        </Label>
        <SensitiveInput
          ref={usernameRef}
          id={usernameId}
          noun="email address or username"
          name="username"
          autoComplete="username"
          maxLength={usernameMaxLength}
          defaultValue={state.username}
          autoFocus
          disabled={isBlocked}
          aria-required="true"
          hasError={Boolean(usernameError)}
          aria-describedby={usernameError ? usernameErrorId : undefined}
          placeholder="Enter your email or username"
          className="h-12 rounded-lg px-3.5 text-base md:text-base"
          onBlur={(event) => validateOnBlur("username", event.currentTarget)}
          onChange={(event) => validateWhileTyping("username", event.currentTarget.value)}
        />
        {usernameError ? (
          <p id={usernameErrorId} role="alert" className={FIELD_ERROR_CLASS}>
            {usernameError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={passwordId} className="text-sm font-medium text-fg">
          Password <span aria-hidden="true" className="text-destructive">*</span>
        </Label>
        <PasswordInput
          ref={passwordRef}
          id={passwordId}
          name="password"
          autoComplete="current-password"
          maxLength={passwordMaxLength}
          disabled={isBlocked}
          aria-required="true"
          aria-invalid={passwordError ? true : undefined}
          aria-describedby={passwordError ? passwordErrorId : undefined}
          hasError={Boolean(passwordError)}
          placeholder="Enter your password"
          className="h-12 rounded-lg px-3.5 text-base md:text-base"
          onBlur={(event) => validateOnBlur("password", event.currentTarget)}
          onChange={(event) => validateWhileTyping("password", event.currentTarget.value)}
        />
        {passwordError ? (
          <p id={passwordErrorId} role="alert" className={FIELD_ERROR_CLASS}>
            {passwordError}
          </p>
        ) : null}
      </div>

      <CaptchaField
        ref={captchaRef}
        scope="platform"
        layout="inline"
        challenge={captcha}
        onChallengeChange={setCaptcha}
        error={captchaError}
        disabled={pending || isBlocked}
        onClearError={() => {
          setClientCaptchaError(undefined);
          setServerCaptchaError(undefined);
        }}
        onClientBlurEmpty={() => setClientCaptchaError("Enter the security CAPTCHA characters.")}
      />

      <Button
        type="submit"
        disabled={pending || isBlocked}
        className="mt-1 h-12 w-full cursor-pointer rounded-lg bg-[#9be22d] text-base font-semibold text-[#09090b] hover:bg-[#a8ea42] active:scale-[0.99] active:bg-[#8bd120] motion-reduce:active:scale-100"
      >
        {pending ? <Spinner /> : null}
        {pending ? "Signing in…" : "Sign In"}
      </Button>
    </form>
  );
}
