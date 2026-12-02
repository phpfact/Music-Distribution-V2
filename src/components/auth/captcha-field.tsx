"use client";

import { RefreshCw } from "lucide-react";
import { forwardRef, useId, useImperativeHandle, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export type CaptchaChallengeData = {
  challengeToken: string;
  imageDataUrl: string;
};

export type CaptchaFieldHandle = {
  clearAndFocus: () => void;
  focus: () => void;
};

type CaptchaFieldProps = {
  scope: "platform" | "tenant";
  challenge: CaptchaChallengeData;
  onChallengeChange: (next: CaptchaChallengeData) => void;
  error?: string;
  onClearError?: () => void;
  onClientBlurEmpty?: () => void;
  disabled?: boolean;
};

/**
 * Description: Render backend-generated red-shade CAPTCHA image with an accessible refresh button and case-sensitive text input.
 * Input: Auth scope, current challenge payload, change callback, error state, and disabled state.
 * Output: Form-ready CAPTCHA block emitting `captchaToken` and `captchaAnswer` fields.
 * Use case: Platform Owner Login and Tenant Portal Login pages.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export const CaptchaField = forwardRef<CaptchaFieldHandle, CaptchaFieldProps>(function CaptchaField(
  { scope, challenge, onChallengeChange, error, onClearError, onClientBlurEmpty, disabled },
  ref,
) {
  const inputId                         = useId();
  const errorId                         = `${inputId}-error`;
  const hintId                          = `${inputId}-hint`;
  const inputRef                        = useRef<HTMLInputElement>(null);
  const [answer, setAnswer]             = useState("");
  const [handledToken, setHandledToken] = useState(challenge.challengeToken);
  const [refreshing, setRefreshing]     = useState(false);
  const [refreshError, setRefreshError] = useState<string | undefined>();

  if (challenge.challengeToken !== handledToken) {
    setHandledToken(challenge.challengeToken);
    setAnswer("");
    setRefreshError(undefined);
  }

  useImperativeHandle(ref, () => ({
    clearAndFocus: () => {
      setAnswer("");
      inputRef.current?.focus();
    },
    focus: () => {
      inputRef.current?.focus();
    },
  }));

  /**
   * Description: Fetch a fresh backend CAPTCHA image and immediately invalidate the previous challenge.
   * Input: None.
   * Output: Updates parent challenge payload cleanly or surfaces any rate-limit error.
   * Use case: Clicking the CAPTCHA Refresh button beside the image.
   * Author: Mr. Sachin Sharma
   * Created: 2026-12-02
   * Last modified: 2026-12-02
   */
  async function handleRefresh() {
    if (refreshing || disabled) return;
    setRefreshing(true);
    setRefreshError(undefined);
    onClearError?.();

    try {
      const params = new URLSearchParams({
        scope,
        previousToken: challenge.challengeToken,
      });
      const res  = await fetch(`/api/auth/captcha?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
      });
      const data = (await res.json()) as Partial<CaptchaChallengeData> & { error?: string };
      if (!res.ok || !data.challengeToken || !data.imageDataUrl) {
        setRefreshError(data.error ?? "Unable to refresh CAPTCHA right now.");
        return;
      }
      onChallengeChange({
        challengeToken: data.challengeToken,
        imageDataUrl: data.imageDataUrl,
      });
      setAnswer("");
      inputRef.current?.focus();
    } catch {
      setRefreshError("Unable to reach server to refresh CAPTCHA.");
    } finally {
      setRefreshing(false);
    }
  }

  const displayedError = refreshError ?? error;

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={inputId} className="font-medium">
          Security CAPTCHA <span aria-hidden="true" className="text-destructive">*</span>
        </Label>
        <span className="text-xs text-muted-foreground">Case-sensitive</span>
      </div>

      <div className="flex items-center gap-2.5">
        <div className="relative overflow-hidden rounded-lg border border-border bg-muted/40">
          {/* eslint-disable-next-line @next/next/no-img-element -- dynamic security challenge rendered as a backend PNG data URL */}
          <img
            src={challenge.imageDataUrl}
            alt="Security verification characters"
            width={240}
            height={78}
            draggable={false}
            className={cn(
              "block h-[74px] w-[228px] select-none object-cover transition-opacity sm:h-[78px] sm:w-[240px]",
              refreshing && "opacity-60",
            )}
          />
        </div>

        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={handleRefresh}
          disabled={disabled || refreshing}
          aria-label="Refresh CAPTCHA"
          title="Refresh CAPTCHA"
          className="size-10 shrink-0"
        >
          <RefreshCw className={cn("size-4", refreshing && "animate-spin")} aria-hidden="true" />
        </Button>
      </div>

      <input type="hidden" name="captchaToken" value={challenge.challengeToken} />

      <div className="space-y-1">
        <Input
          ref={inputRef}
          id={inputId}
          name="captchaAnswer"
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={12}
          required
          aria-required="true"
          aria-invalid={displayedError ? true : undefined}
          aria-describedby={displayedError ? errorId : hintId}
          disabled={disabled}
          placeholder="Enter characters shown above"
          value={answer}
          onChange={(event) => {
            setAnswer(event.target.value);
            if (refreshError) setRefreshError(undefined);
            onClearError?.();
          }}
          onBlur={() => {
            if (!answer.trim()) {
              onClientBlurEmpty?.();
            }
          }}
          className="h-10 font-mono tracking-wider"
        />

        {displayedError ? (
          <p id={errorId} role="alert" className="text-xs text-destructive">
            {displayedError}
          </p>
        ) : (
          <p id={hintId} className="text-xs text-muted-foreground">
            Type all 6 letters and numbers exactly as shown, matching uppercase and lowercase.
          </p>
        )}
      </div>
    </div>
  );
});
