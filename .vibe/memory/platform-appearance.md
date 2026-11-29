# Platform Appearance

## Overview and current change

The Platform Panel uses the control-plane database for independent Platform Owner
appearance preferences. This follow-up fixes Apply to All for the initiating
account and adds responsive content width preferences. Implementation and checks
are complete on the isolated codex/fix-appearance-global-width branch.

## Business rules and flow

- Resolve a valid personal override, then the platform default, then the
  application default. The default is Light / Emerald / Default Width.
- Apply to Me writes only the authenticated owner's complete selected appearance.
- Apply to All atomically saves the platform default and updates the initiating
  owner's existing personal override to the same selected appearance. When that
  owner has no override, they inherit the new default. Other owners' overrides
  remain intact. The confirmation must explicitly describe this impact.
- Default Theme to Me removes only that owner's override. Default Theme to All
  resets only the global setting; all personal overrides remain intact.
- Width options: Default Width keeps the existing 96rem console cap; Full Width
  fills the available content area; Focused Width caps it at 72rem. All options
  retain mobile gutters and responsive navigation. Form-specific readability
  limits remain where appropriate, while Appearance supports a full-width view.
- Draft controls and previews do not change the active workspace until saved.
- Validate before saving, prevent duplicate submissions, and preserve selections
  and error feedback on failure. Reload once, only after a confirmed save.
- Carry a whitelisted, account-bound success notice across the successful reload.

## Architecture, persistence and authorization

Appearance values are centralized in src/lib/appearance/preferences.ts. Prisma
stores a unique personal record in platform_owner_appearances and a singleton
platform default in platform_appearance. Width is added by an additive migration
with a default that preserves existing records. The server derives the owner from
the cookie-backed authenticated session. Global changes require the persisted
can_manage_appearance permission. Input validation, origin checks, session expiry,
account-switch guards, transaction rollback and audit logging remain enforced.
Every appearance write locks the initiating owner for update and its session for
share before modifying preferences. This serializes personal/global writes for
the same owner, including an override created concurrently with Apply to All.

ThemeRoot renders database preferences on the server and broadcasts only a refresh
signal between tabs. Background refresh does not extend the session idle timeout.
ConsoleShell consumes the resolved width for the available main content area.
No shared browser setting is an authoritative appearance preference.

The save controller in settings/appearance/save-and-reload.ts validates both the
returned state and the confirmed operation, so an unchanged personal override or
unexpected response cannot trigger a successful reload. It holds its duplicate
submission guard through navigation. A native beforeunload handler protects dirty
drafts and bypasses the warning once a commit is confirmed. The server-rendered
success notice uses whitelisted notice codes and noticeOwner matched to the
authenticated session; the client consumes only those query parameters without
another request. Preference or session data is never stored in that notice.

## Resolved-bug history and decisions

- 2026-10-14: Initial appearance module introduced personal/global separation,
  Light/Dark/System, six accents, safe resets, session guards and server rendering.
- 2026-10-14: Investigation confirmed Apply to All updated the global record but
  returned the initiating owner's higher-priority, unchanged personal override.
  The follow-up updates only that owner's existing override in the same
  transaction, preserving all other owners' customization and global isolation.
- 2026-10-14: The user's explicit successful-save reload requirement takes
  precedence over the repository's general guideline against full-page reloads.

## Verification and limitations

The combined suite passed: 1,062 tests passed and one existing test was skipped.
Coverage includes persistence/permission/concurrency and rollback regressions,
strict width parsing and migration compatibility, server-rendered widths across
pages and refreshes, owner-bound feedback, and 33 save/reload helper cases.
TypeScript, lint, production build and Git diff checks passed. The additive width
migration was applied to the local development database. Browser visual preview
access was declined earlier in this chat; visual automation was not attempted
again and no alternative UI automation surface was used.

## shadcn/ui migration requested 2026-10-15

