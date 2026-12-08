"use client";

import { useId, useState } from "react";
import {
  SAMPLE_MONTHLY_ACTIVITY,
  SAMPLE_PLATFORM_ACTIVITY_TREND,
  SAMPLE_STORAGE_TREND,
  SAMPLE_USER_ANALYTICS,
} from "../_data/sample-dashboard-data";

/**
 * Description: Render an interactive 7-day multi-series Line Chart for core tenant platform
 *   activity (Logins, File Operations, Config & Domain Updates) using a scalable SVG curve
 *   layer paired with crisp 12px HTML axes/markers so text never shrinks on mobile.
 * Input: None (uses deterministic SAMPLE_PLATFORM_ACTIVITY_TREND data).
 * Output: Accessible figure with interactive day selection, crosshair, floating value pill,
 *   and screen-reader summary.
 * Use case: PlatformActivityCard inside the Tenant Dashboard Bento Grid.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function ActivityTrendLineChart() {
  const gradId = useId();
  const [activeIndex, setActiveIndex] = useState<number>(SAMPLE_PLATFORM_ACTIVITY_TREND.length - 1);

  const maxVal = 600;
  const ticks  = [600, 400, 200, 0];

  const points = SAMPLE_PLATFORM_ACTIVITY_TREND.map((item, idx) => {
    const fileOps = item.fileUploads + item.fileDownloads;
    const xPct    = (idx / (SAMPLE_PLATFORM_ACTIVITY_TREND.length - 1)) * 100;
    const yFiles  = 100 - (fileOps / maxVal) * 100;
    const yLogins = 100 - (item.logins / maxVal) * 100;
    const yConfig = 100 - (item.configUpdates / maxVal) * 100;
    return { ...item, fileOps, xPct, yFiles, yLogins, yConfig };
  });

  const buildPath = (coords: { x: number; y: number }[]) =>
    coords.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(2)},${pt.y.toFixed(2)}`).join(" ");

  const filesPath  = buildPath(points.map((p) => ({ x: p.xPct, y: p.yFiles })));
  const loginsPath = buildPath(points.map((p) => ({ x: p.xPct, y: p.yLogins })));
  const configPath = buildPath(points.map((p) => ({ x: p.xPct, y: p.yConfig })));
  const filesAreaPath = `${filesPath} L100,100 L0,100 Z`;

  const selected       = points[activeIndex] ?? points[points.length - 1]!;
  const tooltipLeftPct = Math.min(72, Math.max(28, selected.xPct));

  return (
    <figure className="flex min-w-0 flex-col gap-3">
      {/* Legend + active day summary (uniform text-xs) */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-[var(--storage-images)]" aria-hidden="true" />
            File Ops ({selected.fileOps})
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-[var(--storage-videos)]" aria-hidden="true" />
            Logins ({selected.logins})
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-[var(--storage-documents)]" aria-hidden="true" />
            Updates ({selected.configUpdates})
          </span>
        </div>
        <span className="font-medium text-foreground tabular-nums">
          {selected.dateLabel}: {(selected.fileOps + selected.logins + selected.configUpdates).toLocaleString()} events
        </span>
      </div>

      {/* Responsive Chart Canvas: Y-axis HTML labels + SVG curves + circular HTML markers */}
      <div className="flex min-w-0 items-stretch gap-2 pt-2">
        <div className="flex shrink-0 flex-col justify-between pb-6 text-right text-xs text-muted-foreground tabular-nums select-none" aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick} className="leading-none">
              {tick}
            </span>
          ))}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="relative h-44 w-full min-w-0 sm:h-48">
            {/* Floating metric pill synced to selected day */}
            <div
              className="pointer-events-none absolute top-0 z-20 max-w-[calc(100%-0.5rem)] -translate-x-1/2 truncate rounded-lg border border-border bg-foreground px-2.5 py-1 text-xs font-medium text-background shadow-sm transition-[left] duration-150"
              style={{ left: `${tooltipLeftPct}%` }}
            >
              {selected.dateLabel}: {selected.fileOps} files · {selected.logins} logins
            </div>

            {/* Horizontal dashed gridlines */}
            <div className="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden="true">
              {ticks.map((tick, idx) => (
                <div
                  key={tick}
                  className={idx === ticks.length - 1 ? "border-b border-border" : "border-b border-dashed border-border/80"}
                />
              ))}
            </div>

            {/* Active vertical guide line */}
            <div
              className="pointer-events-none absolute inset-y-0 w-px border-l border-dashed border-muted-foreground/60 transition-[left] duration-150"
              style={{ left: `${selected.xPct}%` }}
              aria-hidden="true"
            />

            {/* Scalable SVG curves (vector-effect keeps stroke crisp at all aspect ratios) */}
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              role="img"
              aria-label="7-day tenant platform activity line chart comparing file operations, logins, and updates"
              className="block size-full overflow-visible"
            >
              <defs>
                <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--storage-images)" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="var(--storage-images)" stopOpacity="0.01" />
                </linearGradient>
              </defs>
              <path d={filesAreaPath} fill={`url(#${gradId})`} />
              <path
                d={filesPath}
                fill="none"
                stroke="var(--storage-images)"
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
              <path
                d={loginsPath}
                fill="none"
                stroke="var(--storage-videos)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
              <path
                d={configPath}
                fill="none"
                stroke="var(--storage-documents)"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>

            {/* Circular HTML point markers & hit zones */}
            {points.map((pt, idx) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={pt.dateLabel}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onFocus={() => setActiveIndex(idx)}
                  onClick={() => setActiveIndex(idx)}
                  aria-label={`${pt.dateLabel}: ${pt.fileOps} file operations, ${pt.logins} logins, ${pt.configUpdates} updates`}
                  aria-pressed={isActive}
                  style={{ left: `${pt.xPct}%` }}
                  className="group absolute inset-y-0 z-10 w-8 -translate-x-1/2 cursor-pointer focus-visible:outline-none"
                >
                  <span
                    className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--storage-images)] bg-card transition-transform ${
                      isActive ? "size-3 scale-110" : "size-2 group-hover:scale-125"
                    }`}
                    style={{ top: `${pt.yFiles}%` }}
                    aria-hidden="true"
                  />
                  <span
                    className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--storage-videos)] bg-card transition-transform ${
                      isActive ? "size-2.5 scale-110" : "size-2 group-hover:scale-125"
                    }`}
                    style={{ top: `${pt.yLogins}%` }}
                    aria-hidden="true"
                  />
                  <span
                    className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--storage-documents)] bg-card transition-transform ${
                      isActive ? "size-2.5 scale-110" : "size-1.5 group-hover:scale-125"
                    }`}
                    style={{ top: `${pt.yConfig}%` }}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>

          {/* Crisp 12px HTML X-axis date pills (never shrink on mobile) */}
          <div className="grid grid-cols-7 gap-1 text-center text-xs">
            {points.map((pt, idx) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={pt.dateLabel}
                  type="button"
                  onClick={() => setActiveIndex(idx)}
                  className={`truncate rounded-md px-1 py-1 text-xs transition-colors ${
                    isActive
                      ? "bg-foreground font-medium text-background"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {pt.dateLabel.replace("Dec ", "D")}
                  <span className="hidden sm:inline">{" "}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <figcaption className="sr-only">
        7-day platform activity trend showing daily logins, file uploads and downloads, and domain or configuration updates from Dec 02 to Dec 08.
      </figcaption>
    </figure>
  );
}

