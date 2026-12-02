/**
 * End-to-end security & functional verification for:
 * - Backend vector-SVG/Sharp PNG CAPTCHA generation, charset rules, single-use & race safety
 * - Progressive 3-attempt IP blocking (1m -> 2m -> 3m...) & platform/tenant scope isolation
 * - RFC 6238 TOTP 2FA setup/confirm/login/disable/replay protection & AES-GCM AAD binding
 * - Platform Owner, Tenant Staff & Customer login 2FA handoff, session isolation & Logout
 * - RBAC enforcement on target 2FA management & Master Tenant recovery reset
 * - Safe tenant domain URL normalization & Platform Owner update validation
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { safeTenantWebsiteUrl } from "@/app/platform/(console)/tenants/format";
import {
  checkCaptchaGenerationRateLimit,
  createCaptchaChallenge,
  generateCaptchaCode,
  renderCaptchaImageBuffer,
  renderCaptchaSvg,
  verifyAndConsumeCaptcha,
} from "@/lib/auth/captcha";
import {
  acquireIpAuthAttempt,
  buildAttemptStatusMessage,
  getIpBlockStatus,
  recordIpAuthFailure,
  releaseIpAuthSlot,
  resetIpAuthFailures,
} from "@/lib/auth/ip-blocker";
import {
  createPending2faChallenge,
  PLATFORM_PENDING_2FA_COOKIE,
  readPending2faChallenge,
  WORKSPACE_PENDING_2FA_COOKIE,
  type PlatformPending2faState,
  type WorkspacePending2faState,
} from "@/lib/auth/pending-2fa";
import {
  computeTotpCodeForStep,
  decryptTenantTotpSecret,
  encryptTenantTotpSecret,
  generateTotpSecret,
  getTotpStep,
  verifyTotpCode,
} from "@/lib/auth/totp";
import {
  beginPlatformOwnerTwoFactorSetup,
  beginTenantUserTwoFactorSetup,
  cancelPlatformOwnerTwoFactorSetup,
  cancelTenantUserTwoFactorSetup,
  confirmAndEnablePlatformOwnerTwoFactor,
  confirmAndEnableTenantUserTwoFactor,
  disablePlatformOwnerTwoFactor,
  disableTenantUserTwoFactor,
  getPlatformOwnerTwoFactorStatus,
  getTenantUserTwoFactorStatus,
  verifyPlatformOwnerLoginTotp,
  verifyTenantUserLoginTotp,
} from "@/lib/auth/two-factor-service";
import { updateSubUser } from "@/lib/authz/sub-user-service";
import { getControlDb } from "@/lib/db/control";
import { authenticatePlatformOwner } from "@/lib/platform-auth/login";
import { hashPassword, verifyPassword } from "@/lib/platform-auth/password";
import { createSession, SESSION_COOKIE_NAME, validateSession } from "@/lib/platform-auth/session";
import { getRedis } from "@/lib/redis";
import { WORKSPACE_COOKIES } from "@/lib/workspace/cookies";
import { authenticateWorkspaceUser } from "@/lib/workspace/login";
import { closeAppDatabase, closeAppRedis } from "./support/app-connections";
import { LoginKeys } from "./support/login-keys";
import {
  clearPlatformTables,
  clearTenantTables,
  connectToTestDatabase,
  insertOwner,
  insertPlatformRole,
  listSessions,
  masterPlatformRoleId,
} from "./support/postgres";
import { approvedCustomer, closeRbacTenant, letters, openRbacTenant, platformActorOf, suffix, type RbacTenant } from "./support/rbac";
import { TenantResources } from "./support/tenant-resources";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 240_000 });

const mocks = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  clientIp: "198.51.100.40",
  host: "platform.test",
  workspace: null as unknown,
  redirect: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT ${target}`);
  }),
  revalidatePath: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (mocks.cookies.has(name) ? { name, value: mocks.cookies.get(name) } : undefined),
    set: (name: string, value: string) => {
      mocks.cookies.set(name, value);
    },
    delete: (target: string | { name: string }) => {
      const name = typeof target === "string" ? target : target.name;
      mocks.cookies.delete(name);
    },
  }),
  headers: async () =>
    new Headers({
      host: mocks.host,
      origin: `http://${mocks.host}`,
      "sec-fetch-site": "same-origin",
      "x-forwarded-for": mocks.clientIp,
    }),
}));

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/workspace/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspace/context")>()),
  getWorkspace: async () => mocks.workspace,
}));

// Imported after Next.js header/navigation mocks.
import {
  cancelSelfPlatformTwoFactorAction,
  confirmSelfPlatformTwoFactorAction,
  disableSelfPlatformTwoFactorAction,
  startSelfPlatformTwoFactorAction,
} from "@/app/platform/(console)/settings/security/actions";
import {
  disablePlatformOwnerTwoFactorAction,
  startPlatformOwnerTwoFactorAction,
} from "@/app/platform/(console)/users/actions";
import { resetTenantMasterTwoFactorAction } from "@/app/platform/(console)/tenants/manage-actions";
import {
  logoutPendingPlatformTwoFactorAction,
  verifyPlatformTwoFactorAction,
} from "@/app/platform/login/2fa/actions";
import {
  logoutPendingWorkspaceTwoFactorAction,
  verifyWorkspaceTwoFactorAction,
} from "@/app/(workspace)/login/2fa/actions";

const TEST_PASSWORD = `Sec!${randomBytes(12).toString("base64url")}9A`;

let db: Client;
let keys: LoginKeys;
let resources: TenantResources;
let tenant: RbacTenant;
let passwordHash: string;
let nextIpOctet = 10;

function uniqueIp(): string {
  nextIpOctet += 1;
  return `198.51.101.${nextIpOctet}`;
}

async function flushAuthSecurityRedisKeys(): Promise<void> {
  const redis = await getRedis();
  for (const pattern of ["auth:captcha:*", "auth:captcha:rl:*", "auth:ipblock:*", "auth:ipblock:inflight:*", "auth:2fa:pending:*"]) {
    const found = await redis.keys(pattern);
    if (found.length > 0) await redis.del(found);
  }
}

async function expectRedirectTarget(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const match = /^NEXT_REDIRECT (.+)$/.exec((error as Error).message);
    if (match?.[1]) return match[1];
    throw error;
  }
  throw new Error("Expected NEXT_REDIRECT to be thrown");
}

beforeAll(async () => {
  db           = await connectToTestDatabase();
  keys         = await LoginKeys.open();
  resources    = await TenantResources.open(db);
  tenant       = await openRbacTenant("sec2fa", randomUUID());
  passwordHash = await hashPassword(TEST_PASSWORD);
});

beforeEach(async () => {
  mocks.cookies.clear();
  mocks.redirect.mockClear();
  mocks.revalidatePath.mockClear();
  mocks.clientIp  = uniqueIp();
  mocks.host      = "platform.test";
  mocks.workspace = tenant.ws;
  await clearPlatformTables(db);
  await flushAuthSecurityRedisKeys();
  await keys.cleanup();
});

afterEach(async () => {
  await keys.cleanup();
});

afterAll(async () => {
  await flushAuthSecurityRedisKeys();
  await closeRbacTenant(tenant);
  await resources?.cleanup();
  await clearPlatformTables(db);
  await clearTenantTables(db);
  await resources?.close();
  await db.end();
  await closeAppRedis();
  await closeAppDatabase();
});

// ---------------------------------------------------------------------------
// 1. Backend CAPTCHA generation, vector glyphs & Redis security

describe("backend image CAPTCHA", () => {
  it("mixes upper, lower and digits while strictly excluding 0, O, i, L and J across 1,500 codes", () => {
    let sawUpper = false;
    let sawLower = false;
    let sawDigit = false;

    for (let i = 0; i < 1500; i += 1) {
      const code = generateCaptchaCode();
      expect(code).toHaveLength(6);
      expect(code).not.toMatch(/[0OiLJ]/);
      if (/[A-Z]/.test(code)) sawUpper = true;
      if (/[a-z]/.test(code)) sawLower = true;
      if (/[1-9]/.test(code)) sawDigit = true;
    }

    expect(sawUpper && sawLower && sawDigit).toBe(true);
  });

  it("renders randomized vector <path> SVG & PNG buffers with zero fontconfig <text> reliance", async () => {
    const svgA = renderCaptchaSvg("aB2cD9");
    const svgB = renderCaptchaSvg("aB2cD9");

    expect(svgA).toContain("<path ");
    expect(svgA).not.toContain("<text");
    expect(svgA).not.toBe(svgB);

    const png = await renderCaptchaImageBuffer("aB2cD9");
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.length).toBeGreaterThan(1_000);
  });

  it("enforces case-sensitivity, single-use, atomic concurrency race safety, scope & binding isolation, and refresh invalidation", async () => {
    const c1 = await createCaptchaChallenge("platform", { bindingId: "browser-1" });
    expect(c1.imageDataUrl.startsWith("data:image/png;base64,")).toBe(true);

    // Wrong case fails and consumes the single-use challenge immediately.
    const redis    = await getRedis();
    const rawEntry = await redis.get(`auth:captcha:challenge:platform:${c1.challengeId}`);
    expect(rawEntry).not.toBeNull();

    // Refreshing with previousToken invalidates the previous challenge right away.
    const c2 = await createCaptchaChallenge("platform", {
      previousToken: c1.challengeToken,
      bindingId: "browser-1",
    });
    expect(await redis.get(`auth:captcha:challenge:platform:${c1.challengeId}`)).toBeNull();

    const replayOld = await verifyAndConsumeCaptcha({
      scope: "platform",
      challengeToken: c1.challengeToken,
      answer: "Ab3dE7",
      bindingId: "browser-1",
    });
    expect(replayOld).toEqual({ valid: false, reason: "expired_or_used" });

    // Cross-scope token & mismatched browser binding fail before exposing stored hash state.
    const crossScope = await verifyAndConsumeCaptcha({
      scope: "tenant",
      challengeToken: c2.challengeToken,
      answer: "Ab3dE7",
      bindingId: "browser-1",
    });
    expect(crossScope).toEqual({ valid: false, reason: "invalid_token" });

    const wrongBind = await verifyAndConsumeCaptcha({
      scope: "platform",
      challengeToken: c2.challengeToken,
      answer: "Ab3dE7",
      bindingId: "attacker-browser",
    });
    expect(wrongBind).toEqual({ valid: false, reason: "invalid_token" });

    // Concurrent verification race against a deterministic challenge allows ONLY 1 winner.
    const cRace = await createCaptchaChallenge("platform", { bindingId: "browser-1" });
    // Plant a known code by overwriting the entry for a controlled single-use & race check.
    const crypto = await import("node:crypto");
    const env    = (await import("@/lib/env")).getEnv();
    const key    = Buffer.from(crypto.hkdfSync("sha256", env.tenantSecretsKey, "md-auth-captcha", "captcha-hmac-v1", 32));
    const hmac   = (v: string) => crypto.createHmac("sha256", key).update(v).digest("hex");
    await redis.set(
      `auth:captcha:challenge:platform:${cRace.challengeId}`,
      JSON.stringify({
        answerHash: hmac(`answer:platform:${cRace.challengeId}:aB3kM9`),
        bindingHash: hmac(`bind:platform:browser-1`),
      }),
      { EX: 300 },
    );

    const wrongCase = await verifyAndConsumeCaptcha({
      scope: "platform",
      challengeToken: cRace.challengeToken,
      answer: "ab3km9",
      bindingId: "browser-1",
    });
    expect(wrongCase).toEqual({ valid: false, reason: "mismatch" });
    // Consumed even on mismatch: second attempt cannot brute-force the same challenge.
    const secondTry = await verifyAndConsumeCaptcha({
      scope: "platform",
      challengeToken: cRace.challengeToken,
      answer: "aB3kM9",
      bindingId: "browser-1",
    });
    expect(secondTry).toEqual({ valid: false, reason: "expired_or_used" });

    // Now test concurrent race with valid answer.
    const cConcurrent = await createCaptchaChallenge("tenant", { bindingId: "b2" });
    await redis.set(
      `auth:captcha:challenge:tenant:${cConcurrent.challengeId}`,
      JSON.stringify({
        answerHash: hmac(`answer:tenant:${cConcurrent.challengeId}:xY7pQ2`),
        bindingHash: hmac(`bind:tenant:b2`),
      }),
      { EX: 300 },
    );
    const raceResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        verifyAndConsumeCaptcha({
          scope: "tenant",
          challengeToken: cConcurrent.challengeToken,
          answer: "xY7pQ2",
          bindingId: "b2",
        }),
      ),
    );
    expect(raceResults.filter((r) => r.valid)).toHaveLength(1);
    expect(raceResults.filter((r) => !r.valid && r.reason === "expired_or_used")).toHaveLength(9);
  });

  it("rate limits CAPTCHA generation endpoint bursts per IP without breaking normal refreshes", async () => {
    const ip = uniqueIp();
    for (let i = 0; i < 30; i += 1) {
      expect(await checkCaptchaGenerationRateLimit("platform", ip)).toBe(true);
    }
    expect(await checkCaptchaGenerationRateLimit("platform", ip)).toBe(false);
    // Tenant scope has an independent quota.
    expect(await checkCaptchaGenerationRateLimit("tenant", ip)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 2. Progressive 3-attempt IP Blocking

describe("progressive 3-attempt IP blocking", () => {
  it("enforces exact 3-attempt groups with 1m -> 2m -> 3m -> 4m progression and resets only on success", async () => {
    const ip = uniqueIp();
    let t  = 1_700_000_000_000;

    for (let minutes = 1; minutes <= 4; minutes += 1) {
      const f1 = await recordIpAuthFailure("platform", ip, t);
      expect(f1).toMatchObject({ blocked: false, attemptsLeft: 2, blockMinutes: 0 });
      expect(buildAttemptStatusMessage(f1, "Invalid credentials.").error).toContain("2 attempts left");

      const f2 = await recordIpAuthFailure("platform", ip, t + 1_000);
      expect(f2).toMatchObject({ blocked: false, attemptsLeft: 1, blockMinutes: 0 });
      expect(buildAttemptStatusMessage(f2, "Invalid credentials.").error).toContain("1 attempt left");

      const f3 = await recordIpAuthFailure("platform", ip, t + 2_000);
      expect(f3).toMatchObject({
        blocked: true,
        justBlocked: true,
        attemptsLeft: 0,
        blockLevel: minutes,
        blockMinutes: minutes,
        remainingSeconds: minutes * 60,
      });
      expect(buildAttemptStatusMessage(f3, "Invalid credentials.").error).toContain("3 attempts exhausted");

      const duringBlock = await getIpBlockStatus("platform", ip, t + 10_000);
      expect(duringBlock.blocked).toBe(true);
      expect(duringBlock.remainingSeconds).toBeGreaterThan(0);

      // Refreshing CAPTCHA never alters IP counters or lifts the block.
      await createCaptchaChallenge("platform", { bindingId: "refresh-test" });
      expect((await getIpBlockStatus("platform", ip, t + 10_000)).blocked).toBe(true);

      // Advance cleanly past this group's block window.
      t += minutes * 60_000 + 5_000;
      expect((await getIpBlockStatus("platform", ip, t)).blocked).toBe(false);
    }

    // Tenant scope remains completely isolated for the same IP while platform was blocked/escalated.
    expect((await getIpBlockStatus("tenant", ip, 1_700_000_003_000)).blocked).toBe(false);

    // Full success resets group & escalation counter back to 0.
    await resetIpAuthFailures("platform", ip);
    const freshFail = await recordIpAuthFailure("platform", ip, t + 10_000);
    expect(freshFail).toMatchObject({ blocked: false, attemptsLeft: 2, blockLevel: 0 });
  });

  it("prevents concurrent bursts from exceeding remaining attempts via Redis in-flight leases", async () => {
    const ip = uniqueIp();
    await recordIpAuthFailure("tenant", ip); // 2 left

    const leases = await Promise.all(Array.from({ length: 6 }, () => acquireIpAuthAttempt("tenant", ip)));
    const granted = leases.filter((l) => l.allowed);
    const denied  = leases.filter((l) => !l.allowed);
    expect(granted).toHaveLength(2);
    expect(denied).toHaveLength(4);

    for (const item of granted) {
      if (item.allowed) await releaseIpAuthSlot("tenant", ip, item.leaseToken);
    }
    const postRelease = await acquireIpAuthAttempt("tenant", ip);
    expect(postRelease.allowed).toBe(true);
    if (postRelease.allowed) await releaseIpAuthSlot("tenant", ip, postRelease.leaseToken);
  });
});

// ---------------------------------------------------------------------------
// 3. TOTP Core, Encryption AAD, 2FA Lifecycle & Login Flows

describe("TOTP 2FA core, login verification & RBAC management", () => {
  it("computes RFC 6238 codes, handles drift window +/-1, prevents replay, and isolates AES-GCM AAD", () => {
    const secret = generateTotpSecret();
    const nowMs  = 1_760_000_010_000;
    const step   = getTotpStep(nowMs);
    const otp    = computeTotpCodeForStep(secret, step);
    const prev   = computeTotpCodeForStep(secret, step - 1);

    expect(otp).toMatch(/^\d{6}$/);
    expect(verifyTotpCode(secret, otp, { nowMs })).toEqual({ valid: true, step });
    expect(verifyTotpCode(secret, otp, { lastUsedStep: step, nowMs })).toEqual({ valid: false, reason: "replayed" });
    expect(verifyTotpCode(secret, prev, { lastUsedStep: step, nowMs })).toEqual({ valid: false, reason: "replayed" });
    expect(verifyTotpCode(secret, "abcdef", { nowMs })).toEqual({ valid: false, reason: "invalid_format" });

    const enc = encryptTenantTotpSecret(secret, "tenant-a", "user-1", "active");
    expect(decryptTenantTotpSecret(enc, "tenant-a", "user-1", "active")).toBe(secret);
    expect(() => decryptTenantTotpSecret(enc, "tenant-a", "user-1", "pending")).toThrow();
    expect(() => decryptTenantTotpSecret(enc, "tenant-a", "user-2", "active")).toThrow();
    expect(() => decryptTenantTotpSecret(enc, "tenant-b", "user-1", "active")).toThrow();
  });

  it("keeps Platform Owner pending setup separate until verified, enforces 2FA at login, shares IP budget, and allows 2FA Logout cancellation", async () => {
    const roleId  = await masterPlatformRoleId(db);
    const ownerId = await insertOwner(db, {
      username: "twofa-owner",
      passwordHash,
      roleId,
    });
    await getControlDb().platformOwner.update({
      where: { id: ownerId },
      data: { email: "twofa-owner@example.com", isPrimary: true },
    });

    // Pending setup MUST keep twoFactorEnabled false until valid OTP confirms.
    const setup = await beginPlatformOwnerTwoFactorSetup({
      ownerId,
      accountLabel: "twofa-owner@example.com",
    });
    expect(setup.qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(await getPlatformOwnerTwoFactorStatus(ownerId)).toMatchObject({ enabled: false, hasPendingSetup: true });

    const badConfirm = await confirmAndEnablePlatformOwnerTwoFactor({ ownerId, otpCode: "000000" });
    expect(badConfirm.ok).toBe(false);
    expect((await getPlatformOwnerTwoFactorStatus(ownerId))?.enabled).toBe(false);

    const step     = getTotpStep();
    const setupOtp = computeTotpCodeForStep(setup.manualKey, step);
    expect(await confirmAndEnablePlatformOwnerTwoFactor({ ownerId, otpCode: setupOtp })).toEqual({ ok: true });
    expect(await getPlatformOwnerTwoFactorStatus(ownerId)).toMatchObject({ enabled: true, hasPendingSetup: false });

    // Seed 2 credential failures before entering correct password + 2FA handoff.
    const ip = uniqueIp();
    mocks.clientIp = ip;
    const wrongCred = await authenticatePlatformOwner({ username: "twofa-owner", password: "WrongPassword!1" }, ip);
    expect(wrongCred).toMatchObject({ ok: false, reason: "invalid_credentials", remainingAttempts: 2 });
    const wrongCred2 = await authenticatePlatformOwner({ username: "twofa-owner", password: "WrongPassword!1" }, ip);
    expect(wrongCred2).toMatchObject({ ok: false, reason: "invalid_credentials", remainingAttempts: 1 });

    // Valid password returns pending-2FA handoff WITHOUT issuing session OR resetting prior failures!
    const handoff = await authenticatePlatformOwner({ username: "twofa-owner@example.com", password: TEST_PASSWORD }, ip);
    expect(handoff).toMatchObject({ ok: true, requiresTwoFactor: true, ownerId });
    expect(await listSessions(db)).toHaveLength(0);
    expect((await getIpBlockStatus("platform", ip)).attemptsLeft).toBe(1);

    // Create pending 2FA challenge as loginAction does, then submit ONE wrong OTP -> 3rd failure triggers 1m block!
    await createPending2faChallenge({
      scope: "platform",
      ownerId,
      passwordHashSnapshot: passwordHash,
      createdAtMs: Date.now(),
    });
    expect(mocks.cookies.has(PLATFORM_PENDING_2FA_COOKIE)).toBe(true);

    const fdWrong = new FormData();
    fdWrong.set("otp", computeTotpCodeForStep(setup.manualKey, step + 5));
    const otpFail = await verifyPlatformTwoFactorAction({}, fdWrong);
    expect(otpFail.blocked).toBe(true);
    expect(otpFail.remainingAttempts).toBe(0);
    expect(otpFail.error).toContain("3 attempts exhausted");
    expect(await listSessions(db)).toHaveLength(0);

    // Clear IP block via reset helper (simulating waiting out block) and verify OTP completion at NEXT time step.
    await resetIpAuthFailures("platform", ip);
    const nextOtp = computeTotpCodeForStep(setup.manualKey, step + 1);
    const fdGood  = new FormData();
    fdGood.set("otp", nextOtp);
    const target = await expectRedirectTarget(() => verifyPlatformTwoFactorAction({}, fdGood));
    expect(target).toBe("/platform/dashboard");

    // Full session issued, pending challenge purged, IP tracking cleared.
    const sessionToken = mocks.cookies.get(SESSION_COOKIE_NAME);
    expect(sessionToken).toBeTruthy();
    expect(await validateSession(sessionToken!)).toMatchObject({ owner: { id: ownerId } });
    expect(await readPending2faChallenge<PlatformPending2faState>("platform")).toBeNull();
    expect((await getIpBlockStatus("platform", ip)).attemptsLeft).toBe(3);

    // Verify Logout action on `/platform/login/2fa` cleans up pending state without logging in.
    await createPending2faChallenge({
      scope: "platform",
      ownerId,
      passwordHashSnapshot: passwordHash,
      createdAtMs: Date.now(),
    });
    const logoutTarget = await expectRedirectTarget(() => logoutPendingPlatformTwoFactorAction());
    expect(logoutTarget).toBe("/platform/login");
    expect(await readPending2faChallenge<PlatformPending2faState>("platform")).toBeNull();

    // Next OTP replay in the same time step is rejected.
    const replayOwner = await verifyPlatformOwnerLoginTotp({ ownerId, otpCode: nextOtp });
    expect(replayOwner).toEqual({ ok: false, reason: "replayed" });

    // Verify cancel & disable cleanup.
    await beginPlatformOwnerTwoFactorSetup({ ownerId, accountLabel: "twofa-owner" });
    await cancelPlatformOwnerTwoFactorSetup(ownerId);
    expect((await getPlatformOwnerTwoFactorStatus(ownerId))?.hasPendingSetup).toBe(false);
    await disablePlatformOwnerTwoFactor(ownerId);
    expect((await getPlatformOwnerTwoFactorStatus(ownerId))?.enabled).toBe(false);
  });

  it("enforces independent 2FA for Tenant Staff and Customers via /login/2fa without leaking sessions", async () => {
    // 1. Provision Staff 2FA on tenant DB admin user with deterministic email & password.
    const adminEmail = "staff-admin@example.com";
    await tenant.ws.db.user.update({
      where: { id: tenant.adminId },
      data: { email: adminEmail, passwordHash },
    });

    const staffSetup = await beginTenantUserTwoFactorSetup({
      tenantDb: tenant.ws.db,
      tenantId: tenant.tenant.id,
      userId: tenant.adminId,
      accountLabel: adminEmail,
      issuer: tenant.tenant.name,
    });
    const step     = getTotpStep();
    const staffOtp = computeTotpCodeForStep(staffSetup.manualKey, step);
    expect(
      await confirmAndEnableTenantUserTwoFactor({
        tenantDb: tenant.ws.db,
        tenantId: tenant.tenant.id,
        userId: tenant.adminId,
        otpCode: staffOtp,
      }),
    ).toEqual({ ok: true });
    expect(await getTenantUserTwoFactorStatus(tenant.ws.db, tenant.adminId)).toMatchObject({ enabled: true });

    // Password-only workspace auth for staff with 2FA enabled yields handoff, not token.
    const staffIp     = uniqueIp();
    const staffLogin  = await authenticateWorkspaceUser(
      tenant.ws,
      { identifier: adminEmail, password: TEST_PASSWORD },
      staffIp,
    );
    expect(staffLogin).toMatchObject({
      ok: true,
      requiresTwoFactor: true,
      destination: "tenant",
      userId: tenant.adminId,
    });

    if (staffLogin.ok && staffLogin.requiresTwoFactor) {
      await createPending2faChallenge({
        scope: "tenant",
        tenantId: staffLogin.tenantId,
        userId: staffLogin.userId,
        area: "tenant",
        passwordHashSnapshot: staffLogin.passwordHashSnapshot,
        createdAtMs: Date.now(),
      });
    }

    mocks.clientIp = staffIp;
    const fdStaff = new FormData();
    fdStaff.set("otp", computeTotpCodeForStep(staffSetup.manualKey, step + 1));
    expect(await expectRedirectTarget(() => verifyWorkspaceTwoFactorAction({}, fdStaff))).toBe("/tenant/dashboard");
    expect(mocks.cookies.has(WORKSPACE_COOKIES.tenant.name)).toBe(true);
    expect(await readPending2faChallenge<WorkspacePending2faState>("tenant")).toBeNull();

    // 2. Customer 2FA remains completely independent from Staff (2FA off customer logs right in; 2FA on customer hits /login/2fa).
    const customer      = await approvedCustomer(tenant, `Sec Customer ${letters()}`);
    const customerEmail = "sec-customer@example.com";
    await tenant.ws.db.user.update({
      where: { id: customer.userId },
      data: { passwordHash, email: customerEmail },
    });

    const no2faLogin = await authenticateWorkspaceUser(
      tenant.ws,
      { identifier: customerEmail, password: TEST_PASSWORD },
      uniqueIp(),
    );
    expect(no2faLogin).toMatchObject({ ok: true, requiresTwoFactor: false, destination: "customer" });

    // Enable 2FA on Customer.
    const custSetup = await beginTenantUserTwoFactorSetup({
      tenantDb: tenant.ws.db,
      tenantId: tenant.tenant.id,
      userId: customer.userId,
      accountLabel: customerEmail,
      issuer: tenant.tenant.name,
    });
    const custOtp = computeTotpCodeForStep(custSetup.manualKey, step);
    expect(
      await confirmAndEnableTenantUserTwoFactor({
        tenantDb: tenant.ws.db,
        tenantId: tenant.tenant.id,
        userId: customer.userId,
        otpCode: custOtp,
      }),
    ).toEqual({ ok: true });

    const custIp = uniqueIp();
    const custHandoff = await authenticateWorkspaceUser(
      tenant.ws,
      { identifier: customerEmail, password: TEST_PASSWORD },
      custIp,
    );
    expect(custHandoff).toMatchObject({
      ok: true,
      requiresTwoFactor: true,
      destination: "customer",
      userId: customer.userId,
    });

    // Test Logout on /login/2fa purges workspace pending challenge cleanly.
    if (custHandoff.ok && custHandoff.requiresTwoFactor) {
      await createPending2faChallenge({
        scope: "tenant",
        tenantId: custHandoff.tenantId,
        userId: custHandoff.userId,
        area: "customer",
        passwordHashSnapshot: custHandoff.passwordHashSnapshot,
        createdAtMs: Date.now(),
      });
    }
    expect(mocks.cookies.has(WORKSPACE_PENDING_2FA_COOKIE)).toBe(true);
    expect(await expectRedirectTarget(() => logoutPendingWorkspaceTwoFactorAction())).toBe("/login");
    expect(await readPending2faChallenge<WorkspacePending2faState>("tenant")).toBeNull();

    // Replay check on login TOTP verifier + cleanup.
    await verifyTenantUserLoginTotp({
      tenantDb: tenant.ws.db,
      tenantId: tenant.tenant.id,
      userId: customer.userId,
      otpCode: computeTotpCodeForStep(custSetup.manualKey, step + 1),
    });
    const replay = await verifyTenantUserLoginTotp({
      tenantDb: tenant.ws.db,
      tenantId: tenant.tenant.id,
      userId: customer.userId,
      otpCode: computeTotpCodeForStep(custSetup.manualKey, step + 1),
    });
    expect(replay).toEqual({ ok: false, reason: "replayed" });

    await cancelTenantUserTwoFactorSetup(tenant.ws.db, customer.userId);
    await disableTenantUserTwoFactor(tenant.ws.db, customer.userId);
    await disableTenantUserTwoFactor(tenant.ws.db, tenant.adminId);
  });

  it("enforces self-service vs RBAC gates on Platform Owner 2FA actions and Master Tenant Reset 2FA", async () => {
    const masterRole  = await masterPlatformRoleId(db);
    const noUsersRole = await insertPlatformRole(db, {
      name: `NoUsers_${suffix()}`,
      permissionKeys: ["platform.tenants.view"],
    });

    const primaryId = await insertOwner(db, {
      username: "primary-sec",
      passwordHash,
      roleId: masterRole,
    });
    await getControlDb().platformOwner.update({
      where: { id: primaryId },
      data: { email: "primary-sec@example.com", isPrimary: true },
    });
    const subId = await insertOwner(db, {
      username: "sub-sec",
      passwordHash,
      roleId: noUsersRole,
    });
    await getControlDb().platformOwner.update({
      where: { id: subId },
      data: { email: "sub-sec@example.com", createdById: primaryId },
    });

    // Primary owner manages THEIR OWN 2FA via self-service settings actions.
    const primaryToken = (await createSession(primaryId, passwordHash)) ?? "";
    expect(primaryToken).toBeTruthy();
    mocks.cookies.set(SESSION_COOKIE_NAME, primaryToken);

    const selfStart = await startSelfPlatformTwoFactorAction();
    expect(selfStart.ok).toBe(true);
    if (selfStart.ok) {
      const otp = computeTotpCodeForStep(selfStart.setup.manualKey, getTotpStep());
      expect(await confirmSelfPlatformTwoFactorAction(otp)).toEqual({ ok: true });
      expect((await getPlatformOwnerTwoFactorStatus(primaryId))?.enabled).toBe(true);
      expect(await disableSelfPlatformTwoFactorAction()).toEqual({ ok: true });
      expect((await getPlatformOwnerTwoFactorStatus(primaryId))?.enabled).toBe(false);
    }
    await cancelSelfPlatformTwoFactorAction();

    // Unprivileged owner is blocked from editing another owner's 2FA AND from resetting Master Tenant 2FA.
    const subToken = (await createSession(subId, passwordHash)) ?? "";
    expect(subToken).toBeTruthy();
    mocks.cookies.set(SESSION_COOKIE_NAME, subToken);

    const deniedTarget2fa = await startPlatformOwnerTwoFactorAction(primaryId);
    expect(deniedTarget2fa.ok).toBe(false);

    const deniedTenantReset = await resetTenantMasterTwoFactorAction(tenant.tenant.id);
    expect(deniedTenantReset).toEqual({
      ok: false,
      error: expect.stringMatching(/permission|denied/i),
    });

    // Primary owner cannot mutate their own 2FA via /users/[id]/edit (self-protection rule preserves self-service boundary),
    // CAN manage a manageable Sub-Owner, and CAN reset Master Tenant 2FA.
    mocks.cookies.set(SESSION_COOKIE_NAME, primaryToken);
    const selfEditRefused = await startPlatformOwnerTwoFactorAction(primaryId);
    expect(selfEditRefused.ok).toBe(false);

    const manageSubStart = await startPlatformOwnerTwoFactorAction(subId);
    expect(manageSubStart.ok).toBe(true);
    expect(await disablePlatformOwnerTwoFactorAction(subId)).toEqual({ ok: true });

    await beginTenantUserTwoFactorSetup({
      tenantDb: tenant.ws.db,
      tenantId: tenant.tenant.id,
      userId: tenant.adminId,
      accountLabel: tenant.tenant.adminUsername,
      issuer: tenant.tenant.name,
    });
    expect(await resetTenantMasterTwoFactorAction(tenant.tenant.id)).toMatchObject({ ok: true });
    expect((await getTenantUserTwoFactorStatus(tenant.ws.db, tenant.adminId))?.enabled).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. Platform Owner Update Password/Phone Validation & Safe Domain URLs

describe("Platform Owner Edit service rules & safe tenant domain links", () => {
  it("preserves existing password when blank on Edit, updates when provided, and assigns phone error to fieldErrors.phone", async () => {
    const masterRole = await masterPlatformRoleId(db);
    const subRole    = await insertPlatformRole(db, {
      name: `EditSub_${suffix()}`,
      permissionKeys: ["platform.tenants.view"],
    });
    const adminId = await insertOwner(db, {
      username: "edit-admin",
      passwordHash,
      roleId: masterRole,
    });
    await getControlDb().platformOwner.update({
      where: { id: adminId },
      data: { email: "edit-admin@example.com", isPrimary: true },
    });
    const targetId = await insertOwner(db, {
      username: "edit-target",
      passwordHash,
      roleId: subRole,
    });
    await getControlDb().platformOwner.update({
      where: { id: targetId },
      data: { email: "edit-target@example.com", phone: "9876543210", createdById: adminId },
    });

    const actor = await platformActorOf(adminId);

    // Invalid phone reports under `fieldErrors.phone` (not `fullName`).
    const badPhone = await updateSubUser(actor, targetId, {
      fullName: "Updated Name",
      email: "edit-target@example.com",
      phone: "123",
      roleId: subRole,
      password: "",
      confirmPassword: "",
    });
    expect(badPhone).toMatchObject({
      ok: false,
      reason: "validation",
      fieldErrors: { phone: expect.any(String) },
    });

    // Empty password pair preserves existing hash in DB.
    const keepPass = await updateSubUser(actor, targetId, {
      fullName: "Updated Owner Name",
      email: "updated-target@example.com",
      phone: "9123456780",
      roleId: subRole,
      password: "",
      confirmPassword: "",
    });
    expect(keepPass).toMatchObject({ ok: true, userId: targetId });
    const rowAfterKeep = await getControlDb().platformOwner.findUniqueOrThrow({
      where: { id: targetId },
      select: { fullName: true, email: true, phone: true, passwordHash: true },
    });
    expect(rowAfterKeep).toMatchObject({
      fullName: "Updated Owner Name",
      email: "updated-target@example.com",
      phone: "9123456780",
      passwordHash,
    });

    // Entering a new matching strong password rotates passwordHash safely (hashed with Argon2id).
    const newPass = `Rotated!${randomBytes(8).toString("base64url")}9Z`;
    const updatePass = await updateSubUser(actor, targetId, {
      fullName: "Updated Owner Name",
      email: "updated-target@example.com",
      phone: "9123456780",
      roleId: subRole,
      password: newPass,
      confirmPassword: newPass,
    });
    expect(updatePass).toMatchObject({ ok: true, userId: targetId });
    const rowAfterPass = await getControlDb().platformOwner.findUniqueOrThrow({
      where: { id: targetId },
      select: { passwordHash: true },
    });
    expect(rowAfterPass.passwordHash).not.toBe(passwordHash);
    expect(await verifyPassword(rowAfterPass.passwordHash, newPass)).toBe(true);
  });

  it("normalizes safe tenant website URLs and blocks unsafe schemes or malformed domains", () => {
    const req = { host: "127.0.0.1:3000", forwardedProto: "http" };
    expect(safeTenantWebsiteUrl("acme.localhost", req)).toBe("http://acme.localhost:3000/");
    expect(safeTenantWebsiteUrl("music.example.com", { host: "admin.example.com", forwardedProto: "https" })).toBe(
      "https://music.example.com/",
    );
    expect(safeTenantWebsiteUrl("https://portal.example.com", req)).toBe("https://portal.example.com");

    expect(safeTenantWebsiteUrl("javascript:alert(1)", req)).toBeNull();
    expect(safeTenantWebsiteUrl("data:text/html,<script>alert(1)</script>", req)).toBeNull();
    expect(safeTenantWebsiteUrl("vbscript:msgbox(1)", req)).toBeNull();
    expect(safeTenantWebsiteUrl("//evil.example.com", req)).toBeNull();
    expect(safeTenantWebsiteUrl("https://user:pass@evil.example.com", req)).toBeNull();
    expect(safeTenantWebsiteUrl("bad domain/path?x=1", req)).toBeNull();
    expect(safeTenantWebsiteUrl("", req)).toBeNull();
  });
});
