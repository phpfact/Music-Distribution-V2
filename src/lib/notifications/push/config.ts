import "server-only";
/**
 * Firebase FCM push provider configuration storage and validation
 * (.vibe/memory/notification-engine.md).
 *
 * Service Account JSON is encrypted at rest with AES-256-GCM in `secrets`
 * and is NEVER returned to the browser or client APIs.
 */
import { recordAudit } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import { createSecret, readSecret, replaceSecret } from "@/lib/secrets";
import {
  maskEmailForDisplay,
  validatePushConfigInput,
  validateServiceAccountJsonFormat,
  type PushFieldErrors,
} from "../types";

export const FIREBASE_FCM_PROVIDER = "firebase_fcm";

export type PushProviderConfigView = {
  provider: string;
  enabled: boolean;
  status: "unconfigured" | "valid" | "invalid" | "disabled";
  projectId: string;
  webApiKey: string;
  authDomain: string;
  messagingSenderId: string;
  appId: string;
  measurementId: string;
  vapidPublicKey: string;
  hasServiceAccount: boolean;
  serviceAccountClientEmailMasked: string | null;
  lastValidatedAt: string | null;
  lastValidationOk: boolean | null;
  lastValidationMessage: string | null;
  updatedAt: string | null;
};

export type PublicFirebaseWebConfig = {
  enabled: boolean;
  configured: boolean;
  provider: string;
  firebaseConfig: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    messagingSenderId: string;
    appId: string;
    measurementId?: string;
  } | null;
  vapidPublicKey: string | null;
};

export type ServiceAccountCredentials = {
  type: "service_account";
  project_id: string;
  private_key: string;
  client_email: string;
  [key: string]: unknown;
};

