"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ToneBadge } from "@/components/shared";
import type { NotificationDetailView } from "@/lib/notifications/queries";

export type DeliveryRow = NotificationDetailView["deliveries"]["rows"][number];

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium" }).format(d);
}

/**
 * Description: Inspect individual attempt logs (including primary SMTP failure + Backup SMTP fallback attempts) for one recipient delivery.
 * Input: Selected DeliveryRow (or null when closed) and close callback.
 * Output: Accessible Dialog listing chronological attempt history with provider keys, fallback badge, message IDs, and errors.
 * Use case: /platform/notifications/[id] delivery table "Attempts" button.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function DeliveryAttemptsDialog({
  delivery,
  onClose,
}: {
  delivery: DeliveryRow | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={Boolean(delivery)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Delivery Attempt History</DialogTitle>
          <DialogDescription>
            {delivery
              ? `${delivery.recipientName} (${delivery.recipientEmail || delivery.recipientScope}) · Channel: ${delivery.channelName}`
              : ""}
          </DialogDescription>
        </DialogHeader>

        {delivery ? (
          delivery.attempts.length === 0 ? (
            <p className="py-4 text-sm text-fg-muted">
              No provider execution attempts have been recorded yet for this delivery.
            </p>
          ) : (
            <div className="max-h-96 space-y-3 overflow-y-auto pr-1">
              {delivery.attempts.map((att) => (
                <div
                  key={att.id}
                  className="space-y-1.5 rounded-lg border border-border bg-card p-3.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-fg">Attempt #{att.attemptNumber}</span>
                      <Badge variant="outline">{att.providerKey}</Badge>
                      {att.isFallback ? <ToneBadge tone="warning">Backup SMTP Fallback</ToneBadge> : null}
                      <Badge variant="secondary">{att.triggerSource}</Badge>
                    </div>
                    <ToneBadge tone={att.status === "succeeded" ? "success" : "danger"}>
                      {att.status === "succeeded" ? "Succeeded" : "Failed"}
                    </ToneBadge>
                  </div>

                  <p className="text-fg-muted">
                    Started: {formatTime(att.startedAt)} · Finished: {formatTime(att.finishedAt)}
                  </p>

                  {att.providerResponseId ? (
                    <p className="font-mono text-[11px] text-fg-muted break-all">
                      Provider Message ID: {att.providerResponseId}
                    </p>
                  ) : null}

                  {att.failureReason || att.errorMessage ? (
                    <p className="rounded bg-destructive/10 px-2.5 py-1.5 text-destructive">
                      {att.failureReason ? <strong>{att.failureReason}: </strong> : null}
                      {att.errorMessage}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          )
        ) : null}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
