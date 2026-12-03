/**
 * Tenant Storage Usage & Analytics Integration Tests:
 * - Pure category classification, GB/readable formatting, and exact BigInt percentages
 * - Unified single storage allocation across uploaded files, profile images, support
 *   attachments, and database backups (no separate backup quota)
 * - Automatic category breakdown (Videos, Audio, Images, Documents, Other Files, Database Backup Files)
 * - Replacements, permanent deletions, and prevention of duplicate accounting
 * - Failed / incomplete / temporary (pending support) uploads never counted
 * - Concurrent upload/backup reservation locking preventing quota overrun
 * - Reconciliation repairing drift, skipping pending support files, and cataloging manual buckets
 * - Strict tenant isolation and RBAC enforcement on analytics & reconcile actions
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  listTenantStorageObjectsAction,
  reconcileTenantStorageDetailsAction,
} from "@/app/platform/(console)/tenants/manage-actions";
import { openTenantDatabase } from "@/lib/workspace/context";
import { hashPassword } from "@/lib/platform-auth/password";
import { SESSION_COOKIE_NAME } from "@/lib/platform-auth/session";
import {
  classifyStorageCategory,
  computeStoragePercentage,
  formatReadableBytes,
  formatStorageGigabytes,
} from "@/lib/storage/analytics-rules";
import { assignBucketToExistingTenant } from "@/lib/storage/buckets";
import { StorageQuotaExceededError } from "@/lib/storage/errors";
import {
  createRemoteBucket,
  putRemoteObject,
} from "@/lib/storage/s3-client";
import {
  deleteTenantObject,
  uploadTenantObject,
} from "@/lib/storage/tenant-objects";
import {
  commitDatabaseBackupStorage,
  getTenantStorageAnalytics,
  listTenantStorageObjects,
  reconcileTenantStorageLedger,
  releaseDatabaseBackupStorage,
  releaseStorageReservation,
  reserveDatabaseBackupStorage,
} from "@/lib/storage/tracking";
import { createPlan } from "@/lib/subscriptions/plans";
import { changeTenantSubscription } from "@/lib/subscriptions/subscriptions";
import { uploadPendingSupportAttachment } from "@/lib/support/attachments";
import type { TenantSupportActor } from "@/lib/support/auth";
import { getActiveSupportFormConfig, invalidateSupportConfigCache } from "@/lib/support/config-service";
import { buildSupportActorKey } from "@/lib/support/realtime";
import { createSupportTicket } from "@/lib/support/ticket-service";
import { createTenant, startProvisioning, updateTenantProfile, type CreateTenantInput, type TenantActor } from "@/lib/tenants/service";
import { closeAppDatabase, closeAppRedis } from "./support/app-connections";
import { VALID_JPEG, VALID_PNG } from "./support/image-fixtures";
import {
  clearPlatformTables,
  clearTenantTables,
  connectToTestDatabase,
  insertOwner,
  insertPlatformRole,
  insertSession,
  masterPlatformRoleId,
  sha256Hex,
} from "./support/postgres";
import { dropScratchManualBucket, withScratchBucketCredentials } from "./support/storage";
import {
  insertProvisioningTenant,
  randomLabel,
  TenantResources,
  testIdentifiers,
  testTenantName,
} from "./support/tenant-resources";

const mocks = vi.hoisted(() => ({
  cookieJar: new Map<string, string>(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      mocks.cookieJar.has(name) ? { name, value: mocks.cookieJar.get(name)! } : undefined,
  }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.55", host: "localhost" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.setConfig({ testTimeout: 90_000, hookTimeout: 240_000 });

let db: Client;
let resources: TenantResources;
let ownerId = "";
const scratchBuckets = new Set<string>();

function actor(id: string = ownerId): TenantActor {
  return { ownerId: id, ipAddress: "203.0.113.55" };
}

function tenantInput(label: string, overrides: Partial<CreateTenantInput> = {}): CreateTenantInput {
  const token = randomLabel(6);
  const names = testIdentifiers(label);
  return {
    fullName: testTenantName(label),
    phone: "9876543210",
    username: `tsa-${label}-${token}`.replaceAll("_", "-"),
    email: `tsa-${label}-${token}@example.com`.replaceAll("_", "-"),
    masterPassword: `Mp-${randomBytes(12).toString("base64url")}`,
    databaseName: names.database,
    databaseUser: names.user,
    databasePassword: randomBytes(24).toString("base64url"),
    databasePort: "",
    subdomain: `tsa-${label}-${token}`.replaceAll("_", "-"),
    customDomain: "",
    loginMode: "manual",
    databaseCredentialMode: "manual",
    subdomainMode: "manual",
    databaseMode: "provisioned",
    profileImage: null,
    ...overrides,
  };
}

beforeAll(async () => {
  db = await connectToTestDatabase();
  await clearPlatformTables(db);
  await clearTenantTables(db);
  await invalidateSupportConfigCache("platform", null);
  resources = await TenantResources.open(db);

  const roleId = await masterPlatformRoleId(db);
  ownerId = await insertOwner(db, {
    username: `tsa-owner-${randomLabel(6)}`,
    passwordHash: await hashPassword(randomBytes(16).toString("base64url")),
    roleId,
  });
});

afterAll(async () => {
  for (const b of scratchBuckets) {
    await dropScratchManualBucket(b).catch(() => undefined);
  }
  await resources.cleanup();
  await clearTenantTables(db);
  await clearPlatformTables(db);
  await resources.close();
  await db.end();
  await closeAppDatabase();
  await closeAppRedis();
});

describe("Tenant Storage Usage & Analytics", () => {
  it("classifies files across all 6 categories and formats bytes/GB/percentages accurately", () => {
    expect(classifyStorageCategory({ contentType: "video/mp4", storageKey: "a/clip.mp4" })).toBe("videos");
    expect(classifyStorageCategory({ contentType: "audio/mpeg", storageKey: "a/song.mp3" })).toBe("audio");
    expect(classifyStorageCategory({ contentType: "image/webp", storageKey: "a/cover.webp" })).toBe("images");
    expect(classifyStorageCategory({ contentType: "application/pdf", storageKey: "a/contract.pdf" })).toBe("documents");
    expect(classifyStorageCategory({ contentType: "application/zip", storageKey: "a/stems.zip" })).toBe("other_files");
    expect(classifyStorageCategory({ source: "profile_image", storageKey: "tenants/1/profile/a.png" })).toBe("images");
    expect(classifyStorageCategory({ source: "database_backup", contentType: "application/octet-stream", storageKey: "tenants/1/backups/db.sql" })).toBe("database_backups");
    // Extension fallback when MIME is generic
    expect(classifyStorageCategory({ contentType: "application/octet-stream", originalFilename: "master.flac" })).toBe("audio");
    expect(classifyStorageCategory({ contentType: "application/octet-stream", originalFilename: "teaser.mov" })).toBe("videos");

    expect(formatReadableBytes(0)).toBe("0 B");
    expect(formatReadableBytes(1536)).toBe("1.50 KB");
    expect(formatReadableBytes(1024 * 1024 * 1024)).toBe("1.00 GB");
    expect(formatStorageGigabytes(0)).toBe("0.00 GB");
    expect(formatStorageGigabytes(512 * 1024 * 1024)).toBe("0.50 GB");
    expect(computeStoragePercentage(25n * 1024n ** 3n, 100n * 1024n ** 3n)).toBe(25);
    expect(computeStoragePercentage(100n, null)).toBeNull();
  });

  it("tracks uploaded files across categories, profile images, support attachments, replacements, deletions, and backups under one unified allocation", async () => {
    const planRes = await createPlan(actor(), {
      code: `tsa_plan_${randomLabel(5)}`,
      name: "Storage Analytics Test Plan",
      priceMinor: 1000,
      currency: "USD",
      intervalUnit: "month",
      intervalCount: 1,
      storageLimitGb: 1,
      maxSubTenants: 5,
      maxCustomers: 10,
    });
    expect(planRes.ok).toBe(true);
    if (!planRes.ok) return;

    // 1. Create tenant with a profile image -> uploaded directly to MinIO and counted under Images!
    const created = await createTenant(
      tenantInput("unified", { profileImage: { bytes: VALID_PNG } }),
      actor(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const tenantId = created.tenantId;

    const prov = await startProvisioning(tenantId, actor());
    expect(prov).toStrictEqual({ status: "succeeded" });

    await changeTenantSubscription({
      tenantId,
      planId: planRes.plan.id,
      actor: { actorType: "super_admin", actorId: ownerId },
    });

    const initialAnalytics = await getTenantStorageAnalytics(tenantId);
    expect(initialAnalytics).not.toBeNull();
    expect(initialAnalytics?.allocatedGb).toBe(1);
    expect(initialAnalytics?.uploadedFilesCount).toBe(1);
    expect(initialAnalytics?.databaseBackupsCount).toBe(0);
    const initialImageCat = initialAnalytics?.categories.find((c) => c.category === "images");
    expect(initialImageCat?.fileCount).toBe(1);
    expect(BigInt(initialImageCat?.usedBytes ?? "0")).toBeGreaterThan(0n);

    // 2. Replace profile image -> old size removed, new size recorded without duplication!
    const replacedProfile = await updateTenantProfile(
      tenantId,
      {
        fullName: "Test Unified Updated",
        phone: "9876543210",
        email: `updated-${randomLabel(5)}@example.com`,
        username: `tsa-upd-${randomLabel(5)}`,
        subdomain: `tsa-sub-${randomLabel(5)}`,
        customDomain: "",
        profileImage: { action: "replace", bytes: VALID_JPEG },
      },
      actor(),
    );
    expect(replacedProfile.ok).toBe(true);
    const afterProfileReplace = await getTenantStorageAnalytics(tenantId);
    expect(afterProfileReplace?.uploadedFilesCount).toBe(1);
    expect(afterProfileReplace?.categories.find((c) => c.category === "images")?.fileCount).toBe(1);

    // 3. Upload Video, Audio, Document, and Other File into tenant bucket.
    const videoBytes = Buffer.alloc(1024, 0x11);
    const audioBytes = Buffer.alloc(2048, 0x22);
    const docBytes   = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "utf8");
    const zipBytes   = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);

    await uploadTenantObject(tenantId, "releases/clip.mp4", videoBytes, "video/mp4");
    await uploadTenantObject(tenantId, "releases/track.mp3", audioBytes, "audio/mpeg");
    await uploadTenantObject(tenantId, "docs/contract.pdf", docBytes, "application/pdf");
    await uploadTenantObject(tenantId, "archives/stems.zip", zipBytes, "application/zip");

    // Overwrite releases/track.mp3 with a larger file (4096 bytes) -> count stays 1, bytes adjust!
    const largerAudio = Buffer.alloc(4096, 0x33);
    await uploadTenantObject(tenantId, "releases/track.mp3", largerAudio, "audio/mpeg");

    const afterAssets = await getTenantStorageAnalytics(tenantId);
    expect(afterAssets?.categories.find((c) => c.category === "videos")).toMatchObject({
      fileCount: 1,
      usedBytes: String(videoBytes.byteLength),
    });
    expect(afterAssets?.categories.find((c) => c.category === "audio")).toMatchObject({
      fileCount: 1,
      usedBytes: String(largerAudio.byteLength),
    });
    expect(afterAssets?.categories.find((c) => c.category === "documents")).toMatchObject({
      fileCount: 1,
      usedBytes: String(docBytes.byteLength),
    });
    expect(afterAssets?.categories.find((c) => c.category === "other_files")).toMatchObject({
      fileCount: 1,
      usedBytes: String(zipBytes.byteLength),
    });

    // 4. Support attachment: pending draft NOT counted; committed ticket attachment IS counted!
    const tenantDbUserRow = await db.query<{ admin_username: string; contact_email: string; name: string }>(
      "SELECT admin_username, contact_email, name FROM tenants WHERE id = $1",
      [tenantId],
    );
    const tUser    = tenantDbUserRow.rows[0]!;
    const tenantDb = await openTenantDatabase(tenantId);
    const adminRow = await tenantDb.user.findFirstOrThrow({
      where: { customerId: null, isPrimary: true },
      select: { id: true },
    });
    const supportActor: TenantSupportActor = {
      kind: "tenant_user",
      participantType: "tenant_user",
      actorKey: buildSupportActorKey("tenant_user", adminRow.id, tenantId),
      sessionId: randomUUID(),
      tenantId,
      tenantName: tUser.name,
      tenantDomain: "tsa.test",
      userId: adminRow.id,
      name: tUser.name,
      email: tUser.contact_email,
      isPrimary: true,
      roleName: "Master Tenant",
      canCreate: true,
      canReply: true,
      canManage: true,
      canConfig: true,
    };

    const pendingSupport = await uploadPendingSupportAttachment(supportActor, {
      tenantId,
      configScope: "platform",
      filename: "support-doc.pdf",
      bytes: docBytes,
    });
    expect(pendingSupport.ok).toBe(true);
    if (!pendingSupport.ok) return;

    // Temporary pending upload must NOT inflate documents count yet.
    const beforeTicketSubmit = await getTenantStorageAnalytics(tenantId);
    expect(beforeTicketSubmit?.categories.find((c) => c.category === "documents")?.fileCount).toBe(1);

    const platCfg = await getActiveSupportFormConfig("platform", null);
    const ticketRes = await createSupportTicket(supportActor, {
      subject: "Support attachment analytics check",
      description: "Verify support attachment counts after submit.",
      categoryId: platCfg.categories[0]!.id,
      fields: { priority: "medium", ticket_type: "question" },
      attachmentIds: [pendingSupport.attachment.id],
    });
    expect(ticketRes.ok).toBe(true);

    const afterTicketSubmit = await getTenantStorageAnalytics(tenantId);
    expect(afterTicketSubmit?.categories.find((c) => c.category === "documents")?.fileCount).toBe(2);

    // 5. Database Backup integration under the same unified allocation!
    const backupKey  = `tenants/${tenantId}/backups/db-20261203.sql.zst`;
    const backupSize = 10_000;
    const backupRes  = await reserveDatabaseBackupStorage({
      tenantId,
      storageKey: backupKey,
      estimatedBytes: backupSize,
    });
    await commitDatabaseBackupStorage({
      tenantId,
      storageKey: backupKey,
      sizeBytes: backupSize,
      originalFilename: "db-20261203.sql.zst",
      reservationId: backupRes.reservationId,
    });

    const withBackup = await getTenantStorageAnalytics(tenantId);
    expect(withBackup?.databaseBackupsCount).toBe(1);
    expect(withBackup?.databaseBackupsBytes).toBe(String(backupSize));
    expect(BigInt(withBackup?.totalUsedBytes ?? "0")).toBe(
      BigInt(withBackup?.uploadedFilesBytes ?? "0") + BigInt(backupSize),
    );

    // 6. Delete an uploaded file and delete the backup -> exact bytes released!
    await deleteTenantObject(tenantId, "releases/clip.mp4");
    await releaseDatabaseBackupStorage({ tenantId, storageKey: backupKey });

    const afterDelete = await getTenantStorageAnalytics(tenantId);
    expect(afterDelete?.categories.find((c) => c.category === "videos")).toMatchObject({
      fileCount: 0,
      usedBytes: "0",
    });
    expect(afterDelete?.databaseBackupsCount).toBe(0);
    expect(afterDelete?.databaseBackupsBytes).toBe("0");

    // 7. Duplicate reconciliation preserves categories & repairs any scalar drift!
    await db.query("UPDATE tenants SET storage_used_bytes = 999999999 WHERE id = $1", [tenantId]);
    const rec = await reconcileTenantStorageLedger(
      { actorType: "super_admin", actorId: ownerId },
      tenantId,
    );
    expect(rec.ok).toBe(true);
    const afterReconcile = await getTenantStorageAnalytics(tenantId);
    expect(afterReconcile?.totalUsedBytes).toBe(afterDelete?.totalUsedBytes);
    expect(afterReconcile?.reconciledAt).not.toBeNull();
  });

  it("blocks quota overruns across concurrent uploads and backups without counting failed uploads", async () => {
    // 0 GB limit plan -> even 1 byte over 0 must fail cleanly; then 1 GB plan with 900 MB backup leaves 124 MB!
    const zeroPlan = await createPlan(actor(), {
      code: `tsa_zero_${randomLabel(5)}`,
      name: "Zero Storage Plan",
      priceMinor: 0,
      currency: "USD",
      intervalUnit: "month",
      intervalCount: 1,
      storageLimitGb: 0,
      maxSubTenants: 1,
      maxCustomers: 1,
    });
    const oneGbPlan = await createPlan(actor(), {
      code: `tsa_one_${randomLabel(5)}`,
      name: "One GB Plan",
      priceMinor: 1000,
      currency: "USD",
      intervalUnit: "month",
      intervalCount: 1,
      storageLimitGb: 1,
      maxSubTenants: 5,
      maxCustomers: 10,
    });
    expect(zeroPlan.ok && oneGbPlan.ok).toBe(true);
    if (!zeroPlan.ok || !oneGbPlan.ok) return;

    const tenantA = await createTenant(tenantInput("conca"), actor());
    const tenantB = await createTenant(tenantInput("concb"), actor());
    if (!tenantA.ok || !tenantB.ok) throw new Error("tenant create failed");
    await startProvisioning(tenantA.tenantId, actor());
    await startProvisioning(tenantB.tenantId, actor());

    await changeTenantSubscription({
      tenantId: tenantA.tenantId,
      planId: zeroPlan.plan.id,
      actor: { actorType: "super_admin", actorId: ownerId },
    });

    // Zero storage plan blocks upload AND backup!
    await expect(
      uploadTenantObject(tenantA.tenantId, "audio/blocked.mp3", Buffer.from("abc"), "audio/mpeg"),
    ).rejects.toBeInstanceOf(StorageQuotaExceededError);
    await expect(
      reserveDatabaseBackupStorage({
        tenantId: tenantA.tenantId,
        storageKey: `tenants/${tenantA.tenantId}/backups/b1.zst`,
        estimatedBytes: 1024,
      }),
    ).rejects.toBeInstanceOf(StorageQuotaExceededError);

    // Upgrade Tenant A to 1 GB and reserve 900 MB via backup -> remaining ~124 MB.
    await changeTenantSubscription({
      tenantId: tenantA.tenantId,
      planId: oneGbPlan.plan.id,
      actor: { actorType: "super_admin", actorId: ownerId },
    });
    const backup900Mb = 900 * 1024 * 1024;
    await commitDatabaseBackupStorage({
      tenantId: tenantA.tenantId,
      storageKey: `tenants/${tenantA.tenantId}/backups/big.zst`,
      sizeBytes: backup900Mb,
    });

    // Two concurrent 80 MB backup reservations -> only ONE can succeed (900 + 80 <= 1024 < 900 + 160)!
    const eightyMb = 80 * 1024 * 1024;
    const [r1, r2] = await Promise.allSettled([
      reserveDatabaseBackupStorage({
        tenantId: tenantA.tenantId,
        storageKey: `tenants/${tenantA.tenantId}/backups/c1.zst`,
        estimatedBytes: eightyMb,
      }),
      reserveDatabaseBackupStorage({
        tenantId: tenantA.tenantId,
        storageKey: `tenants/${tenantA.tenantId}/backups/c2.zst`,
        estimatedBytes: eightyMb,
      }),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected  = [r1, r2].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // Failed/released reservation must NOT inflate totalUsedBytes!
    const resId = (fulfilled[0] as PromiseFulfilledResult<{ reservationId: string | null }>).value.reservationId;
    await releaseStorageReservation(resId);
    const analyticsA = await getTenantStorageAnalytics(tenantA.tenantId);
    expect(analyticsA?.totalUsedBytes).toBe(String(backup900Mb));

    // Tenant isolation: Tenant B remains completely unaffected at 0 bytes.
    const analyticsB = await getTenantStorageAnalytics(tenantB.tenantId);
    expect(analyticsB?.totalUsedBytes).toBe("0");
    expect(analyticsB?.uploadedFilesCount).toBe(0);
    expect(analyticsB?.databaseBackupsCount).toBe(0);
  });

  it("catalogs pre-existing objects when assigning an existing non-empty bucket and enforces RBAC on actions", async () => {
    const legacy = await insertProvisioningTenant(db, { label: "manrec", status: "active" });
    const manualBucket = `vt-test-manrec-${randomLabel(8)}`.toLowerCase();
    scratchBuckets.add(manualBucket);
    await createRemoteBucket(manualBucket);

    const legacyWave = Buffer.from("RIFF0000WAVEfmt-data");
    await withScratchBucketCredentials(manualBucket, async (creds) => {
      await putRemoteObject(manualBucket, "legacy/song.wav", legacyWave, "audio/wav", creds);
    });

    const assigned = await assignBucketToExistingTenant(legacy.id, "manual", manualBucket, actor());
    expect(assigned.ok).toBe(true);

    const legacyAnalytics = await getTenantStorageAnalytics(legacy.id);
    expect(legacyAnalytics?.uploadedFilesCount).toBe(1);
    expect(legacyAnalytics?.totalUsedBytes).toBe(String(legacyWave.byteLength));
    expect(legacyAnalytics?.categories.find((c) => c.category === "audio")).toMatchObject({
      fileCount: 1,
      usedBytes: String(legacyWave.byteLength),
    });

    const trackedObjects = await listTenantStorageObjects(legacy.id, "audio", 10);
    expect(trackedObjects).toHaveLength(1);
    expect(trackedObjects[0]?.storageKey).toBe("legacy/song.wav");

    // RBAC check on server actions: owner with platform.tenants.view only can list objects,
    // but cannot run reconcileTenantStorageDetailsAction (requires platform.tenants.storage).
    const limitedRoleId = await insertPlatformRole(db, {
      name: `Limited Storage Viewer ${randomLabel(4)}`,
      permissionKeys: ["platform.tenants.view"],
    });
    const limitedOwnerId = await insertOwner(db, {
      username: `tsa-lim-${randomLabel(5)}`,
      passwordHash: await hashPassword(randomBytes(16).toString("base64url")),
      roleId: limitedRoleId,
    });
    const token = randomBytes(32).toString("base64url");
    await insertSession(db, {
      ownerId: limitedOwnerId,
      tokenHash: sha256Hex(token),
      lastUsedMinutesAgo: 2,
    });
    mocks.cookieJar.set(SESSION_COOKIE_NAME, token);

    const listRes = await listTenantStorageObjectsAction(legacy.id, "audio");
    expect(listRes.ok).toBe(true);
    if (listRes.ok) {
      expect(listRes.objects.map((o) => o.storageKey)).toContain("legacy/song.wav");
    }

    const deniedReconcile = await reconcileTenantStorageDetailsAction(legacy.id);
    expect(deniedReconcile.ok).toBe(false);
    mocks.cookieJar.clear();
  });
});
