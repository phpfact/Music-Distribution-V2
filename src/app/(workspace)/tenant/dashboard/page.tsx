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
  overview:  { id: "dashboard-overview", label: "Overview" },
  analytics: { id: "dashboard-analytics", label: "Analytics" },
  storage:   { id: "dashboard-storage", label: "Storage" },
  activity:  { id: "dashboard-recent-activity", label: "Recent activity" },
  workspace: { id: "dashboard-workspace-records", label: "Workspace records" },
} as const;

/**
 * Description: Render the redesigned Tenant Panel Dashboard in a responsive,
 *   multi-proportion SaaS Bento Grid layout.
 * Input: None (tenant from Host header, user and privileges from tenant session).
 * Output: Welcome heading; role notice if inactive; top Overview Bento KPI strip;
 *   Analytics Bento tier (User Analytics Donut + 7-day Activity Line chart);
 *   Storage Bento tier (live isolated MinIO bucket allocation when permitted +
 *   Storage Usage Area chart + Monthly Activity Bar chart); Operations Bento tier
 *   (responsive Recent Activity table + Domain & Storage Health + Recent Notifications);
 *   and permission-gated live workspace records (`Pending approvals`, `Active customers`,
 *   `Recent registrations`).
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

  const showStorageWidget   = canSeeStorage && storageAnalytics !== null;
  const showWorkspaceRow    = canSeeRegistrations || canSeeCustomers;

  // Step 4: build secondary menu items matching the rendered page sections in DOM order.
  const menuItems: SecondaryMenuItem[] = [
    SECTIONS.overview,
    SECTIONS.analytics,
    SECTIONS.storage,
    SECTIONS.activity,
  ];
  if (showWorkspaceRow) menuItems.push(SECTIONS.workspace);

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

      <div className="px-4 lg:px-6">
        <SectionedLayout
          items={menuItems}
          variant="top"
          contentClassName="grid grid-cols-1 gap-4 md:gap-5 @5xl/main:grid-cols-12"
        >
          {/* Tier 1: Overview Bento Strip (Quick Actions + Varied KPI Tiles) */}
          <section
            id={SECTIONS.overview.id}
            aria-label="Overview"
            className="@5xl/main:col-span-12"
          >
            <div className="grid grid-cols-1 gap-4 md:gap-5 @xl/main:grid-cols-6 @5xl/main:grid-cols-12">
              <div className="@xl/main:col-span-3 @5xl/main:col-span-4">
                <QuickActionsBentoCard
                  perms={{
                    canViewUsers,
                    canViewRoles,
                    canViewSubscription: canSeeStorage,
                    canViewSupport,
                  }}
                />
              </div>
              <div className="@xl/main:col-span-3 @5xl/main:col-span-3">
                <UsersKpiBentoCard />
              </div>
              <div className="@xl/main:col-span-3 @5xl/main:col-span-2">
                <DomainsNotificationsKpiBentoCard />
              </div>
              <div className="@xl/main:col-span-3 @5xl/main:col-span-3">
                <StorageSummaryKpiBentoCard analytics={storageAnalytics} />
              </div>
            </div>
          </section>

          {/* Tier 2: Featured Analytics Bento (User Donut 5 cols + Activity Line Chart 7 cols) */}
          <section
            id={SECTIONS.analytics.id}
            aria-labelledby={`${SECTIONS.analytics.id}-title`}
            className="@5xl/main:col-span-12"
          >
            <div className="grid grid-cols-1 gap-4 md:gap-5 @xl/main:grid-cols-6 @5xl/main:grid-cols-12">
              <div className="@xl/main:col-span-6 @5xl/main:col-span-5">
                <UserAnalyticsCard />
              </div>
              <div className="@xl/main:col-span-6 @5xl/main:col-span-7">
                <PlatformActivityCard headingId={`${SECTIONS.analytics.id}-title`} />
              </div>
            </div>
          </section>

          {/* Tier 3: Storage Analytics & Monthly Activity Bento */}
          <section
            id={SECTIONS.storage.id}
            aria-labelledby={showStorageWidget ? `${SECTIONS.storage.id}-title` : undefined}
            aria-label={showStorageWidget ? undefined : "Storage and monthly activity"}
            className="@5xl/main:col-span-12"
          >
            {showStorageWidget ? (
              <div className="grid grid-cols-1 gap-4 md:gap-5 @5xl/main:grid-cols-12 @5xl/main:items-stretch">
                <div className="@5xl/main:col-span-7">
                  <TenantStorageWidget
                    analytics={storageAnalytics}
                    hasReadyBucket={hasReadyBucket}
                    headingId={`${SECTIONS.storage.id}-title`}
                  />
                </div>
                <div className="flex flex-col gap-4 md:gap-5 @5xl/main:col-span-5">
                  <StorageTrendCard />
                  <MonthlyActivityCard />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:gap-5 @xl/main:grid-cols-6 @5xl/main:grid-cols-12">
                <div className="@xl/main:col-span-3 @5xl/main:col-span-6">
                  <StorageTrendCard />
                </div>
                <div className="@xl/main:col-span-3 @5xl/main:col-span-6">
                  <MonthlyActivityCard />
                </div>
              </div>
            )}
          </section>

          {/* Tier 4: Operations Bento (Recent Activity Table 7 cols + Health & Notifications 5 cols) */}
          <section
            id={SECTIONS.activity.id}
            aria-labelledby={`${SECTIONS.activity.id}-title`}
            className="@5xl/main:col-span-12"
          >
            <div className="grid grid-cols-1 gap-4 md:gap-5 @5xl/main:grid-cols-12 @5xl/main:items-stretch">
              <div className="@5xl/main:col-span-7">
                <RecentActivityTableCard headingId={`${SECTIONS.activity.id}-title`} />
              </div>
              <div className="flex flex-col gap-4 md:gap-5 @5xl/main:col-span-5">
                <DomainStorageHealthCard />
                <RecentNotificationsCard />
              </div>
            </div>
          </section>

          {/* Tier 5: Live Permission-Gated Workspace Records (Preserved Existing Functionality) */}
          {showWorkspaceRow ? (
            <section
              id={SECTIONS.workspace.id}
              aria-label="Workspace records"
              className="@5xl/main:col-span-12"
            >
              <LiveWorkspaceRecordsSection
                summary={summary}
                customers={customers}
                recent={recent}
                canSeeRegistrations={canSeeRegistrations}
              />
            </section>
          ) : null}
        </SectionedLayout>
      </div>
    </>
  );
}

