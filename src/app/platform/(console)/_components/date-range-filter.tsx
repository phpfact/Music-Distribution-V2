"use client";
/**
 * Reusable compact Date Range Filter popover for Platform Owner pages.
 *
 * Opens a collision-aware dropdown beside the minimal Filter trigger button
 * with optional Start Date / End Date inputs, client-side validation, Apply
 * and Reset actions, and URL query synchronization that preserves sibling
 * filters while resetting pagination to page 1.
 */
import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Filter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  applyDateRangeSearchParams,
  formatDateRangeSummary,
  hasDateRangeFilter,
  validateDateRange,
  type DateRangeFilter as DateRangeValue,
} from "@/lib/platform/date-range";
import { cn } from "@/lib/utils";

export type DateRangeFilterProps = {
  /** Base route pathname (for example, "/platform/tenants"). */
  basePath: string;
  /** Currently active UTC start date (`YYYY-MM-DD`) from URL searchParams. */
  from?: string;
  /** Currently active UTC end date (`YYYY-MM-DD`) from URL searchParams. */
  to?: string;
  /** Non-date query params (`q`, `status`, `role`) preserved across Apply/Reset. */
  preservedParams?: Record<string, string | undefined>;
  /** Optional custom navigation handler (used in tests or standalone harnesses). */
  onNavigate?: (href: string) => void;
  /** Optional accessible label for the trigger button. */
  ariaLabel?: string;
  /** Optional wrapper class name. */
  className?: string;
};

