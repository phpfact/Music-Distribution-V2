# Tenant Dashboard (tenant staff area, `/tenant/...`)

## Overview

- **Name:** Tenant dashboard — the signed-in tenant administrator's area.
- **Purpose:** a professional music-distribution workspace for the tenant's
  own staff, separate from the Platform Owner console and from customers.
- **Status:** implemented 2026-10-15 (first version; business modules are
  static placeholders).

## Decisions confirmed with the owner (2026-10-15)

- Built from scratch on shadcn/ui using the official **dashboard-01** block
  as the exact layout reference (inset sidebar, site header with sidebar
  trigger, four section cards, chart card, table card). Nothing from the
  Platform Owner console shell is reused.
- No fake data: cards show real figures (with details popups) or honest
  "not available yet" states; the chart card shows an empty state until real
  analytics exist; the table shows real recent registrations.
- All URLs under `/tenant/...`.

## Navigation

- Main: Dashboard, Releases, Artists, Labels, Customers, Distribution,
  Analytics, Royalties (placeholders except Dashboard), Registrations
  (owner only, real).
- Secondary: Appearance (`/tenant/settings/appearance`).
- Footer: account menu (name, masked username/email with eye toggle,
  Appearance, Log out).
- Header: sidebar trigger, page title, theme quick switch (Light / Dark /
  System, saves the personal preference) and a link to Appearance.
- Mobile: the shadcn sidebar becomes a Sheet (off-canvas) below 768px.

## Dashboard page

- Welcome heading with the tenant name.
- Cards: Pending approvals (count → popup with the exact pending requests),
  Active customers (count → popup with the exact accounts), Releases and
  Royalties ("Not available yet" — modules not built).
- Chart card "Distribution activity": empty state (no data source yet).
- Table card "Recent registrations": latest 5 real registrations with status,
  link to the Registrations page; empty state when there are none.
- Top secondary menu (Overview, Activity, Recent registrations) with
  scroll-spy (shared SectionedLayout).

## Security

- `src/app/tenant/layout.tsx` and every page/action call `requireTenantUser()`
  (tenant gate + `md_tenant_session` + area `tenant` + active staff user).
- Owner-only pages/actions additionally check the `owner` role on the server.
- Customers can never reach `/tenant/**`: their cookie is path-scoped to
  `/customer` and their session area is `customer`.

## Dependencies

- `workspace-auth.md` (guards/sessions), `customer-registration.md`
  (registrations), `workspace-appearance.md` (theme), `ui-components.md`
  (shadcn sidebar, dashboard block components).

## Change history

- 2026-10-15: Module created — owner decisions recorded before implementation.

- 2026-10-16: Implemented as recorded above. Verified: TypeScript, ESLint (0 warnings), full Vitest suite 40 files / 1174 tests passed (new: workspace-rules, workspace-portal with two real provisioned tenants, workspace-http). Browser-verified on a test tenant created in the Platform Owner panel: welcome, login (errors, wrong password, admin by username/email), tenant dashboard, dark theme switch persisting after reload, customer sign-up (validation, pending login blocked), tenant-admin approval, logout + Back, customer dashboard, customer blocked from /tenant, Platform Owner registrations page (count popup, reject with reason), rejected login -> status page -> review request, Platform Owner suspension ending the active session. Not browser-verified yet: "Apply to everyone" appearance, phone/tablet layouts.
- 2026-10-16: Browser follow-up checks. "Apply selection to everyone" saved the workspace default (Dark + Emerald) and the public /login page of that tenant switched to it at once, while another tenant (mr-arun) stayed Light / Neutral. Phone (375x812) and tablet (768x1024): welcome, sign-up, login, tenant dashboard, mobile sidebar Sheet (closes on navigation), registrations and appearance pages show no horizontal page overflow. Fixes from these checks: the registrations list shows cards below xl (the table hid Status/Actions behind horizontal scroll next to the sidebar on tablets); the reviewer note reads "Approved by …" so a later suspension is not attributed to the approver.

## RBAC (2026-10-16)

