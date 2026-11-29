import "server-only";
/**
 * Centralized SMTP Email Sender with Automatic Backup SMTP Fallback
 * (.vibe/memory/notification-engine.md).
 *
 * Mandatory flow:
 * 1. Resolve primary SMTP from email purpose (`notification` or `support`).
 * 2. Attempt sending via primary SMTP.
 * 3. If accepted (SMTP 250 OK) -> record `sent` (NEVER `delivered`).
 * 4. If primary fails BEFORE server payload acceptance -> record primary error
 *    and automatically attempt Backup SMTP once (never recursively).
 * 5. If failure is an ambiguous post-DATA timeout where the SMTP server may
 *    already have accepted the message -> suppress automatic fallback to avoid
 *    sending duplicate emails and mark Failed for operator review/manual retry.
 */
import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { recordAudit } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import { validateEmail } from "@/lib/tenants/rules";
import {
  formatNotificationEmailContent,
  type EmailConfigPurposeValue,
  type EmailRoutingPurpose,
} from "../types";
import {
  readEmailConfigurationSecret,
  recordEmailConfigTestResult,
  type EmailConfigurationWithSecret,
} from "./config";
import { BACKUP_SMTP_PURPOSE, resolvePrimarySmtpPurpose } from "./router";

export type SmtpMailPayload = {
  from: string;
  to: string;
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  messageId: string;
};

export type SmtpSendResult = {
  messageId: string;
  response: string;
};

export type SmtpTransportAdapter = {
  verify(): Promise<void>;
  sendMail(mail: SmtpMailPayload): Promise<SmtpSendResult>;
};

export type SmtpTransportFactory = (config: EmailConfigurationWithSecret) => SmtpTransportAdapter;

export type EmailAttemptRecord = {
  providerKey: string;
  isFallback: boolean;
  status: "succeeded" | "failed";
  providerResponseId: string | null;
  failureReason: string | null;
  errorMessage: string | null;
};

export type EmailSendOutcome = {
  ok: boolean;
  status: "sent" | "failed";
  usedFallback: boolean;
  providerName: string;
  providerMessageId: string | null;
  failureReason: string | null;
  errorMessage: string | null;
  sentAt: Date | null;
  attempts: EmailAttemptRecord[];
};

const SMTP_CONNECTION_TIMEOUT_MS = 10_000;
const SMTP_GREETING_TIMEOUT_MS   = 10_000;
const SMTP_SOCKET_TIMEOUT_MS     = 20_000;

const globalForMailer = globalThis as typeof globalThis & {
  __smtpTransportFactoryOverride?: SmtpTransportFactory | null;
};

