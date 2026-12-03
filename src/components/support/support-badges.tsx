"use client";

import { AlertCircle, Check, CheckCheck, Clock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  SUPPORT_CREATOR_TYPE_LABELS,
  SUPPORT_STATUS_LABELS,
  type OptionColorTone,
  type SupportCreatorTypeValue,
  type SupportDeliveryStateValue,
  type SupportTicketStatusValue,
} from "@/lib/support/rules";

const TONE_CLASSES: Record<OptionColorTone, string> = {
  neutral: "border-transparent bg-secondary text-secondary-foreground",
  info: "border-transparent bg-sky-500/15 text-sky-700 dark:text-sky-300",
  success: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  warning: "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300",
  danger: "border-transparent bg-destructive/15 text-destructive",
};

const STATUS_BADGE_TONE: Record<SupportTicketStatusValue, OptionColorTone> = {
  new: "info",
  pending: "warning",
  in_progress: "info",
  settled: "success",
  rejected: "danger",
};

/**
 * Description: Render a semantic theme-aware status badge for a support ticket lifecycle status.
 * Input: SupportTicketStatusValue and optional custom className.
 * Output: Accessible styled Badge with subtle pulse dot for `in_progress`.
 * Use case: Support tables, dashboards, and ticket detail headers across all 3 panels.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function SupportStatusBadge({
  status,
  className,
}: {
  status: SupportTicketStatusValue;
  className?: string;
}) {
  const tone = STATUS_BADGE_TONE[status] ?? "neutral";
  return (
    <Badge variant="outline" className={cn("gap-1.5 font-medium", TONE_CLASSES[tone], className)}>
      {status === "in_progress" ? (
        <span aria-hidden="true" className="size-1.5 rounded-full bg-current motion-safe:animate-pulse" />
      ) : null}
      {SUPPORT_STATUS_LABELS[status] ?? status}
    </Badge>
  );
}

/**
 * Description: Render a dynamic configured option badge (Priority, Ticket Type, Department) with tone styling.
 * Input: Display label string and OptionColorTone.
 * Output: Theme-safe Badge element.
 * Use case: Priority and type pills across tables and detail cards.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function SupportToneBadge({
  label,
  tone = "neutral",
  className,
}: {
  label: string;
  tone?: OptionColorTone | string | null;
  className?: string;
}) {
  const safeTone: OptionColorTone =
    tone === "info" || tone === "success" || tone === "warning" || tone === "danger"
      ? tone
      : "neutral";

  return (
    <Badge variant="outline" className={cn("font-medium", TONE_CLASSES[safeTone], className)}>
      {label}
    </Badge>
  );
}

/**
 * Description: Render human-readable badge identifying which tier created a support ticket.
 * Input: SupportCreatorTypeValue (`tenant_admin` | `sub_tenant` | `customer` | `sub_customer`).
 * Output: Styled Badge element.
 * Use case: Platform & Tenant ticket directory and creator cards.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function SupportCreatorTypeBadge({ creatorType }: { creatorType: SupportCreatorTypeValue }) {
  return (
    <Badge variant="secondary" className="text-[11px] font-medium">
      {SUPPORT_CREATOR_TYPE_LABELS[creatorType] ?? creatorType}
    </Badge>
  );
}

/**
 * Description: Render online/offline presence dot + text label (accessible, never color-only).
 * Input: Boolean `isOnline` and optional `compact` display mode.
 * Output: Green `Online` or neutral `Offline` pill/indicator.
 * Use case: Ticket live chat header and assigned support status.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function PresenceIndicator({
  isOnline,
  compact = false,
  className,
}: {
  isOnline: boolean;
  compact?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs font-medium",
        isOnline ? "text-emerald-600 dark:text-emerald-400" : "text-fg-muted",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-2 shrink-0 rounded-full",
          isOnline ? "bg-emerald-500 ring-2 ring-emerald-500/25" : "bg-muted-foreground/45",
        )}
      />
      <span>{compact ? (isOnline ? "Online" : "Offline") : isOnline ? "Online now" : "Offline"}</span>
    </span>
  );
}

/**
 * Description: Render WhatsApp-style message delivery & read receipt indicator with screen-reader text.
 * Input: SupportDeliveryStateValue (`sending` | `sent` | `delivered` | `read` | `failed`) and timestamps.
 * Output: Semantic checkmark icon + accessible label (`aria-label` / sr-only).
 * Use case: Outgoing chat bubbles in TicketChatPanel.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function DeliveryReceiptIcon({
  state,
  deliveredAt,
  readAt,
}: {
  state: SupportDeliveryStateValue;
  deliveredAt?: string | null;
  readAt?: string | null;
}) {
  if (state === "sending") {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] opacity-80" title="Sending message">
        <Clock aria-hidden="true" className="size-3" />
        <span className="sr-only">Sending</span>
      </span>
    );
  }
  if (state === "failed") {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] text-destructive" title="Message failed to send">
        <AlertCircle aria-hidden="true" className="size-3.5" />
        <span className="sr-only">Failed</span>
      </span>
    );
  }
  if (state === "read") {
    const label = readAt ? `Read at ${new Date(readAt).toLocaleString()}` : "Read";
    return (
      <span
        className="inline-flex items-center text-sky-300 dark:text-sky-400"
        title={label}
        aria-label={label}
      >
        <CheckCheck aria-hidden="true" className="size-3.5" />
      </span>
    );
  }
  if (state === "delivered") {
    const label = deliveredAt ? `Delivered at ${new Date(deliveredAt).toLocaleString()}` : "Delivered";
    return (
      <span
        className="inline-flex items-center opacity-80"
        title={label}
        aria-label={label}
      >
        <CheckCheck aria-hidden="true" className="size-3.5" />
      </span>
    );
  }
  return (
    <span className="inline-flex items-center opacity-70" title="Sent" aria-label="Sent">
      <Check aria-hidden="true" className="size-3.5" />
    </span>
  );
}
