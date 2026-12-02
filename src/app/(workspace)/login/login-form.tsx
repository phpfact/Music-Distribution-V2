"use client";

import { ArrowRight, Info } from "lucide-react";
import Link from "next/link";
import { type FormEvent, useActionState, useEffect, useId, useRef, useState } from "react";
import { AuthSecurityAlert, useIpBlockCountdown } from "@/components/auth/auth-security-alert";
import {
  CaptchaField,
  type CaptchaChallengeData,
  type CaptchaFieldHandle,
} from "@/components/auth/captcha-field";
import { PasswordInput, SensitiveInput } from "@/components/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import {
  LOGIN_IDENTIFIER_MAX_LENGTH,
  validateLoginFields,
  WORKSPACE_PASSWORD_MAX_LENGTH,
  type LoginFieldErrors,
} from "@/lib/workspace/rules";
import { workspaceLoginAction, type WorkspaceLoginState } from "./actions";

const initialState: WorkspaceLoginState = { identifier: "" };

type Field = keyof LoginFieldErrors;

type LoginFormProps = {
  initialCaptcha: CaptchaChallengeData;
  initialBlockState: {
    blocked: boolean;
    attemptsLeft: number;
    blockedUntilMs: number | null;
  };
};

/**
 * Description: Render the shared Tenant and Customer login form with backend CAPTCHA and progressive IP blocking.
 * Input: Initial backend CAPTCHA challenge and server IP block status.
 * Output: Accessible login form enforcing CAPTCHA verification before credentials submission.
 * Use case: `/login` for tenant staff, customers, and registration applicants.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-15
 * Last modified: 2026-12-02
 */
