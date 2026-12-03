import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/shared";
import { TicketDetailWorkspace } from "@/components/support/ticket-detail-workspace";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { resolvePlatformSupportActor } from "@/lib/support/auth";
import { listSupportMessages } from "@/lib/support/chat-service";
import { getActiveSupportFormConfig } from "@/lib/support/config-service";
import { getSupportTicketDetail } from "@/lib/support/ticket-service";
import { platformAssignTicketAction, platformUpdateTicketStatusAction } from "../../actions";

export const metadata: Metadata = { title: "Support Ticket" };

/**
 * Description: Platform Owner ticket detail & real-time private chat page.
 * Input: Route parameter `id` (ticket UUID).
 * Output: Full TicketDetailWorkspace with live WebSocket chat, tenant/creator dossier, assignment controls, status lifecycle actions, and timeline.
 * Use case: `/platform/support/tickets/[id]`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export default async function PlatformSupportTicketDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { access } = await requirePlatformAccess();
  if (!access.can("platform.support.view")) {
    return <AccessDenied homeHref="/platform/dashboard" />;
  }

  const actor = await resolvePlatformSupportActor();
  if (!actor) {
    return <AccessDenied homeHref="/platform/dashboard" />;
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

  async function assignOwner(ownerId: string | null, reason?: string) {
    "use server";
    return platformAssignTicketAction(id, ownerId, reason);
  }

  async function updateStatus(input: {
    nextStatus: "new" | "pending" | "in_progress" | "settled" | "rejected";
    reason?: string;
    isReopen?: boolean;
  }) {
    "use server";
    return platformUpdateTicketStatusAction(id, input);
  }

  return (
    <TicketDetailWorkspace
      panel="platform"
      detail={detail}
      initialMessages={msgPage.messages}
      initialHasMoreOlder={msgPage.hasMoreOlder}
      initialNextCursor={msgPage.nextCursor}
      initialFirstUnreadMessageId={msgPage.firstUnreadMessageId}
      attachmentSettings={activeCfg.settings}
      backHref="/platform/support/tickets"
      backLabel="All Support Tickets"
      showTenantCard
      showCreatorCard
      assignPlatformOwnerAction={detail.capabilities.canAssignPlatform ? assignOwner : undefined}
      updateStatusAction={detail.capabilities.canManageStatus ? updateStatus : undefined}
    />
  );
}
