# Coupon Code Module

## Overview
- **Purpose:** Allow platform administrators to create, activate/deactivate, and audit promotional coupon codes with server-side validation, clamping, and immutable redemption records.
- **Status:** Implemented.

## Business Rules
- **Normalization:** Codes are normalized to trimmed uppercase (`code.trim().toUpperCase()`), 3–64 chars (`[A-Z0-9_-]`), enforced by both service validation and DB `CHECK` constraint.
- **Discount Types:** `percentage` (1–100) or `fixed_amount` (positive integer in minor units, optional `currency` restriction).
- **Eligibility Rules:** Active status, `validFrom` / `validUntil` UTC window, `maxRedemptions` global cap, `perTenantLimit` (defaults to 1), `minPlanAmountMinor`, and `appliesToAllPlans` / `coupon_plans` restrictions.
- **Clamping & Zero-Value:** Discount is clamped to `[0, subtotalMinor]`; `finalAmountMinor` never drops below 0. 100% or full-amount discounts settle cleanly with `totalMinor = 0`.
- **Immutability:** `coupon_redemptions` rows are protected by a PostgreSQL `BEFORE UPDATE` trigger preventing mutation.

## Security & Concurrency
- Coupon preview (`previewCouponForTenant`) is rate-limited per tenant (`rl:coupon-validate:<tenantId>`, 20/min) via Redis and returns generic error messages without leaking internal counts or other tenants' usage.
- Atomic redemption locks the `coupons` row with `SELECT ... FOR UPDATE` inside the subscription transaction so simultaneous requests cannot exceed `maxRedemptions` or `perTenantLimit`.
- Audit events: `coupon.created`, `coupon.activated`, `coupon.deactivated`, `coupon.redeemed`.
