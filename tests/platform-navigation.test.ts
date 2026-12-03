import { describe, expect, it } from "vitest";
import { getInitials } from "@/app/platform/(console)/_components/initials";
import {
  filterNavSections,
  findActiveNavChild,
  findActiveNavItem,
  getNavItem,
  isNavItemActive,
  PLATFORM_NAV_ITEMS,
  PLATFORM_NAV_SECTIONS,
} from "@/app/platform/(console)/navigation";

describe("the platform navigation", () => {
  it("groups Tenant Management into its own section after Overview", () => {
    expect(PLATFORM_NAV_SECTIONS.map((section) => ({
      id: section.id,
      label: section.label,
      items: section.items.map((item) => item.id),
    }))).toEqual([
      { id: "overview", label: "Overview", items: ["dashboard"] },
      { id: "tenant-management", label: "Tenant management", items: ["tenants"] },
      { id: "platform-management", label: "Platform management", items: ["roles", "users", "notifications", "subscriptions"] },
      { id: "system", label: "System", items: ["settings", "support"] },
    ]);
  });

  it("has one item per id, each under /platform/", () => {
    const ids = PLATFORM_NAV_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of PLATFORM_NAV_ITEMS) {
      expect(item.href).toMatch(/^\/platform\/[a-z-]+$/);
      expect(getNavItem(item.id)).toBe(item);
    }
  });

  it("offers dashboard, tenant management, roles, sub-platform owners, notifications, subscriptions, settings and support", () => {
    const available = PLATFORM_NAV_ITEMS.filter((item) => item.status === "available");
    expect(available.map((item) => item.id)).toEqual(["dashboard", "tenants", "roles", "users", "notifications", "subscriptions", "settings", "support"]);
  });

  it("gates each managed module by its privilege (role-privilege-management.md, Navigation)", () => {
    expect(getNavItem("tenants").permission).toBe("platform.tenants.view");
    expect(getNavItem("roles").permission).toBe("platform.roles.view");
    expect(getNavItem("users").permission).toBe("platform.users.view");
    expect(getNavItem("notifications").permission).toBe("platform.notifications.view");
    expect(getNavItem("subscriptions").permission).toBe("platform.subscriptions.view");
    expect(getNavItem("support").permission).toBe("platform.support.view");
    expect(getNavItem("dashboard").permission).toBeUndefined();
    expect(getNavItem("settings").children?.map((child) => [child.href, child.permission])).toEqual([
      ["/platform/settings/appearance", undefined],
      ["/platform/settings/security", undefined],
      ["/platform/settings/modules", "platform.modules.manage"],
      ["/platform/settings/notifications", "platform.notifications.settings"],
    ]);
    expect(getNavItem("support").children?.map((child) => [child.href, child.permission])).toEqual([
      ["/platform/support", undefined],
      ["/platform/support/tickets", undefined],
      ["/platform/support/settings", "platform.support.config"],
    ]);
  });
});

describe("filterNavSections", () => {
  const ids = (permissions: string[]) =>
    filterNavSections(permissions).flatMap((section) => section.items.map((item) => item.id));

  it("shows only ungated items without privileges", () => {
    expect(filterNavSections([]).map((section) => section.id)).toEqual([
      "overview", "system",
    ]);
    expect(ids([])).toEqual(["dashboard", "settings"]);
    const settings = filterNavSections([]).flatMap((section) => section.items).find((item) => item.id === "settings");
    expect(settings?.children?.map((child) => child.label)).toEqual(["Appearance", "Security & 2FA"]);
  });

  it("adds each gated item and child only with its privilege", () => {
    expect(filterNavSections(["platform.tenants.view"]).map((section) => section.id)).toEqual([
      "overview", "tenant-management", "system",
    ]);
    expect(ids(["platform.tenants.view"])).toEqual(["dashboard", "tenants", "settings"]);
    expect(ids(["platform.roles.view", "platform.users.view", "platform.notifications.view", "platform.subscriptions.view", "platform.support.view"])).toEqual([
      "dashboard", "roles", "users", "notifications", "subscriptions", "settings", "support",
    ]);
    const settings = filterNavSections(["platform.modules.manage", "platform.notifications.settings"])
      .flatMap((section) => section.items)
      .find((item) => item.id === "settings");
    expect(settings?.children?.map((child) => child.label)).toEqual([
      "Appearance",
      "Security & 2FA",
      "Modules",
      "Notifications",
    ]);
  });

  it("picks the longest matching child link via findActiveNavChild", () => {
    const notifications = getNavItem("notifications");
    expect(findActiveNavChild("/platform/notifications", notifications)?.href).toBe("/platform/notifications");
    expect(findActiveNavChild("/platform/notifications/new", notifications)?.href).toBe("/platform/notifications/new");
    expect(findActiveNavChild("/platform/notifications/inbox", notifications)?.href).toBe("/platform/notifications/inbox");
    expect(findActiveNavChild("/platform/notifications/some-uuid", notifications)?.href).toBe("/platform/notifications");
  });

  it("finds the active item only among the visible ones when asked", () => {
    const visible = filterNavSections([]).flatMap((section) => section.items);
    expect(findActiveNavItem("/platform/tenants/abc", visible)).toBeUndefined();
    expect(findActiveNavItem("/platform/tenants/abc")?.id).toBe("tenants");
  });
});

describe("isNavItemActive", () => {
  const tenants = getNavItem("tenants");

  it.each([
    ["/platform/tenants", true],
    ["/platform/tenants/", true],
    ["/platform/tenants//", true],
    ["/platform/tenants/abc", true],
    ["/platform/tenants/abc/edit", true],
    // Matched on whole segments only.
    ["/platform/tenantsx", false],
    ["/platform/tenants-archive", false],
    ["/platform", false],
    ["/platform/", false],
    ["/", false],
    ["", false],
    ["/platform/dashboard", false],
    ["/tenants", false],
    ["/other/platform/tenants", false],
  ])("for Tenant Management on %j: %s", (pathname, expected) => {
    expect(isNavItemActive(tenants, pathname)).toBe(expected);
  });
});

describe("findActiveNavItem", () => {
  it.each([
    ["/platform/dashboard", "dashboard"],
    ["/platform/dashboard/", "dashboard"],
    ["/platform/roles", "roles"],
    ["/platform/subscriptions/plans/1", "subscriptions"],
    ["/platform/settings", "settings"],
    ["/platform/settings/appearance", "settings"],
    ["/platform/support/", "support"],
  ])("finds the item for %j", (pathname, id) => {
    expect(findActiveNavItem(pathname)?.id).toBe(id);
  });

  it.each(["/platform", "/platform/login", "/platform/dashboardx", "/"])(
    "finds none for %j",
    (pathname) => {
      expect(findActiveNavItem(pathname)).toBeUndefined();
    },
  );
});

describe("getInitials", () => {
  it.each([
    ["owner", "OW"],
    ["Owner", "OW"],
    ["jane.doe", "JD"],
    ["jane_doe", "JD"],
    ["jane-doe", "JD"],
    ["jane doe smith", "JD"],
    ["  jane   doe ", "JD"],
    ["a", "A"],
    ["x.", "X"],
    [".x", "X"],
    ["", "?"],
    ["._- ", "?"],
  ])("turns %j into %j", (name, expected) => {
    expect(getInitials(name)).toBe(expected);
  });
});