/**
 * Description: Render preserved live database-backed workspace widgets (`Pending approvals`,
 *   `Active customers`, and `Recent registrations`) inside a balanced Bento row.
 * Input: Registration summary, customer summary, recent registrations rows, and permission flag.
 * Output: Permission-filtered live cards and table with CountDetails popups.
 * Use case: TenantDashboardPage Tier 5.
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
  if (!canSeeRegistrations && customers) {
    return (
      <div className="*:data-[slot=card]:rounded-2xl *:data-[slot=card]:border-border/80 *:data-[slot=card]:bg-card *:data-[slot=card]:shadow-xs">
        <SectionCard
          label="Active customers"
          value={<ActiveCustomersFigure customers={customers} />}
          footerTitle="Customer accounts that can log in"
          footerDescription="Approved sign-ups and customers you added"
        />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 md:gap-5 @5xl/main:grid-cols-12 @5xl/main:items-stretch">
      <div className="flex flex-col gap-4 md:gap-5 *:data-[slot=card]:flex-1 *:data-[slot=card]:justify-between *:data-[slot=card]:rounded-2xl *:data-[slot=card]:border-border/80 *:data-[slot=card]:bg-card *:data-[slot=card]:shadow-xs @5xl/main:col-span-4">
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

      {canSeeRegistrations ? (
        <div className="@5xl/main:col-span-8">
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
      className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl"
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
      className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl"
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
    <Card className="flex h-full flex-col rounded-2xl border-border/80 bg-card shadow-xs">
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
      <CardContent>
        {rows.length === 0 ? (
          <EmptyState
            size="sm"
            icon="user"
            title="No registrations yet"
            description="When accounts sign up on your portal, they appear here."
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border/80">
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