export function LoginForm({ initialCaptcha, initialBlockState }: LoginFormProps) {
  const [state, formAction, pending] = useActionState(workspaceLoginAction, initialState);

  const id                = useId();
  const identifierId      = `${id}-identifier`;
  const identifierErrorId = `${id}-identifier-error`;
  const passwordId        = `${id}-password`;
  const passwordErrorId   = `${id}-password-error`;

  const identifierRef = useRef<HTMLInputElement>(null);
  const passwordRef   = useRef<HTMLInputElement>(null);
  const captchaRef    = useRef<CaptchaFieldHandle>(null);

  const [captcha, setCaptcha]                       = useState<CaptchaChallengeData>(initialCaptcha);
  const [clientCaptchaError, setClientCaptchaError] = useState<string | undefined>();
  const [serverCaptchaError, setServerCaptchaError] = useState<string | undefined>(state.captchaError);
  const [clientErrors, setClientErrors]             = useState<LoginFieldErrors>({});
  const [serverErrors, setServerErrors]             = useState<LoginFieldErrors>(state.fieldErrors ?? {});
  const [handledState, setHandledState]             = useState(state);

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

  const identifierError = clientErrors.identifier ?? serverErrors.identifier;
  const passwordError   = clientErrors.password ?? serverErrors.password;
  const captchaError    = clientCaptchaError ?? serverCaptchaError;

  useEffect(() => {
    if (state === initialState) return;
    if (state.fieldErrors?.identifier) identifierRef.current?.focus();
    else if (state.fieldErrors?.password) passwordRef.current?.focus();
    else if (state.captchaError) captchaRef.current?.clearAndFocus();
    else passwordRef.current?.focus();
  }, [state]);

  /**
   * Description: Evaluate validation feedback for one workspace login input.
   * Input: Target field name.
   * Output: Error string or undefined.
   * Use case: Blur and live correction validation.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-15
   * Last modified: 2026-10-15
   */
  function fieldError(field: Field): string | undefined {
    const errors = validateLoginFields({
      identifier: identifierRef.current?.value ?? "",
      password: passwordRef.current?.value ?? "",
    });
    return errors[field];
  }

  /**
   * Description: Apply client error state and dismiss any stale server error on that field.
   * Input: Field key and error text.
   * Output: Updated React error state.
   * Use case: validateOnBlur and validateWhileTyping.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-15
   * Last modified: 2026-10-15
   */
  function setFieldError(field: Field, error: string | undefined) {
    setClientErrors((current) => ({ ...current, [field]: error }));
    setServerErrors((current) => (current[field] ? { ...current, [field]: undefined } : current));
  }

  /**
   * Description: Validate field when leaving input and trim whitespace around identifier.
   * Input: Field key and input element.
   * Output: Updated validation error state.
   * Use case: onBlur handlers.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-15
   * Last modified: 2026-10-15
   */
  function validateOnBlur(field: Field, input: HTMLInputElement) {
    if (field === "identifier") input.value = input.value.trim();
    setFieldError(field, fieldError(field));
  }

  /**
   * Description: Re-validate input dynamically once an error has surfaced.
   * Input: Field key.
   * Output: Clears error as soon as valid.
   * Use case: onChange handlers.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-15
   * Last modified: 2026-10-15
   */
  function validateWhileTyping(field: Field) {
    const shown = field === "identifier" ? identifierError : passwordError;
    if (shown) setFieldError(field, fieldError(field));
  }

  /**
   * Description: Prevent invalid, duplicate, or IP-blocked submissions before calling Server Action.
   * Input: Form submit event.
   * Output: Focuses first invalid field on failure, or lets submission proceed.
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

    const identifierInput = identifierRef.current;
    const passwordInput   = passwordRef.current;
    if (!identifierInput || !passwordInput) return;

    identifierInput.value = identifierInput.value.trim();

    const found      = validateLoginFields({ identifier: identifierInput.value, password: passwordInput.value });
    const capInput   = event.currentTarget.elements.namedItem("captchaAnswer") as HTMLInputElement | null;
    const capMissing = !capInput || capInput.value.trim().length === 0;

    if (!found.identifier && !found.password && !capMissing) {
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

    if (found.identifier) {
      identifierInput.scrollIntoView({ block: "center" });
      identifierInput.focus({ preventScroll: true });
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

      {state.formNotice ? (
        <Alert role="status">
          <Info aria-hidden="true" />
          <AlertDescription>{state.formNotice}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-2">
        <Label htmlFor={identifierId}>
          Username or email <span aria-hidden="true" className="text-destructive">*</span>
        </Label>
        <SensitiveInput
          ref={identifierRef}
          id={identifierId}
          noun="username or email"
          name="identifier"
          autoComplete="username"
          maxLength={LOGIN_IDENTIFIER_MAX_LENGTH}
          defaultValue={state.identifier}
          autoFocus
          disabled={isBlocked}
          aria-required="true"
          hasError={Boolean(identifierError)}
          aria-describedby={identifierError ? identifierErrorId : undefined}
          placeholder="Enter your username or email"
          onBlur={(event) => validateOnBlur("identifier", event.currentTarget)}
          onChange={() => validateWhileTyping("identifier")}
          className="h-11 px-3.5 text-base"
        />
        {identifierError ? (
          <p id={identifierErrorId} role="alert" className="text-sm text-destructive">
            {identifierError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={passwordId}>
          Password <span aria-hidden="true" className="text-destructive">*</span>
        </Label>
        <PasswordInput
          ref={passwordRef}
          id={passwordId}
          name="password"
          autoComplete="current-password"
          maxLength={WORKSPACE_PASSWORD_MAX_LENGTH}
          disabled={isBlocked}
          aria-required="true"
          aria-describedby={passwordError ? passwordErrorId : undefined}
          hasError={Boolean(passwordError)}
          placeholder="Enter your password"
          onBlur={(event) => validateOnBlur("password", event.currentTarget)}
          onChange={() => validateWhileTyping("password")}
          className="h-11 px-3.5 text-base"
        />
        {passwordError ? (
          <p id={passwordErrorId} role="alert" className="text-sm text-destructive">
            {passwordError}
          </p>
        ) : null}
      </div>

      <CaptchaField
        ref={captchaRef}
        scope="tenant"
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
        aria-busy={pending || undefined}
        className="mt-1 h-11 w-full"
      >
        {pending ? <Spinner /> : null}
        {pending ? "Signing in…" : "Log in"}
        {pending ? null : <ArrowRight aria-hidden="true" />}
      </Button>

      <p className="text-center text-sm text-muted-foreground">
        New artist or label?{" "}
        <Link href="/customer/signup" className="font-medium text-foreground underline-offset-4 hover:underline">
          Create an account
        </Link>
      </p>
    </form>
  );
}
