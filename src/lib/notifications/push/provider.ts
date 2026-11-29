/**
 * Extensible Push Provider contract and registry (.vibe/memory/notification-engine.md).
 *
 * Firebase Cloud Messaging (`firebase_fcm`) is the primary provider. Adding another
 * push provider in the future only requires implementing `PushNotificationProvider`
 * and registering it here without rewriting the central Notification Engine.
 */

export type PushMessagePayload = {
  title: string;
  body: string;
  link?: string;
  data?: Record<string, string>;
};

export type PushTokenSendResult = {
  token: string;
  ok: boolean;
  messageId?: string | null;
  invalidToken?: boolean;
  errorCode?: string | null;
  errorMessage?: string | null;
};

export type PushBatchSendResult = {
  ok: boolean;
  providerKey: string;
  sentCount: number;
  failedCount: number;
  invalidTokens: Array<{ token: string; reason: string }>;
  results: PushTokenSendResult[];
  fatalError?: string | null;
};

export type PushProviderAvailability = {
  providerKey: string;
  displayName: string;
  enabled: boolean;
  configured: boolean;
  available: boolean;
  reason: string | null;
};

export interface PushNotificationProvider {
  readonly providerKey: string;
  readonly displayName: string;

  getAvailability(): Promise<PushProviderAvailability>;
  validateStoredConfiguration(): Promise<{ ok: boolean; message: string }>;
  sendToTokens(tokens: readonly string[], message: PushMessagePayload): Promise<PushBatchSendResult>;
}

const pushProviders = new Map<string, PushNotificationProvider>();

/**
 * Description: Register a push notification provider in the central push registry.
 * Input: A PushNotificationProvider instance.
 * Output: Nothing.
 * Use case: Pluggable push provider architecture (initially `firebase_fcm`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function registerPushProvider(provider: PushNotificationProvider): void {
  pushProviders.set(provider.providerKey, provider);
}

/**
 * Description: Look up a registered push provider by key.
 * Input: Provider key (default: `"firebase_fcm"`).
 * Output: The provider or undefined.
 * Use case: PushDriver and Push Settings actions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function getPushProvider(providerKey = "firebase_fcm"): PushNotificationProvider | undefined {
  return pushProviders.get(providerKey);
}

/**
 * Description: List all registered push providers.
 * Input: None.
 * Output: Array of PushNotificationProvider instances.
 * Use case: Settings UI & availability diagnostics.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function listPushProviders(): PushNotificationProvider[] {
  return [...pushProviders.values()];
}
