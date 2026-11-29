import "server-only";
/**
 * Central Plug & Play Channel Registry (.vibe/memory/notification-engine.md).
 *
 * The Notification Engine discovers and executes drivers through this registry
 * without hardcoding channel-specific sending logic. Channels can be registered,
 * disabled, replaced, or removed independently without breaking other channels
 * or deleting historical notification records.
 */
import { getControlDb } from "@/lib/db/control";
import { CHANNEL_CATALOG, type ChannelKey } from "./types";
import { announcementChannelDriver } from "./drivers/announcement.driver";
import type { ChannelAvailability, NotificationChannelDriver } from "./drivers/contract";
import { emailChannelDriver } from "./drivers/email.driver";
import { pushChannelDriver } from "./drivers/push.driver";
import { smsChannelDriver } from "./drivers/sms.driver";
import { softwareChannelDriver } from "./drivers/software.driver";

const drivers = new Map<ChannelKey, NotificationChannelDriver>();

/**
 * Description: Register one notification channel driver in the central registry.
 * Input: A NotificationChannelDriver implementation.
 * Output: Nothing.
 * Use case: Built-in channels and future plug-and-play channel extensions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function registerChannelDriver(driver: NotificationChannelDriver): void {
  drivers.set(driver.key, driver);
}

/**
 * Description: Unregister a channel driver (useful for testing plug-and-play isolation and channel removal).
 * Input: Channel key.
 * Output: True if a driver was removed.
 * Use case: Verifying historical records stay readable and other channels stay healthy when one driver is removed.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function unregisterChannelDriver(key: ChannelKey): boolean {
  return drivers.delete(key);
}

/**
 * Description: Look up a registered channel driver by key.
 * Input: Channel key.
 * Output: The NotificationChannelDriver or undefined.
 * Use case: Queue worker & notification dispatch execution.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function getChannelDriver(key: ChannelKey): NotificationChannelDriver | undefined {
  return drivers.get(key);
}

/**
 * Description: Read stored channel toggle flags from `notification_channel_configs`.
 * Input: None.
 * Output: Map from channelKey -> `{ enabled, isComingSoon }`.
 * Use case: Channel availability resolution.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function readChannelRegistryFlags(): Promise<
  Map<string, { enabled: boolean; isComingSoon: boolean }>
> {
  const rows = await getControlDb().notificationChannelConfig.findMany({
    select: { channelKey: true, enabled: true, isComingSoon: true },
  });
  return new Map(rows.map((row) => [row.channelKey, { enabled: row.enabled, isComingSoon: row.isComingSoon }]));
}

/**
 * Description: Compute availability status for every catalog channel independently.
 * Input: None.
 * Output: Array of ChannelAvailability items in catalog order.
 * Use case: Create Notification form, Settings page, and server-side validation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function listChannelAvailability(): Promise<ChannelAvailability[]> {
  const flags = await readChannelRegistryFlags();

  return Promise.all(
    CHANNEL_CATALOG.map(async (entry) => {
      const driver = drivers.get(entry.key);
      const stored = flags.get(entry.key);

      if (entry.isComingSoon || stored?.isComingSoon) {
        return {
          key: entry.key,
          displayName: entry.displayName,
          registered: Boolean(driver),
          enabled: false,
          configured: false,
          available: false,
          comingSoon: true,
          supportsRetry: false,
          reason: `${entry.displayName} is Coming Soon.`,
        };
      }

      if (!driver) {
        return {
          key: entry.key,
          displayName: entry.displayName,
          registered: false,
          enabled: false,
          configured: false,
          available: false,
          comingSoon: false,
          supportsRetry: entry.supportsRetry,
          reason: `${entry.displayName} driver is not registered.`,
        };
      }

      const enabledInRegistry = stored?.enabled ?? true;
      return driver.getAvailability({ enabledInRegistry });
    }),
  );
}

/**
 * Description: Toggle a non-Coming-Soon channel enabled or disabled without affecting other channels or history.
 * Input: Channel key, boolean enabled state, and owner id.
 * Output: Updated ChannelAvailability or error message.
 * Use case: Platform Owner channel control (enabling/disabling independently).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function setChannelEnabled(
  channelKey: ChannelKey,
  enabled: boolean,
  actorOwnerId: string,
): Promise<{ ok: true; availability: ChannelAvailability } | { ok: false; error: string }> {
  const def = CHANNEL_CATALOG.find((item) => item.key === channelKey);
  if (!def) return { ok: false, error: "Unknown notification channel." };
  if (def.isComingSoon) {
    return { ok: false, error: "SMS is Coming Soon and cannot be enabled." };
  }

  await getControlDb().notificationChannelConfig.upsert({
    where: { channelKey },
    create: {
      channelKey,
      displayName: def.displayName,
      enabled,
      isComingSoon: false,
      updatedById: actorOwnerId,
    },
    update: {
      enabled,
      updatedById: actorOwnerId,
    },
  });

  const all   = await listChannelAvailability();
  const found = all.find((item) => item.key === channelKey)!;
  return { ok: true, availability: found };
}

/**
 * Description: Re-register all default built-in drivers (safe to call in startup or tests).
 * Input: None.
 * Output: Nothing.
 * Use case: Initial module load & test cleanup after unregisterChannelDriver tests.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function registerDefaultChannelDrivers(): void {
  registerChannelDriver(emailChannelDriver);
  registerChannelDriver(smsChannelDriver);
  registerChannelDriver(pushChannelDriver);
  registerChannelDriver(announcementChannelDriver);
  registerChannelDriver(softwareChannelDriver);
}

registerDefaultChannelDrivers();
