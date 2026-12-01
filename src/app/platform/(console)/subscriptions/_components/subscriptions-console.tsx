"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Archive,
  CheckCircle2,
  CreditCard,
  Edit3,
  History,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Star,
  TicketPercent,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { BillingIntervalUnit, CouponDiscountType, SubscriptionStatus } from "@/generated/prisma/control/client";
import {
  formatIntervalLabel,
  formatMinorCurrency,
  formatStorageBytes,
} from "@/lib/subscriptions/date-math";
import type { CouponRecord, CouponRedemptionRecord } from "@/lib/subscriptions/coupons";
import type { PlanRecord } from "@/lib/subscriptions/plans";
import type {
  SubscriptionInvoiceRecord,
  TenantSubscriptionSummary,
} from "@/lib/subscriptions/subscriptions";
import {
  archivePlanAction,
  assignOrChangeSubscriptionAction,
  cancelSubscriptionAction,
  createCouponAction,
  createPlanAction,
  getTenantBillingHistoryAction,
  reconcileStorageAction,
  restorePlanAction,
  setDefaultPlanAction,
  suspendSubscriptionAction,
  toggleCouponActiveAction,
  updateOverridesAction,
  updatePlanAction,
} from "../actions";

type TabKey = "plans" | "subscriptions" | "coupons";

type Props = {
  plans: PlanRecord[];
  subscriptions: TenantSubscriptionSummary[];
  coupons: CouponRecord[];
  redemptions: CouponRedemptionRecord[];
  permissions: {
    canManagePlans: boolean;
    canManageSubscriptions: boolean;
    canManageCoupons: boolean;
  };
};

function statusBadgeVariant(status: SubscriptionStatus): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "active":
      return "default";
    case "trialing":
      return "secondary";
    case "past_due":
    case "expired":
    case "canceled":
      return "destructive";
  }
}

function formatUtcDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function parseOptionalInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : NaN;
}

