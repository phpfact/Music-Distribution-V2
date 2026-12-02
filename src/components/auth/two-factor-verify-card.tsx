"use client";

import { ArrowRight, KeyRound, LogOut } from "lucide-react";
import { type FormEvent, useActionState, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { AuthSecurityAlert, useIpBlockCountdown } from "./auth-security-alert";

export type TwoFactorVerifyState = {
  error?: string;
  fieldError?: string;
  remainingAttempts?: number;
  blocked?: boolean;
  remainingSeconds?: number;
  blockedUntilMs?: number | null;
  nonce?: number;
};

type TwoFactorVerifyCardProps = {
  accountHint: string;
  portalLabel: string;
  initialBlockState: {
    blocked: boolean;
    attemptsLeft: number;
    blockedUntilMs: number | null;
  };
  verifyAction: (
    prevState: TwoFactorVerifyState,
    formData: FormData,
  ) => Promise<TwoFactorVerifyState>;
  logoutAction: () => Promise<void>;
};

const INITIAL_VERIFY_STATE: TwoFactorVerifyState = {};

/**
 * Description: Responsive 2FA OTP verification form card supporting authenticator verification, attempt warnings, IP block countdowns, and incomplete-flow Logout.
 * Input: Masked/summary portal label, initial server IP block status, verify action, and logout action.
 * Output: Accessible 6-digit OTP verification card blocking double submissions and exposing safe feedback only.
 * Use case: Platform Owner `/platform/login/2fa` and Workspace `/login/2fa` pages.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function TwoFactorVerifyCard({
  accountHint,
  portalLabel,
  initialBlockState,
  verifyAction,
  logoutAction,
}: TwoFactorVerifyCardProps) {
  const otpId                               = useId();
  const errorId                             = `${otpId}-error`;
  const hintId                              = `${otpId}-hint`;
  const otpRef                              = useRef<HTMLInputElement>(null);
  const submittingRef                       = useRef(false);
  const [otp, setOtp]                       = useState("");
  const [clientError, setClientError]       = useState<string | undefined>();
  const [state, formAction, isPending]      = useActionState(verifyAction, INITIAL_VERIFY_STATE);
  const [handledState, setHandledState]     = useState(state);

  if (state !== handledState) {
    setHandledState(state);
    if (state.error || state.fieldError) {
      setOtp("");
    }
  }

  const effectiveBlockedUntilMs =
    state.blockedUntilMs !== undefined ? state.blockedUntilMs : initialBlockState.blockedUntilMs;
  const effectiveAttemptsLeft =
    state.remainingAttempts !== undefined ? state.remainingAttempts : initialBlockState.attemptsLeft;

  const secondsLeft = useIpBlockCountdown(effectiveBlockedUntilMs);
  const isBlocked   = secondsLeft > 0;

  // Release double-submit guard and move focus back cleanly when verification fails.
  useEffect(() => {
    submittingRef.current = false;
    if (state.error || state.fieldError) {
      otpRef.current?.focus();
    }
  }, [state]);

  /**
   * Description: Validate 6-digit numeric OTP on submit and prevent duplicate concurrent form posts.
   * Input: Form submit event.
   * Output: Cancels submit if blocked, already pending, or malformed.
   * Use case: Client-side pre-validation matching backend 6-digit TOTP enforcement.
   * Author: Mr. Sachin Sharma
   * Created: 2026-12-02
   * Last modified: 2026-12-02
   */
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (submittingRef.current || isPending || isBlocked) {
      event.preventDefault();
      return;
    }

    const cleaned = otp.trim();
    if (!/^\d{6}$/.test(cleaned)) {
      event.preventDefault();
      setClientError("Enter the 6-digit code from your authenticator app.");
      otpRef.current?.focus();
      return;
    }

    setClientError(undefined);
    submittingRef.current = true;
  }

  const displayedFieldError = clientError ?? state.fieldError;

  return (
    <div className="space-y-6">
      <div className="space-y-2 text-center sm:text-left">
        <div className="inline-flex items-center gap-2 rounded-full border border-border bg-muted/60 px-3 py-1 text-xs font-medium text-muted-foreground">
          <KeyRound className="size-3.5" aria-hidden="true" />
          <span>{portalLabel}</span>
        </div>
        <h2 className="text-xl font-semibold tracking-tight text-foreground">
          Two-Factor Verification
        </h2>
        <p className="text-sm text-muted-foreground">
          Open your authenticator app (Google Authenticator, Microsoft Authenticator, or Bitwarden)
          for <span className="font-medium text-foreground">{accountHint}</span> and enter the
          6-digit verification code.
        </p>
      </div>

      <AuthSecurityAlert
        error={state.error}
        remainingAttempts={effectiveAttemptsLeft}
        blockedUntilMs={effectiveBlockedUntilMs}
      />

      <form action={formAction} onSubmit={handleSubmit} noValidate className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor={otpId} className="font-medium">
            Authenticator Code <span aria-hidden="true" className="text-destructive">*</span>
          </Label>
          <Input
            ref={otpRef}
            id={otpId}
            name="otp"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            autoFocus
            disabled={isPending || isBlocked}
            placeholder="000000"
            value={otp}
            aria-required="true"
            aria-invalid={displayedFieldError ? true : undefined}
            aria-describedby={displayedFieldError ? errorId : hintId}
            onChange={(event) => {
              const digits = event.target.value.replace(/\D+/g, "").slice(0, 6);
              setOtp(digits);
              if (clientError) setClientError(undefined);
            }}
            onBlur={() => {
              if (otp.length > 0 && !/^\d{6}$/.test(otp)) {
                setClientError("Code must be exactly 6 numeric digits.");
              }
            }}
            className="h-12 text-center font-mono text-xl tracking-[0.4em]"
          />
          {displayedFieldError ? (
            <p id={errorId} role="alert" className="text-xs text-destructive">
              {displayedFieldError}
            </p>
          ) : (
            <p id={hintId} className="text-xs text-muted-foreground">
              Codes refresh every 30 seconds. Do not share this code with anyone.
            </p>
          )}
        </div>

        <Button
          type="submit"
          size="lg"
          disabled={isPending || isBlocked}
          className="h-11 w-full text-sm font-medium"
        >
          {isPending ? (
            <>
              <Spinner className="mr-2" />
              Verifying code…
            </>
          ) : (
            <>
              Verify &amp; Continue
              <ArrowRight className="ml-1 size-4" aria-hidden="true" />
            </>
          )}
        </Button>
      </form>

      <div className="border-t border-border pt-4">
        <form action={logoutAction}>
          <Button
            type="submit"
            variant="outline"
            className="h-10 w-full text-sm"
          >
            <LogOut className="mr-2 size-4" aria-hidden="true" />
            Logout
          </Button>
        </form>
      </div>
    </div>
  );
}
