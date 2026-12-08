"use client";

import Link from "next/link";
import {
  Activity,
  ArrowUpRight,
  Bell,
  ChevronRight,
  CreditCard,
  Globe,
  HardDrive,
  LifeBuoy,
  Palette,
  ShieldCheck,
  TrendingUp,
  Users,
} from "lucide-react";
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
  formatReadableBytes,
  type TenantStorageAnalyticsSnapshot,
} from "@/lib/storage/analytics-rules";
import {
  TENANT_APPEARANCE_PATH,
  TENANT_NOTIFICATIONS_PATH,
  TENANT_ROLES_PATH,
  TENANT_SUBSCRIPTION_PATH,
  TENANT_SUPPORT_PATH,
  TENANT_USERS_PATH,
} from "../../navigation";
import {
  SAMPLE_DOMAIN_NOTIFICATION_SUMMARY,
  SAMPLE_DOMAIN_STORAGE_INDICATORS,
  SAMPLE_RECENT_ACTIVITIES,
  SAMPLE_RECENT_NOTIFICATIONS,
  SAMPLE_STORAGE_OVERVIEW,
  SAMPLE_USER_ANALYTICS,
  type RecentActivityRecord,
} from "../_data/sample-dashboard-data";
import {
  ActivityTrendLineChart,
  MonthlyActivityBarChart,
  StorageTrendAreaChart,
  UserDistributionDonutChart,
} from "./bento-charts";

export type QuickActionPermissions = {
  canViewUsers: boolean;
  canViewRoles: boolean;
  canViewSubscription: boolean;
  canViewSupport: boolean;
};

