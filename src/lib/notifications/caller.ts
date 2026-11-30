import "server-only";
/**
 * Strict panel-and-host-verified API caller resolver
 * (.vibe/memory/notification-engine.md).
 *
 * Because `/api/**` runs on both platform and tenant hosts, every notification API
 * route uses this helper to bind the Host header, the declared panel, and that
 * panel's specific session cookie before touching any data.
 */
import { cookies, headers } from "next/headers";
import { isPlatformHost } from "@/proxy";
import { getEnv } from "@/lib/env";
import { consumeRateLimit } from "@/lib/rate-limit";
import { getPlatformSession } from "@/lib/platform-auth/dal";
import { getWorkspace } from "@/lib/workspace/context";
import { WORKSPACE_COOKIES } from "@/lib/workspace/cookies";
import { validateUserSession } from "@/lib/workspace/sessions";
import type { TenantDb } from "@/lib/db/tenant";

export type NotificationPanelKind = "platform" | "tenant" | "customer";

export type AuthenticatedCaller =
  | { scope: "platform_owner"; panel: "platform"; ownerId: string }
  | { scope: "tenant_user"; panel: "tenant" | "customer"; tenantId: string; userId: string; area: "tenant" | "customer"; db: TenantDb };

/**
 * Description: Verify host, panel, and session cookie for shared `/api/notifications/*` routes.
 * Input: Requested panel string (`"platform" | "tenant" | "customer"`).
 * Output: AuthenticatedCaller or null (401/403).
 * Use case: Shared inbox and push subscription API routes across all 3 panels.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function resolveAuthenticatedNotificationCaller(
  panelParam: string | null | undefined,
): Promise<AuthenticatedCaller | null> {
  const panel: NotificationPanelKind | null =
    panelParam === "platform" || panelParam === "tenant" || panelParam === "customer"
      ? panelParam
      : null;
  if (!panel) return null;

  const host           = (await headers()).get("host");
  const onPlatformHost = isPlatformHost(host, getEnv().platformBaseDomain);

  if (panel === "platform") {
    if (!onPlatformHost) return null;
    const session = await getPlatformSession();
    if (!session) return null;
    return { scope: "platform_owner", panel: "platform", ownerId: session.owner.id };
  }

  // Tenant and Customer panels are strictly blocked on the platform host.
  if (onPlatformHost) return null;
  const workspace = await getWorkspace();
  if (workspace.state !== "ready") return null;

  const cookieName = panel === "customer" ? WORKSPACE_COOKIES.customer.name : WORKSPACE_COOKIES.tenant.name;
  const token      = (await cookies()).get(cookieName)?.value;
  if (!token) return null;

  const user = await validateUserSession(workspace.db, workspace.tenant.id, panel, token);
  if (!user) return null;
  if (panel === "customer" && !user.customer) return null;
  if (panel === "tenant" && user.customer) return null;

  return {
    scope: "tenant_user",
    panel,
    tenantId: workspace.tenant.id,
    userId: user.id,
    area: panel,
    db: workspace.db,
  };
}

export type NotificationUserIdentity =
  | { scope: "platform_owner"; ownerId: string }
  | { scope: "tenant_user"; tenantId: string; userId: string; area: "tenant" | "customer"; db: TenantDb };

/**
 * Description: Convert a verified notification caller into the storage identity shared by Inbox and Push services.
 * Input: Verified `AuthenticatedCaller`.
 * Output: Platform owner or tenant user identity descriptor.
 * Use case: Shared `/api/notifications/inbox` and `/api/notifications/push/subscriptions` handlers.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function toNotificationUserIdentity(caller: AuthenticatedCaller): NotificationUserIdentity {
  if (caller.scope === "platform_owner") {
    return { scope: "platform_owner", ownerId: caller.ownerId };
  }
  return {
    scope: "tenant_user",
    tenantId: caller.tenantId,
    userId: caller.userId,
    area: caller.area,
    db: caller.db,
  };
}

/**
 * Description: Verify whether an incoming non-GET/HEAD notification API request matches the host origin.
 * Input: Request headers.
 * Output: False on cross-site `Sec-Fetch-Site` or missing/foreign host when `Origin`/`Referer` is sent; true otherwise.
 * Use case: CSRF protection on cookie-authenticated notification and announcement API mutation routes.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function verifySameOriginMutationRequest(requestHeaders: Headers): boolean {
  if (requestHeaders.get("sec-fetch-site") === "cross-site") return false;

  const host   = (requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host"))?.split(",")[0]?.trim();
  const origin = requestHeaders.get("origin");
  if (origin !== null) {
    if (!host) return false;
    return parseHttpHost(origin) === host;
  }

  const referer = requestHeaders.get("referer");
  if (referer !== null) {
    if (!host) return false;
    return parseHttpHost(referer) === host;
  }

  return true;
}

function parseHttpHost(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.host;
  } catch {
    return null;
  }
}

/**
 * Description: Check whether a parsed JSON body is a non-null, non-array plain object.
 * Input: Unknown value from `request.json()`.
 * Output: Type predicate confirming `Record<string, unknown>`.
 * Use case: Safe request body parsing in notification API route handlers.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type NotificationRateLimitActor =
  | { scope: "platform_owner"; ownerId: string }
  | { scope: "tenant_user"; area: "tenant" | "customer"; tenantId: string; userId: string };

/**
 * Description: Enforce Redis-backed per-actor rate limiting for notification API mutations.
 * Input: Rate limit bucket name, verified actor descriptor, window limit, and window duration in seconds.
 * Output: `{ ok: true }` or `{ ok: false; status: 429 | 503; error: string }`.
 * Use case: Rate-limiting inbox mark-read, push registration, and announcement dismiss routes.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function checkNotificationRateLimit(opts: {
  bucket: string;
  actor: NotificationRateLimitActor;
  limit: number;
  windowSeconds: number;
}): Promise<{ ok: true } | { ok: false; status: 429 | 503; error: string }> {
  const actorKey =
    opts.actor.scope === "platform_owner"
      ? `platform:${opts.actor.ownerId}`
      : `${opts.actor.area}:${opts.actor.tenantId}:${opts.actor.userId}`;
  const outcome  = await consumeRateLimit({
    key: `notif:${opts.bucket}:${actorKey}`,
    limit: opts.limit,
    windowSeconds: opts.windowSeconds,
  });
  if (outcome === "allowed") return { ok: true };
  if (outcome === "limited") {
    return { ok: false, status: 429, error: "Too many requests. Please wait a moment and try again." };
  }
  return { ok: false, status: 503, error: "Rate limiter unavailable. Please retry shortly." };
}

/**
 * Description: Require an authenticated Tenant Staff caller ONLY (never Customer or Platform Owner).
 * Input: None (reads Host header and `md_tenant_session` cookie).
 * Output: Tenant Staff context `{ tenantId, userId, db }` or null.
 * Use case: Announcement Bar API routes (`/api/workspace/announcements/**`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function resolveTenantStaffCaller(): Promise<{
  tenantId: string;
  userId: string;
  db: TenantDb;
} | null> {
  const caller = await resolveAuthenticatedNotificationCaller("tenant");
  if (!caller || caller.scope !== "tenant_user" || caller.area !== "tenant") return null;
  return { tenantId: caller.tenantId, userId: caller.userId, db: caller.db };
}
