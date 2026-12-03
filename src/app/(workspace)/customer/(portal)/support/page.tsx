import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { AccessDenied } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { SupportTicketsTable } from "@/components/support/support-tickets-table";
import { requireCustomerAccess } from "@/lib/authz/workspace";
import { getSupportFilterOptions, parseTicketListSearchParams } from "@/lib/support/action-helpers";
import { resolveCustomerSupportActor } from "@/lib/support/auth";
import { listSupportTickets } from "@/lib/support/ticket-service";
import {
  CUSTOMER_DASHBOARD_PATH,
  CUSTOMER_SUPPORT_NEW_PATH,
  CUSTOMER_SUPPORT_PATH,
} from "../navigation";

export const metadata: Metadata = { title: "Support Center" };

/**
 * Description: Customer & Sub-Customer Support Center ticket listing & overview.
 * Input: Optional URL search/filter parameters.
 * Output: Accessible SupportTicketsTable scoped strictly to Customer's own (plus Sub-Customers' if primary) tickets.
 * Use case: `/customer/support`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export default async function CustomerSupportPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const area = await requireCustomerAccess();
  if (!area.authz.can("customer.support.view")) {
    return (
      <div className="px-4 lg:px-6">
        <AccessDenied homeHref={CUSTOMER_DASHBOARD_PATH} />
      </div>
    );
  }

  const actor = await resolveCustomerSupportActor();
  if (!actor) {
    return (
      <div className="px-4 lg:px-6">
        <AccessDenied homeHref={CUSTOMER_DASHBOARD_PATH} />
      </div>
    );
  }

  const rawParams = searchParams ? await searchParams : {};
  const { tableFilters, serviceFilters } = parseTicketListSearchParams(rawParams);

  const [listing, filterOptions] = await Promise.all([
    listSupportTickets(actor, serviceFilters),
    getSupportFilterOptions("tenant", actor.tenantId, false),
  ]);

  const isMainCustomer = actor.parentCustomerId === null;

  return (
    <div className="flex flex-col gap-5 px-4 lg:px-6">
      <PageHeader
        eyebrow={area.tenant.name}
        title="Support Center"
        description={
          isMainCustomer
            ? "Track your support tickets and assist your Sub-Customers' support requests in real time."
            : "Raise support requests and chat directly with our support team in real time."
        }
        actions={
          actor.canCreate ? (
            <Button asChild size="sm" className="gap-1.5">
              <Link href={CUSTOMER_SUPPORT_NEW_PATH}>
                <Plus aria-hidden="true" className="size-4" />
                New Support Ticket
              </Link>
            </Button>
          ) : undefined
        }
      />

      <SupportTicketsTable
        basePath={CUSTOMER_SUPPORT_PATH}
        detailBasePath={CUSTOMER_SUPPORT_PATH}
        newTicketHref={actor.canCreate ? CUSTOMER_SUPPORT_NEW_PATH : undefined}
        showCreatorColumn={isMainCustomer}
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
