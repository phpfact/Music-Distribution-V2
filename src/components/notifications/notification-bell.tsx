"use client";

import { Bell, CheckCheck } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId, useState } from "react";
import { EmptyState } from "@/app/platform/(console)/_components/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import type { InboxItemView, InboxPageResult } from "@/lib/notifications/inbox";
import { NOTIFICATION_TYPE_LABELS, type NotificationTypeValue } from "@/lib/notifications/types";
import { cn } from "@/lib/utils";
import {
  NOTIFICATION_RECEIVED_EVENT,
  notificationApiBase,
  PushClientManager,
  PushOptInControl,
  type NotificationPanel,
} from "./push-client-manager";

type NotificationBellProps = {
  panel: NotificationPanel;
  inboxHref: string;
  initialUnreadCount?: number;
};

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/**
 * Description: Header Bell Icon popover showing unread badge, recent software notifications, Mark as Read, Mark All as Read, and View All link.
 * Input: Panel (`platform` | `tenant` | `customer`), dedicated inbox link, and optional SSR unread count.
 * Output: Accessible Bell button + viewport-aware Popover + PushClientManager.
 * Use case: Platform Topbar, Tenant SiteHeader, and Customer SiteHeader.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function NotificationBell({
  panel,
  inboxHref,
  initialUnreadCount = 0,
}: NotificationBellProps) {
  const [open, setOpen]               = useState(false);
  const [unreadCount, setUnreadCount] = useState(initialUnreadCount);
  const [items, setItems]             = useState<InboxItemView[]>([]);
  const [loading, setLoading]         = useState(false);
  const [markingAll, setMarkingAll]     = useState(false);
  const [error, setError]               = useState<string | null>(null);
  const [actionError, setActionError]   = useState<string | null>(null);
  const panelId                         = useId();

  const loadRecent = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      setActionError(null);
      try {
        const resp = await fetch(
          `${notificationApiBase(panel)}/inbox?page=1&pageSize=6`,
          { cache: "no-store" },
        );
        if (!resp.ok) {
          if (!silent) setError("Could not load notifications.");
          return;
        }
        const data = (await resp.json()) as InboxPageResult;
        setItems(data.items);
        setUnreadCount(data.unreadCount);
      } catch {
        if (!silent) setError("Could not load notifications.");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [panel],
  );

  // Sync unread badge gently on mount, window focus, foreground push, and every 30s while visible.
  useEffect(() => {
    const initialTimer = window.setTimeout(() => {
      void loadRecent(true);
    }, 0);

    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadRecent(true);
    }, 30_000);

    function onFocusOrPush() {
      if (document.visibilityState === "visible") void loadRecent(true);
    }

    window.addEventListener("focus", onFocusOrPush);
    window.addEventListener(NOTIFICATION_RECEIVED_EVENT, onFocusOrPush);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocusOrPush);
      window.removeEventListener(NOTIFICATION_RECEIVED_EVENT, onFocusOrPush);
    };
  }, [loadRecent]);

  async function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (nextOpen) await loadRecent(false);
  }

  async function handleMarkRead(id: string) {
    setActionError(null);
    try {
      const resp = await fetch(`${notificationApiBase(panel)}/inbox`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ panel, action: "mark_read", id }),
      });
      if (!resp.ok) {
        setActionError("Could not mark notification as read.");
        return;
      }
      const data = (await resp.json()) as { unreadCount?: number };
      setItems((prev) =>
        prev.map((item) => (item.id === id ? { ...item, isRead: true, readAt: new Date().toISOString() } : item)),
      );
      if (typeof data.unreadCount === "number") setUnreadCount(data.unreadCount);
    } catch {
      setActionError("Could not mark notification as read.");
    }
  }

  async function handleMarkAllRead() {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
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
      setItems((prev) => prev.map((item) => ({ ...item, isRead: true, readAt: new Date().toISOString() })));
      setUnreadCount(0);
    } catch {
      setActionError("Could not mark all notifications as read.");
    } finally {
      setMarkingAll(false);
    }
  }

  const label = unreadCount > 0 ? `Notifications (${unreadCount} unread)` : "Notifications";

  return (
    <>
      <PushClientManager panel={panel} />
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            className="relative min-h-8 min-w-8 text-fg-muted hover:text-fg"
          >
            <Bell aria-hidden="true" className="size-4" />
            {unreadCount > 0 ? (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular-nums"
              >
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            ) : null}
          </Button>
        </PopoverTrigger>
        <PopoverContent id={panelId} align="end" sideOffset={8} className="w-[min(24rem,calc(100vw-2rem))] p-0">
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div className="flex items-center gap-2">
              <p className="text-sm font-semibold text-fg">Notifications</p>
              {unreadCount > 0 ? (
                <Badge variant="secondary" className="text-[11px] tabular-nums">
                  {unreadCount} unread
                </Badge>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={markingAll || unreadCount === 0}
              onClick={handleMarkAllRead}
            >
              {markingAll ? <Spinner className="mr-1 size-3" /> : <CheckCheck aria-hidden="true" className="mr-1 size-3.5" />}
              Mark all read
            </Button>
          </div>

          <div className="max-h-80 overflow-y-auto">
            {actionError ? (
              <div role="alert" className="border-b border-destructive/20 bg-destructive/10 px-4 py-2 text-xs text-destructive">
                {actionError}
              </div>
            ) : null}
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-fg-muted">
                <Spinner className="size-4" />
                Loading notifications…
              </div>
            ) : error ? (
              <div className="flex flex-col items-center gap-2 p-4 text-center text-sm text-destructive">
                <p>{error}</p>
                <Button type="button" variant="outline" size="xs" onClick={() => void loadRecent(false)}>
                  Retry
                </Button>
              </div>
            ) : items.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  size="sm"
                  icon="info"
                  title="No notifications yet"
                  description="New in-app notifications will appear here when delivered."
                />
              </div>
            ) : (
              <ul className="divide-y divide-border">
                {items.map((item) => {
                  const typeLabel =
                    NOTIFICATION_TYPE_LABELS[item.notificationType as NotificationTypeValue] ?? "Notification";
                  return (
                    <li
                      key={item.id}
                      className={cn(
                        "flex flex-col gap-1.5 px-4 py-3 transition-colors",
                        item.isRead ? "bg-transparent" : "bg-accent-soft/60",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          {!item.isRead ? (
                            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-primary" />
                          ) : null}
                          <p className={cn("truncate text-sm", item.isRead ? "font-normal text-fg" : "font-semibold text-fg")}>
                            {item.subject}
                          </p>
                        </div>
                        <span className="shrink-0 text-[11px] text-fg-subtle tabular-nums">
                          {formatShortTime(item.createdAt)}
                        </span>
                      </div>
                      <p className="line-clamp-2 text-xs text-fg-muted">{item.description}</p>
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <Badge variant="outline" className="h-5 text-[10px] font-normal">
                          {typeLabel}
                        </Badge>
                        {!item.isRead ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => handleMarkRead(item.id)}
                          >
                            Mark as read
                          </Button>
                        ) : (
                          <span className="text-[11px] text-fg-subtle">Read</span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <Separator />
          <div className="flex flex-col gap-2 px-4 py-3">
            <PushOptInControl panel={panel} />
            <Button asChild variant="outline" size="sm" className="w-full" onClick={() => setOpen(false)}>
              <Link href={inboxHref}>View All Notifications</Link>
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </>
  );
}
