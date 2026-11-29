"use server";
/**
 * Server Actions for Platform Owner Notification Settings
 * (.vibe/memory/notification-engine.md).
 *
 * Strictly enforces `platform.notifications.settings` authorization,
 * server-side validation, rate limiting, and audit logging.
 * Plaintext SMTP passwords and Firebase Service Account credentials are never returned.
 */
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { recordAudit } from "@/lib/audit";
import { authorizePlatformAction } from "@/lib/authz/platform";
import { getControlDb } from "@/lib/db/control";
import {
  listEmailConfigurations,
  saveEmailConfiguration,
  type EmailConfigurationView,
  type SaveEmailConfigResult,
} from "@/lib/notifications/email/config";
import { sendEmailSmtpTestMessage, testEmailSmtpConnection } from "@/lib/notifications/email/mailer";
import {
  getPushProviderConfigView,
  savePushProviderConfig,
  type PushProviderConfigView,
  type SavePushConfigResult,
} from "@/lib/notifications/push/config";
import { firebaseFcmProvider } from "@/lib/notifications/push/firebase-fcm.provider";
import { FIREBASE_FCM_PROVIDER } from "@/lib/notifications/push/config";
import { sendTestPushNotification } from "@/lib/notifications/push/subscriptions";
import type { ChannelAvailability } from "@/lib/notifications/drivers/contract";
import { listChannelAvailability, setChannelEnabled } from "@/lib/notifications/registry";
import {
  CHANNEL_KEYS,
  EMAIL_CONFIG_PURPOSES,
  type ChannelKey,
  type EmailConfigPurposeValue,
} from "@/lib/notifications/types";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { consumeRateLimit } from "@/lib/rate-limit";

async function requireSettingsAuth(rateAction?: string, limit = 30) {
  const ipAddress     = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  const authorization = await authorizePlatformAction("platform.notifications.settings", { ipAddress });
  if (!authorization.ok) {
    return { ok: false as const, error: authorization.error, ipAddress };
  }

  if (rateAction) {
    const rl = await consumeRateLimit({
      key: `notif-settings:${rateAction}:${authorization.session.owner.id}`,
      limit,
      windowSeconds: 60,
    });
    if (rl === "limited") {
      return {
        ok: false as const,
        error: "Too many requests. Wait a moment and try again.",
        ipAddress,
      };
    }
    if (rl === "unavailable") {
      return {
        ok: false as const,
        error: "Rate limiter unavailable. Try again shortly.",
        ipAddress,
      };
    }
  }

  return {
    ok: true as const,
    ownerId: authorization.session.owner.id,
    ipAddress,
  };
}

function parsePurposeKey(raw: unknown): EmailConfigPurposeValue | null {
  return EMAIL_CONFIG_PURPOSES.find((item) => item === raw) ?? null;
}

function revalidateNotificationPages(): void {
  try {
    revalidatePath("/platform/settings/notifications");
    revalidatePath("/platform/notifications");
    revalidatePath("/platform/notifications/new");
  } catch {
    // Revalidation failure should not turn a persisted change into an action failure.
  }
}

