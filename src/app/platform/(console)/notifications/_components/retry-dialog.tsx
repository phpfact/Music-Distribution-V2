"use client";

import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { Notice, Spinner } from "@/components/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import type { RetryPopupModel } from "@/lib/notifications/engine";
import { cn } from "@/lib/utils";
import { loadRetryModelAction, retryNotificationAction } from "../actions";

type RetryNotificationDialogProps = {
  notificationId: string | null;
  onClose: () => void;
  onSuccess?: (message: string) => void;
};

/**
 * Description: Channel-selection Retry modal enforcing independent retry per selected channel and blocking Announcement Bar / Software Notification resends.
 * Input: Open notification ID, close callback, and success callback.
 * Output: Accessible shadcn Dialog with Select All / Deselect All, channel eligibility hints, and duplicate-submit protection.
 * Use case: Retry buttons on Notification History and Notification Detail pages.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function RetryNotificationDialog({
  notificationId,
  onClose,
  onSuccess,
}: RetryNotificationDialogProps) {
  const [model, setModel]                  = useState<RetryPopupModel | null>(null);
  const [loadError, setLoadError]          = useState<string | null>(null);
  const [selected, setSelected]            = useState<string[]>([]);
  const [includeSucceeded, setIncludeSucc] = useState(false);
  const [submitting, setSubmitting]        = useState(false);
  const [submitError, setSubmitError]      = useState<string | null>(null);

  useEffect(() => {
    if (!notificationId) return;

    let cancelled = false;
    loadRetryModelAction(notificationId)
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setModel(null);
          setLoadError(res.error);
          return;
        }
        setLoadError(null);
        setSubmitError(null);
        setIncludeSucc(false);
        setModel(res.model);
        // Pre-select only eligible channels that currently have failed/pending deliveries.
        const defaults = res.model.channels
          .filter((ch) => ch.eligibleForRetry && ch.failedOrPendingCount > 0)
          .map((ch) => ch.channelKey);
        setSelected(defaults);
      })
      .catch(() => {
        if (!cancelled) setLoadError("Could not load channel retry options.");
      });

    return () => {
      cancelled = true;
    };
  }, [notificationId]);

  const loading = Boolean(notificationId && model?.notificationId !== notificationId && !loadError);

  function handleDialogClose() {
    setModel(null);
    setLoadError(null);
    setSubmitError(null);
    setSelected([]);
    setIncludeSucc(false);
    onClose();
  }

  const eligibleKeys = model?.channels.filter((ch) => ch.eligibleForRetry).map((ch) => ch.channelKey) ?? [];

  function toggleChannel(key: string, checked: boolean) {
    setSelected((prev) =>
      checked ? [...new Set([...prev, key])] : prev.filter((item) => item !== key),
    );
  }

  async function handleSubmit() {
    if (!notificationId || submitting || selected.length === 0) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const requestId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

      const res = await retryNotificationAction(notificationId, {
        selectedChannels: selected,
        retryRequestId: requestId,
        includeSucceeded,
      });

      if (!res.ok) {
        setSubmitError(res.error);
        return;
      }

      onSuccess?.(res.message);
      handleDialogClose();
    } catch {
      setSubmitError("Retry submission failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={Boolean(notificationId)} onOpenChange={(open) => !open && !submitting && handleDialogClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Retry Notification Delivery</DialogTitle>
          <DialogDescription>
            {model
              ? `Choose which eligible channels to retry for "${model.subject}". Announcement Bar and Software Notification are never recreated during retries.`
              : "Loading channel retry eligibility…"}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-fg-muted">
            <Spinner className="size-4" /> Checking channel availability and delivery status…
          </div>
        ) : loadError ? (
          <Notice variant="error">{loadError}</Notice>
        ) : model ? (
          <div className="space-y-4">
            {submitError ? <Notice variant="error">{submitError}</Notice> : null}

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-fg-muted">
                Selected Channels ({selected.length} / {eligibleKeys.length} eligible)
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={eligibleKeys.length === 0 || submitting}
                  onClick={() => setSelected(eligibleKeys)}
                >
                  Select All
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={selected.length === 0 || submitting}
                  onClick={() => setSelected([])}
                >
                  Deselect All
                </Button>
              </div>
            </div>

            <div className="divide-y divide-border rounded-lg border border-border">
              {model.channels.map((ch) => {
                const isChecked = selected.includes(ch.channelKey);
                const disabled  = !ch.eligibleForRetry || submitting;
                return (
                  <label
                    key={ch.channelKey}
                    className={cn(
                      "flex items-start gap-3 p-3.5 transition-colors",
                      disabled ? "cursor-not-allowed bg-muted/30 opacity-75" : "cursor-pointer hover:bg-muted/20",
                    )}
                  >
                    <Checkbox
                      checked={isChecked}
                      disabled={disabled}
                      onCheckedChange={(checked) => toggleChannel(ch.channelKey, Boolean(checked))}
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-medium text-fg">{ch.displayName}</span>
                        <div className="flex items-center gap-1.5 text-xs">
                          {ch.failedOrPendingCount > 0 ? (
                            <Badge variant="destructive-soft">{ch.failedOrPendingCount} failed/pending</Badge>
                          ) : null}
                          {ch.succeededCount > 0 ? (
                            <Badge variant="secondary">{ch.succeededCount} succeeded</Badge>
                          ) : null}
                        </div>
                      </div>
                      {!ch.eligibleForRetry && ch.disabledReason ? (
                        <p className="text-xs text-fg-muted">{ch.disabledReason}</p>
                      ) : null}
                    </div>
                  </label>
                );
              })}
            </div>

            <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/20 p-3">
              <Checkbox
                id="retry-include-succeeded"
                checked={includeSucceeded}
                disabled={submitting || eligibleKeys.length === 0}
                onCheckedChange={(v) => setIncludeSucc(Boolean(v))}
                className="mt-0.5"
              />
              <Label htmlFor="retry-include-succeeded" className="cursor-pointer text-xs leading-relaxed text-fg-muted">
                Also resend to recipients whose delivery on the checked channel(s) already succeeded (default: retry only failed, skipped, or pending recipients).
              </Label>
            </div>
          </div>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={loading || submitting || selected.length === 0 || !model}
            onClick={handleSubmit}
          >
            {submitting ? (
              <Spinner className="mr-1.5 size-4" />
            ) : (
              <RotateCcw aria-hidden="true" className="mr-1.5 size-4" />
            )}
            Retry Selected Channels
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
