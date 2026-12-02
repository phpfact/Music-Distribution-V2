"use client";

import { useEffect, useState } from "react";
import { CircleAlert, ShieldAlert } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";

/**
 * Description: Format a positive remaining-seconds count into `Xm YYs` or `Xs` for UI countdowns.
 * Input: Positive seconds left until an IP block expires.
 * Output: Formatted countdown label.
 * Use case: AuthSecurityAlert live countdown display.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins === 0) return `${secs}s`;
  if (secs === 0) return `${mins}m`;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

/**
 * Description: Track live remaining seconds against a server-provided block expiration timestamp.
 * Input: Nullable epoch millisecond deadline (`blockedUntilMs`).
 * Output: Current positive seconds left, resetting cleanly to 0 when the timer expires.
 * Use case: Platform/Tenant login and 2FA verification forms.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function useIpBlockCountdown(blockedUntilMs: number | null | undefined): number {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!blockedUntilMs || blockedUntilMs <= Date.now()) return;

    const timer = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= blockedUntilMs) {
        window.clearInterval(timer);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [blockedUntilMs]);

  if (!blockedUntilMs || blockedUntilMs <= nowMs) return 0;
  return Math.ceil((blockedUntilMs - nowMs) / 1000);
}

type AuthSecurityAlertProps = {
  error?: string;
  remainingAttempts?: number;
  blockedUntilMs?: number | null;
};

/**
 * Description: Display server authentication errors, remaining attempts in the current 3-try group, and active IP block countdowns.
 * Input: Error text, optional remaining attempts (`1` or `2`), and optional block expiration timestamp.
 * Output: Accessible `role="alert"` Alert banner matching theme styles.
 * Use case: Platform Owner and Tenant login pages and 2FA verification cards.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function AuthSecurityAlert({
  error,
  remainingAttempts,
  blockedUntilMs,
}: AuthSecurityAlertProps) {
  const secondsLeft = useIpBlockCountdown(blockedUntilMs);
  const isBlocked   = secondsLeft > 0;

  if (isBlocked) {
    return (
      <Alert variant="destructive" role="alert" aria-live="assertive">
        <ShieldAlert className="size-4" aria-hidden="true" />
        <AlertDescription>
          3 attempts exhausted. Too many failed attempts from this IP address. Try again in{" "}
          <span className="font-mono font-semibold tabular-nums">
            {formatCountdown(secondsLeft)}
          </span>
          .
        </AlertDescription>
      </Alert>
    );
  }

  if (error) {
    return (
      <Alert variant="destructive" role="alert" aria-live="polite">
        <CircleAlert className="size-4" aria-hidden="true" />
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }

  if (typeof remainingAttempts === "number" && remainingAttempts > 0 && remainingAttempts < 3) {
    const label = remainingAttempts === 1 ? "1 attempt left" : `${remainingAttempts} attempts left`;
    return (
      <Alert role="status" aria-live="polite" className="border-amber-500/40 bg-amber-500/10 text-foreground">
        <ShieldAlert className="size-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        <AlertDescription>
          Warning: <span className="font-medium">{label}</span> before a temporary IP block is applied.
        </AlertDescription>
      </Alert>
    );
  }

  return null;
}
