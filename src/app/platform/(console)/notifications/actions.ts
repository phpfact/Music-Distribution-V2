"use server";
/**
 * Server Actions for Platform Owner Notification Management:
 * recipient pickers, notification creation/dispatch, retry popup loading,
 * channel-selective retry execution, CountDetails lazy breakdown, and
 * Announcement Bar active toggle (.vibe/memory/notification-engine.md).
 */
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { authorizePlatformAction } from "@/lib/authz/platform";
import {
  createAndDispatchNotification,
  getRetryPopupModel,
  retryNotificationChannels,
  setNotificationAnnouncementActive,
  type CreateNotificationInput,
  type CreateNotificationResult,
  type RetryNotificationResult,
  type RetryPopupModel,
} from "@/lib/notifications/engine";
import {
  listNotificationTargetBreakdown,
  type NotificationTargetBreakdown,
} from "@/lib/notifications/queries";
import {
  searchEligibleIndividualUsers,
  searchEligiblePlatformOwners,
  searchEligibleTenants,
  type IndividualUserOptionItem,
  type PickerPage,
  type PlatformOwnerOptionItem,
  type TenantOptionItem,
} from "@/lib/notifications/recipients";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";

function revalidateNotificationRoutes(notificationId?: string): void {
  try {
    revalidatePath("/platform/notifications");
    if (notificationId) {
      revalidatePath(`/platform/notifications/${notificationId}`);
    }
    revalidatePath("/tenant", "layout");
    revalidatePath("/customer", "layout");
  } catch {
    // Cache revalidation failure must never mask persisted delivery state.
  }
}

