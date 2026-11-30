/**
 * Consolidated single-entity summary widget for Platform Owner pages.
 *
 * Replaces separate per-status StatCards of the same logical entity with one
 * clean card displaying: entity title, prominent total count, a proportional
 * horizontal segmented progress bar across non-zero statuses, and all status
 * labels + counts using muted, theme-compatible colors.
 *
 * Strictly display-only (no clickable status drilldown modals).
 */
import { Card, CardAction, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { type IconName } from "./icons";
import { cn } from "@/lib/utils";

export type ConsolidatedStatusItem = {
  /** Stable backend status identifier (e.g. "active", "pending", "suspended"). */
  status: string;
  /** Non-negative record count belonging to this status. */
  count: number;
  /** Optional explicit human label override. */
  label?: string;
};

export type ConsolidatedEntityWidgetProps = {
  /** Logical entity heading (e.g. "Tenants", "Sub-Platform Owners", "Roles"). */
  title: string;
  /** Prominent label clarifying the total count (e.g. "Total Tenants"). */
  totalLabel: string;
  /** Total record count matching the active dataset; null displays unavailable state. */
  total: number | null;
  /** Per-status counts belonging to the same entity; null when unavailable. */
  statuses: readonly ConsolidatedStatusItem[] | null;
  /** Optional label lookup keyed by status slug. */
  statusLabels?: Readonly<Record<string, string>>;
  /** Optional header icon matching the entity. */
  icon?: IconName;
  /** Optional active period label or dataset subtitle. */
  subtitle?: string;
  /** Optional fallback note rendered when counts cannot be loaded. */
  unavailableNote?: string;
  /** Optional container class name. */
  className?: string;
};

type StatusVisual = {
  colorVar: string;
};

const DEFAULT_STATUS_LABELS: Readonly<Record<string, string>> = {
  active: "Active",
  pending: "Pending",
  provisioning: "Setting up",
  failed: "Setup failed",
  suspended: "Suspended",
  deprovisioning: "Removing",
  disabled: "Disabled",
  inactive: "Inactive",
  blocked: "Blocked",
  rejected: "Rejected",
  review_requested: "Review requested",
};

const STATUS_VISUALS: Readonly<Record<string, StatusVisual>> = {
  active: { colorVar: "var(--status-active, #2e7d5b)" },
  completed: { colorVar: "var(--status-active, #2e7d5b)" },
  pending: { colorVar: "var(--status-warning, #b7791f)" },
  partially_failed: { colorVar: "var(--status-warning, #b7791f)" },
  disabled: { colorVar: "var(--status-warning, #b7791f)" },
  inactive: { colorVar: "var(--status-warning, #b7791f)" },
  provisioning: { colorVar: "var(--status-info, #3b6ea5)" },
  queued: { colorVar: "var(--status-info, #3b6ea5)" },
  review_requested: { colorVar: "var(--status-info, #3b6ea5)" },
  suspended: { colorVar: "var(--status-suspended, #7c5c6b)" },
  blocked: { colorVar: "var(--status-suspended, #7c5c6b)" },
  failed: { colorVar: "var(--status-danger, #b84a48)" },
  rejected: { colorVar: "var(--status-danger, #b84a48)" },
  deprovisioning: { colorVar: "var(--status-neutral, #64748b)" },
};

const DYNAMIC_FALLBACK_COLORS: readonly string[] = [
  "var(--status-other, #6b5b95)",
  "var(--status-info, #3b6ea5)",
  "var(--status-neutral, #64748b)",
];

/**
 * Description: Format a backend status identifier into a readable UI label using overrides, standard mappings, or capitalized fallback text.
 * Input: Raw status slug and optional caller label map.
 * Output: Human-readable status name.
 * Use case: Dynamic handling of known and newly introduced entity statuses without code changes.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function resolveEntityStatusLabel(
  status: string,
  statusLabels?: Readonly<Record<string, string>>,
): string {
  if (statusLabels && Object.hasOwn(statusLabels, status)) {
    return statusLabels[status] ?? status;
  }
  if (Object.hasOwn(DEFAULT_STATUS_LABELS, status)) {
    return DEFAULT_STATUS_LABELS[status] ?? status;
  }
  const normalized = status.replace(/[_-]+/g, " ").trim();
  if (!normalized) return "Other";
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

/**
 * Description: Pick a subtle, consistent semantic color CSS variable for any entity status.
 * Input: Raw status slug and fallback index for previously unseen statuses.
 * Output: StatusVisual containing a CSS variable with safe light/dark fallback color.
 * Use case: Consistent cross-page colors for progress segments and status legend indicators.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function resolveStatusVisual(status: string, fallbackIndex: number): StatusVisual {
  if (Object.hasOwn(STATUS_VISUALS, status)) {
    return STATUS_VISUALS[status]!;
  }
  return {
    colorVar: DYNAMIC_FALLBACK_COLORS[fallbackIndex % DYNAMIC_FALLBACK_COLORS.length]!,
  };
}

/**
 * Description: Compute normalized proportional percentages for positive status counts safely (returns empty array when total is 0).
 * Input: List of ConsolidatedStatusItem entries and optional explicit total.
 * Output: Array of positive entries with sanitized count and formatted percentage string.
 * Use case: Segmented horizontal bar rendering without division-by-zero or NaN widths.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function computeStatusSegments(
  statuses: readonly ConsolidatedStatusItem[],
  total: number | null,
): Array<ConsolidatedStatusItem & { percent: number; percentText: string }> {
  const safeStatuses = statuses.map((item) => ({
    ...item,
    count: Math.max(0, Number.isFinite(item.count) ? item.count : 0),
  }));
  const positive = safeStatuses.filter((item) => item.count > 0);
  const summed   = positive.reduce((acc, item) => acc + item.count, 0);
  const denom    = total !== null && total > 0 ? total : summed;
  if (denom <= 0 || positive.length === 0) return [];

  return positive.map((item) => {
    const percent = Math.min(100, Math.max(0, (item.count / denom) * 100));
    return {
      ...item,
      percent,
      percentText: percent >= 10 ? percent.toFixed(0) : percent.toFixed(1),
    };
  });
}

/**
 * Description: Consolidated entity widget showing prominent total, dynamic status breakdown, and proportional segmented progress bar.
 * Input: ConsolidatedEntityWidgetProps with entity metadata, total count, and status counts.
 * Output: Responsive themed card component with accessible markup and zero clickable drilldowns.
 * Use case: Replacing repetitive per-status StatCards across the Platform Owner panel.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function ConsolidatedEntityWidget({
  title,
  totalLabel,
  total,
  statuses,
  statusLabels,
  subtitle,
  unavailableNote = "Couldn't load",
  className,
}: ConsolidatedEntityWidgetProps) {
  const statusList = statuses ?? [];
  const segments   = total === null ? [] : computeStatusSegments(statusList, total);

  let unknownColorIdx = 0;
  const enrichedStatuses = statusList.map((item) => {
    const label  = item.label ?? resolveEntityStatusLabel(item.status, statusLabels);
    const known  = Object.hasOwn(STATUS_VISUALS, item.status);
    const visual = resolveStatusVisual(item.status, known ? 0 : unknownColorIdx++);
    return { ...item, label, visual };
  });

  const visualByStatus = new Map(enrichedStatuses.map((item) => [item.status, item.visual]));
  const totalForPct    = total !== null && total > 0
    ? total
    : enrichedStatuses.reduce((sum, item) => sum + Math.max(0, item.count), 0);

  return (
    <div
      tabIndex={enrichedStatuses.length > 0 ? 0 : undefined}
      aria-label={`${title}: ${total === null ? unavailableNote : `${total.toLocaleString()} ${totalLabel}`}`}
      className={cn(
        "group/widget relative min-w-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring hover:z-30 focus-within:z-30",
        className,
      )}
      data-testid="consolidated-entity-widget"
    >
      <Card className="@container/card h-full justify-between gap-2.5 bg-gradient-to-t from-primary/5 to-card py-3.5 shadow-xs transition-colors group-hover/widget:border-line-strong dark:bg-card">
        <CardHeader className="items-center px-4">
          <CardTitle className="truncate text-sm font-medium text-fg">
            {title}
          </CardTitle>
          <CardDescription className="truncate text-xs">
            {totalLabel}
          </CardDescription>
          <CardAction className="self-center">
            <span className="text-2xl font-semibold tracking-tight tabular-nums text-fg @[220px]/card:text-3xl">
              {total === null ? "—" : total.toLocaleString()}
            </span>
          </CardAction>
        </CardHeader>

        <CardFooter className="flex-col items-start gap-1.5 px-4 text-xs">
          {/* Segmented proportional color bar (no inline status titles until hover) */}
          {segments.length > 0 ? (
            <div
              role="img"
              aria-label={`${title} status distribution: ${segments
                .map((seg) => `${resolveEntityStatusLabel(seg.status, statusLabels)} ${seg.count} (${seg.percentText}%)`)
                .join(", ")}`}
              data-testid="status-progress-bar"
              className="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-surface-2"
            >
              {segments.map((segment, index) => {
                const label  = segment.label ?? resolveEntityStatusLabel(segment.status, statusLabels);
                const visual = visualByStatus.get(segment.status) ?? resolveStatusVisual(segment.status, index);
                return (
                  <div
                    key={segment.status}
                    data-status-segment={segment.status}
                    data-percent={segment.percentText}
                    title={`${label}: ${segment.count.toLocaleString()} (${segment.percentText}%)`}
                    style={{
                      width: `${segment.percent}%`,
                      backgroundColor: visual.colorVar,
                    }}
                    className="h-full min-w-[4px] transition-[width] duration-200 first:rounded-l-full last:rounded-r-full"
                  />
                );
              })}
            </div>
          ) : (
            <div
              role="img"
              aria-label={`${title} status distribution: no records`}
              data-testid="status-progress-bar-empty"
              className="h-1.5 w-full rounded-full bg-surface-2"
            />
          )}

          {total === null || subtitle ? (
            <div className="flex w-full items-center justify-between gap-2 text-[11px] text-fg-subtle">
              {total === null ? <span>{unavailableNote}</span> : null}
              {subtitle ? <span className="truncate">{subtitle}</span> : null}
            </div>
          ) : null}
        </CardFooter>
      </Card>

      {/* Hover / focus status breakdown popover */}
      {enrichedStatuses.length > 0 ? (
        <div
          role="tooltip"
          className="pointer-events-none invisible absolute inset-x-0 top-full z-40 pt-1.5 opacity-0 transition-all duration-150 motion-reduce:transition-none group-hover/widget:pointer-events-auto group-hover/widget:visible group-hover/widget:opacity-100 group-focus-within/widget:pointer-events-auto group-focus-within/widget:visible group-focus-within/widget:opacity-100"
        >
          <div className="min-w-full rounded-xl border border-border bg-popover p-3.5 text-popover-foreground shadow-lg">
            <div className="mb-2 flex items-center justify-between gap-2 border-b border-border/70 pb-1.5">
              <span className="text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">
                {title} breakdown
              </span>
              <span className="text-xs font-semibold tabular-nums text-fg">
                {total === null ? "—" : total.toLocaleString()}
              </span>
            </div>
            <dl className="grid grid-cols-1 gap-1.5">
              {enrichedStatuses.map((item) => {
                const pct = totalForPct > 0 ? (Math.max(0, item.count) / totalForPct) * 100 : 0;
                const pctText = pct === 0 ? "0%" : pct >= 10 ? `${pct.toFixed(0)}%` : `${pct.toFixed(1)}%`;
                return (
                  <div
                    key={item.status}
                    className="flex min-w-0 items-center justify-between gap-3"
                    data-status-item={item.status}
                  >
                    <dt className="flex min-w-0 items-center gap-2 text-xs text-fg-muted">
                      <span
                        aria-hidden="true"
                        className="inline-block size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: item.visual.colorVar }}
                      />
                      <span className="truncate">{item.label}</span>
                    </dt>
                    <dd className="flex shrink-0 items-baseline gap-1.5 text-xs tabular-nums">
                      <span className="font-semibold text-fg">
                        {total === null ? "—" : item.count.toLocaleString()}
                      </span>
                      <span className="text-[11px] text-fg-subtle">{pctText}</span>
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        </div>
      ) : null}
    </div>
  );
}
