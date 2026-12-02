import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { isPlatformHost } from "@/proxy";
import {
  checkCaptchaGenerationRateLimit,
  createCaptchaChallenge,
  type AuthScope,
} from "@/lib/auth/captcha";
import { getEnv } from "@/lib/env";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";

export const CAPTCHA_BIND_COOKIE = "md_captcha_bind";
const BIND_COOKIE_MAX_AGE        = 60 * 60; // 1 hour

/**
 * Description: Validate the requested CAPTCHA auth scope parameter against the request host.
 * Input: NextRequest and parsed query scope string.
 * Output: Validated AuthScope ("platform" | "tenant") or null if invalid or mismatched host.
 * Use case: GET /api/auth/captcha host isolation guard.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function resolveAuthorizedScope(request: NextRequest): AuthScope | null {
  const scopeRaw = request.nextUrl.searchParams.get("scope");
  if (scopeRaw !== "platform" && scopeRaw !== "tenant") {
    return null;
  }

  let baseDomain = "";
  try {
    baseDomain = getEnv().platformBaseDomain;
  } catch {
    baseDomain = process.env.PLATFORM_BASE_DOMAIN?.trim() ?? "";
  }

  const onPlatformHost = isPlatformHost(request.headers.get("host"), baseDomain);
  if (scopeRaw === "platform" && !onPlatformHost) return null;
  if (scopeRaw === "tenant" && onPlatformHost) return null;
  return scopeRaw;
}

/**
 * Description: Generate or refresh a backend image CAPTCHA bound to the active auth scope and browser cookie.
 * Input: HTTP GET with query `scope=platform|tenant` and optional `previousToken` to invalidate immediately.
 * Output: No-store JSON containing opaque `challengeToken` and `imageDataUrl` (never the answer).
 * Use case: Login CAPTCHA initial refresh and Refresh button clicks.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const scope = resolveAuthorizedScope(request);
  if (!scope) {
    return NextResponse.json({ error: "Invalid CAPTCHA scope" }, { status: 404 });
  }

  const clientIp = clientIpFromForwardedFor(request.headers.get("x-forwarded-for"));
  try {
    const allowed = await checkCaptchaGenerationRateLimit(scope, clientIp);
    if (!allowed) {
      return NextResponse.json(
        { error: "Too many CAPTCHA requests. Please wait a moment before refreshing." },
        { status: 429, headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } },
      );
    }

    const existingBind  = request.cookies.get(CAPTCHA_BIND_COOKIE)?.value;
    const bindingId     = existingBind && /^[A-Za-z0-9_-]{24,64}$/.test(existingBind)
      ? existingBind
      : randomBytes(24).toString("base64url");
    const previousToken = request.nextUrl.searchParams.get("previousToken");

    const challenge = await createCaptchaChallenge(scope, {
      previousToken,
      bindingId,
    });

    const response = NextResponse.json(
      {
        challengeToken: challenge.challengeToken,
        imageDataUrl: challenge.imageDataUrl,
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
          Pragma: "no-cache",
        },
      },
    );

    if (bindingId !== existingBind) {
      response.cookies.set(CAPTCHA_BIND_COOKIE, bindingId, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: BIND_COOKIE_MAX_AGE,
      });
    }

    return response;
  } catch (error) {
    console.error(`[captcha-api] scope=${scope} error=${error instanceof Error ? error.message : String(error)}`);
    return NextResponse.json(
      { error: "Could not generate CAPTCHA right now. Please try again." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