/**
 * Description: Render a 2x2 Quick Actions Bento card with direct workspace shortcuts.
 * Input: Privilege booleans for gating protected modules cleanly.
 * Output: Clean Bento card with 4 balanced interactive navigation tiles.
 * Use case: Featured Bento tier on `/tenant/dashboard`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function QuickActionsBentoCard({ perms }: { perms: QuickActionPermissions }) {
  const candidates = [
    perms.canViewUsers
      ? { label: "Manage Users", href: TENANT_USERS_PATH, icon: Users, accent: "text-[var(--storage-images)] bg-[var(--storage-images)]/10" }
      : null,
    perms.canViewRoles
      ? { label: "Roles & Access", href: TENANT_ROLES_PATH, icon: ShieldCheck, accent: "text-[var(--storage-videos)] bg-[var(--storage-videos)]/10" }
      : null,
    perms.canViewSubscription
      ? { label: "Storage & Plan", href: TENANT_SUBSCRIPTION_PATH, icon: CreditCard, accent: "text-[var(--storage-audio)] bg-[var(--storage-audio)]/10" }
      : null,
    perms.canViewSupport
      ? { label: "Support Center", href: TENANT_SUPPORT_PATH, icon: LifeBuoy, accent: "text-[var(--storage-documents)] bg-[var(--storage-documents)]/10" }
      : null,
    { label: "Notifications", href: TENANT_NOTIFICATIONS_PATH, icon: Bell, accent: "text-[var(--info)] bg-[var(--info)]/10" },
    { label: "Appearance", href: TENANT_APPEARANCE_PATH, icon: Palette, accent: "text-[var(--success)] bg-[var(--success)]/10" },
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  const actions = candidates.slice(0, 4);

  return (
    <Card className="flex h-full min-w-0 flex-col justify-between overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold tracking-tight">Quick actions</CardTitle>
        <CardDescription className="text-xs">Jump straight to core workspace tools.</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {actions.map((action) => {
          const ActionIcon = action.icon;
          return (
            <Link
              key={action.href}
              href={action.href}
              className="group flex min-w-0 items-center gap-2.5 rounded-xl border border-border/75 bg-muted/25 px-3 py-2.5 text-sm font-medium text-foreground transition-colors hover:border-border hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <span className={`flex size-7 shrink-0 items-center justify-center rounded-lg ${action.accent}`}>
                <ActionIcon className="size-4" aria-hidden="true" />
              </span>
              <span className="truncate">{action.label}</span>
            </Link>
          );
        })}
      </CardContent>
    </Card>
  );
}

/**
 * Description: Render the Users KPI Bento card with total users, active users, growth delta, and arc gauge.
 * Input: None (uses SAMPLE_USER_ANALYTICS).
 * Output: Compact Bento KPI card with unified typography scale.
 * Use case: Upper-front Bento KPI cluster on `/tenant/dashboard`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function UsersKpiBentoCard() {
  const { totalUsers, activeUsers, activePercent, growthPercent } = SAMPLE_USER_ANALYTICS;

  const r    = 34;
  const arc  = Math.PI * r;
  const fill = arc * (activePercent / 100);

  return (
    <Card className="flex h-full min-w-0 flex-col justify-between overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base font-semibold tracking-tight">Total Users</CardTitle>
          <Badge variant="secondary" className="shrink-0 text-xs font-normal">
            Sample
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="inline-flex items-center gap-1 text-xs font-medium text-success tabular-nums">
            <TrendingUp className="size-3.5" aria-hidden="true" />
            <span>+{growthPercent}%</span>
          </div>
          <p className="text-2xl font-bold tracking-tight text-foreground tabular-nums">
            {totalUsers.toLocaleString()}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {activeUsers.toLocaleString()} active ({activePercent}%)
          </p>
        </div>

        <div className="relative flex shrink-0 flex-col items-center">
          <svg width="86" height="50" viewBox="0 0 86 50" aria-hidden="true" focusable="false">
            <path
              d="M 9 43 A 34 34 0 0 1 77 43"
              fill="none"
              stroke="var(--surface-2)"
              strokeWidth="7"
              strokeLinecap="round"
            />
            <path
              d="M 9 43 A 34 34 0 0 1 77 43"
              fill="none"
              stroke="var(--storage-images)"
              strokeWidth="7"
              strokeLinecap="round"
              strokeDasharray={`${fill.toFixed(1)} ${arc.toFixed(1)}`}
            />
          </svg>
          <span className="-mt-4 text-xs font-semibold text-muted-foreground tabular-nums">
            {activePercent}%
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Description: Render the Domains & Notifications KPI Bento card with active domains and delivery metrics.
 * Input: None (uses SAMPLE_DOMAIN_NOTIFICATION_SUMMARY).
 * Output: Compact Bento KPI card with micro bar indicator and unified typography.
 * Use case: Upper-front Bento KPI cluster on `/tenant/dashboard`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function DomainsNotificationsKpiBentoCard() {
  const {
    totalDomains,
    activeDomains,
    activeDomainPercent,
    totalNotifications,
    deliveryRatePercent,
  } = SAMPLE_DOMAIN_NOTIFICATION_SUMMARY;

  const miniBars = [52, 68, 60, 84, 78, 92];

  return (
    <Card className="flex h-full min-w-0 flex-col justify-between overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base font-semibold tracking-tight">Domains &amp; Alerts</CardTitle>
          <Badge variant="secondary" className="shrink-0 text-xs font-normal">
            Sample
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-bold tracking-tight text-foreground tabular-nums">
                {activeDomains}/{totalDomains}
              </span>
              <span className="text-xs font-medium text-success tabular-nums">
                {activeDomainPercent}%
              </span>
            </div>
            <p className="text-xs text-muted-foreground">Active domains</p>
          </div>

          <div className="flex h-9 shrink-0 items-end gap-1" aria-hidden="true">
            {miniBars.map((val, idx) => (
              <span
                key={idx}
                className={`w-1.5 rounded-t-sm ${
                  idx === miniBars.length - 1 ? "bg-[var(--storage-videos)]" : "bg-muted"
                }`}
                style={{ height: `${val}%` }}
              />
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border/60 pt-2.5 text-xs tabular-nums">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <Bell className="size-3.5 shrink-0" aria-hidden="true" />
            Notifications
          </span>
          <span className="font-semibold text-foreground">
            {totalNotifications.toLocaleString()}{" "}
            <span className="font-normal text-muted-foreground">({deliveryRatePercent}%)</span>
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Description: Render a compact Storage Snapshot Bento card (used when live Storage Widget is hidden).
 * Input: Optional live TenantStorageAnalyticsSnapshot.
 * Output: Compact Bento KPI card with utilization bar, available space, and file count.
 * Use case: Upper-front storage summary on `/tenant/dashboard` when `tenant.subscription.view` is absent.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function StorageSummaryKpiBentoCard({
  analytics,
}: {
  analytics: TenantStorageAnalyticsSnapshot | null;
}) {
  const isLive     = analytics !== null;
  const totalFiles = isLive
    ? analytics.uploadedFilesCount + analytics.databaseBackupsCount
    : SAMPLE_STORAGE_OVERVIEW.totalFiles;

  const usedLabel = isLive
    ? formatReadableBytes(analytics.totalUsedBytes)
    : `${SAMPLE_STORAGE_OVERVIEW.usedGb} GB`;

  const availableLabel = isLive
    ? analytics.isUnlimited
      ? "Unlimited"
      : analytics.availableBytes !== null
        ? formatReadableBytes(analytics.availableBytes)
        : "No plan"
    : `${SAMPLE_STORAGE_OVERVIEW.remainingGb} GB`;

  const pct = isLive
    ? analytics.usagePercentage !== null
      ? Math.min(100, Math.max(0, analytics.usagePercentage))
      : 0
    : SAMPLE_STORAGE_OVERVIEW.utilizationPercent;

  return (
    <Card className="flex h-full min-w-0 flex-col justify-between overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base font-semibold tracking-tight">Storage Snapshot</CardTitle>
          <Badge variant={isLive ? "outline" : "secondary"} className="shrink-0 text-xs font-normal">
            {isLive ? "Live Bucket" : "Sample"}
          </Badge>
        </div>
        <CardDescription className="text-xs">
          Isolated workspace storage utilization and file count.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="min-w-0">
            <p className="text-2xl font-bold tracking-tight text-foreground tabular-nums">{usedLabel}</p>
            <p className="text-xs text-muted-foreground tabular-nums">
              {availableLabel} left · {totalFiles.toLocaleString()} files
            </p>
          </div>
          <span className="text-sm font-semibold text-foreground tabular-nums">
            {isLive && analytics.isUnlimited ? "Unlimited" : `${pct.toFixed(0)}%`}
          </span>
        </div>

        <progress
          aria-label="Workspace storage utilization"
          max={100}
          value={pct}
          className="md-storage-progress h-2 w-full"
          style={{ "--progress-bar-fill": "var(--storage-images)" } as React.CSSProperties}
        />
      </CardContent>
    </Card>
  );
}

/**
 * Description: Render the User Analytics Bento card featuring the User Status Donut Chart.
 * Input: None (uses SAMPLE_USER_ANALYTICS).
 * Output: Medium Bento card with header, growth badge, and UserDistributionDonutChart.
 * Use case: Analytics Bento tier on `/tenant/dashboard`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function UserAnalyticsCard() {
  return (
    <Card className="flex h-full min-w-0 flex-col justify-between overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-base font-semibold tracking-tight">User analytics</CardTitle>
            <CardDescription className="text-xs">
              Active, inactive, and newly onboarded workspace accounts.
            </CardDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Badge variant="outline" className="gap-1 text-xs font-medium text-success">
              <ArrowUpRight className="size-3" aria-hidden="true" />
              +{SAMPLE_USER_ANALYTICS.growthPercent}%
            </Badge>
            <Badge variant="secondary" className="text-xs font-normal">
              Sample
            </Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-center">
        <UserDistributionDonutChart />
      </CardContent>
    </Card>
  );
}

/**
 * Description: Render the Platform Activity Trend Bento card featuring the 7-day Line Chart.
 * Input: headingId for section landmark association.
 * Output: Wide Bento card housing ActivityTrendLineChart.
 * Use case: Analytics Bento tier centerpiece on `/tenant/dashboard`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function PlatformActivityCard({ headingId }: { headingId: string }) {
  return (
    <Card className="flex h-full min-w-0 flex-col justify-between overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle>
              <h2 id={headingId} className="text-base font-semibold tracking-tight">
                Platform activity trend
              </h2>
            </CardTitle>
            <CardDescription className="text-xs">
              Logins, file uploads &amp; downloads, and domain or configuration updates.
            </CardDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Badge variant="outline" className="text-xs font-medium">
              Last 7 days
            </Badge>
            <Badge variant="secondary" className="text-xs font-normal">
              Sample
            </Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-center">
        <ActivityTrendLineChart />
      </CardContent>
    </Card>
  );
}

/**
 * Description: Render the Storage Usage Trend Bento card featuring the 7-month Area Chart.
 * Input: None (uses SAMPLE_STORAGE_OVERVIEW and SAMPLE_STORAGE_TREND).
 * Output: Medium Bento card with area chart and isolated bucket trend summary.
 * Use case: Upper-front storage Bento tier on `/tenant/dashboard`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function StorageTrendCard() {
  return (
    <Card className="flex h-full min-w-0 flex-col justify-between overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-base font-semibold tracking-tight">Storage usage trend</CardTitle>
            <CardDescription className="text-xs">
              Isolated workspace capacity trajectory ({SAMPLE_STORAGE_OVERVIEW.usedGb} / {SAMPLE_STORAGE_OVERVIEW.capacityGb} GB).
            </CardDescription>
          </div>
          <Badge variant="secondary" className="shrink-0 text-xs font-normal">
            Sample
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="min-w-0">
        <StorageTrendAreaChart />
      </CardContent>
    </Card>
  );
}

/**
 * Description: Render the Monthly Platform Activity Bento card featuring the 6-month Bar Chart.
 * Input: None (uses SAMPLE_MONTHLY_ACTIVITY).
 * Output: Medium Bento card with monthly stacked bar chart.
 * Use case: Operations & analytics Bento tier on `/tenant/dashboard`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function MonthlyActivityCard() {
  return (
    <Card className="flex h-full min-w-0 flex-col justify-between overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-base font-semibold tracking-tight">Monthly activity</CardTitle>
            <CardDescription className="text-xs">
              Event volume across authentication, storage, and workspace settings.
            </CardDescription>
          </div>
          <Badge variant="secondary" className="shrink-0 text-xs font-normal">
            Sample
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="min-w-0">
        <MonthlyActivityBarChart />
      </CardContent>
    </Card>
  );
}

/**
 * Description: Render the Domain Overview & Storage Health Bento card inspired by the reference
 *   score widget (active domains ratio, bucket health meter, and semantic status indicators).
 * Input: None (uses SAMPLE_STORAGE_OVERVIEW, SAMPLE_DOMAIN_NOTIFICATION_SUMMARY, SAMPLE_DOMAIN_STORAGE_INDICATORS).
 * Output: Compact Bento score & health card.
 * Use case: Operations Bento tier on `/tenant/dashboard`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function DomainStorageHealthCard() {
  return (
    <Card className="flex min-w-0 flex-col justify-between overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-base font-semibold tracking-tight">Domain &amp; storage health</CardTitle>
            <CardDescription className="text-xs">
              Routing, SSL verification, and isolated bucket integrity.
            </CardDescription>
          </div>
          <Badge variant="secondary" className="shrink-0 text-xs font-normal">
            Sample
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <span className="text-2xl font-bold tracking-tight text-foreground tabular-nums">
              {SAMPLE_STORAGE_OVERVIEW.healthScore}%
            </span>
            <p className="text-xs text-muted-foreground">Storage &amp; domain uptime</p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground tabular-nums">
            <Globe className="size-3.5 shrink-0" aria-hidden="true" />
            {SAMPLE_DOMAIN_NOTIFICATION_SUMMARY.activeDomains}/{SAMPLE_DOMAIN_NOTIFICATION_SUMMARY.totalDomains} domains live
          </span>
        </div>

        <progress
          aria-label="Storage and domain health score"
          max={100}
          value={SAMPLE_STORAGE_OVERVIEW.healthScore}
          className="md-storage-progress h-2 w-full"
          style={{ "--progress-bar-fill": "var(--success)" } as React.CSSProperties}
        />

        <div className="space-y-2 border-t border-border/60 pt-2.5">
          {SAMPLE_DOMAIN_STORAGE_INDICATORS.map((item) => (
            <div key={item.id} className="flex items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">{item.label}</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: item.dotColorVar }}
                  aria-hidden="true"
                />
                {item.status}
              </span>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Description: Render a semantic status pill for a Recent Activity row.
 * Input: Status label and tone (`success`, `info`, `neutral`).
 * Output: Accessible status badge with subtle colored dot.
 * Use case: RecentActivityTableCard.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
function ActivityStatusPill({
  status,
  tone,
}: {
  status: RecentActivityRecord["status"];
  tone: RecentActivityRecord["tone"];
}) {
  const dotClass =
    tone === "success"
      ? "bg-success"
      : tone === "info"
        ? "bg-info"
        : "bg-muted-foreground";

  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/35 px-2.5 py-0.5 text-xs font-medium text-foreground">
      <span className={`size-1.5 rounded-full ${dotClass}`} aria-hidden="true" />
      {status}
    </span>
  );
}

/**
 * Description: Render the responsive Recent Activity Table Bento card (Activity, Performed By,
 *   Date & Time, Status) using a single semantic table that stacks below 640px.
 * Input: headingId for section landmark association.
 * Output: Bento table card readable on desktop, tablet, and narrow mobile screens with zero horizontal page scroll.
 * Use case: Operations Bento tier on `/tenant/dashboard`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function RecentActivityTableCard({ headingId }: { headingId: string }) {
  const captionId = `${headingId}-caption`;

  return (
    <Card className="flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle>
              <h2 id={headingId} className="text-base font-semibold tracking-tight">
                Recent activity
              </h2>
            </CardTitle>
            <CardDescription className="text-xs">
              Latest authentication, storage, domain, and configuration events.
            </CardDescription>
          </div>
          <Badge variant="secondary" className="shrink-0 text-xs font-normal">
            Sample
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="min-w-0 flex-1 p-0">
        <div
          tabIndex={0}
          role="region"
          aria-labelledby={captionId}
          className="w-full min-w-0 overflow-x-auto border-t border-border/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <table className="md-responsive-table w-full border-collapse text-sm">
            <caption id={captionId} className="sr-only">
              Recent tenant workspace platform activity
            </caption>
            <thead>
              <tr className="border-b border-border/70 bg-muted/35 text-left text-xs font-medium text-muted-foreground">
                <th scope="col" className="px-5 py-2.5">Activity</th>
                <th scope="col" className="px-4 py-2.5">Performed By</th>
                <th scope="col" className="px-4 py-2.5">Date &amp; Time</th>
                <th scope="col" className="px-5 py-2.5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {SAMPLE_RECENT_ACTIVITIES.map((row) => (
                <tr key={row.id} className="transition-colors hover:bg-muted/25">
                  <td data-label="Activity" className="px-5 py-3 text-sm font-medium text-foreground">
                    <div className="flex items-center gap-2">
                      <Activity className="hidden size-3.5 shrink-0 text-muted-foreground sm:inline-block" aria-hidden="true" />
                      <span>{row.activity}</span>
                    </div>
                  </td>
                  <td data-label="Performed By" className="px-4 py-3 text-xs text-muted-foreground">
                    {row.performedBy}
                  </td>
                  <td data-label="Date & Time" className="px-4 py-3 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                    {row.dateTime}
                  </td>
                  <td data-label="Status" className="px-5 py-3 text-right">
                    <ActivityStatusPill status={row.status} tone={row.tone} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Description: Render the Recent Notifications Bento card with clean feed rows and inbox link.
 * Input: None (uses SAMPLE_RECENT_NOTIFICATIONS).
 * Output: Bento card showing latest workspace notifications with unified typography.
 * Use case: Notifications Bento tier on `/tenant/dashboard`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function RecentNotificationsCard() {
  return (
    <Card className="flex h-full min-w-0 flex-1 flex-col justify-between overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader className="flex flex-wrap items-start justify-between gap-2 pb-3">
        <div className="min-w-0">
          <CardTitle className="text-base font-semibold tracking-tight">Recent notifications</CardTitle>
          <CardDescription className="text-xs">System alerts and workspace updates.</CardDescription>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Badge variant="secondary" className="text-xs font-normal">
            Sample
          </Badge>
          <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs">
            <Link href={TENANT_NOTIFICATIONS_PATH}>
              Inbox
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </Link>
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-2.5">
        {SAMPLE_RECENT_NOTIFICATIONS.map((item) => {
          const dotColor =
            item.tone === "success"
              ? "bg-success"
              : item.tone === "warning"
                ? "bg-warning"
                : "bg-info";
          return (
            <div
              key={item.id}
              className="flex items-start gap-2.5 rounded-xl border border-border/65 bg-muted/20 px-3 py-2.5"
            >
              <span className={`mt-1.5 size-2 shrink-0 rounded-full ${dotColor}`} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-sm font-medium text-foreground">{item.title}</p>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {item.timeAgo}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{item.detail}</p>
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

/**
 * Description: Render a subtle isolated storage status pill used in Bento headers.
 * Input: Live bucket boolean.
 * Output: Accessible inline badge.
 * Use case: Storage section metadata.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function IsolatedBucketBadge({ hasReadyBucket }: { hasReadyBucket: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/40 px-2.5 py-0.5 text-xs font-medium text-foreground">
      <HardDrive className="size-3.5 text-muted-foreground" aria-hidden="true" />
      {hasReadyBucket ? "Isolated MinIO Bucket" : "Bucket Pending"}
    </span>
  );
}
