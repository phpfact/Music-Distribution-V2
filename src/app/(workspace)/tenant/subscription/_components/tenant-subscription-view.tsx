"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, CreditCard, Sparkles, TicketPercent } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { SubscriptionStatus } from "@/generated/prisma/control/client";
import {
  daysRemainingUtc,
  formatIntervalLabel,
  formatMinorCurrency,
  formatStorageBytes,
} from "@/lib/subscriptions/date-math";
import type { PlanRecord } from "@/lib/subscriptions/plans";
import type { TenantQuotaUsageSnapshot } from "@/lib/subscriptions/quotas";
import type {
  SubscriptionInvoiceRecord,
  TenantSubscriptionSummary,
} from "@/lib/subscriptions/subscriptions";
import {
  applySubscriptionPlanAction,
  previewCouponAction,
  toggleTenantAutoRenewAction,
} from "../actions";

type Props = {
  subscription: TenantSubscriptionSummary | null;
  usage: TenantQuotaUsageSnapshot;
  availablePlans: PlanRecord[];
  invoices: SubscriptionInvoiceRecord[];
  canManage: boolean;
};

type CouponPreviewState = {
  code: string;
  originalAmountMinor: number;
  discountAppliedMinor: number;
  finalAmountMinor: number;
  currency: string;
};

function badgeVariant(status: SubscriptionStatus | "none"): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "active":
      return "default";
    case "trialing":
      return "secondary";
    case "past_due":
    case "expired":
    case "canceled":
    case "none":
      return "destructive";
  }
}