/**
 * Description: Render an interactive 7-month Area Chart for tenant storage growth over time
 *   with responsive HTML axes so labels remain 12px on all viewports.
 * Input: None (uses SAMPLE_STORAGE_TREND).
 * Output: Accessible area chart with dashed capacity line and month selector.
 * Use case: StorageTrendCard inside the Tenant Dashboard Bento Grid.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function StorageTrendAreaChart() {
  const areaGradId = useId();
  const [activeIdx, setActiveIdx] = useState<number>(SAMPLE_STORAGE_TREND.length - 1);

  const maxGb = 500;
  const ticks = [500, 250, 0];

  const pts = SAMPLE_STORAGE_TREND.map((item, idx) => {
    const xPct = (idx / (SAMPLE_STORAGE_TREND.length - 1)) * 100;
    const yPct = 100 - (item.usedGb / maxGb) * 100;
    return { ...item, xPct, yPct, pct: Math.round((item.usedGb / item.capacityGb) * 100) };
  });

  const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.xPct.toFixed(2)},${p.yPct.toFixed(2)}`).join(" ");
  const areaPath = `${linePath} L100,100 L0,100 Z`;
  const active   = pts[activeIdx] ?? pts[pts.length - 1]!;

  return (
    <figure className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground tabular-nums">
          {active.label}: {active.usedGb} GB ({active.pct}%)
        </span>
        <span className="text-muted-foreground tabular-nums">
          {active.filesCount.toLocaleString()} files
        </span>
      </div>

      <div className="flex min-w-0 items-stretch gap-2">
        <div className="flex shrink-0 flex-col justify-between pb-6 text-right text-xs text-muted-foreground tabular-nums select-none" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} className="leading-none">
              {t}G
            </span>
          ))}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="relative h-32 w-full min-w-0 sm:h-36">
            <div className="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden="true">
              {ticks.map((t, idx) => (
                <div
                  key={t}
                  className={idx === ticks.length - 1 ? "border-b border-border" : "border-b border-dashed border-border/80"}
                />
              ))}
            </div>

            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              role="img"
              aria-label="Storage usage over time area chart from June to December"
              className="block size-full overflow-visible"
            >
              <defs>
                <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--storage-videos)" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="var(--storage-videos)" stopOpacity="0.02" />
                </linearGradient>
              </defs>
              <path d={areaPath} fill={`url(#${areaGradId})`} />
              <path
                d={linePath}
                fill="none"
                stroke="var(--storage-videos)"
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>

            {pts.map((pt, idx) => {
              const isCurrent = idx === activeIdx;
              return (
                <button
                  key={pt.label}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onFocus={() => setActiveIdx(idx)}
                  onClick={() => setActiveIdx(idx)}
                  aria-label={`${pt.label}: ${pt.usedGb} GB used (${pt.pct}%)`}
                  aria-pressed={isCurrent}
                  style={{ left: `${pt.xPct}%` }}
                  className="group absolute inset-y-0 z-10 w-7 -translate-x-1/2 cursor-pointer focus-visible:outline-none"
                >
                  <span
                    className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--storage-videos)] bg-card transition-transform ${
                      isCurrent ? "size-3 scale-110" : "size-2 group-hover:scale-125"
                    }`}
                    style={{ top: `${pt.yPct}%` }}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-xs">
            {pts.map((pt, idx) => {
              const isCurrent = idx === activeIdx;
              return (
                <button
                  key={pt.label}
                  type="button"
                  onClick={() => setActiveIdx(idx)}
                  className={`truncate rounded-md py-0.5 text-xs transition-colors ${
                    isCurrent
                      ? "bg-foreground font-medium text-background"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {pt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <figcaption className="sr-only">
        Area chart showing isolated tenant storage usage increasing steadily from 190 GB in June to 325 GB out of 500 GB in December.
      </figcaption>
    </figure>
  );
}

/**
 * Description: Render an interactive SVG Donut Chart breaking down Active vs Inactive workspace users.
 * Input: None (uses SAMPLE_USER_ANALYTICS).
 * Output: Donut ring chart with hover state, center total readout, and accessible legend.
 * Use case: UserAnalyticsCard inside the Tenant Dashboard Bento Grid.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function UserDistributionDonutChart() {
  const [hovered, setHovered] = useState<"active" | "inactive" | null>(null);

  const size          = 136;
  const strokeWidth   = 16;
  const radius        = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const activeFrac    = SAMPLE_USER_ANALYTICS.activePercent / 100;
  const activeLen     = circumference * activeFrac;
  const inactiveLen   = circumference - activeLen;

  const centerValue =
    hovered === "active"
      ? SAMPLE_USER_ANALYTICS.activeUsers.toLocaleString()
      : hovered === "inactive"
        ? SAMPLE_USER_ANALYTICS.inactiveUsers.toLocaleString()
        : SAMPLE_USER_ANALYTICS.totalUsers.toLocaleString();

  const centerCaption =
    hovered === "active" ? "Active" : hovered === "inactive" ? "Inactive" : "Total Users";

  return (
    <figure className="flex min-w-0 flex-col items-center gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="relative flex shrink-0 items-center justify-center">
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          role="img"
          aria-label={`User status donut chart: ${SAMPLE_USER_ANALYTICS.activeUsers} active (${SAMPLE_USER_ANALYTICS.activePercent}%) and ${SAMPLE_USER_ANALYTICS.inactiveUsers} inactive (${SAMPLE_USER_ANALYTICS.inactivePercent}%)`}
          className="-rotate-90"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--surface-2)"
            strokeWidth={strokeWidth}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--storage-images)"
            strokeWidth={hovered === "active" ? strokeWidth + 2 : strokeWidth}
            strokeDasharray={`${activeLen} ${circumference}`}
            strokeLinecap="round"
            className="cursor-pointer transition-all duration-150"
            onMouseEnter={() => setHovered("active")}
            onMouseLeave={() => setHovered(null)}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--storage-documents)"
            strokeWidth={hovered === "inactive" ? strokeWidth + 2 : strokeWidth}
            strokeDasharray={`${inactiveLen} ${circumference}`}
            strokeDashoffset={-activeLen}
            strokeLinecap="round"
            className="cursor-pointer transition-all duration-150"
            onMouseEnter={() => setHovered("inactive")}
            onMouseLeave={() => setHovered(null)}
          />
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-xl font-bold tracking-tight text-foreground tabular-nums">
            {centerValue}
          </span>
          <span className="text-xs font-medium text-muted-foreground">{centerCaption}</span>
        </div>
      </div>

      <div className="flex w-full min-w-0 flex-1 flex-col gap-2">
        <button
          type="button"
          onMouseEnter={() => setHovered("active")}
          onMouseLeave={() => setHovered(null)}
          onFocus={() => setHovered("active")}
          onBlur={() => setHovered(null)}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/60"
        >
          <span className="inline-flex items-center gap-2 font-medium text-foreground">
            <span className="size-2.5 shrink-0 rounded-full bg-[var(--storage-images)]" aria-hidden="true" />
            Active users
          </span>
          <span className="font-semibold text-foreground tabular-nums">
            {SAMPLE_USER_ANALYTICS.activeUsers.toLocaleString()}{" "}
            <span className="font-normal text-muted-foreground">({SAMPLE_USER_ANALYTICS.activePercent}%)</span>
          </span>
        </button>

        <button
          type="button"
          onMouseEnter={() => setHovered("inactive")}
          onMouseLeave={() => setHovered(null)}
          onFocus={() => setHovered("inactive")}
          onBlur={() => setHovered(null)}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/60"
        >
          <span className="inline-flex items-center gap-2 font-medium text-foreground">
            <span className="size-2.5 shrink-0 rounded-full bg-[var(--storage-documents)]" aria-hidden="true" />
            Inactive users
          </span>
          <span className="font-semibold text-foreground tabular-nums">
            {SAMPLE_USER_ANALYTICS.inactiveUsers.toLocaleString()}{" "}
            <span className="font-normal text-muted-foreground">({SAMPLE_USER_ANALYTICS.inactivePercent}%)</span>
          </span>
        </button>

        <div className="flex items-center justify-between px-1 text-xs text-muted-foreground tabular-nums">
          <span>New this month</span>
          <span className="font-semibold text-foreground">+{SAMPLE_USER_ANALYTICS.newUsers} users</span>
        </div>
      </div>

      <figcaption className="sr-only">
        User distribution showing 1,092 active users and 156 inactive users out of 1,248 total users.
      </figcaption>
    </figure>
  );
}

/**
 * Description: Render an interactive 6-month Bar Chart summarizing monthly platform events.
 * Input: None (uses deterministic SAMPLE_MONTHLY_ACTIVITY).
 * Output: Accessible stacked bar chart with active month breakdown readout and crisp 12px labels.
 * Use case: MonthlyActivityCard inside the Tenant Dashboard Bento Grid.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function MonthlyActivityBarChart() {
  const [selectedIdx, setSelectedIdx] = useState<number>(SAMPLE_MONTHLY_ACTIVITY.length - 1);
  const maxEvents = 16000;
  const active    = SAMPLE_MONTHLY_ACTIVITY[selectedIdx] ?? SAMPLE_MONTHLY_ACTIVITY[SAMPLE_MONTHLY_ACTIVITY.length - 1]!;

  return (
    <figure className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground tabular-nums">
          {active.month}: {active.totalEvents.toLocaleString()} events
        </span>
        <span className="text-muted-foreground tabular-nums">
          {active.logins.toLocaleString()} logins · {active.fileOperations.toLocaleString()} files
        </span>
      </div>

      <div
        className="grid h-36 min-w-0 grid-cols-6 items-end gap-2 rounded-xl border border-border/70 bg-muted/25 px-3 pt-4 pb-2.5"
        role="group"
        aria-label="Monthly platform activity bar chart"
      >
        {SAMPLE_MONTHLY_ACTIVITY.map((bar, idx) => {
          const totalPct  = Math.round((bar.totalEvents / maxEvents) * 100);
          const loginPct  = Math.round((bar.logins / bar.totalEvents) * 100);
          const filePct   = Math.round((bar.fileOperations / bar.totalEvents) * 100);
          const isCurrent = idx === selectedIdx;

          return (
            <button
              key={bar.month}
              type="button"
              onMouseEnter={() => setSelectedIdx(idx)}
              onFocus={() => setSelectedIdx(idx)}
              onClick={() => setSelectedIdx(idx)}
              aria-label={`${bar.month}: ${bar.totalEvents.toLocaleString()} total events`}
              aria-pressed={isCurrent}
              className="group flex h-full flex-col items-center justify-end gap-1.5 focus-visible:outline-none"
            >
              <div
                className={`flex w-full max-w-8 flex-col-reverse overflow-hidden rounded-md transition-opacity ${
                  isCurrent ? "ring-2 ring-foreground/20 ring-offset-1 ring-offset-card" : "opacity-80 group-hover:opacity-100"
                }`}
                style={{ height: `${Math.max(12, totalPct)}%` }}
              >
                <div className="w-full bg-[var(--storage-images)]" style={{ height: `${loginPct}%` }} />
                <div className="w-full bg-[var(--storage-videos)]" style={{ height: `${filePct}%` }} />
                <div className="w-full flex-1 bg-[var(--storage-audio)]" />
              </div>
              <span
                className={`text-xs tabular-nums ${
                  isCurrent ? "font-semibold text-foreground" : "text-muted-foreground"
                }`}
              >
                {bar.month}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs bg-[var(--storage-images)]" aria-hidden="true" />
          Logins
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs bg-[var(--storage-videos)]" aria-hidden="true" />
          File Ops
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs bg-[var(--storage-audio)]" aria-hidden="true" />
          Updates
        </span>
      </div>

      <figcaption className="sr-only">
        Monthly platform activity bar chart from July to December rising from 9,240 to 14,340 total events.
      </figcaption>
    </figure>
  );
}
