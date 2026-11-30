/**
 * Unit & UI component contract tests for Platform Owner shared Date Range
 * Filtering (src/lib/platform/date-range.ts, date-range-filter.tsx) and
 * separated individual summary widgets (StatCard, RolesSummary, SubUsersSummary,
 * RegistrationSummaryCards).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { rbacListHref, parseRbacListQuery, hasRbacFilters } from "@/components/rbac/list-href";
import { RolesSummary, SubUsersSummary } from "@/components/rbac/rbac-summary";
import { registrationListHref } from "@/components/registrations/list-href";
import { RegistrationSummaryCards } from "@/components/registrations/registration-summary";
import {
  applyDateRangeSearchParams,
  formatDateRangeSummary,
  hasDateRangeFilter,
  parseDateRangeParams,
  toUtcDateRangeBounds,
  validateDateRange,
} from "@/lib/platform/date-range";
import { parseTenantCountSource, parseTenantListQuery } from "@/lib/tenants/rules";
import { tenantFilterHref, tenantListHref } from "@/app/platform/(console)/tenants/list-query";
import { parseRegistrationListQuery } from "@/lib/workspace/rules";
import {
  parseRoleListQuery,
  parseSubUserListQuery,
} from "@/lib/authz/management-model";

const { routerReplace } = vi.hoisted(() => ({ routerReplace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace, push: vi.fn() }),
}));

import { StatCard } from "@/app/platform/(console)/_components/stat-card";
import {
  buildDateRangeHref,
  DateRangeFilter,
} from "@/app/platform/(console)/_components/date-range-filter";

describe("date-range validation and UTC boundaries", () => {
  it("handles all four filter combinations without applying any automatic default date restriction", () => {
    const empty = validateDateRange({ from: "", to: "" });
    expect(empty).toStrictEqual({
      ok: true,
      value: { from: "", to: "" },
      bounds: {},
    });
    expect(toUtcDateRangeBounds(empty.ok ? empty.value : null)).toBeUndefined();
    expect(hasDateRangeFilter({ from: "", to: "" })).toBe(false);

    const startOnly = validateDateRange({ from: "2026-11-01", to: "" });
    expect(startOnly.ok).toBe(true);
    if (startOnly.ok) {
      expect(startOnly.bounds.gte?.toISOString()).toBe("2026-11-01T00:00:00.000Z");
      expect(startOnly.bounds.lt).toBeUndefined();
    }

    const endOnly = validateDateRange({ from: "", to: "2026-11-15" });
    expect(endOnly.ok).toBe(true);
    if (endOnly.ok) {
      expect(endOnly.bounds.gte).toBeUndefined();
      // Day immediately after 15 Nov (exclusive upper bound covers all of 15 Nov up to 23:59:59.999Z).
      expect(endOnly.bounds.lt?.toISOString()).toBe("2026-11-16T00:00:00.000Z");
    }

    const both = validateDateRange({ from: "2026-11-01", to: "2026-11-15" });
    expect(both.ok).toBe(true);
    if (both.ok) {
      expect(both.bounds.gte?.toISOString()).toBe("2026-11-01T00:00:00.000Z");
      expect(both.bounds.lt?.toISOString()).toBe("2026-11-16T00:00:00.000Z");
      // Late-night timestamp on 15 Nov is strictly less than lt.
      expect(Date.parse("2026-11-15T23:59:59.999Z") < both.bounds.lt!.getTime()).toBe(true);
      expect(Date.parse("2026-11-16T00:00:00.000Z") < both.bounds.lt!.getTime()).toBe(false);
    }
  });

  it("handles month-end, year rollover, and leap-year validation accurately", () => {
    const yearEnd = validateDateRange({ from: "2026-12-31", to: "2026-12-31" });
    expect(yearEnd.ok).toBe(true);
    if (yearEnd.ok) {
      expect(yearEnd.bounds.gte?.toISOString()).toBe("2026-12-31T00:00:00.000Z");
      expect(yearEnd.bounds.lt?.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    }

    expect(validateDateRange({ from: "2024-02-29", to: "" }).ok).toBe(true);
    expect(validateDateRange({ from: "2025-02-29", to: "" })).toMatchObject({ ok: false, field: "from" });
    expect(validateDateRange({ from: "", to: "2026-02-30" })).toMatchObject({ ok: false, field: "to" });
    expect(validateDateRange({ from: "not-a-date", to: "2026-11-15" })).toMatchObject({ ok: false, field: "from" });
  });

  it("rejects inverted ranges when Start Date is later than End Date", () => {
    const invalid = validateDateRange({ from: "2026-11-16", to: "2026-11-15" });
    expect(invalid).toStrictEqual({
      ok: false,
      error: "Start Date cannot be later than End Date.",
      field: "range",
    });
  });

  it("sanitizes tampered URL parameters without ever exposing an invalid range to backend queries", () => {
    expect(parseDateRangeParams({})).toStrictEqual({ from: "", to: "" });
    expect(parseDateRangeParams({ from: "2026-11-20", to: "2026-11-01" })).toStrictEqual({
      from: "",
      to: "",
    });
    expect(parseDateRangeParams({ from: "garbage", to: "2026-11-15" })).toStrictEqual({
      from: "",
      to: "2026-11-15",
    });
    expect(parseDateRangeParams({ from: ["2026-11-01", "2026-11-05"], to: "2026-11-15" })).toStrictEqual({
      from: "2026-11-01",
      to: "2026-11-15",
    });
  });

  it("formats active date range labels clearly in UTC", () => {
    expect(formatDateRangeSummary({ from: "", to: "" })).toBe("");
    expect(formatDateRangeSummary({ from: "2026-11-01", to: "2026-11-15" })).toBe("01 Nov 2026 – 15 Nov 2026");
    expect(formatDateRangeSummary({ from: "2026-11-01", to: "" })).toBe("From 01 Nov 2026");
    expect(formatDateRangeSummary({ from: "", to: "2026-11-15" })).toBe("Up to 15 Nov 2026");
    expect(formatDateRangeSummary({ from: "2026-11-15", to: "2026-11-15" })).toBe("15 Nov 2026");
  });
});

describe("URL query builders and parsers", () => {
  it("keeps empty queries unchanged for backwards compatibility and preserves valid from/to bounds across filters & pagination", () => {
    expect(parseTenantListQuery({})).toEqual({ q: "", status: "all", page: 1 });
    expect(parseRoleListQuery({})).toEqual({ q: "", status: "all", page: 1 });
    expect(parseSubUserListQuery({})).toEqual({ q: "", status: "all", roleId: null, page: 1 });
    expect(parseRegistrationListQuery({})).toEqual({ q: "", status: "all", page: 1 });
    expect(parseRbacListQuery({})).toEqual({ q: "", status: "all", role: "", page: 1 });

    expect(parseTenantListQuery({ from: "2026-11-01", to: "2026-11-15", page: "2" })).toEqual({
      q: "",
      status: "all",
      page: 2,
      from: "2026-11-01",
      to: "2026-11-15",
    });

    expect(tenantListHref({ q: "acme", status: "active", from: "2026-11-01", to: "2026-11-15", page: 3 })).toBe(
      "/platform/tenants?q=acme&status=active&from=2026-11-01&to=2026-11-15&page=3",
    );
    expect(tenantFilterHref("from=2026-11-01&to=2026-11-15&page=4", { status: "active" })).toBe(
      "/platform/tenants?from=2026-11-01&to=2026-11-15&status=active",
    );

    expect(rbacListHref("/platform/roles", { status: "active", from: "2026-11-01", page: 2 })).toBe(
      "/platform/roles?status=active&from=2026-11-01&page=2",
    );
    expect(hasRbacFilters(parseRbacListQuery({ from: "2026-11-01" }))).toBe(true);

    expect(registrationListHref("/platform/tenants/t1/registrations", { to: "2026-11-15", page: 2 })).toBe(
      "/platform/tenants/t1/registrations?to=2026-11-15&page=2",
    );

    expect(
      buildDateRangeHref("/platform/users", { from: "2026-11-01", to: "2026-11-15" }, { q: "admin", status: "active", page: "5" }),
    ).toBe("/platform/users?q=admin&status=active&from=2026-11-01&to=2026-11-15");

    const params = new URLSearchParams("foo=1&from=2026-11-01");
    applyDateRangeSearchParams(params, { from: "", to: "" });
    expect(params.toString()).toBe("foo=1");
  });
});

describe("Separated individual summary widgets", () => {
  it("renders StatCard as an independent card with label, icon, formatted value, zero/null handling, and zero progress bars", () => {
    const html = renderToStaticMarkup(
      createElement(
        "dl",
        null,
        createElement(StatCard, {
          label: "Total Tenants with a Very Descriptive Label",
          icon: "building-2",
          value: 1234567,
          note: "Registered on your platform",
          details: {
            title: "All tenants",
            calculation: "All tenants: 1,234,567.",
            records: null,
          },
        }),
        createElement(StatCard, {
          label: "Active Tenants",
          icon: "activity",
          value: 0,
          note: "Accounts marked active",
        }),
        createElement(StatCard, {
          label: "Subscription Plans",
          icon: "credit-card",
          value: null,
          note: "Not configured yet",
        }),
      ),
    );

    expect(html).toContain("Total Tenants with a Very Descriptive Label");
    expect(html).toContain("1,234,567");
    expect(html).toContain("Active Tenants");
    expect(html).toContain(">0<");
    expect(html).toContain("Subscription Plans");
    expect(html).toContain("No data");
    expect(html).toContain('data-slot="stat-card-icon"');
    expect(html).not.toContain('data-testid="consolidated-entity-widget"');
    expect(html).not.toContain('data-testid="status-progress-bar"');
    expect(html).not.toContain("via-primary/35");
  });

  it("renders separate independent cards for RolesSummary, SubUsersSummary, and RegistrationSummaryCards with dateRange support", () => {
    const noop = async () => ({ ok: true as const, page: { rows: [], total: 0, page: 1, pageCount: 1, pageSize: 20 } });
    const range = { from: "2026-11-01", to: "2026-11-15" };

    const rolesHtml = renderToStaticMarkup(
      createElement(RolesSummary, {
        counts: { total: 4, active: 3, disabled: 1, usersAssigned: 12 },
        loadRoles: noop,
        loadAssignedUsers: noop,
        dateRange: range,
      }),
    );
    expect(rolesHtml).toContain("Total roles");
    expect(rolesHtml).toContain("Active");
    expect(rolesHtml).toContain("Disabled");
    expect(rolesHtml).toContain("Users assigned");
    expect(rolesHtml).toContain("Holders of roles in period");
    expect(rolesHtml).not.toContain('data-testid="consolidated-entity-widget"');

    const usersHtml = renderToStaticMarkup(
      createElement(SubUsersSummary, {
        counts: { total: 5, active: 4, suspended: 1 },
        nounPlural: "Sub-Platform Owners",
        loadUsers: noop,
        dateRange: range,
      }),
    );
    expect(usersHtml).toContain("Total Sub-Platform Owners");
    expect(usersHtml).toContain("Active");
    expect(usersHtml).toContain("Suspended");
    expect(usersHtml).toContain("Created 01 Nov 2026 – 15 Nov 2026");

    const regHtml = renderToStaticMarkup(
      createElement(RegistrationSummaryCards, {
        summary: { pending: 2, active: 6, suspended: 1, rejected: 1, total: 10 },
        loadRecords: async () => ({ ok: true as const, page: { rows: [], total: 0, page: 1, pageCount: 1, pageSize: 20 } }),
        dateRange: range,
      }),
    );
    expect(regHtml).toContain("Pending");
    expect(regHtml).toContain("Active");
    expect(regHtml).toContain("Suspended");
    expect(regHtml).toContain("Rejected");
    expect(regHtml).toContain("Total");
    expect(regHtml).toContain("grid-cols-1");
  });

  it("preserves optional date bounds on summary TenantCountSource", () => {
    expect(parseTenantCountSource({ kind: "summary", category: "active", from: "2026-11-01", to: "2026-11-15" })).toEqual({
      kind: "summary",
      category: "active",
      from: "2026-11-01",
      to: "2026-11-15",
    });
    expect(parseTenantCountSource({ kind: "summary", category: "all", from: "2026-11-20", to: "2026-11-01" })).toEqual({
      kind: "summary",
      category: "all",
    });
  });
});

describe("DateRangeFilter UI contract", () => {
  it("renders a minimal filter trigger without menu ARIA antipatterns and displays active selected dates", () => {
    const defaultHtml = renderToStaticMarkup(
      createElement(DateRangeFilter, {
        basePath: "/platform/tenants",
        from: "",
        to: "",
      }),
    );
    expect(defaultHtml).toContain('data-testid="date-range-trigger"');
    expect(defaultHtml).toContain(">Filter<");
    expect(defaultHtml).not.toContain('role="menu"');
    expect(defaultHtml).not.toContain('aria-haspopup="menu"');

    const activeHtml = renderToStaticMarkup(
      createElement(DateRangeFilter, {
        basePath: "/platform/tenants",
        from: "2026-11-01",
        to: "2026-11-15",
      }),
    );
    expect(activeHtml).toContain("01 Nov 2026 – 15 Nov 2026");
  });
});
