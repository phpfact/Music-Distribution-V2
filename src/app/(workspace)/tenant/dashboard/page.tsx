import { ArrowRight, Clock } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { CustomerRecords } from "@/components/customers/customer-records";
import { PageHeading } from "@/components/dashboard/page-heading";
import { SectionCard } from "@/components/dashboard/section-cards";
import { formatRegistrationDate } from "@/components/registrations/format";
import { RegistrationRecords } from "@/components/registrations/registration-records";
import { RegistrationStatusBadge } from "@/components/registrations/registration-status-badge";
import { CountDetails, EmptyState, NoActiveRoleNotice, SectionedLayout, type SecondaryMenuItem } from "@/components/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireTenantAccess } from "@/lib/authz/workspace";
import { getTenantStorageAnalytics, hasTenantReadyStorageBucket } from "@/lib/storage/tracking";
import type { CustomerSummary } from "@/lib/workspace/customer-rules";
import { getCustomerSummary } from "@/lib/workspace/customers";
import { getRegistrationSummary, listRecentRegistrations } from "@/lib/workspace/registrations";
import { accountTypeLabel, type RegistrationRow, type RegistrationSummary } from "@/lib/workspace/rules";
import { loadTenantCustomerRecordsAction } from "../customers/actions";
import { TENANT_REGISTRATIONS_PATH } from "../navigation";
import { loadTenantRegistrationRecordsAction } from "../registrations/actions";
import {
  DomainStorageHealthCard,
  DomainsNotificationsKpiBentoCard,
  IsolatedBucketBadge,
  MonthlyActivityCard,
  PlatformActivityCard,
  QuickActionsBentoCard,
  RecentActivityTableCard,
  RecentNotificationsCard,
  StorageSummaryKpiBentoCard,
  StorageTrendCard,
  UserAnalyticsCard,
  UsersKpiBentoCard,
} from "./_components/bento-widgets";
import { TenantStorageWidget } from "./_components/tenant-storage-widget";

export const metadata: Metadata = { title: "Dashboard" };

/** The page's sections (secondary-menu targets), in page order. */
const SECTIONS = {
  storage:   { id: "dashboard-storage", label: "Storage & overview" },
  analytics: { id: "dashboard-analytics", label: "Analytics" },
  activity:  { id: "dashboard-recent-activity", label: "Recent activity" },
  workspace: { id: "dashboard-workspace-records", label: "Workspace records" },
} as const;

/**
 * Description: Render the Tenant Panel Dashboard in a responsive, multi-proportion
 *   SaaS Bento Grid layout with Storage Analytics positioned upper-front.
 * Input: None (tenant from Host header, user and privileges from tenant session).
 * Output: Welcome heading; role notice if inactive; Tier 1 upper-front Storage
 *   Allocation + Storage Trend + Users/Domains KPIs; Tier 2 Quick Actions +
 *   User Analytics Donut + 7-day Activity Line chart; Tier 3 Recent Activity
 *   table + Monthly Activity Bar chart + Domain & Storage Health; Tier 4 Recent
 *   Notifications + live permission-gated workspace records (`Pending approvals`,
 *   `Active customers`, `Recent registrations`).
 * Use case: /tenant/dashboard — the landing page after a tenant staff sign-in.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-12-08
 */
