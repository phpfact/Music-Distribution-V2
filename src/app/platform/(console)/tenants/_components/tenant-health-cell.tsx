"use client";

import { useCallback, useRef, useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Icon, type IconName } from "../../_components/icons";
import { Spinner } from "../../_components/spinner";
import { FOCUS_RING } from "../../_components/styles";
import type { ServiceHealthStatus, TenantHealthService } from "../action-types";
import { formatDateTime } from "../format";
import type { DomainStatus } from "../labels";
import { TENANTS_PATH } from "../list-query";

type ServiceEntryState = {
  status: ServiceHealthStatus;
  message: string;
  latencyMs: number | null;
  checkedAt: string | null;
  checking: boolean;
  requestError: boolean;
};

type HealthStateMap = Record<TenantHealthService, ServiceEntryState>;

type ServiceMeta = {
  key: TenantHealthService;
  label: string;
  shortLabel: string;
  icon: IconName;
};

const SERVICES: readonly ServiceMeta[] = [
  { key: "database", label: "Database", shortLabel: "DB", icon: "database" },
  { key: "storage", label: "MinIO Storage", shortLabel: "MinIO", icon: "hard-drive" },
  { key: "testing_domain", label: "Testing Domain", shortLabel: "Test", icon: "flask-conical" },
  { key: "live_domain", label: "Live Domain", shortLabel: "Live", icon: "globe" },
];

const STATUS_META: Record<
  ServiceHealthStatus,
  {
    label: string;
    dotClass: string;
    chipClass: string;
    tooltipToneClass: string;
  }
> = {
  healthy: {
    label: "Healthy",
    dotClass: "bg-emerald-500 ring-2 ring-emerald-500/20 dark:bg-emerald-400 dark:ring-emerald-400/25",
    chipClass: "border-success/35 bg-success-soft/70 hover:border-success/65",
    tooltipToneClass: "text-emerald-400 dark:text-emerald-700",
  },
  unhealthy: {
    label: "Unhealthy",
    dotClass: "bg-red-500 ring-2 ring-red-500/20 dark:bg-red-400 dark:ring-red-400/25",
    chipClass: "border-destructive/40 bg-destructive/10 hover:border-destructive/70",
    tooltipToneClass: "text-red-400 dark:text-red-700",
  },
  unknown: {
    label: "Pending / Unknown",
    dotClass: "bg-amber-400 ring-2 ring-amber-400/25 dark:bg-amber-300 dark:ring-amber-300/25",
    chipClass: "border-line bg-surface-2/60 hover:border-line-strong hover:bg-surface-hover",
    tooltipToneClass: "text-amber-300 dark:text-amber-700",
  },
};

const REQUEST_FAILED_MESSAGE = "Health check could not be completed. Try again shortly.";

