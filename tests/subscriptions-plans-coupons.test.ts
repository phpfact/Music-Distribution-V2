import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getControlDb } from "@/lib/db/control";
import { openTenantDatabase } from "@/lib/workspace/context";
import { createCustomer } from "@/lib/workspace/customers";
import {
  addBillingIntervalUtc,
  BYTES_PER_GB,
  computeRenewalPeriodUtc,
  formatIntervalLabel,
  formatMinorCurrency,
  formatStorageBytes,
} from "@/lib/subscriptions/date-math";
import {
  archivePlan,
  createPlan,
  restorePlan,
  setDefaultPlan,
  updatePlan,
} from "@/lib/subscriptions/plans";
import {
  calculateDiscountAmounts,
  createCoupon,
  normalizeCouponCode,
  previewCouponForTenant,
  setCouponActive,
} from "@/lib/subscriptions/coupons";
import {
  assertCanCreateCustomer,
  assertCanCreateSubTenant,
  decrementTenantStorageBytes,
  getTenantQuotaUsage,
  reserveTenantStorageBytes,
  StorageQuotaExceededError,
} from "@/lib/subscriptions/quotas";
import {
  cancelTenantSubscription,
  changeTenantSubscription,
  getTenantSubscriptionDetails,
  resolveEffectiveStatus,
  suspendTenantSubscription,
  updateSubscriptionOverrides,
} from "@/lib/subscriptions/subscriptions";
import { PLATFORM_NAV_ITEMS } from "@/app/platform/(console)/navigation";
import { tenantDashboardConfig } from "@/app/(workspace)/tenant/navigation";
import { closeAppDatabase } from "./support/app-connections";
import { clearPlatformTables, clearTenantTables, connectToTestDatabase } from "./support/postgres";
import { TenantResources } from "./support/tenant-resources";
import { createProvisionedTenant } from "./support/workspace";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 240_000 });

