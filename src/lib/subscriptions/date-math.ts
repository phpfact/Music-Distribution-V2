import type { BillingIntervalUnit } from "@/generated/prisma/control/client";

/** Exact bytes in 1 GiB (1024^3). Used for all storage quota enforcement. */
export const BYTES_PER_GB = 1024 * 1024 * 1024;

/** Zero-decimal ISO 4217 currencies where minor unit equals major unit. */
const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA",
  "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);

/**
 * Description: Return the number of days in a given UTC year and 0-indexed month.
 * Input: Full UTC year (e.g. 2024) and 0-indexed month (0 = January .. 11 = December).
 * Output: Integer day count (28, 29, 30, or 31).
 * Use case: Safe month-end and leap-year clamping in addBillingIntervalUtc.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function daysInUtcMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/**
 * Description: Add a flexible billing interval (day, month, year) to a UTC Date.
 *   For day intervals, adds exact UTC days. For month/year intervals, clamps the
 *   day-of-month to the target month's last day so Jan 31 + 1 month lands on
 *   Feb 28/29 instead of overflowing into March, and Feb 29 + 1 year lands on Feb 28.
 * Input: Base UTC Date, BillingIntervalUnit, and positive integer intervalCount.
 * Output: New UTC Date representing the end of the interval.
 * Use case: Subscription period start/end, early renewal, and reactivation math.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function addBillingIntervalUtc(
  base: Date,
  unit: BillingIntervalUnit,
  count: number,
): Date {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError("intervalCount must be a positive integer");
  }

  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const day = base.getUTCDate();
  const hours = base.getUTCHours();
  const minutes = base.getUTCMinutes();
  const seconds = base.getUTCSeconds();
  const ms = base.getUTCMilliseconds();

  if (unit === "day") {
    return new Date(Date.UTC(year, month, day + count, hours, minutes, seconds, ms));
  }

  const totalMonths = unit === "year" ? month + count * 12 : month + count;
  const targetYear = year + Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const maxDay = daysInUtcMonth(targetYear, targetMonth);
  const clampedDay = Math.min(day, maxDay);

  return new Date(Date.UTC(targetYear, targetMonth, clampedDay, hours, minutes, seconds, ms));
}

/**
 * Description: Compute the initial period start and end for a new subscription.
 * Input: Current UTC timestamp, interval unit/count, and optional trial days.
 * Output: Period start, period end, and whether the subscription starts in trialing.
 * Use case: Initial tenant assignment and plan assignment.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function computeInitialPeriodUtc(
  now: Date,
  unit: BillingIntervalUnit,
  count: number,
  trialDays = 0,
): { periodStart: Date; periodEnd: Date; isTrialing: boolean } {
  const periodStart = new Date(now.getTime());
  if (trialDays > 0) {
    return {
      periodStart,
      periodEnd: addBillingIntervalUtc(periodStart, "day", trialDays),
      isTrialing: true,
    };
  }
  return {
    periodStart,
    periodEnd: addBillingIntervalUtc(periodStart, unit, count),
    isTrialing: false,
  };
}

/**
 * Description: Compute the next billing period for renewal or reactivation.
 *   Early renewal of an active/trialing subscription extends from existingPeriodEnd;
 *   reactivation of an expired/canceled/past_due subscription starts from `now`.
 * Input: Current status, existingPeriodEnd, current UTC timestamp, and interval.
 * Output: New periodStart and periodEnd UTC Dates.
 * Use case: Subscription renewal and reactivation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function computeRenewalPeriodUtc(
  currentStatus: "trialing" | "active" | "past_due" | "expired" | "canceled",
  existingPeriodEnd: Date,
  now: Date,
  unit: BillingIntervalUnit,
  count: number,
): { periodStart: Date; periodEnd: Date } {
  const isCurrentlyUnexpired =
    (currentStatus === "active" || currentStatus === "trialing") &&
    existingPeriodEnd.getTime() > now.getTime();

  const base = isCurrentlyUnexpired ? new Date(existingPeriodEnd.getTime()) : new Date(now.getTime());
  return {
    periodStart: base,
    periodEnd: addBillingIntervalUtc(base, unit, count),
  };
}

/**
 * Description: Format a billing interval into a human-readable label.
 * Input: BillingIntervalUnit and positive integer count.
 * Output: Label such as "28 days", "1 month", "3 months", "1 year".
 * Use case: Plan cards, subscription summary, and invoice tables.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function formatIntervalLabel(unit: BillingIntervalUnit, count: number): string {
  const singular = unit;
  const plural = `${unit}s`;
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Description: Format an integer minor-unit amount (e.g. cents/paise) with currency.
 * Input: Integer minor amount and 3-letter uppercase ISO 4217 currency code.
 * Output: Formatted currency string (e.g. "$19.99", "₹999.00", "¥1000").
 * Use case: Plan pricing, coupon discount previews, and invoice rows.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function formatMinorCurrency(amountMinor: number, currency: string): string {
  const code = currency.trim().toUpperCase() || "USD";
  const isZeroDecimal = ZERO_DECIMAL_CURRENCIES.has(code);
  const majorAmount = isZeroDecimal ? amountMinor : amountMinor / 100;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
      minimumFractionDigits: isZeroDecimal ? 0 : 2,
      maximumFractionDigits: isZeroDecimal ? 0 : 2,
    }).format(majorAmount);
  } catch {
    return `${code} ${majorAmount.toFixed(isZeroDecimal ? 0 : 2)}`;
  }
}

/**
 * Description: Format exact bytes into a human-readable size string.
 * Input: Non-negative byte count (number or bigint).
 * Output: Formatted string such as "0 B", "512 MB", "1.50 GB".
 * Use case: Tenant storage usage meters and platform admin usage summaries.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function formatStorageBytes(bytesInput: number | bigint): string {
  const bytes = typeof bytesInput === "bigint" ? Number(bytesInput) : bytesInput;
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(unitIndex === 0 ? 0 : 1) : value.toFixed(2)} ${units[unitIndex]}`;
}

/**
 * Description: Calculate whole days remaining until periodEnd (clamped at 0).
 * Input: Period end Date and optional reference Date (defaults to now).
 * Output: Non-negative integer days remaining.
 * Use case: Tenant subscription countdown badge.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-30
 * Last modified: 2026-11-30
 */
export function daysRemainingUtc(periodEnd: Date, now: Date = new Date()): number {
  const diffMs = periodEnd.getTime() - now.getTime();
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / 86_400_000);
}