Migrate Appearance's layout, status badges, buttons, and all selection groups to
the shared shadcn/ui components. Use controlled RadioGroup choices with visible
labels, descriptions and focus states for accent, theme, content width and apply
scope. Preserve the complete draft, saved-state comparison, account remounts,
pending guards, permission checks, confirmation wording and success-only reload
controller. The existing Appearance provider remains the single source of truth
for all theme tokens; no new selector or persistence mechanism is introduced.
The decorative miniature previews intentionally show draft light/dark palettes
independently of the active workspace and must retain their width illustrations.

The migrated Appearance controls now use the shared Card, Badge, Button, Label
and Radix-backed RadioGroup components. Theme and width previews are labelled
choices with visible selected borders; swatches show a contrasting selection
indicator and use the light/dark preset values from the existing accent registry.
Scope selection preserves permission restrictions. Every control remains
disabled during a save, with drafts and errors retained on failure.

ThemeRoot's ThemePortalProvider, introduced by the shared component foundation,
places Dialog and menu overlays inside the active Appearance scope. Portals
therefore inherit the same mode, brand and semantic tokens as the console;
they do not create or persist independent theme state.

The bounded pages migration passed TypeScript, lint and Git diff checks in its
isolated Docker workspace. Combined business tests and rendered verification are
owned by the parent migration task, so those results must be recorded after
integration rather than inferred from static checks.

- 2026-10-15: Migrated Appearance presentation to the shared shadcn/ui system,
  retaining saved state, drafts, all width choices and success-only reloads.


Integrated migration verification: the combined 1,062-test suite passed with one
existing skip, including Appearance persistence/permissions/concurrency, width
restoration, owner-bound notices and the success-only reload controller. Final
UI contracts, lint, TypeScript and production build pass. Actual rendered checks
for Light/Dark/System, six accents, portals and responsive layouts were blocked
by Browser Use's origin gate. On 2026-10-15 the user explicitly instructed
"skip browser verification". Automated validation is complete and integration
proceeds under that revised requirement; browser results are not claimed.

## CLAUDE.md compliance audit (requested 2026-10-15)

### Findings

- The application default was Light / Emerald; CLAUDE.md requires shadcn's
  official black-and-white neutral appearance by default.
- The base palette (canvas/surface/line/fg tokens) was a blue-grey slate scale.
- The Appearance page is a settings page with several sections but had no
  secondary menu.
- Several files used compact one-line functions and long lines (appearance
  settings, theme root, preferences, preview) and some functions had no full
  doc block; the miniature previews hard-coded their own colours.

### Decisions and behaviour after this change

- New accent `neutral` (label "Neutral": #171717 in light, #e5e5e5 in dark),
  listed first. The application default becomes Light / Neutral / Default
  Width, used by "Default Theme to Me/All" and when nothing is saved.
- Additive migration adds `neutral` to the `appearance_accent` enum. Saved
  personal and platform defaults are NOT rewritten: an owner who saved another
  accent keeps it until they apply or reset.
- The base tokens follow shadcn's neutral scale in light and dark (white cards,
  near-white canvas, neutral greys, near-black text); status colours unchanged.
- Previews render inside their own `platform-theme` light/dark scope and use
  the theme tokens instead of hard-coded colours.
- A sidebar secondary menu lists Currently saved, Accent color, Interface
  theme, Content width and Preview with scroll-spy.
- "Discard changes" asks for confirmation when there is an unsaved selection.
- The success-only reload after saving stays (the owner's earlier explicit
  requirement overrides the general no-full-reload rule).

### Change history

- 2026-10-15: Recorded the CLAUDE.md compliance requirements (neutral default,
  shadcn neutral tokens, token-based previews, secondary menu, readability).
