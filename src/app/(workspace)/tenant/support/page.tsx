import type { Metadata } from "next";
import Link from "next/link";
import { Plus, Settings } from "lucide-react";
import { AccessDenied } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { SupportTicketsTable } from "@/components/support/support-tickets-table";
import { requireTenantAccess } from "@/lib/authz/workspace";
import { getSupportFilterOptions, parseTicketListSearchParams } from "@/lib/support/action-helpers";
import { resolveTenantSupportActor } from "@/lib/support/auth";
import { listSupportTickets } from "@/lib/support/ticket-service";
import {
  TENANT_DASHBOARD_PATH,
  TENANT_SUPPORT_NEW_PATH,
  TENANT_SUPPORT_PATH,
  TENANT_SUPPORT_SETTINGS_PATH,
} from "../navigation";

export const metadata: Metadata = { title: "Support Center" };

/**
 * Description: Tenant Workspace Support Center ticket listing & overview.
 * Input: Optional URL search/filter parameters.
 * Output: Accessible SupportTicketsTable scoped strictly to tickets visible to this Tenant Admin or Sub-Tenant.
 * Use case: `/tenant/support`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export default async function TenantSupportPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const area = await requireTenantAccess();
  if (!area.authz.can("tenant.support.view")) {
    return (
      <div className="px-4 lg:px-6">
        <AccessDenied homeHref={TENANT_DASHBOARD_PATH} />
      </div>
    );
  }

  const actor = await resolveTenantSupportActor();
  if (!actor) {
    return (
      <div className="px-4 lg:px-6">
        <AccessDenied homeHref={TENANT_DASHBOARD_PATH} />
      </div>
    );
  }

  const rawParams = searchParams ? await searchParams : {};
  const { tableFilters, serviceFilters } = parseTicketListSearchParams(rawParams);

  const [listing, tenantFilters, platformFilters] = await Promise.all([
    listSupportTickets(actor, serviceFilters),
    getSupportFilterOptions("tenant", actor.tenantId, false),
    actor.isPrimary ? getSupportFilterOptions("platform", null, false) : Promise.resolve(null),
  ]);

  const filterOptions = {
    categories: platformFilters
      ? [...platformFilters.categories, ...tenantFilters.categories]
      : tenantFilters.categories,
    priorities: platformFilters
      ? [...platformFilters.priorities, ...tenantFilters.priorities]
      : tenantFilters.priorities,
  };

  return (
    <div className="flex flex-col gap-5 px-4 lg:px-6">
      <PageHeader
        eyebrow={area.tenant.name}
        title="Support Center"
        description={
          actor.isPrimary
            ? "Raise tickets with the Platform Team or view and manage tickets from your Sub-Tenants and Customers."
            : "Create and track your support requests and live conversations."
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {actor.canConfig ? (
              <Button asChild variant="outline" size="sm" className="gap-1.5">
                <Link href={TENANT_SUPPORT_SETTINGS_PATH}>
                  <Settings aria-hidden="true" className="size-4" />
                  Support Settings
                </Link>
              </Button>
            ) : null}
            {actor.canCreate ? (
              <Button asChild size="sm" className="gap-1.5">
                <Link href={TENANT_SUPPORT_NEW_PATH}>
                  <Plus aria-hidden="true" className="size-4" />
                  New Support Ticket
                </Link>
              </Button>
            ) : null}
          </div>
        }
      />

      <SupportTicketsTable
        basePath={TENANT_SUPPORT_PATH}
        detailBasePath={TENANT_SUPPORT_PATH}
        newTicketHref={actor.canCreate ? TENANT_SUPPORT_NEW_PATH : undefined}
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
