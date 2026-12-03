import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { SupportTicketsTable } from "@/components/support/support-tickets-table";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { getSupportFilterOptions, parseTicketListSearchParams } from "@/lib/support/action-helpers";
import { resolvePlatformSupportActor } from "@/lib/support/auth";
import { listSupportTickets } from "@/lib/support/ticket-service";
import { PageHeader } from "../../_components/page-header";

export const metadata: Metadata = { title: "All Support Tickets" };

/**
 * Description: Paginated, filterable Platform Owner ticket directory across authorized tenants.
 * Input: URL search params (q, status, categoryId, priority, assignedOwnerId, assigned, awaiting, from, to, sortBy, page).
 * Output: SupportTicketsTable displaying Tenant/Creator/Assignment/Status details and live unread counts.
 * Use case: `/platform/support/tickets`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export default async function PlatformSupportTicketsPage({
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

  const rawParams = searchParams ? await searchParams : {};
  const { tableFilters, serviceFilters } = parseTicketListSearchParams(rawParams);

  const [listing, filterOptions] = await Promise.all([
    listSupportTickets(actor, serviceFilters),
    getSupportFilterOptions("platform", null, true),
  ]);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        backHref="/platform/support"
        backLabel="Support Dashboard"
        eyebrow="Support Operations"
        title="All Support Tickets"
        description={
          actor.canViewAll
            ? "Viewing all support tickets submitted across every tenant platform."
            : "Viewing support tickets assigned to you."
        }
        actions={
          actor.canConfig ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/platform/support/settings">Support Configuration</Link>
            </Button>
          ) : undefined
        }
      />

      <SupportTicketsTable
        basePath="/platform/support/tickets"
        detailBasePath="/platform/support/tickets"
        showTenantColumn
        showCreatorColumn
        rows={listing.items}
        total={listing.total}
        page={listing.page}
        pageSize={20}
        totalPages={listing.pageCount}
        filterOptions={filterOptions}
        currentFilters={tableFilters}
      />
    </div>
  );
}
