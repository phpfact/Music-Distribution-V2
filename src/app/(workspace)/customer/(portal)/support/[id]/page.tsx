import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/shared";
import { TicketDetailWorkspace } from "@/components/support/ticket-detail-workspace";
import { requireCustomerAccess } from "@/lib/authz/workspace";
import { resolveCustomerSupportActor } from "@/lib/support/auth";
import { listSupportMessages } from "@/lib/support/chat-service";
import { getActiveSupportFormConfig } from "@/lib/support/config-service";
import { getSupportTicketDetail } from "@/lib/support/ticket-service";
import { CUSTOMER_DASHBOARD_PATH, CUSTOMER_SUPPORT_PATH } from "../../navigation";
import { customerRequestReopenAction } from "../actions";

export const metadata: Metadata = { title: "Support Conversation" };

/**
 * Description: Customer Portal ticket detail & real-time live chat workspace.
 * Input: Route parameter `id` (ticket UUID).
 * Output: TicketDetailWorkspace strictly verifying Customer / Sub-Customer ownership before rendering.
 * Use case: `/customer/support/[id]`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export default async function CustomerSupportTicketDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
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

  const { id } = await params;
  const detail = await getSupportTicketDetail(actor, id);
  if (!detail) notFound();

  const [msgPage, activeCfg] = await Promise.all([
    listSupportMessages(actor, id),
    getActiveSupportFormConfig("tenant", detail.tenantInfo.id),
  ]);
  if (!msgPage.ok) notFound();

  async function reqReopen(reason: string) {
    "use server";
    return customerRequestReopenAction(id, reason);
  }

  return (
    <div className="px-4 lg:px-6">
      <TicketDetailWorkspace
        panel="customer"
        detail={detail}
        initialMessages={msgPage.messages}
        initialHasMoreOlder={msgPage.hasMoreOlder}
        initialNextCursor={msgPage.nextCursor}
        initialFirstUnreadMessageId={msgPage.firstUnreadMessageId}
        attachmentSettings={activeCfg.settings}
        backHref={CUSTOMER_SUPPORT_PATH}
        backLabel="Support Center"
        showTenantCard={false}
        showCreatorCard={actor.parentCustomerId === null}
        requestReopenAction={detail.capabilities.canRequestReopen ? reqReopen : undefined}
      />
    </div>
  );
}
