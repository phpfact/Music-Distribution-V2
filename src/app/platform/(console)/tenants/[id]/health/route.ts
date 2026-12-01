import { NextRequest, NextResponse } from "next/server";
import { recordAuthzDenial } from "@/lib/authz/denials";
import { getPlatformAccess } from "@/lib/authz/platform";
import { forbiddenMessage } from "@/lib/authz/resolver";
import { isPlainObject, verifySameOriginMutationRequest } from "@/lib/notifications/caller";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { describeError } from "@/lib/platform-auth/session";
import { consumeRateLimit } from "@/lib/rate-limit";
import { checkTenantServiceHealth, type TenantHealthService } from "@/lib/tenants/service";
import { UUID_PATTERN } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

const VALID_SERVICES = new Set<TenantHealthService>([
  "database",
  "storage",
  "testing_domain",
  "live_domain",
]);

// Bounded per-owner rate limit: allows refreshing all 4 services across a page of 20 tenants.
const HEALTH_CHECK_LIMIT = { limit: 160, windowSeconds: 60 };

/**
 * Description: Validate whether an untrusted value names one of the four tenant health services.
 * Input: Unknown value from request JSON.
 * Output: Type predicate confirming TenantHealthService.
 * Use case: POST /platform/tenants/[id]/health.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
function isTenantHealthService(value: unknown): value is TenantHealthService {
  return typeof value === "string" && VALID_SERVICES.has(value as TenantHealthService);
}

/**
 * Description: Build a non-cached JSON response for the health check endpoint.
 * Input: JSON payload and HTTP status code.
 * Output: NextResponse with no-store and nosniff headers.
 * Use case: POST /platform/tenants/[id]/health.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
function jsonResponse(payload: unknown, status: number): NextResponse {
  return NextResponse.json(payload, { status, headers: NO_STORE_HEADERS });
}

/**
 * Description: Run one live, tenant-scoped health check for a Platform Owner.
 * Input: Tenant UUID route param and JSON body `{ service: "database" | "storage" | "testing_domain" | "live_domain" }`.
 * Output: Normalized 3-state health result (`healthy` | `unhealthy` | `unknown`),
 *   sanitized diagnostic message, latency, and timestamp; never returns secrets.
 * Use case: Tenant Management listing table and mobile cards Health column.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return jsonResponse(
      { ok: false, reason: "forbidden", message: "Cross-origin health check requests are not allowed." },
      403,
    );
  }

  const platform = await getPlatformAccess();
  if (!platform) {
    return jsonResponse(
      { ok: false, reason: "unauthenticated", message: "Your session has expired. Sign in again to run health checks." },
      401,
    );
  }

  const ipAddress = clientIpFromForwardedFor(request.headers.get("x-forwarded-for"));
  if (!platform.access.can("platform.tenants.view")) {
    await recordAuthzDenial({
      actorType: "super_admin",
      actorId: platform.session.owner.id,
      tenantId: null,
      permission: "platform.tenants.view",
      roleState: platform.access.roleState,
      ipAddress,
    });
    return jsonResponse(
      { ok: false, reason: "forbidden", message: forbiddenMessage(platform.access) },
      403,
    );
  }

  const { id: tenantId } = await context.params;
  if (!UUID_PATTERN.test(tenantId)) {
    return jsonResponse({ ok: false, reason: "not_found", message: "This tenant does not exist." }, 404);
  }

  const body = await request.json().catch(() => null);
  if (!isPlainObject(body) || !isTenantHealthService(body.service)) {
    return jsonResponse(
      {
        ok: false,
        reason: "validation",
        message: "Choose a valid service: database, storage, testing_domain, or live_domain.",
      },
      400,
    );
  }

  const limit = await consumeRateLimit({
    key: `tenant-health-check:${platform.session.owner.id}`,
    ...HEALTH_CHECK_LIMIT,
  });
  if (limit === "limited") {
    return jsonResponse(
      {
        ok: false,
        reason: "rate_limited",
        message: "Too many health checks requested. Wait a moment, then try again.",
      },
      429,
    );
  }
  if (limit === "unavailable") {
    return jsonResponse(
      {
        ok: false,
        reason: "unavailable",
        message: "Health checks are temporarily unavailable. Try again shortly.",
      },
      503,
    );
  }

  try {
    const result = await checkTenantServiceHealth(tenantId, body.service);
    if (!result.ok) {
      return jsonResponse({ ok: false, reason: result.reason, message: result.message }, 404);
    }
    return jsonResponse(result, 200);
  } catch (error) {
    console.error(`[tenants] unexpected health check error for ${tenantId} (${body.service}): ${describeError(error)}`);
    return jsonResponse(
      {
        ok: false,
        reason: "unavailable",
        message: "Health check could not be completed right now. Try again shortly.",
      },
      500,
    );
  }
}
