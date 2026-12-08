"use client";

import { Check, CheckCheck, Clock } from "lucide-react";
import { useCallback, useState } from "react";
import { EmptyState } from "@/app/platform/(console)/_components/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import type { InboxItemView, InboxPageResult } from "@/lib/notifications/inbox";
import { NOTIFICATION_TYPE_LABELS, type NotificationTypeValue } from "@/lib/notifications/types";
import { cn } from "@/lib/utils";
import { notificationApiBase, PushOptInControl, type NotificationPanel } from "./push-client-manager";

type NotificationInboxViewProps = {
  panel: NotificationPanel;
  initialData: InboxPageResult;
};

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(d);
}

/**
 * Description: Dedicated paginated Software Notification inbox page shared by Platform, Tenant, and Customer panels.
 * Input: Panel identifier and server-loaded initial InboxPageResult.
 * Output: Interactive inbox with filter tabs (All/Unread/Read), Mark as Read, Mark All as Read, pagination, and detail dialog.
 * Use case: /platform/notifications/inbox, /tenant/notifications, /customer/notifications.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function NotificationInboxView({ panel, initialData }: NotificationInboxViewProps) {
  const [data, setData]         = useState<InboxPageResult>(initialData);
  const [filter, setFilter]     = useState<"all" | "unread" | "read">("all");
  const [loading, setLoading]   = useState(false);
  const [markingAll, setMarkAll]      = useState(false);
  const [selected, setSelected]       = useState<InboxItemView | null>(null);
  const [error, setError]             = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadPage = useCallback(
    async (nextFilter: "all" | "unread" | "read", nextPage: number) => {
      setLoading(true);
      setError(null);
      setActionError(null);
      try {
        const resp = await fetch(
          `${notificationApiBase(panel)}/inbox?filter=${nextFilter}&page=${nextPage}&pageSize=15`,
          { cache: "no-store" },
        );
        if (!resp.ok) {
          setError("Could not load notifications.");
          return;
        }
        const json = (await resp.json()) as InboxPageResult;
        setData(json);
      } catch {
        setError("Could not load notifications.");
      } finally {
        setLoading(false);
      }
    },
    [panel],
  );

  async function handleFilterChange(next: "all" | "unread" | "read") {
    setFilter(next);
    await loadPage(next, 1);
  }

  async function handleMarkRead(item: InboxItemView) {
    if (item.isRead) return;
    setActionError(null);
    try {
      const resp = await fetch(`${notificationApiBase(panel)}/inbox`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ panel, action: "mark_read", id: item.id }),
      });
      if (!resp.ok) {
        setActionError("Could not mark notification as read.");
        return;
      }
      const json = (await resp.json()) as { unreadCount?: number };
      const now  = new Date().toISOString();
      setData((prev) => ({
        ...prev,
        unreadCount: typeof json.unreadCount === "number" ? json.unreadCount : Math.max(0, prev.unreadCount - 1),
        items: prev.items.map((row) => (row.id === item.id ? { ...row, isRead: true, readAt: now } : row)),
      }));
      setSelected((prev) => (prev?.id === item.id ? { ...prev, isRead: true, readAt: now } : prev));
    } catch {
      setActionError("Could not mark notification as read.");
    }
  }

  async function handleMarkAllRead() {
    if (markingAll || data.unreadCount === 0) return;
    setMarkAll(true);
    setActionError(null);
    try {
      const resp = await fetch(`${notificationApiBase(panel)}/inbox`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ panel, action: "mark_all_read" }),
      });
      if (!resp.ok) {
        setActionError("Could not mark all notifications as read.");
        return;
      }
      const now = new Date().toISOString();
      setData((prev) => ({
        ...prev,
        unreadCount: 0,
        items: prev.items.map((row) => ({ ...row, isRead: true, readAt: now })),
      }));
    } catch {
      setActionError("Could not mark all notifications as read.");
    } finally {
      setMarkAll(false);
    }
  }

  async function openDetails(item: InboxItemView) {
    setSelected(item);
    if (!item.isRead) {
      await handleMarkRead(item);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-base">Software Notifications</CardTitle>
            <Badge variant={data.unreadCount > 0 ? "default" : "secondary"} className="tabular-nums">
              {data.unreadCount} unread
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-md border border-border p-0.5" role="group" aria-label="Filter notifications">
              {(["all", "unread", "read"] as const).map((tab) => (
                <Button
                  key={tab}
                  type="button"
                  size="xs"
                  variant={filter === tab ? "secondary" : "ghost"}
                  onClick={() => handleFilterChange(tab)}
                  className="capitalize"
                >
                  {tab}
                </Button>
              ))}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={markingAll || data.unreadCount === 0}
              onClick={handleMarkAllRead}
            >
              {markingAll ? <Spinner className="mr-1.5 size-3.5" /> : <CheckCheck aria-hidden="true" className="mr-1.5 size-4" />}
              Mark All as Read
            </Button>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          <div className="border-b border-border px-4 py-2.5">
            <PushOptInControl panel={panel} />
          </div>

          {actionError ? (
            <div role="alert" className="border-b border-destructive/20 bg-destructive/10 px-4 py-2 text-xs text-destructive">
              {actionError}
            </div>
          ) : null}

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-fg-muted">
              <Spinner className="size-4" />
              Loading notifications…
            </div>
          ) : error ? (
            <div className="p-6 text-center text-sm text-destructive">{error}</div>
          ) : data.items.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon="info"
                title={filter === "unread" ? "No unread notifications" : "No notifications found"}
                description={
                  filter === "unread"
                    ? "You have caught up on all your software notifications."
                    : "When notifications are sent to your account, they will appear here."
                }
                action={
                  filter !== "all" ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => handleFilterChange("all")}>
                      Show all notifications
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {data.items.map((item) => {
                const typeLabel =
                  NOTIFICATION_TYPE_LABELS[item.notificationType as NotificationTypeValue] ?? "Notification";
                return (
                  <li
                    key={item.id}
                    className={cn(
                      "flex flex-col gap-2 px-4 py-4 transition-colors sm:flex-row sm:items-start sm:justify-between sm:px-6",
                      item.isRead ? "bg-transparent" : "bg-accent-soft/50",
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {!item.isRead ? (
                          <span aria-label="Unread" className="size-2 shrink-0 rounded-full bg-primary" />
                        ) : null}
                        <button
                          type="button"
                          onClick={() => openDetails(item)}
                          className={cn(
                            "text-left text-sm hover:underline focus-visible:outline-2 focus-visible:outline-ring",
                            item.isRead ? "font-normal text-fg" : "font-semibold text-fg",
                          )}
                        >
                          {item.subject}
                        </button>
                        <Badge variant="outline" className="text-[11px] font-normal">
                          {typeLabel}
                        </Badge>
                      </div>
                      <p className="line-clamp-2 text-sm text-fg-muted">{item.description}</p>
                      <p className="flex items-center gap-1.5 text-xs text-fg-subtle tabular-nums">
                        <Clock aria-hidden="true" className="size-3.5" />
                        {formatDateTime(item.createdAt)}
                        {item.isRead && item.readAt ? ` · Read ${formatDateTime(item.readAt)}` : ""}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <Button type="button" variant="outline" size="xs" onClick={() => openDetails(item)}>
                        View details
                      </Button>
                      {!item.isRead ? (
                        <Button type="button" variant="ghost" size="xs" onClick={() => handleMarkRead(item)}>
                          <Check aria-hidden="true" className="mr-1 size-3.5" />
                          Mark as Read
                        </Button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {data.pageCount > 1 ? (
            <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3 sm:px-6">
              <p className="text-xs text-fg-muted tabular-nums">
                Page {data.page} of {data.pageCount} ({data.total} total)
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loading || data.page <= 1}
                  onClick={() => loadPage(filter, data.page - 1)}
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loading || data.page >= data.pageCount}
                  onClick={() => loadPage(filter, data.page + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Dialog open={selected !== null} onOpenChange={(next) => (!next ? setSelected(null) : undefined)}>
        <DialogContent className="sm:max-w-lg">
          {selected ? (
            <>
              <DialogHeader>
                <DialogTitle>{selected.subject}</DialogTitle>
                <DialogDescription>
                  {NOTIFICATION_TYPE_LABELS[selected.notificationType as NotificationTypeValue] ?? "Notification"} ·{" "}
                  {formatDateTime(selected.createdAt)}
                </DialogDescription>
              </DialogHeader>
              <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-surface-2/40 p-4 text-sm text-fg">
                {selected.description}
              </div>
              <DialogFooter>
                <Button type="button" onClick={() => setSelected(null)}>
                  Close
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