/**
 * Description: Register an SMTP transport factory override for automated Vitest tests (no-op outside test env).
 * Input: SmtpTransportFactory implementation or `null` to restore Nodemailer.
 * Output: Nothing.
 * Use case: Simulating primary SMTP failures, Fallback SMTP recovery, and post-DATA timeouts cleanly.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function setSmtpTransportFactoryForTests(factory: SmtpTransportFactory | null): void {
  if (process.env.NODE_ENV !== "test") return;
  globalForMailer.__smtpTransportFactoryOverride = factory;
}

function defaultTransportFactory(): SmtpTransportFactory {
  if (process.env.NODE_ENV === "test" && globalForMailer.__smtpTransportFactoryOverride) {
    return globalForMailer.__smtpTransportFactoryOverride;
  }
  return createNodemailerTransport;
}

/**
 * Description: Build a real Nodemailer transport adapter from decrypted SMTP settings.
 * Input: Decrypted SMTP configuration.
 * Output: SmtpTransportAdapter supporting SSL, TLS, STARTTLS, and plain modes.
 * Use case: Production email delivery and SMTP connection verification.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function createNodemailerTransport(config: EmailConfigurationWithSecret): SmtpTransportAdapter {
  const secure     = config.encryption === "ssl" || (config.encryption === "tls" && config.smtpPort === 465);
  const requireTLS = config.encryption === "starttls" || (config.encryption === "tls" && !secure);
  const ignoreTLS  = config.encryption === "none";

  const transporter = nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure,
    requireTLS,
    ignoreTLS,
    auth: {
      user: config.smtpUsername,
      pass: config.password,
    },
    connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
    greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
    socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
  });

  return {
    async verify() {
      await transporter.verify();
    },
    async sendMail(mail) {
      const info = await transporter.sendMail({
        from: mail.from,
        to: mail.to,
        ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        messageId: mail.messageId,
      });
      return {
        messageId: info.messageId || mail.messageId,
        response: typeof info.response === "string" ? info.response : "Accepted",
      };
    },
  };
}

/**
 * Description: Classify an SMTP error and detect ambiguous post-DATA timeouts.
 * Input: Caught transport error and secrets array for redaction.
 * Output: Safe sanitized failure reason, detail message, and whether fallback is safe.
 * Use case: Preventing duplicate email sends after ambiguous post-DATA timeouts.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function classifySmtpError(
  error: unknown,
  secrets: readonly string[] = [],
): { failureReason: string; errorMessage: string; safeForFallback: boolean } {
  const err          = error as { code?: unknown; command?: unknown; responseCode?: unknown; message?: unknown } | null;
  const code         = typeof err?.code === "string" ? err.code : "";
  const command      = typeof err?.command === "string" ? err.command.toUpperCase() : "";
  const responseCode = typeof err?.responseCode === "number" ? err.responseCode : null;
  const rawMessage   = error instanceof Error ? error.message : String(error);
  const safeDetail   = sanitizeLogMessage(rawMessage, secrets).slice(0, 950);

  // Ambiguous timeout after DATA was transmitted without an explicit SMTP 4xx/5xx rejection:
  // the remote server may already have accepted the email, so automatic fallback is unsafe.
  const isAmbiguousPostData =
    command === "DATA" &&
    responseCode === null &&
    (code === "ETIMEDOUT" || code === "ESOCKET" || code === "ECONNRESET" || /timeout/i.test(safeDetail));

  if (isAmbiguousPostData) {
    return {
      failureReason: "Ambiguous post-DATA timeout; automatic fallback suppressed to avoid duplicate email",
      errorMessage: safeDetail,
      safeForFallback: false,
    };
  }

  if (code === "EAUTH" || command === "AUTH" || responseCode === 535) {
    return { failureReason: "SMTP authentication failed", errorMessage: safeDetail, safeForFallback: true };
  }
  if (responseCode !== null && (responseCode === 421 || responseCode === 429 || responseCode === 450 || responseCode === 451 || responseCode === 452 || responseCode === 550)) {
    return { failureReason: `SMTP rate limit or rejection (HTTP/SMTP ${responseCode})`, errorMessage: safeDetail, safeForFallback: true };
  }
  if (code === "ETIMEDOUT" || /timeout/i.test(safeDetail)) {
    return { failureReason: "SMTP connection or greeting timeout", errorMessage: safeDetail, safeForFallback: true };
  }
  if (code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EHOSTUNREACH" || code === "ECONNRESET") {
    return { failureReason: `SMTP server unavailable (${code})`, errorMessage: safeDetail, safeForFallback: true };
  }

  return {
    failureReason: responseCode !== null ? `SMTP server error (${responseCode})` : "SMTP delivery failed",
    errorMessage: safeDetail,
    safeForFallback: true,
  };
}

function formatFromHeader(name: string, email: string): string {
  const safeName = name.replace(/["\r\n<>]/g, "").trim() || email;
  return `"${safeName}" <${email}>`;
}

function buildMessageId(senderEmail: string, uniqueId: string): string {
  const domain = senderEmail.split("@")[1]?.trim() || "notifications.local";
  return `<${uniqueId}@${domain}>`;
}

export type SendEmailWithFallbackInput = {
  purpose: EmailRoutingPurpose;
  to: string;
  recipientName?: string | null;
  subject: string;
  description: string;
  typeLabel?: string;
  idempotencySeed?: string;
  /** Optional dependency injection for unit/integration tests. */
  loadConfig?: (purposeKey: EmailConfigPurposeValue) => Promise<EmailConfigurationWithSecret | null>;
  transportFactory?: SmtpTransportFactory;
};