export default async function TenantDashboardPage() {
  // Step 1: verify the signed-in staff user for this tenant host (redirects to /login otherwise).
  const area = await requireTenantAccess();

  // Step 2: resolve tenant privileges for live modules and quick actions.
  const canSeeRegistrations = area.authz.can("tenant.registrations.view");
  const canSeeCustomers     = area.authz.can("tenant.customers.view");
  const canSeeStorage       = area.authz.can("tenant.subscription.view");
  const canViewUsers        = area.authz.can("tenant.users.view");
  const canViewRoles        = area.authz.can("tenant.roles.view");
  const canViewSupport      = area.authz.can("tenant.support.view");

  // Step 3: load live tenant-scoped data in parallel only for permitted widgets.
  const [summary, recent, customers, storageAnalytics, hasReadyBucket] = await Promise.all([
    canSeeRegistrations ? getRegistrationSummary(area.db) : Promise.resolve(null),
    canSeeRegistrations ? listRecentRegistrations(area.db, 5) : Promise.resolve([]),
    canSeeCustomers ? getCustomerSummary(area.db) : Promise.resolve(null),
    canSeeStorage ? getTenantStorageAnalytics(area.tenant.id) : Promise.resolve(null),
    canSeeStorage ? hasTenantReadyStorageBucket(area.tenant.id) : Promise.resolve(false),
  ]);

  const showStorageWidget = canSeeStorage && storageAnalytics !== null;
  const showWorkspaceRow  = canSeeRegistrations || canSeeCustomers;

  // Step 4: build secondary menu items matching the rendered page sections in DOM order.
  const menuItems: SecondaryMenuItem[] = [
    SECTIONS.storage,
    SECTIONS.analytics,
    SECTIONS.activity,
    SECTIONS.workspace,
  ];

  return (
    <>
      <PageHeading
        title={`Welcome back, ${area.user.name}`}
        description={`Here is an overview of your ${area.tenant.name} workspace.`}
        actions={showStorageWidget ? <IsolatedBucketBadge hasReadyBucket={hasReadyBucket} /> : undefined}
      />

      {area.authz.roleState !== "active" ? (
        <div className="px-4 lg:px-6">
          <NoActiveRoleNotice />
        </div>
      ) : null}

      <div className="min-w-0 px-4 lg:px-6">
        <SectionedLayout
          items={menuItems}
          variant="top"
          contentClassName="flex min-w-0 flex-col gap-4 md:gap-5"
        >
          {/* Tier 1 (Upper Front): Live Storage Analytics + Core KPIs & Storage Trend */}
          <section
            id={SECTIONS.storage.id}
            aria-labelledby={showStorageWidget ? `${SECTIONS.storage.id}-title` : undefined}
            aria-label={showStorageWidget ? undefined : "Storage and overview"}
            className="min-w-0"
          >
            {showStorageWidget ? (
              <div className="grid min-w-0 grid-cols-1 gap-4 md:gap-5 xl:grid-cols-12 xl:items-stretch">
                <div className="min-w-0 xl:col-span-7">
                  <TenantStorageWidget
                    analytics={storageAnalytics}
                    hasReadyBucket={hasReadyBucket}
                    headingId={`${SECTIONS.storage.id}-title`}
                  />
                </div>
                <div className="flex min-w-0 flex-col gap-4 md:gap-5 xl:col-span-5">
                  <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="min-w-0">
                      <UsersKpiBentoCard />
                    </div>
                    <div className="min-w-0">
                      <DomainsNotificationsKpiBentoCard />
                    </div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <StorageTrendCard />
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex min-w-0 flex-col gap-4 md:gap-5">
                <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  <div className="min-w-0">
                    <StorageSummaryKpiBentoCard analytics={null} />
                  </div>
                  <div className="min-w-0">
                    <UsersKpiBentoCard />
                  </div>
                  <div className="min-w-0 sm:col-span-2 xl:col-span-1">
                    <DomainsNotificationsKpiBentoCard />
                  </div>
                </div>
                <StorageTrendCard />
              </div>
            )}
          </section>

          {/* Tier 2: Quick Actions & User Donut (4 cols) + Hero Activity Line Chart (8 cols) */}
          <section
            id={SECTIONS.analytics.id}
            aria-labelledby={`${SECTIONS.analytics.id}-title`}
            className="min-w-0"
          >
            <div className="grid min-w-0 grid-cols-1 gap-4 md:gap-5 lg:grid-cols-12 lg:items-stretch">
              <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2 lg:col-span-4 lg:flex lg:flex-col">
                <div className="min-w-0">
                  <QuickActionsBentoCard
                    perms={{
                      canViewUsers,
                      canViewRoles,
                      canViewSubscription: canSeeStorage,
                      canViewSupport,
                    }}
                  />
                </div>
                <div className="min-w-0 lg:flex-1">
                  <UserAnalyticsCard />
                </div>
              </div>

              <div className="min-w-0 lg:col-span-8">
                <PlatformActivityCard headingId={`${SECTIONS.analytics.id}-title`} />
              </div>
            </div>
          </section>

          {/* Tier 3: Recent Activity Table (7 cols) + Monthly Bar Chart & Health (5 cols) */}
          <section
            id={SECTIONS.activity.id}
            aria-labelledby={`${SECTIONS.activity.id}-title`}
            className="min-w-0"
          >
            <div className="grid min-w-0 grid-cols-1 gap-4 md:gap-5 lg:grid-cols-12 lg:items-stretch">
              <div className="min-w-0 lg:col-span-7">
                <RecentActivityTableCard headingId={`${SECTIONS.activity.id}-title`} />
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2 lg:col-span-5 lg:flex lg:flex-col">
                <div className="min-w-0 lg:flex-1">
                  <MonthlyActivityCard />
                </div>
                <div className="min-w-0">
                  <DomainStorageHealthCard />
                </div>
              </div>
            </div>
          </section>

          {/* Tier 4: Recent Notifications & Live Permission-Gated Workspace Records */}
          <section
            id={SECTIONS.workspace.id}
            aria-label="Notifications and workspace records"
            className="min-w-0"
          >
            <div className="grid min-w-0 grid-cols-1 gap-4 md:gap-5 lg:grid-cols-12 lg:items-stretch">
              <div className={showWorkspaceRow ? "min-w-0 lg:col-span-5" : "min-w-0 lg:col-span-12"}>
                <RecentNotificationsCard />
              </div>

              {showWorkspaceRow ? (
                <div className="min-w-0 lg:col-span-7">
                  <LiveWorkspaceRecordsSection
                    summary={summary}
                    customers={customers}
                    recent={recent}
                    canSeeRegistrations={canSeeRegistrations}
                  />
                </div>
              ) : null}
            </div>
          </section>
        </SectionedLayout>
      </div>
    </>
  );
}

