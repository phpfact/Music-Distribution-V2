"use client";

import { useId, useState } from "react";
import {
  SAMPLE_MONTHLY_ACTIVITY,
  SAMPLE_PLATFORM_ACTIVITY_TREND,
  SAMPLE_STORAGE_TREND,
  SAMPLE_USER_ANALYTICS,
} from "../_data/sample-dashboard-data";

/**
 * Description: Render an interactive 7-day multi-series SVG Line Chart for core tenant platform
 *   activity (Logins, File Operations, Config & Domain Updates).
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

  const width   = 640;
  const height  = 244;
  const padL    = 42;
  const padR    = 26;
  const padT    = 36;
  const padB    = 30;
  const plotW   = width - padL - padR;
  const plotH   = height - padT - padB;
  const maxVal  = 600;
  const ticks   = [0, 150, 300, 450, 600];

  const points = SAMPLE_PLATFORM_ACTIVITY_TREND.map((item, idx) => {
    const fileOps = item.fileUploads + item.fileDownloads;
    const x = padL + (idx / (SAMPLE_PLATFORM_ACTIVITY_TREND.length - 1)) * plotW;
    const yLogins = padT + plotH - (item.logins / maxVal) * plotH;
    const yFiles  = padT + plotH - (fileOps / maxVal) * plotH;
    const yConfig = padT + plotH - (item.configUpdates / maxVal) * plotH;
    return { ...item, fileOps, x, yLogins, yFiles, yConfig };
  });

  const buildPath = (coords: { x: number; y: number }[]) =>
    coords.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");

  const filesPath  = buildPath(points.map((p) => ({ x: p.x, y: p.yFiles })));
  const loginsPath = buildPath(points.map((p) => ({ x: p.x, y: p.yLogins })));
  const configPath = buildPath(points.map((p) => ({ x: p.x, y: p.yConfig })));

  const firstX = points[0]?.x ?? padL;
  const lastX  = points[points.length - 1]?.x ?? width - padR;
  const baseY  = padT + plotH;
  const filesAreaPath = `${filesPath} L${lastX.toFixed(1)},${baseY} L${firstX.toFixed(1)},${baseY} Z`;

  const selected = points[activeIndex] ?? points[points.length - 1]!;
  // Keep callout pill safely inside horizontal plot bounds even on narrow viewports.
  const tooltipLeftPct = Math.min(72, Math.max(28, (selected.x / width) * 100));

  return (
    <figure className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-[var(--storage-images)]" aria-hidden="true" />
            File Ops ({selected.fileOps})
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-[var(--storage-videos)]" aria-hidden="true" />
            Logins ({selected.logins})
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-[var(--storage-documents)]" aria-hidden="true" />
            Config &amp; Domains ({selected.configUpdates})
          </span>
        </div>
        <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
          {selected.dateLabel}: {(selected.fileOps + selected.logins + selected.configUpdates).toLocaleString()} events
        </span>
      </div>

      <div className="relative w-full min-w-0 overflow-hidden">
        {/* Floating metric pill synced to active day */}
        <div
          className="pointer-events-none absolute top-0.5 z-10 max-w-[calc(100%-1rem)] -translate-x-1/2 truncate rounded-lg border border-border bg-foreground px-2.5 py-1 text-[11px] font-medium text-background shadow-sm transition-[left] duration-150"
          style={{ left: `${tooltipLeftPct}%` }}
        >
          {selected.dateLabel}: {selected.fileOps} file ops · {selected.logins} logins
        </div>

        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="7-day tenant platform activity line chart comparing file operations, logins, and configuration updates"
          className="block h-auto w-full"
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--storage-images)" stopOpacity="0.18" />
              <stop offset="100%" stopColor="var(--storage-images)" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Horizontal gridlines and Y labels */}
          {ticks.map((tick) => {
            const y = padT + plotH - (tick / maxVal) * plotH;
            return (
              <g key={tick}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray={tick === 0 ? undefined : "3 4"}
                  strokeWidth="1"
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="var(--fg-subtle)"
                  fontSize="10"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {/* Soft wash under primary File Operations series */}
          <path d={filesAreaPath} fill={`url(#${gradId})`} />

          {/* Vertical guide line at selected day */}
          <line
            x1={selected.x}
            y1={padT}
            x2={selected.x}
            y2={baseY}
            stroke="var(--fg-subtle)"
            strokeDasharray="3 3"
            strokeWidth="1"
            opacity="0.6"
          />

          {/* Series lines */}
          <path d={filesPath} fill="none" stroke="var(--storage-images)" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
          <path d={loginsPath} fill="none" stroke="var(--storage-videos)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <path d={configPath} fill="none" stroke="var(--storage-documents)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />

          {/* Interactive hit targets and active dots per day */}
          {points.map((pt, idx) => {
            const isActive = idx === activeIndex;
            return (
              <g key={pt.dateLabel}>
                <circle
                  cx={pt.x}
                  cy={pt.yFiles}
                  r={isActive ? 4.5 : 2.5}
                  fill="var(--card)"
                  stroke="var(--storage-images)"
                  strokeWidth={isActive ? 2.5 : 1.75}
                />
                <circle
                  cx={pt.x}
                  cy={pt.yLogins}
                  r={isActive ? 4 : 2.25}
                  fill="var(--card)"
                  stroke="var(--storage-videos)"
                  strokeWidth={isActive ? 2.25 : 1.5}
                />
                <circle
                  cx={pt.x}
                  cy={pt.yConfig}
                  r={isActive ? 3.5 : 2}
                  fill="var(--card)"
                  stroke="var(--storage-documents)"
                  strokeWidth={isActive ? 2 : 1.5}
                />
                <text
                  x={pt.x}
                  y={height - 8}
                  textAnchor="middle"
                  fill={isActive ? "var(--fg)" : "var(--fg-subtle)"}
                  fontWeight={isActive ? 600 : 400}
                  fontSize="10"
                >
                  {pt.dateLabel}
                </text>
                {/* Invisible wider hit column for smooth pointer inspection */}
                <rect
                  x={pt.x - plotW / (points.length * 2)}
                  y={padT}
                  width={plotW / points.length}
                  height={plotH + 22}
                  fill="transparent"
                  className="cursor-pointer"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => setActiveIndex(idx)}
                />
              </g>
            );
          })}
        </svg>
      </div>

      {/* Accessible day selector pills for keyboard users */}
      <div className="flex flex-wrap items-center justify-between gap-1.5" role="group" aria-label="Select day in activity trend">
        {points.map((pt, idx) => (
          <button
            key={pt.dateLabel}
            type="button"
            onClick={() => setActiveIndex(idx)}
            onFocus={() => setActiveIndex(idx)}
            aria-pressed={idx === activeIndex}
            className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
              idx === activeIndex
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            {pt.dateLabel}
          </button>
        ))}
      </div>

      <figcaption className="sr-only">
        7-day platform activity trend showing daily logins, file uploads and downloads, and domain or configuration updates from Dec 02 to Dec 08.
      </figcaption>
    </figure>
  );
}

/**
 * Description: Render an interactive 7-month SVG Area Chart for tenant storage growth over time.
 * Input: Optional live capacity and used GB overrides; falls back to SAMPLE_STORAGE_TREND.
 * Output: Accessible SVG area chart with dashed capacity line and month selector.
 * Use case: StorageTrendCard inside the Tenant Dashboard Bento Grid.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function StorageTrendAreaChart() {
  const areaGradId = useId();
  const [activeIdx, setActiveIdx] = useState<number>(SAMPLE_STORAGE_TREND.length - 1);

  const width  = 420;
  const height = 165;
  const padL   = 40;
  const padR   = 18;
  const padT   = 16;
  const padB   = 26;
  const plotW  = width - padL - padR;
  const plotH  = height - padT - padB;
  const maxGb  = 500;

  const pts = SAMPLE_STORAGE_TREND.map((item, idx) => {
    const x = padL + (idx / (SAMPLE_STORAGE_TREND.length - 1)) * plotW;
    const y = padT + plotH - (item.usedGb / maxGb) * plotH;
    return { ...item, x, y, pct: Math.round((item.usedGb / item.capacityGb) * 100) };
  });

  const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const firstX   = pts[0]?.x ?? padL;
  const lastX    = pts[pts.length - 1]?.x ?? width - padR;
  const baseY    = padT + plotH;
  const areaPath = `${linePath} L${lastX.toFixed(1)},${baseY} L${firstX.toFixed(1)},${baseY} Z`;
  const active   = pts[activeIdx] ?? pts[pts.length - 1]!;

  return (
    <figure className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-foreground tabular-nums">
          {active.label}: {active.usedGb} GB ({active.pct}%)
        </span>
        <span className="text-muted-foreground tabular-nums">
          {active.filesCount.toLocaleString()} files
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Storage usage over time area chart from June to December"
        className="block h-auto w-full"
      >
        <defs>
          <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--storage-videos)" stopOpacity="0.26" />
            <stop offset="100%" stopColor="var(--storage-videos)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {[0, 250, 500].map((val) => {
          const y = padT + plotH - (val / maxGb) * plotH;
          return (
            <g key={val}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="var(--border)"
                strokeDasharray={val === 500 ? "4 4" : undefined}
                strokeWidth="1"
              />
              <text x={padL - 6} y={y + 3.5} textAnchor="end" fill="var(--fg-subtle)" fontSize="9.5">
                {val}G
              </text>
            </g>
          );
        })}

        <path d={areaPath} fill={`url(#${areaGradId})`} />
        <path d={linePath} fill="none" stroke="var(--storage-videos)" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />

        {pts.map((pt, idx) => {
          const isCurrent = idx === activeIdx;
          return (
            <g key={pt.label}>
              <circle
                cx={pt.x}
                cy={pt.y}
                r={isCurrent ? 4.5 : 2.5}
                fill="var(--card)"
                stroke="var(--storage-videos)"
                strokeWidth={isCurrent ? 2.5 : 1.75}
              />
              <text
                x={pt.x}
                y={height - 6}
                textAnchor="middle"
                fill={isCurrent ? "var(--fg)" : "var(--fg-subtle)"}
                fontWeight={isCurrent ? 600 : 400}
                fontSize="10"
              >
                {pt.label}
              </text>
              <rect
                x={pt.x - plotW / (pts.length * 2)}
                y={padT}
                width={plotW / pts.length}
                height={plotH + 20}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => setActiveIdx(idx)}
              />
            </g>
          );
        })}
      </svg>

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

  const size          = 148;
  const strokeWidth   = 18;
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
    <figure className="flex min-w-0 flex-col items-center gap-4 @[340px]/users:flex-row @[340px]/users:items-center @[340px]/users:justify-between">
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
          <span className="text-[11px] font-medium text-muted-foreground">{centerCaption}</span>
        </div>
      </div>

      <div className="flex w-full min-w-0 flex-1 flex-col gap-2.5">
        <button
          type="button"
          onMouseEnter={() => setHovered("active")}
          onMouseLeave={() => setHovered(null)}
          onFocus={() => setHovered("active")}
          onBlur={() => setHovered(null)}
          className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-left transition-colors hover:bg-muted/60"
        >
          <span className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
            <span className="size-2.5 rounded-full bg-[var(--storage-images)]" aria-hidden="true" />
            Active users
          </span>
          <span className="text-xs font-semibold text-foreground tabular-nums">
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
          className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-left transition-colors hover:bg-muted/60"
        >
          <span className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
            <span className="size-2.5 rounded-full bg-[var(--storage-documents)]" aria-hidden="true" />
            Inactive users
          </span>
          <span className="text-xs font-semibold text-foreground tabular-nums">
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
 * Output: Accessible stacked/grouped bar chart with active month breakdown readout.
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
    <figure className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground tabular-nums">
          {active.month}: {active.totalEvents.toLocaleString()} events
        </span>
        <span className="text-muted-foreground tabular-nums">
          {active.logins.toLocaleString()} logins · {active.fileOperations.toLocaleString()} files
        </span>
      </div>

      <div
        className="grid h-36 min-w-0 grid-cols-6 items-end gap-1.5 rounded-xl border border-border/70 bg-muted/25 px-2 pt-4 pb-2.5 sm:gap-2.5 sm:px-3"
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
                className={`text-[11px] tabular-nums ${
                  isCurrent ? "font-semibold text-foreground" : "text-muted-foreground"
                }`}
              >
                {bar.month}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-xs bg-[var(--storage-images)]" aria-hidden="true" />
          Logins
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-xs bg-[var(--storage-videos)]" aria-hidden="true" />
          File Ops
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-xs bg-[var(--storage-audio)]" aria-hidden="true" />
          Updates
        </span>
      </div>

      <figcaption className="sr-only">
        Monthly platform activity bar chart from July to December rising from 9,240 to 14,340 total events.
      </figcaption>
    </figure>
  );
}