- 2026-10-15: Implemented: `neutral` accent first in ACCENT_OPTIONS and the
  default (Light/Neutral/Default Width); Prisma enum + migration
  `20261015120000_appearance_neutral_accent` (applied to the dev database);
  globals.css base tokens switched to shadcn's neutral scale (light canvas and
  cards white, neutral greys; dark #0a0a0a/#171717); previews rendered in
  their own `platform-theme` light/dark scope from tokens; settings page
  rewritten readably with a sidebar secondary menu and a Discard confirmation;
  theme-root and preferences reformatted with full doc blocks; the global
  reset notice now says "Light, Neutral, and Default Width".
- Saved data on the dev database at the time: platform default system/rose and
  one personal light/emerald override; they are kept, so those accounts see
  their saved accent until they apply or reset.
- 2026-10-15: Code-quality pass (CLAUDE.md): every function in this module's
  frontend and backend files now has the full doc block (Description, Input,
  Output, Use case, Author, Created, Last modified; "Created: X. Last modified:
  Y." one-liners split into two lines); consecutive single-line const/let
  declarations have their "=" vertically aligned (typed and untyped
  declarations are aligned in separate groups).
- 2026-10-15: Verification of the compliance pass: TypeScript (including tests)
  and ESLint (zero warnings) pass; the full Vitest suite passes in the app
  container: 37 files, 1136 tests, 1 pre-existing localhost-only skip.

## RBAC: privilege replaces the column (2026-10-16)

- `platform_owners.can_manage_appearance` was dropped by the rbac migration.
  Global apply/reset now needs the `platform.appearance.manage_global`
  privilege, resolved from the owner's role (Master Platform, or a custom role
  storing the key) minus a platform-wide disabled `platform.appearance`
  module (role-privilege-management.md). `canManageGlobal` in the appearance
  state is computed the same way.
- In `saveAppearance` the privilege is resolved inside the existing
  transaction, after the exclusive owner row lock and the shared session lock,
  so a role change of that owner waits for the save. Personal appearance stays
  available to every signed-in owner.
- Migration mapping: owners whose flag was true got "Legacy Platform Owner"
  (with the privilege); owners whose flag was false got "Legacy Platform
  Owner (personal appearance)" (without it).

### Change history

- 2026-10-16: Replaced `canManageAppearance` with the
  `platform.appearance.manage_global` privilege; tests now model
  personal-only owners as a custom role without that key.

## RBAC enforcement (2026-10-16)

- `updateAppearanceAction` with scope `global` first calls
  `authorizePlatformAction("platform.appearance.manage_global", { ipAddress })`
  so a refusal is audited (`authz.denied`); the service keeps its
  in-transaction privilege check. Personal scope needs no privilege.
- The UI's `canManageGlobal` comes from the same privilege (resolved by the
  service from the owner's role).
- Change history: 2026-10-16 — audited privilege check in the action.

## Natural Black UI Redesign (2026-11-29)

- `DEFAULT_APPEARANCE` in `src/lib/appearance/preferences.ts` changed to
  `{ theme: "dark", accent: "neutral", width: "default" }`. Existing saved DB
  overrides (`light`/`system`/accents) remain untouched and functional.
- `ThemeRoot` (`src/app/platform/theme-root.tsx`) forces the dark Natural Black
  base class on `/platform/login` while still honoring the DB-resolved `accent`
  color dynamically; authenticated console routes follow the resolved theme
  (`dark` / `light` / `system`).
- `src/app/globals.css` adds scoped `.platform-theme` Natural Black dark/light
  surface tokens (`--canvas`, `--sidebar`, `--header`, `--surface`, `--surface-2`,
  `--surface-elevated`, `--surface-input`, `--surface-hover`, `--line-strong`,
  `--card-shadow`, `--popover-shadow`, contrast/forced-colors media queries, and
  native scrollbar fallback rules) without altering `.workspace-theme`.
- `feedback.ts`, `appearance-settings.tsx`, and `theme-preview.tsx` updated for
  `"Dark, Neutral, and Default Width"` reset copy and layered sidebar/header
  preview fidelity.
