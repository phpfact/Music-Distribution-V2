import { NextRequest, NextResponse } from "next/server";
import { getPlatformAccess } from "@/lib/authz/platform";
import { recordAuthzDenial } from "@/lib/authz/denials";
import { forbiddenMessage } from "@/lib/authz/resolver";
import { verifySameOriginMutationRequest } from "@/lib/notifications/caller";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { issuePlatformTenantLoginToken } from "@/lib/tenants/service";
import { tenantSiteUrl } from "../../format";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
} as const;

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function errorHtml(status: number, title: string, message: string): NextResponse {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 2rem; background: #fafafa; color: #111; }
    .box { max-width: 32rem; margin: 4rem auto; padding: 1.5rem; border: 1px solid #e5e7eb; border-radius: 0.75rem; background: #fff; }
    h1 { margin: 0 0 0.5rem; font-size: 1.125rem; }
    p { margin: 0 0 1rem; font-size: 0.875rem; color: #4b5563; }
    a { color: #111; font-size: 0.875rem; font-weight: 500; }
  </style>
</head>
<body>
  <div class="box">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a href="/platform/tenants">Return to Tenant Management</a>
  </div>
</body>
</html>`;
  return new NextResponse(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...NO_STORE_HEADERS },
  });
}

/**
 * Description: Issue a single-use, host-bound tenant login handoff token for an
 *   authorized Platform Owner and return an auto-submitting POST form targeting
 *   the tenant's own `/tenant/sso` endpoint so the token never appears in URLs.
 * Input: Tenant id route param, active Platform Owner session (`md_platform_session`).
 * Output: Auto-submitting HTML form (200) or 401/403/404/409/429 error HTML.
 * Use case: "Login" button in Platform Owner -> Tenant Management.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return errorHtml(403, "Forbidden", "Cross-origin tenant login requests are not allowed.");
  }

  const platform = await getPlatformAccess();
  if (!platform) {
    return NextResponse.redirect(new URL("/platform/login", request.url), {
      status: 303,
      headers: NO_STORE_HEADERS,
    });
  }

  const ipAddress = clientIpFromForwardedFor(request.headers.get("x-forwarded-for"));
  if (!platform.access.can("platform.tenants.login")) {
    await recordAuthzDenial({
      actorType: "super_admin",
      actorId: platform.session.owner.id,
      tenantId: null,
      permission: "platform.tenants.login",
      roleState: platform.access.roleState,
      ipAddress,
    });
    return errorHtml(403, "Access denied", forbiddenMessage(platform.access));
  }

  const { id: tenantId } = await context.params;
  const issued = await issuePlatformTenantLoginToken({
    tenantId,
    ownerId: platform.session.owner.id,
    ipAddress,
  });

  if (!issued.ok) {
    const status =
      issued.reason === "not_found"
        ? 404
        : issued.reason === "rate_limited"
          ? 429
          : issued.reason === "unavailable"
            ? 503
            : 409;
    return errorHtml(status, "Unable to open tenant workspace", issued.message);
  }

  const baseUrl = tenantSiteUrl(issued.targetHost, {
    host: request.headers.get("x-forwarded-host") ?? request.headers.get("host"),
    forwardedProto: request.headers.get("x-forwarded-proto"),
  });
  const ssoActionUrl = `${baseUrl}/tenant/sso`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>Opening ${escapeHtml(issued.tenantName)}…</title>
</head>
<body style="font-family: system-ui, -apple-system, sans-serif; padding: 2rem;">
  <p>Signing in to <strong>${escapeHtml(issued.tenantName)}</strong>…</p>
  <form id="platform-tenant-sso-form" method="POST" action="${escapeHtml(ssoActionUrl)}">
    <input type="hidden" name="token" value="${escapeHtml(issued.token)}" />
    <noscript>
      <button type="submit">Continue to Tenant Panel</button>
    </noscript>
  </form>
  <script>document.getElementById("platform-tenant-sso-form").submit();</script>
</body>
</html>`;

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...NO_STORE_HEADERS,
    },
  });
}
