import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NoActiveRoleNotice } from "@/components/shared";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { formatDateRangeSummary, parseDateRangeParams } from "@/lib/platform/date-range";
import { resolvePlatformSupportActor } from "@/lib/support/auth";
import { getPlatformSupportDashboard } from "@/lib/support/ticket-service";
import { DateRangeFilter } from "../_components/date-range-filter";
import { EmptyState } from "../_components/empty-state";
import { Icon } from "../_components/icons";
import { SectionedLayout, type SecondaryMenuItem } from "../_components/secondary-menu";
import { StatCard } from "../_components/stat-card";
import { filterNavSections, getNavItem } from "../navigation";
import { tenantSummaryDetails } from "../tenants/_components/count-details-content";
import { loadTenantSummary, SUMMARY_UNAVAILABLE } from "../tenants/summary";

export const metadata: Metadata = { title: getNavItem("dashboard").label };

// The page's sections, in page order, for the secondary menu (top bar).
const SECTION_IDS = {
  summary:  "dashboard-summary-section",
  quick:    "dashboard-quick-access-section",
  activity: "dashboard-activity-section",
} as const;
const MENU_ITEMS: readonly SecondaryMenuItem[] = [
  { id: SECTION_IDS.summary, label: "Platform at a glance", icon: "activity" },
  { id: SECTION_IDS.quick, label: "Quick access", icon: "layout-grid" },
  { id: SECTION_IDS.activity, label: "Recent activity", icon: "clock" },
];

/**
 * Description: Show the platform dashboard: summary figures, quick access and activity.
 * Input: None (the signed-in owner and their CURRENT privileges are checked on
 *   the server; the tenant summary is read from the database only with
 *   platform.tenants.view).
 * Output: The protected dashboard with a secondary menu, a warning notice when
 *   the owner has no active role, clickable tenant figures and the "Manage
 *   tenants" button (platform.tenants.view only), module shortcuts filtered
 *   like the sidebar, and the activity card.
 * Use case: /platform/dashboard — the owner's starting page after sign-in
 *   (available to every signed-in owner; widgets follow the privileges).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-16
 */
type DashboardPageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

