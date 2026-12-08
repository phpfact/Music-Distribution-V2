"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { notifyAppearanceSaved, useSystemDark, useTheme } from "@/app/platform/theme-root";
import { updateAppearanceAction } from "@/app/platform/(console)/settings/appearance/actions";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Icon } from "./icons";

/**
 * Description: Toggle the signed-in owner's personal theme between Light and Dark mode.
 * Input: Resolved appearance state and the operating system's dark preference.
 * Output: An accessible shadcn icon button that saves and applies Light/Dark
 *   for the current owner immediately, without navigating away.
 * Use case: Topbar quick theme toggle for the platform owner console.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-15
 * Last modified: 2026-12-08
 */
export function ThemeToggle() {
  const router                                 = useRouter();
  const { state, acceptState, captureVersion } = useTheme();
  const systemDark                             = useSystemDark();
  const [pending, startTransition]             = useTransition();
  const [error, setError]                      = useState<string | null>(null);
  const saving                                 = useRef(false);

  const dark      = state.appearance.theme === "dark" || (state.appearance.theme === "system" && systemDark);
  const nextTheme = dark ? "light" : "dark";
  const label     = dark ? "Switch to light mode" : "Switch to dark mode";

  /**
   * Description: Persist the opposite light/dark theme for the current owner only.
   * Input: None (reads current appearance state from ThemeRoot context).
   * Output: Immediate UI theme update, cross-tab sync, and server refresh, or an error tooltip.
   * Use case: Clicking the topbar sun/moon toggle button.
   * Author: Mr. Sachin Sharma
   * Created: 2026-12-08
   * Last modified: 2026-12-08
   */
  function toggleTheme() {
    if (saving.current || !state.ownerId) return;
    saving.current        = true;
    const version         = captureVersion();
    const expectedOwnerId = state.ownerId;
    const appearance      = { ...state.appearance, theme: nextTheme } as const;
    setError(null);

    startTransition(async () => {
      try {
        const result = await updateAppearanceAction({
          operation: "apply",
          scope: "personal",
          appearance,
          expectedOwnerId,
        });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        if (acceptState(result.state, version)) {
          notifyAppearanceSaved();
          router.refresh();
        }
      } catch {
        setError("Your theme could not be saved. Please try again.");
      } finally {
        saving.current = false;
      }
    });
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={toggleTheme}
          disabled={pending || !state.ownerId}
          aria-label={label}
          aria-pressed={dark}
          aria-busy={pending || undefined}
          className="text-fg-muted hover:text-fg"
        >
          {pending ? <Spinner /> : <Icon name={dark ? "moon" : "sun"} className="size-4" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{error ?? label}</TooltipContent>
      {error ? <span role="alert" className="sr-only">{error}</span> : null}
    </Tooltip>
  );
}
