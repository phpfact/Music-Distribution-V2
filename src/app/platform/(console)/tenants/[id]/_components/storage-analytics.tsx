"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  computeStoragePercentage,
  formatReadableBytes,
  formatStorageGigabytes,
  STORAGE_SOURCE_LABELS,
  type CategoryStorageBreakdown,
  type StorageCategoryGroup,
  type StorageCategoryKey,
  type TenantStorageAnalyticsSnapshot,
  type TrackedStorageObjectSummary,
} from "@/lib/storage/analytics-rules";
import { CountDetails } from "../../../_components/count-details";
import { EmptyState } from "../../../_components/empty-state";
import { Icon, type IconName } from "../../../_components/icons";
import { Notice } from "../../../_components/notice";
import { Spinner } from "../../../_components/spinner";
import { ToneBadge } from "../../../_components/status-badge";
import { formatDateTime } from "../../format";
import {
  listTenantStorageObjectsAction,
  reconcileTenantStorageDetailsAction,
} from "../../manage-actions";

const CATEGORY_ICONS: Readonly<Record<StorageCategoryKey, IconName>> = {
  videos: "video",
  audio: "music",
  images: "image",
  documents: "file-text",
  other_files: "file",
  database_backups: "archive",
};

type StorageObjectsListProps = {
  tenantId: string;
  filter: "all" | StorageCategoryGroup | StorageCategoryKey;
  emptyTitle: string;
  emptyDescription: string;
};

