import "server-only";
/**
 * Storage and validation for the three independent SMTP configurations:
 * `notification`, `support`, and `backup` (.vibe/memory/notification-engine.md).
 *
 * Passwords are encrypted at rest with AES-256-GCM in `secrets` and are NEVER
 * returned by any UI or API query.
 */
import { recordAudit } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import { createSecret, readSecret, replaceSecret } from "@/lib/secrets";
import {
  EMAIL_CONFIG_PURPOSES,
  validateSmtpConfigInput,
  type EmailConfigPurposeValue,
  type SmtpEncryptionValue,
  type SmtpFieldErrors,
} from "../types";

export const EMAIL_PURPOSE_META: Record<
  EmailConfigPurposeValue,
  { title: string; subtitle: string; routesSummary: string }
> = {
  notification: {
    title: "Notification Email",
    subtitle: "Primary SMTP account used for platform notifications and announcements.",
    routesSummary: "Routes: Platform Notification, Announcement",
  },
  support: {
    title: "Support Email",
    subtitle: "Primary SMTP account used for support requests, help emails, and feedback.",
    routesSummary: "Routes: Support, Help, Feedback",
  },
  backup: {
    title: "Backup Email",
    subtitle: "Centralized fallback SMTP invoked automatically whenever any primary SMTP fails.",
    routesSummary: "Fallback for: Notification Email & Support Email",
  },
};

export type EmailConfigurationView = {
  purposeKey: EmailConfigPurposeValue;
  title: string;
  subtitle: string;
  routesSummary: string;
  configured: boolean;
  accountName: string;
  senderName: string;
  senderEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string;
  hasPassword: boolean;
  encryption: SmtpEncryptionValue;
  enabled: boolean;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  updatedAt: string | null;
};

export type EmailConfigurationWithSecret = {
  id: string;
  purposeKey: EmailConfigPurposeValue;
  accountName: string;
  senderName: string;
  senderEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string;
  password: string;
  encryption: SmtpEncryptionValue;
  enabled: boolean;
};

