"use client";

import { BellOff, BellRing, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

export type NotificationPanel = "platform" | "tenant" | "customer";

/**
 * Description: Return the panel-scoped Notification API base path so browser requests include the panel's path-scoped session cookie.
 * Input: Panel identifier (`platform` | `tenant` | `customer`).
 * Output: Base path string (`/<panel>/api/notifications`).
 * Use case: NotificationBell, NotificationInboxView, and PushClientManager fetch calls.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function notificationApiBase(panel: NotificationPanel): string {
  return `/${panel}/api/notifications`;
}

type PublicPushClientConfig = {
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
  activeDeviceCount: number;
};

type ForegroundToast = {
  id: string;
  title: string;
  body: string;
  url: string;
};

export type PushRegistrationState =
  | "loading"
  | "unsupported"
  | "unconfigured"
  | "prompt"
  | "granted"
  | "denied"
  | "error";

const PUSH_STATE_EVENT = "md:push-state-changed";
export const NOTIFICATION_RECEIVED_EVENT = "md:notification-received";

function isModalDialogOpen(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector('[role="dialog"][data-state="open"], dialog[open]'));
}

function browserSupportsWebPush(): boolean {
  return (
    typeof window !== "undefined" &&
    "Notification" in window &&
    "serviceWorker" in navigator &&
    "PushManager" in window
  );
}

/**
 * Description: Register the self-hosted service worker and obtain/sync an FCM browser token.
 * Input: Panel name and public non-secret Firebase Web SDK config.
 * Output: Current FCM registration token or throws on error.
 * Use case: PushClientManager auto-sync (when already granted) and explicit user opt-in.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
async function syncFirebaseToken(
  panel: NotificationPanel,
  config: PublicPushClientConfig,
  onForegroundMessage: (toast: ForegroundToast) => void,
): Promise<{ token: string; activeDeviceCount: number }> {
  if (!config.firebaseConfig || !config.vapidPublicKey) {
    throw new Error("Push notifications are not configured by the platform administrator.");
  }

  const [{ getApps, initializeApp }, { getMessaging, getToken, onMessage }] = await Promise.all([
    import("firebase/app"),
    import("firebase/messaging"),
  ]);

  const appName = `md-web-${panel}-${config.firebaseConfig.projectId}`;
  const app     = getApps().find((candidate) => candidate.name === appName) ?? initializeApp(config.firebaseConfig, appName);

  const registration = await navigator.serviceWorker.register("/firebase-messaging-sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;

  const messaging = getMessaging(app);
  const token     = await getToken(messaging, {
    vapidKey: config.vapidPublicKey,
    serviceWorkerRegistration: registration,
  });

  if (!token) {
    throw new Error("Browser did not issue an FCM registration token.");
  }

  // Attach foreground listener once per app mount.
  onMessage(messaging, (payload) => {
    const title = payload.notification?.title || payload.data?.title || "New Notification";
    const body  = payload.notification?.body || payload.data?.body || "";
    const url   = payload.fcmOptions?.link || payload.data?.url || "/";

    window.dispatchEvent(new CustomEvent(NOTIFICATION_RECEIVED_EVENT));
    if (!isModalDialogOpen()) {
      onForegroundMessage({
        id: payload.messageId || `${Date.now()}`,
        title,
        body,
        url,
      });
    }
  });

  const resp = await fetch(`${notificationApiBase(panel)}/push/subscriptions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      panel,
      token,
      deviceLabel: navigator.platform || "Web Browser",
    }),
  });
  if (!resp.ok) {
    const err = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || "Could not register push subscription.");
  }
  const data = (await resp.json()) as { activeDeviceCount?: number };
  return { token, activeDeviceCount: data.activeDeviceCount ?? 1 };
}

/**
 * Description: Manage Web Push / Firebase FCM lifecycle for the authenticated user across any panel.
 * Input: Panel identifier (`platform` | `tenant` | `customer`).
 * Output: Background FCM registration, foreground notification toast region, and state events.
 * Use case: Mounted in Platform Topbar, Tenant Header, and Customer Header.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function PushClientManager({ panel }: { panel: NotificationPanel }) {
  const [toasts, setToasts] = useState<ForegroundToast[]>([]);
  const syncedRef           = useRef(false);
  const liveRegionRef       = useRef<HTMLDivElement>(null);

  const pushToast = useCallback((toast: ForegroundToast) => {
    setToasts((prev) => [toast, ...prev].slice(0, 3));
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    if (syncedRef.current) return;
    syncedRef.current = true;

    if (!browserSupportsWebPush()) {
      window.dispatchEvent(new CustomEvent(PUSH_STATE_EVENT, { detail: { state: "unsupported", count: 0 } }));
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const resp = await fetch(`${notificationApiBase(panel)}/push/client-config`, {
          cache: "no-store",
        });
        if (!resp.ok) return;
        const config = (await resp.json()) as PublicPushClientConfig;
        if (cancelled) return;

        if (!config.enabled || !config.configured || !config.firebaseConfig || !config.vapidPublicKey) {
          window.dispatchEvent(
            new CustomEvent(PUSH_STATE_EVENT, { detail: { state: "unconfigured", count: config.activeDeviceCount } }),
          );
          return;
        }

        const permission = Notification.permission;
        if (permission === "denied") {
          window.dispatchEvent(
            new CustomEvent(PUSH_STATE_EVENT, { detail: { state: "denied", count: config.activeDeviceCount } }),
          );
          return;
        }

        if (permission === "granted") {
          const synced = await syncFirebaseToken(panel, config, pushToast);
          if (!cancelled) {
            window.dispatchEvent(
              new CustomEvent(PUSH_STATE_EVENT, { detail: { state: "granted", count: synced.activeDeviceCount } }),
            );
          }
          return;
        }

        window.dispatchEvent(
          new CustomEvent(PUSH_STATE_EVENT, { detail: { state: "prompt", count: config.activeDeviceCount } }),
        );
      } catch {
        if (!cancelled) {
          window.dispatchEvent(new CustomEvent(PUSH_STATE_EVENT, { detail: { state: "error", count: 0 } }));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [panel, pushToast]);

  return (
    <>
      <div ref={liveRegionRef} className="sr-only" aria-live="polite" aria-atomic="true">
        {toasts[0] ? `${toasts[0].title}: ${toasts[0].body}` : ""}
      </div>
      {toasts.length > 0 ? (
        <div
          role="region"
          aria-label="Live push notifications"
          className="fixed right-4 bottom-4 z-50 flex w-full max-w-sm flex-col gap-2"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="flex items-start gap-3 rounded-lg border border-border bg-surface-elevated p-3.5 text-fg shadow-lg"
            >
              <BellRing aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium text-fg">{toast.title}</p>
                {toast.body ? <p className="line-clamp-2 text-xs text-fg-muted">{toast.body}</p> : null}
                <Link
                  href={toast.url.startsWith("/") ? toast.url : "/"}
                  className="inline-block text-xs font-medium text-primary hover:underline"
                  onClick={() => dismissToast(toast.id)}
                >
                  Open notification
                </Link>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Dismiss notification"
                onClick={() => dismissToast(toast.id)}
              >
                <X aria-hidden="true" className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

/**
 * Description: Interactive control allowing any authenticated user to enable or inspect Web Push status on their browser.
 * Input: Panel identifier (`platform` | `tenant` | `customer`).
 * Output: Accessible status button / permission trigger handling granted, denied, prompt, and unsupported browsers.
 * Use case: Inside NotificationBell popover footer and Inbox header.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function PushOptInControl({ panel }: { panel: NotificationPanel }) {
  const [state, setState]         = useState<PushRegistrationState>("loading");
  const [deviceCount, setCount]   = useState(0);
  const [busy, setBusy]           = useState(false);
  const [errorMsg, setErrorMsg]   = useState<string | null>(null);

  const refreshState = useCallback(async () => {
    if (!browserSupportsWebPush()) {
      setState("unsupported");
      return;
    }
    try {
      const resp = await fetch(`${notificationApiBase(panel)}/push/client-config`, {
        cache: "no-store",
      });
      if (!resp.ok) {
        setState("error");
        return;
      }
      const config = (await resp.json()) as PublicPushClientConfig;
      setCount(config.activeDeviceCount);
      if (!config.enabled || !config.configured) {
        setState("unconfigured");
        return;
      }
      if (Notification.permission === "denied") setState("denied");
      else if (Notification.permission === "granted") setState("granted");
      else setState("prompt");
    } catch {
      setState("error");
    }
  }, [panel]);

  useEffect(() => {
    const initialTimer = window.setTimeout(() => {
      void refreshState();
    }, 0);
    function onPushEvent(ev: Event) {
      const custom = ev as CustomEvent<{ state?: PushRegistrationState; count?: number }>;
      if (custom.detail?.state) setState(custom.detail.state);
      if (typeof custom.detail?.count === "number") setCount(custom.detail.count);
    }
    window.addEventListener(PUSH_STATE_EVENT, onPushEvent);
    return () => {
      window.clearTimeout(initialTimer);
      window.removeEventListener(PUSH_STATE_EVENT, onPushEvent);
    };
  }, [refreshState]);

  async function handleEnablePush() {
    if (busy || !browserSupportsWebPush()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const resp = await fetch(`${notificationApiBase(panel)}/push/client-config`, {
        cache: "no-store",
      });
      if (!resp.ok) throw new Error("Could not load push configuration.");
      const config = (await resp.json()) as PublicPushClientConfig;
      if (!config.enabled || !config.configured) {
        setState("unconfigured");
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission === "denied") {
        setState("denied");
        return;
      }
      if (permission !== "granted") {
        setState("prompt");
        return;
      }
      const synced = await syncFirebaseToken(panel, config, () => {
        window.dispatchEvent(new CustomEvent(NOTIFICATION_RECEIVED_EVENT));
      });
      setCount(synced.activeDeviceCount);
      setState("granted");
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Could not enable push notifications.");
      setState("error");
    } finally {
      setBusy(false);
    }
  }

  if (state === "loading") {
    return (
      <div className="flex items-center gap-2 text-xs text-fg-muted">
        <Spinner className="size-3.5" /> Checking browser push…
      </div>
    );
  }
  if (state === "unsupported") {
    return <p className="text-xs text-fg-subtle">Browser does not support Web Push notifications.</p>;
  }
  if (state === "unconfigured") {
    return <p className="text-xs text-fg-subtle">Web Push is not enabled yet.</p>;
  }
  if (state === "denied") {
    return (
      <p className="flex items-center gap-1.5 text-xs text-fg-muted">
        <BellOff aria-hidden="true" className="size-3.5 shrink-0" />
        Browser notification permission is blocked in site settings.
      </p>
    );
  }
  if (state === "granted") {
    return (
      <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
        <span className="flex items-center gap-1.5">
          <BellRing aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
          Push enabled ({deviceCount} active device{deviceCount === 1 ? "" : "s"})
        </span>
        <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={handleEnablePush}>
          {busy ? "Syncing…" : "Refresh"}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-fg-muted">Receive desktop push alerts</span>
        <Button type="button" variant="outline" size="xs" disabled={busy} onClick={handleEnablePush}>
          {busy ? <Spinner className="mr-1 size-3" /> : <BellRing aria-hidden="true" className="mr-1 size-3" />}
          {busy ? "Enabling…" : "Enable Push"}
        </Button>
      </div>
      {errorMsg ? <p className="text-xs text-destructive">{errorMsg}</p> : null}
    </div>
  );
}
