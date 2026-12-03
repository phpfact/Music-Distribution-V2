# Enterprise Support Ticket Management & Real-Time Live Chat System

## Overview
- **Name:** Multi-Tenant Support Ticket Management & Real-Time Private Chat System
- **Purpose:** Provide an integrated, dynamically configurable, multi-tier Support Center with real-time WebSocket private chat across the Platform Console (`/platform/support`), Tenant Staff Workspace (`/tenant/support`), and Customer Portal (`/customer/support`).
- **Business Goal:** Enable dynamic form configuration without code deployments, strict tenant-wise & hierarchy-wise data isolation, full ticket lifecycle/assignment auditing, and reliable real-time messaging with presence, typing indicators, delivery/read receipts, and secure private MinIO AIStor attachments.
- **Current Status:** Implemented & Verified (2026-12-03)

## Features
- **Two-Scope Dynamic Support Configuration:**
  - **Platform Configuration (`/platform/support/settings`):** Managed by authorized Platform Owners (`platform.support.config`). Governs tickets created by Tenant Admins (Scenario 1).
  - **Tenant-Exclusive Configuration (`/tenant/support/settings`):** Managed by each Tenant Admin (`tenant.support.config`). Completely isolated per tenant and governs tickets created within that tenant's domain by Sub-Tenants, Customers, and Sub-Customers (Scenario 2).
  - Supports Categories (create, edit, activate/deactivate, reorder, search, usage count, safe delete restriction), configurable system dropdowns (`priority`, `ticket_type`, `department`), and arbitrary custom fields (`dropdown`, `text`, `textarea`, `number`, `date`) with Redis-backed cached reads and immediate cache invalidation on mutation.
- **Dynamic Ticket Creation & Form Validation:**
  - Tenant Admins, Sub-Tenants, Customers, and Sub-Customers create tickets via dynamically rendered forms driven by the active configuration of their scope.
  - Strict server-side validation against active fields & options, idempotency key deduplication, atomic sequential ticket numbers (`SUP-YYYY-000001`), and automatic session-derived tenant/creator metadata.
- **4-Tier Strict Hierarchy & Data Isolation:**
  - **Scenario 1 (Tenant Admin creator):** Visible and actionable ONLY by that Tenant Admin (creator) and authorized Platform Owners. Strictly hidden from Sub-Tenants, Customers, and Sub-Customers.
  - **Scenario 2 (Sub-Tenant / Customer / Sub-Customer creator):** Visible and actionable by the creator, that Tenant's Tenant Admin (full view, chat, status, assignment access), Main Customer (for their own Sub-Customers' tickets: view & reply), and authorized Platform Owners.
  - **Cross-Tenant Isolation:** Tenant A never accesses Tenant B's tickets, configurations, attachments, or WebSocket channels.
- **Platform Owner Dashboard, Assignment & Lifecycle:**
  - Clickable summary statistics (`Total`, `New`, `Pending`, `In Progress`, `Settled`, `Rejected`, `Unassigned`, `Assigned to Me`, `Unread Conversations`), recently created/updated/awaiting-response views, and server-side paginated/filterable ticket listing.
  - Complete Tenant Information, Ticket Creator Information, Ticket Information, Assignment History, Status History, and immutable Activity Timeline.
  - Status lifecycle: `new`, `pending` (optional/recorded reason visible to requester), `in_progress`, `settled` (mandatory resolution summary), `rejected` (mandatory rejection reason, permanently locked).
  - Controlled Reopening Policy: Settled and Rejected tickets lock chat input; Settled tickets allow creator "Request Reopen" (with reason), and only authorized handlers (Platform Owner, or Tenant Admin in Scenario 2) may reopen a Settled ticket with a recorded reason.
  - Assignment & Chat Access Control: Reassigning a Platform Owner immediately grants the new assignee access and revokes the previous assignee's ticket/WebSocket access unless they hold `platform.support.view_all`.
