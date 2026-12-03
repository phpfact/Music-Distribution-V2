"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Calendar, Download, FileText, History, RotateCcw, Shield, UserCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect, type SearchableSelectOption } from "@/components/shared/searchable-select";
import type { SupportMessagePayload, SupportPanel } from "@/lib/support/realtime";
import {
  ALLOWED_STATUS_TRANSITIONS,
  formatAttachmentSize,
  SUPPORT_STATUS_LABELS,
  type SupportSettingsDTO,
  type SupportTicketStatusValue,
} from "@/lib/support/rules";
import type { getSupportTicketDetail } from "@/lib/support/ticket-service";
import { ConfirmDialog } from "@/app/platform/(console)/_components/confirm-dialog";
import { Notice } from "@/app/platform/(console)/_components/notice";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { StatusBadge } from "@/app/platform/(console)/_components/status-badge";
import {
  PresenceIndicator,
  SupportCreatorTypeBadge,
  SupportStatusBadge,
  SupportToneBadge,
} from "./support-badges";
import type { ConfigMutationResult } from "./support-config-manager";
import { TicketChatPanel } from "./ticket-chat-panel";

export type SupportTicketDetailDTO = NonNullable<Awaited<ReturnType<typeof getSupportTicketDetail>>>;

/**
 * Description: Complete Enterprise Ticket Details + Real-Time Chat Workspace.
 * Input: Panel identifier, full hydrated SupportTicketDetailDTO, initial messages page, attachment policy, back link, and workflow mutation handlers.
 * Output: 2-column responsive layout displaying live chat, initial request/attachments, dynamic fields, tenant & creator info, assignment/reassignment controls, status transition dialogs, reopen workflow, and immutable activity timeline.
 * Use case: Ticket detail view across Platform (`/platform/support/tickets/[id]`), Tenant (`/tenant/support/[id]`), and Customer (`/customer/support/[id]`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function TicketDetailWorkspace({
  panel,
  detail,
  initialMessages,
  initialHasMoreOlder,
  initialNextCursor,
  initialFirstUnreadMessageId,
  attachmentSettings,
  backHref,
  backLabel,
  showTenantCard = true,
  showCreatorCard = true,
  assignPlatformOwnerAction,
  assignTenantStaffAction,
  updateStatusAction,
  requestReopenAction,
}: {
  panel: SupportPanel;
  detail: SupportTicketDetailDTO;
  initialMessages: SupportMessagePayload[];
  initialHasMoreOlder: boolean;
  initialNextCursor: { beforeCreatedAt: string; beforeId: string } | null;
  initialFirstUnreadMessageId: string | null;
  attachmentSettings: SupportSettingsDTO;
  backHref: string;
  backLabel: string;
  showTenantCard?: boolean;
  showCreatorCard?: boolean;
  assignPlatformOwnerAction?: (ownerId: string | null, reason?: string) => Promise<ConfigMutationResult>;
  assignTenantStaffAction?: (userId: string | null, reason?: string) => Promise<ConfigMutationResult>;
  updateStatusAction?: (input: {
    nextStatus: SupportTicketStatusValue;
    reason?: string;
    isReopen?: boolean;
  }) => Promise<ConfigMutationResult>;
  requestReopenAction?: (reason: string) => Promise<ConfigMutationResult>;
}) {
  const router  = useRouter();
  const apiBase = `/${panel}/api/support`;
  const { ticket, tenantInfo, creatorInfo, customFields, attachments, assignments, statusHistory, activities, eligibleOwners, eligibleTenantStaff, presence, capabilities } =
    detail;

  const [actionBanner, setActionBanner] = useState<{ variant: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy]                 = useState(false);

  // Assignment form states
  const [selectedOwnerId, setSelectedOwnerId]           = useState<string>(ticket.assignedOwnerId ?? "__unassigned__");
  const [ownerAssignReason, setOwnerAssignReason]       = useState("");
  const [selectedTenantStaffId, setSelectedTenantStaffId] = useState<string>(ticket.assignedTenantStaffId ?? "__unassigned__");
  const [staffAssignReason, setStaffAssignReason]       = useState("");

  // Modal states (Status transition + Reopen Request)
  const [statusModalTarget, setStatusModalTarget] = useState<{
    nextStatus: SupportTicketStatusValue;
    isReopen: boolean;
  } | null>(null);
  const [statusModalError, setStatusModalError]   = useState<string | null>(null);

  const [reopenReqOpen, setReopenReqOpen]         = useState(false);
  const [reopenReqError, setReopenReqError]       = useState<string | null>(null);

  const ownerOptions: SearchableSelectOption[] = useMemo(
    () => [
      { value: "__unassigned__", label: "Unassigned" },
      ...eligibleOwners.map((o) => ({
        value: o.id,
        label: o.displayName,
        description: `${o.username} · ${o.roleName}`,
      })),
    ],
    [eligibleOwners],
  );

  const tenantStaffOptions: SearchableSelectOption[] = useMemo(
    () => [
      { value: "__unassigned__", label: "Unassigned (No Internal Handler)" },
      ...eligibleTenantStaff.map((s) => ({
        value: s.id,
        label: s.name,
        description: s.email,
      })),
    ],
    [eligibleTenantStaff],
  );

  const allowedNextStatuses = ALLOWED_STATUS_TRANSITIONS[ticket.status] ?? [];

  const chatCounterpart = useMemo(() => {
    if (panel === "platform") {
      return {
        actorKey: presence.creatorActorKey,
        displayName: creatorInfo.fullName,
        subtitle: `${tenantInfo.name}`,
        isOnline: presence.creatorOnline,
      };
    }
    return {
      actorKey: presence.assignedOwnerActorKey,
      displayName: ticket.assignedOwnerName ?? "Support Team",
      subtitle: ticket.assignedOwnerName ? "Assigned Support Representative" : "Platform Support",
      isOnline: presence.assignedOwnerOnline,
    };
  }, [
    panel,
    presence.creatorActorKey,
    presence.creatorOnline,
    presence.assignedOwnerActorKey,
    presence.assignedOwnerOnline,
    creatorInfo.fullName,
    tenantInfo.name,
    ticket.assignedOwnerName,
  ]);

  async function handlePlatformAssign() {
    if (!assignPlatformOwnerAction) return;
    setActionBanner(null);
    setBusy(true);
    try {
      const targetId = selectedOwnerId === "__unassigned__" ? null : selectedOwnerId;
      const res      = await assignPlatformOwnerAction(targetId, ownerAssignReason || undefined);
      if (!res.ok) {
        setActionBanner({ variant: "error", text: res.error });
        return;
      }
      setOwnerAssignReason("");
      setActionBanner({ variant: "success", text: targetId ? "Ticket assigned successfully." : "Ticket unassigned." });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleTenantStaffAssign() {
    if (!assignTenantStaffAction) return;
    setActionBanner(null);
    setBusy(true);
    try {
      const targetId = selectedTenantStaffId === "__unassigned__" ? null : selectedTenantStaffId;
      const res      = await assignTenantStaffAction(targetId, staffAssignReason || undefined);
      if (!res.ok) {
        setActionBanner({ variant: "error", text: res.error });
        return;
      }
      setStaffAssignReason("");
      setActionBanner({ variant: "success", text: "Internal staff assignment updated." });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleStatusConfirm(reason?: string) {
    if (!statusModalTarget || !updateStatusAction) return;
    setStatusModalError(null);
    setBusy(true);
    try {
      const res = await updateStatusAction({
        nextStatus: statusModalTarget.nextStatus,
        reason,
        isReopen: statusModalTarget.isReopen,
      });
      if (!res.ok) {
        setStatusModalError(res.error);
        return;
      }
      setStatusModalTarget(null);
      setActionBanner({
        variant: "success",
        text: statusModalTarget.isReopen
          ? "Ticket reopened and chat unlocked."
          : `Ticket status updated to ${SUPPORT_STATUS_LABELS[statusModalTarget.nextStatus]}.`,
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleReopenRequestConfirm(reason?: string) {
    if (!requestReopenAction) return;
    if (!reason || reason.trim().length < 5) {
      setReopenReqError("Please explain briefly why you need this ticket reopened (min 5 characters).");
      return;
    }
    setReopenReqError(null);
    setBusy(true);
    try {
      const res = await requestReopenAction(reason.trim());
      if (!res.ok) {
        setReopenReqError(res.error);
        return;
      }
      setReopenReqOpen(false);
      setActionBanner({
        variant: "success",
        text: "Reopen request sent to the support team. They will review and unlock conversation shortly.",
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        backHref={backHref}
        backLabel={backLabel}
        eyebrow={`${ticket.ticketNumber} · ${ticket.categoryName}`}
        title={ticket.subject}
        description={
          <span className="inline-flex flex-wrap items-center gap-2 pt-1">
            <SupportStatusBadge status={ticket.status} />
            {ticket.priorityName ? (
              <SupportToneBadge label={`Priority: ${ticket.priorityName}`} tone={ticket.priorityTone} />
            ) : null}
            {ticket.ticketTypeName ? <Badge variant="secondary">{ticket.ticketTypeName}</Badge> : null}
            <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
              <Calendar aria-hidden="true" className="size-3.5" />
              Created {new Date(ticket.createdAt).toLocaleString()}
            </span>
          </span>
        }
      />

      {actionBanner ? (
        <Notice variant={actionBanner.variant} onDismiss={() => setActionBanner(null)}>
          {actionBanner.text}
        </Notice>
      ) : null}

      {ticket.reopenRequestedAt ? (
        <Notice variant="warning" title={`Reopen Requested by ${ticket.reopenRequestedByName ?? "Requester"}`}>
          <p>{ticket.reopenRequestReason}</p>
          <p className="mt-1 text-xs opacity-80">
            Requested on {new Date(ticket.reopenRequestedAt).toLocaleString()}
          </p>
        </Notice>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.45fr)_minmax(20rem,1fr)] lg:items-start">
        {/* Primary Column: Real-Time Chat + Original Ticket Description */}
        <div className="flex min-w-0 flex-col gap-5">
          <TicketChatPanel
            key={ticket.id}
            panel={panel}
            ticketId={ticket.id}
            ticketNumber={ticket.ticketNumber}
            subject={ticket.subject}
            ticketStatus={ticket.status}
            canReply={capabilities.canReply}
            canRequestReopen={capabilities.canRequestReopen}
            canManageStatus={capabilities.canManageStatus}
            initialMessages={initialMessages}
            initialHasMoreOlder={initialHasMoreOlder}
            initialNextCursor={initialNextCursor}
            initialFirstUnreadMessageId={initialFirstUnreadMessageId}
            attachmentSettings={attachmentSettings}
            counterpart={chatCounterpart}
            onOpenReopenRequest={() => {
              setReopenReqError(null);
              setReopenReqOpen(true);
            }}
            onOpenReopenAdmin={() => {
              setStatusModalError(null);
              setStatusModalTarget({ nextStatus: "in_progress", isReopen: true });
            }}
            onTicketMutated={() => router.refresh()}
          />

          <Card className="shadow-xs">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Original Ticket Description & Initial Attachments</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/20 p-3.5 text-sm leading-relaxed text-fg">
                {ticket.description}
              </p>

              {attachments.length > 0 ? (
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                    Ticket Attachments ({attachments.length})
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {attachments.map((att) => {
                      const src = `${apiBase}/attachments/${att.id}`;
                      return (
                        <div
                          key={att.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card p-2.5 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            {att.isImage ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={src}
                                alt={att.originalFilename}
                                className="size-10 shrink-0 rounded border border-border object-cover"
                              />
                            ) : (
                              <span className="grid size-10 shrink-0 place-items-center rounded bg-muted text-fg-muted">
                                <FileText aria-hidden="true" className="size-4" />
                              </span>
                            )}
                            <div className="min-w-0">
                              <p className="truncate font-medium text-fg" title={att.originalFilename}>
                                {att.originalFilename}
                              </p>
                              <p className="text-[11px] text-fg-muted">{formatAttachmentSize(att.sizeBytes)}</p>
                            </div>
                          </div>
                          <Button asChild type="button" variant="ghost" size="icon-sm" aria-label={`Download ${att.originalFilename}`}>
                            <a href={`${src}?download=1`} download={att.originalFilename}>
                              <Download aria-hidden="true" className="size-4" />
                            </a>
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>

        {/* Right Details Column */}
        <div className="flex min-w-0 flex-col gap-4">
          {/* Status Lifecycle Actions */}
          {capabilities.canManageStatus && updateStatusAction ? (
            <Card className="shadow-xs">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                  <Shield aria-hidden="true" className="size-4 text-primary" />
                  Manage Ticket Status
                </CardTitle>
                <CardDescription className="text-xs">
                  Settling or rejecting requires a clear resolution summary or rejection reason.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                {allowedNextStatuses.length === 0 ? (
                  <p className="text-xs text-fg-muted">No further transitions available ({SUPPORT_STATUS_LABELS[ticket.status]}).</p>
                ) : (
                  allowedNextStatuses.map((nextSt) => {
                    const isReopen = ticket.status === "settled" && (nextSt === "in_progress" || nextSt === "pending");
                    return (
                      <Button
                        key={nextSt}
                        type="button"
                        size="sm"
                        variant={nextSt === "rejected" ? "destructive" : nextSt === "settled" ? "default" : "outline"}
                        disabled={busy}
                        onClick={() => {
                          setStatusModalError(null);
                          setStatusModalTarget({ nextStatus: nextSt, isReopen });
                        }}
                        className="gap-1.5"
                      >
                        {isReopen ? <RotateCcw aria-hidden="true" className="size-3.5" /> : null}
                        {isReopen ? `Reopen (${SUPPORT_STATUS_LABELS[nextSt]})` : `Mark ${SUPPORT_STATUS_LABELS[nextSt]}`}
                      </Button>
                    );
                  })
                )}
              </CardContent>
            </Card>
          ) : null}

          {/* Ticket Information & Custom Fields */}
          <Card className="shadow-xs">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">Ticket Information</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-xs">
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5">
                <div>
                  <dt className="text-fg-muted">Ticket ID</dt>
                  <dd className="font-mono font-medium text-fg">{ticket.ticketNumber}</dd>
                </div>
                <div>
                  <dt className="text-fg-muted">Category</dt>
                  <dd className="font-medium text-fg">{ticket.categoryName}</dd>
                </div>
                <div>
                  <dt className="text-fg-muted">Priority</dt>
                  <dd className="font-medium text-fg">{ticket.priorityName ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-fg-muted">Ticket Type</dt>
                  <dd className="font-medium text-fg">{ticket.ticketTypeName ?? "—"}</dd>
                </div>
                {ticket.departmentName ? (
                  <div>
                    <dt className="text-fg-muted">Department</dt>
                    <dd className="font-medium text-fg">{ticket.departmentName}</dd>
                  </div>
                ) : null}
                <div>
                  <dt className="text-fg-muted">Updated</dt>
                  <dd className="text-fg">{new Date(ticket.updatedAt).toLocaleString()}</dd>
                </div>

                {customFields.map((cf) => (
                  <div key={cf.id} className="col-span-2">
                    <dt className="text-fg-muted">{cf.label}</dt>
                    <dd className="mt-0.5 break-words font-medium text-fg">{cf.displayValue || "—"}</dd>
                  </div>
                ))}
              </dl>

              {ticket.resolutionSummary ? (
                <div className="rounded-md border border-emerald-500/25 bg-emerald-500/10 p-2.5">
                  <p className="font-semibold text-emerald-700 dark:text-emerald-300">Resolution Summary</p>
                  <p className="mt-1 whitespace-pre-wrap text-fg">{ticket.resolutionSummary}</p>
                  {ticket.settledByName ? (
                    <p className="mt-1 text-[11px] text-fg-muted">
                      Settled by {ticket.settledByName} · {ticket.settledAt ? new Date(ticket.settledAt).toLocaleString() : ""}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {ticket.rejectionReason ? (
                <div className="rounded-md border border-destructive/25 bg-destructive/10 p-2.5">
                  <p className="font-semibold text-destructive">Rejection Reason</p>
                  <p className="mt-1 whitespace-pre-wrap text-fg">{ticket.rejectionReason}</p>
                  {ticket.rejectedByName ? (
                    <p className="mt-1 text-[11px] text-fg-muted">
                      Rejected by {ticket.rejectedByName} · {ticket.rejectedAt ? new Date(ticket.rejectedAt).toLocaleString() : ""}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>

          {/* Assignment & Support Information */}
          <Card className="shadow-xs">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <UserCheck aria-hidden="true" className="size-4 text-primary" />
                Support Assignment
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-xs">
              <div className="flex flex-col gap-1.5 rounded-md border border-border bg-muted/20 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-fg-muted">Platform Owner</span>
                  <span className="font-medium text-fg">{ticket.assignedOwnerName ?? "Unassigned"}</span>
                </div>
                {ticket.assignedTenantStaffName ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-fg-muted">Tenant Handler</span>
                    <span className="font-medium text-fg">{ticket.assignedTenantStaffName}</span>
                  </div>
                ) : null}
                {panel !== "platform" && presence.assignedOwnerActorKey ? (
                  <div className="pt-1">
                    <PresenceIndicator isOnline={chatCounterpart.isOnline} />
                  </div>
                ) : null}
              </div>

              {capabilities.canAssignPlatform && assignPlatformOwnerAction ? (
                <div className="flex flex-col gap-2 border-t border-border pt-3">
                  <Label htmlFor="assign-owner-select" className="text-xs font-medium">
                    Assign / Reassign Platform Owner
                  </Label>
                  <SearchableSelect
                    id="assign-owner-select"
                    options={ownerOptions}
                    value={selectedOwnerId}
                    onValueChange={setSelectedOwnerId}
                    placeholder="Choose Platform Owner"
                    searchPlaceholder="Search active support owners..."
                    disabled={busy}
                  />
                  <Input
                    type="text"
                    value={ownerAssignReason}
                    onChange={(e) => setOwnerAssignReason(e.target.value)}
                    placeholder="Optional reassignment note..."
                    aria-label="Assignment note"
                    className="h-8 text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handlePlatformAssign()}
                  >
                    {busy ? "Saving..." : "Update Platform Assignment"}
                  </Button>
                </div>
              ) : null}

              {capabilities.canAssignTenantStaff && assignTenantStaffAction ? (
                <div className="flex flex-col gap-2 border-t border-border pt-3">
                  <Label htmlFor="assign-staff-select" className="text-xs font-medium">
                    Assign Internal Tenant Staff
                  </Label>
                  <SearchableSelect
                    id="assign-staff-select"
                    options={tenantStaffOptions}
                    value={selectedTenantStaffId}
                    onValueChange={setSelectedTenantStaffId}
                    placeholder="Choose Sub-Tenant handler"
                    searchPlaceholder="Search team members..."
                    disabled={busy}
                  />
                  <Input
                    type="text"
                    value={staffAssignReason}
                    onChange={(e) => setStaffAssignReason(e.target.value)}
                    placeholder="Optional handoff note..."
                    aria-label="Internal staff assignment note"
                    className="h-8 text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void handleTenantStaffAssign()}
                  >
                    {busy ? "Saving..." : "Update Staff Assignment"}
                  </Button>
                </div>
              ) : null}

              {assignments.length > 0 ? (
                <div className="border-t border-border pt-3">
                  <p className="mb-1.5 font-semibold text-fg-muted">Assignment History</p>
                  <ul className="space-y-1.5">
                    {assignments.slice(0, 6).map((a) => (
                      <li key={a.id} className="rounded border border-border/70 bg-background px-2.5 py-1.5">
                        <p className="text-fg">
                          {a.assignmentScope === "platform"
                            ? `${a.previousOwnerName ?? "Unassigned"} -> ${a.newOwnerName ?? "Unassigned"}`
                            : `${a.previousTenantUserName ?? "Unassigned"} -> ${a.newTenantUserName ?? "Unassigned"}`}
                        </p>
                        {a.reason ? <p className="text-[11px] text-fg-muted">Note: {a.reason}</p> : null}
                        <p className="text-[10px] text-fg-muted">
                          By {a.assignedByName} · {new Date(a.createdAt).toLocaleString()}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </CardContent>
          </Card>

          {/* Tenant & Creator Information */}
          {showTenantCard || showCreatorCard ? (
            <Card className="shadow-xs">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">Tenant & Requester Details</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-xs">
                {showCreatorCard ? (
                  <div className="rounded-md border border-border bg-muted/20 p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-semibold text-fg">{creatorInfo.fullName}</span>
                      <SupportCreatorTypeBadge creatorType={creatorInfo.creatorType} />
                    </div>
                    <p className="mt-1 text-fg-muted">{creatorInfo.email}</p>
                    {creatorInfo.phone ? <p className="text-fg-muted">{creatorInfo.phone}</p> : null}
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <span className="text-fg-muted">Role: {creatorInfo.role}</span>
                      {panel === "platform" ? <PresenceIndicator isOnline={presence.creatorOnline} compact /> : null}
                    </div>
                  </div>
                ) : null}

                {showTenantCard ? (
                  <div className="rounded-md border border-border p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-fg">{tenantInfo.name}</span>
                      <StatusBadge status={tenantInfo.status} />
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-fg-muted">{tenantInfo.domain}</p>
                    <p className="mt-0.5 text-fg-muted">{tenantInfo.contactEmail}</p>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          {/* Activity & Status History */}
          <Card className="shadow-xs">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <History aria-hidden="true" className="size-4 text-primary" />
                Activity & Status Timeline
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-xs">
              {statusHistory.length > 0 ? (
                <div className="space-y-1.5">
                  <p className="font-semibold text-fg-muted">Status Transitions</p>
                  <ul className="space-y-1.5">
                    {statusHistory.map((h) => (
                      <li key={h.id} className="rounded border border-border/70 px-2.5 py-1.5">
                        <p className="font-medium text-fg">
                          {h.previousStatus ? `${SUPPORT_STATUS_LABELS[h.previousStatus]} -> ` : ""}
                          {SUPPORT_STATUS_LABELS[h.newStatus]}
                          {h.isReopen ? " (Reopened)" : ""}
                        </p>
                        {h.reason ? <p className="mt-0.5 text-fg-muted">{h.reason}</p> : null}
                        <p className="mt-0.5 text-[10px] text-fg-muted">
                          By {h.changedByName} · {new Date(h.createdAt).toLocaleString()}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {activities.length > 0 ? (
                <div className="space-y-1.5 border-t border-border pt-3">
                  <p className="font-semibold text-fg-muted">Audit Activity</p>
                  <ul className="space-y-1.5">
                    {activities.map((act) => (
                      <li key={act.id} className="border-l-2 border-primary/40 pl-2.5">
                        <p className="text-fg">{act.description ?? act.actionType}</p>
                        <p className="text-[10px] text-fg-muted">
                          {act.performedByName} · {new Date(act.createdAt).toLocaleString()}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Status Transition Confirm Modal */}
      {statusModalTarget ? (
        <ConfirmDialog
          open={Boolean(statusModalTarget)}
          onClose={() => !busy && setStatusModalTarget(null)}
          title={
            statusModalTarget.isReopen
              ? `Reopen Ticket ${ticket.ticketNumber}?`
              : `Mark Ticket as ${SUPPORT_STATUS_LABELS[statusModalTarget.nextStatus]}?`
          }
          description={
            statusModalTarget.nextStatus === "settled"
              ? "Settling locks chat replies. Enter a clear resolution summary so the requester sees the final outcome."
              : statusModalTarget.nextStatus === "rejected"
                ? "Rejected tickets are permanently closed for audit purposes. Enter the rejection reason."
                : statusModalTarget.isReopen
                  ? "Reopening unlocks chat replies for support follow-up."
                  : "Optionally add a status note recorded in the ticket timeline."
          }
          confirmLabel={
            statusModalTarget.isReopen
              ? "Reopen Ticket"
              : `Confirm ${SUPPORT_STATUS_LABELS[statusModalTarget.nextStatus]}`
          }
          confirmVariant={statusModalTarget.nextStatus === "rejected" ? "danger" : "primary"}
          pending={busy}
          error={statusModalError}
          reason={{
            label:
              statusModalTarget.nextStatus === "settled"
                ? "Resolution Summary"
                : statusModalTarget.nextStatus === "rejected"
                  ? "Rejection Reason"
                  : statusModalTarget.isReopen
                    ? "Reopen Reason"
                    : "Status Note",
            maxLength: 2000,
            required:
              statusModalTarget.nextStatus === "settled" ||
              statusModalTarget.nextStatus === "rejected" ||
              statusModalTarget.isReopen,
          }}
          onConfirm={(reason) => void handleStatusConfirm(reason)}
        />
      ) : null}

      {/* Customer/Tenant Request Reopen Modal */}
      <ConfirmDialog
        open={reopenReqOpen}
        onClose={() => !busy && setReopenReqOpen(false)}
        title={`Request Reopen for ${ticket.ticketNumber}`}
        description="Explain what still needs attention. A support handler will review your request and unlock the chat if appropriate."
        confirmLabel="Submit Reopen Request"
        pending={busy}
        error={reopenReqError}
        reason={{
          label: "Reason for Reopening",
          maxLength: 2000,
          required: true,
        }}
        onConfirm={(reason) => void handleReopenRequestConfirm(reason)}
      />
    </div>
  );
}
