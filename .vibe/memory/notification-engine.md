# Centralized Multi-Tenant Notification Engine

## Overview
- **Name:** Centralized Multi-Tenant Notification Engine
- **Purpose:** Allow authorized Platform Owners to compose, send, monitor, retry, and manage multi-channel notifications across tenants, Platform Owners, and eligible users while preserving strict multi-tenant isolation and plug-and-play channel independence.
- **Business Goal:** Provide a scalable, failure-isolated, driver-based notification platform supporting **Email** (3-account purpose-routed SMTP with automatic Backup SMTP fallback), **Push Notification** (Firebase Cloud Messaging Web Push), **Announcement Bar** (tenant staff dashboard strip), **Software Notification** (in-app Bell Icon & inbox across all 3 panels), and **SMS** (Coming Soon, blocked from execution).
- **Current Status:** Implemented and Verified (2026-11-29)

## Features
- **Plug & Play Channel Registry & Driver Contract:** Every channel (`email`, `sms`, `push_notification`, `announcement_bar`, `software_notification`) implements a uniform `NotificationChannelDriver` contract and registers with the central `ChannelRegistry`.
- **Exact Channel Names:** UI and persisted snapshots consistently use `Email`, `SMS`, `Push Notification`, `Announcement Bar`, and `Software Notification`.
- **SMS Availability:** Displayed as `Coming Soon`, disabled in UI, and rejected on the backend.
- **Centralized Platform Owner Settings (`/platform/settings/notifications`):**
  - **Email Configuration:** Exactly 3 independent single-account SMTP configurations (`Notification Email`, `Support Email`, `Backup Email`) with AES-256-GCM encrypted passwords, masked UI inputs, test connection, send test email, and last test results.
  - **Push Notification Configuration (Firebase FCM):** Configurable Firebase project settings (`projectId`, `webApiKey`, `authDomain`, `messagingSenderId`, `appId`, `measurementId`, `vapidPublicKey`), AES-256-GCM encrypted Firebase Service Account JSON (never sent to browser), config validation, and test push notification.
- **Automatic Backup SMTP Fallback:** Any technical failure on a primary SMTP (`Notification Email` or `Support Email`) before message acceptance automatically triggers the centralized `Backup Email` SMTP once (never recursively), preserving original content/recipient, setting `Reply-To` to the primary sender identity, and logging primary and fallback attempts separately.
- **Create & Send Notifications (`/platform/notifications/new`):** Supports All Eligible Tenants, Selected Tenants (single/multiple), Eligible Platform Owners, and Eligible Individual Users (Platform Owners, Tenant Staff, Customers/Sub-Customers), channel-specific eligibility enforcement, preview modal/summary, and confirmation.
- **Announcement Bar (Tenant Workspace `/tenant/**`):** Thin dismissible top banner visible only to Tenant Staff (`/tenant/**`), never to Customers (`/customer/**`) or other tenants, with Start/End dates, Display Style (`info`, `success`, `warning`, `danger`), Priority, Active/Inactive control, and per-user dismissal persistence.
- **Software Notification (Bell Icon + Inbox):** Bell Icon dropdown in Platform Console (`/platform/**`), Tenant Workspace (`/tenant/**`), and Customer Portal (`/customer/**`) with unread count badge, read/unread styling, Mark as Read, Mark All as Read, and paginated View All Notifications inbox pages (`/platform/notifications/inbox`, `/tenant/notifications`, `/customer/notifications`).
- **Firebase FCM Web Push:** Browser permission request, service worker (`/firebase-messaging-sw.js`), multi-device/multi-browser token registration across all 3 panels, foreground message notifications, background notifications, token refresh, and automatic invalid/expired token deactivation.
- **Notification History & Details (`/platform/notifications`, `/platform/notifications/[id]`):** Paginated, searchable, filterable history with normalized recipient-wise and channel-wise statuses, attempt logs, failure reasons, and event tracking.
- **Manual Retry Popup:** Channel-selection dialog on historical notifications allowing selective resend of eligible channels (`Email`, `Push Notification`) while marking `Announcement Bar` and `Software Notification` as ineligible for resend and preventing duplicate jobs or recreated in-app/announcement records.