/**
 * Description: Search active provisioned tenants for the Create Notification recipient picker.
 * Input: Search string and 1-based page number.
 * Output: Paginated TenantOptionItem result or error.
 * Use case: /platform/notifications/new recipient selector.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function searchTenantsPickerAction(
  search = "",
  page = 1,
): Promise<{ ok: true; data: PickerPage<TenantOptionItem> } | { ok: false; error: string }> {
  const ipAddress = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  const auth      = await authorizePlatformAction("platform.notifications.create", { ipAddress });
  if (!auth.ok) return { ok: false, error: auth.error };

  const data = await searchEligibleTenants(search, page);
  return { ok: true, data };
}

/**
 * Description: Search active Platform Owners for the Create Notification recipient picker.
 * Input: Search string and 1-based page number.
 * Output: Paginated PlatformOwnerOptionItem result or error.
 * Use case: /platform/notifications/new recipient selector.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function searchPlatformOwnersPickerAction(
  search = "",
  page = 1,
): Promise<{ ok: true; data: PickerPage<PlatformOwnerOptionItem> } | { ok: false; error: string }> {
  const ipAddress = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  const auth      = await authorizePlatformAction("platform.notifications.create", { ipAddress });
  if (!auth.ok) return { ok: false, error: auth.error };

  const data = await searchEligiblePlatformOwners(search, page);
  return { ok: true, data };
}

/**
 * Description: Search eligible individual users (Platform Owners, Tenant Staff, or Customers within one tenant).
 * Input: Scope filter, optional tenantId, search query, and page number.
 * Output: Paginated IndividualUserOptionItem result or error.
 * Use case: /platform/notifications/new individual user picker.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function searchIndividualUsersPickerAction(input: {
  scope: "platform_owner" | "tenant_staff" | "customer_user";
  tenantId?: string | null;
  search?: string;
  page?: number;
}): Promise<{ ok: true; data: PickerPage<IndividualUserOptionItem> } | { ok: false; error: string }> {
  const ipAddress = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  const auth      = await authorizePlatformAction("platform.notifications.create", { ipAddress });
  if (!auth.ok) return { ok: false, error: auth.error };

  const data = await searchEligibleIndividualUsers(input);
  return { ok: true, data };
}

/**
 * Description: Validate, create, and enqueue a multi-channel notification across selected recipients and channels.
 * Input: CreateNotificationInput payload from the Create Notification form.
 * Output: CreateNotificationResult with notification ID and field-level validation errors.
 * Use case: /platform/notifications/new dispatch action.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function createNotificationAction(
  rawInput: CreateNotificationInput,
): Promise<CreateNotificationResult> {
  const ipAddress = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  const auth      = await authorizePlatformAction("platform.notifications.create", { ipAddress });
  if (!auth.ok) return { ok: false, error: auth.error };

  const result = await createAndDispatchNotification(auth.session.owner.id, rawInput, { ipAddress });
  if (result.ok) {
    revalidateNotificationRoutes(result.notificationId);
  }
  return result;
}

/**
 * Description: Load channel eligibility and failure counts for opening the manual Retry dialog.
 * Input: Notification UUID.
 * Output: RetryPopupModel or error.
 * Use case: History row or Notification Detail "Retry" trigger.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function loadRetryModelAction(
  notificationId: string,
): Promise<{ ok: true; model: RetryPopupModel } | { ok: false; error: string }> {
  const ipAddress = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  const auth      = await authorizePlatformAction("platform.notifications.retry", { ipAddress });
  if (!auth.ok) return { ok: false, error: auth.error };

  const model = await getRetryPopupModel(notificationId);
  if (!model) return { ok: false, error: "Notification not found." };
  return { ok: true, model };
}

/**
 * Description: Retry only the Platform Owner-selected eligible channels of a notification idempotently.
 * Input: Notification UUID, selectedChannels, client-generated retryRequestId, and includeSucceeded option.
 * Output: RetryNotificationResult.
 * Use case: RetryNotificationDialog submission.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function retryNotificationAction(
  notificationId: string,
  rawInput: {
    selectedChannels: string[];
    retryRequestId: string;
    includeSucceeded?: boolean;
  },
): Promise<RetryNotificationResult> {
  const ipAddress = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  const auth      = await authorizePlatformAction("platform.notifications.retry", { ipAddress });
  if (!auth.ok) return { ok: false, error: auth.error };

  const result = await retryNotificationChannels(auth.session.owner.id, notificationId, rawInput, { ipAddress });
  if (result.ok) {
    revalidateNotificationRoutes(notificationId);
  }
  return result;
}

/**
 * Description: Lazy-load recipients and selected tenants for History CountDetails popups.
 * Input: Notification UUID.
 * Output: NotificationTargetBreakdown or error.
 * Use case: Clicking Recipient Count or Tenant Count on /platform/notifications.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function loadTargetBreakdownAction(
  notificationId: string,
): Promise<{ ok: true; data: NotificationTargetBreakdown } | { ok: false; error: string }> {
  const ipAddress = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  const auth      = await authorizePlatformAction("platform.notifications.view", { ipAddress });
  if (!auth.ok) return { ok: false, error: auth.error };

  const data = await listNotificationTargetBreakdown(notificationId);
  if (!data) return { ok: false, error: "Notification not found." };
  return { ok: true, data };
}

/**
 * Description: Activate or pause an Announcement Bar across targeted tenants without recreating records.
 * Input: Notification UUID and desired active boolean.
 * Output: `{ ok, updatedTenants?, error? }`.
 * Use case: Notification Detail page Announcement lifecycle switch.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function toggleAnnouncementActiveAction(
  notificationId: string,
  active: boolean,
): Promise<{ ok: boolean; updatedTenants?: number; error?: string }> {
  const ipAddress = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  const auth      = await authorizePlatformAction("platform.notifications.create", { ipAddress });
  if (!auth.ok) return { ok: false, error: auth.error };

  const result = await setNotificationAnnouncementActive(auth.session.owner.id, notificationId, active, ipAddress);
  if (result.ok) {
    revalidateNotificationRoutes(notificationId);
  }
  return result;
}