function UsageMeter({
  label,
  usedLabel,
  limitLabel,
  percent,
  overLimit,
}: {
  label: string;
  usedLabel: string;
  limitLabel: string;
  percent: number | null;
  overLimit: boolean;
}) {
  const clamped = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <div className="space-y-2 rounded-lg border p-4">
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium">{label}</span>
        <span className={overLimit ? "font-semibold text-destructive" : "text-muted-foreground"}>
          {usedLabel} / {limitLabel}
        </span>
      </div>
      {percent !== null ? (
        <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full transition-all ${overLimit ? "bg-destructive" : "bg-primary"}`}
            style={{ width: `${clamped}%` }}
          />
        </div>
      ) : (
        <div className="text-xs text-muted-foreground">Unlimited capacity</div>
      )}
      {overLimit ? (
        <p className="text-xs text-destructive">
          Over plan limit. Existing records remain readable, but new additions are blocked until you upgrade or free capacity.
        </p>
      ) : null}
    </div>
  );
}

export function TenantSubscriptionView({
  subscription,
  usage,
  availablePlans,
  invoices,
  canManage,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [selectedPlanId, setSelectedPlanId] = useState<string>(
    subscription?.planId ?? availablePlans[0]?.id ?? "",
  );
  const [couponInput, setCouponInput] = useState("");
  const [couponPreview, setCouponPreview] = useState<CouponPreviewState | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const selectedPlan = availablePlans.find((p) => p.id === selectedPlanId) ?? null;

  const storageUsedNum = Number(usage.storage.usedBytes);
  const storageLimitNum = usage.storage.limitBytes ? Number(usage.storage.limitBytes) : null;
  const storagePercent =
    storageLimitNum !== null && storageLimitNum > 0
      ? Math.round((storageUsedNum / storageLimitNum) * 100)
      : storageLimitNum === 0 && storageUsedNum > 0
        ? 100
        : null;

  const subTenantPercent =
    usage.subTenants.limit !== null && usage.subTenants.limit > 0
      ? Math.round((usage.subTenants.used / usage.subTenants.limit) * 100)
      : usage.subTenants.limit === 0 && usage.subTenants.used > 0
        ? 100
        : null;

  const customerPercent =
    usage.customers.limit !== null && usage.customers.limit > 0
      ? Math.round((usage.customers.used / usage.customers.limit) * 100)
      : usage.customers.limit === 0 && usage.customers.used > 0
        ? 100
        : null;

  const daysLeft = subscription ? daysRemainingUtc(new Date(subscription.currentPeriodEnd)) : 0;

  function handleSelectPlan(planId: string) {
    setSelectedPlanId(planId);
    setCouponPreview(null);
    setCouponError(null);
  }

  function handleValidateCoupon() {
    if (!selectedPlan || !couponInput.trim()) return;
    setCouponError(null);
    setCouponPreview(null);
    startTransition(async () => {
      const res = await previewCouponAction(selectedPlan.id, couponInput);
      if (!res.ok) {
        setCouponError(res.error);
        return;
      }
      setCouponPreview({
        code: res.code,
        originalAmountMinor: res.originalAmountMinor,
        discountAppliedMinor: res.discountAppliedMinor,
        finalAmountMinor: res.finalAmountMinor,
        currency: res.currency,
      });
    });
  }

  function handleApplyPlan() {
    if (!selectedPlan) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await applySubscriptionPlanAction(
        selectedPlan.id,
        couponPreview?.code ?? (couponInput.trim() || null),
      );
      if (!res.ok) {
        setFeedback({ kind: "error", text: res.error });
        return;
      }
      setCouponInput("");
      setCouponPreview(null);
      setFeedback({
        kind: "success",
        text: `${res.message} Total charged: ${formatMinorCurrency(res.totalMinor, res.currency)}.`,
      });
      router.refresh();
    });
  }

  const anyOverLimit =
    usage.storage.overLimit || usage.subTenants.overLimit || usage.customers.overLimit;

  return (
    <div className="space-y-6">
      {feedback ? (
        <Alert variant={feedback.kind === "error" ? "destructive" : "default"}>
          <AlertDescription>{feedback.text}</AlertDescription>
        </Alert>
      ) : null}

      {!usage.isUsable ? (
        <Alert variant="destructive">
          <AlertTriangle className="size-4" />
          <AlertDescription>
            Your workspace subscription is currently <strong>{usage.effectiveStatus.replace("_", " ")}</strong>.
            New sub-tenant creations, customer creations, and file uploads are paused until you renew or select an active plan below.
          </AlertDescription>
        </Alert>
      ) : anyOverLimit ? (
        <Alert variant="destructive">
          <AlertTriangle className="size-4" />
          <AlertDescription>
            One or more resources exceed your current plan&apos;s quota. Existing data remains accessible, but new creations or uploads are blocked until you upgrade or free capacity.
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Current Plan & Countdown */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <CardTitle>{subscription?.planNameSnapshot ?? "No Plan Assigned"}</CardTitle>
              <Badge variant={badgeVariant(usage.effectiveStatus)}>
                {usage.effectiveStatus.replace("_", " ")}
              </Badge>
            </div>
            <CardDescription>
              {subscription
                ? `${formatMinorCurrency(subscription.priceMinorSnapshot, subscription.currencySnapshot)} every ${formatIntervalLabel(subscription.intervalUnitSnapshot, subscription.intervalCountSnapshot)}`
                : "Select a plan below to activate your workspace."}
            </CardDescription>
          </div>

          {subscription ? (
            <div className="flex flex-wrap items-center gap-6">
              <div className="text-right">
                <div className="text-xs text-muted-foreground">
                  {usage.isUsable ? "Renews / Expires in" : "Period ended"}
                </div>
                <div className="text-lg font-semibold tabular-nums">
                  {usage.isUsable ? `${daysLeft} day${daysLeft === 1 ? "" : "s"}` : "Expired"}
                </div>
                <div className="text-xs text-muted-foreground">
                  {new Date(subscription.currentPeriodEnd).toLocaleDateString("en-US", {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                    timeZone: "UTC",
                  })}{" "}
                  UTC
                </div>
              </div>
              {canManage ? (
                <div className="flex items-center gap-2">
                  <Switch
                    id="auto-renew-switch"
                    checked={subscription.autoRenew}
                    disabled={isPending}
                    onCheckedChange={(checked) =>
                      startTransition(async () => {
                        const res = await toggleTenantAutoRenewAction(checked);
                        setFeedback({
                          kind: res.ok ? "success" : "error",
                          text: res.ok ? res.message : res.error,
                        });
                        router.refresh();
                      })
                    }
                  />
                  <Label htmlFor="auto-renew-switch" className="text-sm">
                    Auto-renew
                  </Label>
                </div>
              ) : null}
            </div>
          ) : null}
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 md:grid-cols-3">
            <UsageMeter
              label="Object Storage"
              usedLabel={formatStorageBytes(BigInt(usage.storage.usedBytes))}
              limitLabel={usage.storage.limitGb === null ? "Unlimited" : `${usage.storage.limitGb} GB`}
              percent={storagePercent}
              overLimit={usage.storage.overLimit}
            />
            <UsageMeter
              label="Sub-Tenants"
              usedLabel={String(usage.subTenants.used)}
              limitLabel={usage.subTenants.limit === null ? "Unlimited" : String(usage.subTenants.limit)}
              percent={subTenantPercent}
              overLimit={usage.subTenants.overLimit}
            />
            <UsageMeter
              label="Customers"
              usedLabel={String(usage.customers.used)}
              limitLabel={usage.customers.limit === null ? "Unlimited" : String(usage.customers.limit)}
              percent={customerPercent}
              overLimit={usage.customers.overLimit}
            />
          </div>
        </CardContent>
      </Card>

      {/* Plan Selection & Coupon Checkout */}
      {canManage ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="size-4" />
              Upgrade, Downgrade, or Renew Plan
            </CardTitle>
            <CardDescription>
              Choose a plan and optionally apply a coupon code for instant server-verified pricing.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid gap-4 md:grid-cols-3">
              {availablePlans.map((plan) => {
                const isSelected = plan.id === selectedPlanId;
                const isCurrent = subscription?.planId === plan.id;
                return (
                  <button
                    key={plan.id}
                    type="button"
                    onClick={() => handleSelectPlan(plan.id)}
                    className={`flex flex-col justify-between rounded-lg border p-4 text-left transition-colors ${
                      isSelected ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted/50"
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">{plan.name}</span>
                        {isCurrent ? <Badge variant="secondary">Current</Badge> : null}
                      </div>
                      <div className="text-2xl font-bold">
                        {formatMinorCurrency(plan.priceMinor, plan.currency)}
                        <span className="text-xs font-normal text-muted-foreground">
                          {" "}
                          / {formatIntervalLabel(plan.intervalUnit, plan.intervalCount)}
                        </span>
                      </div>
                      {plan.description ? (
                        <p className="text-xs text-muted-foreground">{plan.description}</p>
                      ) : null}
                    </div>
                    <ul className="mt-4 space-y-1 border-t pt-3 text-xs text-muted-foreground">
                      <li>Storage: {plan.storageLimitGb === null ? "Unlimited" : `${plan.storageLimitGb} GB`}</li>
                      <li>Sub-Tenants: {plan.maxSubTenants === null ? "Unlimited" : plan.maxSubTenants}</li>
                      <li>Customers: {plan.maxCustomers === null ? "Unlimited" : plan.maxCustomers}</li>
                    </ul>
                  </button>
                );
              })}
            </div>

            {selectedPlan ? (
              <div className="grid gap-4 rounded-lg border bg-muted/30 p-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="tenant-coupon-code" className="flex items-center gap-1.5">
                    <TicketPercent className="size-4" />
                    Have a coupon code?
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      id="tenant-coupon-code"
                      value={couponInput}
                      onChange={(e) => {
                        setCouponInput(e.target.value.toUpperCase());
                        setCouponPreview(null);
                        setCouponError(null);
                      }}
                      placeholder="ENTER CODE"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isPending || !couponInput.trim()}
                      onClick={handleValidateCoupon}
                    >
                      Apply
                    </Button>
                  </div>
                  {couponError ? <p className="text-xs text-destructive">{couponError}</p> : null}
                  {couponPreview ? (
                    <p className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="size-3.5" />
                      Coupon <strong>{couponPreview.code}</strong> applied!
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-col justify-between space-y-3 rounded-md border bg-background p-4">
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Plan Subtotal ({selectedPlan.name})</span>
                      <span>{formatMinorCurrency(selectedPlan.priceMinor, selectedPlan.currency)}</span>
                    </div>
                    {couponPreview ? (
                      <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
                        <span>Discount ({couponPreview.code})</span>
                        <span>-{formatMinorCurrency(couponPreview.discountAppliedMinor, couponPreview.currency)}</span>
                      </div>
                    ) : null}
                    <div className="flex justify-between border-t pt-2 text-base font-semibold">
                      <span>Final Payable</span>
                      <span>
                        {couponPreview
                          ? formatMinorCurrency(couponPreview.finalAmountMinor, couponPreview.currency)
                          : formatMinorCurrency(selectedPlan.priceMinor, selectedPlan.currency)}
                      </span>
                    </div>
                  </div>
                  <Button type="button" disabled={isPending} onClick={handleApplyPlan}>
                    <CreditCard className="mr-1.5 size-4" />
                    {isPending
                      ? "Processing..."
                      : subscription?.planId === selectedPlan.id
                        ? usage.isUsable
                          ? "Renew Current Plan"
                          : "Reactivate Plan"
                        : "Confirm Plan Change"}
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {/* Invoice & Settlement History */}
      <Card>
        <CardHeader>
          <CardTitle>Billing & Settlement History</CardTitle>
          <CardDescription>Immutable record of plan assignments, renewals, and coupon discounts.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {invoices.length === 0 ? (
            <div className="p-6 text-sm text-muted-foreground">No billing transactions yet.</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Action</TableHead>
                  <TableHead>Plan</TableHead>
                  <TableHead>Subtotal</TableHead>
                  <TableHead>Discount</TableHead>
                  <TableHead>Total Paid</TableHead>
                  <TableHead>Coupon</TableHead>
                  <TableHead>Date (UTC)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoices.map((inv) => (
                  <TableRow key={inv.id}>
                    <TableCell className="capitalize">{inv.action}</TableCell>
                    <TableCell>{inv.planNameSnapshot}</TableCell>
                    <TableCell>{formatMinorCurrency(inv.subtotalMinor, inv.currency)}</TableCell>
                    <TableCell>{formatMinorCurrency(inv.discountMinor, inv.currency)}</TableCell>
                    <TableCell className="font-medium">
                      {formatMinorCurrency(inv.totalMinor, inv.currency)}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{inv.couponCodeSnapshot ?? "—"}</TableCell>
                    <TableCell className="text-xs">
                      {new Date(inv.createdAt).toLocaleDateString("en-US", {
                        year: "numeric",
                        month: "short",
                        day: "numeric",
                        timeZone: "UTC",
                      })}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
