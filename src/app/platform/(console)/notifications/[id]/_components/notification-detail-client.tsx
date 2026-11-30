"use client";

import { History, RefreshCw, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Notice, ToneBadge } from "@/components/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { NotificationDetailView } from "@/lib/notifications/queries";
import {
  ANNOUNCEMENT_STYLE_LABELS,
  DELIVERY_STATUS_LABELS,
  DELIVERY_STATUSES,
  NOTIFICATION_TYPE_LABELS,
  type AnnouncementStyleValue,
} from "@/lib/notifications/types";
import { toggleAnnouncementActiveAction } from "../../actions";
import { RetryNotificationDialog } from "../../_components/retry-dialog";
import { DeliveryStatusBadge, OverallStatusBadge } from "../../_components/status-badges";
import { DeliveryAttemptsDialog, type DeliveryRow } from "./delivery-attempts-dialog";

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(d);
}

/**
 * Description: Interactive Notification Details workspace showing channel breakdowns, Announcement lifecycle switch, attempt inspection, and manual retry popup.
 * Input: Full NotificationDetailView, active URL delivery filter parameters, and RBAC permission flags.
 * Output: Cards, filterable paginated delivery table, Attempts dialog, and Retry dialog.
 * Use case: /platform/notifications/[id].
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function NotificationDetailClient({
  detail,
  channelFilter,
  statusFilter,
  canRetry,
  canManageAnnouncement,
}: {
  detail: NotificationDetailView;
  channelFilter: string;
  statusFilter: string;
  canRetry: boolean;
  canManageAnnouncement: boolean;
}) {
  const router                                = useRouter();
  const [refreshing, startRefresh]            = useTransition();
  const [retryOpen, setRetryOpen]             = useState(false);
  const [selectedDelivery, setSelectedDel]    = useState<DeliveryRow | null>(null);
  const [annState, setAnnState]               = useState({
    server: detail.announcementActive,
    active: detail.announcementActive,
  });
  const annActive                             =
    annState.server === detail.announcementActive ? annState.active : detail.announcementActive;
  const [togglingAnn, setTogglingAnn]         = useState(false);
  const [bannerNotice, setBannerNotice]       = useState<{ variant: "success" | "error"; text: string } | null>(null);

  const hasAnnouncementChannel = detail.selectedChannels.some((ch) => ch.key === "announcement_bar");

  function pushDeliveryFilter(next: { channel?: string; status?: string; page?: number }) {
    const params = new URLSearchParams();
    const ch     = next.channel ?? channelFilter;
    const st     = next.status ?? statusFilter;
    const pg     = next.page ?? 1;
    if (ch && ch !== "all") params.set("channel", ch);
    if (st && st !== "all") params.set("status", st);
    if (pg > 1) params.set("page", String(pg));
    const qs = params.toString();
    router.push(qs ? `/platform/notifications/${detail.id}?${qs}` : `/platform/notifications/${detail.id}`);
  }

  async function handleToggleAnnouncement(checked: boolean) {
    setTogglingAnn(true);
    setBannerNotice(null);
    try {
      const res = await toggleAnnouncementActiveAction(detail.id, checked);
      if (!res.ok) {
        setBannerNotice({ variant: "error", text: res.error ?? "Could not update announcement state." });
        return;
      }
      setAnnState({ server: detail.announcementActive, active: checked });
      setBannerNotice({
        variant: "success",
        text: `Announcement Bar ${checked ? "activated" : "paused"} across ${res.updatedTenants ?? 0} tenant(s).`,
      });
      router.refresh();
    } finally {
      setTogglingAnn(false);
    }
  }

  return (
    <div className="space-y-6">
      {bannerNotice ? (
        <Notice variant={bannerNotice.variant} onDismiss={() => setBannerNotice(null)}>
          {bannerNotice.text}
        </Notice>
      ) : null}

      <Card className="gap-0 py-0">
        <CardHeader className="flex flex-col gap-3 border-b border-border px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <OverallStatusBadge status={detail.overallStatus} />
              <Badge variant="outline">
                {NOTIFICATION_TYPE_LABELS[detail.notificationType] ?? detail.notificationType}
              </Badge>
              <Badge variant="secondary">Created {formatDate(detail.createdAt)}</Badge>
            </div>
            <CardTitle className="text-lg">{detail.subject}</CardTitle>
            <CardDescription>
              Sent by {detail.createdByName}
              {detail.completedAt ? ` · Completed ${formatDate(detail.completedAt)}` : ""}
            </CardDescription>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={refreshing}
              onClick={() => startRefresh(() => router.refresh())}
            >
              <RefreshCw aria-hidden="true" className={refreshing ? "mr-1.5 size-4 animate-spin" : "mr-1.5 size-4"} />
              Refresh
            </Button>
            {canRetry ? (
              <Button type="button" size="sm" onClick={() => setRetryOpen(true)}>
                <RotateCcw aria-hidden="true" className="mr-1.5 size-4" />
                Retry Channels
              </Button>
            ) : null}
          </div>
        </CardHeader>

        <CardContent className="space-y-4 p-5">
          <div className="rounded-lg border border-border bg-muted/20 p-4 text-sm whitespace-pre-wrap text-fg">
            {detail.description}
          </div>

          {detail.selectedTenants.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-fg-muted">
                Targeted Tenants ({detail.selectedTenants.length})
              </p>
              <div className="flex flex-wrap gap-1.5">
                {detail.selectedTenants.map((t) => (
                  <Badge key={t.tenantId} variant="secondary">
                    {t.name}
                  </Badge>
                ))}
              </div>
            </div>
          ) : null}

          {hasAnnouncementChannel ? (
            <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-fg">Announcement Bar Lifecycle</span>
                  <ToneBadge tone={annActive ? "success" : "neutral"}>
                    {annActive ? "Active" : "Paused"}
                  </ToneBadge>
                  {detail.announcementStyle ? (
                    <Badge variant="outline">
                      Style:{" "}
                      {ANNOUNCEMENT_STYLE_LABELS[detail.announcementStyle as AnnouncementStyleValue] ??
                        detail.announcementStyle}
                    </Badge>
                  ) : null}
                  {detail.announcementPriority !== null ? (
                    <Badge variant="outline">Priority: {detail.announcementPriority}</Badge>
                  ) : null}
                </div>
                <p className="text-fg-muted">
                  Window: {formatDate(detail.announcementStartAt)} → {formatDate(detail.announcementEndAt)} ·{" "}
                  {detail.announcementDismissible ? "Staff dismissible" : "Non-dismissible"}
                </p>
              </div>

              {canManageAnnouncement ? (
                <div className="flex shrink-0 items-center gap-2">
                  <Label htmlFor="detail-ann-active" className="text-xs text-fg-muted">
                    {annActive ? "Active" : "Paused"}
                  </Label>
                  <Switch
                    id="detail-ann-active"
                    checked={annActive}
                    disabled={togglingAnn}
                    onCheckedChange={handleToggleAnnouncement}
                    aria-label="Toggle Announcement Bar active state"
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {detail.channelBreakdown.map((ch) => (
          <Card key={ch.channelKey} className="p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-fg">{ch.channelName}</span>
              <Badge variant="secondary">{ch.total} total</Badge>
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
              <div>
                <dt className="text-fg-subtle">Delivered</dt>
                <dd className="font-medium text-fg">{ch.delivered}</dd>
              </div>
              <div>
                <dt className="text-fg-subtle">Sent / Created</dt>
                <dd className="font-medium text-fg">{ch.sent + ch.created}</dd>
              </div>
              <div>
                <dt className="text-fg-subtle">Failed</dt>
                <dd className="font-medium text-destructive">{ch.failed}</dd>
              </div>
              <div>
                <dt className="text-fg-subtle">Pending</dt>
                <dd className="font-medium text-fg">{ch.pending}</dd>
              </div>
              <div>
                <dt className="text-fg-subtle">Skipped</dt>
                <dd className="font-medium text-fg-muted">{ch.skipped}</dd>
              </div>
            </dl>
          </Card>
        ))}
      </div>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <h3 className="text-sm font-semibold text-fg">
            Recipient & Channel Deliveries ({detail.deliveries.total})
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              size="sm"
              value={channelFilter}
              onChange={(e) => pushDeliveryFilter({ channel: e.target.value, page: 1 })}
              aria-label="Filter deliveries by channel"
            >
              <option value="all">All Channels</option>
              {detail.selectedChannels.map((ch) => (
                <option key={ch.key} value={ch.key}>
                  {ch.name}
                </option>
              ))}
            </NativeSelect>

            <NativeSelect
              size="sm"
              value={statusFilter}
              onChange={(e) => pushDeliveryFilter({ status: e.target.value, page: 1 })}
              aria-label="Filter deliveries by status"
            >
              <option value="all">All Delivery Statuses</option>
              {DELIVERY_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {DELIVERY_STATUS_LABELS[st]}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>

        <div role="region" aria-label="Delivery records" tabIndex={0} className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Recipient</TableHead>
                <TableHead>Channel</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Provider & Message ID</TableHead>
                <TableHead>Failure / Info</TableHead>
                <TableHead className="text-right">Attempts</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {detail.deliveries.rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-sm text-fg-muted">
                    No delivery records match the current filter.
                  </TableCell>
                </TableRow>
              ) : (
                detail.deliveries.rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <p className="font-medium text-fg">{row.recipientName}</p>
                    <p className="text-xs text-fg-muted">
                      {row.recipientEmail || row.recipientScope}
                      {row.tenantName ? ` · ${row.tenantName}` : ""}
                    </p>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs font-medium">{row.channelName}</TableCell>
                  <TableCell>
                    <DeliveryStatusBadge status={row.status} />
                  </TableCell>
                  <TableCell className="text-xs">
                    <p className="text-fg">{row.providerName || "—"}</p>
                    {row.providerMessageId ? (
                      <p className="max-w-xs truncate font-mono text-[11px] text-fg-subtle">
                        {row.providerMessageId}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="max-w-xs text-xs">
                    {row.failureReason || row.lastError ? (
                      <span className="text-destructive">
                        {row.failureReason ? `${row.failureReason}: ` : ""}
                        {row.lastError}
                      </span>
                    ) : row.deliveredAt ? (
                      <span className="text-fg-muted">Delivered {formatDate(row.deliveredAt)}</span>
                    ) : row.sentAt ? (
                      <span className="text-fg-muted">Accepted {formatDate(row.sentAt)}</span>
                    ) : (
                      <span className="text-fg-subtle">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => setSelectedDel(row)}
                    >
                      <History aria-hidden="true" className="mr-1 size-3.5" />
                      {row.attemptCount} ({row.attempts.length})
                    </Button>
                  </TableCell>
                </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-xs text-fg-muted">
          <span>
            Page {detail.deliveries.page} of {detail.deliveries.pageCount}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={detail.deliveries.page <= 1}
              onClick={() => pushDeliveryFilter({ page: detail.deliveries.page - 1 })}
            >
              Previous
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={detail.deliveries.page >= detail.deliveries.pageCount}
              onClick={() => pushDeliveryFilter({ page: detail.deliveries.page + 1 })}
            >
              Next
            </Button>
          </div>
        </div>
      </Card>

      {detail.events.length > 0 ? (
        <Card className="p-4">
          <h3 className="mb-3 text-sm font-semibold text-fg">Recent Activity Timeline</h3>
          <ul className="divide-y divide-border text-xs">
            {detail.events.map((ev) => (
              <li key={ev.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="flex items-center gap-2">
                  <Badge variant="outline">{ev.channelKey}</Badge>
                  <span className="font-medium text-fg">{ev.eventType}</span>
                </div>
                <span className="text-fg-muted">{formatDate(ev.occurredAt)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <DeliveryAttemptsDialog delivery={selectedDelivery} onClose={() => setSelectedDel(null)} />

      <RetryNotificationDialog
        notificationId={retryOpen ? detail.id : null}
        onClose={() => setRetryOpen(false)}
        onSuccess={(msg) => {
          setBannerNotice({ variant: "success", text: msg });
          router.refresh();
        }}
      />
    </div>
  );
}
