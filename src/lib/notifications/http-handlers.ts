import "server-only";
/**
 * Panel-scoped HTTP route handlers shared across `/api/notifications/*`,
 * `/<panel>/api/notifications/*`, and `/tenant/api/workspace/announcements/*`.
 *
 * Placing endpoints under each panel prefix (`/platform`, `/tenant`, `/customer`)
 * ensures browsers automatically attach the path-scoped session cookies
 * (`md_platform_session`, `md_tenant_session`, `md_customer_session`) while
 * keeping legacy `/api/**` routes working identically.
 */
import { NextRequest, NextResponse } from "next/server";
import { dismissTenantAnnouncement, listActiveTenantAnnouncements } from "./announcements";
import {
  checkNotificationRateLimit,
  isPlainObject,
  resolveAuthenticatedNotificationCaller,
  resolveTenantStaffCaller,
  toNotificationUserIdentity,
  verifySameOriginMutationRequest,
  type NotificationPanelKind,
} from "./caller";
import {
  listInboxNotifications,
  markAllInboxNotificationsRead,
  markInboxNotificationRead,
} from "./inbox";
import { getPublicFirebaseWebConfig } from "./push/config";
import {
  countCallerActivePushSubscriptions,
  parsePushToken,
  removePushSubscription,
  upsertPushSubscription,
} from "./push/subscriptions";

const NO_STORE = { "Cache-Control": "no-store" } as const;

function resolvePanelParam(
  forcedPanel: NotificationPanelKind | undefined,
  candidate: unknown,
): string | null {
  if (forcedPanel) return forcedPanel;
  return typeof candidate === "string" ? candidate : null;
}

