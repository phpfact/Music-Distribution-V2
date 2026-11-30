/**
 * Shared client-safe constants, types, and validation rules for the
 * Centralized Multi-Tenant Notification Engine (.vibe/memory/notification-engine.md).
 *
 * Pure module: no `server-only`, no `node:` imports, no database access so both
 * client UI components and server services validate identically.
 */
import { validateEmail } from "@/lib/tenants/rules";

// ---------------------------------------------------------------------------
// Channels (exact names required across UI & tracking)

export const CHANNEL_KEYS = [
  "email",
  "sms",
  "push_notification",
  "announcement_bar",
  "software_notification",
] as const;

export type ChannelKey = (typeof CHANNEL_KEYS)[number];

export type ChannelDefinition = {
  readonly key: ChannelKey;
  readonly displayName: string;
  readonly description: string;
  readonly supportsRetry: boolean;
  readonly isComingSoon: boolean;
};

/** Exact UI channel names and capability flags. */
export const CHANNEL_CATALOG: readonly ChannelDefinition[] = [
  {
    key: "email",
    displayName: "Email",
    description: "Send formatted HTML and plain-text emails through purpose-routed SMTP with automatic Backup SMTP fallback.",
    supportsRetry: true,
    isComingSoon: false,
  },
  {
    key: "sms",
    displayName: "SMS",
    description: "SMS text notifications are planned for a future release.",
    supportsRetry: false,
    isComingSoon: true,
  },
  {
    key: "push_notification",
    displayName: "Push Notification",
    description: "Deliver real-time Web Push notifications to subscribed browsers via Firebase Cloud Messaging (FCM).",
    supportsRetry: true,
    isComingSoon: false,
  },
  {
    key: "announcement_bar",
    displayName: "Announcement Bar",
    description: "Display a scheduled top announcement banner on selected tenants' staff dashboards.",
    supportsRetry: false,
    isComingSoon: false,
  },
  {
    key: "software_notification",
    displayName: "Software Notification",
    description: "Deliver persistent in-app notifications into the Bell Icon inbox across eligible dashboards.",
    supportsRetry: false,
    isComingSoon: false,
  },
] as const;

const CHANNEL_BY_KEY = new Map<string, ChannelDefinition>(
  CHANNEL_CATALOG.map((channel) => [channel.key, channel]),
);