/**
 * Description: Build the initial client-side state for the four service health indicators.
 * Input: Configured testing domain host and optional live domain host/status.
 * Output: Initial HealthStateMap starting in unknown/pending state without background requests.
 * Use case: TenantHealthCell initial render.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
function createInitialState(
  testingDomainHost: string | null,
  liveDomainHost: string | null,
  liveDomainStatus: DomainStatus | null,
): HealthStateMap {
  const liveInitialMessage = !liveDomainHost
    ? "No live domain is configured for this tenant. Click to verify."
    : liveDomainStatus === "pending"
      ? `Live domain (${liveDomainHost}) is pending DNS verification. Click to check.`
      : `Live domain (${liveDomainHost}) has not been checked yet. Click to verify.`;

  return {
    database: {
      status: "unknown",
      message: "Database connectivity has not been checked yet. Click to verify.",
      latencyMs: null,
      checkedAt: null,
      checking: false,
      requestError: false,
    },
    storage: {
      status: "unknown",
      message: "MinIO storage connectivity has not been checked yet. Click to verify.",
      latencyMs: null,
      checkedAt: null,
      checking: false,
      requestError: false,
    },
    testing_domain: {
      status: "unknown",
      message: testingDomainHost
        ? `Testing domain (${testingDomainHost}) has not been checked yet. Click to verify.`
        : "Testing domain status has not been checked yet. Click to verify.",
      latencyMs: null,
      checkedAt: null,
      checking: false,
      requestError: false,
    },
    live_domain: {
      status: "unknown",
      message: liveInitialMessage,
      latencyMs: null,
      checkedAt: null,
      checking: false,
      requestError: false,
    },
  };
}

type TenantHealthCellProps = {
  tenantId: string;
  tenantName: string;
  testingDomainHost: string | null;
  liveDomainHost: string | null;
  liveDomainStatus: DomainStatus | null;
  showInlineStatus?: boolean;
};

/**
 * Description: Render the four independent service health indicators (Database, MinIO Storage,
 *   Testing Domain, Live Domain) with per-service and check-all refresh actions.
 * Input: Tenant identity, domain hints, and optional inline status toggle for mobile cards.
 * Output: Accessible icon+dot indicator buttons with rich tooltips, loading spinners,
 *   duplicate-request guards, and sanitized error feedback.
 * Use case: Health column in TenantTable and Health field in TenantCard (/platform/tenants).
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
export function TenantHealthCell({
  tenantId,
  tenantName,
  testingDomainHost,
  liveDomainHost,
  liveDomainStatus,
  showInlineStatus = false,
}: TenantHealthCellProps) {
  const [states, setStates] = useState<HealthStateMap>(() =>
    createInitialState(testingDomainHost, liveDomainHost, liveDomainStatus),
  );
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [announcement, setAnnouncement]   = useState<string>("");
  const inFlightRef = useRef<Record<TenantHealthService, boolean>>({
    database: false,
    storage: false,
    testing_domain: false,
    live_domain: false,
  });

  const runCheck = useCallback(
    async (service: TenantHealthService) => {
      if (inFlightRef.current[service]) return;
      inFlightRef.current[service] = true;
      setFeedbackError(null);

      setStates((prev) => ({
        ...prev,
        [service]: { ...prev[service], checking: true, requestError: false },
      }));

      const serviceLabel = SERVICES.find((item) => item.key === service)?.label ?? service;

      try {
        const response = await fetch(`${TENANTS_PATH}/${encodeURIComponent(tenantId)}/health`, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ service }),
        });

        const payload = (await response.json().catch(() => null)) as
          | {
              ok: true;
              service: TenantHealthService;
              status: ServiceHealthStatus;
              message: string;
              latencyMs: number | null;
              checkedAt: string;
            }
          | { ok: false; message?: string }
          | null;

        if (!response.ok || !payload || !payload.ok) {
          const errorMessage =
            payload && !payload.ok && typeof payload.message === "string" && payload.message.trim().length > 0
              ? payload.message
              : REQUEST_FAILED_MESSAGE;
          setStates((prev) => ({
            ...prev,
            [service]: {
              ...prev[service],
              status: "unknown",
              message: errorMessage,
              latencyMs: null,
              checkedAt: new Date().toISOString(),
              checking: false,
              requestError: true,
            },
          }));
          setFeedbackError(`${serviceLabel}: ${errorMessage}`);
          setAnnouncement(`${tenantName} ${serviceLabel} health check could not be completed. ${errorMessage}`);
          return;
        }

        setStates((prev) => ({
          ...prev,
          [service]: {
            status: payload.status,
            message: payload.message,
            latencyMs: payload.latencyMs,
            checkedAt: payload.checkedAt,
            checking: false,
            requestError: false,
          },
        }));
        setAnnouncement(
          `${tenantName} ${serviceLabel}: ${STATUS_META[payload.status].label}. ${payload.message}`,
        );
      } catch {
        setStates((prev) => ({
          ...prev,
          [service]: {
            ...prev[service],
            status: "unknown",
            message: REQUEST_FAILED_MESSAGE,
            latencyMs: null,
            checkedAt: new Date().toISOString(),
            checking: false,
            requestError: true,
          },
        }));
        setFeedbackError(`${serviceLabel}: ${REQUEST_FAILED_MESSAGE}`);
        setAnnouncement(`${tenantName} ${serviceLabel} health check failed. ${REQUEST_FAILED_MESSAGE}`);
      } finally {
        inFlightRef.current[service] = false;
      }
    },
    [tenantId, tenantName],
  );

  const runAllChecks = useCallback(() => {
    setFeedbackError(null);
    void Promise.allSettled(
      SERVICES.map((service) =>
        inFlightRef.current[service.key] ? Promise.resolve() : runCheck(service.key),
      ),
    );
  }, [runCheck]);

  const anyChecking = SERVICES.some((service) => states[service.key].checking);
  const allChecking = SERVICES.every((service) => states[service.key].checking);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label={`Service health for ${tenantName}`}>
        {SERVICES.map((service) => {
          const entry      = states[service.key];
          const statusMeta = STATUS_META[entry.status];
          const statusText = entry.checking ? "Checking…" : statusMeta.label;
          const ariaLabel  = `${service.label} for ${tenantName}: ${statusText}. ${entry.message} Click to refresh.`;

          return (
            <Tooltip key={service.key}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => void runCheck(service.key)}
                  disabled={entry.checking}
                  aria-label={ariaLabel}
                  aria-busy={entry.checking}
                  className={cn(
                    "inline-flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-md border px-1.5 text-fg transition-colors motion-reduce:transition-none disabled:cursor-wait disabled:opacity-75",
                    statusMeta.chipClass,
                    FOCUS_RING,
                  )}
                >
                  <Icon name={service.icon} className="size-3.5 shrink-0 text-fg-muted" />
                  {entry.checking ? (
                    <Spinner size="sm" className="size-2.5 text-fg-muted" />
                  ) : (
                    <span
                      aria-hidden="true"
                      className={cn("size-2 shrink-0 rounded-full", statusMeta.dotClass)}
                    />
                  )}
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={6} className="max-w-72 p-2.5 text-left">
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      <Icon name={service.icon} className="size-3.5 shrink-0 opacity-85" />
                      {service.label}
                    </span>
                    <span className={cn("font-semibold", entry.checking ? "opacity-80" : statusMeta.tooltipToneClass)}>
                      {statusText}
                    </span>
                  </div>
                  <p className="text-[11px] leading-snug opacity-90">{entry.message}</p>
                  {entry.checkedAt ? (
                    <p className="text-[10px] opacity-75">
                      {entry.latencyMs !== null ? `${entry.latencyMs} ms · ` : null}
                      Checked {formatDateTime(entry.checkedAt)}
                    </p>
                  ) : null}
                  {!entry.checking ? (
                    <p className="text-[10px] opacity-70">Click icon to recheck</p>
                  ) : null}
                </div>
              </TooltipContent>
            </Tooltip>
          );
        })}

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={runAllChecks}
              disabled={allChecking}
              aria-label={`Refresh all service health checks for ${tenantName}`}
              aria-busy={anyChecking}
              className={cn(
                "inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-fg-muted transition-colors hover:border-line-strong hover:bg-surface-hover hover:text-fg motion-reduce:transition-none disabled:cursor-wait disabled:opacity-65",
                FOCUS_RING,
              )}
            >
              <Icon
                name="refresh-cw"
                className={cn("size-3.5", anyChecking && "animate-spin motion-reduce:animate-none")}
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {anyChecking ? "Checking service health…" : "Refresh all 4 services"}
          </TooltipContent>
        </Tooltip>
      </div>

      {showInlineStatus ? (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-fg-muted">
          {SERVICES.map((service) => {
            const entry = states[service.key];
            const label = entry.checking
              ? "Checking…"
              : entry.status === "healthy"
                ? "Healthy"
                : entry.status === "unhealthy"
                  ? "Unhealthy"
                  : "Pending";
            return (
              <li key={service.key} className="inline-flex items-center gap-1">
                <span>{service.shortLabel}:</span>
                <span
                  className={cn(
                    "font-medium",
                    entry.status === "healthy"
                      ? "text-success"
                      : entry.status === "unhealthy"
                        ? "text-destructive"
                        : "text-fg-subtle",
                  )}
                >
                  {label}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}

      {feedbackError ? (
        <p role="alert" className="max-w-56 text-[11px] leading-tight text-destructive">
          {feedbackError}
        </p>
      ) : null}

      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
