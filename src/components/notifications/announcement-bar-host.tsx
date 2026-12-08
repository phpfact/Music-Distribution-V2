"use client";

import { AlertTriangle, CheckCircle2, Info, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { TenantAnnouncementView } from "@/lib/notifications/announcements";
import type { AnnouncementStyleValue } from "@/lib/notifications/types";
import { cn } from "@/lib/utils";

const STYLE_CLASSES: Record<AnnouncementStyleValue, string> = {
  info: "border-b border-border bg-accent-soft text-fg",
  success: "border-b border-emerald-500/30 bg-emerald-500/10 text-fg",
  warning: "border-b border-amber-500/30 bg-amber-500/10 text-fg",
  danger: "border-b border-destructive/30 bg-destructive/10 text-fg",
};

function StyleIcon({ style }: { style: AnnouncementStyleValue }) {
  if (style === "success") return <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />;
  if (style === "warning") return <AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />;
  if (style === "danger") return <ShieldAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />;
  return <Info aria-hidden="true" className="size-4 shrink-0 text-primary" />;
}

/**
 * Description: Thin top Announcement Bar rendered strictly on the Tenant Staff Dashboard (/tenant/**).
 * Input: Server-fetched initial active announcements for the signed-in staff user.
 * Output: Dismissible, style-coded announcement strips at the top of the tenant workspace.
 * Use case: src/app/(workspace)/tenant/layout.tsx only (never in /customer/**).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function AnnouncementBarHost({
  initialAnnouncements,
}: {
  initialAnnouncements: TenantAnnouncementView[];
}) {
  const [announcements, setAnnouncements] = useState<TenantAnnouncementView[]>(initialAnnouncements);
  const [dismissingId, setDismissingId]   = useState<string | null>(null);

  if (announcements.length === 0) return null;

  async function handleDismiss(id: string) {
    if (dismissingId) return;
    setDismissingId(id);
    try {
      const resp = await fetch(`/tenant/api/workspace/announcements/${encodeURIComponent(id)}/dismiss`, {
        method: "POST",
      });
      if (resp.ok) {
        setAnnouncements((prev) => prev.filter((item) => item.id !== id));
      }
    } finally {
      setDismissingId(null);
    }
  }

  return (
    <div role="region" aria-label="Workspace announcements" className="flex flex-col">
      {announcements.map((item) => (
        <div
          key={item.id}
          data-announcement-id={item.id}
          data-announcement-style={item.style}
          className={cn(
            "flex min-h-10 items-center justify-between gap-3 px-4 py-2 text-xs sm:px-6 sm:text-sm",
            STYLE_CLASSES[item.style],
          )}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <StyleIcon style={item.style} />
            <p className="min-w-0 flex-1">
              <span className="font-semibold">{item.title}</span>
              {item.message ? (
                <span className="ml-2 text-fg-muted">{item.message}</span>
              ) : null}
            </p>
          </div>
          {item.dismissible ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Dismiss announcement: ${item.title}`}
              disabled={dismissingId === item.id}
              onClick={() => handleDismiss(item.id)}
              className="min-h-6 min-w-6 shrink-0"
            >
              <X aria-hidden="true" className="size-3.5" />
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