- Navigation from `area.authz`: Registrations + "Review registrations" quick
  action with `tenant.registrations.view`; NEW group "Access control" with
  Sub-Tenants (`/tenant/users`, `tenant.users.view`) and Roles & Privileges
  (`/tenant/roles`, `tenant.roles.view`) — pages built by later tasks; the
  planned Catalog/Business modules stay ungated. Account-menu role label =
  role name or "No active role" (`WorkspaceRole.name`).
- Dashboard: the registration cards and the recent-registrations table are
  shown (and read) only with `tenant.registrations.view` — hidden, not "—";
  `NoActiveRoleNotice` when the role is not active.
- The layout renders `PermissionSync` with `tenantFingerprintAction`.
- `WorkspaceUser.isOwner` no longer exists; nothing depends on the master
  role's identity for UI decisions.
- Change history: 2026-10-16 — owner flag replaced by privileges, new nav
  group, role name, no-role notice, PermissionSync.

- 2026-10-16: The "Access control" pages exist now: `/tenant/users`
  (Sub-Tenants: list, `/new`, `/[id]/edit`) and `/tenant/roles` (list,
  `/new`, `/[id]`, `/[id]/edit`), each gated by its `tenant.users.*` /
  `tenant.roles.*` privilege (inline AccessDenied otherwise). They replace the
  `/tenant/[module]` placeholder for these two segments (static routes win;
  the placeholder still serves the planned modules). Details:
  `role-privilege-management.md` → "Workspace RBAC pages".

## Customers module (2026-10-17)

- Navigation: "Customers" in the Business group is a real link to
  `/tenant/customers` (shown only with `tenant.customers.view`); it is no
  longer a planned "coming soon" module. Releases, Artists, Labels,
  Distribution, Analytics and Royalties stay placeholders.
- Dashboard: "Active customers" now counts every active MAIN customer
  (approved sign-ups + customers created by the tenant), opens the exact
  customers in its popup and is shown with `tenant.customers.view`.
  "Pending approvals" and the recent registrations table stay on
  `tenant.registrations.view`. Details: `customer-management.md`.
- Change history: 2026-10-17 — Customers link + Active customers card moved
  to the Customers module.

## Bento Grid Layout & Tenant Storage Allocation Widget (2026-12-08)

- **Bento Grid Dashboard Layout (`/tenant/dashboard`):**
  - The tenant dashboard arranges all active widgets into a responsive 12-column
    Bento Grid (`@5xl/main:grid-cols-12`, single-column on phones, 2-column on
    medium containers) while preserving DOM order and `SectionedLayout`
    scroll-spy navigation (`Overview`, `Storage`, `Activity`, `Recent registrations`).
  - Top Bento row: Overview KPI cluster (`Pending approvals`, `Active customers`,
    `Releases`, `Royalties`) spans `5/12` columns in a 2×2 bento sub-grid beside
    the `7/12` **Tenant storage allocation** bento card (or spans full width when
    the user lacks `tenant.subscription.view`).
  - Bottom Bento row: `Distribution activity` (`5/12` columns, or full width
    without registrations permission) beside `Recent registrations` (`7/12`
    columns, shown only with `tenant.registrations.view`).
- **Tenant Storage Allocation Widget (`tenant.subscription.view` only):**
  - Strictly scoped to the authenticated tenant's own `area.tenant.id` from the
    verified session (`getTenantStorageAnalytics(area.tenant.id)` + ready bucket
    check via `getTenantStorageStatus(area.tenant.id)`).
  - Displays: Total storage allocated (`Plan.storageLimitGb` / override / Unlimited /
    No active plan), Total storage used, Remaining available storage space &
    percentage, a multi-colored segmented allocation bar, an inline theme-aware
    isometric cloud-bucket SVG illustration, and a 5-row file-type breakdown
    (**Images**, **Videos**, **Audio**, **Documents**, **Other** — where **Other**
    combines `other_files` and unified `database_backups`).
  - **Count Transparency:** Clicking Total Storage Used or any category's size/count
    opens `CountDetails` backed by the tenant-scoped Server Action
    `loadTenantStorageObjectsAction(filter)` (authorized with
    `tenant.subscription.view`, ignoring any client tenant ID and returning only
    `auth.area.tenant.id` records without exposing internal system bucket names).