/**
 * Description: Save or update one of the three independent SMTP configurations (`notification`, `support`, `backup`).
 * Input: Form object with purposeKey, account/sender/SMTP fields, optional password, encryption, enabled.
 * Output: SaveEmailConfigResult + refreshed EmailConfigurationView list.
 * Use case: Settings -> Email Configuration forms.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function saveEmailConfigAction(
  rawInput: Record<string, unknown>,
): Promise<SaveEmailConfigResult & { configs?: EmailConfigurationView[]; channels?: ChannelAvailability[] }> {
  const gate = await requireSettingsAuth("save-email", 25);
  if (!gate.ok) return { ok: false, error: gate.error };

  const result = await saveEmailConfiguration(gate.ownerId, rawInput, gate.ipAddress);
  if (!result.ok) return result;

  revalidateNotificationPages();
  const [configs, channels] = await Promise.all([listEmailConfigurations(), listChannelAvailability()]);
  return { ...result, configs, channels };
}

/**
 * Description: Verify SMTP connection and authentication for a specific SMTP slot.
 * Input: `purposeKey` (`notification` | `support` | `backup`).
 * Output: `{ ok, message, configs }`.
 * Use case: Settings -> Email Configuration -> "Test Connection".
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function testEmailConnectionAction(
  rawPurposeKey: unknown,
): Promise<{ ok: boolean; message: string; configs?: EmailConfigurationView[] }> {
  const gate = await requireSettingsAuth("test-email-conn", 15);
  if (!gate.ok) return { ok: false, message: gate.error };

  const purposeKey = parsePurposeKey(rawPurposeKey);
  if (!purposeKey) return { ok: false, message: "Invalid SMTP configuration slot." };

  const result  = await testEmailSmtpConnection(gate.ownerId, purposeKey, gate.ipAddress);
  const configs = await listEmailConfigurations();
  revalidateNotificationPages();
  return { ...result, configs };
}

/**
 * Description: Send a live test email through one specific SMTP slot (`notification`, `support`, or `backup`).
 * Input: `purposeKey` and destination email address.
 * Output: `{ ok, message, configs }`.
 * Use case: Settings -> Email Configuration -> "Send Test Email".
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function sendTestEmailAction(
  rawPurposeKey: unknown,
  rawRecipientEmail: unknown,
): Promise<{ ok: boolean; message: string; configs?: EmailConfigurationView[] }> {
  const gate = await requireSettingsAuth("send-test-email", 10);
  if (!gate.ok) return { ok: false, message: gate.error };

  const purposeKey = parsePurposeKey(rawPurposeKey);
  if (!purposeKey) return { ok: false, message: "Invalid SMTP configuration slot." };

  const recipient = typeof rawRecipientEmail === "string" ? rawRecipientEmail : "";
  const result    = await sendEmailSmtpTestMessage(gate.ownerId, purposeKey, recipient, gate.ipAddress);
  const configs   = await listEmailConfigurations();
  revalidateNotificationPages();
  return { ...result, configs };
}

/**
 * Description: Save or update Firebase Cloud Messaging (FCM) Web SDK and encrypted Service Account settings.
 * Input: Firebase project/Web SDK fields and optional replacement Service Account JSON.
 * Output: SavePushConfigResult + refreshed channels availability.
 * Use case: Settings -> Push Notification Configuration.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function savePushConfigAction(
  rawInput: Record<string, unknown>,
): Promise<SavePushConfigResult & { channels?: ChannelAvailability[] }> {
  const gate = await requireSettingsAuth("save-push", 20);
  if (!gate.ok) return { ok: false, error: gate.error };

  const result = await savePushProviderConfig(gate.ownerId, rawInput, gate.ipAddress);
  if (!result.ok) return result;

  revalidateNotificationPages();
  const channels = await listChannelAvailability();
  return { ...result, channels };
}

/**
 * Description: Validate the stored encrypted Firebase Service Account JSON with Firebase Admin SDK.
 * Input: None.
 * Output: `{ ok, message, config, channels }`.
 * Use case: Settings -> Push Notification Configuration -> "Validate Configuration".
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function validatePushConfigAction(): Promise<{
  ok: boolean;
  message: string;
  config?: PushProviderConfigView;
  channels?: ChannelAvailability[];
}> {
  const gate = await requireSettingsAuth("validate-push", 12);
  if (!gate.ok) return { ok: false, message: gate.error };

  const result = await firebaseFcmProvider.validateStoredConfiguration();
  await recordAudit(getControlDb(), {
    actorType: "super_admin",
    actorId: gate.ownerId,
    tenantId: null,
    action: "notification.push_config_validated",
    targetType: "push_provider_config",
    targetId: FIREBASE_FCM_PROVIDER,
    metadata: { ok: result.ok },
    ipAddress: gate.ipAddress,
  });

  const [config, channels] = await Promise.all([getPushProviderConfigView(), listChannelAvailability()]);
  revalidateNotificationPages();
  return { ...result, config, channels };
}

/**
 * Description: Send a live Test Push Notification via Firebase FCM to the owner's registered browser or an explicit token.
 * Input: Optional explicit FCM device token string.
 * Output: `{ ok, message }`.
 * Use case: Settings -> Push Notification Configuration -> "Send Test Push Notification".
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function sendTestPushAction(
  rawExplicitToken: unknown,
): Promise<{ ok: boolean; message: string }> {
  const gate = await requireSettingsAuth("send-test-push", 10);
  if (!gate.ok) return { ok: false, message: gate.error };

  const explicitToken = typeof rawExplicitToken === "string" && rawExplicitToken.trim() ? rawExplicitToken.trim() : null;
  return sendTestPushNotification(gate.ownerId, explicitToken, gate.ipAddress);
}

/**
 * Description: Independently enable or disable an active notification channel (`SMS` cannot be enabled).
 * Input: Channel key and boolean enabled state.
 * Output: `{ ok, channels?, error? }`.
 * Use case: Settings -> Channel Availability toggles.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function toggleChannelAction(
  rawChannelKey: unknown,
  rawEnabled: unknown,
): Promise<{ ok: boolean; channels?: ChannelAvailability[]; error?: string }> {
  const gate = await requireSettingsAuth("toggle-channel", 30);
  if (!gate.ok) return { ok: false, error: gate.error };

  const channelKey = CHANNEL_KEYS.find((item) => item === rawChannelKey) as ChannelKey | undefined;
  if (!channelKey) return { ok: false, error: "Unknown notification channel." };

  const enabled = rawEnabled === true;
  const result  = await setChannelEnabled(channelKey, enabled, gate.ownerId);
  if (!result.ok) return { ok: false, error: result.error };

  await recordAudit(getControlDb(), {
    actorType: "super_admin",
    actorId: gate.ownerId,
    tenantId: null,
    action: "notification.channel_toggled",
    targetType: "notification_channel",
    targetId: channelKey,
    metadata: { channelKey, enabled },
    ipAddress: gate.ipAddress,
  });

  revalidateNotificationPages();
  const channels = await listChannelAvailability();
  return { ok: true, channels };
}
