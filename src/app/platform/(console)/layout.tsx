import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { NO_ACTIVE_ROLE_LABEL, PermissionSync } from "@/components/shared";
import { SupportRealtimeProvider } from "@/components/support/support-realtime-provider";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { getControlDb } from "@/lib/db/control";
import { listInboxNotifications } from "@/lib/notifications/inbox";
import { resolvePlatformSupportActor } from "@/lib/support/auth";
import { getSupportUnreadSummary } from "@/lib/support/chat-service";
import { buildSupportActorKey } from "@/lib/support/realtime";
import { platformFingerprintAction } from "../actions";
import { AuthPageGuard } from "./_components/auth-page-guard";
import { ConsoleShell } from "./_components/console-shell";
import { isSidebarCollapsed, SIDEBAR_COOKIE_NAME } from "./sidebar-preference";

/**
 * Description: Frame every protected console page with the navigation shell.
 * Input: The page content; the session, the owner's CURRENT privileges and the
 *   sidebar preference cookie are read on the server.
 * Output: The ConsoleShell (sidebar, top bar, main area) with the navigation
 *   filtered by the owner's granted privilege keys and the role name in the
 *   account menu, plus AuthPageGuard and PermissionSync (refreshes the tree
 *   when the privileges change); a signed-out visitor is redirected to the
 *   login page.
 * Use case: Dashboard, tenants, settings and the planned modules
 *   (.vibe/memory/role-privilege-management.md, "Navigation").
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-16
 */
export default async function PlatformConsoleLayout({ children }: Readonly<{ children: ReactNode }>) {
  // Not the guard: every page checks its own privilege, since a layout does not
  // re-render on every navigation. Memoized, so the pages ask only once.
  const { session, access } = await requirePlatformAccess();
  const [collapsed, inboxMeta, ownerProfile, supportUnread] = await Promise.all([
    cookies().then((store) => isSidebarCollapsed(store.get(SIDEBAR_COOKIE_NAME)?.value)),
    listInboxNotifications({ scope: "platform_owner", ownerId: session.owner.id }, { page: 1, pageSize: 1 }),
    getControlDb().platformOwner.findUnique({
      where: { id: session.owner.id },
      select: { fullName: true },
    }),
    access.can("platform.support.view")
      ? resolvePlatformSupportActor().then((actor) =>
          actor ? getSupportUnreadSummary(actor) : { totalUnreadMessages: 0, unreadConversations: 0 },
        )
      : Promise.resolve({ totalUnreadMessages: 0, unreadConversations: 0 }),
  ]);
  // The account menu names the role (display only); "No active role" when it grants nothing.
  const roleLabel = access.roleState === "active" && access.roleName ? access.roleName : NO_ACTIVE_ROLE_LABEL;

  const shell = (
    <ConsoleShell
      username={session.owner.username}
      fullName={ownerProfile?.fullName ?? null}
      roleLabel={roleLabel}
      permissions={[...access.permissions]}
      initialCollapsed={collapsed}
      initialUnreadCount={inboxMeta.unreadCount}
    >
      {/* Back after sign-out: a page restored from the browser's cache is re-checked. */}
      <AuthPageGuard />
      <PermissionSync initialFingerprint={access.fingerprint} check={platformFingerprintAction} />
      {children}
    </ConsoleShell>
  );

  if (!access.can("platform.support.view")) {
    return shell;
  }

  return (
    <SupportRealtimeProvider
      panel="platform"
      actorKey={buildSupportActorKey("platform_owner", session.owner.id, null)}
      initialUnreadSummary={supportUnread}
    >
      {shell}
    </SupportRealtimeProvider>
  );
}