- Change history: 2026-12-08 — Added Bento Grid layout and Tenant Storage
  Allocation widget gated by `tenant.subscription.view`.

## Premium SaaS Bento Grid Redesign (2026-12-08)

- **Scope:** Strictly `/tenant/dashboard` visual redesign using a genuine
  variable-proportion Bento Grid layout (`@5xl/main:grid-cols-12`, tablet
  `@xl/main:grid-cols-6`, single-column mobile) with clean light-first theme
  surfaces (`bg-card`, subtle `border-border/80`, refined shadows) and full
  dark/custom theme compatibility via semantic CSS variables.
- **Removed static music-distribution placeholders:** Replaced `Releases`,
  `Royalties`, and `Distribution activity` placeholder cards with reusable
  generic multi-tenant SaaS core Bento widgets powered by deterministic,
  internally consistent sample demonstration data (`_data/sample-dashboard-data.ts`).
- **Preserved live working widgets (permission-gated):**
  - `TenantStorageWidget` (`tenant.subscription.view`) — real isolated MinIO
    bucket allocation, used/available metrics, 5-category breakdown, and
    `CountDetails` popups.
  - `Pending approvals` & `Recent registrations` (`tenant.registrations.view`)
    and `Active customers` (`tenant.customers.view`) with `CountDetails` popups.
- **New SaaS Core Bento Widgets & Interactive SVG Charts (`_components/`):**
  - **Top Bento Tier (`Overview`):** `Quick actions` (links to real workspace
    routes), `Total Users` (arc gauge + active/growth), `Domains & Notifications`
    (total/active domains, notifications delivered + mini bars), and `Storage
    Snapshot` (live storage metrics when `tenant.subscription.view` is held, or
    consistent demonstration metrics otherwise).
  - **Analytics Tier:** `User Analytics` (Total, Active, Inactive, New, growth %,
    interactive SVG Donut chart) + `Platform Activity Trend` (interactive 7-day
    multi-series SVG Line chart for logins, uploads, downloads, domain/config
    updates) + `Storage Usage Trend` (SVG Area chart + isolated bucket trend) +
    `Monthly Platform Activity` (interactive 6-month SVG Bar chart).
  - **Operations Tier:** `Recent Activity` responsive table (desktop semantic
    table + `@container` mobile stacked card layout with `Activity`, `Performed By`,
    `Date & Time`, `Status`), `Domain & Storage Health` score card, and `Recent
    Notifications` feed.
- Change history: 2026-12-08 — Redesigned `/tenant/dashboard` into a full
  variable-span SaaS Bento Grid with custom accessible SVG Line, Area, Donut,
  and Bar charts, responsive activity table, and preserved live storage & RBAC widgets.
- Change history: 2026-12-08 (Responsive Hardening) — Switched Bento desktop
  thresholds to `@4xl/main` (896px+, working cleanly on 1280px+ laptops with
  expanded sidebar and focused width), added `min-w-0` across all grid/flex
  wrappers and `DashboardShell`, removed `overflow-visible` SVG clipping, and
  improved mobile/tablet adaptive card and table layouts.
- Change history: 2026-12-08 (Upper-Front Storage, Unified Typography & Viewport
  Bento Grid) — Moved live `TenantStorageWidget` + `StorageTrendCard` to Tier 1
  (upper-front above the fold), switched outer Bento grids to standard viewport
  breakpoints (`sm:`, `md:`, `lg:`, `xl:`) for instant Safari/desktop/mobile
  consistency, standardized all card titles (`text-base`), KPIs (`text-2xl`/`text-3xl`),
  and body/labels (`text-sm`/`text-xs`), and rebuilt charts with crisp `12px`
  HTML axis labels so text never shrinks on narrow screens.