/**
 * Description: Render preserved live database-backed workspace widgets (`Pending approvals`,
 *   `Active customers`, and `Recent registrations`) inside the bottom Bento column.
 * Input: Registration summary, customer summary, recent registrations rows, and permission flag.
 * Output: Permission-filtered live cards and table with CountDetails popups.
 * Use case: TenantDashboardPage Tier 4.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
function LiveWorkspaceRecordsSection({
  summary,
  customers,
  recent,
  canSeeRegistrations,
}: {
  summary: RegistrationSummary | null;
  customers: CustomerSummary | null;
  recent: RegistrationRow[];
  canSeeRegistrations: boolean;
}) {
  const showKpiPair = summary !== null || customers !== null;

  return (
    <div className="flex h-full min-w-0 flex-col gap-4 md:gap-5">
      {showKpiPair ? (
        <div
          className={`grid min-w-0 grid-cols-1 gap-4 *:data-[slot=card]:h-full *:data-[slot=card]:justify-between *:data-[slot=card]:rounded-2xl *:data-[slot=card]:border-border/80 *:data-[slot=card]:bg-card *:data-[slot=card]:shadow-xs ${
            summary && customers ? "sm:grid-cols-2" : ""
          }`}
        >
          {summary ? (
            <SectionCard
              label="Pending approvals"
              value={<PendingApprovalsFigure summary={summary} />}
              badge={
                summary.pending > 0 ? (
                  <Badge variant="outline" className="gap-1">
                    <Clock aria-hidden="true" />
                    Needs review
                  </Badge>
                ) : undefined
              }
              footerTitle="Sign-ups waiting for your decision"
              footerDescription="Approve or reject them on the Registrations page"
            />
          ) : null}
          {customers ? (
            <SectionCard
              label="Active customers"
              value={<ActiveCustomersFigure customers={customers} />}
              footerTitle="Customer accounts that can log in"
              footerDescription="Approved sign-ups and customers you added"
            />
          ) : null}
        </div>
      ) : null}

      {canSeeRegistrations ? (
        <div className="min-w-0 flex-1">
          <RecentRegistrations rows={recent} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Description: Make the pending-approvals figure open its exact registrations (CLAUDE.md count transparency).
 * Input: The registration counts.
 * Output: The figure as a button opening the details popup with the calculation and the records.
 * Use case: LiveWorkspaceRecordsSection (`tenant.registrations.view`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-17
 */
