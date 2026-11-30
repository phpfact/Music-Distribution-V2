/**
 * Unit & UI component contract tests for Platform Owner shared Date Range
 * Filtering (src/lib/platform/date-range.ts, date-range-filter.tsx) and
 * Consolidated Entity Widgets (consolidated-entity-widget.tsx).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { rbacListHref, parseRbacListQuery, hasRbacFilters } from "@/components/rbac/list-href";
import { registrationListHref } from "@/components/registrations/list-href";
import {
  applyDateRangeSearchParams,
  formatDateRangeSummary,
  hasDateRangeFilter,
  parseDateRangeParams,
  toUtcDateRangeBounds,
  validateDateRange,
} from "@/lib/platform/date-range";
import { parseTenantListQuery } from "@/lib/tenants/rules";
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

import {
  ConsolidatedEntityWidget,
  computeStatusSegments,
  resolveEntityStatusLabel,
} from "@/app/platform/(console)/_components/consolidated-entity-widget";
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

describe("ConsolidatedEntityWidget", () => {
  it("computes accurate non-zero segment proportions without division-by-zero", () => {
    expect(computeStatusSegments([{ status: "active", count: 0 }, { status: "suspended", count: 0 }], 0)).toStrictEqual([]);

    const segments = computeStatusSegments(
      [
        { status: "active", count: 950 },
        { status: "pending", count: 180 },
        { status: "suspended", count: 120 },
        { status: "failed", count: 0 },
      ],
      1250,
    );
    expect(segments.map((s) => ({ status: s.status, count: s.count, percentText: s.percentText }))).toStrictEqual([
      { status: "active", count: 950, percentText: "76" },
      { status: "pending", count: 180, percentText: "14" },
      { status: "suspended", count: 120, percentText: "9.6" },
    ]);
  });

  it("renders title, total, 6+ statuses, proportional progress bar, unknown dynamic statuses, and zero clickable drilldown controls", () => {
    const html = renderToStaticMarkup(
      createElement(ConsolidatedEntityWidget, {
        title: "Tenants",
        totalLabel: "Total tenants",
        icon: "building-2",
        total: 12,
        statuses: [
          { status: "active", count: 6 },
          { status: "pending", count: 2 },
          { status: "provisioning", count: 1 },
          { status: "failed", count: 1 },
          { status: "suspended", count: 1 },
          { status: "deprovisioning", count: 0 },
          { status: "under_review", count: 1 },
        ],
      }),
    );

    expect(html).toContain("Tenants");
    expect(html).toContain("12");
    expect(html).toContain("Total tenants");
    expect(html).toContain("Active");
    expect(html).toContain("Pending");
    expect(html).toContain("Setting up");
    expect(html).toContain("Setup failed");
    expect(html).toContain("Suspended");
    expect(html).toContain("Removing");
    // Dynamic status fallback formatting: "under_review" -> "Under review"
    expect(html).toContain("Under review");
    expect(resolveEntityStatusLabel("under_review")).toBe("Under review");

    expect(html).toContain('data-testid="status-progress-bar"');
    expect(html).toContain('data-status-segment="active"');
    expect(html).toContain('data-status-segment="under_review"');
    // Zero-count status must stay visible in the breakdown legend but not render a sliver segment in the progress bar.
    expect(html).toContain('data-status-item="deprovisioning"');
    expect(html).not.toContain('data-status-segment="deprovisioning"');
    // Strictly display-only (no clickable buttons/dialogs).
    expect(html).not.toContain("<button");
  });

  it("renders an empty progress bar track cleanly when total is zero or null", () => {
    const zeroHtml = renderToStaticMarkup(
      createElement(ConsolidatedEntityWidget, {
        title: "Roles",
        totalLabel: "Total roles",
        total: 0,
        statuses: [
          { status: "active", count: 0 },
          { status: "disabled", count: 0 },
        ],
      }),
    );
    expect(zeroHtml).toContain('data-testid="status-progress-bar-empty"');
    expect(zeroHtml).not.toContain('data-testid="status-progress-bar"');

    const nullHtml = renderToStaticMarkup(
      createElement(ConsolidatedEntityWidget, {
        title: "Tenants",
        totalLabel: "Total Tenants",
        total: null,
        statuses: null,
        unavailableNote: "Couldn't load",
      }),
    );
    expect(nullHtml).toContain("—");
    expect(nullHtml).toContain("Couldn&#x27;t load");
    expect(nullHtml).toContain('data-testid="status-progress-bar-empty"');
  });

  it("applies shadcn card styling, hover breakdown popover, and overflow guards", () => {
    const sixStatusHtml = renderToStaticMarkup(
      createElement(ConsolidatedEntityWidget, {
        title: "Tenants",
        totalLabel: "Total tenants",
        total: 6,
        statuses: [
          { status: "active", count: 1 },
          { status: "pending", count: 1 },
          { status: "provisioning", count: 1 },
          { status: "failed", count: 1 },
          { status: "suspended", count: 1 },
          { status: "deprovisioning", count: 1 },
        ],
      }),
    );
    expect(sixStatusHtml).toContain("min-w-0");
    expect(sixStatusHtml).toContain("@container/card");
    expect(sixStatusHtml).toContain('role="tooltip"');
    expect(sixStatusHtml).toContain("group-hover/widget:opacity-100");
    expect(sixStatusHtml).not.toContain("Hover for breakdown");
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
