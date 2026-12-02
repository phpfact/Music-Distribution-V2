import "server-only";
import { getControlDb, type ControlDb } from "../db/control";
import type { TenantDb } from "../db/tenant";
import { createSecret, readSecret } from "../secrets/store";
import {
  buildOtpAuthUri,
  decryptTenantTotpSecret,
  encryptTenantTotpSecret,
  generateTotpSecret,
  PENDING_TOTP_TTL_MS,
  renderTotpQrDataUrl,
  verifyTotpCode,
} from "./totp";

export type TwoFactorStatusView = {
  enabled: boolean;
  enabledAt: string | null;
  hasPendingSetup: boolean;
};

export type TwoFactorSetupChallenge = {
  qrDataUrl: string;
  manualKey: string;
  expiresAtIso: string;
};

export type TwoFactorConfirmResult =
  | { ok: true }
  | {
      ok: false;
      reason: "no_pending_setup" | "expired" | "invalid_format" | "mismatch" | "replayed";
      error: string;
    };

export type TwoFactorLoginVerifyResult =
  | { ok: true }
  | { ok: false; reason: "not_enabled" | "invalid_format" | "mismatch" | "replayed" };

const PLATFORM_ISSUER = "MusicDistribution Platform";

/**
 * Description: Fetch safe non-secret 2FA status fields for a Platform Owner account.
 * Input: Platform Owner ID and optional ControlDb client.
 * Output: TwoFactorStatusView (never secrets) or null if owner does not exist.
 * Use case: Platform Owner Edit Page and Settings Security Page.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function getPlatformOwnerTwoFactorStatus(
  ownerId: string,
  db: ControlDb = getControlDb(),
): Promise<TwoFactorStatusView | null> {
  const row = await db.platformOwner.findUnique({
    where: { id: ownerId },
    select: {
      twoFactorEnabled: true,
      twoFactorEnabledAt: true,
      twoFactorPendingSecretId: true,
      twoFactorPendingExpiresAt: true,
    },
  });
  if (!row) return null;

  const now = Date.now();
  const hasPendingSetup = Boolean(
    row.twoFactorPendingSecretId &&
      row.twoFactorPendingExpiresAt &&
      row.twoFactorPendingExpiresAt.getTime() > now,
  );

  return {
    enabled: row.twoFactorEnabled,
    enabledAt: row.twoFactorEnabledAt ? row.twoFactorEnabledAt.toISOString() : null,
    hasPendingSetup,
  };
}

/**
 * Description: Generate an encrypted pending TOTP setup secret and QR code for a Platform Owner without activating 2FA yet.
 * Input: Target owner ID, account label (email/username), and optional ControlDb client.
 * Output: QR data URL, temporary setup key (hidden once setup finishes), and expiry timestamp.
 * Use case: Step 1-4 of Platform Owner 2FA enrollment.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function beginPlatformOwnerTwoFactorSetup(input: {
  ownerId: string;
  accountLabel: string;
  db?: ControlDb;
}): Promise<TwoFactorSetupChallenge> {
  const db        = input.db ?? getControlDb();
  const secret    = generateTotpSecret();
  const expiresAt = new Date(Date.now() + PENDING_TOTP_TTL_MS);
  const uri       = buildOtpAuthUri({
    issuer: PLATFORM_ISSUER,
    accountLabel: input.accountLabel,
    secret,
  });
  const qrDataUrl = await renderTotpQrDataUrl(uri);

  await db.$transaction(async (tx) => {
    const existing = await tx.platformOwner.findUnique({
      where: { id: input.ownerId },
      select: { twoFactorPendingSecretId: true },
    });
    if (!existing) {
      throw new Error("Platform Owner not found");
    }

    const pendingSecretId = await createSecret(tx, "platform_owner_totp_pending", secret);
    await tx.platformOwner.update({
      where: { id: input.ownerId },
      data: {
        twoFactorPendingSecretId: pendingSecretId,
        twoFactorPendingExpiresAt: expiresAt,
      },
    });

    if (existing.twoFactorPendingSecretId) {
      await tx.secret.deleteMany({
        where: { id: existing.twoFactorPendingSecretId, purpose: "platform_owner_totp_pending" },
      });
    }
  });

  return {
    qrDataUrl,
    manualKey: secret,
    expiresAtIso: expiresAt.toISOString(),
  };
}

/**
 * Description: Clear an incomplete pending TOTP setup for a Platform Owner without altering active 2FA state.
 * Input: Platform Owner ID and optional ControlDb client.
 * Output: None.
 * Use case: Canceling in-progress QR setup cleanly.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function cancelPlatformOwnerTwoFactorSetup(
  ownerId: string,
  db: ControlDb = getControlDb(),
): Promise<void> {
  await db.$transaction(async (tx) => {
    const existing = await tx.platformOwner.findUnique({
      where: { id: ownerId },
      select: { twoFactorPendingSecretId: true },
    });
    if (!existing) return;

    await tx.platformOwner.update({
      where: { id: ownerId },
      data: {
        twoFactorPendingSecretId: null,
        twoFactorPendingExpiresAt: null,
      },
    });

    if (existing.twoFactorPendingSecretId) {
      await tx.secret.deleteMany({
        where: { id: existing.twoFactorPendingSecretId, purpose: "platform_owner_totp_pending" },
      });
    }
  });
}

/**
 * Description: Verify the setup OTP against the Platform Owner's pending secret and activate 2FA atomically.
 * Input: Platform Owner ID, 6-digit OTP code, and optional ControlDb client.
 * Output: Success or descriptive validation failure; promotes pending secret to active only when valid.
 * Use case: Completing Platform Owner 2FA setup.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function confirmAndEnablePlatformOwnerTwoFactor(input: {
  ownerId: string;
  otpCode: string;
  db?: ControlDb;
}): Promise<TwoFactorConfirmResult> {
  const db = input.db ?? getControlDb();
  if (!/^\d{6}$/.test(input.otpCode.trim())) {
    return { ok: false, reason: "invalid_format", error: "Enter a valid 6-digit verification code." };
  }

  const owner = await db.platformOwner.findUnique({
    where: { id: input.ownerId },
    select: {
      twoFactorSecretId: true,
      twoFactorPendingSecretId: true,
      twoFactorPendingExpiresAt: true,
      twoFactorLastStep: true,
    },
  });

  if (!owner?.twoFactorPendingSecretId || !owner.twoFactorPendingExpiresAt) {
    return {
      ok: false,
      reason: "no_pending_setup",
      error: "No active 2FA setup found. Start setup again to scan a fresh QR code.",
    };
  }

  if (owner.twoFactorPendingExpiresAt.getTime() <= Date.now()) {
    await cancelPlatformOwnerTwoFactorSetup(input.ownerId, db);
    return {
      ok: false,
      reason: "expired",
      error: "Setup QR code expired. Generate a new QR code and verify within 15 minutes.",
    };
  }

  const pendingSecret = await readSecret(owner.twoFactorPendingSecretId, "platform_owner_totp_pending", db);
  const check = verifyTotpCode(pendingSecret, input.otpCode, { lastUsedStep: owner.twoFactorLastStep });
  if (!check.valid) {
    return {
      ok: false,
      reason: check.reason === "replayed" ? "replayed" : check.reason === "invalid_format" ? "invalid_format" : "mismatch",
      error:
        check.reason === "replayed"
          ? "This verification code was already used. Wait for the next 30-second code."
          : "Invalid verification code. Check your authenticator app and try again.",
    };
  }

  const expectedPendingId = owner.twoFactorPendingSecretId;
  const activated = await db.$transaction(async (tx) => {
    const activeSecretId = await createSecret(tx, "platform_owner_totp_active", pendingSecret);
    const updated = await tx.platformOwner.updateMany({
      where: {
        id: input.ownerId,
        twoFactorPendingSecretId: expectedPendingId,
      },
      data: {
        twoFactorEnabled: true,
        twoFactorSecretId: activeSecretId,
        twoFactorEnabledAt: new Date(),
        twoFactorPendingSecretId: null,
        twoFactorPendingExpiresAt: null,
        twoFactorLastStep: check.step,
      },
    });

    if (updated.count === 0) {
      await tx.secret.deleteMany({ where: { id: activeSecretId } });
      return false;
    }

    const cleanupIds = [expectedPendingId, owner.twoFactorSecretId].filter(
      (id): id is string => Boolean(id),
    );
    if (cleanupIds.length > 0) {
      await tx.secret.deleteMany({ where: { id: { in: cleanupIds } } });
    }
    return true;
  });

  if (!activated) {
    return {
      ok: false,
      reason: "no_pending_setup",
      error: "2FA setup state changed before verification finished. Please try again.",
    };
  }

  return { ok: true };
}

/**
 * Description: Disable 2FA for a Platform Owner and delete all stored active and pending TOTP secrets.
 * Input: Platform Owner ID and optional ControlDb client.
 * Output: None.
 * Use case: Disabling 2FA from Settings Security or authorized Admin Edit Page.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function disablePlatformOwnerTwoFactor(
  ownerId: string,
  db: ControlDb = getControlDb(),
): Promise<void> {
  await db.$transaction(async (tx) => {
    const existing = await tx.platformOwner.findUnique({
      where: { id: ownerId },
      select: { twoFactorSecretId: true, twoFactorPendingSecretId: true },
    });
    if (!existing) return;

    await tx.platformOwner.update({
      where: { id: ownerId },
      data: {
        twoFactorEnabled: false,
        twoFactorSecretId: null,
        twoFactorPendingSecretId: null,
        twoFactorPendingExpiresAt: null,
        twoFactorEnabledAt: null,
        twoFactorLastStep: null,
      },
    });

    const ids = [existing.twoFactorSecretId, existing.twoFactorPendingSecretId].filter(
      (id): id is string => Boolean(id),
    );
    if (ids.length > 0) {
      await tx.secret.deleteMany({ where: { id: { in: ids } } });
    }
  });
}

/**
 * Description: Verify a Platform Owner's login OTP and atomically consume the TOTP time step to prevent replay.
 * Input: Owner ID, 6-digit OTP code, and optional ControlDb client.
 * Output: TwoFactorLoginVerifyResult.
 * Use case: Platform Owner 2FA login verification step.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function verifyPlatformOwnerLoginTotp(input: {
  ownerId: string;
  otpCode: string;
  db?: ControlDb;
}): Promise<TwoFactorLoginVerifyResult> {
  const db    = input.db ?? getControlDb();
  const owner = await db.platformOwner.findUnique({
    where: { id: input.ownerId },
    select: {
      twoFactorEnabled: true,
      twoFactorSecretId: true,
      twoFactorLastStep: true,
    },
  });

  if (!owner?.twoFactorEnabled || !owner.twoFactorSecretId) {
    return { ok: false, reason: "not_enabled" };
  }

  const secret = await readSecret(owner.twoFactorSecretId, "platform_owner_totp_active", db);
  const check  = verifyTotpCode(secret, input.otpCode, { lastUsedStep: owner.twoFactorLastStep });
  if (!check.valid) {
    return { ok: false, reason: check.reason };
  }

  const claimed = await db.platformOwner.updateMany({
    where: {
      id: input.ownerId,
      twoFactorEnabled: true,
      OR: [{ twoFactorLastStep: null }, { twoFactorLastStep: { lt: check.step } }],
    },
    data: { twoFactorLastStep: check.step },
  });

  return claimed.count === 1 ? { ok: true } : { ok: false, reason: "replayed" };
}

/**
 * Description: Fetch non-secret 2FA status fields for a Tenant user (Staff or Customer).
 * Input: TenantDb client and user ID.
 * Output: TwoFactorStatusView or null if user does not exist.
 * Use case: Tenant/Customer Security Settings and Staff Edit pages.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function getTenantUserTwoFactorStatus(
  tenantDb: TenantDb,
  userId: string,
): Promise<TwoFactorStatusView | null> {
  const row = await tenantDb.user.findUnique({
    where: { id: userId },
    select: {
      twoFactorEnabled: true,
      twoFactorEnabledAt: true,
      twoFactorPendingSecretEnc: true,
      twoFactorPendingExpiresAt: true,
    },
  });
  if (!row) return null;

  const hasPendingSetup = Boolean(
    row.twoFactorPendingSecretEnc &&
      row.twoFactorPendingExpiresAt &&
      row.twoFactorPendingExpiresAt.getTime() > Date.now(),
  );

  return {
    enabled: row.twoFactorEnabled,
    enabledAt: row.twoFactorEnabledAt ? row.twoFactorEnabledAt.toISOString() : null,
    hasPendingSetup,
  };
}

/**
 * Description: Generate an AES-256-GCM encrypted pending TOTP secret and QR code for a Tenant user without enabling 2FA yet.
 * Input: TenantDb client, tenant ID, user ID, account label, and issuer display name.
 * Output: QR image data URL, temporary setup key, and expiry ISO timestamp.
 * Use case: Starting 2FA enrollment in Tenant or Customer Security settings.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function beginTenantUserTwoFactorSetup(input: {
  tenantDb: TenantDb;
  tenantId: string;
  userId: string;
  accountLabel: string;
  issuer: string;
}): Promise<TwoFactorSetupChallenge> {
  const secret     = generateTotpSecret();
  const encrypted  = encryptTenantTotpSecret(secret, input.tenantId, input.userId, "pending");
  const expiresAt  = new Date(Date.now() + PENDING_TOTP_TTL_MS);
  const uri        = buildOtpAuthUri({
    issuer: input.issuer,
    accountLabel: input.accountLabel,
    secret,
  });
  const qrDataUrl = await renderTotpQrDataUrl(uri);

  await input.tenantDb.user.update({
    where: { id: input.userId },
    data: {
      twoFactorPendingSecretEnc: encrypted,
      twoFactorPendingExpiresAt: expiresAt,
    },
  });

  return {
    qrDataUrl,
    manualKey: secret,
    expiresAtIso: expiresAt.toISOString(),
  };
}

/**
 * Description: Discard a Tenant user's pending 2FA setup secret without affecting active 2FA state.
 * Input: TenantDb client and user ID.
 * Output: None.
 * Use case: Canceling in-progress QR setup.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function cancelTenantUserTwoFactorSetup(
  tenantDb: TenantDb,
  userId: string,
): Promise<void> {
  await tenantDb.user.updateMany({
    where: { id: userId },
    data: {
      twoFactorPendingSecretEnc: null,
      twoFactorPendingExpiresAt: null,
    },
  });
}

/**
 * Description: Verify setup OTP for a Tenant user and promote the pending TOTP secret to encrypted active storage.
 * Input: TenantDb client, tenant ID, user ID, and 6-digit OTP code.
 * Output: TwoFactorConfirmResult.
 * Use case: Completing Tenant/Customer 2FA activation after scanning QR.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function confirmAndEnableTenantUserTwoFactor(input: {
  tenantDb: TenantDb;
  tenantId: string;
  userId: string;
  otpCode: string;
}): Promise<TwoFactorConfirmResult> {
  if (!/^\d{6}$/.test(input.otpCode.trim())) {
    return { ok: false, reason: "invalid_format", error: "Enter a valid 6-digit verification code." };
  }

  const user = await input.tenantDb.user.findUnique({
    where: { id: input.userId },
    select: {
      twoFactorPendingSecretEnc: true,
      twoFactorPendingExpiresAt: true,
      twoFactorLastStep: true,
    },
  });

  if (!user?.twoFactorPendingSecretEnc || !user.twoFactorPendingExpiresAt) {
    return {
      ok: false,
      reason: "no_pending_setup",
      error: "No active 2FA setup found. Start setup again to scan a fresh QR code.",
    };
  }

  if (user.twoFactorPendingExpiresAt.getTime() <= Date.now()) {
    await cancelTenantUserTwoFactorSetup(input.tenantDb, input.userId);
    return {
      ok: false,
      reason: "expired",
      error: "Setup QR code expired. Generate a new QR code and verify within 15 minutes.",
    };
  }

  const pendingSecret = decryptTenantTotpSecret(
    user.twoFactorPendingSecretEnc,
    input.tenantId,
    input.userId,
    "pending",
  );
  const check = verifyTotpCode(pendingSecret, input.otpCode, { lastUsedStep: user.twoFactorLastStep });
  if (!check.valid) {
    return {
      ok: false,
      reason: check.reason === "replayed" ? "replayed" : check.reason === "invalid_format" ? "invalid_format" : "mismatch",
      error:
        check.reason === "replayed"
          ? "This verification code was already used. Wait for the next 30-second code."
          : "Invalid verification code. Check your authenticator app and try again.",
    };
  }

  const activeEnc = encryptTenantTotpSecret(pendingSecret, input.tenantId, input.userId, "active");
  const updated   = await input.tenantDb.user.updateMany({
    where: {
      id: input.userId,
      twoFactorPendingSecretEnc: user.twoFactorPendingSecretEnc,
    },
    data: {
      twoFactorEnabled: true,
      twoFactorSecretEnc: activeEnc,
      twoFactorEnabledAt: new Date(),
      twoFactorPendingSecretEnc: null,
      twoFactorPendingExpiresAt: null,
      twoFactorLastStep: check.step,
    },
  });

  if (updated.count === 0) {
    return {
      ok: false,
      reason: "no_pending_setup",
      error: "2FA setup state changed before verification finished. Please try again.",
    };
  }

  return { ok: true };
}

/**
 * Description: Disable 2FA for a Tenant user and remove both active and pending encrypted secrets.
 * Input: TenantDb client and user ID.
 * Output: None.
 * Use case: Disabling 2FA from Tenant/Customer Security settings, Tenant Staff edit, or Platform Tenant recovery.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function disableTenantUserTwoFactor(
  tenantDb: TenantDb,
  userId: string,
): Promise<void> {
  await tenantDb.user.updateMany({
    where: { id: userId },
    data: {
      twoFactorEnabled: false,
      twoFactorSecretEnc: null,
      twoFactorPendingSecretEnc: null,
      twoFactorPendingExpiresAt: null,
      twoFactorEnabledAt: null,
      twoFactorLastStep: null,
    },
  });
}

/**
 * Description: Verify a Tenant user's login OTP and atomically advance `twoFactorLastStep` to stop concurrent replays.
 * Input: TenantDb client, tenant ID, user ID, and 6-digit OTP code.
 * Output: TwoFactorLoginVerifyResult.
 * Use case: Tenant/Customer 2FA verification step during login.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function verifyTenantUserLoginTotp(input: {
  tenantDb: TenantDb;
  tenantId: string;
  userId: string;
  otpCode: string;
}): Promise<TwoFactorLoginVerifyResult> {
  const user = await input.tenantDb.user.findUnique({
    where: { id: input.userId },
    select: {
      twoFactorEnabled: true,
      twoFactorSecretEnc: true,
      twoFactorLastStep: true,
    },
  });

  if (!user?.twoFactorEnabled || !user.twoFactorSecretEnc) {
    return { ok: false, reason: "not_enabled" };
  }

  const secret = decryptTenantTotpSecret(
    user.twoFactorSecretEnc,
    input.tenantId,
    input.userId,
    "active",
  );
  const check = verifyTotpCode(secret, input.otpCode, { lastUsedStep: user.twoFactorLastStep });
  if (!check.valid) {
    return { ok: false, reason: check.reason };
  }

  const claimed = await input.tenantDb.user.updateMany({
    where: {
      id: input.userId,
      twoFactorEnabled: true,
      OR: [{ twoFactorLastStep: null }, { twoFactorLastStep: { lt: check.step } }],
    },
    data: { twoFactorLastStep: check.step },
  });

  return claimed.count === 1 ? { ok: true } : { ok: false, reason: "replayed" };
}
