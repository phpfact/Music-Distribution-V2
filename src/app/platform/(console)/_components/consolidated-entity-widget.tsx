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
import { Card } from "@/components/ui/card";
import { Icon, type IconName } from "./icons";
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
  icon,
  subtitle,
  unavailableNote = "Couldn't load",
  className,
}: ConsolidatedEntityWidgetProps) {
  const statusList  = statuses ?? [];
  const segments    = total === null ? [] : computeStatusSegments(statusList, total);
  const statusCount = statusList.length;
  const gridColumns =
    statusCount <= 2
      ? "grid-cols-2"
      : statusCount === 4
        ? "grid-cols-2 sm:grid-cols-4"
        : "grid-cols-2 sm:grid-cols-3";

  let unknownColorIdx = 0;
  const enrichedStatuses = statusList.map((item) => {
    const label  = item.label ?? resolveEntityStatusLabel(item.status, statusLabels);
    const known  = Object.hasOwn(STATUS_VISUALS, item.status);
    const visual = resolveStatusVisual(item.status, known ? 0 : unknownColorIdx++);
    return { ...item, label, visual };
  });

  const visualByStatus = new Map(enrichedStatuses.map((item) => [item.status, item.visual]));

  return (
    <Card
      className={cn(
        "border-line bg-surface p-5 shadow-[var(--card-shadow)]",
        className,
      )}
      data-testid="consolidated-entity-widget"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            {icon ? (
              <span
                data-slot="stat-card-icon"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface-2 text-fg-muted"
              >
                <Icon name={icon} className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            ) : null}
            <h3 className="text-xs font-medium tracking-wider text-fg-subtle uppercase">
              {title}
            </h3>
          </div>

          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 pt-0.5">
            <p className="text-3xl font-semibold tracking-tight tabular-nums text-fg">
              {total === null ? "—" : total.toLocaleString()}
            </p>
            <span className="text-xs font-medium text-fg-muted">{totalLabel}</span>
          </div>
        </div>

        {total === null ? (
          <span className="text-xs text-fg-subtle">{unavailableNote}</span>
        ) : subtitle ? (
          <span className="rounded-sm bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-fg-muted">
            {subtitle}
          </span>
        ) : null}
      </div>

      {/* Horizontal segmented progress bar: proportional non-zero slices with small consistent gaps */}
      <div className="mt-4">
        {segments.length > 0 ? (
          <div
            role="img"
            aria-label={`${title} status distribution: ${segments
              .map((seg) => `${resolveEntityStatusLabel(seg.status, statusLabels)} ${seg.count} (${seg.percentText}%)`)
              .join(", ")}`}
            data-testid="status-progress-bar"
            className="flex h-2.5 w-full items-stretch gap-1 overflow-hidden rounded-full bg-surface-2 p-0.5"
          >
            {segments.map((segment, index) => {
              const label  = segment.label ?? resolveEntityStatusLabel(segment.status, statusLabels);
              const visual = visualByStatus.get(segment.status) ?? resolveStatusVisual(segment.status, index);
              return (
                <span
                  key={segment.status}
                  data-status-segment={segment.status}
                  data-percent={segment.percentText}
                  title={`${label}: ${segment.count.toLocaleString()} (${segment.percentText}%)`}
                  style={{
                    flexGrow: segment.count,
                    flexShrink: 1,
                    flexBasis: 0,
                    backgroundColor: visual.colorVar,
                  }}
                  className="h-full min-w-[3px] rounded-full transition-[flex-grow] duration-200"
                />
              );
            })}
          </div>
        ) : (
          <div
            role="img"
            aria-label={`${title} status distribution: no records`}
            data-testid="status-progress-bar-empty"
            className="h-2.5 w-full rounded-full bg-surface-2"
          />
        )}
      </div>

      {/* Status-wise breakdown */}
      {enrichedStatuses.length > 0 ? (
        <dl className={cn("mt-4 grid gap-x-4 gap-y-3 border-t border-line pt-3.5", gridColumns)}>
          {enrichedStatuses.map((item) => (
            <div key={item.status} className="min-w-0 space-y-0.5" data-status-item={item.status}>
              <dt className="flex items-center gap-1.5 text-xs text-fg-muted">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: item.visual.colorVar }}
                />
                <span className="truncate">{item.label}</span>
              </dt>
              <dd className="text-base font-semibold tabular-nums text-fg">
                {total === null ? "—" : item.count.toLocaleString()}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </Card>
  );
}