/**
 * Description: Send an email through its purpose-routed primary SMTP, falling back to Backup SMTP if needed.
 * Input: Purpose, recipient, subject, description, optional idempotency seed and test injectors.
 * Output: Detailed EmailSendOutcome preserving separate primary and backup attempt logs.
 * Use case: EmailDriver and standalone Support/Help/Feedback emails.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function sendEmailWithFallback(
  input: SendEmailWithFallbackInput,
): Promise<EmailSendOutcome> {
  const loadConfig       = input.loadConfig ?? readEmailConfigurationSecret;
  const transportFactory = input.transportFactory ?? defaultTransportFactory();
  const primaryPurpose   = resolvePrimarySmtpPurpose(input.purpose);
  const primaryProvider  = `smtp:${primaryPurpose}`;
  const backupProvider   = `smtp:${BACKUP_SMTP_PURPOSE}`;
  const attempts: EmailAttemptRecord[] = [];

  const formatted = formatNotificationEmailContent({
    subject: input.subject,
    description: input.description,
    typeLabel: input.typeLabel,
    recipientName: input.recipientName,
  });

  // Step 1: Load and verify primary SMTP availability.
  const primaryConfig = await loadConfig(primaryPurpose);
  let primaryFailureReason: string | null = null;
  let primaryErrorDetail: string | null   = null;
  let safeForFallback                     = true;

  if (!primaryConfig || !primaryConfig.enabled) {
    primaryFailureReason = primaryConfig
      ? `${primaryPurpose} SMTP configuration is disabled`
      : `${primaryPurpose} SMTP is not configured`;
    primaryErrorDetail = primaryFailureReason;
    attempts.push({
      providerKey: primaryProvider,
      isFallback: false,
      status: "failed",
      providerResponseId: null,
      failureReason: primaryFailureReason,
      errorMessage: primaryErrorDetail,
    });
  } else {
    const messageId = buildMessageId(primaryConfig.senderEmail, input.idempotencySeed ?? randomUUID());
    try {
      const transport = transportFactory(primaryConfig);
      const result    = await transport.sendMail({
        from: formatFromHeader(primaryConfig.senderName, primaryConfig.senderEmail),
        to: input.to,
        subject: input.subject,
        html: formatted.html,
        text: formatted.text,
        messageId,
      });
      attempts.push({
        providerKey: primaryProvider,
        isFallback: false,
        status: "succeeded",
        providerResponseId: result.messageId,
        failureReason: null,
        errorMessage: null,
      });
      return {
        ok: true,
        status: "sent",
        usedFallback: false,
        providerName: primaryProvider,
        providerMessageId: result.messageId,
        failureReason: null,
        errorMessage: null,
        sentAt: new Date(),
        attempts,
      };
    } catch (error) {
      const classified     = classifySmtpError(error, [primaryConfig.password]);
      primaryFailureReason = classified.failureReason;
      primaryErrorDetail   = classified.errorMessage;
      safeForFallback      = classified.safeForFallback;
      attempts.push({
        providerKey: primaryProvider,
        isFallback: false,
        status: "failed",
        providerResponseId: null,
        failureReason: primaryFailureReason,
        errorMessage: primaryErrorDetail,
      });
    }
  }

  // Step 2: Do not risk duplicate emails on ambiguous post-DATA timeouts.
  if (!safeForFallback) {
    return {
      ok: false,
      status: "failed",
      usedFallback: false,
      providerName: primaryProvider,
      providerMessageId: null,
      failureReason: primaryFailureReason,
      errorMessage: primaryErrorDetail,
      sentAt: null,
      attempts,
    };
  }

  // Step 3: Mandatory centralized Backup SMTP fallback (never recursive).
  const backupConfig = await loadConfig(BACKUP_SMTP_PURPOSE);
  if (!backupConfig || !backupConfig.enabled) {
    const backupReason = backupConfig
      ? "Backup SMTP configuration is disabled"
      : "Backup SMTP is not configured";
    attempts.push({
      providerKey: backupProvider,
      isFallback: true,
      status: "failed",
      providerResponseId: null,
      failureReason: backupReason,
      errorMessage: backupReason,
    });
    return {
      ok: false,
      status: "failed",
      usedFallback: true,
      providerName: backupProvider,
      providerMessageId: null,
      failureReason: `${primaryFailureReason}; ${backupReason}`,
      errorMessage: `Primary: ${primaryErrorDetail} | Backup: ${backupReason}`,
      sentAt: null,
      attempts,
    };
  }

  // Preserve sender identity cleanly via Reply-To when backup uses a different authenticated address.
  const replyTo =
    primaryConfig && primaryConfig.senderEmail.toLowerCase() !== backupConfig.senderEmail.toLowerCase()
      ? formatFromHeader(primaryConfig.senderName, primaryConfig.senderEmail)
      : undefined;

  const fallbackMessageId = buildMessageId(
    backupConfig.senderEmail,
    `${input.idempotencySeed ?? randomUUID()}.backup`,
  );

  try {
    const backupTransport = transportFactory(backupConfig);
    const result          = await backupTransport.sendMail({
      from: formatFromHeader(backupConfig.senderName, backupConfig.senderEmail),
      to: input.to,
      ...(replyTo ? { replyTo } : {}),
      subject: input.subject,
      html: formatted.html,
      text: formatted.text,
      messageId: fallbackMessageId,
    });
    attempts.push({
      providerKey: backupProvider,
      isFallback: true,
      status: "succeeded",
      providerResponseId: result.messageId,
      failureReason: null,
      errorMessage: null,
    });
    return {
      ok: true,
      status: "sent",
      usedFallback: true,
      providerName: backupProvider,
      providerMessageId: result.messageId,
      failureReason: null,
      errorMessage: null,
      sentAt: new Date(),
      attempts,
    };
  } catch (backupError) {
    const classified = classifySmtpError(backupError, [
      backupConfig.password,
      primaryConfig?.password ?? "",
    ]);
    attempts.push({
      providerKey: backupProvider,
      isFallback: true,
      status: "failed",
      providerResponseId: null,
      failureReason: classified.failureReason,
      errorMessage: classified.errorMessage,
    });
    return {
      ok: false,
      status: "failed",
      usedFallback: true,
      providerName: backupProvider,
      providerMessageId: null,
      failureReason: `${primaryFailureReason}; Backup failed: ${classified.failureReason}`,
      errorMessage: `Primary: ${primaryErrorDetail} | Backup: ${classified.errorMessage}`,
      sentAt: null,
      attempts,
    };
  }
}

/**
 * Description: Send a standalone purpose-routed email (Support, Help, Feedback) with fallback logging.
 * Input: Purpose, recipient, subject, description, and optional actorId.
 * Output: EmailSendOutcome + persisted `email_dispatch_logs` row id.
 * Use case: Support, Help, and Feedback modules reusing the centralized email engine.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function sendPurposeEmail(input: {
  purpose: EmailRoutingPurpose;
  to: string;
  recipientName?: string | null;
  subject: string;
  description: string;
  actorId?: string | null;
  transportFactory?: SmtpTransportFactory;
}): Promise<EmailSendOutcome & { dispatchLogId: string }> {
  const dispatchId     = randomUUID();
  const primaryPurpose = resolvePrimarySmtpPurpose(input.purpose);
  const outcome        = await sendEmailWithFallback({
    purpose: input.purpose,
    to: input.to,
    recipientName: input.recipientName,
    subject: input.subject,
    description: input.description,
    idempotencySeed: dispatchId,
    transportFactory: input.transportFactory,
  });

  const primaryAttempt = outcome.attempts.find((attempt) => !attempt.isFallback);
  const backupAttempt  = outcome.attempts.find((attempt) => attempt.isFallback);

  await getControlDb().emailDispatchLog.create({
    data: {
      id: dispatchId,
      purpose: input.purpose,
      recipientEmail: input.to,
      subject: input.subject.slice(0, 255),
      status: outcome.status,
      primaryConfigPurpose: primaryPurpose,
      usedFallback: outcome.usedFallback,
      primaryAttemptError: primaryAttempt?.errorMessage?.slice(0, 500) ?? null,
      backupAttemptError: backupAttempt?.errorMessage?.slice(0, 500) ?? null,
      providerMessageId: outcome.providerMessageId,
      sentAt: outcome.sentAt,
      createdById: input.actorId ?? null,
    },
  });

  return { ...outcome, dispatchLogId: dispatchId };
}

/**
 * Description: Validate SMTP connectivity & authentication for one configured SMTP slot.
 * Input: Platform owner id, configuration slot (`notification` | `support` | `backup`), and IP.
 * Output: `{ ok, message }` with last test metadata updated in control DB.
 * Use case: "Test Connection" button in Email Configuration settings.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function testEmailSmtpConnection(
  actorOwnerId: string,
  purposeKey: EmailConfigPurposeValue,
  ipAddress: string | null = null,
  transportFactory: SmtpTransportFactory = createNodemailerTransport,
): Promise<{ ok: boolean; message: string }> {
  const config = await readEmailConfigurationSecret(purposeKey);
  if (!config) {
    const message = "Save a valid SMTP configuration before testing connection.";
    await recordEmailConfigTestResult(purposeKey, false, message);
    return { ok: false, message };
  }

  try {
    await transportFactory(config).verify();
    const message = `SMTP connection and authentication succeeded (${config.smtpHost}:${config.smtpPort}).`;
    await recordEmailConfigTestResult(purposeKey, true, message);
    await recordAudit(getControlDb(), {
      actorType: "super_admin",
      actorId: actorOwnerId,
      tenantId: null,
      action: "notification.email_config_tested",
      targetType: "email_configuration",
      targetId: purposeKey,
      metadata: { purposeKey, mode: "connection", ok: true },
      ipAddress,
    });
    return { ok: true, message };
  } catch (error) {
    const classified = classifySmtpError(error, [config.password]);
    const message    = `${classified.failureReason}: ${classified.errorMessage}`.slice(0, 500);
    await recordEmailConfigTestResult(purposeKey, false, message);
    await recordAudit(getControlDb(), {
      actorType: "super_admin",
      actorId: actorOwnerId,
      tenantId: null,
      action: "notification.email_config_tested",
      targetType: "email_configuration",
      targetId: purposeKey,
      metadata: { purposeKey, mode: "connection", ok: false },
      ipAddress,
    });
    return { ok: false, message };
  }
}

/**
 * Description: Send a direct test email using one specific SMTP slot (without invoking fallback).
 * Input: Owner id, purpose slot, test recipient email, and IP.
 * Output: `{ ok, message }` recorded on the configuration and in `email_dispatch_logs`.
 * Use case: "Send Test Email" button per SMTP slot in Settings.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function sendEmailSmtpTestMessage(
  actorOwnerId: string,
  purposeKey: EmailConfigPurposeValue,
  rawRecipientEmail: string,
  ipAddress: string | null = null,
  transportFactory: SmtpTransportFactory = createNodemailerTransport,
): Promise<{ ok: boolean; message: string }> {
  const emailCheck = validateEmail(rawRecipientEmail);
  if (!emailCheck.ok) {
    return { ok: false, message: emailCheck.error };
  }

  const config = await readEmailConfigurationSecret(purposeKey);
  if (!config) {
    const message = "Save this SMTP configuration before sending a test email.";
    await recordEmailConfigTestResult(purposeKey, false, message);
    return { ok: false, message };
  }

  const testId    = randomUUID();
  const messageId = buildMessageId(config.senderEmail, `test-${testId}`);
  const subject   = `SMTP Test Email (${purposeKey})`;
  const formatted = formatNotificationEmailContent({
    subject,
    description: `This is a test email from the ${config.accountName} (${purposeKey}) SMTP configuration.`,
    typeLabel: "SMTP Configuration Test",
  });

  try {
    const result = await transportFactory(config).sendMail({
      from: formatFromHeader(config.senderName, config.senderEmail),
      to: emailCheck.value,
      subject,
      html: formatted.html,
      text: formatted.text,
      messageId,
    });

    const msg = `Test email accepted by SMTP server (Message ID: ${result.messageId}).`;
    await recordEmailConfigTestResult(purposeKey, true, msg);
    await getControlDb().emailDispatchLog.create({
      data: {
        id: testId,
        purpose: `test:${purposeKey}`,
        recipientEmail: emailCheck.value,
        subject,
        status: "sent",
        primaryConfigPurpose: purposeKey,
        usedFallback: false,
        providerMessageId: result.messageId,
        sentAt: new Date(),
        createdById: actorOwnerId,
      },
    });
    await recordAudit(getControlDb(), {
      actorType: "super_admin",
      actorId: actorOwnerId,
      tenantId: null,
      action: "notification.email_config_tested",
      targetType: "email_configuration",
      targetId: purposeKey,
      metadata: { purposeKey, mode: "send_test", ok: true },
      ipAddress,
    });
    return { ok: true, message: msg };
  } catch (error) {
    const classified = classifySmtpError(error, [config.password]);
    const msg        = `${classified.failureReason}: ${classified.errorMessage}`.slice(0, 500);
    await recordEmailConfigTestResult(purposeKey, false, msg);
    await getControlDb().emailDispatchLog.create({
      data: {
        id: testId,
        purpose: `test:${purposeKey}`,
        recipientEmail: emailCheck.value,
        subject,
        status: "failed",
        primaryConfigPurpose: purposeKey,
        usedFallback: false,
        primaryAttemptError: msg,
        createdById: actorOwnerId,
      },
    });
    await recordAudit(getControlDb(), {
      actorType: "super_admin",
      actorId: actorOwnerId,
      tenantId: null,
      action: "notification.email_config_tested",
      targetType: "email_configuration",
      targetId: purposeKey,
      metadata: { purposeKey, mode: "send_test", ok: false },
      ipAddress,
    });
    return { ok: false, message: msg };
  }
}