/**
 * Description: Return all three SMTP configurations with passwords strictly omitted.
 * Input: None.
 * Output: Ordered views for `notification`, `support`, and `backup`.
 * Use case: Settings → Email Configuration screen.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function listEmailConfigurations(): Promise<EmailConfigurationView[]> {
  const rows = await getControlDb().emailConfiguration.findMany({
    select: {
      purposeKey: true,
      accountName: true,
      senderName: true,
      senderEmail: true,
      smtpHost: true,
      smtpPort: true,
      smtpUsername: true,
      passwordSecretRef: true,
      encryption: true,
      enabled: true,
      lastTestedAt: true,
      lastTestOk: true,
      lastTestMessage: true,
      updatedAt: true,
    },
  });

  const byPurpose = new Map(rows.map((row) => [row.purposeKey, row]));

  return EMAIL_CONFIG_PURPOSES.map((purposeKey) => {
    const meta = EMAIL_PURPOSE_META[purposeKey];
    const row  = byPurpose.get(purposeKey);
    if (!row) {
      return {
        purposeKey,
        title: meta.title,
        subtitle: meta.subtitle,
        routesSummary: meta.routesSummary,
        configured: false,
        accountName: "",
        senderName: "",
        senderEmail: "",
        smtpHost: "",
        smtpPort: 587,
        smtpUsername: "",
        hasPassword: false,
        encryption: "starttls",
        enabled: false,
        lastTestedAt: null,
        lastTestOk: null,
        lastTestMessage: null,
        updatedAt: null,
      };
    }

    return {
      purposeKey,
      title: meta.title,
      subtitle: meta.subtitle,
      routesSummary: meta.routesSummary,
      configured: true,
      accountName: row.accountName,
      senderName: row.senderName,
      senderEmail: row.senderEmail,
      smtpHost: row.smtpHost,
      smtpPort: row.smtpPort,
      smtpUsername: row.smtpUsername,
      hasPassword: Boolean(row.passwordSecretRef),
      encryption: row.encryption,
      enabled: row.enabled,
      lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
      lastTestOk: row.lastTestOk,
      lastTestMessage: row.lastTestMessage,
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

/**
 * Description: Load one SMTP configuration together with its decrypted password for server-side sending.
 * Input: Configuration purpose (`notification`, `support`, or `backup`).
 * Output: Config + plaintext password in memory, or null when unconfigured/disabled/unreadable.
 * Use case: Mailer transport construction (never serialized or returned to clients).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function readEmailConfigurationSecret(
  purposeKey: EmailConfigPurposeValue,
): Promise<EmailConfigurationWithSecret | null> {
  const row = await getControlDb().emailConfiguration.findUnique({
    where: { purposeKey },
  });
  if (!row) return null;

  try {
    const password = await readSecret(row.passwordSecretRef, "email_smtp_password");
    return {
      id: row.id,
      purposeKey: row.purposeKey,
      accountName: row.accountName,
      senderName: row.senderName,
      senderEmail: row.senderEmail,
      smtpHost: row.smtpHost,
      smtpPort: row.smtpPort,
      smtpUsername: row.smtpUsername,
      password,
      encryption: row.encryption,
      enabled: row.enabled,
    };
  } catch (error) {
    console.error(
      `[email-config] failed to decrypt password for ${purposeKey}: ${sanitizeLogMessage(
        error instanceof Error ? error.message : String(error),
      )}`,
    );
    return null;
  }
}

export type SaveEmailConfigResult =
  | { ok: true; config: EmailConfigurationView; message: string }
  | { ok: false; error: string; fieldErrors?: SmtpFieldErrors };

/**
 * Description: Create or update one of the three independent SMTP configurations.
 * Input: Initiating Platform Owner id, untrusted form fields, and client IP for audit.
 * Output: Masked EmailConfigurationView or validation error.
 * Use case: Platform Owner Settings → Email Configuration.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function saveEmailConfiguration(
  actorOwnerId: string,
  rawInput: Record<string, unknown>,
  ipAddress: string | null = null,
): Promise<SaveEmailConfigResult> {
  const requestedPurpose = EMAIL_CONFIG_PURPOSES.find((item) => item === rawInput.purposeKey);
  if (!requestedPurpose) {
    return { ok: false, error: "Invalid SMTP configuration slot." };
  }

  const db       = getControlDb();
  const existing = await db.emailConfiguration.findUnique({
    where: { purposeKey: requestedPurpose },
    select: { id: true, passwordSecretRef: true },
  });

  const validated = validateSmtpConfigInput(rawInput, {
    hasExistingPassword: Boolean(existing?.passwordSecretRef),
  });
  if (!validated.ok) {
    return { ok: false, error: validated.error, fieldErrors: validated.fieldErrors };
  }

  const data    = validated.value;
  const isNew   = !existing;
  const action  = isNew ? "created" : "updated";

  try {
    await db.$transaction(async (tx) => {
      let secretRef = existing?.passwordSecretRef ?? "";
      if (data.smtpPassword.length > 0) {
        if (secretRef) {
          await replaceSecret(tx, secretRef, "email_smtp_password", data.smtpPassword);
        } else {
          secretRef = await createSecret(tx, "email_smtp_password", data.smtpPassword);
        }
      }

      await tx.emailConfiguration.upsert({
        where: { purposeKey: data.purposeKey },
        create: {
          purposeKey: data.purposeKey,
          accountName: data.accountName,
          senderName: data.senderName,
          senderEmail: data.senderEmail,
          smtpHost: data.smtpHost,
          smtpPort: data.smtpPort,
          smtpUsername: data.smtpUsername,
          passwordSecretRef: secretRef,
          encryption: data.encryption,
          enabled: data.enabled,
          updatedById: actorOwnerId,
        },
        update: {
          accountName: data.accountName,
          senderName: data.senderName,
          senderEmail: data.senderEmail,
          smtpHost: data.smtpHost,
          smtpPort: data.smtpPort,
          smtpUsername: data.smtpUsername,
          passwordSecretRef: secretRef,
          encryption: data.encryption,
          enabled: data.enabled,
          updatedById: actorOwnerId,
        },
      });
    });

    await recordAudit(db, {
      actorType: "super_admin",
      actorId: actorOwnerId,
      tenantId: null,
      action: "notification.email_config_saved",
      targetType: "email_configuration",
      targetId: data.purposeKey,
      metadata: {
        purposeKey: data.purposeKey,
        operation: action,
        enabled: data.enabled,
        encryption: data.encryption,
        smtpHost: data.smtpHost,
        smtpPort: data.smtpPort,
      },
      ipAddress,
    });

    const all     = await listEmailConfigurations();
    const updated = all.find((item) => item.purposeKey === data.purposeKey);
    if (!updated) {
      return { ok: false, error: "Configuration saved, but could not reload view." };
    }
    return {
      ok: true,
      config: updated,
      message: `${EMAIL_PURPOSE_META[data.purposeKey].title} configuration ${action}.`,
    };
  } catch (error) {
    console.error(
      `[email-config] failed saving ${data.purposeKey}: ${sanitizeLogMessage(
        error instanceof Error ? error.message : String(error),
        [data.smtpPassword],
      )}`,
    );
    return { ok: false, error: "Could not save SMTP configuration. Try again." };
  }
}

/**
 * Description: Persist the result of a connection test or test email on an SMTP configuration row.
 * Input: Purpose key, pass/fail boolean, and sanitized status message.
 * Output: Nothing.
 * Use case: Test Connection and Send Test Email actions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function recordEmailConfigTestResult(
  purposeKey: EmailConfigPurposeValue,
  ok: boolean,
  message: string,
): Promise<void> {
  await getControlDb().emailConfiguration.updateMany({
    where: { purposeKey },
    data: {
      lastTestedAt: new Date(),
      lastTestOk: ok,
      lastTestMessage: message.slice(0, 500),
    },
  });
}