## User & Admin Flow
1. Platform Owner configures Notification, Support, and Backup SMTP accounts and Firebase FCM configuration in `/platform/settings/notifications`.
2. Users across `/platform/**`, `/tenant/**`, and `/customer/**` can opt in to browser Push Notifications and view Software Notifications via the header Bell Icon.
3. Tenant Staff (`/tenant/**`) see active scheduled Announcement Bars targeted to their tenant and can dismiss them per user.
4. Platform Owner creates a notification in `/platform/notifications/new`, chooses recipients/tenants and channels, previews, and confirms dispatch.
5. Independent channel jobs run asynchronously per channel via PostgreSQL + Redis durable job queue without blocking the HTTP request or cross-failing other channels.
6. Platform Owner monitors per-recipient and per-channel statuses in `/platform/notifications/[id]` and retries eligible failed channels via the Retry channel-selection popup.

## Business Rules
1. **Channel Failure Isolation:** Failure in one channel never blocks or rolls back another channel; no shared sequential transaction couples channel executions.
2. **Tenant-level Eligibility (confirmed by owner 2026-11-29):**
   - Tenant-level Email / Push Notification / Software Notification targeting selected/all tenants delivers to the **Primary Tenant Admin** (`isPrimary = true` / `master_tenant` staff user) of each selected active tenant.
   - **Announcement Bar** displays to **all Tenant Staff** (`/tenant/**`) of the selected tenants, and **never** to Customers/Sub-Customers (`/customer/**`) or other tenants.
   - **Individual User selection** allows selecting eligible Platform Owners, Tenant Staff (Admin & Sub-Tenants), and Customers/Sub-Customers individually.
3. **Email Delivery Accuracy:** SMTP acceptance marks delivery status as `sent`, never `delivered`. `delivered` is recorded only when confirmed by a verified delivery-tracking callback (`POST /api/notifications/email/delivery-webhook`).
4. **Timeout Idempotency:** Ambiguous post-DATA SMTP timeouts where the server may have accepted the message do not blindly trigger duplicate fallback sends.
5. **Retry Rules:** `Announcement Bar` and `Software Notification` cannot be re-sent or recreated on retry; `Email` and `Push Notification` are selectable; duplicate retry submissions with the same idempotency key are deduplicated at the DB level; successful deliveries are not repeated unless explicitly requested.
6. **SMS Channel:** Always `Coming Soon`, non-selectable, and non-executable.

## Validations
- Subject: required, trimmed, 2–255 chars, no control chars.
- Description: required, trimmed, 2–10,000 chars.
- Notification Type: allowed enum values only.
- Recipients & Tenants: server-side verification against active Platform Owners and active provisioned tenants/users; never trust client-supplied IDs blindly.
- Channels: non-empty list of enabled, available, non-coming-soon channels; Announcement Bar start/end dates must satisfy `startsAt <= endsAt` when both set.
- SMTP Configs: valid host, port `1–65535`, email format, encryption enum, password required on create and encrypted via `src/lib/secrets`.
- Firebase FCM Config: required fields validated; Service Account JSON validated for `type: "service_account"`, `project_id`, `client_email`, `private_key`, matching configured `projectId`, and encrypted via `src/lib/secrets`.

