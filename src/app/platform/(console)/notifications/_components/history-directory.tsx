"use client";

import { Eye, Plus, RotateCcw, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CountDetails, EmptyState, Notice, Spinner } from "@/components/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  NotificationHistoryPage,
  NotificationHistoryQuery,
  NotificationTargetBreakdown,
} from "@/lib/notifications/queries";
import {
  CHANNEL_CATALOG,
  NOTIFICATION_TYPE_LABELS,
  NOTIFICATION_TYPES,
  OVERALL_STATUS_LABELS,
  OVERALL_STATUSES,
} from "@/lib/notifications/types";
import { loadTargetBreakdownAction } from "../actions";
import { RetryNotificationDialog } from "./retry-dialog";
import { OverallStatusBadge } from "./status-badges";

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(d);
}

/**
 * Description: Lazy-loaded supporting table inside CountDetails for notification recipients or tenants.
 * Input: Notification ID and display mode (`recipients` | `tenants`).
 * Output: Server-fetched breakdown table or loading/error state.
 * Use case: CountDetails popups inside NotificationHistoryDirectory.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
function LazyTargetBreakdown({
  notificationId,
  mode,
}: {
  notificationId: string;
  mode: "recipients" | "tenants";
}) {
  const [state, setState] = useState<
    { status: "loading" } | { status: "error"; error: string } | { status: "ready"; data: NotificationTargetBreakdown }
  >({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    loadTargetBreakdownAction(notificationId)
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) setState({ status: "error", error: res.error });
        else setState({ status: "ready", data: res.data });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error", error: "Could not load records." });
      });
    return () => {
      cancelled = true;
    };
  }, [notificationId]);

  if (state.status === "loading") {
    return (
      <div className="flex items-center gap-2 py-4 text-xs text-fg-muted">
        <Spinner className="size-4" /> Loading breakdown…
      </div>
    );
  }
  if (state.status === "error") {
    return <Notice variant="error">{state.error}</Notice>;
  }

  if (mode === "tenants") {
    if (state.data.tenants.length === 0) {
      return <p className="text-xs text-fg-muted">No tenant records attached (platform owner or individual targeting).</p>;
    }
    return (
      <ul className="divide-y divide-border text-xs">
        {state.data.tenants.map((t) => (
          <li key={t.tenantId} className="flex items-center justify-between py-2">
            <span className="font-medium text-fg">{t.name}</span>
            <span className="font-mono text-[11px] text-fg-subtle">{t.tenantId}</span>
          </li>
        ))}
      </ul>
    );
  }

  if (state.data.recipients.length === 0) {
    return <p className="text-xs text-fg-muted">No individual recipient records were matched.</p>;
  }

  return (
    <ul className="divide-y divide-border text-xs">
      {state.data.recipients.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div>
            <p className="font-medium text-fg">{r.displayName}</p>
            <p className="text-fg-subtle">{r.email || "No email"} {r.tenantName ? `· ${r.tenantName}` : ""}</p>
          </div>
          <Badge variant="secondary">{r.recipientScope.replace("_", " ")}</Badge>
        </li>
      ))}
    </ul>
  );
}

/**
 * Description: Filterable, paginated Notification History directory with channel breakdowns, CountDetails, and manual Retry trigger.
 * Input: Paginated NotificationHistoryPage, current URL query filter, and caller RBAC flags (`canCreate`, `canRetry`).
 * Output: Responsive table/card directory and RetryNotificationDialog.
 * Use case: /platform/notifications.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function NotificationHistoryDirectory({
  initialPage,
  query,
  canCreate,
  canRetry,
}: {
  initialPage: NotificationHistoryPage;
  query: NotificationHistoryQuery;
  canCreate: boolean;
  canRetry: boolean;
}) {
  const router                        = useRouter();
  const [searchText, setSearchText]   = useState(query.q);
  const [statusFilter, setStatus]     = useState<string>(query.status);
  const [typeFilter, setType]         = useState<string>(query.type);
  const [channelFilter, setChannel]   = useState<string>(query.channel);
  const [retryId, setRetryId]         = useState<string | null>(null);
  const [toastMsg, setToastMsg]       = useState<string | null>(null);

  function pushQuery(next: Partial<NotificationHistoryQuery>) {
    const params = new URLSearchParams();
    const merged = {
      q: next.q ?? searchText,
      status: next.status ?? statusFilter,
      type: next.type ?? typeFilter,
      channel: next.channel ?? channelFilter,
      page: next.page ?? 1,
    };
    if (merged.q.trim()) params.set("q", merged.q.trim());
    if (merged.status !== "all") params.set("status", merged.status);
    if (merged.type !== "all") params.set("type", merged.type);
    if (merged.channel !== "all") params.set("channel", merged.channel);
    if (merged.page > 1) params.set("page", String(merged.page));
    const qs = params.toString();
    router.push(qs ? `/platform/notifications?${qs}` : "/platform/notifications");
  }

  return (
    <div className="space-y-4">
      {toastMsg ? (
        <Notice variant="success" onDismiss={() => setToastMsg(null)}>
          {toastMsg}
        </Notice>
      ) : null}

      <Card className="p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            pushQuery({ page: 1 });
          }}
          className="grid gap-3 md:grid-cols-12"
        >
          <div className="relative md:col-span-4">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-subtle"
            />
            <Input
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search subject or message…"
              className="pl-9"
              aria-label="Search notifications"
            />
          </div>

          <div className="md:col-span-2">
            <NativeSelect
              value={statusFilter}
              onChange={(e) => {
                setStatus(e.target.value);
                pushQuery({ status: e.target.value as NotificationHistoryQuery["status"], page: 1 });
              }}
              aria-label="Filter by overall status"
            >
              <option value="all">All Statuses</option>
              {OVERALL_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {OVERALL_STATUS_LABELS[st]}
                </option>
              ))}
            </NativeSelect>
          </div>

          <div className="md:col-span-3">
            <NativeSelect
              value={typeFilter}
              onChange={(e) => {
                setType(e.target.value);
                pushQuery({ type: e.target.value as NotificationHistoryQuery["type"], page: 1 });
              }}
              aria-label="Filter by notification type"
            >
              <option value="all">All Types</option>
              {NOTIFICATION_TYPES.map((tp) => (
                <option key={tp} value={tp}>
                  {NOTIFICATION_TYPE_LABELS[tp]}
                </option>
              ))}
            </NativeSelect>
          </div>

          <div className="md:col-span-3 flex gap-2">
            <NativeSelect
              value={channelFilter}
              onChange={(e) => {
                setChannel(e.target.value);
                pushQuery({ channel: e.target.value as NotificationHistoryQuery["channel"], page: 1 });
              }}
              aria-label="Filter by channel"
            >
              <option value="all">All Channels</option>
              {CHANNEL_CATALOG.map((ch) => (
                <option key={ch.key} value={ch.key}>
                  {ch.displayName}
                </option>
              ))}
            </NativeSelect>
            <Button type="submit" variant="outline" size="default">
              Filter
            </Button>
          </div>
        </form>
      </Card>

      {initialPage.rows.length === 0 ? (
        <EmptyState
          icon="bell"
          title="No notifications found"
          description="Try clearing your filters or create a new centralized notification across tenants and users."
          action={
            canCreate ? (
              <Button asChild size="sm">
                <Link href="/platform/notifications/new">
                  <Plus aria-hidden="true" className="mr-1.5 size-4" />
                  Create Notification
                </Link>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <div role="region" aria-label="Notification history" tabIndex={0} className="hidden overflow-x-auto md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Subject & Type</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead>Recipients</TableHead>
                  <TableHead>Tenants</TableHead>
                  <TableHead>Channels & Breakdown</TableHead>
                  <TableHead>Overall Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {initialPage.rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="max-w-xs">
                      <Link
                        href={`/platform/notifications/${row.id}`}
                        className="block truncate font-medium text-fg hover:text-primary hover:underline"
                      >
                        {row.subject}
                      </Link>
                      <span className="text-xs text-fg-muted">
                        {NOTIFICATION_TYPE_LABELS[row.notificationType] ?? row.notificationType}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-fg-muted">
                      {formatShortDate(row.createdAt)}
                      <div className="text-[11px] text-fg-subtle">by {row.createdByName}</div>
                    </TableCell>
                    <TableCell>
                      <CountDetails
                        label={`${row.recipientCount} recipients. View recipient list.`}
                        title="Targeted Recipients"
                        description={row.subject}
                        calculation="Unique eligible recipients resolved at creation."
                        records={<LazyTargetBreakdown notificationId={row.id} mode="recipients" />}
                      >
                        {row.recipientCount}
                      </CountDetails>
                    </TableCell>
                    <TableCell>
                      <CountDetails
                        label={`${row.tenantCount} tenants. View selected tenants.`}
                        title="Selected Tenants"
                        description={row.subject}
                        calculation="Distinct active tenants targeted by this notification."
                        records={<LazyTargetBreakdown notificationId={row.id} mode="tenants" />}
                      >
                        {row.tenantCount}
                      </CountDetails>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1.5">
                        {row.selectedChannels.map((ch) => {
                          const stat = row.channelSummaries.find((s) => s.channelKey === ch.key);
                          return (
                            <Badge key={ch.key} variant="outline" className="text-[11px] font-normal">
                              {ch.name}
                              {stat
                                ? ` · ${stat.succeeded}/${stat.total}${stat.failed > 0 ? ` (${stat.failed} failed)` : ""}`
                                : ""}
                            </Badge>
                          );
                        })}
                      </div>
                    </TableCell>
                    <TableCell>
                      <OverallStatusBadge status={row.overallStatus} />
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1.5">
                        <Button asChild variant="outline" size="xs">
                          <Link href={`/platform/notifications/${row.id}`}>
                            <Eye aria-hidden="true" className="mr-1 size-3.5" />
                            Details
                          </Link>
                        </Button>
                        {canRetry ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="xs"
                            onClick={() => setRetryId(row.id)}
                          >
                            <RotateCcw aria-hidden="true" className="mr-1 size-3.5" />
                            Retry
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <div className="divide-y divide-border md:hidden">
            {initialPage.rows.map((row) => (
              <div key={row.id} className="space-y-2.5 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link
                      href={`/platform/notifications/${row.id}`}
                      className="block truncate font-medium text-fg hover:underline"
                    >
                      {row.subject}
                    </Link>
                    <p className="text-xs text-fg-muted">
                      {NOTIFICATION_TYPE_LABELS[row.notificationType] ?? row.notificationType} ·{" "}
                      {formatShortDate(row.createdAt)}
                    </p>
                  </div>
                  <OverallStatusBadge status={row.overallStatus} />
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {row.selectedChannels.map((ch) => (
                    <Badge key={ch.key} variant="outline" className="text-[11px]">
                      {ch.name}
                    </Badge>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-fg-muted">
                  <span>
                    {row.recipientCount} recipients · {row.tenantCount} tenants
                  </span>
                  <div className="flex gap-1.5">
                    <Button asChild variant="outline" size="xs">
                      <Link href={`/platform/notifications/${row.id}`}>Details</Link>
                    </Button>
                    {canRetry ? (
                      <Button type="button" variant="secondary" size="xs" onClick={() => setRetryId(row.id)}>
                        Retry
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-xs text-fg-muted">
            <span>
              Page {initialPage.page} of {initialPage.pageCount} ({initialPage.total} total)
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={initialPage.page <= 1}
                onClick={() => pushQuery({ page: initialPage.page - 1 })}
              >
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={initialPage.page >= initialPage.pageCount}
                onClick={() => pushQuery({ page: initialPage.page + 1 })}
              >
                Next
              </Button>
            </div>
          </div>
        </Card>
      )}

      <RetryNotificationDialog
        notificationId={retryId}
        onClose={() => setRetryId(null)}
        onSuccess={(msg) => {
          setToastMsg(msg);
          router.refresh();
        }}
      />
    </div>
  );
}
