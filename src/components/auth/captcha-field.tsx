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
  layout?: "stacked" | "inline";
};

/**
 * Description: Render backend-generated red-shade CAPTCHA image with an accessible refresh button and case-sensitive text input.
 * Input: Auth scope, current challenge payload, change callback, error state, disabled state, and optional layout mode.
 * Output: Form-ready CAPTCHA block emitting `captchaToken` and `captchaAnswer` fields.
 * Use case: Platform Owner Login and Tenant Portal Login pages.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-08
 */
export const CaptchaField = forwardRef<CaptchaFieldHandle, CaptchaFieldProps>(function CaptchaField(
  {
    scope,
    challenge,
    onChallengeChange,
    error,
    onClearError,
    onClientBlurEmpty,
    disabled,
    layout = "stacked",
  },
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
  const isInline       = layout === "inline";

  const imageBox = (
    <div
      className={cn(
        "relative overflow-hidden rounded-lg border border-border bg-muted/40",
        isInline
          ? "h-11 w-[135px] shrink-0 sm:h-12 sm:w-[148px]"
          : "min-w-0 max-w-[228px] flex-1 sm:max-w-[240px]",
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- dynamic security challenge rendered as a backend PNG data URL */}
      <img
        src={challenge.imageDataUrl}
        alt="Security verification characters"
        width={240}
        height={78}
        draggable={false}
        className={cn(
          "block select-none object-cover transition-opacity",
          isInline ? "h-full w-full object-contain" : "aspect-[240/78] h-auto w-full",
          refreshing && "opacity-60",
        )}
      />
    </div>
  );

  const refreshButton = (
    <Button
      type="button"
      variant="outline"
      size="icon"
      onClick={handleRefresh}
      disabled={disabled || refreshing}
      aria-label="Refresh CAPTCHA"
      title="Refresh CAPTCHA"
      className={cn(
        "shrink-0 rounded-lg",
        isInline ? "h-11 w-10 sm:h-12 sm:w-11" : "size-10",
      )}
    >
      <RefreshCw className={cn("size-4", refreshing && "animate-spin")} aria-hidden="true" />
    </Button>
  );

  const answerInput = (
    <Input
      ref={inputRef}
      id={inputId}
      name="captchaAnswer"
      type="text"
      autoComplete="off"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      enterKeyHint="done"
      maxLength={12}
      required
      aria-required="true"
      aria-invalid={displayedError ? true : undefined}
      aria-describedby={displayedError ? errorId : hintId}
      disabled={disabled}
      placeholder={isInline ? "Enter code" : "Enter characters shown above"}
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
      className={cn(
        "h-11 rounded-lg px-3.5 font-mono text-base tracking-wider placeholder:tracking-normal md:text-base",
        isInline && "h-11 w-auto min-w-0 flex-1 px-2.5 text-center sm:h-12 sm:px-3.5",
      )}
    />
  );

  const feedbackText = displayedError ? (
    <p id={errorId} role="alert" className="text-xs text-destructive">
      {displayedError}
    </p>
  ) : (
    <p id={hintId} className="text-xs text-muted-foreground">
      Type all 6 lowercase letters and numbers shown.
    </p>
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={inputId} className="font-medium">
          Security CAPTCHA <span aria-hidden="true" className="text-destructive">*</span>
        </Label>
        <span className="text-xs text-muted-foreground">Lowercase &amp; digits</span>
      </div>

      <input type="hidden" name="captchaToken" value={challenge.challengeToken} />

      {isInline ? (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 sm:gap-2">
            {imageBox}
            {refreshButton}
            {answerInput}
          </div>
          {feedbackText}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2.5">
            {imageBox}
            {refreshButton}
          </div>

          <div className="space-y-1">
            {answerInput}
            {feedbackText}
          </div>
        </>
      )}
    </div>
  );
});