/**
 * Description: Look up a channel definition by key.
 * Input: Untrusted channel key string.
 * Output: The matching ChannelDefinition or undefined.
 * Use case: Validation, UI rendering, and historical snapshot fallback.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function getChannelDefinition(key: string): ChannelDefinition | undefined {
  return CHANNEL_BY_KEY.get(key);
}

/**
 * Description: Tell whether a key is a known notification channel key.
 * Input: Unknown value.
 * Output: True if value is one of CHANNEL_KEYS.
 * Use case: Request and server-action input validation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function isKnownChannelKey(value: unknown): value is ChannelKey {
  return typeof value === "string" && CHANNEL_BY_KEY.has(value);
}

// ---------------------------------------------------------------------------
// Notification metadata & status enums

export const NOTIFICATION_TYPES = [
  "general",
  "important_announcement",
  "scheduled_maintenance",
  "new_feature",
  "security_alert",
  "billing_notice",
  "system_update",
] as const;

export type NotificationTypeValue = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_TYPE_LABELS: Record<NotificationTypeValue, string> = {
  general: "General Notification",
  important_announcement: "Important Announcement",
  scheduled_maintenance: "Scheduled Maintenance",
  new_feature: "New Feature Available",
  security_alert: "Security Alert",
  billing_notice: "Billing Notice",
  system_update: "System Update",
};

export const ANNOUNCEMENT_STYLES = ["info", "success", "warning", "danger"] as const;
export type AnnouncementStyleValue = (typeof ANNOUNCEMENT_STYLES)[number];

export const ANNOUNCEMENT_PRIORITY_MIN     = 1;
export const ANNOUNCEMENT_PRIORITY_MAX     = 1000;
export const ANNOUNCEMENT_PRIORITY_DEFAULT = 100;

export const ANNOUNCEMENT_STYLE_LABELS: Record<AnnouncementStyleValue, string> = {
  info: "Info",
  success: "Success",
  warning: "Warning",
  danger: "Danger",
};

export const NOTIFICATION_TARGET_MODES = [
  "all_tenants",
  "selected_tenants",
  "platform_owners",
  "individual_users",
  "mixed",
] as const;
export type NotificationTargetModeValue = (typeof NOTIFICATION_TARGET_MODES)[number];

export const OVERALL_STATUSES = [
  "draft",
  "queued",
  "processing",
  "completed",
  "partially_failed",
  "failed",
] as const;
export type OverallStatusValue = (typeof OVERALL_STATUSES)[number];

export const OVERALL_STATUS_LABELS: Record<OverallStatusValue, string> = {
  draft: "Draft",
  queued: "Queued",
  processing: "Processing",
  completed: "Completed",
  partially_failed: "Partially Failed",
  failed: "Failed",
};

export const DELIVERY_STATUSES = [
  "pending",
  "queued",
  "sending",
  "sent",
  "delivered",
  "created",
  "failed",
  "retrying",
  "skipped",
] as const;
export type DeliveryStatusValue = (typeof DELIVERY_STATUSES)[number];

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatusValue, string> = {
  pending: "Pending",
  queued: "Queued",
  sending: "Sending",
  sent: "Sent",
  delivered: "Delivered",
  created: "Created",
  failed: "Failed",
  retrying: "Retrying",
  skipped: "Skipped",
};

export const EMAIL_CONFIG_PURPOSES = ["notification", "support", "backup"] as const;
export type EmailConfigPurposeValue = (typeof EMAIL_CONFIG_PURPOSES)[number];

export const EMAIL_ROUTING_PURPOSES = [
  "platform_notification",
  "announcement",
  "support",
  "help",
  "feedback",
] as const;
export type EmailRoutingPurpose = (typeof EMAIL_ROUTING_PURPOSES)[number];

export const SMTP_ENCRYPTIONS = ["none", "ssl", "tls", "starttls"] as const;
export type SmtpEncryptionValue = (typeof SMTP_ENCRYPTIONS)[number];

export const SMTP_ENCRYPTION_LABELS: Record<SmtpEncryptionValue, string> = {
  ssl: "SSL (Implicit TLS)",
  tls: "TLS",
  starttls: "STARTTLS",
  none: "None (Unencrypted)",
};

// ---------------------------------------------------------------------------
// Status computation (never falsely marks whole notification Failed on partial failure)

/**
 * Description: Derive overall notification status from independent delivery statuses.
 * Input: Array of current delivery statuses across all channels and recipients.
 * Output: One of queued, processing, completed, partially_failed, failed.
 * Use case: Keeping Notification.overallStatus accurate as independent channels finish.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function computeOverallNotificationStatus(
  statuses: readonly DeliveryStatusValue[],
): OverallStatusValue {
  if (statuses.length === 0) return "completed";

  let hasActive  = false;
  let hasSuccess = false;
  let hasFailure = false;

  for (const status of statuses) {
    if (status === "pending" || status === "queued" || status === "sending" || status === "retrying") {
      hasActive = true;
    } else if (status === "sent" || status === "delivered" || status === "created") {
      hasSuccess = true;
    } else if (status === "failed") {
      hasFailure = true;
    }
  }

  if (hasActive) {
    const allQueuedOrPending = statuses.every((status) => status === "pending" || status === "queued");
    return allQueuedOrPending ? "queued" : "processing";
  }
  if (hasFailure && hasSuccess) return "partially_failed";
  if (hasFailure && !hasSuccess) return "failed";
  return "completed";
}

// ---------------------------------------------------------------------------
// Validation rules

export const SUBJECT_MIN_LENGTH     = 2;
export const SUBJECT_MAX_LENGTH     = 255;
export const DESCRIPTION_MIN_LENGTH = 2;
export const DESCRIPTION_MAX_LENGTH = 10_000;

const CONTROL_CHARS_INLINE = /[\u0000-\u001f\u007f]/;
const CONTROL_CHARS_TEXT   = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const HOST_PATTERN         = /^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/;

export type ValidationRuleResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

/**
 * Description: Validate a notification subject.
 * Input: Untrusted subject string.
 * Output: Trimmed subject or friendly validation error.
 * Use case: Create notification form (client & server).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function validateNotificationSubject(raw: unknown): ValidationRuleResult<string> {
  if (typeof raw !== "string") return { ok: false, error: "Enter a notification subject." };
  const value = raw.trim().replace(/\s+/g, " ");
  if (value.length === 0) return { ok: false, error: "Enter a notification subject." };
  if (CONTROL_CHARS_INLINE.test(value)) return { ok: false, error: "Remove invalid control characters from the subject." };
  if (value.length < SUBJECT_MIN_LENGTH || value.length > SUBJECT_MAX_LENGTH) {
    return { ok: false, error: `Subject must be between ${SUBJECT_MIN_LENGTH} and ${SUBJECT_MAX_LENGTH} characters.` };
  }
  return { ok: true, value };
}

/**
 * Description: Validate a notification description/message body.
 * Input: Untrusted description string.
 * Output: Trimmed description or friendly validation error.
 * Use case: Create notification form (client & server).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function validateNotificationDescription(raw: unknown): ValidationRuleResult<string> {
  if (typeof raw !== "string") return { ok: false, error: "Enter a notification description." };
  const value = raw.trim();
  if (value.length === 0) return { ok: false, error: "Enter a notification description." };
  if (CONTROL_CHARS_TEXT.test(value)) return { ok: false, error: "Remove invalid control characters from the description." };
  if (value.length < DESCRIPTION_MIN_LENGTH || value.length > DESCRIPTION_MAX_LENGTH) {
    return { ok: false, error: `Description must be between ${DESCRIPTION_MIN_LENGTH} and ${DESCRIPTION_MAX_LENGTH} characters.` };
  }
  return { ok: true, value };
}

export type SmtpConfigPayload = {
  purposeKey: EmailConfigPurposeValue;
  accountName: string;
  senderName: string;
  senderEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string;
  smtpPassword: string;
  encryption: SmtpEncryptionValue;
  enabled: boolean;
};

export type SmtpFieldErrors = Partial<Record<keyof SmtpConfigPayload, string>>;

/**
 * Description: Validate one SMTP configuration submission.
 * Input: Untrusted form values and whether a saved encrypted password already exists.
 * Output: Normalized SmtpConfigPayload or per-field errors.
 * Use case: Email Settings form (client & server).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function validateSmtpConfigInput(
  raw: Record<string, unknown>,
  options: { hasExistingPassword: boolean },
): { ok: true; value: SmtpConfigPayload } | { ok: false; fieldErrors: SmtpFieldErrors; error: string } {
  const fieldErrors: SmtpFieldErrors = {};

  const purposeKey = EMAIL_CONFIG_PURPOSES.find((item) => item === raw.purposeKey);
  if (!purposeKey) fieldErrors.purposeKey = "Invalid SMTP configuration purpose.";

  const accountName = typeof raw.accountName === "string" ? raw.accountName.trim() : "";
  if (!accountName || accountName.length > 120) {
    fieldErrors.accountName = "Enter an account name (1–120 characters).";
  }

  const senderName = typeof raw.senderName === "string" ? raw.senderName.trim() : "";
  if (!senderName || senderName.length > 120) {
    fieldErrors.senderName = "Enter a sender name (1–120 characters).";
  }

  const senderEmailRaw = typeof raw.senderEmail === "string" ? raw.senderEmail : "";
  const emailCheck     = validateEmail(senderEmailRaw);
  if (!emailCheck.ok) fieldErrors.senderEmail = emailCheck.error;

  const smtpHost = typeof raw.smtpHost === "string" ? raw.smtpHost.trim() : "";
  if (!smtpHost || smtpHost.length > 253 || !HOST_PATTERN.test(smtpHost)) {
    fieldErrors.smtpHost = "Enter a valid SMTP hostname (for example smtp.example.com).";
  }

  const rawPort  = typeof raw.smtpPort === "number" ? String(raw.smtpPort) : String(raw.smtpPort ?? "").trim();
  const smtpPort = /^[0-9]{1,5}$/.test(rawPort) ? Number(rawPort) : NaN;
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
    fieldErrors.smtpPort = "Enter a valid SMTP port between 1 and 65535.";
  }

  const smtpUsername = typeof raw.smtpUsername === "string" ? raw.smtpUsername.trim() : "";
  if (!smtpUsername || smtpUsername.length > 255) {
    fieldErrors.smtpUsername = "Enter the SMTP username.";
  }

  const smtpPassword = typeof raw.smtpPassword === "string" ? raw.smtpPassword : "";
  if (!options.hasExistingPassword && smtpPassword.trim().length === 0) {
    fieldErrors.smtpPassword = "Enter the SMTP password.";
  } else if (smtpPassword.length > 512) {
    fieldErrors.smtpPassword = "SMTP password must be at most 512 characters.";
  }

  const encryption = SMTP_ENCRYPTIONS.find((item) => item === raw.encryption);
  if (!encryption) fieldErrors.encryption = "Select a valid encryption mode.";

  const enabled = typeof raw.enabled === "boolean" ? raw.enabled : raw.enabled === "true" || raw.enabled === "on";

  if (Object.keys(fieldErrors).length > 0 || !purposeKey || !emailCheck.ok || !encryption) {
    return { ok: false, fieldErrors, error: "Check the highlighted SMTP fields." };
  }

  return {
    ok: true,
    value: {
      purposeKey,
      accountName,
      senderName,
      senderEmail: emailCheck.value,
      smtpHost,
      smtpPort,
      smtpUsername,
      smtpPassword,
      encryption,
      enabled,
    },
  };
}

export type PushConfigPayload = {
  enabled: boolean;
  projectId: string;
  webApiKey: string;
  authDomain: string;
  messagingSenderId: string;
  appId: string;
  measurementId: string;
  vapidPublicKey: string;
  serviceAccountJson: string;
};

export type PushFieldErrors = Partial<Record<keyof PushConfigPayload, string>>;

/**
 * Description: Validate Firebase Service Account JSON structure without logging secrets.
 * Input: Raw JSON string.
 * Output: Parsed project_id & client_email or validation error message.
 * Use case: Push configuration save/validate (server & client syntax check).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function validateServiceAccountJsonFormat(
  raw: string,
  expectedProjectId?: string,
): ValidationRuleResult<{ projectId: string; clientEmail: string }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Service Account JSON must be valid JSON." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "Service Account JSON must be a JSON object." };
  }
  const obj         = parsed as Record<string, unknown>;
  const type        = typeof obj.type === "string" ? obj.type.trim() : "";
  const projectId   = typeof obj.project_id === "string" ? obj.project_id.trim() : "";
  const clientEmail = typeof obj.client_email === "string" ? obj.client_email.trim() : "";
  const privateKey  = typeof obj.private_key === "string" ? obj.private_key.trim() : "";

  if (type !== "service_account") {
    return { ok: false, error: "Service Account JSON must have type \"service_account\"." };
  }
  if (!projectId) {
    return { ok: false, error: "Service Account JSON is missing \"project_id\"." };
  }
  if (!clientEmail || !clientEmail.includes("@")) {
    return { ok: false, error: "Service Account JSON is missing a valid \"client_email\"." };
  }
  if (!privateKey || !privateKey.includes("BEGIN PRIVATE KEY")) {
    return { ok: false, error: "Service Account JSON is missing a valid PEM \"private_key\"." };
  }
  if (expectedProjectId && expectedProjectId.trim() !== "" && projectId !== expectedProjectId.trim()) {
    return {
      ok: false,
      error: `Service Account project_id (${projectId}) does not match Firebase Project ID (${expectedProjectId.trim()}).`,
    };
  }
  return { ok: true, value: { projectId, clientEmail } };
}

/**
 * Description: Validate Firebase FCM Push configuration inputs.
 * Input: Raw form fields and whether an encrypted Service Account JSON already exists.
 * Output: Validated PushConfigPayload or per-field validation errors.
 * Use case: Push Notification Settings UI & server action.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function validatePushConfigInput(
  raw: Record<string, unknown>,
  options: { hasExistingServiceAccount: boolean },
): { ok: true; value: PushConfigPayload } | { ok: false; fieldErrors: PushFieldErrors; error: string } {
  const fieldErrors: PushFieldErrors = {};

  const enabled           = typeof raw.enabled === "boolean" ? raw.enabled : raw.enabled === "true" || raw.enabled === "on";
  const projectId         = typeof raw.projectId === "string" ? raw.projectId.trim() : "";
  const webApiKey         = typeof raw.webApiKey === "string" ? raw.webApiKey.trim() : "";
  const authDomain        = typeof raw.authDomain === "string" ? raw.authDomain.trim() : "";
  const messagingSenderId = typeof raw.messagingSenderId === "string" ? raw.messagingSenderId.trim() : "";
  const appId             = typeof raw.appId === "string" ? raw.appId.trim() : "";
  const measurementId     = typeof raw.measurementId === "string" ? raw.measurementId.trim() : "";
  const vapidPublicKey    = typeof raw.vapidPublicKey === "string" ? raw.vapidPublicKey.trim() : "";
  const serviceAccountJson = typeof raw.serviceAccountJson === "string" ? raw.serviceAccountJson.trim() : "";

  if (!projectId || projectId.length > 128) fieldErrors.projectId = "Enter the Firebase Project ID.";
  if (!webApiKey || webApiKey.length > 255) fieldErrors.webApiKey = "Enter the Firebase Web API Key.";
  if (authDomain && (authDomain.length > 253 || !HOST_PATTERN.test(authDomain))) {
    fieldErrors.authDomain = "Enter a valid Firebase Auth Domain.";
  }
  if (!messagingSenderId || !/^[0-9]{4,32}$/.test(messagingSenderId)) {
    fieldErrors.messagingSenderId = "Enter a valid numeric Firebase Messaging Sender ID.";
  }
  if (!appId || appId.length > 128) fieldErrors.appId = "Enter the Firebase App ID.";
  if (measurementId && measurementId.length > 64) fieldErrors.measurementId = "Measurement ID is too long.";
  if (!vapidPublicKey || vapidPublicKey.length < 20 || vapidPublicKey.length > 255) {
    fieldErrors.vapidPublicKey = "Enter a valid Firebase Web Push VAPID Public Key.";
  }

  if (!options.hasExistingServiceAccount && !serviceAccountJson) {
    fieldErrors.serviceAccountJson = "Paste the Firebase Service Account JSON credentials.";
  } else if (serviceAccountJson) {
    const jsonCheck = validateServiceAccountJsonFormat(serviceAccountJson, projectId);
    if (!jsonCheck.ok) fieldErrors.serviceAccountJson = jsonCheck.error;
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors, error: "Check the highlighted Firebase FCM fields." };
  }

  return {
    ok: true,
    value: {
      enabled,
      projectId,
      webApiKey,
      authDomain,
      messagingSenderId,
      appId,
      measurementId,
      vapidPublicKey,
      serviceAccountJson,
    },
  };
}

// ---------------------------------------------------------------------------
// Safe Email HTML & Plain-text Formatting

/**
 * Description: Escape untrusted text for safe HTML email insertion.
 * Input: Raw plain text string.
 * Output: HTML-entity-escaped string.
 * Use case: Generating HTML email bodies without XSS/injection.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Description: Build a clean HTML email and matching plain-text fallback from notification content.
 * Input: Subject, description, type label, and optional recipient display name.
 * Output: `{ html, text }`.
 * Use case: Email driver and purpose-routed email service.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function formatNotificationEmailContent(input: {
  subject: string;
  description: string;
  typeLabel?: string;
  recipientName?: string | null;
}): { html: string; text: string } {
  const safeSubject   = escapeHtml(input.subject);
  const safeTypeLabel = input.typeLabel ? escapeHtml(input.typeLabel) : "Platform Notification";
  const greetingText  = input.recipientName?.trim() ? `Hello ${input.recipientName.trim()},` : "Hello,";
  const safeGreeting  = escapeHtml(greetingText);
  const paragraphs    = input.description
    .trim()
    .split(/\n{2,}/)
    .map((block) => `<p style="margin:0 0 14px;color:#27272a;font-size:15px;line-height:1.6;">${escapeHtml(block).replaceAll("\n", "<br />")}</p>`)
    .join("");

  const html = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width,initial-scale=1" />',
    `<title>${safeSubject}</title>`,
    "</head>",
    '<body style="margin:0;padding:24px;background-color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e4e4e7;border-radius:10px;overflow:hidden;">',
    '<tr><td style="padding:20px 24px;border-bottom:1px solid #e4e4e7;background:#18181b;color:#ffffff;">',
    `<p style="margin:0;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#a1a1aa;">${safeTypeLabel}</p>`,
    `<h1 style="margin:6px 0 0;font-size:18px;font-weight:600;line-height:1.35;color:#ffffff;">${safeSubject}</h1>`,
    "</td></tr>",
    '<tr><td style="padding:24px;">',
    `<p style="margin:0 0 14px;color:#18181b;font-size:15px;font-weight:500;">${safeGreeting}</p>`,
    paragraphs,
    "</td></tr>",
    '<tr><td style="padding:14px 24px;border-top:1px solid #e4e4e7;background:#fafafa;color:#71717a;font-size:12px;">',
    "Sent via Music Distribution Notification Engine.",
    "</td></tr>",
    "</table>",
    "</body>",
    "</html>",
  ].join("");

  const text = [
    `[${input.typeLabel ?? "Platform Notification"}] ${input.subject}`,
    "",
    greetingText,
    "",
    input.description.trim(),
    "",
    "---",
    "Sent via Music Distribution Notification Engine.",
  ].join("\n");

  return { html, text };
}

/**
 * Description: Mask an email address for UI metadata display without revealing the full address.
 * Input: An email address.
 * Output: Masked string such as `fi***@project.iam.gserviceaccount.com`.
 * Use case: Push configuration Service Account status display.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function maskEmailForDisplay(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  if (!local || !domain) return "••••••••";
  const prefix = local.slice(0, 2);
  return `${prefix}***@${domain}`;
}
