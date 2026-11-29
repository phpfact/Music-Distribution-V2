import "server-only";
import type { DateRangeInput } from "@/lib/platform/date-range";
import { describeError } from "@/lib/platform-auth/session";
import {
  getTenantSummary,
  getTenantWidgetSummary,
  type TenantSummary,
  type TenantWidgetSummary,
} from "@/lib/tenants/service";

/**
 * Description: Load the tenant figures for the summary cards.
 * Input: None.
 * Output: The summary, or null when it could not be read (the cards then say so
 *   instead of showing invented numbers; the cause goes to the server log).
 * Use case: Dashboard and tenant directory.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
export async function loadTenantSummary(): Promise<TenantSummary | null> {
  try {
    return await getTenantSummary();
  } catch (error) {
    console.error(`[tenants] could not load the tenant summary: ${describeError(error)}`);
    return null;
  }
}

/**
 * Description: Load consolidated per-status tenant counts optionally bounded by UTC created date.
 * Input: Optional DateRangeInput (`from`, `to`).
 * Output: TenantWidgetSummary with full status breakdown, or null when unavailable.
 * Use case: Platform Dashboard and Platform Tenants consolidated widgets.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function loadTenantWidgetSummary(
  range?: DateRangeInput | null,
): Promise<TenantWidgetSummary | null> {
  try {
    return await getTenantWidgetSummary(range);
  } catch (error) {
    console.error(`[tenants] could not load the tenant widget summary: ${describeError(error)}`);
    return null;
  }
}

/** The note of a card whose figure could not be read. */
export const SUMMARY_UNAVAILABLE = "Couldn't load";
