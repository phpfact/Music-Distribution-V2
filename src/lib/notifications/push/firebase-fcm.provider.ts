import "server-only";
/**
 * Firebase Cloud Messaging (FCM) push provider using `firebase-admin`
 * (.vibe/memory/notification-engine.md).
 */
import { createHash } from "node:crypto";
import { cert, deleteApp, getApps, initializeApp, type App } from "firebase-admin/app";
import { getMessaging, type MulticastMessage } from "firebase-admin/messaging";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import {
  FIREBASE_FCM_PROVIDER,
  readFirebaseServerSecrets,
  recordPushValidationResult,
  type ServiceAccountCredentials,
} from "./config";
import {
  registerPushProvider,
  type PushBatchSendResult,
  type PushMessagePayload,
  type PushNotificationProvider,
  type PushProviderAvailability,
  type PushTokenSendResult,
} from "./provider";

const INVALID_TOKEN_ERROR_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
  "messaging/mismatched-credential",
]);

export type FcmMulticastSender = (
  app: App,
  message: MulticastMessage,
) => Promise<{
  responses: Array<{
    success: boolean;
    messageId?: string;
    error?: { code?: string; message?: string };
  }>;
}>;

const globalForFcm = globalThis as typeof globalThis & {
  __fcmAppState?: { fingerprint: string; app: App };
};

