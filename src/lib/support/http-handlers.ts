import "server-only";
/**
 * Panel-scoped HTTP route handlers shared across Platform, Tenant, and Customer
 * Support API routes (/platform|tenant|customer/api/support/**).
 *
 * Placing endpoints under each panel prefix ensures browser session cookies
 * (`md_platform_session` path `/platform`, `md_tenant_session` path `/tenant`,
 * `md_customer_session` path `/customer`) remain strictly scoped while Next.js
 * proxy middleware enforces host isolation.
 */
import { NextRequest, NextResponse } from "next/server";
import { getControlDb } from "@/lib/db/control";
import { parseHostHeader } from "@/lib/domains/rules";
import { verifySameOriginMutationRequest, isPlainObject } from "@/lib/notifications/caller";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { consumeRateLimit } from "@/lib/rate-limit";
import { isUuid } from "@/lib/uuid";
import {
  canReplyToSupportTicket,
  canViewSupportTicket,
  getActorIdentitySummary,
  resolveSupportActorByPanel,
  type TicketAuthSubject,
} from "./auth";
import {
  deletePendingSupportAttachment,
  downloadAuthorizedSupportAttachment,
  uploadPendingSupportAttachment,
} from "./attachments";
import {
  getSupportUnreadSummary,
  listSupportMessages,
  markTicketConversationRead,
  sendSupportMessage,
} from "./chat-service";
import { mintWsAuthToken, type SupportPanel } from "./realtime";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const MAX_HARD_UPLOAD_BYTES = 50 * 1024 * 1024 + 4096;

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE_HEADERS });
}

function toSubject(ticket: {
  id: string;
  tenantId: string;
  creatorUserId: string;
  creatorType: "tenant_admin" | "sub_tenant" | "customer" | "sub_customer";
  creatorCustomerId: string | null;
  creatorParentCustomerId: string | null;
  assignedOwnerId: string | null;
  assignedTenantStaffId: string | null;
  status: "new" | "pending" | "in_progress" | "settled" | "rejected";
}): TicketAuthSubject {
  return {
    id: ticket.id,
    tenantId: ticket.tenantId,
    creatorUserId: ticket.creatorUserId,
    creatorType: ticket.creatorType,
    creatorCustomerId: ticket.creatorCustomerId,
    creatorParentCustomerId: ticket.creatorParentCustomerId,
    assignedOwnerId: ticket.assignedOwnerId,
    assignedTenantStaffId: ticket.assignedTenantStaffId,
    status: ticket.status,
  };
}

