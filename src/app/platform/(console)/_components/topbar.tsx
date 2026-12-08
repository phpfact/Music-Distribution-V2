"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Ref } from "react";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { findActiveNavChild, findActiveNavItem, getNavItem, type PlatformNavSection } from "../navigation";
import { Icon } from "./icons";
import { ProfileMenu } from "./profile-menu";
import { ThemeToggle } from "./theme-toggle";

type TopbarProps = {
  username: string;
  /** Optional display name of the signed-in owner. */
  fullName?: string | null;
  /** Optional profile photo URL if available for the signed-in owner. */
  avatarUrl?: string | null;
  /** The owner's role name (or "No active role") for the account menu. */
  roleLabel: string;
  /** The navigation the owner may see; the breadcrumb only names visible items. */
  sections: readonly PlatformNavSection[];
  drawerId: string;
  drawerOpen: boolean;
  onOpenDrawer: () => void;
  menuToggleRef: Ref<HTMLButtonElement>;
  initialUnreadCount?: number;
};

/**
 * Description: Render route breadcrumbs, mobile navigation access, and account controls.
 * Input: current account name, role label, the privilege-filtered sections and
 *   controlled mobile drawer state/focus ref.
 * Output: the common responsive shadcn-based console header.
 * Use case: retain route context and accessible controls on every console page.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-15
 * Last modified: 2026-11-29
 */
export function Topbar({ username, fullName, avatarUrl, roleLabel, sections, drawerId, drawerOpen, onOpenDrawer, menuToggleRef, initialUnreadCount = 0 }: TopbarProps) {
  const pathname      = usePathname();
  const current       = findActiveNavItem(pathname, sections.flatMap((section) => section.items));
  const child         = findActiveNavChild(pathname, current);
  const fallbackTitle = pathname.startsWith("/platform/notifications/inbox") ? "Notifications / My Inbox" : "Platform";

  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-header px-4 backdrop-blur-md supports-[backdrop-filter]:bg-header sm:px-6 lg:px-8">
      <Button ref={menuToggleRef} type="button" variant="ghost" size="icon-sm" onClick={onOpenDrawer} aria-label="Open navigation" aria-haspopup="dialog" aria-controls={drawerId} aria-expanded={drawerOpen} className="shrink-0 text-fg-muted hover:text-fg lg:hidden">
        <Icon name="menu" className="size-4" />
      </Button>

      <Breadcrumb className="min-w-0">
        <BreadcrumbList className="min-w-0 flex-nowrap gap-2 text-xs sm:text-sm">
          <BreadcrumbItem className="hidden sm:inline-flex">
            <BreadcrumbLink asChild className="text-fg-muted hover:text-fg"><Link href={getNavItem("dashboard").href}>Platform</Link></BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator className="hidden sm:block" />
          <BreadcrumbItem className="min-w-0">
            <BreadcrumbPage className="block truncate font-medium text-fg">{child ? `${current?.label} / ${child.label}` : current?.label ?? fallbackTitle}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>

      <div className="ml-auto flex shrink-0 items-center gap-2">
        <NotificationBell panel="platform" inboxHref="/platform/notifications/inbox" initialUnreadCount={initialUnreadCount} />
        <ThemeToggle />
        <Separator orientation="vertical" className="h-4" />
        <ProfileMenu username={username} fullName={fullName} avatarUrl={avatarUrl} roleLabel={roleLabel} />
      </div>
    </header>
  );
}
