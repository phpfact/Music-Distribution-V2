"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Clock, Database, Sparkles } from "lucide-react";
import { CountDetails, EmptyState, Notice, Spinner } from "@/components/shared";
import { formatRegistrationDate } from "@/components/registrations/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  buildTenantStorageFileTypeBreakdown,
  computeStoragePercentage,
  formatReadableBytes,
  formatStorageGigabytes,
  STORAGE_SOURCE_LABELS,
  toNonNegativeBigInt,
  type TenantPanelStorageObjectSummary,
  type TenantStorageAnalyticsSnapshot,
  type TenantWidgetObjectFilter,
} from "@/lib/storage/analytics-rules";
import { loadTenantStorageObjectsAction } from "../../actions";
import { TENANT_SUBSCRIPTION_PATH } from "../../navigation";

type TenantStorageRecordsProps = {
  filter: TenantWidgetObjectFilter;
  emptyTitle: string;
  emptyDescription: string;
};

/**
 * Description: Load and render the signed-in tenant's own stored objects for a CountDetails popup.
 * Input: Category/all filter and empty-state copy (tenant ID is resolved on the server from session).
 * Output: Spinner, error notice, empty state, or scrollable table of tracked objects.
 * Use case: Count Transparency dialogs inside TenantStorageWidget.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
function TenantStorageRecords({
  filter,
  emptyTitle,
  emptyDescription,
}: TenantStorageRecordsProps) {
  const [objects, setObjects] = useState<TenantPanelStorageObjectSummary[] | null>(null);
  const [error, setError]     = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    loadTenantStorageObjectsAction(filter)
      .then((res) => {
        if (!active) return;
        if (!res.ok) {
          setError(res.error);
          return;
        }
        setObjects(res.objects);
      })
      .catch(() => {
        if (active) setError("Could not load file records right now.");
      });
    return () => {
      active = false;
    };
  }, [filter]);

  if (error) return <Notice variant="error">{error}</Notice>;
  if (objects === null) {
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Spinner size="sm" />
        <span>Loading stored file records…</span>
      </div>
    );
  }
  if (objects.length === 0) {
    return (
      <EmptyState
        size="sm"
        icon="hard-drive"
        title={emptyTitle}
        description={emptyDescription}
      />
    );
  }

  return (
    <div className="max-h-80 overflow-auto rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>File</TableHead>
            <TableHead>Source</TableHead>
            <TableHead className="text-right">Size</TableHead>
            <TableHead className="text-right">Stored</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {objects.map((item) => (
            <TableRow key={item.id}>
              <TableCell className="max-w-[16rem]">
                <p className="truncate font-medium text-foreground">
                  {item.originalFilename || item.storageKey.split("/").pop() || item.storageKey}
                </p>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {item.storageKey}
                </p>
              </TableCell>
              <TableCell className="text-xs text-muted-foreground">
                {STORAGE_SOURCE_LABELS[item.source]}
              </TableCell>
              <TableCell className="text-right text-xs tabular-nums">
                <div className="font-medium text-foreground">
                  {formatReadableBytes(item.sizeBytes)}
                </div>
                <div className="text-muted-foreground">
                  {formatStorageGigabytes(item.sizeBytes)}
                </div>
              </TableCell>
              <TableCell className="text-right text-xs whitespace-nowrap text-muted-foreground">
                {formatRegistrationDate(item.createdAt)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * Description: Render an isometric cloud-vault and category-disc vector illustration that adapts
 *   to Light Mode, Dark Mode, and custom appearance themes using CSS custom properties.
 * Input: None.
 * Output: Decorative aria-hidden SVG graphic.
 * Use case: Hero panel of TenantStorageWidget.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
function IsolatedVaultIllustration() {
  return (
    <svg
      viewBox="0 0 240 164"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="h-auto w-44 shrink-0 select-none sm:w-48"
    >
      {/* Isometric base platform */}
      <path
        d="M18 108 L112 58 L224 114 L130 160 Z"
        fill="var(--surface)"
        stroke="var(--border)"
        strokeWidth="1.5"
      />
      <path
        d="M18 108 L130 160 L130 153 L18 101 Z"
        fill="var(--surface-2)"
        stroke="var(--border)"
        strokeWidth="1.2"
      />

      {/* Cloud storage vault body */}
      <path
        d="M72 34 L112 16 L152 34 L112 52 Z"
        fill="var(--surface-2)"
        stroke="var(--fg-subtle)"
        strokeWidth="1.4"
      />
      <path
        d="M72 34 L112 52 L112 96 L72 78 Z"
        fill="var(--surface)"
        stroke="var(--fg-subtle)"
        strokeWidth="1.4"
      />
      <path
        d="M112 52 L152 34 L152 78 L112 96 Z"
        fill="var(--surface-2)"
        stroke="var(--fg-subtle)"
        strokeWidth="1.4"
      />

      {/* Cloud crest on top of the vault */}
      <path
        d="M101 30 C98 30 96 28 96 25.5 C96 23.2 97.7 21.3 100 21 C101 18.2 103.8 16.5 107 16.5 C110.6 16.5 113.5 18.8 114.2 22 C116.3 22.3 118 24 118 26.2 C118 28.4 116.2 30 113.8 30 Z"
        fill="var(--surface)"
        stroke="var(--fg-muted)"
        strokeWidth="1.3"
      />

      {/* Vault status slats */}
      <line x1="80" y1="50" x2="96" y2="57" stroke="var(--fg-subtle)" strokeWidth="2" strokeLinecap="round" />
      <line x1="80" y1="59" x2="96" y2="66" stroke="var(--fg-subtle)" strokeWidth="2" strokeLinecap="round" />
      <line x1="80" y1="68" x2="96" y2="75" stroke="var(--fg-subtle)" strokeWidth="2" strokeLinecap="round" />

      {/* Open vault door */}
      <path
        d="M152 36 L176 47 L176 89 L152 78 Z"
        fill="var(--surface)"
        stroke="var(--fg-muted)"
        strokeWidth="1.3"
      />
      <circle cx="164" cy="63" r="6" stroke="var(--fg-subtle)" strokeWidth="1.2" fill="var(--surface-2)" />

      {/* Dotted allocation routes from vault to category stacks */}
      <path
        d="M122 80 C128 96 112 108 102 118"
        stroke="var(--storage-images)"
        strokeWidth="1.5"
        strokeDasharray="3 3"
      />
      <path
        d="M130 78 C142 92 134 108 134 124"
        stroke="var(--storage-videos)"
        strokeWidth="1.5"
        strokeDasharray="3 3"
      />
      <path
        d="M138 74 C156 86 160 100 164 114"
        stroke="var(--storage-audio)"
        strokeWidth="1.5"
        strokeDasharray="3 3"
      />
      <path
        d="M144 70 C172 78 184 90 194 102"
        stroke="var(--storage-documents)"
        strokeWidth="1.5"
        strokeDasharray="3 3"
      />

      {/* Category disc stacks: Images, Videos, Audio, Documents/Other */}
      {[
        { cx: 100, cy: 128, color: "var(--storage-images)" },
        { cx: 132, cy: 132, color: "var(--storage-videos)" },
        { cx: 164, cy: 122, color: "var(--storage-audio)" },
        { cx: 194, cy: 108, color: "var(--storage-other)" },
      ].map((stack) => (
        <g key={`${stack.cx}-${stack.cy}`}>
          <ellipse cx={stack.cx} cy={stack.cy + 8} rx="11" ry="4.5" fill="var(--surface-2)" stroke="var(--border)" strokeWidth="1.1" />
          <ellipse cx={stack.cx} cy={stack.cy + 4} rx="11" ry="4.5" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.1" />
          <ellipse cx={stack.cx} cy={stack.cy} rx="11" ry="4.5" fill="var(--surface)" stroke={stack.color} strokeWidth="1.7" />
        </g>
      ))}
    </svg>
  );
}

