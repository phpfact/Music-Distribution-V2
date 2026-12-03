"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  findActiveNavChild,
  getNavItem,
  isNavItemActive,
  type PlatformNavItem,
  type PlatformNavSection,
} from "../navigation";
import { Icon } from "./icons";
import { FOCUS_RING } from "./styles";
import { SupportSidebarUnreadBadge } from "@/components/support/support-realtime-provider";

type SidebarProps = {
  /** The navigation the owner may see (already filtered by privilege). */
  sections: readonly PlatformNavSection[];
  collapsed: boolean;
  onNavigate?: () => void;
  headerAction?: ReactNode;
  footer?: ReactNode;
};

/**
 * Description: Render the Platform Console sidebar with all expandable menus collapsed by default.
 * Input: Privilege-filtered nav sections, collapsed rail flag, navigation close callback, and chrome slots.
 * Output: Accessible grouped links and click-to-toggle collapsible submenus (Notifications, Settings, etc.).
 * Use case: Desktop sidebar and mobile drawer of `/platform/**`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-15
 * Last modified: 2026-12-02
 */
export function Sidebar({ sections, collapsed, onNavigate, headerAction, footer }: SidebarProps) {
  const pathname                         = usePathname();
  const idPrefix                         = useId();
  // All expandable menus always start collapsed; never auto-expand from URL/pathname.
  const [expandedMenus, setExpandedMenus] = useState<Record<string, boolean>>({});

  /**
   * Description: Toggle one expandable sidebar group open or closed on explicit user interaction.
   * Input: Menu item id and next open state.
   * Output: Updated per-menu expansion state map.
   * Use case: Clicking Notifications, Settings, or other parent menus with child links.
   * Author: Mr. Sachin Sharma
   * Created: 2026-12-02
   * Last modified: 2026-12-02
   */
  function setMenuExpanded(itemId: string, nextOpen: boolean) {
    setExpandedMenus((prev) => ({ ...prev, [itemId]: nextOpen }));
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={`flex h-14 shrink-0 items-center gap-2.5 border-b border-border ${collapsed ? "justify-center px-2" : "px-4"}`}>
        <Link href={getNavItem("dashboard").href} onClick={onNavigate} aria-label={collapsed ? "Music Distribution — Platform Administration" : undefined} className={`flex min-w-0 items-center gap-2.5 rounded-md ${FOCUS_RING}`}>
          <Icon name="disc-3" className="size-5 shrink-0 text-primary" />
          {collapsed ? null : (
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm leading-tight font-semibold tracking-tight text-fg">Music Distribution</span>
              <span className="truncate text-[11px] leading-tight text-fg-subtle">Platform Console</span>
            </span>
          )}
        </Link>
        {headerAction}
      </div>

      <nav aria-label="Platform" className="min-h-0 flex-1 overflow-y-auto px-2.5 py-4">
        <div className={`flex flex-col ${collapsed ? "gap-3" : "gap-5"}`}>
          {sections.map((section, index) => {
            const labelId = `${idPrefix}-${section.id}`;
            return (
              <div key={section.id}>
                {collapsed && index > 0 ? <Separator className="mx-auto mb-3 w-[calc(100%-0.75rem)]" /> : null}
                <p id={labelId} className={collapsed ? "sr-only" : "mb-1.5 px-2.5 text-[11px] font-medium tracking-wider text-fg-subtle"}>{section.label}</p>
                <ul aria-labelledby={labelId} className="flex flex-col gap-0.5">
                  {section.items.map((item) => {
                    const hasChildren = Boolean(item.children && item.children.length > 0);
                    const active      = isNavItemActive(item, pathname);

                    if (hasChildren && !collapsed) {
                      const isOpen      = Boolean(expandedMenus[item.id]);
                      const activeChild = findActiveNavChild(pathname, item);

                      return (
                        <li key={item.id}>
                          <Collapsible
                            open={isOpen}
                            onOpenChange={(open) => setMenuExpanded(item.id, open)}
                          >
                            <CollapsibleTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                aria-expanded={isOpen}
                                className={`relative h-9 w-full justify-start gap-2.5 rounded-md px-2.5 text-[13px] motion-reduce:transition-none ${
                                  active
                                    ? "bg-accent-soft font-medium text-fg hover:bg-accent-soft hover:text-fg"
                                    : "font-normal text-fg-muted hover:bg-accent hover:text-fg"
                                }`}
                              >
                                {active ? (
                                  <span
                                    aria-hidden="true"
                                    className="absolute top-1/2 left-0 h-4 w-[2px] -translate-y-1/2 rounded-full bg-primary"
                                  />
                                ) : null}
                                <Icon
                                  name={item.icon}
                                  className={`size-4 shrink-0 ${active ? "text-primary" : "text-fg-muted"}`}
                                />
                                <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                                {item.id === "support" ? <SupportSidebarUnreadBadge /> : null}
                                <Icon
                                  name="chevron-down"
                                  className={cn(
                                    "ml-auto size-3.5 shrink-0 text-fg-subtle transition-transform duration-150 motion-reduce:transition-none",
                                    isOpen ? "rotate-0" : "-rotate-90",
                                  )}
                                />
                              </Button>
                            </CollapsibleTrigger>
                            <CollapsibleContent>
                              <ul
                                className="mt-1 ml-4 space-y-0.5 border-l border-border pl-2.5"
                                aria-label={`${item.label} pages`}
                              >
                                {item.children?.map((child) => {
                                  const childActive = activeChild?.href === child.href;
                                  return (
                                    <li key={child.href}>
                                      <Button
                                        asChild
                                        variant="ghost"
                                        className={`h-8 w-full justify-start gap-2 rounded-md px-2.5 text-xs ${
                                          childActive
                                            ? "bg-accent-soft font-medium text-fg hover:bg-accent-soft hover:text-fg"
                                            : "text-fg-muted hover:bg-accent hover:text-fg"
                                        }`}
                                      >
                                        <Link
                                          href={child.href}
                                          onClick={onNavigate}
                                          aria-current={childActive ? "page" : undefined}
                                        >
                                          <Icon
                                            name={child.icon}
                                            className={`size-3.5 shrink-0 ${
                                              childActive ? "text-primary" : "text-fg-muted"
                                            }`}
                                          />
                                          {child.label}
                                        </Link>
                                      </Button>
                                    </li>
                                  );
                                })}
                              </ul>
                            </CollapsibleContent>
                          </Collapsible>
                        </li>
                      );
                    }

                    return (
                      <li key={item.id}>
                        <SidebarLink
                          item={item}
                          active={active}
                          collapsed={collapsed}
                          onNavigate={onNavigate}
                        />
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      </nav>
      {footer}
    </div>
  );
}

type SidebarLinkProps = {
  item: PlatformNavItem;
  active: boolean;
  collapsed: boolean;
  onNavigate?: () => void;
};

/**
 * Description: Compose a navigation link and its optional collapsed-mode tooltip.
 * Input: Registry item, route match, collapsed layout state, and navigation callback.
 * Output: Accessible link with persistent current-page and planned indicators.
 * Use case: Non-expandable sidebar items and collapsed icon rail mode.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-15
 * Last modified: 2026-12-02
 */
function SidebarLink({ item, active, collapsed, onNavigate }: SidebarLinkProps) {
  const planned = item.status === "planned";
  const link    = (
    <Button asChild variant="ghost" className={`relative h-9 w-full gap-2.5 rounded-md text-[13px] motion-reduce:transition-none ${collapsed ? "justify-center px-0" : "justify-start px-2.5"} ${active ? "bg-accent-soft font-medium text-fg hover:bg-accent-soft hover:text-fg" : "font-normal text-fg-muted hover:bg-accent hover:text-fg"}`}>
      <Link href={item.href} onClick={onNavigate} aria-current={active && (collapsed || !item.children) ? "page" : undefined}>
        {active ? <span aria-hidden="true" className="absolute top-1/2 left-0 h-4 w-[2px] -translate-y-1/2 rounded-full bg-primary" /> : null}
        <Icon name={item.icon} className={`size-4 shrink-0 ${active ? "text-primary" : "text-fg-muted"}`} />
        <span className={collapsed ? "sr-only" : "min-w-0 flex-1 truncate"}>{item.label}{planned ? <span className="sr-only"> (coming soon)</span> : null}</span>
        {item.id === "support" && !collapsed ? <SupportSidebarUnreadBadge /> : null}
        {planned && !collapsed ? <Badge aria-hidden="true" variant="outline" className="ml-auto h-4 shrink-0 rounded px-1.5 py-0 text-[10px] font-normal text-fg-subtle">Soon</Badge> : null}
      </Link>
    </Button>
  );

  if (!collapsed) return link;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={10}>{item.label}{planned ? " · Coming soon" : null}</TooltipContent>
    </Tooltip>
  );
}
