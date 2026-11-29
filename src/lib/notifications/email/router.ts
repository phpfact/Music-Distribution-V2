import type { EmailConfigPurposeValue, EmailRoutingPurpose } from "../types";

export const BACKUP_SMTP_PURPOSE: EmailConfigPurposeValue = "backup";

const PURPOSE_ROUTING_MAP: Record<EmailRoutingPurpose, Exclude<EmailConfigPurposeValue, "backup">> = {
  platform_notification: "notification",
  announcement: "notification",
  support: "support",
  help: "support",
  feedback: "support",
};

/**
 * Description: Map an email business purpose to its primary SMTP configuration slot.
 * Input: An EmailRoutingPurpose (`platform_notification`, `announcement`, `support`, `help`, `feedback`).
 * Output: `"notification"` or `"support"`.
 * Use case: Centralized purpose-based email routing before automatic Backup SMTP fallback.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function resolvePrimarySmtpPurpose(
  purpose: EmailRoutingPurpose,
): Exclude<EmailConfigPurposeValue, "backup"> {
  return PURPOSE_ROUTING_MAP[purpose];
}