/**
 * Description: Handle GET inbox notifications for the authenticated caller.
 * Input: NextRequest and optional fixed panel scope (`platform` | `tenant` | `customer`).
 * Output: JSON InboxPageResult or 401.
 * Use case: GET /<panel>/api/notifications/inbox and GET /api/notifications/inbox.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export async function handleGetNotificationInbox(
  request: NextRequest,
  forcedPanel?: NotificationPanelKind,
): Promise<NextResponse> {
  const { searchParams } = request.nextUrl;
  const caller = await resolveAuthenticatedNotificationCaller(
    resolvePanelParam(forcedPanel, searchParams.get("panel")),
  );
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }

  const filterRaw = searchParams.get("filter");
  const filter    = filterRaw === "unread" || filterRaw === "read" ? filterRaw : "all";
  const page      = Number(searchParams.get("page") || "1");
  const pageSize  = Number(searchParams.get("pageSize") || "8");

  const result = await listInboxNotifications(toNotificationUserIdentity(caller), {
    filter,
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    pageSize: Number.isInteger(pageSize) && pageSize >= 1 ? Math.min(50, pageSize) : 8,
  });

  return NextResponse.json(result, { headers: NO_STORE });
}

/**
 * Description: Handle PATCH inbox read mutations (`mark_read` | `mark_all_read`).
 * Input: NextRequest and optional fixed panel scope (`platform` | `tenant` | `customer`).
 * Output: Updated unread count JSON or 400/401/403/404/429/503.
 * Use case: PATCH /<panel>/api/notifications/inbox and PATCH /api/notifications/inbox.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export async function handlePatchNotificationInbox(
  request: NextRequest,
  forcedPanel?: NotificationPanelKind,
): Promise<NextResponse> {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return NextResponse.json({ error: "Forbidden cross-origin request" }, { status: 403, headers: NO_STORE });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400, headers: NO_STORE });
  }
  if (!isPlainObject(rawBody)) {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400, headers: NO_STORE });
  }

  const caller = await resolveAuthenticatedNotificationCaller(
    resolvePanelParam(forcedPanel, rawBody.panel),
  );
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }

  const guard = await checkNotificationRateLimit({
    bucket: "inbox-patch",
    actor: caller,
    limit: 60,
    windowSeconds: 60,
  });
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error }, { status: guard.status, headers: NO_STORE });
  }

  const identity = toNotificationUserIdentity(caller);
  if (rawBody.action === "mark_all_read") {
    const count   = await markAllInboxNotificationsRead(identity);
    const updated = await listInboxNotifications(identity, { page: 1, pageSize: 1 });
    return NextResponse.json({ ok: true, count, unreadCount: updated.unreadCount }, { headers: NO_STORE });
  }

  const id = typeof rawBody.id === "string" ? rawBody.id.trim() : "";
  if (rawBody.action === "mark_read" && id.length > 0 && id.length <= 128) {
    const marked = await markInboxNotificationRead(identity, id);
    if (!marked) {
      return NextResponse.json({ error: "Notification not found" }, { status: 404, headers: NO_STORE });
    }
    const updated = await listInboxNotifications(identity, { page: 1, pageSize: 1 });
    return NextResponse.json({ ok: true, unreadCount: updated.unreadCount }, { headers: NO_STORE });
  }

  return NextResponse.json({ error: "Unsupported inbox action" }, { status: 400, headers: NO_STORE });
}

/**
 * Description: Handle GET public Firebase Web Push config for the authenticated caller.
 * Input: NextRequest and optional fixed panel scope.
 * Output: Public non-secret Firebase Web SDK config + active device count.
 * Use case: GET /<panel>/api/notifications/push/client-config.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export async function handleGetPushClientConfig(
  request: NextRequest,
  forcedPanel?: NotificationPanelKind,
): Promise<NextResponse> {
  const caller = await resolveAuthenticatedNotificationCaller(
    resolvePanelParam(forcedPanel, request.nextUrl.searchParams.get("panel")),
  );
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }

  const [publicConfig, activeDeviceCount] = await Promise.all([
    getPublicFirebaseWebConfig(),
    countCallerActivePushSubscriptions(toNotificationUserIdentity(caller)),
  ]);

  return NextResponse.json({ ...publicConfig, activeDeviceCount }, { headers: NO_STORE });
}

type SubscriptionMutationContext = {
  caller: NonNullable<Awaited<ReturnType<typeof resolveAuthenticatedNotificationCaller>>>;
  body: Record<string, unknown>;
  token: string;
};

async function authenticateSubscriptionMutation(
  request: NextRequest,
  bucket: string,
  forcedPanel?: NotificationPanelKind,
): Promise<{ ok: true; ctx: SubscriptionMutationContext } | { ok: false; response: NextResponse }> {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Forbidden cross-origin request" }, { status: 403, headers: NO_STORE }),
    };
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid JSON payload" }, { status: 400, headers: NO_STORE }),
    };
  }
  if (!isPlainObject(rawBody)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid JSON payload" }, { status: 400, headers: NO_STORE }),
    };
  }

  const caller = await resolveAuthenticatedNotificationCaller(
    resolvePanelParam(forcedPanel, rawBody.panel),
  );
  if (!caller) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE }),
    };
  }

  const guard = await checkNotificationRateLimit({
    bucket,
    actor: caller,
    limit: 30,
    windowSeconds: 60,
  });
  if (!guard.ok) {
    return {
      ok: false,
      response: NextResponse.json({ error: guard.error }, { status: guard.status, headers: NO_STORE }),
    };
  }

  const token = parsePushToken(rawBody.token);
  if (!token) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid FCM registration token" }, { status: 400, headers: NO_STORE }),
    };
  }

  return { ok: true, ctx: { caller, body: rawBody, token } };
}

/**
 * Description: Handle POST push subscription registration/refresh.
 * Input: NextRequest and optional fixed panel scope.
 * Output: JSON `{ ok: true, id, activeDeviceCount }` or error response.
 * Use case: POST /<panel>/api/notifications/push/subscriptions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export async function handlePostPushSubscription(
  request: NextRequest,
  forcedPanel?: NotificationPanelKind,
): Promise<NextResponse> {
  const auth = await authenticateSubscriptionMutation(request, "push-sub-upsert", forcedPanel);
  if (!auth.ok) return auth.response;

  const { caller, body, token } = auth.ctx;
  const identity                = toNotificationUserIdentity(caller);
  const deviceLabel             = typeof body.deviceLabel === "string" ? body.deviceLabel : null;
  const userAgent               = request.headers.get("user-agent");
  const { id }                  = await upsertPushSubscription(identity, token, { deviceLabel, userAgent });
  const activeDeviceCount       = await countCallerActivePushSubscriptions(identity);

  return NextResponse.json({ ok: true, id, activeDeviceCount }, { headers: NO_STORE });
}

/**
 * Description: Handle DELETE push subscription removal.
 * Input: NextRequest and optional fixed panel scope.
 * Output: JSON `{ ok: true, removed, activeDeviceCount }` or error response.
 * Use case: DELETE /<panel>/api/notifications/push/subscriptions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export async function handleDeletePushSubscription(
  request: NextRequest,
  forcedPanel?: NotificationPanelKind,
): Promise<NextResponse> {
  const auth = await authenticateSubscriptionMutation(request, "push-sub-delete", forcedPanel);
  if (!auth.ok) return auth.response;

  const { caller, token } = auth.ctx;
  const identity          = toNotificationUserIdentity(caller);
  const removed           = await removePushSubscription(identity, token);
  const activeDeviceCount = await countCallerActivePushSubscriptions(identity);

  return NextResponse.json({ ok: true, removed, activeDeviceCount }, { headers: NO_STORE });
}

/**
 * Description: Handle GET active Tenant Staff announcements.
 * Input: None (reads host + `md_tenant_session` cookie).
 * Output: JSON `{ announcements }` or 403.
 * Use case: GET /tenant/api/workspace/announcements and GET /api/workspace/announcements.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export async function handleGetTenantAnnouncements(): Promise<NextResponse> {
  const staff = await resolveTenantStaffCaller();
  if (!staff) {
    return NextResponse.json(
      { error: "Forbidden: announcements are available to tenant staff only." },
      { status: 403, headers: NO_STORE },
    );
  }

  const announcements = await listActiveTenantAnnouncements(staff.db, staff.userId);
  return NextResponse.json({ announcements }, { headers: NO_STORE });
}

/**
 * Description: Handle POST announcement dismissal for verified Tenant Staff.
 * Input: NextRequest and announcement id.
 * Output: JSON `{ ok: true }` or 400/403/429/503.
 * Use case: POST /tenant/api/workspace/announcements/[id]/dismiss.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export async function handleDismissTenantAnnouncement(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return NextResponse.json({ error: "Forbidden cross-origin request" }, { status: 403, headers: NO_STORE });
  }

  const staff = await resolveTenantStaffCaller();
  if (!staff) {
    return NextResponse.json(
      { error: "Forbidden: announcements are available to tenant staff only." },
      { status: 403, headers: NO_STORE },
    );
  }

  const guard = await checkNotificationRateLimit({
    bucket: "announcement-dismiss",
    actor: { scope: "tenant_user", area: "tenant", tenantId: staff.tenantId, userId: staff.userId },
    limit: 30,
    windowSeconds: 60,
  });
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error }, { status: guard.status, headers: NO_STORE });
  }

  const result = await dismissTenantAnnouncement(staff.db, staff.tenantId, staff.userId, id);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400, headers: NO_STORE });
  }
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
