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
