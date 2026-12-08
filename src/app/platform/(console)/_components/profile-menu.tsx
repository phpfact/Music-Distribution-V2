"use client";

import Link from "next/link";
import { useState } from "react";
import { logoutAction } from "@/app/platform/actions";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getNavItem } from "../navigation";
import { Avatar } from "./avatar";
import { Icon } from "./icons";
import { SignOutButton } from "./sign-out-button";

type ProfileMenuProps = {
  username: string;
  /** Optional display name of the signed-in owner (falls back to username). */
  fullName?: string | null;
  /** Optional profile photo URL if available for the signed-in owner. */
  avatarUrl?: string | null;
  /** The owner's role name (or "No active role"), shown in the account menu. */
  roleLabel: string;
};

/**
 * Description: Render the owner's account menu with circular avatar, display name, and username.
 * Input: The signed-in owner's username, optional full name/profile photo, and role label.
 * Output: A trigger with circular initials/photo avatar and name; a dropdown showing
 *   the avatar, full name, username, role, settings links, and sign-out action.
 * Use case: The console top bar on every page.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-12-08
 */
export function ProfileMenu({ username, fullName, avatarUrl, roleLabel }: ProfileMenuProps) {
  const [open, setOpen] = useState(false);
  const trimmedName     = fullName?.trim() || null;
  const displayName     = trimmedName ?? username;

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            aria-label="Account menu"
            className="h-8 max-w-full gap-2 rounded-md px-1.5 text-fg hover:bg-accent sm:pr-2"
          >
            <Avatar name={displayName} src={avatarUrl} size="sm" />
            <span className="hidden max-w-[10rem] truncate text-xs font-medium sm:block">
              {displayName}
            </span>
            <Icon
              name="chevron-down"
              className={`size-3.5 shrink-0 text-fg-muted motion-safe:transition-transform ${open ? "rotate-180" : ""}`}
            />
          </Button>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="end" sideOffset={8} className="w-64">
          <DropdownMenuLabel className="p-2 font-normal">
            <div className="flex items-center gap-2.5">
              <Avatar name={displayName} src={avatarUrl} size="md" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-[11px] text-muted-foreground">Signed in as</p>
                <p className="truncate text-sm font-medium text-fg">{displayName}</p>
                {trimmedName ? (
                  <p className="truncate text-xs text-muted-foreground">@{username}</p>
                ) : null}
                <p className="truncate text-xs text-muted-foreground">{roleLabel}</p>
              </div>
            </div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href={getNavItem("settings").href}>
              <Icon name="settings" className="size-4 shrink-0" />
              Platform settings
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href="/platform/settings/security">
              <Icon name="shield-check" className="size-4 shrink-0" />
              Security &amp; 2FA
            </Link>
          </DropdownMenuItem>
          <form action={logoutAction}>
            <SignOutButton menuItem />
          </form>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Portalled menus mount in the browser. Preserve a real Server Action
          form in initial HTML for browsers with JavaScript disabled. */}
      <noscript>
        <form action={logoutAction}>
          <SignOutButton />
        </form>
      </noscript>
    </>
  );
}
