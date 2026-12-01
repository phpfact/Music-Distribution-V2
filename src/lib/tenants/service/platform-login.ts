import "server-only";
/**
 * Platform Owner -> Tenant Login handoff service.
 *
 * Allows an authorized Platform Owner (with `platform.tenants.login`) to open a
 * tenant's workspace directly in a separate host-isolated session without
 * entering credentials, while keeping the Platform Owner session intact.
 *
 * Security guarantees:
 *  - Tokens are 32 random bytes (base64url), stored only as SHA-256 of
 *    `<tenantId>:<targetHost>:<token>`.
 *  - Short-lived (60s) and strictly single-use (consumed atomically via
 *    `DELETE ... RETURNING`).
 *  - Bound to both `tenantId` and `targetHost` (cannot be replayed across
 *    tenants or domains).
 *  - Re-verifies the Platform Owner's active status and `platform.tenants.login`
 *    privilege at redemption time, plus target tenant/user active status.
 *  - Never grants tenant users access to `/platform/**` or Platform Owner
 *    privileges: it creates only a standard tenant-area `UserSession` with
 *    `impersonatedByOwnerId` set on the server.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { recordAudit } from "@/lib/audit";
import { loadPlatformAccess } from "@/lib/authz/platform-access";
import { getControlDb } from "@/lib/db/control";
import type { TenantDb } from "@/lib/db/tenant";
import { normalizeHostName, subdomainHost } from "@/lib/domains/rules";
import { getEnv } from "@/lib/env";
import { consumeRateLimit } from "@/lib/rate-limit";
import { isUuid } from "@/lib/uuid";
import { openTenantDatabase } from "@/lib/workspace/context";
import { createImpersonatedUserSession } from "@/lib/workspace/sessions";
import { ownerAudit } from "./common";

const HANDOFF_TOKEN_BYTES = 32;
const HANDOFF_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HANDOFF_TTL_MS = 60 * 1000;

export type IssueTenantLoginResult =
  | {
      ok: true;
      token: string;
      targetHost: string;
      tenantName: string;
      targetUserId: string;
    }
  | {
      ok: false;
      reason: "not_found" | "not_ready" | "suspended" | "rate_limited" | "unavailable";
      message: string;
    };

export type RedeemTenantLoginResult =
  | { ok: true; sessionToken: string; platformOwnerId: string; targetUserId: string }
  | { ok: false; reason: "invalid_token" | "unauthorized" | "unavailable"; message: string };

/**
 * Description: Hash a handoff token bound to tenantId and targetHost.
 * Input: Tenant UUID, normalized target hostname, and raw 43-char token.
 * Output: 64-char hex SHA-256 digest.
 * Use case: Issuance and atomic single-use redemption.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
export function hashTenantLoginToken(tenantId: string, targetHost: string, token: string): string {
  return createHash("sha256")
    .update(`${tenantId}:${normalizeHostName(targetHost)}:${token}`)
    .digest("hex");
}

/**
 * Description: Issue a single-use, 60-second handoff token for an authorized
 *   Platform Owner to enter an active, provisioned tenant's workspace.
 * Input: Tenant UUID, Platform Owner actor id/ip, and optional preferred host.
 * Output: Token, verified targetHost, tenant name, and target primary user id.
 * Use case: POST /platform/tenants/[id]/login-as.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
export async function issuePlatformTenantLoginToken(params: {
  tenantId: string;
  ownerId: string;
  ipAddress: string | null;
}): Promise<IssueTenantLoginResult> {
  if (!isUuid(params.tenantId) || !isUuid(params.ownerId)) {
    return { ok: false, reason: "not_found", message: "Tenant was not found." };
  }

  const rate = await consumeRateLimit({
    key: `platform-tenant-login:${params.ownerId}`,
    limit: 20,
    windowSeconds: 60,
  });
  if (rate === "limited") {
    return {
      ok: false,
      reason: "rate_limited",
      message: "Too many tenant login attempts. Please wait a minute and try again.",
    };
  }
  if (rate === "unavailable") {
    return {
      ok: false,
      reason: "unavailable",
      message: "Tenant login is temporarily unavailable. Please try again.",
    };
  }

  const controlDb = getControlDb();
  const tenant = await controlDb.tenant.findUnique({
    where: { id: params.tenantId },
    select: {
      id: true,
      name: true,
      status: true,
      schemaStatus: true,
      domains: {
        select: { type: true, hostname: true, status: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!tenant) {
    return { ok: false, reason: "not_found", message: "Tenant was not found." };
  }
  if (tenant.status === "suspended") {
    return {
      ok: false,
      reason: "suspended",
      message: "Cannot log into a suspended tenant. Reactivate the tenant first.",
    };
  }
  if (tenant.status !== "active" || tenant.schemaStatus !== "current") {
    return {
      ok: false,
      reason: "not_ready",
      message: "This tenant is not active and ready for login yet.",
    };
  }

  const baseDomain = getEnv().platformBaseDomain;
  const subRow = tenant.domains.find((d) => d.type === "subdomain");
  const activeCustom = tenant.domains.find((d) => d.type === "custom" && d.status === "active");
  const targetHost = subRow
    ? normalizeHostName(subdomainHost(subRow.hostname, baseDomain))
    : activeCustom
      ? normalizeHostName(activeCustom.hostname)
      : null;

  if (!targetHost) {
    return {
      ok: false,
      reason: "not_ready",
      message: "This tenant does not have an active workspace host configured.",
    };
  }

  let tenantDb: TenantDb;
  try {
    tenantDb = await openTenantDatabase(tenant.id);
  } catch {
    return {
      ok: false,
      reason: "unavailable",
      message: "The tenant database is currently unavailable.",
    };
  }

  const primaryUser = await tenantDb.user.findFirst({
    where: { customerId: null, isPrimary: true, status: "active" },
    select: { id: true },
  });
  if (!primaryUser) {
    return {
      ok: false,
      reason: "not_ready",
      message: "No active primary tenant user exists for this workspace.",
    };
  }

  const rawToken = randomBytes(HANDOFF_TOKEN_BYTES).toString("base64url");
  const tokenHash = hashTenantLoginToken(tenant.id, targetHost, rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + HANDOFF_TTL_MS);

  await controlDb.$transaction(async (tx) => {
    await tx.platformTenantLoginToken.deleteMany({
      where: { expiresAt: { lte: now } },
    });

    await tx.platformTenantLoginToken.create({
      data: {
        id: randomUUID(),
        tokenHash,
        tenantId: tenant.id,
        targetHost,
        targetUserId: primaryUser.id,
        platformOwnerId: params.ownerId,
        expiresAt,
      },
    });

    await recordAudit(tx, {
      ...ownerAudit({ ownerId: params.ownerId, ipAddress: params.ipAddress }),
      tenantId: tenant.id,
      action: "tenant.impersonation_started",
      targetType: "tenant",
      targetId: tenant.id,
      metadata: {
        targetUserId: primaryUser.id,
        targetHost,
      },
    });
  });

  return {
    ok: true,
    token: rawToken,
    targetHost,
    tenantName: tenant.name,
    targetUserId: primaryUser.id,
  };
}

/**
 * Description: Atomically consume a one-time handoff token on the tenant's own host,
 *   re-verify the issuing Platform Owner's active status and `platform.tenants.login`
 *   privilege, and create an impersonated tenant session.
 * Input: Resolved tenantId, request hostname, raw token, tenant DB client, and client IP.
 * Output: Raw tenant session token or rejection reason.
 * Use case: POST /tenant/sso on a tenant subdomain/custom domain.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
export async function redeemPlatformTenantLoginToken(params: {
  tenantId: string;
  host: string;
  token: string;
  tenantDb: TenantDb;
  ipAddress: string | null;
}): Promise<RedeemTenantLoginResult> {
  if (!isUuid(params.tenantId) || !HANDOFF_TOKEN_PATTERN.test(params.token)) {
    return { ok: false, reason: "invalid_token", message: "Invalid or expired login handoff token." };
  }

  const normalizedHost = normalizeHostName(params.host);
  if (!normalizedHost) {
    return { ok: false, reason: "invalid_token", message: "Invalid workspace host." };
  }

  const tokenHash = hashTenantLoginToken(params.tenantId, normalizedHost, params.token);
  const controlDb = getControlDb();
  const now = new Date();

  const consumed = await controlDb.$queryRaw<{ platformOwnerId: string; targetUserId: string }[]>`
    DELETE FROM "platform_tenant_login_tokens"
    WHERE "token_hash" = ${tokenHash}
      AND "tenant_id" = ${params.tenantId}::uuid
      AND "target_host" = ${normalizedHost}
      AND "expires_at" > ${now}
    RETURNING "platform_owner_id"::text AS "platformOwnerId", "target_user_id"::text AS "targetUserId"
  `;

  const row = consumed[0];
  if (!row) {
    return {
      ok: false,
      reason: "invalid_token",
      message: "This tenant login link has expired or was already used.",
    };
  }

  // Re-verify the issuing Platform Owner is still active and still holds `platform.tenants.login`.
  const owner = await controlDb.platformOwner.findUnique({
    where: { id: row.platformOwnerId },
    select: { status: true },
  });
  if (!owner || owner.status !== "active") {
    return {
      ok: false,
      reason: "unauthorized",
      message: "The issuing Platform Owner account is no longer active.",
    };
  }

  const access = await loadPlatformAccess(controlDb, row.platformOwnerId);
  if (!access.can("platform.tenants.login")) {
    return {
      ok: false,
      reason: "unauthorized",
      message: "The issuing Platform Owner no longer holds permission to access tenant accounts.",
    };
  }

  const sessionToken = await createImpersonatedUserSession(
    params.tenantDb,
    params.tenantId,
    row.targetUserId,
    row.platformOwnerId,
  );
  if (!sessionToken) {
    return {
      ok: false,
      reason: "unavailable",
      message: "The target tenant user account is unavailable or inactive.",
    };
  }

  await recordAudit(controlDb, {
    ...ownerAudit({ ownerId: row.platformOwnerId, ipAddress: params.ipAddress }),
    tenantId: params.tenantId,
    action: "tenant.impersonation_session_created",
    targetType: "user",
    targetId: row.targetUserId,
    metadata: {
      targetHost: normalizedHost,
    },
  });

  return {
    ok: true,
    sessionToken,
    platformOwnerId: row.platformOwnerId,
    targetUserId: row.targetUserId,
  };
}
