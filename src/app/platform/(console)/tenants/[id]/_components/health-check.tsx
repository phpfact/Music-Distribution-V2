"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "../../../_components/icons";
import { Notice } from "../../../_components/notice";
import { Spinner } from "../../../_components/spinner";
import { ToneBadge, type BadgeTone } from "../../../_components/status-badge";
import type { TenantHealthCheckActionResult } from "../../action-types";
import { formatDateTime } from "../../format";
import {
  checkTenantDatabaseHealthAction,
  checkTenantStorageHealthAction,
} from "../../manage-actions";

const ACTION_FAILED = "Health check could not be run right now. Try again shortly.";

export type HealthCheckTarget = "database" | "storage";

type TargetConfig = {
  label: string;
  buttonAriaLabel: string;
  run: (tenantId: string) => Promise<TenantHealthCheckActionResult>;
};

const TARGETS: Readonly<Record<HealthCheckTarget, TargetConfig>> = {
  database: {
    label: "Database connection",
    buttonAriaLabel: "Check database connection health",
    run: checkTenantDatabaseHealthAction,
  },
  storage: {
    label: "MinIO connection",
    buttonAriaLabel: "Check MinIO storage connection health",
    run: checkTenantStorageHealthAction,
  },
};

type CheckOutcome = {
  status: "healthy" | "unhealthy";
  message: string;
  latencyMs: number | null;
  checkedAt: string | null;
};

type HealthCheckControlProps = {
  tenantId: string;
  target: HealthCheckTarget;
  disabled?: boolean;
};

/**
 * Description: Render an inline live connection health-check control for a
 *   tenant's Database or Storage (MinIO AIStor) section.
 * Input: Tenant id, target ("database" | "storage"), and optional disabled flag.
 * Output: Status badge (Not checked / Healthy / Unhealthy), "Health check"
 *   button with loading spinner, and live diagnostic result Notice.
 * Use case: Database Information and Storage Information cards on /platform/tenants/[id].
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function HealthCheckControl({
  tenantId,
  target,
  disabled = false,
}: HealthCheckControlProps) {
  const [pending, startTransition] = useTransition();
  const [outcome, setOutcome]        = useState<CheckOutcome | null>(null);
  const config                       = TARGETS[target];

  function runCheck() {
    if (pending || disabled) return;
    startTransition(async () => {
      try {
        const res = await config.run(tenantId);
        if (!res.ok) {
          setOutcome({
            status: "unhealthy",
            message: res.message,
            latencyMs: null,
            checkedAt: new Date().toISOString(),
          });
          return;
        }
        setOutcome({
          status: res.status,
          message: res.message,
          latencyMs: res.latencyMs,
          checkedAt: res.checkedAt,
        });
      } catch {
        setOutcome({
          status: "unhealthy",
          message: ACTION_FAILED,
          latencyMs: null,
          checkedAt: new Date().toISOString(),
        });
      }
    });
  }

  const badgeTone: BadgeTone = pending
    ? "warning"
    : outcome === null
      ? "neutral"
      : outcome.status === "healthy"
        ? "success"
        : "danger";

  const badgeText = pending
    ? "Checking…"
    : outcome === null
      ? "Not checked"
      : outcome.status === "healthy"
        ? "Healthy"
        : "Unhealthy";

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface-2/40 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Icon name="activity" className="size-4 shrink-0 text-fg-muted" />
          <span className="text-sm font-medium text-fg">{config.label}</span>
          <ToneBadge tone={badgeTone}>{badgeText}</ToneBadge>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={runCheck}
          disabled={pending || disabled}
          aria-label={config.buttonAriaLabel}
        >
          {pending ? (
            <Spinner size="sm" />
          ) : (
            <Icon name="refresh-cw" className="size-4" />
          )}
          {pending ? "Checking…" : "Health check"}
        </Button>
      </div>

      <div aria-live="polite" className="empty:hidden">
        {outcome ? (
          <Notice
            variant={outcome.status === "healthy" ? "success" : "error"}
            title={outcome.status === "healthy" ? "Healthy" : "Unhealthy"}
          >
            <div className="flex flex-col gap-1">
              <span>{outcome.message}</span>
              <span className="text-xs opacity-85">
                {outcome.latencyMs !== null ? `Latency: ${outcome.latencyMs} ms` : null}
                {outcome.latencyMs !== null && outcome.checkedAt ? " · " : null}
                {outcome.checkedAt ? `Checked ${formatDateTime(outcome.checkedAt)}` : null}
              </span>
            </div>
          </Notice>
        ) : null}
      </div>
    </div>
  );
}