describe("Subscriptions, Plans & Coupon Codes", () => {
  let ownerId = "";
  let control: Client;
  let resources: TenantResources;

  beforeAll(async () => {
    control = await connectToTestDatabase();
    await clearPlatformTables(control);
    await clearTenantTables(control);
    resources = await TenantResources.open(control);

    ownerId = randomUUID();
    const role = await getControlDb().platformRole.findFirst({ select: { id: true } });
    if (!role) throw new Error("platform role missing");
    await getControlDb().platformOwner.create({
      data: {
        id: ownerId,
        username: "subtestowner",
        fullName: "Sub Test Owner",
        passwordHash: "not-used-in-service-tests",
        status: "active",
        isPrimary: true,
        roleId: role.id,
      },
    });
  });

  afterAll(async () => {
    await resources?.cleanup();
    await clearTenantTables(control);
    await clearPlatformTables(control);
    await resources?.close();
    await control?.end();
    await closeAppDatabase();
  });

  describe("UTC date math and formatting", () => {
    it("adds exact days for 28-day billing intervals", () => {
      const start = new Date("2025-01-31T14:30:00.000Z");
      const end = addBillingIntervalUtc(start, "day", 28);
      expect(end.toISOString()).toBe("2025-02-28T14:30:00.000Z");

      const leapEnd = addBillingIntervalUtc(new Date("2024-02-01T00:00:00.000Z"), "day", 28);
      expect(leapEnd.toISOString()).toBe("2024-02-29T00:00:00.000Z");
    });

    it("clamps month-end rollover safely in UTC (non-leap and leap years)", () => {
      const jan31NonLeap = new Date("2025-01-31T10:15:30.000Z");
      expect(addBillingIntervalUtc(jan31NonLeap, "month", 1).toISOString()).toBe(
        "2025-02-28T10:15:30.000Z",
      );

      const jan31Leap = new Date("2024-01-31T10:15:30.000Z");
      expect(addBillingIntervalUtc(jan31Leap, "month", 1).toISOString()).toBe(
        "2024-02-29T10:15:30.000Z",
      );

      const feb29Leap = new Date("2024-02-29T08:00:00.000Z");
      expect(addBillingIntervalUtc(feb29Leap, "year", 1).toISOString()).toBe(
        "2025-02-28T08:00:00.000Z",
      );
    });

    it("extends early renewals from existingPeriodEnd and reactivates expired from now", () => {
      const now = new Date("2025-03-01T00:00:00.000Z");
      const futureEnd = new Date("2025-03-15T00:00:00.000Z");
      const early = computeRenewalPeriodUtc("active", futureEnd, now, "day", 28);
      expect(early.periodStart.toISOString()).toBe("2025-03-15T00:00:00.000Z");
      expect(early.periodEnd.toISOString()).toBe("2025-04-12T00:00:00.000Z");

      const pastEnd = new Date("2025-02-10T00:00:00.000Z");
      const reactivated = computeRenewalPeriodUtc("expired", pastEnd, now, "month", 1);
      expect(reactivated.periodStart.toISOString()).toBe("2025-03-01T00:00:00.000Z");
      expect(reactivated.periodEnd.toISOString()).toBe("2025-04-01T00:00:00.000Z");
    });

    it("formats intervals, minor currencies, and byte sizes", () => {
      expect(formatIntervalLabel("day", 28)).toBe("28 days");
      expect(formatIntervalLabel("month", 1)).toBe("1 month");
      expect(formatMinorCurrency(1999, "USD")).toBe("$19.99");
      expect(formatMinorCurrency(1000, "JPY")).toBe("¥1,000");
      expect(formatStorageBytes(BYTES_PER_GB)).toBe("1.00 GB");
    });
  });

  describe("Plan CRUD, archiving, default plan, and snapshot isolation", () => {
    it("creates, edits, archives, restores, sets default, and isolates subscriber snapshots", async () => {
      const actor = { ownerId, ipAddress: "127.0.0.1" };
      const created = await createPlan(actor, {
        code: "pro_28d",
        name: "Pro 28-Day",
        description: "28-day flexible plan",
        priceMinor: 2900,
        currency: "USD",
        intervalUnit: "day",
        intervalCount: 28,
        trialDays: 0,
        storageLimitGb: 2,
        maxSubTenants: 5,
        maxCustomers: 10,
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const tenant = await createProvisionedTenant("subplan", actor);

      // Assign the 28-day plan to the tenant.
      const assigned = await changeTenantSubscription({
        tenantId: tenant.id,
        planId: created.plan.id,
        actor: { actorType: "super_admin", actorId: ownerId },
      });
      expect(assigned.ok).toBe(true);

      // Edit the plan template: price & limits double.
      const edited = await updatePlan(actor, created.plan.id, {
        name: "Pro 28-Day v2",
        priceMinor: 5900,
        currency: "USD",
        intervalUnit: "day",
        intervalCount: 28,
        storageLimitGb: 20,
        maxSubTenants: 50,
        maxCustomers: 100,
      });
      expect(edited.ok).toBe(true);

      // Existing subscriber MUST keep its original snapshotted price & quotas!
      const details = await getTenantSubscriptionDetails(tenant.id);
      expect(details.subscription?.planNameSnapshot).toBe("Pro 28-Day");
      expect(details.subscription?.priceMinorSnapshot).toBe(2900);
      expect(details.subscription?.storageLimitGbSnapshot).toBe(2);
      expect(details.subscription?.maxSubTenantsSnapshot).toBe(5);
      expect(details.subscription?.maxCustomersSnapshot).toBe(10);

      // Set as default -> cannot archive while default -> restore/archive rules
      const setDef = await setDefaultPlan(actor, created.plan.id);
      expect(setDef.ok).toBe(true);
      const archDefault = await archivePlan(actor, created.plan.id);
      expect(archDefault.ok).toBe(false);

      // Restore free plan as default, then archive & restore pro_28d
      const freePlan = await getControlDb().plan.findUnique({ where: { code: "free" } });
      expect(freePlan).not.toBeNull();
      if (freePlan) {
        await setDefaultPlan(actor, freePlan.id);
      }
      const archived = await archivePlan(actor, created.plan.id);
      expect(archived.ok).toBe(true);
      const restored = await restorePlan(actor, created.plan.id);
      expect(restored.ok).toBe(true);
    });
  });

  describe("Quota enforcement, storage byte accounting, and downgrade behavior", () => {
    it("enforces customer, sub-tenant, and storage quotas, handles failed uploads, and blocks over-limit downgrades without deleting data", async () => {
      const actor = { ownerId, ipAddress: "127.0.0.1" };
      const starter = await createPlan(actor, {
        code: "starter_quota",
        name: "Starter Quota",
        priceMinor: 1000,
        currency: "USD",
        intervalUnit: "month",
        intervalCount: 1,
        storageLimitGb: 1,
        maxSubTenants: 1,
        maxCustomers: 2,
      });
      const micro = await createPlan(actor, {
        code: "micro_quota",
        name: "Micro Quota",
        priceMinor: 500,
        currency: "USD",
        intervalUnit: "month",
        intervalCount: 1,
        storageLimitGb: 0,
        maxSubTenants: 0,
        maxCustomers: 1,
      });
      expect(starter.ok && micro.ok).toBe(true);
      if (!starter.ok || !micro.ok) return;

      const tenant = await createProvisionedTenant("quota", actor);
      const tenantDb = await openTenantDatabase(tenant.id);

      await changeTenantSubscription({
        tenantId: tenant.id,
        planId: starter.plan.id,
        actor: { actorType: "super_admin", actorId: ownerId },
      });

      // Sub-tenant check: primary owner is excluded, so 1st sub-tenant is allowed.
      const subOk = await tenantDb.$transaction((tx) => assertCanCreateSubTenant(tx, tenant.id));
      expect(subOk.ok).toBe(true);

      // Customer quota: create 2 customers (limit = 2), 3rd must be blocked.
      const c1 = await createCustomer(
        tenantDb,
        tenant.id,
        {
          fullName: "Customer One",
          accountType: "artist",
          username: "custone",
          email: "custone@example.com",
          password: "Password!1234",
          confirmPassword: "Password!1234",
        },
        { type: "platform_owner", id: ownerId },
        "127.0.0.1",
      );
      expect(c1.ok).toBe(true);

      const c2 = await createCustomer(
        tenantDb,
        tenant.id,
        {
          fullName: "Customer Two",
          accountType: "label",
          username: "custtwo",
          email: "custtwo@example.com",
          password: "Password!1234",
          confirmPassword: "Password!1234",
        },
        { type: "platform_owner", id: ownerId },
        "127.0.0.1",
      );
      expect(c2.ok).toBe(true);

      const c3 = await createCustomer(
        tenantDb,
        tenant.id,
        {
          fullName: "Customer Three",
          accountType: "artist",
          username: "custthree",
          email: "custthree@example.com",
          password: "Password!1234",
          confirmPassword: "Password!1234",
        },
        { type: "platform_owner", id: ownerId },
        "127.0.0.1",
      );
      expect(c3.ok).toBe(false);
      if (!c3.ok) {
        expect(c3.formMessage).toContain("Customer limit reached");
      }

      // Storage quota: 1 GB limit; reserve 500 MB, then 600 MB must throw, rollback 500 MB works.
      const halfGb = 500 * 1024 * 1024;
      const sixHundredMb = 600 * 1024 * 1024;
      await reserveTenantStorageBytes(tenant.id, halfGb);
      await expect(reserveTenantStorageBytes(tenant.id, sixHundredMb)).rejects.toThrow(
        StorageQuotaExceededError,
      );
      await decrementTenantStorageBytes(tenant.id, halfGb);

      // Downgrade to Micro (maxCustomers: 1) while tenant already has 2 customers.
      const downgraded = await changeTenantSubscription({
        tenantId: tenant.id,
        planId: micro.plan.id,
        actor: { actorType: "super_admin", actorId: ownerId },
      });
      expect(downgraded.ok).toBe(true);

      // Existing 2 customers are preserved (never deleted!), and usage reports overLimit = true.
      const usage = await getTenantQuotaUsage(tenant.id, tenantDb);
      expect(usage.customers.used).toBe(2);
      expect(usage.customers.limit).toBe(1);
      expect(usage.customers.overLimit).toBe(true);

      // New customer creation is blocked while over limit.
      const blockedAfterDowngrade = await tenantDb.$transaction((tx) =>
        assertCanCreateCustomer(tx, tenant.id),
      );
      expect(blockedAfterDowngrade.ok).toBe(false);

      // Enterprise override: grant unlimited customers -> creation allowed again!
      await updateSubscriptionOverrides(actor, tenant.id, {
        overrideCustomersUnlimited: true,
        overrideNotes: "Enterprise deal",
      });
      const allowedWithOverride = await tenantDb.$transaction((tx) =>
        assertCanCreateCustomer(tx, tenant.id),
      );
      expect(allowedWithOverride.ok).toBe(true);

      // Suspend / Cancel / Expired status blocks creation
      await suspendTenantSubscription(actor, tenant.id, "Payment overdue");
      const blockedSuspended = await tenantDb.$transaction((tx) =>
        assertCanCreateCustomer(tx, tenant.id),
      );
      expect(blockedSuspended.ok).toBe(false);

      await cancelTenantSubscription({ actorType: "super_admin", actorId: ownerId }, tenant.id);
      const pastDate = new Date("2020-01-01T00:00:00.000Z");
      expect(resolveEffectiveStatus("active", pastDate, new Date("2025-01-01T00:00:00.000Z"))).toBe(
        "expired",
      );
    });
  });

  describe("Coupon validation, clamping, immutability, and concurrent race protection", () => {
    it("normalizes codes, clamps 100% / over-amount discounts to 0, and enforces immutability", async () => {
      expect(normalizeCouponCode("  save50  ")).toBe("SAVE50");
      expect(calculateDiscountAmounts(1000, "fixed_amount", 2500)).toEqual({
        discountAppliedMinor: 1000,
        finalAmountMinor: 0,
      });
      expect(calculateDiscountAmounts(1999, "percentage", 100)).toEqual({
        discountAppliedMinor: 1999,
        finalAmountMinor: 0,
      });

      const actor = { ownerId, ipAddress: "127.0.0.1" };
      const plan = await getControlDb().plan.findFirst({ where: { code: "starter_quota" } });
      expect(plan).not.toBeNull();
      if (!plan) return;

      const coupon = await createCoupon(actor, {
        code: "  free100 ",
        discountType: "percentage",
        discountValue: 100,
        maxRedemptions: 1,
        perTenantLimit: 1,
        appliesToAllPlans: false,
        applicablePlanIds: [plan.id],
      });
      expect(coupon.ok).toBe(true);
      if (!coupon.ok) return;
      expect(coupon.coupon.code).toBe("FREE100");

      const tenantA = await createProvisionedTenant("cpna", actor);
      const tenantB = await createProvisionedTenant("cpnb", actor);

      // Preview works before redemption
      const preview = await previewCouponForTenant(tenantA.id, plan.id, "free100");
      expect(preview.ok).toBe(true);
      if (preview.ok) {
        expect(preview.finalAmountMinor).toBe(0);
        expect(preview.discountAppliedMinor).toBe(plan.priceMinor);
      }

      // Concurrent race condition test: two tenants race for the single remaining global slot!
      const [resA, resB] = await Promise.all([
        changeTenantSubscription({
          tenantId: tenantA.id,
          planId: plan.id,
          couponCode: "FREE100",
          actor: { actorType: "super_admin", actorId: ownerId },
        }),
        changeTenantSubscription({
          tenantId: tenantB.id,
          planId: plan.id,
          couponCode: "FREE100",
          actor: { actorType: "super_admin", actorId: ownerId },
        }),
      ]);

      const successes = [resA, resB].filter((r) => r.ok);
      const failures = [resA, resB].filter((r) => !r.ok);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);

      // Zero-value transaction settles cleanly
      const winner = successes[0];
      if (winner && winner.ok) {
        expect(winner.totalMinor).toBe(0);
      }

      // Immutability trigger prevents updating coupon_redemptions
      const redemption = await getControlDb().couponRedemption.findFirst({
        where: { couponId: coupon.coupon.id },
      });
      expect(redemption).not.toBeNull();
      if (redemption) {
        await expect(
          getControlDb().$executeRaw`UPDATE "coupon_redemptions" SET "discount_applied_minor" = 0 WHERE "id" = ${redemption.id}::uuid`,
        ).rejects.toThrow();
      }

      // Deactivating coupon blocks preview
      await setCouponActive(actor, coupon.coupon.id, false);
      const afterDeactivate = await previewCouponForTenant(tenantB.id, plan.id, "FREE100");
      expect(afterDeactivate.ok).toBe(false);
    });
  });

  describe("Navigation and authorization boundaries", () => {
    it("exposes Subscriptions in platform and tenant navigation gated by permissions", () => {
      const platformSub = PLATFORM_NAV_ITEMS.find((item) => item.id === "subscriptions");
      expect(platformSub?.status).toBe("available");
      expect(platformSub?.permission).toBe("platform.subscriptions.view");

      const allowedConfig = tenantDashboardConfig(
        "Acme",
        { name: "Owner", username: "owner", email: "o@example.com", role: { name: "Master Tenant" } },
        { roleState: "active", can: (key) => key === "tenant.subscription.view" },
      );
      expect(allowedConfig.navSecondary.some((item) => item.href === "/tenant/subscription")).toBe(true);

      const deniedConfig = tenantDashboardConfig(
        "Acme",
        { name: "Staff", username: "staff", email: "s@example.com", role: { name: "Viewer" } },
        { roleState: "active", can: () => false },
      );
      expect(deniedConfig.navSecondary.some((item) => item.href === "/tenant/subscription")).toBe(false);
    });
  });
});
