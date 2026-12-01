import { NextRequest, NextResponse } from "next/server";
import { parseHostHeader } from "@/lib/domains/rules";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { redeemPlatformTenantLoginToken } from "@/lib/tenants/service";
import { getWorkspace } from "@/lib/workspace/context";
import { WORKSPACE_COOKIES, workspaceCookieOptions } from "@/lib/workspace/cookies";
import { tenantSiteUrl } from "@/app/platform/(console)/tenants/format";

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

function errorHtml(status: number, message: string): NextResponse {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Tenant Login Failed</title>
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
    <h1>Unable to sign in</h1>
    <p>${escapeHtml(message)}</p>
    <a href="/login">Go to Tenant Login</a>
  </div>
</body>
</html>`;
  return new NextResponse(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...NO_STORE_HEADERS },
  });
}

/**
 * Description: Exchange a single-use, host-bound handoff token on the tenant's own
 *   host for an impersonated tenant staff session cookie (`md_tenant_session`).
 * Input: Form POST body containing `token`.
 * Output: Sets host-only `md_tenant_session` (path `/tenant`) and redirects 303 to
 *   `/tenant/dashboard`, or returns 403/404 on invalid/expired/mismatched tokens.
 * Use case: Target of the auto-submitting form from `/platform/tenants/[id]/login-as`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
export async function POST(request: NextRequest) {
  const workspace = await getWorkspace();
  if (workspace.state !== "ready") {
    return errorHtml(404, "This tenant workspace is unavailable.");
  }

  const rawHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const parsedHost = parseHostHeader(rawHost);
  if (!parsedHost) {
    return errorHtml(400, "Invalid workspace host.");
  }

  let token = "";
  try {
    const formData = await request.formData();
    const raw = formData.get("token");
    if (typeof raw === "string") token = raw.trim();
  } catch {
    token = "";
  }

  const ipAddress = clientIpFromForwardedFor(request.headers.get("x-forwarded-for"));
  const redeemed = await redeemPlatformTenantLoginToken({
    tenantId: workspace.tenant.id,
    host: parsedHost,
    token,
    tenantDb: workspace.db,
    ipAddress,
  });

  if (!redeemed.ok) {
    return errorHtml(redeemed.reason === "unavailable" ? 503 : 403, redeemed.message);
  }

  const origin = tenantSiteUrl(parsedHost, {
    host: rawHost,
    forwardedProto: request.headers.get("x-forwarded-proto"),
  });
  const response = NextResponse.redirect(`${origin}/tenant/dashboard`, {
    status: 303,
    headers: NO_STORE_HEADERS,
  });

  // Set ONLY the tenant-area cookie on this tenant's host and /tenant path.
  // Never touches md_platform_session on the platform host.
  response.cookies.set(
    WORKSPACE_COOKIES.tenant.name,
    redeemed.sessionToken,
    workspaceCookieOptions("tenant"),
  );

  return response;
}
