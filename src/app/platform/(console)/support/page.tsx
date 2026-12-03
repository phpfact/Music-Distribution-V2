import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SupportCreatorTypeBadge, SupportStatusBadge, SupportToneBadge } from "@/components/support/support-badges";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { formatDateRangeSummary, parseDateRangeParams } from "@/lib/platform/date-range";
import { resolvePlatformSupportActor } from "@/lib/support/auth";
import { getPlatformSupportDashboard } from "@/lib/support/ticket-service";
import { DateRangeFilter } from "../_components/date-range-filter";
import { EmptyState } from "../_components/empty-state";
import { PageHeader } from "../_components/page-header";
import { StatCard } from "../_components/stat-card";

export const metadata: Metadata = { title: "Support Management" };

function TicketMiniList({
  items,
  emptyTitle,
  emptyDescription,
}: {
  items: Awaited<ReturnType<typeof getPlatformSupportDashboard>>["recentCreated"];
  emptyTitle: string;
  emptyDescription: string;
}) {
  if (items.length === 0) {
    return <EmptyState icon="life-buoy" size="sm" title={emptyTitle} description={emptyDescription} />;
  }

  return (
    <ul className="divide-y divide-border">
      {items.map((t) => (
        <li key={t.id} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                href={`/platform/support/tickets/${t.id}`}
                className="font-mono text-xs font-semibold text-primary hover:underline"
              >
                {t.ticketNumber}
              </Link>
              <SupportStatusBadge status={t.status} />
              {t.priorityName ? <SupportToneBadge label={t.priorityName} tone={t.priorityTone} /> : null}
              {t.unreadCount > 0 ? (
                <Badge variant="default" className="h-4 rounded-full px-1.5 text-[10px]">
                  {t.unreadCount} unread
                </Badge>
              ) : null}
            </div>
            <Link
              href={`/platform/support/tickets/${t.id}`}
              className="mt-1 line-clamp-1 block text-sm font-medium text-fg hover:text-primary"
            >
              {t.subject}
            </Link>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
              <span>{t.tenantName}</span>
              <span>·</span>
              <span>{t.creatorName}</span>
              <SupportCreatorTypeBadge creatorType={t.creatorType} />
            </div>
          </div>
          <Button asChild variant="outline" size="sm" className="shrink-0">
            <Link href={`/platform/support/tickets/${t.id}`}>Open</Link>
          </Button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Description: Platform Owner Support Management Dashboard with operational KPIs, queues, and activity feed.
 * Input: Optional URL search params (`from`, `to` date range).
 * Output: Protected Support Dashboard gated by `platform.support.view`.
 * Use case: `/platform/support`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export default async function PlatformSupportDashboardPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { access } = await requirePlatformAccess();
  if (!access.can("platform.support.view")) {
    return <AccessDenied homeHref="/platform/dashboard" />;
  }

  const actor = await resolvePlatformSupportActor();
  if (!actor) {
    return <AccessDenied homeHref="/platform/dashboard" />;
  }

  const rawParams  = searchParams ? await searchParams : {};
  const dateRange  = parseDateRangeParams(rawParams);
  const rangeLabel = formatDateRangeSummary(dateRange);
  const dashboard  = await getPlatformSupportDashboard(actor, dateRange);
  const { stats }  = dashboard;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Platform Support Operations"
        title="Support Dashboard"
        description={
          rangeLabel
            ? `Real-time support queue metrics and recent conversations (${rangeLabel}).`
            : "Monitor incoming tenant and customer tickets, live assignments, unread conversations, and team responsiveness."
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <DateRangeFilter basePath="/platform/support" from={dateRange.from} to={dateRange.to} />
            <Button asChild variant="outline" size="sm">
              <Link href="/platform/support/tickets">View All Tickets</Link>
            </Button>
            {actor.canConfig ? (
              <Button asChild size="sm">
                <Link href="/platform/support/settings">Support Configuration</Link>
              </Button>
            ) : null}
          </div>
        }
      />

      {/* Operational Statistics with Clickable Count Details */}
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Total Tickets"
          icon="life-buoy"
          value={stats.total}
          note={rangeLabel ?? "All accessible support requests"}
          details={{
            title: "Total Tickets",
            calculation: "All support tickets visible to your Platform Owner role.",
            records: <TicketMiniList items={dashboard.recentCreated} emptyTitle="No tickets" emptyDescription="No support tickets found." />,
          }}
        />
        <StatCard
          label="New / Pending / In Progress"
          icon="activity"
          value={stats.newCount + stats.pendingCount + stats.inProgressCount}
          note={`${stats.newCount} new · ${stats.pendingCount} pending · ${stats.inProgressCount} in progress`}
          details={{
            title: "Active Open Queue",
            calculation: "Sum of New, Pending, and In Progress tickets.",
            records: <TicketMiniList items={dashboard.awaitingResponse} emptyTitle="Queue clear" emptyDescription="All visible tickets are resolved." />,
          }}
        />
        <StatCard
          label="Unassigned Tickets"
          icon="alert-triangle"
          value={stats.unassignedCount}
          note="Awaiting Platform Owner assignment"
          details={{
            title: "Unassigned Support Tickets",
            calculation: "Open tickets without an assigned Platform Owner.",
            records: (
              <div className="flex flex-col gap-2">
                <TicketMiniList
                  items={dashboard.recentCreated.filter((t) => !t.assignedOwnerId)}
                  emptyTitle="All tickets assigned"
                  emptyDescription="Every ticket in this preview currently has an owner."
                />
                <Button asChild size="sm" variant="outline" className="self-end">
                  <Link href="/platform/support/tickets?assigned=unassigned">Filter Unassigned</Link>
                </Button>
              </div>
            ),
          }}
        />
        <StatCard
          label="Assigned to Me"
          icon="user"
          value={stats.assignedToMeCount}
          note={`${stats.unreadConversationsCount} unread conversations`}
          details={{
            title: "Assigned to You",
            calculation: "Open or active tickets directly assigned to your owner account.",
            records: <TicketMiniList items={dashboard.assignedToMe} emptyTitle="None assigned" emptyDescription="No tickets are assigned to you right now." />,
          }}
        />
      </dl>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          { label: "New", count: stats.newCount, status: "new" },
          { label: "Pending", count: stats.pendingCount, status: "pending" },
          { label: "In Progress", count: stats.inProgressCount, status: "in_progress" },
          { label: "Settled", count: stats.settledCount, status: "settled" },
          { label: "Rejected", count: stats.rejectedCount, status: "rejected" },
        ].map((tile) => (
          <Link
            key={tile.status}
            href={`/platform/support/tickets?status=${tile.status}`}
            className="rounded-lg border border-border bg-card px-3.5 py-2.5 transition-colors hover:border-primary/40 hover:bg-muted/30"
          >
            <p className="text-xs text-fg-muted">{tile.label}</p>
            <p className="mt-0.5 text-lg font-semibold tabular-nums text-fg">{tile.count}</p>
          </Link>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="shadow-xs">
          <CardHeader className="flex flex-row items-center justify-between pb-3">
            <div>
              <CardTitle className="text-base">Awaiting Support Response</CardTitle>
              <CardDescription>Open tickets waiting on first or next reply.</CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm">
              <Link href="/platform/support/tickets?awaiting=1">See all</Link>
            </Button>
          </CardHeader>
          <CardContent>
            <TicketMiniList
              items={dashboard.awaitingResponse}
              emptyTitle="No tickets awaiting response"
              emptyDescription="Great job — all open tickets have an active response."
            />
          </CardContent>
        </Card>

        <Card className="shadow-xs">
          <CardHeader className="flex flex-row items-center justify-between pb-3">
            <div>
              <CardTitle className="text-base">Assigned to You</CardTitle>
              <CardDescription>Conversations you currently own.</CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm">
              <Link href="/platform/support/tickets?assigned=me">See all</Link>
            </Button>
          </CardHeader>
          <CardContent>
            <TicketMiniList
              items={dashboard.assignedToMe}
              emptyTitle="No tickets assigned to you"
              emptyDescription="Tickets assigned to you will show up here for fast access."
            />
          </CardContent>
        </Card>

        <Card className="shadow-xs">
          <CardHeader className="flex flex-row items-center justify-between pb-3">
            <div>
              <CardTitle className="text-base">Recently Created Tickets</CardTitle>
              <CardDescription>Latest requests submitted across all tenants.</CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm">
              <Link href="/platform/support/tickets?sortBy=createdAt">Browse</Link>
            </Button>
          </CardHeader>
          <CardContent>
            <TicketMiniList
              items={dashboard.recentCreated}
              emptyTitle="No recent tickets"
              emptyDescription="Newly created support requests will appear here."
            />
          </CardContent>
        </Card>

        <Card className="shadow-xs">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Recent Support Activity</CardTitle>
            <CardDescription>Assignments, status changes, and reopen events.</CardDescription>
          </CardHeader>
          <CardContent>
            {dashboard.recentActivities.length === 0 ? (
              <EmptyState
                icon="clock"
                size="sm"
                title="No recent activity"
                description="Ticket lifecycle events and assignment logs will stream here."
              />
            ) : (
              <ul className="space-y-2.5 text-xs">
                {dashboard.recentActivities.map((act) => (
                  <li key={act.id} className="border-l-2 border-primary/40 pl-3">
                    <div className="flex items-center justify-between gap-2">
                      <Link
                        href={`/platform/support/tickets/${act.ticketId}`}
                        className="font-mono font-semibold text-primary hover:underline"
                      >
                        {act.ticketNumber}
                      </Link>
                      <span className="text-fg-muted">{new Date(act.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="mt-0.5 text-fg">{act.description}</p>
                    <p className="text-fg-muted">By {act.performedByName}</p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
