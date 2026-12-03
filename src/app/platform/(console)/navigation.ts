import type { PlatformPermissionKey } from "@/lib/authz/catalog";
import type { IconName } from "./_components/icons";

/**
 * The single description of the platform console's navigation. The sidebar,
 * the top bar title, the dashboard's quick access, the placeholder pages and
 * their metadata all read from here. No "use client": imported on both sides.
 *
 * An item (or child) with a `permission` is shown only to owners whose
 * CURRENT effective privileges include it (.vibe/memory/role-privilege-management.md,
 * "Navigation"); items without one are shown to every signed-in owner. Hiding
 * is a convenience only: every page and action checks its privilege itself.
 */

export type PlatformNavId =
  | "dashboard"
  | "tenants"
  | "roles"
  | "users"
  | "subscriptions"
  | "notifications"
  | "settings"
  | "support";

/** A link below a navigation item (e.g. Settings → Appearance). */
export type PlatformNavChild = {
  label: string;
  href: string;
  icon: IconName;
  /** The privilege needed to see the link; absent = every signed-in owner. */
  permission?: PlatformPermissionKey;
};

export type PlatformNavItem = {
  id: PlatformNavId;
  label: string;
  href: string;
  icon: IconName;
  description: string;
  /** "planned": the route exists but only shows a coming-soon notice. */
  status: "available" | "planned";
  /** The privilege needed to see the item; absent = every signed-in owner. */
  permission?: PlatformPermissionKey;
  children?: readonly PlatformNavChild[];
};

export type PlatformNavSection = {
  id: string;
  label: string;
  items: readonly PlatformNavItem[];
};

export const PLATFORM_NAV_SECTIONS: readonly PlatformNavSection[] = [
  {
    id: "overview",
    label: "Overview",
    items: [
      {
        id: "dashboard",
        label: "Dashboard",
        href: "/platform/dashboard",
        icon: "layout-grid",
        description: "Overview of the platform.",
        status: "available",
      },
    ],
  },
  {
    id: "tenant-management",
    label: "Tenant management",
    items: [
      {
        id: "tenants",
        label: "Tenant Management",
        href: "/platform/tenants",
        icon: "building-2",
        description: "Manage the tenants registered on the platform.",
        status: "available",
        permission: "platform.tenants.view",
      },
    ],
  },
  {
    id: "platform-management",
    label: "Platform management",
    items: [
      {
        id: "roles",
        label: "Roles & Privileges",
        href: "/platform/roles",
        icon: "shield-check",
        description: "Manage platform roles and the privileges they grant.",
        status: "available",
        permission: "platform.roles.view",
      },
      {
        id: "users",
        label: "Platform Owners",
        href: "/platform/users",
        icon: "user",
        description: "Manage all platform owners and their roles from a centralized interface.",
        status: "available",
        permission: "platform.users.view",
      },
      {
        id: "notifications",
        label: "Notifications",
        href: "/platform/notifications",
        icon: "bell",
        description: "Create, dispatch, monitor, and retry multi-channel notifications across tenants and users.",
        status: "available",
        permission: "platform.notifications.view",
        children: [
          { label: "Notification History", href: "/platform/notifications", icon: "bell" },
          { label: "Create Notification", href: "/platform/notifications/new", icon: "send", permission: "platform.notifications.create" },
          { label: "My Inbox", href: "/platform/notifications/inbox", icon: "bell-ring" },
        ],
      },
      {
        id: "subscriptions",
        label: "Subscription & Plans",
        href: "/platform/subscriptions",
        icon: "credit-card",
        description: "Manage subscription plans, tenant subscriptions, overrides, and coupon codes.",
        status: "available",
        permission: "platform.subscriptions.view",
      },
    ],
  },
  {
    id: "system",
    label: "System",
    items: [
      {
        id: "settings",
        label: "Settings",
        href: "/platform/settings",
        icon: "settings",
        description: "Personalize your workspace and manage platform appearance.",
        status: "available",
        children: [
          { label: "Appearance", href: "/platform/settings/appearance", icon: "sun" },
          { label: "Security & 2FA", href: "/platform/settings/security", icon: "shield-check" },
          { label: "Modules", href: "/platform/settings/modules", icon: "layout-grid", permission: "platform.modules.manage" },
          { label: "Notifications", href: "/platform/settings/notifications", icon: "bell", permission: "platform.notifications.settings" },
        ],
      },
      {
        id: "support",
        label: "Support",
        href: "/platform/support",
        icon: "life-buoy",
        description: "Manage support tickets, live chat conversations, assignments, and support configuration.",
        status: "available",
        permission: "platform.support.view",
        children: [
          { label: "Support Dashboard", href: "/platform/support", icon: "activity" },
          { label: "All Tickets", href: "/platform/support/tickets", icon: "life-buoy" },
          { label: "Support Configuration", href: "/platform/support/settings", icon: "settings", permission: "platform.support.config" },
        ],
      },
    ],
  },
];

