"use client";

import { KeyRound, ShieldCheck, ShieldOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useId, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import type { TwoFactorSetupChallenge, TwoFactorStatusView } from "@/lib/auth/two-factor-service";

type TwoFactorManagementCardProps = {
  status: TwoFactorStatusView;
  accountLabel: string;
  canManage: boolean;
  disabledNotice?: string;
  onStartSetup: () => Promise<
    { ok: true; setup: TwoFactorSetupChallenge } | { ok: false; error: string }
  >;
  onVerifyEnable: (otpCode: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  onCancelSetup: () => Promise<void>;
  onDisable: () => Promise<{ ok: true } | { ok: false; error: string }>;
};

/**
 * Description: Reusable Two-Factor Authentication management panel with QR provisioning, backend OTP confirmation, and confirmed disablement.
 * Input: Current non-secret 2FA status, account label, authorization flag, and 2FA lifecycle server callbacks.
 * Output: Theme-aware Card supporting setup -> QR scan -> 6-digit OTP verify -> enabled, without ever exposing active secrets after activation.
 * Use case: Platform Owner Edit/Security pages, Tenant Staff Edit/Security pages, and Customer Security page.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function TwoFactorManagementCard({
  status,
  accountLabel,
  canManage,
  disabledNotice,
  onStartSetup,
  onVerifyEnable,
  onCancelSetup,
  onDisable,
}: TwoFactorManagementCardProps) {
  const router    = useRouter();
  const otpId     = useId();
  const otpRef    = useRef<HTMLInputElement>(null);

  const [enabled, setEnabled]                       = useState(status.enabled);
  const [setup, setSetup]                           = useState<TwoFactorSetupChallenge | null>(null);
  const [otp, setOtp]                               = useState("");
  const [pending, setPending]                       = useState<"start" | "verify" | "cancel" | "disable" | null>(null);
  const [feedback, setFeedback]                     = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [confirmDisableOpen, setConfirmDisableOpen] = useState(false);

  /**
   * Description: Start pending TOTP setup on backend and display the QR provisioning view.
   * Input: None.
   * Output: Sets pending QR data in state (never activates 2FA yet).
   * Use case: Enable / Reconfigure 2FA button click.
   * Author: Mr. Sachin Sharma
   * Created: 2026-12-02
   * Last modified: 2026-12-02
   */
  async function handleStartSetup() {
    if (!canManage || pending) return;
    setPending("start");
    setFeedback(null);
    setOtp("");
    try {
      const res = await onStartSetup();
      if (!res.ok) {
        setFeedback({ kind: "error", text: res.error });
        return;
      }
      setSetup(res.setup);
      setTimeout(() => otpRef.current?.focus(), 0);
    } catch {
      setFeedback({ kind: "error", text: "Unable to start 2FA setup right now." });
    } finally {
      setPending(null);
    }
  }

  /**
   * Description: Verify the user's 6-digit authenticator OTP before activating 2FA on backend.
   * Input: Form submit event containing OTP code.
   * Output: Clears setup secrets from client memory and updates status on success.
   * Use case: Confirming authenticator enrollment after scanning QR.
   * Author: Mr. Sachin Sharma
   * Created: 2026-12-02
   * Last modified: 2026-12-02
   */
  async function handleVerifyEnable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage || !setup || pending) return;

    const cleaned = otp.trim();
    if (!/^\d{6}$/.test(cleaned)) {
      setFeedback({ kind: "error", text: "Enter a valid 6-digit code from your authenticator app." });
      otpRef.current?.focus();
      return;
    }

    setPending("verify");
    setFeedback(null);
    try {
      const res = await onVerifyEnable(cleaned);
      if (!res.ok) {
        setFeedback({ kind: "error", text: res.error });
        setOtp("");
        otpRef.current?.focus();
        return;
      }
      // Remove setup QR / key immediately from client memory once activated.
      setSetup(null);
      setOtp("");
      setEnabled(true);
      setFeedback({
        kind: "success",
        text: "Two-Factor Authentication is now enabled and active for this account.",
      });
      router.refresh();
    } catch {
      setFeedback({ kind: "error", text: "Failed to verify OTP code. Please try again." });
    } finally {
      setPending(null);
    }
  }

  /**
   * Description: Discard an incomplete 2FA setup cleanly without changing active status.
   * Input: None.
   * Output: Clears setup UI state and pending backend secret.
   * Use case: Cancel Setup button during QR enrollment.
   * Author: Mr. Sachin Sharma
   * Created: 2026-12-02
   * Last modified: 2026-12-02
   */
  async function handleCancelSetup() {
    if (pending) return;
    setPending("cancel");
    try {
      await onCancelSetup();
      setSetup(null);
      setOtp("");
      setFeedback(null);
    } finally {
      setPending(null);
    }
  }

  /**
   * Description: Disable active 2FA after explicit user confirmation via ConfirmDialog.
   * Input: None.
   * Output: Updates status to Disabled cleanly.
   * Use case: ConfirmDialog onConfirm handler.
   * Author: Mr. Sachin Sharma
   * Created: 2026-12-02
   * Last modified: 2026-12-02
   */
  async function handleConfirmDisable() {
    if (!canManage || pending) return;
    setPending("disable");
    setFeedback(null);
    try {
      const res = await onDisable();
      if (!res.ok) {
        setFeedback({ kind: "error", text: res.error });
        return;
      }
      setEnabled(false);
      setSetup(null);
      setConfirmDisableOpen(false);
      setFeedback({ kind: "success", text: "Two-Factor Authentication has been disabled." });
      router.refresh();
    } catch {
      setFeedback({ kind: "error", text: "Could not disable 2FA right now." });
    } finally {
      setPending(null);
    }
  }

  return (
    <>
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <CardTitle className="flex items-center gap-2 text-base font-semibold">
                <KeyRound className="size-4 text-muted-foreground" aria-hidden="true" />
                <span>Two-Factor Authentication (2FA)</span>
              </CardTitle>
              <Badge variant={enabled ? "default" : "secondary"} className="gap-1">
                {enabled ? (
                  <>
                    <ShieldCheck className="size-3.5" aria-hidden="true" />
                    Enabled
                  </>
                ) : (
                  <>
                    <ShieldOff className="size-3.5" aria-hidden="true" />
                    Disabled
                  </>
                )}
              </Badge>
            </div>
            <CardDescription>
              Protect <span className="font-medium text-foreground">{accountLabel}</span> with a
              standards-compliant TOTP authenticator app (Google Authenticator, Microsoft
              Authenticator, or Bitwarden).
            </CardDescription>
          </div>

          {canManage && !setup ? (
            <div className="flex shrink-0 flex-wrap gap-2">
              {enabled ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={pending !== null}
                  onClick={() => setConfirmDisableOpen(true)}
                >
                  Disable 2FA
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  disabled={pending !== null}
                  onClick={handleStartSetup}
                >
                  {pending === "start" ? <Spinner className="mr-1.5" /> : null}
                  Enable 2FA
                </Button>
              )}
            </div>
          ) : null}
        </CardHeader>

        <CardContent className="space-y-4">
          {feedback ? (
            <Alert
              variant={feedback.kind === "error" ? "destructive" : "default"}
              role={feedback.kind === "error" ? "alert" : "status"}
            >
              <AlertDescription>{feedback.text}</AlertDescription>
            </Alert>
          ) : null}

          {!canManage && disabledNotice ? (
            <p className="text-sm text-muted-foreground">{disabledNotice}</p>
          ) : null}

          {enabled && !setup ? (
            <div className="rounded-lg border border-border bg-muted/30 p-3.5 text-sm text-muted-foreground">
              TOTP 2FA is active. Every password sign-in requires a valid 6-digit authenticator code
              on a dedicated verification step. Configured TOTP secrets remain encrypted and hidden.
            </div>
          ) : null}

          {!enabled && !setup ? (
            <p className="text-sm text-muted-foreground">
              Two-Factor Authentication is currently off. Click <strong>Enable 2FA</strong> to
              generate a QR code and verify with a 6-digit authenticator code before activation.
            </p>
          ) : null}

          {setup ? (
            <div className="space-y-4 rounded-lg border border-border bg-muted/20 p-4">
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  Complete Authenticator Setup
                </p>
                <p className="text-xs text-muted-foreground">
                  2FA will stay <strong>inactive</strong> until you scan this QR code and verify the
                  6-digit code below.
                </p>
              </div>

              <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
                <div className="w-fit rounded-lg border border-border bg-white p-2 shadow-xs">
                  {/* eslint-disable-next-line @next/next/no-img-element -- PNG QR generated server-side for authenticator setup */}
                  <img
                    src={setup.qrDataUrl}
                    alt="Scan QR code in your authenticator app"
                    width={192}
                    height={192}
                    className="block size-44 sm:size-48"
                  />
                </div>

                <form onSubmit={handleVerifyEnable} className="flex-1 space-y-3" noValidate>
                  <details className="rounded-md border border-border bg-background/60 px-3 py-2 text-xs">
                    <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
                      Cannot scan the QR code? View manual setup key
                    </summary>
                    <p className="mt-2 break-all font-mono text-foreground select-all">
                      {setup.manualKey}
                    </p>
                  </details>

                  <div className="space-y-1.5">
                    <Label htmlFor={otpId} className="text-sm font-medium">
                      6-Digit Authenticator Code{" "}
                      <span aria-hidden="true" className="text-destructive">*</span>
                    </Label>
                    <Input
                      ref={otpRef}
                      id={otpId}
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="\d{6}"
                      maxLength={6}
                      required
                      disabled={pending !== null}
                      placeholder="000000"
                      value={otp}
                      onChange={(e) => setOtp(e.target.value.replace(/\D+/g, "").slice(0, 6))}
                      className="h-10 max-w-[200px] font-mono text-base tracking-[0.3em]"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button type="submit" size="sm" disabled={pending !== null}>
                      {pending === "verify" ? <Spinner className="mr-1.5" /> : null}
                      Verify &amp; Enable 2FA
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pending !== null}
                      onClick={handleCancelSetup}
                    >
                      Cancel Setup
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmDisableOpen}
        onClose={() => {
          if (pending !== "disable") setConfirmDisableOpen(false);
        }}
        title="Disable Two-Factor Authentication?"
        description={`Disabling 2FA removes the authenticator requirement when ${accountLabel} signs in.`}
        confirmLabel="Disable 2FA"
        confirmVariant="danger"
        pending={pending === "disable"}
        onConfirm={handleConfirmDisable}
      />
    </>
  );
}