export default async function PlatformDashboardPage(props?: DashboardPageProps) {
  // Checked on the server on every request: session and CURRENT privileges.
  const { access }  = await requirePlatformAccess();
  const canSeeTenants  = access.can("platform.tenants.view");
  const canSeeSupport  = access.can("platform.support.view");
  const params         = props?.searchParams ? await props.searchParams : {};
  const dateRange      = parseDateRangeParams(params);
  const rangeLabel     = formatDateRangeSummary(dateRange);
  // The tenant figures are real; null when they could not be read (never read without the privilege).
  const [summary, supportDashboard] = await Promise.all([
    canSeeTenants ? loadTenantSummary(dateRange) : Promise.resolve(null),
    canSeeSupport
      ? resolvePlatformSupportActor().then((actor) => (actor ? getPlatformSupportDashboard(actor, dateRange) : null))
      : Promise.resolve(null),
  ]);
  const openSupportCount = supportDashboard
    ? supportDashboard.stats.newCount + supportDashboard.stats.pendingCount + supportDashboard.stats.inProgressCount
    : null;
  // Every module the owner may open, except the page this list is on (same rules as the sidebar).
  const quickAccess = filterNavSections(access.permissions)
    .flatMap((section) => section.items)
    .filter((item) => item.id !== "dashboard");
  // The menu follows the sections that are actually shown.
  const menuItems = canSeeTenants ? MENU_ITEMS : MENU_ITEMS.filter((item) => item.id !== SECTION_IDS.summary);

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <h1 className="sr-only">Dashboard</h1>

      {access.roleState !== "active" ? <NoActiveRoleNotice /> : null}

      <SectionedLayout items={menuItems} variant="top" contentClassName="flex flex-col gap-5 sm:gap-6">
        {/* Gated widgets: the tenant figures need platform.tenants.view. */}
        {canSeeTenants ? (
          <section id={SECTION_IDS.summary} aria-labelledby="platform-summary">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 id="platform-summary" className="text-sm font-semibold text-fg">
                  Platform at a glance
                </h2>
                {rangeLabel ? (
                  <p className="text-xs text-fg-muted">
                    Filtered by created date: {rangeLabel}
                  </p>
                ) : null}
              </div>
              <DateRangeFilter
                basePath="/platform/dashboard"
                from={dateRange.from}
                to={dateRange.to}
                ariaLabel="Filter platform overview by date range"
              />
            </div>
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {/* Each tenant figure opens the exact tenants it counts. */}
              <StatCard
                label="Total Tenants"
                icon="building-2"
                value={summary?.total ?? null}
                note={summary ? (rangeLabel ? `Created ${rangeLabel}` : "Registered on your platform") : SUMMARY_UNAVAILABLE}
                details={summary ? tenantSummaryDetails("all", summary, dateRange) : undefined}
              />
              <StatCard
                label="Active Tenants"
                icon="activity"
                value={summary?.active ?? null}
                note={summary ? "Accounts marked active" : SUMMARY_UNAVAILABLE}
                details={summary ? tenantSummaryDetails("active", summary, dateRange) : undefined}
              />
              {/* Not collected yet, so no figure (and nothing to open) is shown. */}
              <StatCard label="Subscription Plans" icon="credit-card" value={null} note="Not configured yet" />
              <StatCard
                label="Open Support Requests"
                icon="life-buoy"
                value={openSupportCount}
                note={
                  supportDashboard
                    ? `${supportDashboard.stats.unassignedCount} unassigned · ${supportDashboard.stats.assignedToMeCount} assigned to you`
                    : canSeeSupport
                      ? "Unavailable"
                      : "Restricted by role"
                }
                details={
                  supportDashboard
                    ? {
                        title: "Open Support Requests",
                        description: "Tickets currently in New, Pending, or In Progress states.",
                        calculation:
                          "Count of open support tickets visible to your role within the selected date range.",
                        records: (
                          <div className="flex flex-col gap-2 text-xs">
                            {supportDashboard.recentCreated.slice(0, 6).map((t) => (
                              <Link
                                key={t.id}
                                href={`/platform/support/tickets/${t.id}`}
                                className="flex items-center justify-between gap-2 rounded border border-border px-2.5 py-2 hover:bg-muted/40"
                              >
                                <span className="truncate font-medium text-fg">
                                  {t.ticketNumber} · {t.subject}
                                </span>
                                <span className="shrink-0 text-fg-muted">{t.tenantName}</span>
                              </Link>
                            ))}
                            <Button asChild size="sm" variant="outline" className="mt-1 self-end">
                              <Link href="/platform/support">Open Support Dashboard</Link>
                            </Button>
                          </div>
                        ),
                      }
                    : undefined
                }
              />
            </dl>
          </section>
        ) : null}

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
          <Card id={SECTION_IDS.quick} role="region" aria-labelledby="quick-access" className="min-w-0 gap-0 py-0">
            <CardHeader className="border-b border-border px-5 py-4">
              <CardTitle>
                <h2 id="quick-access" className="text-base font-semibold tracking-tight text-fg">Quick access</h2>
              </CardTitle>
              <CardDescription className="text-xs sm:text-sm">Jump straight to any part of the platform.</CardDescription>
            </CardHeader>
            <CardContent className="p-4 sm:p-5">
              <ul className="grid gap-2.5 sm:grid-cols-2">
                {quickAccess.map((item) => (
                  <li key={item.id} className="min-w-0">
                    <Button
                      asChild
                      variant="outline"
                      className="group h-full w-full items-start justify-start gap-3 rounded-lg border-border bg-surface-2/35 p-3.5 text-left whitespace-normal shadow-none hover:border-line-strong hover:bg-surface-hover"
                    >
                      <Link href={item.href}>
                        <Icon name={item.icon} className="mt-0.5 size-4 shrink-0 text-fg-muted transition-colors group-hover:text-primary" />
                        <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-fg">{item.label}</span>
                            {item.status === "planned" ? (
                              <Badge variant="outline" className="h-4 rounded px-1.5 py-0 text-[10px] font-normal text-fg-subtle">
                                Soon
                              </Badge>
                            ) : null}
                          </span>
                          <span className="text-xs leading-5 text-fg-muted">{item.description}</span>
                        </span>
                        <Icon
                          name="arrow-right"
                          className="size-4 shrink-0 self-center text-fg-subtle motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5 group-hover:text-fg"
                        />
                      </Link>
                    </Button>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <Card id={SECTION_IDS.activity} role="region" aria-labelledby="recent-activity" className="min-w-0 gap-0 py-0">
            <CardHeader className="flex flex-row items-center justify-between gap-3 border-b border-border px-5 py-4">
              <CardTitle>
                <h2 id="recent-activity" className="text-base font-semibold tracking-tight text-fg">Recent activity</h2>
              </CardTitle>
              <Badge variant="outline" className="text-[10px] font-normal text-fg-subtle">Coming soon</Badge>
            </CardHeader>
            <CardContent className="flex flex-1 p-5">
              {/* The shared empty state: illustration, heading, description; no action exists yet. */}
              <EmptyState
                size="sm"
                icon="clock"
                title="No activity yet"
                description="Activity tracking isn't available yet. Platform events will appear here once it's set up."
              />
            </CardContent>
          </Card>
        </div>
      </SectionedLayout>
    </div>
  );
}
