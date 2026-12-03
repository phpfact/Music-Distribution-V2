import type { Metadata } from "next";
import { AccessDenied } from "@/components/shared";
import { DynamicTicketForm } from "@/components/support/dynamic-ticket-form";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { requireTenantAccess } from "@/lib/authz/workspace";
import { resolveTenantSupportActor } from "@/lib/support/auth";
import { getActiveSupportFormConfig } from "@/lib/support/config-service";
import { TENANT_DASHBOARD_PATH, TENANT_SUPPORT_PATH } from "../../navigation";
import { tenantCreateTicketAction } from "../actions";

export const metadata: Metadata = { title: "Create Support Ticket" };

/**
 * Description: Dynamic Support Ticket creation page for Tenant Admins (Scenario 1) and Sub-Tenants (Scenario 2).
 * Input: None (loads active config for `platform` when primary Tenant Admin or exclusive `tenant` config for Sub-Tenant).
 * Output: DynamicTicketForm driven strictly by active categories, dropdown options, and custom fields.
 * Use case: `/tenant/support/new`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export default async function TenantNewSupportTicketPage() {
  const area = await requireTenantAccess();
  if (!area.authz.can("tenant.support.create")) {
    return (
      <div className="px-4 lg:px-6">
        <AccessDenied homeHref={TENANT_DASHBOARD_PATH} />
      </div>
    );
  }

  const actor = await resolveTenantSupportActor();
  if (!actor || !actor.canCreate) {
    return (
      <div className="px-4 lg:px-6">
        <AccessDenied homeHref={TENANT_DASHBOARD_PATH} />
      </div>
    );
  }

  const configScope = actor.isPrimary ? "platform" : "tenant";
  const config      = await getActiveSupportFormConfig(
    configScope,
    configScope === "platform" ? null : actor.tenantId,
  );

  return (
    <div className="flex flex-col gap-5 px-4 lg:px-6">
      <PageHeader
        backHref={TENANT_SUPPORT_PATH}
        backLabel="Support Center"
        eyebrow={area.tenant.name}
        title="New Support Ticket"
        description="Submit a detailed request with categories, custom fields, and screenshots or documents."
      />

      <DynamicTicketForm
        panel="tenant"
        config={config}
        scopeNotice={
          actor.isPrimary
            ? "Your request will be handled directly by the Platform Support Team."
            : "Your request can be handled by both your Workspace Admin Team and the Platform Support Team."
        }
        cancelHref={TENANT_SUPPORT_PATH}
        ticketDetailBasePath={TENANT_SUPPORT_PATH}
        submitAction={tenantCreateTicketAction}
      />
    </div>
  );
}