## Database
### Control-Plane Tables (`prisma/control/schema.prisma`)
- `email_configurations`: 3 purpose-unique SMTP configurations (`notification`, `support`, `backup`) referencing `secrets`.
- `push_provider_configs`: push provider configuration (`firebase_fcm`) referencing encrypted Service Account JSON in `secrets`.
- `notification_channel_configs`: channel enabled/coming-soon registry state.
- `notifications`: original notification metadata, type, target mode, overall status, announcement schedule/style settings.
- `notification_selected_tenants`: selected tenant targets and snapshots.
- `notification_selected_channels`: selected channel keys and display name snapshots.
- `notification_recipients`: normalized resolved recipient targets (`eligibility_key` unique per notification).
- `notification_deliveries`: one row per `recipient × channel`, independent status, attempt count, provider message ID, timestamps, idempotency key.
- `notification_delivery_attempts`: full audit log of every initial, fallback SMTP, auto-retry, and manual-retry attempt.
- `notification_retry_requests`: DB-level deduplication for manual retry actions.
- `notification_events`: delivery, read, dismissal, fallback, and token-invalidation events.
- `notification_jobs`: persistent durable per-channel background job outbox with `FOR UPDATE SKIP LOCKED` concurrency safety.
- `platform_software_notifications`: in-app inbox rows for Platform Owners (`unique(notification_id, owner_id)`).
- `platform_push_subscriptions`: FCM device tokens for Platform Owners.
- `email_dispatch_logs`: standalone purpose-routed email tracking (`support`, `help`, `feedback`, `test`).

### Tenant Tables (`prisma/tenant/schema.prisma`)
- `tenant_announcements`: active/scheduled announcements (`unique(source_notification_id)`).
- `tenant_announcement_dismissals`: per-staff dismissal records (`pk(announcement_id, user_id)`).
- `software_notifications`: tenant/customer user in-app notifications (`unique(source_notification_id, user_id, area)`).
- `push_subscriptions`: tenant/customer FCM browser device tokens (`area`-isolated).

## APIs & Server Actions
- Platform Notification Actions & Pages: `/platform/notifications`, `/platform/notifications/new`, `/platform/notifications/[id]`, `/platform/notifications/inbox`.
- Platform Settings Actions & Page: `/platform/settings/notifications` (Email Configuration & Push Notification Configuration).
- Shared Authenticated Endpoints:
  - `/api/notifications/inbox` (`GET`, `PATCH` mark-read / mark-all-read — strictly scoped to current host/area/user)
  - `/api/notifications/push/client-config` (`GET` public non-secret Firebase Web config)
  - `/api/notifications/push/subscriptions` (`POST` register/refresh, `DELETE` unsubscribe)
  - `/api/workspace/announcements` (`GET` tenant staff only — 403/404 for customers & platform host)
  - `/api/workspace/announcements/[id]/dismiss` (`POST` tenant staff only)
  - `/api/notifications/email/delivery-webhook` (`POST` HMAC/secret verified delivery confirmation callback)
  - `/firebase-messaging-sw.js` (`GET` self-hosted service worker script)

## Security & Authorization
- Platform RBAC module `platform.notifications`: `platform.notifications.view`, `platform.notifications.create`, `platform.notifications.retry`, `platform.notifications.settings`.
- All SMTP passwords and Firebase Service Account JSON credentials encrypted at rest using AES-256-GCM (`src/lib/secrets`) and never returned in API responses or logs.
- Strict panel, host, session area, and tenant isolation enforced server-side on every query, action, and route handler.
- Rate limiting on notification creation, retry, test email, and test push via `src/lib/rate-limit.ts`.
- Audit events written to `audit_events` for configuration changes, notification dispatch, and retries (without secrets).

## Change History
- **2026-11-29:** Initial architecture, database schema, RBAC permissions, and module specification documented prior to implementation (`Author: Mr. Sachin Sharma`).
- **2026-11-29:** Completed end-to-end backend drivers, queue worker (`src/instrumentation.ts`), REST APIs, self-hosted service worker (`/firebase-messaging-sw.js`), Bell Icon & Inbox UI across all 3 panels, Tenant Staff Announcement Bar, Platform Settings/Create/History/Details/Retry UI, and comprehensive automated test suites (`tests/notification-*.test.ts`) (`Author: Mr. Sachin Sharma`).
- **2026-11-30:** Replaced `ConsolidatedEntityWidget` on `/platform/notifications` with 5 separate `StatCard`s (`Total Notifications`, `Completed`, `Partially Failed`, `Failed`, `Queued / Processing`) in a responsive grid without colored progress/separator bars (`Author: Mr. Sachin Sharma`).
