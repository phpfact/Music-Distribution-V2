import { ToneBadge, type BadgeTone } from "@/components/shared";
import {
  DELIVERY_STATUS_LABELS,
  OVERALL_STATUS_LABELS,
  type DeliveryStatusValue,
  type OverallStatusValue,
} from "@/lib/notifications/types";

const OVERALL_TONE: Record<OverallStatusValue, BadgeTone> = {
  draft: "neutral",
  queued: "accent",
  processing: "accent",
  completed: "success",
  partially_failed: "warning",
  failed: "danger",
};

const DELIVERY_TONE: Record<DeliveryStatusValue, BadgeTone> = {
  pending: "neutral",
  queued: "accent",
  sending: "accent",
  sent: "success",
  delivered: "success",
  created: "success",
  failed: "danger",
  retrying: "warning",
  skipped: "neutral",
};

/**
 * Description: Render the themed overall notification status badge.
 * Input: OverallStatusValue (`draft`, `queued`, `processing`, `completed`, `partially_failed`, `failed`).
 * Output: Accessible ToneBadge with consistent color semantics.
 * Use case: Notification History table and Notification Detail header.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function OverallStatusBadge({ status }: { status: OverallStatusValue }) {
  return <ToneBadge tone={OVERALL_TONE[status] ?? "neutral"}>{OVERALL_STATUS_LABELS[status] ?? status}</ToneBadge>;
}

/**
 * Description: Render a per-delivery / per-channel status badge (`Sent` distinct from `Delivered`).
 * Input: DeliveryStatusValue.
 * Output: Accessible ToneBadge.
 * Use case: Channel delivery breakdown and recipient delivery table.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function DeliveryStatusBadge({ status }: { status: DeliveryStatusValue }) {
  return <ToneBadge tone={DELIVERY_TONE[status] ?? "neutral"}>{DELIVERY_STATUS_LABELS[status] ?? status}</ToneBadge>;
}