function buildContentDisposition(filename: string, inline: boolean): string {
  const asciiFallback = filename.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "attachment";
  const encodedUtf8   = encodeURIComponent(filename);
  const disposition   = inline ? "inline" : "attachment";
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

/**
 * Description: Mint a short-lived (60s) HMAC-signed, host-bound WebSocket authentication token.
 * Input: NextRequest and panel identifier (`platform` | `tenant` | `customer`).
 * Output: JSON `{ token, expiresInSeconds, actorKey }` or 401/403.
 * Use case: `POST /<panel>/api/support/ws-token` before upgrading `/ws`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function handlePostWsToken(request: NextRequest, panel: SupportPanel): Promise<NextResponse> {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return jsonError("Forbidden cross-origin request.", 403);
  }

  const actor = await resolveSupportActorByPanel(panel);
  if (!actor) {
    return jsonError("Unauthorized.", 401);
  }

  const rawHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const host    = parseHostHeader(rawHost);
  if (!host) {
    return jsonError("Invalid host header.", 400);
  }

  const identity = getActorIdentitySummary(actor);
  const minted   = mintWsAuthToken({
    panel,
    host,
    sessionId: actor.sessionId,
    userId: identity.userId,
    tenantId: actor.kind === "platform_owner" ? null : actor.tenantId,
  });

  return NextResponse.json(
    {
      token: minted.token,
      expiresInSeconds: minted.expiresInSeconds,
      actorKey: actor.actorKey,
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

/**
 * Description: Upload an image or file attachment to a pending staging key in AIStor prior to ticket/message submit.
 * Input: Multipart `FormData` with `file` and optional `ticketId`.
 * Output: 201 JSON `{ attachment }` or 400/401/403/429.
 * Use case: `POST /<panel>/api/support/attachments`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function handlePostAttachment(request: NextRequest, panel: SupportPanel): Promise<NextResponse> {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return jsonError("Forbidden cross-origin request.", 403);
  }

  const actor = await resolveSupportActorByPanel(panel);
  if (!actor) {
    return jsonError("Unauthorized.", 401);
  }

  if (process.env.NODE_ENV !== "test") {
    const rl = await consumeRateLimit({
      key: `support:attach-upload:${actor.actorKey}`,
      limit: 30,
      windowSeconds: 60,
    });
    if (rl === "limited") return jsonError("Too many attachment uploads. Please wait a moment.", 429);
    if (rl === "unavailable") return jsonError("Rate limiter unavailable. Please retry.", 503);
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > MAX_HARD_UPLOAD_BYTES) {
      return jsonError("Uploaded payload exceeds maximum supported attachment limit.", 413);
    }
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonError("Invalid multipart form payload.", 400);
  }

  const fileEntry = formData.get("file");
  if (!(fileEntry instanceof File)) {
    return jsonError("A valid file must be selected.", 400);
  }
  if (fileEntry.size > MAX_HARD_UPLOAD_BYTES) {
    return jsonError("File exceeds maximum supported limit (50 MB).", 413);
  }

  const rawTicketId = formData.get("ticketId");
  const ticketId    = typeof rawTicketId === "string" ? rawTicketId.trim() : "";

  let tenantId: string;
  let configScope: "platform" | "tenant";

  if (ticketId) {
    if (!isUuid(ticketId)) return jsonError("Ticket not found.", 404);
    const ticket = await getControlDb().supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) return jsonError("Ticket not found.", 404);

    const subject = toSubject(ticket);
    if (!canViewSupportTicket(actor, subject)) {
      return jsonError("Forbidden.", 403);
    }
    if (!canReplyToSupportTicket(actor, subject)) {
      return jsonError("You cannot attach files to this conversation.", 403);
    }
    tenantId    = ticket.tenantId;
    configScope = ticket.configScope;
  } else {
    if (actor.kind === "platform_owner") {
      return jsonError("Ticket ID is required for platform chat attachments.", 400);
    }
    if (!actor.canCreate) {
      return jsonError("You do not have permission to create support tickets.", 403);
    }
    tenantId    = actor.tenantId;
    configScope = actor.kind === "tenant_user" && actor.isPrimary ? "platform" : "tenant";
  }

  const bytes  = new Uint8Array(await fileEntry.arrayBuffer());
  const ip     = clientIpFromForwardedFor(request.headers.get("x-forwarded-for"));
  const result = await uploadPendingSupportAttachment(actor, {
    tenantId,
    configScope,
    filename: fileEntry.name || "attachment",
    bytes,
    ipAddress: ip,
  });

  if (!result.ok) {
    return jsonError(result.error, 400);
  }

  return NextResponse.json({ attachment: result.attachment }, { status: 201, headers: NO_STORE_HEADERS });
}

/**
 * Description: Stream an authorized support attachment or image preview with sandboxed CSP headers.
 * Input: NextRequest, panel identifier, and attachment UUID.
 * Output: Binary Response or 401/403/404.
 * Use case: `GET /<panel>/api/support/attachments/[id]`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function handleGetAttachment(
  request: NextRequest,
  panel: SupportPanel,
  attachmentId: string,
): Promise<Response> {
  const actor = await resolveSupportActorByPanel(panel);
  if (!actor) {
    return new Response("Unauthorized", {
      status: 401,
      headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE_HEADERS },
    });
  }

  const result = await downloadAuthorizedSupportAttachment(actor, attachmentId);
  if (!result.ok) {
    return new Response(result.error, {
      status: result.status,
      headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE_HEADERS },
    });
  }

  const forceDownload = request.nextUrl.searchParams.get("download") === "1";
  const inline        = result.isImage && !forceDownload;

  return new Response(result.bytes as Uint8Array<ArrayBuffer>, {
    status: 200,
    headers: {
      "Content-Type": result.mimeType,
      "Content-Length": String(result.bytes.byteLength),
      "Content-Disposition": buildContentDisposition(result.filename, inline),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, max-age=300",
    },
  });
}

/**
 * Description: Delete a pending (unsubmitted) attachment owned by the caller before ticket/message submission.
 * Input: NextRequest, panel identifier, and attachment UUID.
 * Output: JSON `{ ok: true }` or 400/401/403/404.
 * Use case: `DELETE /<panel>/api/support/attachments/[id]`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function handleDeleteAttachment(
  request: NextRequest,
  panel: SupportPanel,
  attachmentId: string,
): Promise<NextResponse> {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return jsonError("Forbidden cross-origin request.", 403);
  }

  const actor = await resolveSupportActorByPanel(panel);
  if (!actor) {
    return jsonError("Unauthorized.", 401);
  }

  const ip     = clientIpFromForwardedFor(request.headers.get("x-forwarded-for"));
  const result = await deletePendingSupportAttachment(actor, attachmentId, ip);
  if (!result.ok) {
    return jsonError(result.error, result.status);
  }

  return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
}

/**
 * Description: Fetch paginated support chat messages for an authorized ticket.
 * Input: NextRequest (query `beforeCreatedAt`, `beforeId`, `limit`), panel, and ticket UUID.
 * Output: JSON message page or 401/403/404.
 * Use case: `GET /<panel>/api/support/tickets/[id]/messages`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function handleGetMessages(
  request: NextRequest,
  panel: SupportPanel,
  ticketId: string,
): Promise<NextResponse> {
  const actor = await resolveSupportActorByPanel(panel);
  if (!actor) {
    return jsonError("Unauthorized.", 401);
  }

  const { searchParams }  = request.nextUrl;
  const beforeCreatedAt   = searchParams.get("beforeCreatedAt") ?? undefined;
  const beforeId          = searchParams.get("beforeId") ?? undefined;
  const rawLimit          = searchParams.get("limit");
  const parsedLimit       = rawLimit ? Number(rawLimit) : undefined;
  const limit             = parsedLimit && Number.isInteger(parsedLimit) && parsedLimit > 0 ? parsedLimit : undefined;

  const result = await listSupportMessages(actor, ticketId, {
    beforeCreatedAt,
    beforeId,
    limit,
  });
  if (!result.ok) {
    return jsonError(result.error, result.status);
  }

  return NextResponse.json(result, { status: 200, headers: NO_STORE_HEADERS });
}

/**
 * Description: Persist and broadcast a new support chat message (with optional attachments and idempotency key).
 * Input: JSON body `{ body, attachmentIds?, clientMessageId? }`, panel, and ticket UUID.
 * Output: 201 (or 200 when deduplicated) `{ message, deduplicated }` or 400/401/403/404/429.
 * Use case: `POST /<panel>/api/support/tickets/[id]/messages`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function handlePostMessage(
  request: NextRequest,
  panel: SupportPanel,
  ticketId: string,
): Promise<NextResponse> {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return jsonError("Forbidden cross-origin request.", 403);
  }

  const actor = await resolveSupportActorByPanel(panel);
  if (!actor) {
    return jsonError("Unauthorized.", 401);
  }

  let bodyJson: unknown;
  try {
    bodyJson = await request.json();
  } catch {
    return jsonError("Invalid JSON request body.", 400);
  }
  if (!isPlainObject(bodyJson)) {
    return jsonError("Invalid JSON request body.", 400);
  }

  const result = await sendSupportMessage(actor, ticketId, {
    body: bodyJson.body ?? "",
    attachmentIds: bodyJson.attachmentIds,
    clientMessageId: bodyJson.clientMessageId,
  });
  if (!result.ok) {
    return jsonError(result.error, result.status);
  }

  return NextResponse.json(
    { message: result.message, deduplicated: Boolean(result.deduplicated) },
    { status: result.deduplicated ? 200 : 201, headers: NO_STORE_HEADERS },
  );
}

/**
 * Description: Mark all unread messages in a ticket conversation as read for the active viewer.
 * Input: NextRequest, panel identifier, and ticket UUID.
 * Output: JSON `{ ok: true, readMessageIds, readAt }` or 401/403/404.
 * Use case: `POST /<panel>/api/support/tickets/[id]/read`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function handlePostReadAck(
  request: NextRequest,
  panel: SupportPanel,
  ticketId: string,
): Promise<NextResponse> {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return jsonError("Forbidden cross-origin request.", 403);
  }

  const actor = await resolveSupportActorByPanel(panel);
  if (!actor) {
    return jsonError("Unauthorized.", 401);
  }

  const result = await markTicketConversationRead(actor, ticketId);
  if (!result.ok) {
    const status = result.error === "Forbidden." ? 403 : 404;
    return jsonError(result.error, status);
  }

  return NextResponse.json(result, { status: 200, headers: NO_STORE_HEADERS });
}

/**
 * Description: Return total unread support messages and conversations for navigation badge sync.
 * Input: NextRequest and panel identifier.
 * Output: JSON `{ totalUnreadMessages, unreadConversations }` or 401.
 * Use case: `GET /<panel>/api/support/unread`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function handleGetUnread(panel: SupportPanel): Promise<NextResponse> {
  const actor = await resolveSupportActorByPanel(panel);
  if (!actor) {
    return jsonError("Unauthorized.", 401);
  }

  const summary = await getSupportUnreadSummary(actor);
  return NextResponse.json(summary, { status: 200, headers: NO_STORE_HEADERS });
}