/** Every item, in navigation order. */
export const PLATFORM_NAV_ITEMS: readonly PlatformNavItem[] = PLATFORM_NAV_SECTIONS.flatMap(
  (section) => section.items,
);

/**
 * Description: Tell whether an item or child may be shown to an owner.
 * Input: The entry (its optional permission) and the owner's granted privilege keys.
 * Output: True when the entry needs no privilege or the keys include it.
 * Use case: filterNavSections (sidebar, top bar, dashboard quick access).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export function canSeeNavEntry(entry: { permission?: PlatformPermissionKey }, permissions: readonly string[]): boolean {
  return entry.permission === undefined || permissions.includes(entry.permission);
}

/**
 * Description: Keep only the navigation an owner may see.
 * Input: The owner's granted privilege keys (serializable list from the server).
 * Output: The sections with the visible items and visible children only;
 *   sections left without items are dropped.
 * Use case: The console shell (sidebar and top bar) and the dashboard's quick
 *   access (.vibe/memory/role-privilege-management.md, "Navigation").
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-16
 * Last modified: 2026-10-16
 */
export function filterNavSections(permissions: readonly string[]): PlatformNavSection[] {
  return PLATFORM_NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items
      .filter((item) => canSeeNavEntry(item, permissions))
      .map((item) =>
        item.children ? { ...item, children: item.children.filter((child) => canSeeNavEntry(child, permissions)) } : item,
      ),
  })).filter((section) => section.items.length > 0);
}

/**
 * Description: Look up one navigation item by id.
 * Input: The navigation id.
 * Output: The item (label, href, icon, description, status); throws only if an id
 *   has no entry (unreachable).
 * Use case: Sidebar, top bar, dashboard and planned pages.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
export function getNavItem(id: PlatformNavId): PlatformNavItem {
  const item = PLATFORM_NAV_ITEMS.find((candidate) => candidate.id === id);
  // Unreachable while every id has an entry above.
  if (!item) throw new Error(`no navigation item "${id}"`);
  return item;
}

/**
 * Description: Treat a path with and without a trailing slash as the same page.
 * Input: A pathname.
 * Output: The pathname without trailing slashes ("/" for the root).
 * Use case: isNavItemActive.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
function normalizePathname(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/**
 * Description: Tell whether a navigation item belongs to the current page.
 * Input: The item and the current pathname.
 * Output: True on the item's page and any page below it (whole segments only, so
 *   "/platform/tenantsx" does not count).
 * Use case: Sidebar highlighting.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
export function isNavItemActive(item: PlatformNavItem, pathname: string): boolean {
  const path = normalizePathname(pathname);
  return path === item.href || path.startsWith(`${item.href}/`);
}

/**
 * Description: Find the navigation item the current page belongs to.
 * Input: The current pathname and, optionally, the items to search (default:
 *   every item; the top bar passes only the owner's visible items).
 * Output: The most specific matching item, or undefined.
 * Use case: Top bar breadcrumb.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-16
 */
export function findActiveNavItem(
  pathname: string,
  items: readonly PlatformNavItem[] = PLATFORM_NAV_ITEMS,
): PlatformNavItem | undefined {
  let active: PlatformNavItem | undefined;
  for (const item of items) {
    if (!isNavItemActive(item, pathname)) continue;
    if (!active || item.href.length > active.href.length) active = item;
  }
  return active;
}

/**
 * Description: Find the most specific matching child navigation link under an active nav item.
 * Input: The current pathname and optional parent nav item.
 * Output: Longest-matching PlatformNavChild or undefined.
 * Use case: Sidebar and topbar active child highlighting when sibling hrefs share a prefix (e.g. /platform/notifications vs /platform/notifications/new).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function findActiveNavChild(
  pathname: string,
  item: PlatformNavItem | undefined,
): PlatformNavChild | undefined {
  if (!item?.children || item.children.length === 0) return undefined;
  const path                    = normalizePathname(pathname);
  let active: PlatformNavChild | undefined;
  for (const child of item.children) {
    if (path !== child.href && !path.startsWith(`${child.href}/`)) continue;
    if (!active || child.href.length > active.href.length) active = child;
  }
  return active;
}
