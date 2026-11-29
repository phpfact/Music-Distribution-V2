/**
 * Description: Serve the self-hosted Web Push / Firebase FCM Service Worker without external CDN dependencies.
 * Input: None.
 * Output: Service worker JavaScript handling background `push` payloads and safe same-origin `notificationclick` navigation.
 * Use case: Browser registration via `navigator.serviceWorker.register('/firebase-messaging-sw.js')`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export const dynamic = "force-dynamic";

const SW_SCRIPT = `/* Self-hosted Firebase FCM / Web Push Service Worker */
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function resolveSafeTargetUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "/";
  try {
    const parsed = new URL(rawUrl, self.location.origin);
    if (parsed.origin !== self.location.origin) return "/";
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return "/";
  }
}

self.addEventListener("push", (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { notification: { title: "Notification", body: event.data.text() } };
  }

  const notification = payload.notification || {};
  const data = payload.data || {};
  const fcmOptions = payload.fcmOptions || {};

  const title = notification.title || data.title || "New Notification";
  const body = notification.body || data.body || "";
  const targetUrl = resolveSafeTargetUrl(fcmOptions.link || data.url || "/");

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: data.notificationId || "md-notification",
      data: { url: targetUrl, notificationId: data.notificationId || null },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = resolveSafeTargetUrl(
    event.notification && event.notification.data ? event.notification.data.url : "/"
  );

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientsList) => {
      for (const client of clientsList) {
        if ("focus" in client) {
          client.navigate(targetUrl).catch(() => undefined);
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
`;

export function GET() {
  return new Response(SW_SCRIPT, {
    status: 200,
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Service-Worker-Allowed": "/",
      "Cache-Control": "no-store",
    },
  });
}