- **Real-Time Private Chat (`ws` + Redis Pub/Sub + Nginx Reverse Proxy):**
  - Dedicated horizontally scalable Node.js WebSocket server (`ws`) behind Nginx `/ws` reverse proxy (`ws://` in dev, `wss://` in prod) on the same host/port origin.
  - Short-lived host-bound signed WebSocket auth tokens minted by panel-scoped routes (`/platform/api/support/ws-token`, `/tenant/api/support/ws-token`, `/customer/api/support/ws-token`), verified live against DB sessions & ticket authorization.
  - Immutable text + Unicode emoji messages (inline Unicode Emoji Picker inserting at cursor), private MinIO AIStor image/file attachments (tenant bucket without quota block + `md-platform` fallback, magic-byte/MIME validation, `sharp` image re-encoding, optional ClamAV hook, authorized proxy downloads).
  - Exact delivery/read indicators: Sending (spinner), Sent (single grey check on server DB commit), Delivered (double grey check on recipient active session acknowledgement), Read (double blue check only when recipient actively opens/views the conversation).
  - Multi-tab/multi-device Redis presence with 20s heartbeat & 45s TTL expiry (`UserOnline` / `UserOffline` scoped strictly to ticket participants).
  - Throttled real-time typing indicators (`UserTyping` / `UserStoppedTyping`) with automatic server & client timeout cleanup.
  - Automatic integration with existing Notification Engine (`Software Notification` Bell Inbox, `Support Email` SMTP + `Backup` fallback, and `Firebase FCM` Push).

## User & Admin Flow
1. **Configuration:** Platform Owner configures Platform Support fields/categories in `/platform/support/settings`; Tenant Admin configures Tenant-exclusive fields/categories in `/tenant/support/settings`.
2. **Ticket Creation:** User navigates to `/tenant/support/new` or `/customer/support/new`, uploads optional attachments (pre-uploaded safely to AIStor), fills dynamic fields, submits once (with idempotency key), receives `SUP-YYYY-XXXXXX`, and enters real-time chat.
3. **Triage & Assignment:** Platform Owner reviews `/platform/support`, assigns ticket to an active authorized Platform Owner (and Tenant Admin can also manage/assign Scenario 2 tickets), transitions status (`In Progress`, `Pending`, `Settled`, `Rejected`), and chats live.
4. **Live Messaging & Receipts:** Messages persist in PostgreSQL first, broadcast over Redis Pub/Sub -> `ws` private channel `private-support.ticket.<ticketId>`, trigger recipient delivery ack (double grey check), and mark read only upon viewing conversation (double blue check) while updating unread counts in real time.

## Business Rules
1. Inactive categories/options never appear on new ticket forms and are rejected on new ticket submission, while existing tickets retain their original snapshots and display values.
2. Categories and dropdown options referenced by existing tickets cannot be deleted (enforced in service + DB `ON DELETE RESTRICT`); deactivate instead.
3. Uniqueness of category names, field keys, and option values is enforced case-insensitively per `(scope, tenant_id)` / `field_id`.
4. Only `Settled` tickets can receive a creator "Request Reopen" and be reopened by an authorized handler with a recorded reason; `Rejected` tickets remain permanently locked.
5. Chat messages are strictly immutable (no user or admin deletion) to preserve audit integrity.
6. Support attachment uploads check the tenant's unified storage quota (allowing expired-subscription tenants to upload if their byte allocation has capacity), fall back to `md-platform` when a tenant bucket is unavailable/suspended, and count toward `tenants.storage_used_bytes` and Storage Analytics once committed/attached (`status = "attached"`). Temporary `pending` attachments are never counted in storage analytics.
7. Reassigning a ticket immediately revokes previous assignee's WebSocket subscription and ticket access unless they hold `platform.support.view_all`.