/**
 * Description: Build the destination URL after applying or resetting the date range while keeping sibling filters and clearing pagination/notices.
 * Input: Base pathname, validated date range, and optional preserved query parameters.
 * Output: Target relative URL with normalized query parameters.
 * Use case: DateRangeFilter Apply and Reset navigation handlers.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function buildDateRangeHref(
  basePath: string,
  range: DateRangeValue,
  preservedParams?: Record<string, string | undefined>,
): string {
  const params = new URLSearchParams();
  if (preservedParams) {
    for (const [key, value] of Object.entries(preservedParams)) {
      if (key === "from" || key === "to" || key === "page" || key === "notice") continue;
      if (value) params.set(key, value);
    }
  }
  applyDateRangeSearchParams(params, range);
  const query = params.toString();
  return query ? `${basePath}?${query}` : basePath;
}

/**
 * Description: Minimal filter icon button with tethered date-range popover, inline validation, and visible active period summary.
 * Input: Current URL date bounds, target basePath, preserved query parameters, and optional test hooks.
 * Output: Rendered client filter control wired to Next.js App Router transitions.
 * Use case: Platform Dashboard, Tenants, Platform Owners, Roles & Privileges, and Customer Registrations.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function DateRangeFilter({
  basePath,
  from = "",
  to = "",
  preservedParams,
  onNavigate,
  ariaLabel = "Filter by date range",
  className,
}: DateRangeFilterProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);

  const [draftFrom, setDraftFrom] = useState(from);
  const [draftTo, setDraftTo]     = useState(to);
  const [syncedFrom, setSyncedFrom] = useState(from);
  const [syncedTo, setSyncedTo]     = useState(to);

  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<"from" | "to" | "range" | null>(null);
  const [touched, setTouched] = useState<{ from: boolean; to: boolean }>({ from: false, to: false });

  // Sync draft state when server URL props change via external Reset or Back navigation.
  if (syncedFrom !== from || syncedTo !== to) {
    setSyncedFrom(from);
    setSyncedTo(to);
    setDraftFrom(from);
    setDraftTo(to);
    setError(null);
    setErrorField(null);
    setTouched({ from: false, to: false });
  }

  const startId = useId();
  const endId   = useId();
  const errorId = useId();

  const isActive    = hasDateRangeFilter({ from, to });
  const activeLabel = formatDateRangeSummary({ from, to });

  /**
   * Description: Execute route navigation using custom test callback or Next.js router transition.
   * Input: Target URL string.
   * Output: Triggers server re-render with updated URL search params.
   * Use case: Shared by Apply and Reset handlers.
   * Author: Mr. Sachin Sharma
   * Created: 2026-11-29
   * Last modified: 2026-11-29
   */
  function navigateTo(href: string): void {
    if (onNavigate) {
      onNavigate(href);
      return;
    }
    startTransition(() => {
      router.replace(href, { scroll: false });
    });
  }

  /**
   * Description: Synchronize draft inputs when opening or closing the popover so cancelled edits revert to the applied filter.
   * Input: Next popover open boolean.
   * Output: Updates open state and resets draft values cleanly.
   * Use case: Closing popover via Escape or outside click discards unapplied invalid inputs.
   * Author: Mr. Sachin Sharma
   * Created: 2026-11-29
   * Last modified: 2026-11-29
   */
  function handleOpenChange(nextOpen: boolean): void {
    setOpen(nextOpen);
    setDraftFrom(from);
    setDraftTo(to);
    setError(null);
    setErrorField(null);
    setTouched({ from: false, to: false });
  }

  /**
   * Description: Update a draft date field and immediately clear validation errors once the combined range becomes valid.
   * Input: Which field changed ("from" | "to") and its raw input string.
   * Output: Updates draft value and clears resolved validation errors.
   * Use case: Responsive inline form feedback without premature warnings.
   * Author: Mr. Sachin Sharma
   * Created: 2026-11-29
   * Last modified: 2026-11-29
   */
  function handleFieldChange(field: "from" | "to", value: string): void {
    const nextFrom = field === "from" ? value : draftFrom;
    const nextTo   = field === "to" ? value : draftTo;
    if (field === "from") setDraftFrom(value);
    else setDraftTo(value);

    if (error) {
      const checked = validateDateRange({ from: nextFrom, to: nextTo });
      if (checked.ok) {
        setError(null);
        setErrorField(null);
      } else {
        setError(checked.error);
        setErrorField(checked.field);
      }
    }
  }

  /**
   * Description: Validate edited date inputs on blur without premature errors on untouched inputs.
   * Input: Field name that blurred.
   * Output: Displays validation feedback if the entered value or range is invalid.
   * Use case: Accessibility-friendly on-blur validation.
   * Author: Mr. Sachin Sharma
   * Created: 2026-11-29
   * Last modified: 2026-11-29
   */
  function handleFieldBlur(field: "from" | "to"): void {
    const nextTouched = { ...touched, [field]: true };
    setTouched(nextTouched);
    const checked = validateDateRange({ from: draftFrom, to: draftTo });
    if (!checked.ok) {
      setError(checked.error);
      setErrorField(checked.field);
    } else if (error) {
      setError(null);
      setErrorField(null);
    }
  }

  /**
   * Description: Validate the draft range on submit and submit only valid dates to the backend URL state.
   * Input: React form submit event.
   * Output: Closes popover and updates URL params on valid range; otherwise displays inline alert and aborts submission.
   * Use case: Apply button submit handler.
   * Author: Mr. Sachin Sharma
   * Created: 2026-11-29
   * Last modified: 2026-11-29
   */
  function handleApply(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const checked = validateDateRange({ from: draftFrom, to: draftTo });
    if (!checked.ok) {
      setError(checked.error);
      setErrorField(checked.field);
      return;
    }

    setError(null);
    setErrorField(null);
    setOpen(false);

    if (checked.value.from === from && checked.value.to === to) {
      return;
    }

    navigateTo(buildDateRangeHref(basePath, checked.value, preservedParams));
  }

  /**
   * Description: Clear both dates, dismiss errors, close the popover, and restore unrestricted data when a filter was applied.
   * Input: None.
   * Output: Navigates to clean URL without date restrictions.
   * Use case: Reset button handler.
   * Author: Mr. Sachin Sharma
   * Created: 2026-11-29
   * Last modified: 2026-11-29
   */
  function handleReset(): void {
    setDraftFrom("");
    setDraftTo("");
    setError(null);
    setErrorField(null);
    setTouched({ from: false, to: false });
    setOpen(false);

    if (isActive) {
      navigateTo(buildDateRangeHref(basePath, { from: "", to: "" }, preservedParams));
    }
  }

  const fromInvalid = errorField === "from" || errorField === "range";
  const toInvalid   = errorField === "to" || errorField === "range";

  return (
    <div className={cn("inline-flex flex-wrap items-center gap-2", className)}>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={isActive ? `${ariaLabel} (${activeLabel})` : ariaLabel}
            aria-busy={isPending}
            data-testid="date-range-trigger"
            className={cn(
              "h-9 gap-1.5 border-line bg-surface px-2.5 text-fg-muted hover:text-fg",
              isActive && "border-brand/50 bg-accent-soft text-fg",
            )}
          >
            <Filter className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="text-xs font-medium">{activeLabel || "Filter"}</span>
          </Button>
        </PopoverTrigger>

        <PopoverContent
          align="end"
          sideOffset={6}
          className="w-80 max-w-[calc(100vw-2rem)] p-3.5"
          data-testid="date-range-popover"
        >
          <search>
            <form onSubmit={handleApply} noValidate className="space-y-3">
              <div className="flex items-center justify-between border-b border-line pb-2">
                <p className="text-xs font-semibold text-fg">Date range</p>
                <span className="text-[11px] text-fg-subtle">UTC dates · inclusive</span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor={startId} className="text-xs font-medium text-fg-muted">
                    Start Date
                  </Label>
                  <Input
                    id={startId}
                    name="from"
                    type="date"
                    value={draftFrom}
                    max={draftTo || undefined}
                    onChange={(event) => handleFieldChange("from", event.target.value)}
                    onBlur={() => handleFieldBlur("from")}
                    aria-invalid={fromInvalid || undefined}
                    aria-describedby={error ? errorId : undefined}
                    className="h-8 text-xs tabular-nums"
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor={endId} className="text-xs font-medium text-fg-muted">
                    End Date
                  </Label>
                  <Input
                    id={endId}
                    name="to"
                    type="date"
                    value={draftTo}
                    min={draftFrom || undefined}
                    onChange={(event) => handleFieldChange("to", event.target.value)}
                    onBlur={() => handleFieldBlur("to")}
                    aria-invalid={toInvalid || undefined}
                    aria-describedby={error ? errorId : undefined}
                    className="h-8 text-xs tabular-nums"
                  />
                </div>
              </div>

              {error ? (
                <p
                  id={errorId}
                  role="alert"
                  className="rounded-sm bg-danger-soft px-2.5 py-1.5 text-xs font-medium text-danger"
                >
                  {error}
                </p>
              ) : null}

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleReset}
                  className="h-8 px-2.5 text-xs text-fg-muted"
                >
                  Reset
                </Button>
                <Button type="submit" size="sm" className="h-8 px-3 text-xs">
                  Apply
                </Button>
              </div>
            </form>
          </search>
        </PopoverContent>
      </Popover>
    </div>
  );
}
