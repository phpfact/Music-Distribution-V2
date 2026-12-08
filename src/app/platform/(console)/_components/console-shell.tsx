"use client";

import { usePathname } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { filterNavSections } from "../navigation";
import { sidebarCookie } from "../sidebar-preference";
import { Icon } from "./icons";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";

// Tailwind's desktop breakpoint matches the persistent sidebar's visibility.
const DESKTOP_QUERY = "(min-width: 64rem)";

type ConsoleShellProps = {
  username: string;
  /** Optional display name of the signed-in owner. */
  fullName?: string | null;
  /** Optional profile photo URL if available for the signed-in owner. */
  avatarUrl?: string | null;
  /** The owner's role name (or "No active role"), shown in the account menu. */
  roleLabel: string;
  /** The owner's granted platform privilege keys: the navigation shows only what they allow. */
  permissions: readonly string[];
  initialCollapsed: boolean;
  initialUnreadCount?: number;
  children: ReactNode;
};

/**
 * Description: Frame console pages with saved desktop navigation and a mobile shadcn Sheet.
 * Input: owner username, role label, granted privilege keys, server-read
 *   sidebar preference, and page content.
 * Output: responsive navigation (filtered by privilege) and content using the
 *   resolved account width.
 * Use case: preserve layout preferences and accessible mobile navigation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-11-29
 */
export function ConsoleShell({ username, fullName, avatarUrl, roleLabel, permissions, initialCollapsed, initialUnreadCount = 0, children }: ConsoleShellProps) {
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menuToggleRef = useRef<HTMLButtonElement>(null);
  const pathname      = usePathname();
  const [drawerPath, setDrawerPath] = useState(pathname);
  const asideId  = useId();
  const drawerId = useId();
  // The navigation this owner may see (recomputed only when the privileges change).
  const sections = useMemo(() => filterNavSections(permissions), [permissions]);

  // Like ThemeRoot's identity reconciliation, reset during render so even
  // back/forward navigation cannot paint or later reopen the preceding drawer.
  if (drawerPath !== pathname) {
    setDrawerPath(pathname);
    setDrawerOpen(false);
  }

  useEffect(() => {
    const query = window.matchMedia(DESKTOP_QUERY);

    /**
     * Close mobile navigation when its desktop counterpart becomes visible.
     * Input: the desktop media-query change event.
     * Output: closes the Sheet when the viewport reaches the desktop breakpoint.
     * Use case: prevent an invisible mobile trigger from leaving a modal open.
     * Author: Mr. Sachin Sharma
     * Created: 2026-10-15
     * Last modified: 2026-10-15
     */
    function onChange(event: MediaQueryListEvent) {
      if (event.matches) setDrawerOpen(false);
    }

    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  /**
   * Toggle and save the existing desktop sidebar preference.
   * Input: current collapsed state.
   * Output: updated sidebar width and the established preference cookie.
   * Use case: keep first-paint sidebar width consistent across navigation/reloads.
   * Author: Mr. Sachin Sharma
   * Created: 2026-10-15
   * Last modified: 2026-10-15
   */
  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    document.cookie = sidebarCookie(next);
  }

  const collapseButton = (
    <Button
      type="button"
      variant="ghost"
      onClick={toggleCollapsed}
      aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      aria-expanded={!collapsed}
      aria-controls={asideId}
      className={`h-9 w-full gap-2.5 rounded-md text-xs text-fg-muted hover:text-fg ${collapsed ? "justify-center px-0" : "justify-start px-2.5"}`}
    >
      <Icon name="panel-left" className="size-4 shrink-0" />
      {collapsed ? null : <span className="truncate">Collapse sidebar</span>}
    </Button>
  );

  return (
    <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
      <div className="flex h-dvh overflow-hidden bg-canvas text-fg">
        <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:rounded-md focus:border focus:border-border focus:bg-surface-elevated focus:px-3.5 focus:py-2 focus:text-sm focus:font-medium focus:shadow-lg focus:outline-2 focus:outline-offset-2 focus:outline-ring">
          Skip to content
        </a>

        <aside
          id={asideId}
          className={`hidden shrink-0 flex-col border-r border-border bg-sidebar transition-[width] duration-200 motion-reduce:transition-none lg:flex ${collapsed ? "w-[3.75rem]" : "w-[16rem] overflow-hidden"}`}
        >
          <Sidebar
            sections={sections}
            collapsed={collapsed}
            footer={
              <div className="shrink-0 border-t border-border p-2.5">
                {collapsed ? (
                  <Tooltip>
                    <TooltipTrigger asChild>{collapseButton}</TooltipTrigger>
                    <TooltipContent side="right" sideOffset={10}>Expand sidebar</TooltipContent>
                  </Tooltip>
                ) : (
                  collapseButton
                )}
              </div>
            }
          />
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <Topbar username={username} fullName={fullName} avatarUrl={avatarUrl} roleLabel={roleLabel} sections={sections} drawerId={drawerId} drawerOpen={drawerOpen} onOpenDrawer={() => setDrawerOpen(true)} menuToggleRef={menuToggleRef} initialUnreadCount={initialUnreadCount} />
          <main id="main-content" tabIndex={-1} className="relative flex-1 overflow-y-auto focus:outline-none">
            {/* Full Width removes only the content cap, keeping mobile gutters. */}
            <div style={{ maxWidth: "var(--platform-content-max-width, 96rem)" }} className="mx-auto w-full px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
              {children}
            </div>
          </main>
        </div>
      </div>

      <SheetContent
        id={drawerId}
        side="left"
        showCloseButton={false}
        className="w-72 max-w-[85vw] gap-0 border-r border-border bg-sidebar p-0 sm:max-w-[85vw]"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!window.matchMedia(DESKTOP_QUERY).matches) menuToggleRef.current?.focus();
        }}
      >
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <SheetDescription className="sr-only">Navigate platform administration pages.</SheetDescription>
        <Sidebar
          sections={sections}
          collapsed={false}
          onNavigate={() => setDrawerOpen(false)}
          headerAction={
            <SheetClose asChild>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Close navigation" className="ml-auto shrink-0 text-fg-muted hover:text-fg">
                <Icon name="x" className="size-4" />
              </Button>
            </SheetClose>
          }
        />
      </SheetContent>
    </Sheet>
  );
}
