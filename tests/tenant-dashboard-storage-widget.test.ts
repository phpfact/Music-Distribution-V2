/**
 * Tenant Dashboard Storage Allocation Widget & Bento Grid Tests:
 * - Pure 5-category aggregation (`buildTenantStorageFileTypeBreakdown`, folding `other_files` + `database_backups` into `Other`)
 * - UI rendering of `TenantStorageWidget` across allocated, unlimited, over-limit, and pending-bucket states
 * - Server-side `TenantDashboardPage` Bento Grid & RBAC gating (`tenant.subscription.view`)
 * - `loadTenantStorageObjectsAction` strict tenant isolation, RBAC denial/auditing, and bucket-name omission
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Client } from "pg";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FORBIDDEN_MESSAGE } from "@/lib/authz/resolver";
import { hashPassword } from "@/lib/platform-auth/password";
import {
  buildTenantStorageFileTypeBreakdown,
  BYTES_PER_GB,
  type TenantStorageAnalyticsSnapshot,
} from "@/lib/storage/analytics-rules";
import { uploadTenantObject } from "@/lib/storage/tenant-objects";
import {
  commitDatabaseBackupStorage,
  getTenantStorageAnalytics,
  hasTenantReadyStorageBucket,
} from "@/lib/storage/tracking";
import { createPlan } from "@/lib/subscriptions/plans";
import { changeTenantSubscription } from "@/lib/subscriptions/subscriptions";
import { WORKSPACE_COOKIES } from "@/lib/workspace/cookies";
import { closeAppDatabase, closeAppRedis } from "./support/app-connections";
import { VALID_PNG } from "./support/image-fixtures";
import { clearPlatformTables, clearTenantTables, connectToTestDatabase, insertOwner } from "./support/postgres";
import {
  approvedCustomer,
  assignRole,
  auditRows,
  closeRbacTenant,
  insertRole,
  insertUser,
  openRbacTenant,
  type RbacTenant,
} from "./support/rbac";
import { randomLabel, TenantResources } from "./support/tenant-resources";
import { createTestUserSession } from "./support/workspace-session";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 240_000 });

const mocks = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  workspace: null as unknown,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (mocks.cookies.has(name) ? { name, value: mocks.cookies.get(name)! } : undefined),
  }),
  headers: async () =>
    new Headers({
      host: "tenant.test",
      origin: "http://tenant.test",
      "sec-fetch-site": "same-origin",
      "x-forwarded-for": "203.0.113.91",
    }),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`NEXT_REDIRECT ${path}`);
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/workspace/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspace/context")>()),
  getWorkspace: async () => mocks.workspace,
}));

import { loadTenantStorageObjectsAction } from "@/app/(workspace)/tenant/actions";
import TenantDashboardPage from "@/app/(workspace)/tenant/dashboard/page";
import {
  SAMPLE_DOMAIN_NOTIFICATION_SUMMARY,
  SAMPLE_MONTHLY_ACTIVITY,
  SAMPLE_STORAGE_OVERVIEW,
  SAMPLE_STORAGE_TREND,
  SAMPLE_USER_ANALYTICS,
} from "@/app/(workspace)/tenant/dashboard/_data/sample-dashboard-data";
import { TenantStorageWidget } from "@/app/(workspace)/tenant/dashboard/_components/tenant-storage-widget";

let db: Client;
let resources: TenantResources;
let ownerId = "";

function sampleSnapshot(overrides: Partial<TenantStorageAnalyticsSnapshot> = {}): TenantStorageAnalyticsSnapshot {
  const gb = BigInt(BYTES_PER_GB);
  return {
    tenantId: randomUUID(),
    hasSubscription: true,
    isUnlimited: false,
    allocatedGb: 500,
    allocatedBytes: (500n * gb).toString(),
    totalUsedBytes: (342n * gb).toString(),
    uploadedFilesBytes: (314n * gb).toString(),
    uploadedFilesCount: 100,
    databaseBackupsBytes: (28n * gb).toString(),
    databaseBackupsCount: 2,
    availableBytes: (158n * gb).toString(),
    overLimitBytes: "0",
    overLimit: false,
    usagePercentage: 68.4,
    reconciledAt: "2026-12-08T00:00:00.000Z",
    categories: [
      { category: "images", label: "Images", group: "uploaded_files", description: "", fileCount: 40, usedBytes: (128n * gb).toString(), percentageOfAllocated: 25.6, percentageOfUsed: 37.43 },
      { category: "videos", label: "Videos", group: "uploaded_files", description: "", fileCount: 10, usedBytes: (94n * gb).toString(), percentageOfAllocated: 18.8, percentageOfUsed: 27.49 },
      { category: "audio", label: "Audio", group: "uploaded_files", description: "", fileCount: 30, usedBytes: (40n * gb).toString(), percentageOfAllocated: 8, percentageOfUsed: 11.7 },
      { category: "documents", label: "Documents", group: "uploaded_files", description: "", fileCount: 15, usedBytes: (52n * gb).toString(), percentageOfAllocated: 10.4, percentageOfUsed: 15.2 },
      { category: "other_files", label: "Other Files", group: "uploaded_files", description: "", fileCount: 5, usedBytes: "0", percentageOfAllocated: 0, percentageOfUsed: 0 },
      { category: "database_backups", label: "Database Backup Files", group: "database_backups", description: "", fileCount: 2, usedBytes: (28n * gb).toString(), percentageOfAllocated: 5.6, percentageOfUsed: 8.19 },
    ],
    ...overrides,
  };
}

describe("buildTenantStorageFileTypeBreakdown (pure unit tests)", () => {
  it("maps 6 categories into Images, Videos, Audio, Documents, and Other (including backups)", () => {
    const snap = sampleSnapshot();
    const rows = buildTenantStorageFileTypeBreakdown(snap);

    expect(rows.map((r) => r.key)).toEqual(["images", "videos", "audio", "documents", "other"]);
    expect(rows.map((r) => r.label)).toEqual(["Images", "Videos", "Audio", "Documents", "Other"]);

    const gb = BigInt(BYTES_PER_GB);
    expect(rows[0]?.usedBytes).toBe((128n * gb).toString());
    expect(rows[1]?.usedBytes).toBe((94n * gb).toString());
    expect(rows[2]?.usedBytes).toBe((40n * gb).toString());
    expect(rows[3]?.usedBytes).toBe((52n * gb).toString());
    expect(rows[4]?.usedBytes).toBe((28n * gb).toString());
    expect(rows[4]?.fileCount).toBe(7);
    expect(rows[4]?.percentageOfUsed).toBe(8.18);
  });

  it("handles zero usage and unlimited allocation cleanly", () => {
    const zeroSnap = sampleSnapshot({
      isUnlimited: true,
      allocatedGb: null,
      allocatedBytes: null,
      totalUsedBytes: "0",
      uploadedFilesBytes: "0",
      uploadedFilesCount: 0,
      databaseBackupsBytes: "0",
      databaseBackupsCount: 0,
      availableBytes: null,
      usagePercentage: null,
      categories: [
        { category: "images", label: "Images", group: "uploaded_files", description: "", fileCount: 0, usedBytes: "0", percentageOfAllocated: null, percentageOfUsed: 0 },
        { category: "videos", label: "Videos", group: "uploaded_files", description: "", fileCount: 0, usedBytes: "0", percentageOfAllocated: null, percentageOfUsed: 0 },
        { category: "audio", label: "Audio", group: "uploaded_files", description: "", fileCount: 0, usedBytes: "0", percentageOfAllocated: null, percentageOfUsed: 0 },
        { category: "documents", label: "Documents", group: "uploaded_files", description: "", fileCount: 0, usedBytes: "0", percentageOfAllocated: null, percentageOfUsed: 0 },
        { category: "other_files", label: "Other Files", group: "uploaded_files", description: "", fileCount: 0, usedBytes: "0", percentageOfAllocated: null, percentageOfUsed: 0 },
        { category: "database_backups", label: "Database Backup Files", group: "database_backups", description: "", fileCount: 0, usedBytes: "0", percentageOfAllocated: null, percentageOfUsed: 0 },
      ],
    });

    const rows = buildTenantStorageFileTypeBreakdown(zeroSnap);
    for (const row of rows) {
      expect(row.usedBytes).toBe("0");
      expect(row.percentageOfUsed).toBe(0);
      expect(row.percentageOfAllocated).toBeNull();
    }
  });
});

describe("TenantStorageWidget UI rendering", () => {
  it("renders allocated, used, remaining space, and all 5 file types", () => {
    const html = renderToStaticMarkup(
      createElement(TenantStorageWidget, {
        analytics: sampleSnapshot(),
        hasReadyBucket: true,
        headingId: "dashboard-storage-title",
      }),
    );

    expect(html).toContain("Tenant storage allocation");
    expect(html).toContain("Allocated: 500 GB");
    expect(html).toContain("342.0 GB");
    expect(html).toContain("158.0 GB left");
    expect(html).toContain("31.6% available");
    expect(html).toContain("Images");
    expect(html).toContain("Videos");
    expect(html).toContain("Audio");
    expect(html).toContain("Documents");
    expect(html).toContain("Other");
    expect(html).toContain("128.0 GB");
    expect(html).toContain("94.0 GB");
    expect(html).toContain("40.0 GB");
    expect(html).toContain("52.0 GB");
    expect(html).toContain("28.0 GB");
  });

  it("renders over-limit and pending-bucket warnings honestly when applicable", () => {
    const gb = BigInt(BYTES_PER_GB);
    const html = renderToStaticMarkup(
      createElement(TenantStorageWidget, {
        analytics: sampleSnapshot({
          overLimit: true,
          overLimitBytes: (10n * gb).toString(),
          availableBytes: "0",
        }),
        hasReadyBucket: false,
        headingId: "dashboard-storage-title",
      }),
    );

    expect(html).toContain("Storage bucket pending");
    expect(html).toContain("Storage allocation exceeded");
    expect(html).toContain("Over limit by 10.0 GB");
  });
});

describe("Tenant Dashboard Storage Analytics integration & isolation", () => {
  let tenantA: RbacTenant;
  let tenantB: RbacTenant;
  let subNoStorageUserId = "";
  let subWithStorageUserId = "";
  let customerUserId = "";

  beforeAll(async () => {
    db = await connectToTestDatabase();
    await clearPlatformTables(db);
    await clearTenantTables(db);
    resources = await TenantResources.open(db);

    ownerId = await insertOwner(db, {
      username: `tdsw-owner-${randomLabel(6)}`,
      passwordHash: await hashPassword(randomBytes(16).toString("base64url")),
    });

    const planRes = await createPlan(
      { ownerId, ipAddress: "203.0.113.91" },
      {
        code: `tdsw_plan_${randomLabel(5)}`,
        name: "Storage Bento Plan",
        priceMinor: 2500,
        currency: "USD",
        intervalUnit: "month",
        intervalCount: 1,
        storageLimitGb: 20,
        maxSubTenants: 10,
        maxCustomers: 20,
      },
    );
    if (!planRes.ok) throw new Error("Failed to create test plan");

    tenantA = await openRbacTenant("tenta", randomUUID());
    tenantB = await openRbacTenant("tentb", randomUUID());

    await changeTenantSubscription({
      tenantId: tenantA.tenant.id,
      planId: planRes.plan.id,
      actor: { actorType: "super_admin", actorId: ownerId },
    });
    await changeTenantSubscription({
      tenantId: tenantB.tenant.id,
      planId: planRes.plan.id,
      actor: { actorType: "super_admin", actorId: ownerId },
    });

    // Upload files to Tenant A (image, other_file, backup) and Tenant B (audio) in their isolated buckets.
    await uploadTenantObject(tenantA.tenant.id, "art/cover.png", VALID_PNG, "image/png");
    await uploadTenantObject(tenantA.tenant.id, "archives/stems.zip", Buffer.from("PK\x03\x04zipdata"), "application/zip");
    await commitDatabaseBackupStorage({
      tenantId: tenantA.tenant.id,
      storageKey: `tenants/${tenantA.tenant.id}/backups/nightly.zst`,
      sizeBytes: 2048,
    });
    await uploadTenantObject(tenantB.tenant.id, "tracks/foreign.mp3", Buffer.from("ID3foreign"), "audio/mpeg");

    // Create Sub-Tenant roles on Tenant A: one without storage view, one with tenant.subscription.view.
    const roleNoStorageId = await insertRole(tenantA.rt, {
      domain: "tenant",
      name: `No Storage ${randomLabel(4)}`,
      keys: ["tenant.customers.view"],
    });
    const roleWithStorageId = await insertRole(tenantA.rt, {
      domain: "tenant",
      name: `Storage Viewer ${randomLabel(4)}`,
      keys: ["tenant.subscription.view"],
    });

    subNoStorageUserId = await insertUser(tenantA.rt, { handle: "nostor" });
    await assignRole(tenantA.rt, subNoStorageUserId, roleNoStorageId);

    subWithStorageUserId = await insertUser(tenantA.rt, { handle: "withstor" });
    await assignRole(tenantA.rt, subWithStorageUserId, roleWithStorageId);

    // Customer user on Tenant A (must never reach tenant dashboard storage actions).
    const cust = await approvedCustomer(tenantA, "Customer Blocked");
    customerUserId = cust.userId;
  });

  beforeEach(() => {
    mocks.cookies.clear();
    mocks.workspace = tenantA.ws;
  });

  afterAll(async () => {
    await closeRbacTenant(tenantA);
    await closeRbacTenant(tenantB);
    await resources?.cleanup();
    await closeAppDatabase();
    await closeAppRedis();
  });

  it("enforces RBAC, strict tenant isolation, and strips internal bucket names in loadTenantStorageObjectsAction", async () => {
    expect(await hasTenantReadyStorageBucket(tenantA.tenant.id)).toBe(true);
    expect(await hasTenantReadyStorageBucket(randomUUID())).toBe(false);

    // 1. Sub-Tenant WITHOUT `tenant.subscription.view` is denied and audited.
    const deniedToken = await createTestUserSession(tenantA.ws.db, tenantA.tenant.id, subNoStorageUserId, "tenant");
    mocks.cookies.set(WORKSPACE_COOKIES.tenant.name, deniedToken);
    const deniedRes = await loadTenantStorageObjectsAction("all");
    expect(deniedRes).toEqual({ ok: false, error: FORBIDDEN_MESSAGE });

    const denials = await auditRows(db, "authz.denied", subNoStorageUserId);
    expect(denials.length).toBeGreaterThanOrEqual(1);

    // 2. Customer session cannot call tenant action (redirects to /login because no tenant session cookie exists).
    mocks.cookies.clear();
    const custToken = await createTestUserSession(tenantA.ws.db, tenantA.tenant.id, customerUserId, "customer");
    mocks.cookies.set(WORKSPACE_COOKIES.customer.name, custToken);
    await expect(loadTenantStorageObjectsAction("all")).rejects.toThrow("NEXT_REDIRECT /login");

    // 3. Sub-Tenant WITH `tenant.subscription.view` sees ONLY Tenant A's files (never Tenant B's).
    mocks.cookies.clear();
    const allowedToken = await createTestUserSession(tenantA.ws.db, tenantA.tenant.id, subWithStorageUserId, "tenant");
    mocks.cookies.set(WORKSPACE_COOKIES.tenant.name, allowedToken);

    const allRes = await loadTenantStorageObjectsAction("all");
    expect(allRes.ok).toBe(true);
    if (allRes.ok) {
      const keys = allRes.objects.map((o) => o.storageKey);
      expect(keys).toContain("art/cover.png");
      expect(keys).toContain("archives/stems.zip");
      expect(keys).toContain(`tenants/${tenantA.tenant.id}/backups/nightly.zst`);
      expect(keys).not.toContain("tracks/foreign.mp3");
      // Internal bucket name must not be exposed in the tenant panel DTO.
      expect("bucketName" in (allRes.objects[0] ?? {})).toBe(false);
    }

    // 4. "other" filter returns both `other_files` and `database_backups` of Tenant A.
    const otherRes = await loadTenantStorageObjectsAction("other");
    expect(otherRes.ok).toBe(true);
    if (otherRes.ok) {
      const otherKeys = otherRes.objects.map((o) => o.storageKey);
      expect(otherKeys).toContain("archives/stems.zip");
      expect(otherKeys).toContain(`tenants/${tenantA.tenant.id}/backups/nightly.zst`);
      expect(otherKeys).not.toContain("art/cover.png");
    }

    // 5. Verify Tenant B analytics remain completely isolated.
    const analyticsB = await getTenantStorageAnalytics(tenantB.tenant.id);
    expect(analyticsB?.uploadedFilesCount).toBe(1);
    expect(analyticsB?.categories.find((c) => c.category === "audio")?.fileCount).toBe(1);
  });

  it("renders Tenant storage allocation Bento widget only when tenant.subscription.view is held", async () => {
    // 1. Sub-Tenant WITH `tenant.subscription.view` -> sees Bento Grid + Storage Allocation widget.
    const allowedToken = await createTestUserSession(tenantA.ws.db, tenantA.tenant.id, subWithStorageUserId, "tenant");
    mocks.cookies.set(WORKSPACE_COOKIES.tenant.name, allowedToken);

    const allowedHtml = renderToStaticMarkup(await TenantDashboardPage());
    expect(allowedHtml).toContain("Tenant storage allocation");
    expect(allowedHtml).toContain("Allocated: 20 GB");
    expect(allowedHtml).toContain("xl:grid-cols-12");
    expect(allowedHtml).toContain("lg:grid-cols-12");
    expect(allowedHtml.indexOf("Tenant storage allocation")).toBeLessThan(
      allowedHtml.indexOf("Platform activity trend"),
    );
    expect(allowedHtml).toContain("Images");
    expect(allowedHtml).toContain("Videos");
    expect(allowedHtml).toContain("Audio");
    expect(allowedHtml).toContain("Documents");
    expect(allowedHtml).toContain("Other");

    // 2. Sub-Tenant WITHOUT `tenant.subscription.view` -> live storage widget hidden, Bento SaaS widgets + Active customers render cleanly.
    mocks.cookies.clear();
    const deniedToken = await createTestUserSession(tenantA.ws.db, tenantA.tenant.id, subNoStorageUserId, "tenant");
    mocks.cookies.set(WORKSPACE_COOKIES.tenant.name, deniedToken);

    const deniedHtml = renderToStaticMarkup(await TenantDashboardPage());
    expect(deniedHtml).not.toContain("Tenant storage allocation");
    expect(deniedHtml).not.toContain("Distribution activity");
    expect(deniedHtml).not.toContain("Royalties");
    expect(deniedHtml).toContain("Active customers");
    expect(deniedHtml).toContain("Quick actions");
    expect(deniedHtml).toContain("Platform activity trend");
    expect(deniedHtml).toContain("User analytics");
    expect(deniedHtml).toContain("Storage usage trend");
    expect(deniedHtml).toContain("Monthly activity");
    expect(deniedHtml).toContain("Recent activity");
    expect(deniedHtml).toContain("Domain &amp; storage health");
    expect(deniedHtml).toContain("Recent notifications");
  });

  it("keeps Bento sample dashboard metrics internally consistent", () => {
    expect(SAMPLE_USER_ANALYTICS.activeUsers + SAMPLE_USER_ANALYTICS.inactiveUsers).toBe(
      SAMPLE_USER_ANALYTICS.totalUsers,
    );
    expect(SAMPLE_STORAGE_OVERVIEW.usedGb + SAMPLE_STORAGE_OVERVIEW.remainingGb).toBe(
      SAMPLE_STORAGE_OVERVIEW.capacityGb,
    );
    expect(
      Math.round((SAMPLE_STORAGE_OVERVIEW.usedGb / SAMPLE_STORAGE_OVERVIEW.capacityGb) * 100),
    ).toBe(SAMPLE_STORAGE_OVERVIEW.utilizationPercent);

    const latestTrend = SAMPLE_STORAGE_TREND[SAMPLE_STORAGE_TREND.length - 1];
    expect(latestTrend?.usedGb).toBe(SAMPLE_STORAGE_OVERVIEW.usedGb);
    expect(latestTrend?.filesCount).toBe(SAMPLE_STORAGE_OVERVIEW.totalFiles);

    expect(
      SAMPLE_DOMAIN_NOTIFICATION_SUMMARY.activeDomains + SAMPLE_DOMAIN_NOTIFICATION_SUMMARY.pendingDomains,
    ).toBe(SAMPLE_DOMAIN_NOTIFICATION_SUMMARY.totalDomains);

    for (const month of SAMPLE_MONTHLY_ACTIVITY) {
      expect(month.logins + month.fileOperations + month.workspaceChanges).toBe(month.totalEvents);
    }
  });
});