/**
 * Description: Load and render tracked files for a storage count popup on demand.
 * Input: Tenant UUID, category/group filter, and empty-state wording.
 * Output: Loading indicator, error notice, empty state, or table of tracked objects.
 * Use case: CountDetails popups inside StorageAnalyticsView.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
function StorageObjectsRecords({
  tenantId,
  filter,
  emptyTitle,
  emptyDescription,
}: StorageObjectsListProps) {
  const [objects, setObjects] = useState<TrackedStorageObjectSummary[] | null>(null);
  const [error, setError]     = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listTenantStorageObjectsAction(tenantId, filter)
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
  }, [tenantId, filter]);

  if (error) return <Notice variant="error">{error}</Notice>;
  if (objects === null) {
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-fg-muted">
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
                <p className="truncate font-medium text-fg">
                  {item.originalFilename || item.storageKey.split("/").pop() || item.storageKey}
                </p>
                <p className="truncate font-mono text-xs text-fg-subtle">{item.storageKey}</p>
              </TableCell>
              <TableCell className="text-xs text-fg-muted">
                {STORAGE_SOURCE_LABELS[item.source]}
              </TableCell>
              <TableCell className="text-right text-xs tabular-nums">
                <div className="font-medium text-fg">{formatReadableBytes(item.sizeBytes)}</div>
                <div className="text-fg-subtle">{formatStorageGigabytes(item.sizeBytes)}</div>
              </TableCell>
              <TableCell className="text-right text-xs text-fg-muted">
                {formatDateTime(item.createdAt)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

type OverviewStatProps = {
  label: string;
  value: React.ReactNode;
  subtext?: string;
  tone?: "default" | "warning" | "danger" | "success";
};

function OverviewStat({ label, value, subtext, tone = "default" }: OverviewStatProps) {
  const valueColor =
    tone === "danger"
      ? "text-destructive"
      : tone === "warning"
        ? "text-warning"
        : tone === "success"
          ? "text-success"
          : "text-fg";
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface-2/40 p-3.5">
      <span className="text-xs font-medium text-fg-muted">{label}</span>
      <div className={`text-lg font-semibold tracking-tight tabular-nums ${valueColor}`}>
        {value}
      </div>
      {subtext ? <span className="text-xs text-fg-subtle">{subtext}</span> : null}
    </div>
  );
}

type StorageAnalyticsProps = {
  tenantId: string;
  tenantName: string;
  tenantStatus: string;
  analytics: TenantStorageAnalyticsSnapshot;
  canManageStorage: boolean;
  hasReadyBucket: boolean;
};

/**
 * Description: Render the Tenant Storage Usage & Analytics section body (overview stats,
 *   unified progress bar, uploaded vs backup distribution, category-wise breakdown,
 *   Count Transparency popups, and manual reconciliation trigger).
 * Input: Tenant identity/status, pre-aggregated TenantStorageAnalyticsSnapshot, and permissions.
 * Output: Interactive client UI supporting light/dark/custom themes and screen readers.
 * Use case: `/platform/tenants/[id]` Storage Usage & Analytics card.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function StorageAnalyticsView({
  tenantId,
  tenantName,
  tenantStatus,
  analytics,
  canManageStorage,
  hasReadyBucket,
}: StorageAnalyticsProps) {
  const router            = useRouter();
  const overallLabelId    = useId();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback]    = useState<{ tone: "success" | "error"; message: string } | null>(null);

  const canReconcile =
    canManageStorage &&
    hasReadyBucket &&
    tenantStatus !== "suspended" &&
    tenantStatus !== "provisioning";

  function handleReconcile() {
    if (pending || !canReconcile) return;
    setFeedback(null);
    startTransition(async () => {
      try {
        const res = await reconcileTenantStorageDetailsAction(tenantId);
        if (!res.ok) {
          setFeedback({ tone: "error", message: res.error });
          return;
        }
        setFeedback({
          tone: "success",
          message: `Reconciled ${res.objectCount} file(s) totaling ${formatReadableBytes(res.totalBytes)} (${formatStorageGigabytes(res.totalBytes)}).`,
        });
        router.refresh();
      } catch {
        setFeedback({
          tone: "error",
          message: "Storage reconciliation could not be completed right now. Try again.",
        });
      }
    });
  }

  const allocatedLabel = analytics.isUnlimited
    ? "Unlimited"
    : analytics.allocatedGb !== null
      ? `${analytics.allocatedGb} GB`
      : "No active plan";

  const allocatedSubtext = analytics.isUnlimited
    ? "Enterprise unlimited allocation"
    : analytics.allocatedBytes !== null
      ? `${formatReadableBytes(analytics.allocatedBytes)} unified limit`
      : "Assign a subscription plan to set a limit";

  const availableLabel = analytics.isUnlimited
    ? "Unlimited"
    : analytics.availableBytes !== null
      ? formatReadableBytes(analytics.availableBytes)
      : "—";

  const availableSubtext = analytics.isUnlimited
    ? "No fixed storage cap"
    : analytics.overLimit
      ? `Over limit by ${formatReadableBytes(analytics.overLimitBytes)}`
      : analytics.availableBytes !== null
        ? `${formatStorageGigabytes(analytics.availableBytes)} remaining`
        : "No subscription allocation";

  const usagePercentLabel =
    analytics.usagePercentage !== null ? `${analytics.usagePercentage.toFixed(1)}%` : "N/A";

  const clampedUsage =
    analytics.usagePercentage === null
      ? 0
      : Math.min(100, Math.max(0, analytics.usagePercentage));

  const uploadedPctOfAllocated = computeStoragePercentage(
    analytics.uploadedFilesBytes,
    analytics.allocatedBytes,
  );
  const backupsPctOfAllocated = computeStoragePercentage(
    analytics.databaseBackupsBytes,
    analytics.allocatedBytes,
  );

  // Stacked visual proportions capped safely at 100% total width.
  const uploadedBarPct =
    uploadedPctOfAllocated !== null
      ? Math.min(100, Math.max(0, uploadedPctOfAllocated))
      : BigInt(analytics.totalUsedBytes) > 0n
        ? computeStoragePercentage(analytics.uploadedFilesBytes, analytics.totalUsedBytes) ?? 0
        : 0;
  const backupsBarPct =
    backupsPctOfAllocated !== null
      ? Math.min(Math.max(0, 100 - uploadedBarPct), Math.max(0, backupsPctOfAllocated))
      : BigInt(analytics.totalUsedBytes) > 0n
        ? computeStoragePercentage(analytics.databaseBackupsBytes, analytics.totalUsedBytes) ?? 0
        : 0;

  const progressFillColor = analytics.overLimit
    ? "var(--destructive)"
    : (analytics.usagePercentage ?? 0) >= 85
      ? "var(--warning)"
      : "var(--primary)";

  const uploadedCategories = analytics.categories.filter((c) => c.group === "uploaded_files");
  const backupCategories   = analytics.categories.filter((c) => c.group === "database_backups");

  return (
    <div className="flex flex-col gap-5">
      {analytics.overLimit ? (
        <Notice variant="error" title="Storage allocation exceeded">
          {tenantName} is using {formatReadableBytes(analytics.totalUsedBytes)} against a{" "}
          {allocatedLabel} unified allocation. New file uploads and database backups are blocked
          until files are deleted or the plan limit is increased.
        </Notice>
      ) : null}

      {feedback ? (
        <Notice variant={feedback.tone === "success" ? "success" : "error"}>
          {feedback.message}
        </Notice>
      ) : null}

      {/* Top toolbar: reconciliation metadata + manual reconcile action */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <ToneBadge tone={analytics.overLimit ? "danger" : analytics.isUnlimited ? "neutral" : "success"}>
            {analytics.overLimit
              ? "Over Allocation"
              : analytics.isUnlimited
                ? "Unlimited Allocation"
                : "Single Unified Allocation"}
          </ToneBadge>
          <span>
            {analytics.reconciledAt
              ? `Last reconciled ${formatDateTime(analytics.reconciledAt)}`
              : "Not reconciled yet"}
          </span>
        </div>

        {canReconcile ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleReconcile}
            disabled={pending}
          >
            {pending ? <Spinner size="sm" /> : <Icon name="refresh-cw" className="size-3.5" />}
            {pending ? "Reconciling…" : "Reconcile storage"}
          </Button>
        ) : null}
      </div>

      {/* Overview KPI Grid */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <OverviewStat
          label="Total Allocated Storage"
          value={allocatedLabel}
          subtext={allocatedSubtext}
        />

        <OverviewStat
          label="Total Used Storage"
          value={
            <CountDetails
              label={`Total used storage: ${formatReadableBytes(analytics.totalUsedBytes)}. Inspect stored files.`}
              title="Total Used Storage"
              description={`Combined uploaded files and database backups counted against ${tenantName}'s single allocation.`}
              calculation={`Uploaded Files (${formatReadableBytes(analytics.uploadedFilesBytes)}) + Database Backups (${formatReadableBytes(analytics.databaseBackupsBytes)}) = ${formatReadableBytes(analytics.totalUsedBytes)} (${formatStorageGigabytes(analytics.totalUsedBytes)}).`}
              records={
                <StorageObjectsRecords
                  tenantId={tenantId}
                  filter="all"
                  emptyTitle="No stored files yet"
                  emptyDescription="Successfully uploaded files and database backups for this tenant will appear here."
                />
              }
              className="text-lg font-semibold tracking-tight text-inherit"
            >
              {formatReadableBytes(analytics.totalUsedBytes)}
            </CountDetails>
          }
          subtext={formatStorageGigabytes(analytics.totalUsedBytes)}
          tone={analytics.overLimit ? "danger" : "default"}
        />

        <OverviewStat
          label="Available Storage"
          value={availableLabel}
          subtext={availableSubtext}
          tone={analytics.overLimit ? "danger" : "default"}
        />

        <OverviewStat
          label="Storage Usage Percentage"
          value={usagePercentLabel}
          subtext={
            analytics.isUnlimited
              ? "Unlimited plan has no percentage cap"
              : `${formatReadableBytes(analytics.totalUsedBytes)} of ${allocatedLabel}`
          }
          tone={
            analytics.overLimit
              ? "danger"
              : (analytics.usagePercentage ?? 0) >= 85
                ? "warning"
                : "default"
          }
        />

        <OverviewStat
          label="Total Uploaded Files Count"
          value={
            <CountDetails
              label={`Total uploaded files: ${analytics.uploadedFilesCount}. Show uploaded files.`}
              title="Uploaded Files"
              description={`All successfully stored videos, audio, images, documents, and other files for ${tenantName}.`}
              calculation={`Sum of file counts across Videos, Audio, Images, Documents, and Other Files = ${analytics.uploadedFilesCount} file(s) (${formatReadableBytes(analytics.uploadedFilesBytes)}).`}
              records={
                <StorageObjectsRecords
                  tenantId={tenantId}
                  filter="uploaded_files"
                  emptyTitle="No uploaded files yet"
                  emptyDescription="Videos, audio, images, documents, and other uploaded files will appear here once stored."
                />
              }
              className="text-lg font-semibold tracking-tight text-inherit"
            >
              {analytics.uploadedFilesCount.toLocaleString()}
            </CountDetails>
          }
          subtext={`${formatReadableBytes(analytics.uploadedFilesBytes)} (${formatStorageGigabytes(analytics.uploadedFilesBytes)})`}
        />

        <OverviewStat
          label="Total Database Backup Files Count"
          value={
            <CountDetails
              label={`Total database backup files: ${analytics.databaseBackupsCount}. Show backup files.`}
              title="Database Backup Files"
              description={`Tenant database backup archives stored under ${tenantName}'s unified storage allocation.`}
              calculation={`Count of active stored database backup objects = ${analytics.databaseBackupsCount} file(s) (${formatReadableBytes(analytics.databaseBackupsBytes)}).`}
              records={
                <StorageObjectsRecords
                  tenantId={tenantId}
                  filter="database_backups"
                  emptyTitle="No database backups stored"
                  emptyDescription="Database backups are not enabled or none have been created for this tenant yet. When created, they count toward this same allocation."
                />
              }
              className="text-lg font-semibold tracking-tight text-inherit"
            >
              {analytics.databaseBackupsCount.toLocaleString()}
            </CountDetails>
          }
          subtext={`${formatReadableBytes(analytics.databaseBackupsBytes)} (${formatStorageGigabytes(analytics.databaseBackupsBytes)})`}
        />
      </div>

      {/* Unified Visual Storage Progress Bar + Stacked Distribution */}
      <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface-2/30 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span id={overallLabelId} className="font-medium text-fg">
            Unified Storage Consumption
          </span>
          <span className="text-xs text-fg-muted tabular-nums">
            {formatReadableBytes(analytics.totalUsedBytes)} / {allocatedLabel}
            {analytics.usagePercentage !== null ? ` (${analytics.usagePercentage.toFixed(1)}%)` : ""}
          </span>
        </div>

        {!analytics.isUnlimited && analytics.allocatedBytes !== null ? (
          <progress
            aria-labelledby={overallLabelId}
            max={100}
            value={clampedUsage}
            className="md-storage-progress h-2.5 w-full"
            style={{ "--progress-bar-fill": progressFillColor } as React.CSSProperties}
          />
        ) : null}

        {/* Segmented comparison: Uploaded Files vs Database Backups vs Available */}
        <div
          className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-2"
          aria-hidden="true"
        >
          {uploadedBarPct > 0 ? (
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${uploadedBarPct}%` }}
            />
          ) : null}
          {backupsBarPct > 0 ? (
            <div
              className="h-full bg-info transition-all"
              style={{ width: `${backupsBarPct}%` }}
            />
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-fg-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-primary" aria-hidden="true" />
            Uploaded Files: {formatReadableBytes(analytics.uploadedFilesBytes)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-info" aria-hidden="true" />
            Database Backups: {formatReadableBytes(analytics.databaseBackupsBytes)}
          </span>
          {!analytics.isUnlimited && analytics.availableBytes !== null ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-full border border-line bg-surface" aria-hidden="true" />
              Available: {formatReadableBytes(analytics.availableBytes)}
            </span>
          ) : null}
        </div>
      </div>

      {/* Category-Wise Storage Breakdown */}
      <div className="flex flex-col gap-4">
        <CategoryBreakdownGroup
          tenantId={tenantId}
          title="Uploaded Files Breakdown"
          isUnlimited={analytics.isUnlimited}
          rows={uploadedCategories}
        />
        <CategoryBreakdownGroup
          tenantId={tenantId}
          title="Database Backups Breakdown"
          isUnlimited={analytics.isUnlimited}
          rows={backupCategories}
        />
      </div>
    </div>
  );
}

function CategoryBreakdownGroup({
  tenantId,
  title,
  isUnlimited,
  rows,
}: {
  tenantId: string;
  title: string;
  isUnlimited: boolean;
  rows: CategoryStorageBreakdown[];
}) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-medium tracking-wider text-fg-subtle uppercase">{title}</h3>
      <div className="overflow-x-auto rounded-lg border border-line">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Category</TableHead>
              <TableHead className="text-right">Files</TableHead>
              <TableHead className="text-right">Storage Used (GB)</TableHead>
              <TableHead className="w-[36%] min-w-[11rem]">
                {isUnlimited ? "Share of Used Storage" : "% of Allocated Storage"}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const pct = isUnlimited
                ? row.percentageOfUsed
                : row.percentageOfAllocated ?? 0;
              const clampedPct = Math.min(100, Math.max(0, pct));
              const barColor =
                row.category === "database_backups"
                  ? "var(--info)"
                  : !isUnlimited && pct >= 85
                    ? "var(--warning)"
                    : "var(--primary)";

              return (
                <TableRow key={row.category}>
                  <TableCell>
                    <div className="flex items-start gap-2.5">
                      <Icon
                        name={CATEGORY_ICONS[row.category]}
                        className="mt-0.5 size-4 shrink-0 text-fg-muted"
                      />
                      <div className="min-w-0">
                        <p className="font-medium text-fg">{row.label}</p>
                        <p className="text-xs text-fg-subtle">{row.description}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <CountDetails
                      label={`${row.label}: ${row.fileCount} files. Inspect records.`}
                      title={`${row.label} Files`}
                      description={row.description}
                      calculation={`Tracked ${row.label.toLowerCase()} objects = ${row.fileCount} file(s), totaling ${formatReadableBytes(row.usedBytes)} (${formatStorageGigabytes(row.usedBytes)}).`}
                      records={
                        <StorageObjectsRecords
                          tenantId={tenantId}
                          filter={row.category}
                          emptyTitle={`No ${row.label.toLowerCase()} yet`}
                          emptyDescription={`Files classified under ${row.label} will appear here once stored.`}
                        />
                      }
                      className="font-medium text-fg"
                    >
                      {row.fileCount.toLocaleString()}
                    </CountDetails>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <div className="font-medium text-fg">
                      {formatStorageGigabytes(row.usedBytes)}
                    </div>
                    <div className="text-xs text-fg-subtle">
                      {formatReadableBytes(row.usedBytes)}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <progress
                        aria-label={`${row.label} storage usage`}
                        max={100}
                        value={clampedPct}
                        className="md-storage-progress h-2 flex-1"
                        style={{ "--progress-bar-fill": barColor } as React.CSSProperties}
                      />
                      <span className="w-14 text-right text-xs font-medium text-fg-muted tabular-nums">
                        {pct.toFixed(1)}%
                      </span>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
