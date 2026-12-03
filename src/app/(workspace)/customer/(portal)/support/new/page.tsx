import type { Metadata } from "next";
import { AccessDenied } from "@/components/shared";
import { DynamicTicketForm } from "@/components/support/dynamic-ticket-form";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { requireCustomerAccess } from "@/lib/authz/workspace";
import { resolveCustomerSupportActor } from "@/lib/support/auth";
import { getActiveSupportFormConfig } from "@/lib/support/config-service";
import { CUSTOMER_DASHBOARD_PATH, CUSTOMER_SUPPORT_PATH } from "../../navigation";
import { customerCreateTicketAction } from "../actions";

export const metadata: Metadata = { title: "Create Support Ticket" };

/**
 * Description: Dynamic Support Ticket creation page for Customer and Sub-Customer accounts.
 * Input: None (loads active configuration exclusively from the caller's Tenant scope).
 * Output: DynamicTicketForm gated by `customer.support.create`.
 * Use case: `/customer/support/new`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export default async function CustomerNewSupportTicketPage() {
  const area = await requireCustomerAccess();
  if (!area.authz.can("customer.support.create")) {
    return (
      <div className="px-4 lg:px-6">
        <AccessDenied homeHref={CUSTOMER_DASHBOARD_PATH} />
      </div>
    );
  }

  const actor = await resolveCustomerSupportActor();
  if (!actor || !actor.canCreate) {
    return (
      <div className="px-4 lg:px-6">
        <AccessDenied homeHref={CUSTOMER_DASHBOARD_PATH} />
      </div>
    );
  }

  const config = await getActiveSupportFormConfig("tenant", actor.tenantId);

  return (
    <div className="flex flex-col gap-5 px-4 lg:px-6">
      <PageHeader
        backHref={CUSTOMER_SUPPORT_PATH}
        backLabel="Support Center"
        eyebrow={area.tenant.name}
        title="New Support Ticket"
        description="Describe your question or issue and attach screenshots or supporting files."
      />

      <DynamicTicketForm
        panel="customer"
        config={config}
        scopeNotice="Your support request will be visible to both your Workspace Support Team and the Platform Support Team."
        cancelHref={CUSTOMER_SUPPORT_PATH}
        ticketDetailBasePath={CUSTOMER_SUPPORT_PATH}
        submitAction={customerCreateTicketAction}
      />
    </div>
  );
}