/**
 * Description: Format a percentage concisely for category breakdown rows without hiding tiny non-zero shares.
 * Input: Numeric percentage between 0 and 100.
 * Output: Formatted string such as "0%", "0.4%", or "37%".
 * Use case: TenantStorageWidget category breakdown rows.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
function formatCategoryPercent(pct: number): string {
  if (pct <= 0) return "0%";
  if (pct < 1) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

type TenantStorageWidgetProps = {
  analytics: TenantStorageAnalyticsSnapshot;
  hasReadyBucket: boolean;
  headingId: string;
};

/**
 * Description: Render the Tenant Dashboard Bento Storage Allocation widget showing allocated quota,
 *   total used space, remaining available space, multi-segment usage bar, and 5-category breakdown
 *   (Images, Videos, Audio, Documents, Other) with CountDetails popups.
 * Input: Pre-aggregated TenantStorageAnalyticsSnapshot for the signed-in tenant, ready-bucket boolean,
 *   and section heading DOM ID.
 * Output: Responsive, theme-aware Bento Card widget.
 * Use case: `/tenant/dashboard` (gated by `tenant.subscription.view`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function TenantStorageWidget({
  analytics,
  hasReadyBucket,
  headingId,
}: TenantStorageWidgetProps) {
  const segmentedLabelId = useId();
  const rows             = buildTenantStorageFileTypeBreakdown(analytics);
  const totalUsedBytes   = toNonNegativeBigInt(analytics.totalUsedBytes);
  const allocatedBytes   = analytics.allocatedBytes !== null ? toNonNegativeBigInt(analytics.allocatedBytes) : null;
  const availableBytes   = analytics.availableBytes !== null ? toNonNegativeBigInt(analytics.availableBytes) : null;

  // Step 1: format primary allocation pill and hero summary labels.
  const allocatedLabel = analytics.isUnlimited
    ? "Unlimited"
    : analytics.allocatedGb !== null
      ? `${analytics.allocatedGb} GB`
      : "No active plan";

  const allocatedPill = analytics.isUnlimited
    ? "Allocated: Unlimited"
    : analytics.allocatedGb !== null
      ? `Allocated: ${analytics.allocatedGb} GB`
      : "No active plan";

  const availablePercent =
    !analytics.isUnlimited && allocatedBytes !== null && availableBytes !== null
      ? computeStoragePercentage(availableBytes, allocatedBytes)
      : null;

  // Step 2: compute segmented bar denominator (against allocated quota, or totalUsed when unlimited/over-limit).
  const barDenominator =
    !analytics.isUnlimited && allocatedBytes !== null && !analytics.overLimit && allocatedBytes > 0n
      ? allocatedBytes
      : totalUsedBytes > 0n
        ? totalUsedBytes
        : null;

  const segments = rows
    .map((row) => {
      const rowBytes = toNonNegativeBigInt(row.usedBytes);
      if (rowBytes === 0n || barDenominator === null) {
        return { key: row.key, label: row.label, colorVar: row.colorVar, widthPct: 0 };
      }
      const pct = computeStoragePercentage(rowBytes, barDenominator) ?? 0;
      return {
        key: row.key,
        label: row.label,
        colorVar: row.colorVar,
        widthPct: Math.min(100, Math.max(0, pct)),
      };
    })
    .filter((segment) => segment.widthPct > 0);

  return (
    <Card className="@container/storage flex h-full min-w-0 flex-col justify-between overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/80 bg-muted/40 text-foreground">
            <Database className="size-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <CardTitle>
              <h2 id={headingId} className="text-base font-semibold tracking-tight">
                Tenant storage allocation
              </h2>
            </CardTitle>
            <CardDescription className="truncate">
              Usage across your isolated MinIO bucket workspace
            </CardDescription>
          </div>
        </div>
        <Badge variant="outline" className="shrink-0 gap-1.5 px-2.5 py-1 text-xs font-medium">
          <Clock className="size-3.5 text-muted-foreground" aria-hidden="true" />
          {allocatedPill}
        </Badge>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-4 pt-4">
        {!hasReadyBucket ? (
          <Notice variant="warning" title="Storage bucket pending">
            Your isolated MinIO bucket is not provisioned yet. Uploaded files will be tracked once the bucket is ready.
          </Notice>
        ) : null}

        {analytics.overLimit ? (
          <Notice variant="error" title="Storage allocation exceeded">
            <span>
              Using {formatReadableBytes(analytics.totalUsedBytes)} against {allocatedLabel}. New uploads are blocked until you free space or{" "}
              <Link href={TENANT_SUBSCRIPTION_PATH} className="font-medium underline underline-offset-4">
                upgrade your plan
              </Link>
              .
            </span>
          </Notice>
        ) : null}

        {/* Hero bento panel: Total Used, segmented progress bar, Remaining space, and illustration */}
        <div className="grid gap-4 rounded-xl border border-border/80 bg-muted/35 p-4 sm:p-5 @[520px]/storage:grid-cols-[minmax(0,1fr)_auto] @[520px]/storage:items-center">
          <div className="flex min-w-0 flex-col gap-2.5">
            <span className="text-xs font-medium text-muted-foreground">Total storage used</span>

            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <CountDetails
                label={`Total storage used: ${formatReadableBytes(analytics.totalUsedBytes)}. Inspect stored files.`}
                title="Total Storage Used"
                description="All committed files currently counted against your workspace storage allocation."
                calculation={
                  <div className="space-y-1">
                    <p>
                      Images ({formatReadableBytes(rows[0]?.usedBytes ?? "0")}) + Videos ({formatReadableBytes(rows[1]?.usedBytes ?? "0")}) + Audio ({formatReadableBytes(rows[2]?.usedBytes ?? "0")}) + Documents ({formatReadableBytes(rows[3]?.usedBytes ?? "0")}) + Other ({formatReadableBytes(rows[4]?.usedBytes ?? "0")}) ={" "}
                      <strong>{formatReadableBytes(analytics.totalUsedBytes)}</strong> ({formatStorageGigabytes(analytics.totalUsedBytes)}).
                    </p>
                    {!analytics.isUnlimited && analytics.allocatedBytes !== null ? (
                      <p>
                        Allocated: {allocatedLabel} · Remaining: {formatReadableBytes(analytics.availableBytes ?? "0")}.
                      </p>
                    ) : null}
                  </div>
                }
                records={
                  <TenantStorageRecords
                    filter="all"
                    emptyTitle="No stored files yet"
                    emptyDescription="Images, videos, audio tracks, documents, and other files stored in your workspace bucket will appear here."
                  />
                }
                className="text-3xl font-bold tracking-tight text-foreground tabular-nums sm:text-4xl"
              >
                {formatReadableBytes(analytics.totalUsedBytes)}
              </CountDetails>

              <span className="text-sm text-muted-foreground">
                {analytics.isUnlimited ? (
                  <>on <strong className="font-semibold text-foreground">unlimited</strong> plan</>
                ) : analytics.allocatedGb !== null ? (
                  <>out of <strong className="font-semibold text-foreground">{allocatedLabel}</strong> allocated</>
                ) : (
                  <>with <strong className="font-semibold text-foreground">no active plan</strong></>
                )}
              </span>
            </div>

            {/* Multi-colored segmented allocation bar */}
            <div className="space-y-1.5 pt-0.5">
              <span id={segmentedLabelId} className="sr-only">
                Storage allocation breakdown across Images, Videos, Audio, Documents, and Other
              </span>
              <div
                role="img"
                aria-labelledby={segmentedLabelId}
                className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-2 ring-1 ring-inset ring-border/60"
              >
                {segments.map((segment) => (
                  <div
                    key={segment.key}
                    title={`${segment.label}: ${segment.widthPct.toFixed(1)}%`}
                    className="h-full transition-all first:rounded-l-full last:rounded-r-full"
                    style={{
                      width: `${segment.widthPct}%`,
                      minWidth: "4px",
                      backgroundColor: segment.colorVar,
                    }}
                  />
                ))}
              </div>
            </div>

            {/* Remaining available space line */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {analytics.overLimit ? (
                <span className="inline-flex items-center gap-1.5 font-medium text-destructive">
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>0 B left · Over limit by {formatReadableBytes(analytics.overLimitBytes)}</span>
                </span>
              ) : analytics.isUnlimited ? (
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <Sparkles className="size-3.5 shrink-0 text-success" aria-hidden="true" />
                  <span className="font-semibold text-success">Unlimited capacity</span>
                  <span>· No fixed storage cap</span>
                </span>
              ) : analytics.availableBytes !== null ? (
                <span className="inline-flex items-center gap-1.5 text-muted-foreground tabular-nums">
                  <Sparkles className="size-3.5 shrink-0 text-success" aria-hidden="true" />
                  <span className="font-semibold text-success">
                    {formatReadableBytes(analytics.availableBytes)} left
                  </span>
                  {availablePercent !== null ? (
                    <span>· {availablePercent.toFixed(1)}% available</span>
                  ) : null}
                </span>
              ) : (
                <Button asChild variant="link" size="sm" className="h-auto p-0 text-xs">
                  <Link href={TENANT_SUBSCRIPTION_PATH}>
                    Activate a subscription plan to set storage quota
                  </Link>
                </Button>
              )}
            </div>
          </div>

          <div className="hidden justify-center @[520px]/storage:flex">
            <IsolatedVaultIllustration />
          </div>
        </div>

        {/* 5-category file-type breakdown */}
        <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-card/70">
          {rows.map((row) => {
            const clampedPct = Math.min(100, Math.max(0, row.percentageOfUsed));
            return (
              <div
                key={row.key}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 @[460px]/storage:grid-cols-[minmax(0,1.35fr)_minmax(7rem,1fr)_auto]"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <span
                    className="mt-1.5 size-2.5 shrink-0 rounded-xs"
                    style={{ backgroundColor: row.colorVar }}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">{row.label}</p>
                    <p className="truncate text-xs text-muted-foreground">{row.formats}</p>
                  </div>
                </div>

                <div className="col-span-2 flex items-center gap-3 @[460px]/storage:col-span-1">
                  <progress
                    aria-label={`${row.label} share of used storage`}
                    max={100}
                    value={clampedPct}
                    className="md-storage-progress h-1.5 flex-1"
                    style={{ "--progress-bar-fill": row.colorVar } as React.CSSProperties}
                  />
                  <span className="w-10 text-right text-xs font-medium text-muted-foreground tabular-nums">
                    {formatCategoryPercent(row.percentageOfUsed)}
                  </span>
                </div>

                <div className="col-start-2 row-start-1 text-right @[460px]/storage:col-start-auto @[460px]/storage:row-start-auto">
                  <CountDetails
                    label={`${row.label}: ${formatReadableBytes(row.usedBytes)} across ${row.fileCount} files. Inspect records.`}
                    title={`${row.label} Storage`}
                    description={row.description}
                    calculation={`Tracked ${row.label.toLowerCase()} objects = ${row.fileCount.toLocaleString()} file(s), totaling ${formatReadableBytes(row.usedBytes)} (${formatStorageGigabytes(row.usedBytes)}), which is ${row.percentageOfUsed.toFixed(1)}% of used storage.`}
                    records={
                      <TenantStorageRecords
                        filter={row.key}
                        emptyTitle={`No ${row.label.toLowerCase()} stored yet`}
                        emptyDescription={`Files classified under ${row.label} (${row.formats}) will appear here once uploaded.`}
                      />
                    }
                    className="text-sm font-semibold text-foreground tabular-nums"
                  >
                    {formatReadableBytes(row.usedBytes)}
                  </CountDetails>
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