function PendingApprovalsFigure({ summary }: { summary: RegistrationSummary }) {
  const value = summary.pending;
  const title = "Pending approvals";

  return (
    <CountDetails
      label={`${title}: ${value}. Show the registrations behind this figure.`}
      title={title}
      calculation={`Registrations whose status is Pending, including those whose applicant asked for a new review. Currently ${value}.`}
      records={<RegistrationRecords filter="pending" caption={title} loadRecords={loadTenantRegistrationRecordsAction} />}
      className="text-2xl font-bold tracking-tight tabular-nums"
    >
      {value}
    </CountDetails>
  );
}

/**
 * Description: Make the active-customers figure open its exact customers (CLAUDE.md count transparency).
 * Input: The customer counts.
 * Output: The figure as a button opening the details popup with the calculation
 *   and the active main customers (sign-ups and customers added by the tenant).
 * Use case: LiveWorkspaceRecordsSection (`tenant.customers.view`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-17
 * Last modified: 2026-10-17
 */
function ActiveCustomersFigure({ customers }: { customers: CustomerSummary }) {
  const value = customers.active;
  const title = "Active customers";

  return (
    <CountDetails
      label={`${title}: ${value}. Show the customers behind this figure.`}
      title={title}
      calculation={`Main customers whose status is Active — approved sign-ups and customers you added (sub-customers are not counted). Currently ${value}.`}
      records={<CustomerRecords filter="active" caption={title} loadRecords={loadTenantCustomerRecordsAction} />}
      className="text-2xl font-bold tracking-tight tabular-nums"
    >
      {value}
    </CountDetails>
  );
}

/**
 * Description: Render the newest registrations table card (`tenant.registrations.view`).
 * Input: Up to five newest registrations.
 * Output: A table (applicant, type, submitted, status) with "View all", or an
 *   empty state when nobody has signed up yet.
 * Use case: LiveWorkspaceRecordsSection (`tenant.registrations.view` only).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-12-08
 */
function RecentRegistrations({ rows }: { rows: RegistrationRow[] }) {
  return (
    <Card className="flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border-border/80 bg-card shadow-xs">
      <CardHeader>
        <CardTitle>
          <h2 id={`${SECTIONS.workspace.id}-title`} className="text-base font-semibold tracking-tight">
            Recent registrations
          </h2>
        </CardTitle>
        <CardDescription className="text-xs">The newest sign-up requests on your portal.</CardDescription>
        <CardAction>
          <Button asChild variant="outline" size="sm">
            <Link href={TENANT_REGISTRATIONS_PATH}>
              View all
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="min-w-0">
        {rows.length === 0 ? (
          <EmptyState
            size="sm"
            icon="user"
            title="No registrations yet"
            description="When accounts sign up on your portal, they appear here."
          />
        ) : (
          <div className="w-full min-w-0 overflow-x-auto rounded-xl border border-border/80">
            <Table>
              <TableCaption className="sr-only">Recent registrations</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Applicant</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="font-medium">{row.fullName}</TableCell>
                    <TableCell>{accountTypeLabel(row.accountType)}</TableCell>
                    <TableCell className="whitespace-nowrap">{formatRegistrationDate(row.createdAt)}</TableCell>
                    <TableCell>
                      <RegistrationStatusBadge status={row.status} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
