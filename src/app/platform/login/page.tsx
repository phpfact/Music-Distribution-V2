import Image from "next/image";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { CSSProperties } from "react";
import type { CaptchaChallengeData } from "@/components/auth/captcha-field";
import { CAPTCHA_BIND_COOKIE } from "@/app/api/auth/captcha/route";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { createCaptchaChallenge } from "@/lib/auth/captcha";
import { getIpBlockStatus } from "@/lib/auth/ip-blocker";
import { getPlatformSession } from "@/lib/platform-auth/dal";
import { PASSWORD_MAX_LENGTH } from "@/lib/platform-auth/password";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { USERNAME_MAX_LENGTH } from "@/lib/platform-auth/username";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

const LOGIN_CARD_STYLE = {
  "--canvas": "#09090b",
  "--surface": "#101110",
  "--surface-2": "#1c1d1c",
  "--surface-elevated": "#181918",
  "--surface-input": "#232523",
  "--surface-hover": "#2c2e2c",
  "--line": "#242624",
  "--line-strong": "#3a3d3a",
  "--fg": "#ffffff",
  "--fg-muted": "#a1a1aa",
  "--fg-subtle": "#8b8f8c",
  "--accent-dark": "#9be22d",
} as CSSProperties;

/**
 * Description: Render the brand waveform mark and uppercase wordmark for light or dark surfaces.
 * Input: Surface text contrast tone ("dark-text" on white, "light-text" inside the dark login card).
 * Output: Accessible inline logo lockup matching the reference layout.
 * Use case: Left illustration header and right login card header on /platform/login.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
function BrandLogo({ tone }: { tone: "dark-text" | "light-text" }) {
  return (
    <div className="inline-flex items-center gap-2.5">
      <span
        aria-hidden="true"
        className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#9be22d] text-[#09090b]"
      >
        <svg viewBox="0 0 24 24" fill="currentColor" className="size-4.5" aria-hidden="true">
          <rect x="3" y="10" width="2.2" height="4" rx="1.1" />
          <rect x="7" y="6.5" width="2.2" height="11" rx="1.1" />
          <rect x="11" y="4" width="2.2" height="16" rx="1.1" />
          <rect x="15" y="7.5" width="2.2" height="9" rx="1.1" />
          <rect x="19" y="10" width="2.2" height="4" rx="1.1" />
        </svg>
      </span>
      <span
        className={
          tone === "light-text"
            ? "text-sm font-bold tracking-[0.06em] text-white uppercase"
            : "text-sm font-bold tracking-[0.06em] text-zinc-950 uppercase"
        }
      >
        Music Distribution
      </span>
    </div>
  );
}

/**
 * Description: Render the platform sign-in page.
 * Input: None (the request session is resolved on the server).
 * Output: A redirect to the dashboard for a signed-in owner; otherwise the
 *   light-mode split-screen sign-in page with centered brand/illustration on
 *   white and an isolated dark form card on the right.
 * Use case: /platform/login.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-12-08
 */
export default async function PlatformLoginPage() {
  if (await getPlatformSession()) redirect("/platform/dashboard");

  const cookieStore = await cookies();
  const bindingId   = cookieStore.get(CAPTCHA_BIND_COOKIE)?.value ?? null;
  const clientIp    = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));

  let initialCaptcha: CaptchaChallengeData = { challengeToken: "", imageDataUrl: "" };
  try {
    const challenge = await createCaptchaChallenge("platform", { bindingId });
    initialCaptcha  = { challengeToken: challenge.challengeToken, imageDataUrl: challenge.imageDataUrl };
  } catch {
    // Allow page to mount even if CAPTCHA backend momentarily stalls; form refresh handles retry.
  }

  let initialBlock = {
    blocked: false,
    attemptsLeft: 3,
    blockedUntilMs: null as number | null,
  };
  try {
    const status = await getIpBlockStatus("platform", clientIp);
    initialBlock = {
      blocked: status.blocked,
      attemptsLeft: status.attemptsLeft,
      blockedUntilMs: status.blockedUntilMs,
    };
  } catch {
    // Fail-closed still applies inside submit action.
  }

  return (
    <main className="min-h-dvh w-full overflow-x-clip bg-white text-zinc-950">
      <div className="mx-auto grid min-h-dvh w-full max-w-[1280px] grid-cols-1 content-center items-center gap-5 px-3.5 py-5 sm:gap-6 sm:px-6 sm:py-6 md:grid-cols-[minmax(0,1fr)_416px] md:gap-7 md:px-8 lg:grid-cols-[minmax(0,1fr)_476px] lg:gap-10 lg:px-10 xl:gap-14">
        {/* Left Side: White background with centered brand lockup, tagline, and illustration */}
        <section className="flex min-w-0 flex-col items-center justify-center bg-white">
          <BrandLogo tone="dark-text" />

          <p className="mt-2.5 max-w-md text-center text-sm font-semibold tracking-tight text-zinc-900 sm:mt-3 sm:text-base lg:max-w-lg lg:text-[19px]">
            Streamline your audio production &amp; distribution workflow.
          </p>

          <div className="mt-3 w-full max-w-[230px] sm:mt-4 sm:max-w-[300px] md:max-w-[380px] lg:mt-5 lg:max-w-[580px] xl:max-w-[650px] 2xl:max-w-[680px]">
            <Image
              src="/images/platform-login-illustration.jpg"
              alt="Music distribution platform architecture connecting studio creation, cloud infrastructure, analytics, and streaming delivery"
              width={1024}
              height={768}
              priority
              sizes="(min-width: 1536px) 680px, (min-width: 1280px) 650px, (min-width: 1024px) 580px, (min-width: 768px) 380px, (min-width: 640px) 300px, 230px"
              className="mx-auto block aspect-[4/3] h-auto max-h-[34dvh] w-full object-contain select-none md:max-h-[58dvh] lg:max-h-[72dvh]"
            />
          </div>
        </section>

        {/* Right Side: White outer column centering the isolated dark login card */}
        <section className="flex min-w-0 items-center justify-center bg-white">
          <Card
            style={LOGIN_CARD_STYLE}
            className="dark platform-theme w-full max-w-[476px] gap-0 overflow-hidden rounded-2xl border-border bg-card p-5 text-card-foreground shadow-[0_20px_48px_-16px_rgba(0,0,0,0.22)] sm:p-6 lg:p-7"
          >
            <CardHeader className="flex flex-col gap-0 p-0">
              <BrandLogo tone="light-text" />
              <h1 className="mt-4 text-xl font-bold tracking-tight text-white sm:mt-5 sm:text-2xl">
                Welcome Back
              </h1>
              <CardDescription className="mt-1 text-sm text-fg-muted">
                Enter your credentials to access your workspace
              </CardDescription>
            </CardHeader>

            {/* Password limits stay server-side: their source loads the native hashing library. */}
            <CardContent className="mt-5 p-0">
              <LoginForm
                usernameMaxLength={USERNAME_MAX_LENGTH}
                passwordMaxLength={PASSWORD_MAX_LENGTH}
                initialCaptcha={initialCaptcha}
                initialBlockState={initialBlock}
              />
            </CardContent>
          </Card>
        </section>
      </div>
    </main>
  );
}
