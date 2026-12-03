import type { Metadata } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { AnnouncementBarHost } from "@/components/notifications/announcement-bar-host";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { AuthPageGuard, PermissionSync } from "@/components/shared";
import { SupportRealtimeProvider } from "@/components/support/support-realtime-provider";
import { PlatformImpersonationBanner } from "@/components/workspace/impersonation-banner";
import { WorkspaceThemeRoot } from "@/components/workspace/theme-root";
import { ThemeSwitch } from "@/components/workspace/theme-switch";
import { listActiveTenantAnnouncements } from "@/lib/notifications/announcements";
import { listInboxNotifications } from "@/lib/notifications/inbox";
import { resolveTenantSupportActor } from "@/lib/support/auth";
import { getSupportUnreadSummary } from "@/lib/support/chat-service";
import { buildSupportActorKey } from "@/lib/support/realtime";
import { getViewerAppearanceState } from "@/lib/workspace/appearance";
import { getWorkspace } from "@/lib/workspace/context";
import { requireTenantAccess } from "@/lib/authz/workspace";
import { saveTenantAppearanceAction, tenantFingerprintAction, tenantLogoutAction } from "./actions";
import { TENANT_APPEARANCE_PATH, TENANT_NOTIFICATIONS_PATH, TENANT_SIDEBAR_COOKIE, tenantDashboardConfig } from "./navigation";

/**
 * Description: Title every tenant-area page with the tenant's name.
 * Input: None (the tenant comes from the Host header).
 * Output: A title template "<page> · <tenant name>"; never indexed.
 * Use case: Next.js metadata of /tenant/**.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export async function generateMetadata(): Promise<Metadata> {
  const workspace = await getWorkspace();
  const name      = workspace.state === "unknown" ? "Workspace" : workspace.tenant.name;
  return {
    title: { default: `Dashboard · ${name}`, template: `%s · ${name}` },
    robots: { index: false, follow: false },
  };
}

/**
 * Description: Frame every tenant staff page with its own dashboard shell.
 * Input: The page content; the tenant (Host header), the session (tenant area
 *   cookie), the appearance and the sidebar preference are read on the server.
 * Output: The user's appearance, the shadcn dashboard-01 shell with the tenant
 *   navigation filtered by the user's CURRENT privileges and the theme switch,
 *   AuthPageGuard and PermissionSync (refreshes the tree when the privileges
 *   change). A visitor without a valid tenant staff session is redirected to /login.
 * Use case: /tenant/**. Not the guard on its own: every page and action checks
 *   its own privilege (layouts do not re-render on client navigation).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export default async function TenantLayout({ children }: Readonly<{ children: ReactNode }>) {
  // Step 1: tenant from the Host header + this area's own session.
  const area = await requireTenantAccess();

  // Step 2: the user's appearance (personal → workspace default → application default),
  // active Staff Announcement Bar items, and unread Software Notifications count.
  const [appearance, announcements, inboxMeta, supportUnread] = await Promise.all([
    getViewerAppearanceState(area.db, {
      userId: area.user.id,
      canManageWorkspace: area.authz.can("tenant.appearance.manage_workspace"),
    }),
    listActiveTenantAnnouncements(area.db, area.user.id),
    listInboxNotifications(
      { scope: "tenant_user", tenantId: area.tenant.id, userId: area.user.id, area: "tenant", db: area.db },
      { page: 1, pageSize: 1 },
    ),
    area.authz.can("tenant.support.view")
      ? resolveTenantSupportActor().then((actor) =>
          actor ? getSupportUnreadSummary(actor) : { totalUnreadMessages: 0, unreadConversations: 0 },
        )
      : Promise.resolve({ totalUnreadMessages: 0, unreadConversations: 0 }),
  ]);

  // Step 3: the sidebar preference of this area (first paint matches the last choice)
  // and the navigation filtered by the user's privileges.
  const sidebarCookie = (await cookies()).get(TENANT_SIDEBAR_COOKIE.name)?.value;
  const config        = tenantDashboardConfig(area.tenant.name, area.user, area.authz);

  const shell = (
    <DashboardShell
      config={config}
      logoutAction={tenantLogoutAction}
      sidebarOpen={sidebarCookie !== "false"}
      sidebarCookie={TENANT_SIDEBAR_COOKIE}
      topBanner={
        <>
          {area.user.impersonatedByOwnerId ? (
            <PlatformImpersonationBanner
              tenantName={area.tenant.name}
              tenantEmail={area.user.email}
              logoutAction={tenantLogoutAction}
            />
          ) : null}
          <AnnouncementBarHost initialAnnouncements={announcements} />
        </>
      }
      headerActions={
        <div className="flex items-center gap-2">
          <NotificationBell
            panel="tenant"
            inboxHref={TENANT_NOTIFICATIONS_PATH}
            initialUnreadCount={inboxMeta.unreadCount}
          />
          <ThemeSwitch
            appearance={appearance.appearance}
            saveAction={saveTenantAppearanceAction}
            settingsHref={TENANT_APPEARANCE_PATH}
          />
        </div>
      }
    >
      {children}
    </DashboardShell>
  );

  return (
    <WorkspaceThemeRoot appearance={appearance.appearance}>
      {/* Back after logging out: a page restored from the browser's cache is re-checked. */}
      <AuthPageGuard />
      {/* Only the fingerprint (a hash) reaches the browser, never the privilege list. */}
      <PermissionSync initialFingerprint={area.authz.fingerprint} check={tenantFingerprintAction} />
      {area.authz.can("tenant.support.view") ? (
        <SupportRealtimeProvider
          panel="tenant"
          actorKey={buildSupportActorKey("tenant_user", area.user.id, area.tenant.id)}
          initialUnreadSummary={supportUnread}
        >
          {shell}
        </SupportRealtimeProvider>
      ) : (
        shell
      )}
    </WorkspaceThemeRoot>
  );
}