export function SubscriptionsConsole({
  plans,
  subscriptions,
  coupons,
  redemptions,
  permissions,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [activeTab, setActiveTab] = useState<TabKey>("plans");
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  // Plan dialog state
  const [planDialogOpen, setPlanDialogOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<PlanRecord | null>(null);
  const [planCode, setPlanCode] = useState("");
  const [planName, setPlanName] = useState("");
  const [planDescription, setPlanDescription] = useState("");
  const [planPriceMinor, setPlanPriceMinor] = useState("0");
  const [planCurrency, setPlanCurrency] = useState("USD");
  const [planIntervalUnit, setPlanIntervalUnit] = useState<BillingIntervalUnit>("month");
  const [planIntervalCount, setPlanIntervalCount] = useState("1");
  const [planTrialDays, setPlanTrialDays] = useState("0");
  const [planStorageGb, setPlanStorageGb] = useState("");
  const [planMaxSubTenants, setPlanMaxSubTenants] = useState("");
  const [planMaxCustomers, setPlanMaxCustomers] = useState("");
  const [planIsDefault, setPlanIsDefault] = useState(false);
  const [planErrors, setPlanErrors] = useState<Record<string, string>>({});

  // Confirm dialog state
  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);

  // Assign / change plan dialog
  const [assignTarget, setAssignTarget] = useState<TenantSubscriptionSummary | null>(null);
  const [assignPlanId, setAssignPlanId] = useState("");
  const [assignCouponCode, setAssignCouponCode] = useState("");

  // Overrides dialog
  const [overrideTarget, setOverrideTarget] = useState<TenantSubscriptionSummary | null>(null);
  const [overrideStorageGb, setOverrideStorageGb] = useState("");
  const [overrideStorageUnlimited, setOverrideStorageUnlimited] = useState(false);
  const [overrideSubTenants, setOverrideSubTenants] = useState("");
  const [overrideSubTenantsUnlimited, setOverrideSubTenantsUnlimited] = useState(false);
  const [overrideCustomers, setOverrideCustomers] = useState("");
  const [overrideCustomersUnlimited, setOverrideCustomersUnlimited] = useState(false);
  const [overrideNotes, setOverrideNotes] = useState("");

  // Tenant billing history dialog
  const [historyTarget, setHistoryTarget] = useState<TenantSubscriptionSummary | null>(null);
  const [historyData, setHistoryData] = useState<{
    invoices: SubscriptionInvoiceRecord[];
    redemptions: CouponRedemptionRecord[];
  } | null>(null);

  // Coupon dialog state
  const [couponDialogOpen, setCouponDialogOpen] = useState(false);
  const [couponCode, setCouponCode] = useState("");
  const [couponDescription, setCouponDescription] = useState("");
  const [couponDiscountType, setCouponDiscountType] = useState<CouponDiscountType>("percentage");
  const [couponDiscountValue, setCouponDiscountValue] = useState("20");
  const [couponCurrency, setCouponCurrency] = useState("");
  const [couponValidFrom, setCouponValidFrom] = useState("");
  const [couponValidUntil, setCouponValidUntil] = useState("");
  const [couponMaxRedemptions, setCouponMaxRedemptions] = useState("");
  const [couponPerTenantLimit, setCouponPerTenantLimit] = useState("1");
  const [couponMinAmount, setCouponMinAmount] = useState("");
  const [couponAllPlans, setCouponAllPlans] = useState(true);
  const [couponPlanIds, setCouponPlanIds] = useState<string[]>([]);
  const [couponErrors, setCouponErrors] = useState<Record<string, string>>({});

  function openCreatePlan() {
    setEditingPlan(null);
    setPlanCode("");
    setPlanName("");
    setPlanDescription("");
    setPlanPriceMinor("0");
    setPlanCurrency("USD");
    setPlanIntervalUnit("month");
    setPlanIntervalCount("1");
    setPlanTrialDays("0");
    setPlanStorageGb("10");
    setPlanMaxSubTenants("10");
    setPlanMaxCustomers("100");
    setPlanIsDefault(false);
    setPlanErrors({});
    setPlanDialogOpen(true);
  }

  function openEditPlan(plan: PlanRecord) {
    setEditingPlan(plan);
    setPlanCode(plan.code);
    setPlanName(plan.name);
    setPlanDescription(plan.description ?? "");
    setPlanPriceMinor(String(plan.priceMinor));
    setPlanCurrency(plan.currency);
    setPlanIntervalUnit(plan.intervalUnit);
    setPlanIntervalCount(String(plan.intervalCount));
    setPlanTrialDays(String(plan.trialDays));
    setPlanStorageGb(plan.storageLimitGb === null ? "" : String(plan.storageLimitGb));
    setPlanMaxSubTenants(plan.maxSubTenants === null ? "" : String(plan.maxSubTenants));
    setPlanMaxCustomers(plan.maxCustomers === null ? "" : String(plan.maxCustomers));
    setPlanIsDefault(plan.isDefault);
    setPlanErrors({});
    setPlanDialogOpen(true);
  }

  function handleSavePlan(e: React.FormEvent) {
    e.preventDefault();
    setPlanErrors({});
    setFeedback(null);

    const priceMinor = Number(planPriceMinor);
    const intervalCount = Number(planIntervalCount);
    const trialDays = Number(planTrialDays || "0");
    const storageLimitGb = parseOptionalInt(planStorageGb);
    const maxSubTenants = parseOptionalInt(planMaxSubTenants);
    const maxCustomers = parseOptionalInt(planMaxCustomers);

    startTransition(async () => {
      const payload = {
        code: planCode,
        name: planName,
        description: planDescription,
        priceMinor: Number.isFinite(priceMinor) ? Math.trunc(priceMinor) : -1,
        currency: planCurrency,
        intervalUnit: planIntervalUnit,
        intervalCount: Number.isFinite(intervalCount) ? Math.trunc(intervalCount) : 0,
        trialDays: Number.isFinite(trialDays) ? Math.trunc(trialDays) : -1,
        storageLimitGb,
        maxSubTenants,
        maxCustomers,
        isDefault: planIsDefault,
      };

      const res = editingPlan
        ? await updatePlanAction(editingPlan.id, payload)
        : await createPlanAction(payload);

      if (!res.ok) {
        if ("fieldErrors" in res && res.fieldErrors) {
          setPlanErrors(res.fieldErrors as Record<string, string>);
        }
        setFeedback({ kind: "error", text: res.error });
        return;
      }

      setPlanDialogOpen(false);
      setFeedback({ kind: "success", text: res.message });
      router.refresh();
    });
  }

  function openOverrides(sub: TenantSubscriptionSummary) {
    setOverrideTarget(sub);
    setOverrideStorageGb(sub.storageLimitGbOverride !== null ? String(sub.storageLimitGbOverride) : "");
    setOverrideStorageUnlimited(sub.overrideStorageUnlimited);
    setOverrideSubTenants(sub.maxSubTenantsOverride !== null ? String(sub.maxSubTenantsOverride) : "");
    setOverrideSubTenantsUnlimited(sub.overrideSubTenantsUnlimited);
    setOverrideCustomers(sub.maxCustomersOverride !== null ? String(sub.maxCustomersOverride) : "");
    setOverrideCustomersUnlimited(sub.overrideCustomersUnlimited);
    setOverrideNotes(sub.overrideNotes ?? "");
  }

  function openHistory(sub: TenantSubscriptionSummary) {
    setHistoryTarget(sub);
    setHistoryData(null);
    startTransition(async () => {
      const res = await getTenantBillingHistoryAction(sub.tenantId);
      if (res.ok) {
        setHistoryData({ invoices: res.invoices, redemptions: res.redemptions });
      } else {
        setFeedback({ kind: "error", text: res.error });
        setHistoryTarget(null);
      }
    });
  }

  function handleSaveCoupon(e: React.FormEvent) {
    e.preventDefault();
    setCouponErrors({});
    setFeedback(null);

    startTransition(async () => {
      const res = await createCouponAction({
        code: couponCode,
        description: couponDescription || null,
        discountType: couponDiscountType,
        discountValue: Math.trunc(Number(couponDiscountValue)),
        currency: couponDiscountType === "fixed_amount" ? (couponCurrency.trim() || null) : null,
        validFrom: couponValidFrom || null,
        validUntil: couponValidUntil || null,
        maxRedemptions: parseOptionalInt(couponMaxRedemptions),
        perTenantLimit: parseOptionalInt(couponPerTenantLimit),
        minPlanAmountMinor: parseOptionalInt(couponMinAmount),
        appliesToAllPlans: couponAllPlans,
        applicablePlanIds: couponAllPlans ? [] : couponPlanIds,
      });

      if (!res.ok) {
        if ("fieldErrors" in res && res.fieldErrors) {
          setCouponErrors(res.fieldErrors as Record<string, string>);
        }
        setFeedback({ kind: "error", text: res.error });
        return;
      }

      setCouponDialogOpen(false);
      setCouponCode("");
      setCouponDescription("");
      setFeedback({ kind: "success", text: res.message });
      router.refresh();
    });
  }

  const activePlansCount = plans.filter((p) => p.status === "active").length;
  const activeSubsCount = subscriptions.filter(
    (s) => s.effectiveStatus === "active" || s.effectiveStatus === "trialing",
  ).length;
  const activeCouponsCount = coupons.filter((c) => c.isActive).length;

  return (
    <div className="space-y-6">
      {feedback ? (
        <Alert variant={feedback.kind === "error" ? "destructive" : "default"}>
          <AlertDescription>{feedback.text}</AlertDescription>
        </Alert>
      ) : null}

      {/* Summary Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Active Plans</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{activePlansCount}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {plans.length} total plans configured
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Active Subscriptions</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{activeSubsCount}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {subscriptions.length} total tenant subscriptions
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Active Coupons</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{activeCouponsCount}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {coupons.length} total coupon codes
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Coupon Redemptions</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{redemptions.length}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Recent immutable redemption logs
          </CardContent>
        </Card>
      </div>

      {/* Tab Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={activeTab === "plans" ? "default" : "outline"}
            size="sm"
            onClick={() => setActiveTab("plans")}
          >
            <CreditCard className="mr-1.5 size-4" />
            Plans ({plans.length})
          </Button>
          <Button
            type="button"
            variant={activeTab === "subscriptions" ? "default" : "outline"}
            size="sm"
            onClick={() => setActiveTab("subscriptions")}
          >
            <SlidersHorizontal className="mr-1.5 size-4" />
            Tenant Subscriptions ({subscriptions.length})
          </Button>
          <Button
            type="button"
            variant={activeTab === "coupons" ? "default" : "outline"}
            size="sm"
            onClick={() => setActiveTab("coupons")}
          >
            <TicketPercent className="mr-1.5 size-4" />
            Coupons & Redemptions ({coupons.length})
          </Button>
        </div>

        <div className="flex items-center gap-2">
          {activeTab === "plans" && permissions.canManagePlans ? (
            <Button type="button" size="sm" onClick={openCreatePlan}>
              <Plus className="mr-1.5 size-4" />
              New Plan
            </Button>
          ) : null}
          {activeTab === "coupons" && permissions.canManageCoupons ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setCouponErrors({});
                setCouponDialogOpen(true);
              }}
            >
              <Plus className="mr-1.5 size-4" />
              New Coupon
            </Button>
          ) : null}
        </div>
      </div>

      {/* Plans Tab */}
      {activeTab === "plans" ? (
        plans.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CreditCard />
              </EmptyMedia>
              <EmptyTitle>No subscription plans yet</EmptyTitle>
              <EmptyDescription>
                Create your first plan with flexible day, month, or year billing cycles and resource quotas.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Plan</TableHead>
                    <TableHead>Billing</TableHead>
                    <TableHead>Quotas (Storage / Sub-Tenants / Customers)</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Subscribers</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {plans.map((plan) => (
                    <TableRow key={plan.id}>
                      <TableCell>
                        <div className="flex items-center gap-2 font-medium">
                          <span>{plan.name}</span>
                          {plan.isDefault ? <Badge variant="default">Default</Badge> : null}
                        </div>
                        <div className="text-xs text-muted-foreground font-mono">{plan.code}</div>
                      </TableCell>
                      <TableCell>
                        <div className="font-medium">
                          {formatMinorCurrency(plan.priceMinor, plan.currency)}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          every {formatIntervalLabel(plan.intervalUnit, plan.intervalCount)}
                          {plan.trialDays > 0 ? ` · ${plan.trialDays}d trial` : ""}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs">
                        <div>Storage: {plan.storageLimitGb === null ? "Unlimited" : `${plan.storageLimitGb} GB`}</div>
                        <div>Sub-Tenants: {plan.maxSubTenants === null ? "Unlimited" : plan.maxSubTenants}</div>
                        <div>Customers: {plan.maxCustomers === null ? "Unlimited" : plan.maxCustomers}</div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={plan.status === "active" ? "secondary" : "outline"}>
                          {plan.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="tabular-nums">{plan.subscriberCount}</TableCell>
                      <TableCell className="text-right">
                        {permissions.canManagePlans ? (
                          <div className="flex justify-end gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => openEditPlan(plan)}
                              disabled={isPending}
                            >
                              <Edit3 className="size-3.5" />
                            </Button>
                            {!plan.isDefault && plan.status === "active" ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                title="Set as default plan"
                                disabled={isPending}
                                onClick={() =>
                                  startTransition(async () => {
                                    const res = await setDefaultPlanAction(plan.id);
                                    setFeedback({
                                      kind: res.ok ? "success" : "error",
                                      text: res.ok ? res.message : res.error,
                                    });
                                    router.refresh();
                                  })
                                }
                              >
                                <Star className="size-3.5" />
                              </Button>
                            ) : null}
                            {plan.status === "active" && !plan.isDefault ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                title="Archive plan"
                                disabled={isPending}
                                onClick={() =>
                                  setConfirmState({
                                    title: `Archive "${plan.name}"?`,
                                    description:
                                      "Archived plans cannot be assigned to new tenants, but existing subscribers keep their snapshotted terms.",
                                    confirmLabel: "Archive Plan",
                                    destructive: true,
                                    onConfirm: async () => {
                                      const res = await archivePlanAction(plan.id);
                                      setFeedback({
                                        kind: res.ok ? "success" : "error",
                                        text: res.ok ? res.message : res.error,
                                      });
                                      router.refresh();
                                    },
                                  })
                                }
                              >
                                <Archive className="size-3.5" />
                              </Button>
                            ) : null}
                            {plan.status === "archived" ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                title="Restore plan"
                                disabled={isPending}
                                onClick={() =>
                                  startTransition(async () => {
                                    const res = await restorePlanAction(plan.id);
                                    setFeedback({
                                      kind: res.ok ? "success" : "error",
                                      text: res.ok ? res.message : res.error,
                                    });
                                    router.refresh();
                                  })
                                }
                              >
                                <RotateCcw className="size-3.5" />
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )
      ) : null}

      {/* Tenant Subscriptions Tab */}
      {activeTab === "subscriptions" ? (
        subscriptions.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <SlidersHorizontal />
              </EmptyMedia>
              <EmptyTitle>No tenant subscriptions yet</EmptyTitle>
              <EmptyDescription>
                New tenants automatically receive a subscription snapshot from the default plan.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Tenant</TableHead>
                    <TableHead>Plan Snapshot</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Period End (UTC)</TableHead>
                    <TableHead>Storage Used / Limit</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {subscriptions.map((sub) => (
                    <TableRow key={sub.id}>
                      <TableCell>
                        <div className="font-medium">{sub.tenantName}</div>
                        <div className="text-xs text-muted-foreground font-mono">{sub.tenantSlug}</div>
                      </TableCell>
                      <TableCell>
                        <div className="font-medium">{sub.planNameSnapshot}</div>
                        <div className="text-xs text-muted-foreground">
                          {formatMinorCurrency(sub.priceMinorSnapshot, sub.currencySnapshot)} /{" "}
                          {formatIntervalLabel(sub.intervalUnitSnapshot, sub.intervalCountSnapshot)}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusBadgeVariant(sub.effectiveStatus)}>
                          {sub.effectiveStatus}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs">
                        {formatUtcDate(sub.currentPeriodEnd)}
                      </TableCell>
                      <TableCell className="text-xs">
                        <div>
                          {formatStorageBytes(BigInt(sub.storageUsedBytes))} /{" "}
                          {sub.effectiveLimits.storageLimitGb === null
                            ? "Unlimited"
                            : `${sub.effectiveLimits.storageLimitGb} GB`}
                        </div>
                        {sub.overrideStorageUnlimited ||
                        sub.storageLimitGbOverride !== null ||
                        sub.overrideSubTenantsUnlimited ||
                        sub.maxSubTenantsOverride !== null ||
                        sub.overrideCustomersUnlimited ||
                        sub.maxCustomersOverride !== null ? (
                          <Badge variant="outline" className="mt-1">
                            Custom Override
                          </Badge>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            title="Billing & Redemption History"
                            onClick={() => openHistory(sub)}
                          >
                            <History className="size-3.5" />
                          </Button>
                          {permissions.canManageSubscriptions ? (
                            <>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setAssignTarget(sub);
                                  setAssignPlanId(sub.planId);
                                  setAssignCouponCode("");
                                }}
                              >
                                Change Plan
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                title="Quota Overrides"
                                onClick={() => openOverrides(sub)}
                              >
                                Overrides
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                title="Reconcile Storage"
                                disabled={isPending}
                                onClick={() =>
                                  startTransition(async () => {
                                    const res = await reconcileStorageAction(sub.tenantId);
                                    setFeedback({
                                      kind: res.ok ? "success" : "error",
                                      text: res.ok
                                        ? `Reconciled ${res.objectCount} objects (${formatStorageBytes(BigInt(res.totalBytes))}).`
                                        : res.error,
                                    });
                                    router.refresh();
                                  })
                                }
                              >
                                <RefreshCw className="size-3.5" />
                              </Button>
                              {sub.effectiveStatus === "active" || sub.effectiveStatus === "trialing" ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() =>
                                    setConfirmState({
                                      title: `Suspend ${sub.tenantName}'s subscription?`,
                                      description:
                                        "The tenant will be blocked from creating new sub-tenants, customers, or uploading files until renewed or reactivated.",
                                      confirmLabel: "Suspend",
                                      destructive: true,
                                      onConfirm: async () => {
                                        const res = await suspendSubscriptionAction(sub.tenantId);
                                        setFeedback({
                                          kind: res.ok ? "success" : "error",
                                          text: res.ok ? res.message : res.error,
                                        });
                                        router.refresh();
                                      },
                                    })
                                  }
                                >
                                  Suspend
                                </Button>
                              ) : null}
                              {sub.effectiveStatus !== "canceled" ? (
                                <Button
                                  type="button"
                                  variant="destructive"
                                  size="sm"
                                  onClick={() =>
                                    setConfirmState({
                                      title: `Cancel ${sub.tenantName}'s subscription?`,
                                      description:
                                        "Auto-renewal will be disabled and the subscription will be marked canceled.",
                                      confirmLabel: "Cancel Subscription",
                                      destructive: true,
                                      onConfirm: async () => {
                                        const res = await cancelSubscriptionAction(sub.tenantId);
                                        setFeedback({
                                          kind: res.ok ? "success" : "error",
                                          text: res.ok ? res.message : res.error,
                                        });
                                        router.refresh();
                                      },
                                    })
                                  }
                                >
                                  Cancel
                                </Button>
                              ) : null}
                            </>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )
      ) : null}

      {/* Coupons Tab */}
      {activeTab === "coupons" ? (
        <div className="space-y-6">
          {coupons.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <TicketPercent />
                </EmptyMedia>
                <EmptyTitle>No coupon codes yet</EmptyTitle>
                <EmptyDescription>
                  Create percentage or fixed-amount coupons with validity windows and per-tenant limits.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>Coupon Codes</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Discount</TableHead>
                      <TableHead>Redemptions</TableHead>
                      <TableHead>Validity Window (UTC)</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {coupons.map((coupon) => (
                      <TableRow key={coupon.id}>
                        <TableCell>
                          <div className="font-mono font-semibold">{coupon.code}</div>
                          {coupon.description ? (
                            <div className="text-xs text-muted-foreground">{coupon.description}</div>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="font-medium">
                            {coupon.discountType === "percentage"
                              ? `${coupon.discountValue}% off`
                              : formatMinorCurrency(coupon.discountValue, coupon.currency ?? "USD")}
                          </div>
                          <div className="text-muted-foreground">
                            {coupon.appliesToAllPlans
                              ? "All plans"
                              : `${coupon.applicablePlanIds.length} selected plan(s)`}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs tabular-nums">
                          {coupon.redemptionCount} / {coupon.maxRedemptions ?? "∞"}
                          <div className="text-muted-foreground">
                            Per tenant: {coupon.perTenantLimit ?? "∞"}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs">
                          {formatUtcDate(coupon.validFrom)} → {formatUtcDate(coupon.validUntil)}
                        </TableCell>
                        <TableCell>
                          <Badge variant={coupon.isActive ? "default" : "outline"}>
                            {coupon.isActive ? "Active" : "Inactive"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          {permissions.canManageCoupons ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isPending}
                              onClick={() =>
                                startTransition(async () => {
                                  const res = await toggleCouponActiveAction(coupon.id, !coupon.isActive);
                                  setFeedback({
                                    kind: res.ok ? "success" : "error",
                                    text: res.ok ? res.message : res.error,
                                  });
                                  router.refresh();
                                })
                              }
                            >
                              {coupon.isActive ? "Deactivate" : "Activate"}
                            </Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {/* Redemption Logs */}
          <Card>
            <CardHeader>
              <CardTitle>Recent Coupon Redemptions</CardTitle>
              <CardDescription>Immutable audit trail of every applied coupon discount.</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              {redemptions.length === 0 ? (
                <div className="p-6 text-sm text-muted-foreground">No coupon redemptions recorded yet.</div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Tenant</TableHead>
                      <TableHead>Original</TableHead>
                      <TableHead>Discount</TableHead>
                      <TableHead>Final Paid</TableHead>
                      <TableHead>Redeemed At (UTC)</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {redemptions.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="font-mono font-medium">{r.couponCodeSnapshot}</TableCell>
                        <TableCell>{r.tenantName}</TableCell>
                        <TableCell>{formatMinorCurrency(r.originalAmountMinor, r.currency)}</TableCell>
                        <TableCell className="text-emerald-600 dark:text-emerald-400">
                          -{formatMinorCurrency(r.discountAppliedMinor, r.currency)}
                        </TableCell>
                        <TableCell className="font-medium">
                          {formatMinorCurrency(r.finalAmountMinor, r.currency)}
                        </TableCell>
                        <TableCell className="text-xs">{formatUtcDate(r.redeemedAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}

      {/* Create / Edit Plan Dialog */}
      <Dialog open={planDialogOpen} onOpenChange={setPlanDialogOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{editingPlan ? `Edit Plan: ${editingPlan.name}` : "Create Subscription Plan"}</DialogTitle>
            <DialogDescription>
              Configure flexible billing intervals and resource quotas. Existing subscribers keep their snapshotted terms.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSavePlan} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="plan-code">Plan Code *</Label>
                <Input
                  id="plan-code"
                  value={planCode}
                  disabled={Boolean(editingPlan)}
                  onChange={(e) => setPlanCode(e.target.value)}
                  placeholder="pro_28d"
                  required
                />
                {planErrors.code ? <p className="text-xs text-destructive">{planErrors.code}</p> : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="plan-name">Plan Name *</Label>
                <Input
                  id="plan-name"
                  value={planName}
                  onChange={(e) => setPlanName(e.target.value)}
                  placeholder="Pro (28-Day)"
                  required
                />
                {planErrors.name ? <p className="text-xs text-destructive">{planErrors.name}</p> : null}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="plan-desc">Description</Label>
              <Textarea
                id="plan-desc"
                value={planDescription}
                onChange={(e) => setPlanDescription(e.target.value)}
                rows={2}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="plan-price">Price (Minor Units) *</Label>
                <Input
                  id="plan-price"
                  type="number"
                  min={0}
                  value={planPriceMinor}
                  onChange={(e) => setPlanPriceMinor(e.target.value)}
                  required
                />
                <p className="text-xs text-muted-foreground">
                  Preview: {formatMinorCurrency(Number(planPriceMinor) || 0, planCurrency)}
                </p>
                {planErrors.priceMinor ? <p className="text-xs text-destructive">{planErrors.priceMinor}</p> : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="plan-currency">Currency *</Label>
                <Input
                  id="plan-currency"
                  maxLength={3}
                  value={planCurrency}
                  onChange={(e) => setPlanCurrency(e.target.value.toUpperCase())}
                  placeholder="USD"
                  required
                />
                {planErrors.currency ? <p className="text-xs text-destructive">{planErrors.currency}</p> : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="plan-trial">Trial Days</Label>
                <Input
                  id="plan-trial"
                  type="number"
                  min={0}
                  value={planTrialDays}
                  onChange={(e) => setPlanTrialDays(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-2 rounded-md border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>Billing Interval *</Label>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setPlanIntervalUnit("day");
                      setPlanIntervalCount("28");
                    }}
                  >
                    28 Days
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setPlanIntervalUnit("month");
                      setPlanIntervalCount("1");
                    }}
                  >
                    Monthly
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setPlanIntervalUnit("year");
                      setPlanIntervalCount("1");
                    }}
                  >
                    Yearly
                  </Button>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="interval-count">Interval Count *</Label>
                  <Input
                    id="interval-count"
                    type="number"
                    min={1}
                    value={planIntervalCount}
                    onChange={(e) => setPlanIntervalCount(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="interval-unit">Interval Unit *</Label>
                  <NativeSelect
                    id="interval-unit"
                    value={planIntervalUnit}
                    onChange={(e) => setPlanIntervalUnit(e.target.value as BillingIntervalUnit)}
                  >
                    <option value="day">Day(s)</option>
                    <option value="month">Month(s)</option>
                    <option value="year">Year(s)</option>
                  </NativeSelect>
                </div>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="quota-storage">Storage (GB)</Label>
                <Input
                  id="quota-storage"
                  type="number"
                  min={0}
                  value={planStorageGb}
                  onChange={(e) => setPlanStorageGb(e.target.value)}
                  placeholder="Unlimited"
                />
                {planErrors.storageLimitGb ? (
                  <p className="text-xs text-destructive">{planErrors.storageLimitGb}</p>
                ) : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="quota-subtenants">Max Sub-Tenants</Label>
                <Input
                  id="quota-subtenants"
                  type="number"
                  min={0}
                  value={planMaxSubTenants}
                  onChange={(e) => setPlanMaxSubTenants(e.target.value)}
                  placeholder="Unlimited"
                />
                {planErrors.maxSubTenants ? (
                  <p className="text-xs text-destructive">{planErrors.maxSubTenants}</p>
                ) : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="quota-customers">Max Customers</Label>
                <Input
                  id="quota-customers"
                  type="number"
                  min={0}
                  value={planMaxCustomers}
                  onChange={(e) => setPlanMaxCustomers(e.target.value)}
                  placeholder="Unlimited"
                />
                {planErrors.maxCustomers ? (
                  <p className="text-xs text-destructive">{planErrors.maxCustomers}</p>
                ) : null}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Checkbox
                id="plan-default"
                checked={planIsDefault}
                onCheckedChange={(checked) => setPlanIsDefault(Boolean(checked))}
              />
              <Label htmlFor="plan-default">Set as platform default plan for new tenants</Label>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPlanDialogOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? "Saving..." : editingPlan ? "Save Changes" : "Create Plan"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Assign / Change Plan Dialog */}
      <Dialog open={Boolean(assignTarget)} onOpenChange={(open) => !open && setAssignTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change Plan for {assignTarget?.tenantName}</DialogTitle>
            <DialogDescription>
              Snapshots the selected plan&apos;s price, interval, and quotas onto this tenant&apos;s subscription.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="assign-plan">Target Plan</Label>
              <NativeSelect
                id="assign-plan"
                value={assignPlanId}
                onChange={(e) => setAssignPlanId(e.target.value)}
              >
                {plans
                  .filter((p) => p.status === "active" || p.id === assignTarget?.planId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — {formatMinorCurrency(p.priceMinor, p.currency)} /{" "}
                      {formatIntervalLabel(p.intervalUnit, p.intervalCount)}
                    </option>
                  ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="assign-coupon">Coupon Code (Optional)</Label>
              <Input
                id="assign-coupon"
                value={assignCouponCode}
                onChange={(e) => setAssignCouponCode(e.target.value.toUpperCase())}
                placeholder="WELCOME50"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAssignTarget(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isPending || !assignPlanId}
              onClick={() => {
                if (!assignTarget) return;
                startTransition(async () => {
                  const res = await assignOrChangeSubscriptionAction({
                    tenantId: assignTarget.tenantId,
                    planId: assignPlanId,
                    couponCode: assignCouponCode || null,
                  });
                  setFeedback({
                    kind: res.ok ? "success" : "error",
                    text: res.ok ? res.message : res.error,
                  });
                  if (res.ok) {
                    setAssignTarget(null);
                    router.refresh();
                  }
                });
              }}
            >
              {isPending ? "Applying..." : "Apply Plan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Overrides Dialog */}
      <Dialog open={Boolean(overrideTarget)} onOpenChange={(open) => !open && setOverrideTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Custom Quota Overrides: {overrideTarget?.tenantName}</DialogTitle>
            <DialogDescription>
              Leave blank to inherit the plan snapshot; check Unlimited for enterprise uncapped access.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="ov-storage">Storage Override (GB)</Label>
                <label className="flex items-center gap-1.5 text-xs">
                  <Checkbox
                    checked={overrideStorageUnlimited}
                    onCheckedChange={(c) => setOverrideStorageUnlimited(Boolean(c))}
                  />
                  Unlimited
                </label>
              </div>
              <Input
                id="ov-storage"
                type="number"
                min={0}
                disabled={overrideStorageUnlimited}
                value={overrideStorageGb}
                onChange={(e) => setOverrideStorageGb(e.target.value)}
                placeholder="Inherit snapshot"
              />
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="ov-sub">Max Sub-Tenants Override</Label>
                <label className="flex items-center gap-1.5 text-xs">
                  <Checkbox
                    checked={overrideSubTenantsUnlimited}
                    onCheckedChange={(c) => setOverrideSubTenantsUnlimited(Boolean(c))}
                  />
                  Unlimited
                </label>
              </div>
              <Input
                id="ov-sub"
                type="number"
                min={0}
                disabled={overrideSubTenantsUnlimited}
                value={overrideSubTenants}
                onChange={(e) => setOverrideSubTenants(e.target.value)}
                placeholder="Inherit snapshot"
              />
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="ov-cust">Max Customers Override</Label>
                <label className="flex items-center gap-1.5 text-xs">
                  <Checkbox
                    checked={overrideCustomersUnlimited}
                    onCheckedChange={(c) => setOverrideCustomersUnlimited(Boolean(c))}
                  />
                  Unlimited
                </label>
              </div>
              <Input
                id="ov-cust"
                type="number"
                min={0}
                disabled={overrideCustomersUnlimited}
                value={overrideCustomers}
                onChange={(e) => setOverrideCustomers(e.target.value)}
                placeholder="Inherit snapshot"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ov-notes">Enterprise Override Notes</Label>
              <Textarea
                id="ov-notes"
                rows={2}
                value={overrideNotes}
                onChange={(e) => setOverrideNotes(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOverrideTarget(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isPending}
              onClick={() => {
                if (!overrideTarget) return;
                startTransition(async () => {
                  const res = await updateOverridesAction(overrideTarget.tenantId, {
                    storageLimitGbOverride: overrideStorageUnlimited ? null : parseOptionalInt(overrideStorageGb),
                    overrideStorageUnlimited,
                    maxSubTenantsOverride: overrideSubTenantsUnlimited ? null : parseOptionalInt(overrideSubTenants),
                    overrideSubTenantsUnlimited,
                    maxCustomersOverride: overrideCustomersUnlimited ? null : parseOptionalInt(overrideCustomers),
                    overrideCustomersUnlimited,
                    overrideNotes: overrideNotes || null,
                  });
                  setFeedback({
                    kind: res.ok ? "success" : "error",
                    text: res.ok ? res.message : res.error,
                  });
                  if (res.ok) {
                    setOverrideTarget(null);
                    router.refresh();
                  }
                });
              }}
            >
              Save Overrides
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Tenant Billing History Dialog */}
      <Dialog open={Boolean(historyTarget)} onOpenChange={(open) => !open && setHistoryTarget(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Billing & Redemption History: {historyTarget?.tenantName}</DialogTitle>
          </DialogHeader>
          {!historyData ? (
            <div className="py-6 text-sm text-muted-foreground">Loading billing history...</div>
          ) : historyData.invoices.length === 0 ? (
            <div className="py-6 text-sm text-muted-foreground">No invoices recorded for this tenant yet.</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Action</TableHead>
                  <TableHead>Plan</TableHead>
                  <TableHead>Subtotal</TableHead>
                  <TableHead>Discount</TableHead>
                  <TableHead>Total</TableHead>
                  <TableHead>Coupon</TableHead>
                  <TableHead>Date</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {historyData.invoices.map((inv) => (
                  <TableRow key={inv.id}>
                    <TableCell className="capitalize">{inv.action}</TableCell>
                    <TableCell>{inv.planNameSnapshot}</TableCell>
                    <TableCell>{formatMinorCurrency(inv.subtotalMinor, inv.currency)}</TableCell>
                    <TableCell>{formatMinorCurrency(inv.discountMinor, inv.currency)}</TableCell>
                    <TableCell className="font-medium">
                      {formatMinorCurrency(inv.totalMinor, inv.currency)}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{inv.couponCodeSnapshot ?? "—"}</TableCell>
                    <TableCell className="text-xs">{formatUtcDate(inv.createdAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </DialogContent>
      </Dialog>

      {/* Create Coupon Dialog */}
      <Dialog open={couponDialogOpen} onOpenChange={setCouponDialogOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Create Coupon Code</DialogTitle>
            <DialogDescription>
              Codes are automatically normalized to trimmed uppercase and validated server-side.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveCoupon} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="c-code">Coupon Code *</Label>
                <Input
                  id="c-code"
                  value={couponCode}
                  onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                  placeholder="LAUNCH50"
                  required
                />
                {couponErrors.code ? <p className="text-xs text-destructive">{couponErrors.code}</p> : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-type">Discount Type *</Label>
                <NativeSelect
                  id="c-type"
                  value={couponDiscountType}
                  onChange={(e) => setCouponDiscountType(e.target.value as CouponDiscountType)}
                >
                  <option value="percentage">Percentage (%)</option>
                  <option value="fixed_amount">Fixed Amount (Minor Units)</option>
                </NativeSelect>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="c-val">
                  {couponDiscountType === "percentage" ? "Percentage (1–100) *" : "Amount (Minor Units) *"}
                </Label>
                <Input
                  id="c-val"
                  type="number"
                  min={1}
                  max={couponDiscountType === "percentage" ? 100 : undefined}
                  value={couponDiscountValue}
                  onChange={(e) => setCouponDiscountValue(e.target.value)}
                  required
                />
                {couponErrors.discountValue ? (
                  <p className="text-xs text-destructive">{couponErrors.discountValue}</p>
                ) : null}
              </div>
              {couponDiscountType === "fixed_amount" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="c-cur">Currency Restriction (Optional)</Label>
                  <Input
                    id="c-cur"
                    maxLength={3}
                    value={couponCurrency}
                    onChange={(e) => setCouponCurrency(e.target.value.toUpperCase())}
                    placeholder="USD"
                  />
                </div>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="c-desc">Description</Label>
              <Input
                id="c-desc"
                value={couponDescription}
                onChange={(e) => setCouponDescription(e.target.value)}
                placeholder="50% off for launch partners"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="c-from">Valid From (UTC)</Label>
                <Input
                  id="c-from"
                  type="datetime-local"
                  value={couponValidFrom}
                  onChange={(e) => setCouponValidFrom(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-until">Valid Until (UTC)</Label>
                <Input
                  id="c-until"
                  type="datetime-local"
                  value={couponValidUntil}
                  onChange={(e) => setCouponValidUntil(e.target.value)}
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="c-max">Global Max Uses</Label>
                <Input
                  id="c-max"
                  type="number"
                  min={1}
                  value={couponMaxRedemptions}
                  onChange={(e) => setCouponMaxRedemptions(e.target.value)}
                  placeholder="Unlimited"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-per-tenant">Per-Tenant Limit</Label>
                <Input
                  id="c-per-tenant"
                  type="number"
                  min={1}
                  value={couponPerTenantLimit}
                  onChange={(e) => setCouponPerTenantLimit(e.target.value)}
                  placeholder="Unlimited"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-min">Min Plan (Minor)</Label>
                <Input
                  id="c-min"
                  type="number"
                  min={0}
                  value={couponMinAmount}
                  onChange={(e) => setCouponMinAmount(e.target.value)}
                  placeholder="None"
                />
              </div>
            </div>

            <div className="space-y-2 rounded-md border p-3">
              <label className="flex items-center gap-2 text-sm font-medium">
                <Checkbox
                  checked={couponAllPlans}
                  onCheckedChange={(c) => setCouponAllPlans(Boolean(c))}
                />
                Applies to all plans
              </label>
              {!couponAllPlans ? (
                <div className="grid gap-2 pt-2 sm:grid-cols-2">
                  {plans.map((p) => (
                    <label key={p.id} className="flex items-center gap-2 text-xs">
                      <Checkbox
                        checked={couponPlanIds.includes(p.id)}
                        onCheckedChange={(checked) =>
                          setCouponPlanIds((prev) =>
                            checked ? [...prev, p.id] : prev.filter((id) => id !== p.id),
                          )
                        }
                      />
                      {p.name} ({p.code})
                    </label>
                  ))}
                </div>
              ) : null}
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCouponDialogOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isPending}>
                <CheckCircle2 className="mr-1.5 size-4" />
                {isPending ? "Creating..." : "Create Coupon"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Confirmation Dialog for Risky Actions */}
      <Dialog open={Boolean(confirmState)} onOpenChange={(open) => !open && setConfirmState(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirmState?.title}</DialogTitle>
            <DialogDescription>{confirmState?.description}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmState(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant={confirmState?.destructive ? "destructive" : "default"}
              disabled={isPending}
              onClick={() => {
                if (!confirmState) return;
                const action = confirmState.onConfirm;
                setConfirmState(null);
                startTransition(async () => {
                  await action();
                });
              }}
            >
              {confirmState?.confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