/**
 * Description: Return masked Firebase FCM configuration for the Settings UI (no private credentials).
 * Input: None.
 * Output: PushProviderConfigView.
 * Use case: Platform Owner Settings → Push Notification Configuration.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function getPushProviderConfigView(): Promise<PushProviderConfigView> {
  const row = await getControlDb().pushProviderConfig.findUnique({
    where: { provider: FIREBASE_FCM_PROVIDER },
  });

  if (!row) {
    return {
      provider: FIREBASE_FCM_PROVIDER,
      enabled: false,
      status: "unconfigured",
      projectId: "",
      webApiKey: "",
      authDomain: "",
      messagingSenderId: "",
      appId: "",
      measurementId: "",
      vapidPublicKey: "",
      hasServiceAccount: false,
      serviceAccountClientEmailMasked: null,
      lastValidatedAt: null,
      lastValidationOk: null,
      lastValidationMessage: null,
      updatedAt: null,
    };
  }

  return {
    provider: row.provider,
    enabled: row.enabled,
    status: row.status,
    projectId: row.projectId ?? "",
    webApiKey: row.webApiKey ?? "",
    authDomain: row.authDomain ?? "",
    messagingSenderId: row.messagingSenderId ?? "",
    appId: row.appId ?? "",
    measurementId: row.measurementId ?? "",
    vapidPublicKey: row.vapidPublicKey ?? "",
    hasServiceAccount: Boolean(row.serviceAccountSecretRef),
    serviceAccountClientEmailMasked: row.serviceAccountClientEmailMasked,
    lastValidatedAt: row.lastValidatedAt ? row.lastValidatedAt.toISOString() : null,
    lastValidationOk: row.lastValidationOk,
    lastValidationMessage: row.lastValidationMessage,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Description: Return ONLY public browser-safe Firebase Web SDK configuration for authenticated clients.
 * Input: None.
 * Output: PublicFirebaseWebConfig (never contains Service Account credentials or private keys).
 * Use case: GET /api/notifications/push/client-config and PushClientManager.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function getPublicFirebaseWebConfig(): Promise<PublicFirebaseWebConfig> {
  const row = await getControlDb().pushProviderConfig.findUnique({
    where: { provider: FIREBASE_FCM_PROVIDER },
    select: {
      provider: true,
      enabled: true,
      status: true,
      projectId: true,
      webApiKey: true,
      authDomain: true,
      messagingSenderId: true,
      appId: true,
      measurementId: true,
      vapidPublicKey: true,
      serviceAccountSecretRef: true,
    },
  });

  const configured = Boolean(
    row &&
      row.projectId &&
      row.webApiKey &&
      row.messagingSenderId &&
      row.appId &&
      row.vapidPublicKey &&
      row.serviceAccountSecretRef &&
      row.status !== "invalid",
  );

  if (!row || !row.enabled || !configured) {
    return {
      enabled: Boolean(row?.enabled),
      configured,
      provider: FIREBASE_FCM_PROVIDER,
      firebaseConfig: null,
      vapidPublicKey: null,
    };
  }

  return {
    enabled: true,
    configured: true,
    provider: row.provider,
    firebaseConfig: {
      apiKey: row.webApiKey!,
      authDomain: row.authDomain || `${row.projectId}.firebaseapp.com`,
      projectId: row.projectId!,
      messagingSenderId: row.messagingSenderId!,
      appId: row.appId!,
      ...(row.measurementId ? { measurementId: row.measurementId } : {}),
    },
    vapidPublicKey: row.vapidPublicKey!,
  };
}

/**
 * Description: Decrypt and parse the server-side Firebase Service Account JSON in memory.
 * Input: None.
 * Output: `{ projectId, vapidPublicKey, enabled, status, credentials }` or null/error.
 * Use case: FirebaseFcmProvider server-side sending & validation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function readFirebaseServerSecrets(): Promise<{
  enabled: boolean;
  status: string;
  projectId: string;
  vapidPublicKey: string;
  webApiKey: string;
  messagingSenderId: string;
  appId: string;
  serviceAccountSecretRef: string;
  credentials: ServiceAccountCredentials;
} | { error: string; enabled: boolean }> {
  const row = await getControlDb().pushProviderConfig.findUnique({
    where: { provider: FIREBASE_FCM_PROVIDER },
  });
  if (!row) return { error: "Firebase FCM is not configured.", enabled: false };
  if (!row.projectId || !row.webApiKey || !row.messagingSenderId || !row.appId) {
    return { error: "Firebase Web SDK fields are incomplete.", enabled: row.enabled };
  }
  if (!row.vapidPublicKey) {
    return { error: "Firebase VAPID Public Key is missing.", enabled: row.enabled };
  }
  if (!row.serviceAccountSecretRef) {
    return { error: "Firebase Service Account JSON is not configured.", enabled: row.enabled };
  }

  let rawJson: string;
  try {
    rawJson = await readSecret(row.serviceAccountSecretRef, "push_firebase_service_account");
  } catch (error) {
    console.error(
      `[push-config] failed to decrypt service account: ${sanitizeLogMessage(
        error instanceof Error ? error.message : String(error),
      )}`,
    );
    return { error: "Encrypted Firebase Service Account credentials could not be decrypted.", enabled: row.enabled };
  }

  const check = validateServiceAccountJsonFormat(rawJson, row.projectId);
  if (!check.ok) {
    return { error: check.error, enabled: row.enabled };
  }

  const parsed = JSON.parse(rawJson) as ServiceAccountCredentials;
  return {
    enabled: row.enabled,
    status: row.status,
    projectId: row.projectId,
    vapidPublicKey: row.vapidPublicKey,
    webApiKey: row.webApiKey,
    messagingSenderId: row.messagingSenderId,
    appId: row.appId,
    serviceAccountSecretRef: row.serviceAccountSecretRef,
    credentials: parsed,
  };
}

export type SavePushConfigResult =
  | { ok: true; config: PushProviderConfigView; message: string }
  | { ok: false; error: string; fieldErrors?: PushFieldErrors };

/**
 * Description: Save or update the Firebase FCM configuration and encrypt Service Account JSON.
 * Input: Initiating owner id, raw form payload, and client IP.
 * Output: Masked PushProviderConfigView or validation errors.
 * Use case: Platform Owner Settings → Push Notification Configuration.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function savePushProviderConfig(
  actorOwnerId: string,
  rawInput: Record<string, unknown>,
  ipAddress: string | null = null,
): Promise<SavePushConfigResult> {
  const db       = getControlDb();
  const existing = await db.pushProviderConfig.findUnique({
    where: { provider: FIREBASE_FCM_PROVIDER },
    select: {
      id: true,
      serviceAccountSecretRef: true,
      serviceAccountClientEmailMasked: true,
    },
  });

  const validated = validatePushConfigInput(rawInput, {
    hasExistingServiceAccount: Boolean(existing?.serviceAccountSecretRef),
  });
  if (!validated.ok) {
    return { ok: false, error: validated.error, fieldErrors: validated.fieldErrors };
  }

  const data      = validated.value;
  const parsedSA  = data.serviceAccountJson
    ? validateServiceAccountJsonFormat(data.serviceAccountJson, data.projectId)
    : null;
  const maskedEmail =
    parsedSA && parsedSA.ok
      ? maskEmailForDisplay(parsedSA.value.clientEmail)
      : existing?.serviceAccountClientEmailMasked ?? null;

  try {
    await db.$transaction(async (tx) => {
      let secretRef = existing?.serviceAccountSecretRef ?? null;
      if (data.serviceAccountJson) {
        if (secretRef) {
          await replaceSecret(tx, secretRef, "push_firebase_service_account", data.serviceAccountJson);
        } else {
          secretRef = await createSecret(tx, "push_firebase_service_account", data.serviceAccountJson);
        }
      }

      const nextStatus = !data.enabled ? "disabled" : "valid";
      await tx.pushProviderConfig.upsert({
        where: { provider: FIREBASE_FCM_PROVIDER },
        create: {
          provider: FIREBASE_FCM_PROVIDER,
          enabled: data.enabled,
          status: nextStatus,
          projectId: data.projectId,
          webApiKey: data.webApiKey,
          authDomain: data.authDomain || `${data.projectId}.firebaseapp.com`,
          messagingSenderId: data.messagingSenderId,
          appId: data.appId,
          measurementId: data.measurementId || null,
          vapidPublicKey: data.vapidPublicKey,
          serviceAccountSecretRef: secretRef,
          serviceAccountClientEmailMasked: maskedEmail,
          updatedById: actorOwnerId,
        },
        update: {
          enabled: data.enabled,
          status: nextStatus,
          projectId: data.projectId,
          webApiKey: data.webApiKey,
          authDomain: data.authDomain || `${data.projectId}.firebaseapp.com`,
          messagingSenderId: data.messagingSenderId,
          appId: data.appId,
          measurementId: data.measurementId || null,
          vapidPublicKey: data.vapidPublicKey,
          serviceAccountSecretRef: secretRef,
          serviceAccountClientEmailMasked: maskedEmail,
          updatedById: actorOwnerId,
        },
      });
    });

    await recordAudit(db, {
      actorType: "super_admin",
      actorId: actorOwnerId,
      tenantId: null,
      action: "notification.push_config_saved",
      targetType: "push_provider_config",
      targetId: FIREBASE_FCM_PROVIDER,
      metadata: {
        provider: FIREBASE_FCM_PROVIDER,
        enabled: data.enabled,
        projectId: data.projectId,
        updatedServiceAccount: Boolean(data.serviceAccountJson),
      },
      ipAddress,
    });

    const view = await getPushProviderConfigView();
    return {
      ok: true,
      config: view,
      message: "Firebase FCM configuration saved.",
    };
  } catch (error) {
    console.error(
      `[push-config] failed saving configuration: ${sanitizeLogMessage(
        error instanceof Error ? error.message : String(error),
        [data.serviceAccountJson],
      )}`,
    );
    return { ok: false, error: "Could not save Firebase FCM configuration. Try again." };
  }
}

/**
 * Description: Record validation result on the PushProviderConfig row.
 * Input: Validation pass/fail boolean, message, and whether the provider is currently enabled.
 * Output: Nothing.
 * Use case: Validate Push Configuration action.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function recordPushValidationResult(
  ok: boolean,
  message: string,
  enabled: boolean,
): Promise<void> {
  const status = !enabled ? "disabled" : ok ? "valid" : "invalid";
  await getControlDb().pushProviderConfig.updateMany({
    where: { provider: FIREBASE_FCM_PROVIDER },
    data: {
      status,
      lastValidatedAt: new Date(),
      lastValidationOk: ok,
      lastValidationMessage: message.slice(0, 500),
    },
  });
}
