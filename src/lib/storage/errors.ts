/**
 * Shared storage quota error class (imported by both `quotas.ts` and `tracking.ts`
 * to prevent circular module dependencies).
 */
export class StorageQuotaExceededError extends Error {
  constructor(
    readonly code: "no_subscription" | "subscription_inactive" | "quota_exceeded",
    message: string,
  ) {
    super(message);
    this.name = "StorageQuotaExceededError";
  }
}
