import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/shared";
import { TicketDetailWorkspace } from "@/components/support/ticket-detail-workspace";
import { requireTenantAccess } from "@/lib/authz/workspace";
import { resolveTenantSupportActor } from "@/lib/support/auth";
import { listSupportMessages } from "@/lib/support/chat-service";
import { getActiveSupportFormConfig } from "@/lib/support/config-service";
import { getSupportTicketDetail } from "@/lib/support/ticket-service";
import { TENANT_DASHBOARD_PATH, TENANT_SUPPORT_PATH } from "../../navigation";
import {
  tenantAssignStaffAction,
  tenantRequestReopenAction,
  tenantUpdateTicketStatusAction,
} from "../actions";

export const metadata: Metadata = { title: "Support Conversation" };

/**
 * Description: Tenant Workspace ticket detail & real-time chat workspace.
 * Input: Route param `id` (ticket UUID).
 * Output: TicketDetailWorkspace enforcing Scenario 1 vs Scenario 2 tier access and internal staff management.
 * Use case: `/tenant/support/[id]`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export default async function TenantSupportTicketDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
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

  const { id } = await params;
  const detail = await getSupportTicketDetail(actor, id);
  if (!detail) notFound();

  const [msgPage, activeCfg] = await Promise.all([
    listSupportMessages(actor, id),
    getActiveSupportFormConfig(
      detail.ticket.configScope,
      detail.ticket.configScope === "platform" ? null : detail.tenantInfo.id,
    ),
  ]);
  if (!msgPage.ok) notFound();

  async function assignStaff(userId: string | null, reason?: string) {
    "use server";
    return tenantAssignStaffAction(id, userId, reason);
  }

  async function updateStatus(input: {
    nextStatus: "new" | "pending" | "in_progress" | "settled" | "rejected";
    reason?: string;
    isReopen?: boolean;
  }) {
    "use server";
    return tenantUpdateTicketStatusAction(id, input);
  }

  async function reqReopen(reason: string) {
    "use server";
    return tenantRequestReopenAction(id, reason);
  }

  return (
    <div className="px-4 lg:px-6">
      <TicketDetailWorkspace
        panel="tenant"
        detail={detail}
        initialMessages={msgPage.messages}
        initialHasMoreOlder={msgPage.hasMoreOlder}
        initialNextCursor={msgPage.nextCursor}
        initialFirstUnreadMessageId={msgPage.firstUnreadMessageId}
        attachmentSettings={activeCfg.settings}
        backHref={TENANT_SUPPORT_PATH}
        backLabel="Support Center"
        showTenantCard={false}
        showCreatorCard
        assignTenantStaffAction={detail.capabilities.canAssignTenantStaff ? assignStaff : undefined}
        updateStatusAction={detail.capabilities.canManageStatus ? updateStatus : undefined}
        requestReopenAction={detail.capabilities.canRequestReopen ? reqReopen : undefined}
      />
    </div>
  );
}