## Validations
- **Frontend & Backend Parity:** Shared pure rules module (`src/lib/support/rules.ts`) validates subject, description, dynamic field types (`dropdown`, `text`, `textarea`, `number`, `date`), required flags, active option membership, message lengths (1–5000 chars), reasons/summaries, and attachment MIME/magic-bytes/size.
- **XSS Safety:** All messages, subjects, descriptions, and metadata are plain text rendered safely via React text nodes (no `dangerouslySetInnerHTML`, no HTML execution).
- **File Security:** Magic-byte sniffing, extension vs content match, executable blocking, `sharp` re-encoding for images (PNG/JPEG/WebP/GIF), SHA-256 checksum, private AIStor storage, optional ClamAV scan hook (`CLAMAV_HOST`), authenticated download endpoints.

## Database (`prisma/control/schema.prisma`)
- `support_settings`, `support_categories`, `support_form_fields`, `support_field_options`
- `support_ticket_sequences`, `support_tickets`, `support_ticket_field_values`
- `support_ticket_assignments`, `support_ticket_status_history`, `support_ticket_activities`
- `support_messages`, `support_message_receipts`, `support_attachments`
- RBAC mirrors updated in `platform_permissions` (control DB) and `permissions` (tenant DB).

## APIs & Server Actions
- Panel-scoped WS token endpoints: `/platform/api/support/ws-token`, `/tenant/api/support/ws-token`, `/customer/api/support/ws-token`
- Panel-scoped ticket/message/attachment REST routes:
  - `/<panel>/api/support/attachments` (`POST` upload) & `/<panel>/api/support/attachments/[id]` (`GET` authorized download, `DELETE` pending pre-submit removal)
  - `/<panel>/api/support/tickets/[id]/messages` (`GET` paginated history, `POST` send message)
  - `/<panel>/api/support/tickets/[id]/read` (`POST` mark conversation read)
  - `/<panel>/api/support/unread` (`GET` live unread summary)
- Server Actions for Support Configuration, Ticket Creation, Assignment, Status Transitions, Reopen Requests.

## Security
- Mandatory host-gating (`src/proxy.ts`), panel-scoped session cookies, live DB session & role verification, RBAC permissions (`platform.support.*`, `tenant.support.*`, `customer.support.*`), and `audit_events` logging.
- WebSocket `Origin` validation, HMAC-SHA256 short-lived WS auth tokens bound to host/session/area, per-channel server-side authorization on subscribe, rate limiting on messages/typing/uploads, and Redis-backed instant access revocation on reassignment.

## Docker & Infrastructure
- `docker/compose.yaml` + `compose.dev.yaml` + `compose.prod.yaml`:
  - `proxy` (Nginx reverse proxy owning `APP_PORT`, routing `/ws` -> `ws:3001` with WebSocket Upgrade & long timeouts, and `/*` -> `app:3000` with HMR upgrade support and `Host` preservation).
  - `ws` (Standalone Node.js WebSocket server bundled via `esbuild` from `src/ws-server/index.ts` using `src/ws-server/next-shims.ts` and `src/ws-server/server-only-noop.ts` into `.next/ws/ws-server.mjs`, horizontally scalable via Redis Pub/Sub & Redis presence).
  - `app` receives `AISTOR_PLATFORM_ACCESS_KEY` & `AISTOR_PLATFORM_SECRET_KEY` for fallback private support attachment storage.

## Change History
- **2026-12-03:** Initial architecture, requirements clarification (4-tier visibility, tenant-exclusive dropdowns, immutable chat, settled reopen workflow, Nginx + `ws` Docker topology, AIStor fallback storage), and module memory created (`Author: Mr. Sachin Sharma`).
- **2026-12-03:** Completed end-to-end implementation, added direct RBAC `authorize*Action` guards across all support Server Actions (`platform`, `tenant`, `customer`), bundled standalone `ws-server.mjs` cleanly for read-only production runner images, and verified unit/integration/security/HTTP/WS test suites (`Author: Mr. Sachin Sharma`).
