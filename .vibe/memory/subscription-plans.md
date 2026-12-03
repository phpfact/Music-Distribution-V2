# Subscription & Plans Module

## Overview
- **Purpose:** Manage platform subscription plans with flexible billing intervals, tenant subscription lifecycles, immutable plan snapshotting, enterprise quota overrides, and server-side resource quota enforcement (storage GB, sub-tenants, customers).
- **Status:** Implemented.

## Business Rules
- **Flexible Intervals:** Plans use `intervalUnit` (`day` | `month` | `year`) and positive integer `intervalCount` (e.g., 28 days, 1 month, 1 year).
- **Currency & Pricing:** All prices are stored as integers in minor currency units (`priceMinor`) with an explicit 3-letter uppercase ISO 4217 `currency`.
- **UTC Date Math:**
  - `day`: adds exact UTC days.
  - `month` / `year`: clamps day-of-month to the target month's last day (e.g., Jan 31 + 1 month → Feb 28/29; Feb 29 + 1 year → Feb 28).
  - Early renewal extends from `currentPeriodEnd`; reactivation of expired/canceled/past_due starts from `now`.
- **Snapshotting:** Assigning or changing a subscription snapshots plan price, currency, interval, and quota limits onto `TenantSubscription`. Editing a `Plan` never mutates existing subscribers.
- **Counting Rules:**
  - **Sub-tenants:** All non-primary tenant staff users (`customerId = null`, `isPrimary = false`), including disabled users. Primary owner is excluded.
  - **Customers:** All main customers (`parentId = null`), including suspended customers. Sub-customers are excluded.
  - **Storage:** Exact bytes (`1 GB = 1024^3 bytes`) tracked on `Tenant.storageUsedBytes` with unified quota enforcement and category-wise breakdown (`tenant_storage_objects`, `tenant_storage_category_usage`, `tenant_storage_reservations`) across uploaded files, profile images, submitted support attachments, and future database backups, plus S3 bucket reconciliation (`src/lib/storage/tracking.ts`).
- **Downgrades & Expiry:** Over-limit tenants keep read access to existing data while new creations/uploads are blocked. `/tenant/subscription` remains accessible (`tenant.subscription` is a core module) so expired tenants can always renew or upgrade.

## Database & Security
- Control-plane tables: `plans`, `tenant_subscriptions`, `subscription_invoices`, `tenant_storage_objects`, `tenant_storage_category_usage`, `tenant_storage_reservations`, plus `tenants.storage_used_bytes`.
- Indexes on `(status)`, `(current_period_end)`, `(status, current_period_end)`, and partial unique index on `plans.is_default = true`.
- Concurrency protection via `SELECT ... FOR UPDATE` on `tenant_subscriptions` / `tenants` and `pg_advisory_xact_lock` on tenant DB quota checks.
- Platform permissions: `platform.subscriptions.view`, `platform.subscriptions.plans`, `platform.subscriptions.manage`.
- Tenant permissions: `tenant.subscription.view`, `tenant.subscription.manage`.