/**
 * Description: Build a deterministic hash of Firebase credentials to refresh cached Admin SDK apps when credentials rotate.
 * Input: Project id, secret ref, and client email.
 * Output: SHA-256 hex string.
 * Use case: getOrCreateFirebaseAdminApp.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
function credentialFingerprint(projectId: string, secretRef: string, clientEmail: string): string {
  return createHash("sha256")
    .update(`${projectId}:${secretRef}:${clientEmail}`)
    .digest("hex")
    .slice(0, 24);
}

/**
 * Description: Return a cached Firebase Admin App matching the current encrypted Service Account credentials.
 * Input: Decrypted ServiceAccountCredentials and fingerprint.
 * Output: Firebase Admin `App`.
 * Use case: FirebaseFcmProvider sending & validation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function getOrCreateFirebaseAdminApp(
  credentials: ServiceAccountCredentials,
  fingerprint: string,
): Promise<App> {
  if (globalForFcm.__fcmAppState?.fingerprint === fingerprint) {
    return globalForFcm.__fcmAppState.app;
  }

  const appName  = `md-fcm-${fingerprint}`;
  const existing = getApps().find((candidate) => candidate.name === appName);
  if (existing) {
    globalForFcm.__fcmAppState = { fingerprint, app: existing };
    return existing;
  }

  if (globalForFcm.__fcmAppState) {
    await deleteApp(globalForFcm.__fcmAppState.app).catch(() => undefined);
    globalForFcm.__fcmAppState = undefined;
  }

  const app = initializeApp(
    {
      credential: cert({
        projectId: credentials.project_id,
        clientEmail: credentials.client_email,
        privateKey: credentials.private_key,
      }),
      projectId: credentials.project_id,
    },
    appName,
  );

  globalForFcm.__fcmAppState = { fingerprint, app };
  return app;
}

const defaultFcmSender: FcmMulticastSender = async (app, message) => {
  const response = await getMessaging(app).sendEachForMulticast(message);
  return {
    responses: response.responses.map((item) => ({
      success: item.success,
      messageId: item.messageId,
      error: item.error ? { code: item.error.code, message: item.error.message } : undefined,
    })),
  };
};

/**
 * Description: Construct a Firebase Cloud Messaging provider instance (supports sender injection for tests).
 * Input: Optional custom FcmMulticastSender and secrets loader.
 * Output: PushNotificationProvider implementation.
 * Use case: Production FCM sending & automated push tests.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function createFirebaseFcmProvider(options?: {
  sender?: FcmMulticastSender;
  loadSecrets?: typeof readFirebaseServerSecrets;
}): PushNotificationProvider {
  const sender      = options?.sender ?? defaultFcmSender;
  const loadSecrets = options?.loadSecrets ?? readFirebaseServerSecrets;

  return {
    providerKey: FIREBASE_FCM_PROVIDER,
    displayName: "Firebase Cloud Messaging (FCM)",

    async getAvailability(): Promise<PushProviderAvailability> {
      const state = await loadSecrets();
      if ("error" in state) {
        return {
          providerKey: FIREBASE_FCM_PROVIDER,
          displayName: "Firebase Cloud Messaging (FCM)",
          enabled: state.enabled,
          configured: false,
          available: false,
          reason: state.error,
        };
      }
      if (!state.enabled) {
        return {
          providerKey: FIREBASE_FCM_PROVIDER,
          displayName: "Firebase Cloud Messaging (FCM)",
          enabled: false,
          configured: true,
          available: false,
          reason: "Push notifications are disabled in Push Notification settings.",
        };
      }
      return {
        providerKey: FIREBASE_FCM_PROVIDER,
        displayName: "Firebase Cloud Messaging (FCM)",
        enabled: true,
        configured: true,
        available: true,
        reason: null,
      };
    },

    async validateStoredConfiguration(): Promise<{ ok: boolean; message: string }> {
      const state = await loadSecrets();
      if ("error" in state) {
        await recordPushValidationResult(false, state.error, state.enabled);
        return { ok: false, message: state.error };
      }
      try {
        const fingerprint = credentialFingerprint(
          state.projectId,
          state.serviceAccountSecretRef,
          state.credentials.client_email,
        );
        const app       = await getOrCreateFirebaseAdminApp(state.credentials, fingerprint);
        const messaging = getMessaging(app);
        // Verify credential minting / messaging initialization cleanly.
        const tokenGetter = (app.options.credential as { getAccessToken?: () => Promise<unknown> } | undefined)?.getAccessToken;
        if (!messaging) throw new Error("Firebase Messaging client could not be initialized.");
        if (typeof tokenGetter === "function" && process.env.NODE_ENV !== "test") {
          // Validate private key signing locally or OAuth token exchange when live network is used.
          await tokenGetter.call(app.options.credential);
        }
        const message = `Firebase FCM configuration validated for project "${state.projectId}".`;
        await recordPushValidationResult(true, message, state.enabled);
        return { ok: true, message };
      } catch (error) {
        const message = `Firebase credential validation failed: ${sanitizeLogMessage(
          error instanceof Error ? error.message : String(error),
          [state.credentials.private_key],
        )}`.slice(0, 500);
        await recordPushValidationResult(false, message, state.enabled);
        return { ok: false, message };
      }
    },

    async sendToTokens(
      tokens: readonly string[],
      message: PushMessagePayload,
    ): Promise<PushBatchSendResult> {
      if (tokens.length === 0) {
        return {
          ok: false,
          providerKey: FIREBASE_FCM_PROVIDER,
          sentCount: 0,
          failedCount: 0,
          invalidTokens: [],
          results: [],
          fatalError: "No active push subscriptions found.",
        };
      }

      const state = await loadSecrets();
      if ("error" in state) {
        return {
          ok: false,
          providerKey: FIREBASE_FCM_PROVIDER,
          sentCount: 0,
          failedCount: tokens.length,
          invalidTokens: [],
          results: [],
          fatalError: state.error,
        };
      }
      if (!state.enabled) {
        return {
          ok: false,
          providerKey: FIREBASE_FCM_PROVIDER,
          sentCount: 0,
          failedCount: tokens.length,
          invalidTokens: [],
          results: [],
          fatalError: "Firebase FCM push provider is disabled.",
        };
      }

      try {
        const fingerprint = credentialFingerprint(
          state.projectId,
          state.serviceAccountSecretRef,
          state.credentials.client_email,
        );
        const app = await getOrCreateFirebaseAdminApp(state.credentials, fingerprint);

        const multicast: MulticastMessage = {
          tokens: [...tokens],
          notification: {
            title: message.title.slice(0, 255),
            body: message.body.slice(0, 2000),
          },
          webpush: {
            notification: {
              title: message.title.slice(0, 255),
              body: message.body.slice(0, 2000),
            },
            ...(message.link ? { fcmOptions: { link: message.link } } : {}),
          },
          ...(message.data ? { data: message.data } : {}),
        };

        const batch   = await sender(app, multicast);
        const results: PushTokenSendResult[] = [];
        const invalidTokens: Array<{ token: string; reason: string }> = [];
        let sentCount   = 0;
        let failedCount = 0;

        for (let idx = 0; idx < tokens.length; idx += 1) {
          const token = tokens[idx]!;
          const res   = batch.responses[idx];
          if (res?.success) {
            sentCount += 1;
            results.push({ token, ok: true, messageId: res.messageId ?? null });
          } else {
            failedCount += 1;
            const code    = res?.error?.code ?? "messaging/unknown-error";
            const errMsg  = sanitizeLogMessage(res?.error?.message ?? "FCM send failed", [
              state.credentials.private_key,
            ]);
            const invalid = INVALID_TOKEN_ERROR_CODES.has(code);
            if (invalid) {
              invalidTokens.push({ token, reason: `${code}: ${errMsg}`.slice(0, 255) });
            }
            results.push({
              token,
              ok: false,
              invalidToken: invalid,
              errorCode: code,
              errorMessage: errMsg,
            });
          }
        }

        return {
          ok: sentCount > 0,
          providerKey: FIREBASE_FCM_PROVIDER,
          sentCount,
          failedCount,
          invalidTokens,
          results,
        };
      } catch (error) {
        const fatal = sanitizeLogMessage(
          error instanceof Error ? error.message : String(error),
          [state.credentials.private_key],
        );
        return {
          ok: false,
          providerKey: FIREBASE_FCM_PROVIDER,
          sentCount: 0,
          failedCount: tokens.length,
          invalidTokens: [],
          results: [],
          fatalError: fatal,
        };
      }
    },
  };
}

// Register Firebase FCM as the primary push provider.
export const firebaseFcmProvider = createFirebaseFcmProvider();
registerPushProvider(firebaseFcmProvider);
