import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { CaptchaChallengeData } from "@/components/auth/captcha-field";
import { CAPTCHA_BIND_COOKIE } from "@/app/api/auth/captcha/route";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { createCaptchaChallenge } from "@/lib/auth/captcha";
import { getIpBlockStatus } from "@/lib/auth/ip-blocker";
import { getPlatformSession } from "@/lib/platform-auth/dal";
import { PASSWORD_MAX_LENGTH } from "@/lib/platform-auth/password";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { USERNAME_MAX_LENGTH } from "@/lib/platform-auth/username";
import { Icon } from "../(console)/_components/icons";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

const CAPABILITIES = [
  {
    icon: "building-2",
    title: "Tenant lifecycle",
    detail: "Provisioning, status governance, and operational oversight.",
  },
  {
    icon: "database",
    title: "Isolated infrastructure",
    detail: "Dedicated databases, storage buckets, and schema health checks.",
  },
  {
    icon: "shield-check",
    title: "Role-based security",
    detail: "Granular platform owner roles, permissions, and audit trails.",
  },
] as const;

/**
 * Description: Render the platform sign-in page.
 * Input: None (the request session is resolved on the server).
 * Output: A redirect to the dashboard for a signed-in owner; otherwise the
 *   responsive sign-in page (minimal natural black brand panel on large
 *   screens, refined form card) with the server-owned field length limits
 *   passed to the form.
 * Use case: /platform/login.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-11-29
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
    <main className="grid min-h-dvh bg-canvas text-fg lg:grid-cols-2">
      <section className="hidden flex-col justify-between border-r border-border bg-sidebar px-10 py-10 lg:flex xl:px-14">
        <div className="flex items-center gap-2.5">
          <Icon name="disc-3" className="size-5 shrink-0 text-primary" />
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-semibold tracking-tight text-fg">Music Distribution</span>
            <span className="text-xs text-fg-subtle">Platform Console</span>
          </div>
        </div>

        <div className="mx-auto my-auto w-full max-w-md space-y-8 py-12">
          <div className="space-y-3">
            <p className="text-xs font-medium tracking-wider text-primary uppercase">
              Control plane
            </p>
            <h2 className="text-2xl font-semibold tracking-tight text-fg xl:text-3xl">
              Unified administration for every tenant workspace.
            </h2>
            <p className="text-sm leading-6 text-fg-muted">
              Manage tenant accounts, databases, domains, and access controls from a focused enterprise console.
            </p>
          </div>

          <ul className="divide-y divide-border border-y border-border">
            {CAPABILITIES.map((item) => (
              <li key={item.title} className="flex items-start gap-3 py-3.5">
                <Icon name={item.icon} className="mt-0.5 size-4 shrink-0 text-fg-muted" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-fg">{item.title}</p>
                  <p className="mt-0.5 text-xs leading-5 text-fg-muted">{item.detail}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <p className="text-xs text-fg-subtle">
          Control plane access · Protected session authentication
        </p>
      </section>

      <section className="flex min-w-0 flex-col justify-between px-4 py-8 sm:px-8 lg:px-12">
        <div className="flex items-center gap-2 lg:hidden">
          <Icon name="disc-3" className="size-5 shrink-0 text-primary" />
          <span className="text-sm font-semibold tracking-tight text-fg">Music Distribution</span>
          <span className="text-xs text-fg-subtle">· Platform</span>
        </div>

        <div className="mx-auto my-auto w-full max-w-[400px] py-10">
          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="space-y-1.5 px-6 pt-6 pb-5">
              <p className="text-xs font-medium text-fg-muted">Platform owner</p>
              <CardTitle>
                <h1 className="text-xl font-semibold tracking-tight text-fg sm:text-2xl">Sign in</h1>
              </CardTitle>
              <CardDescription className="text-sm text-fg-muted">
                Enter your account credentials to continue to your workspace.
              </CardDescription>
            </CardHeader>

            {/* Password limits stay server-side: their source loads the native hashing library. */}
            <CardContent className="px-6 pb-6">
              <LoginForm
                usernameMaxLength={USERNAME_MAX_LENGTH}
                passwordMaxLength={PASSWORD_MAX_LENGTH}
                initialCaptcha={initialCaptcha}
                initialBlockState={initialBlock}
              />
            </CardContent>

            <Separator />

            <CardFooter className="justify-center bg-surface-2/40 px-6 py-3.5">
              <p className="text-center text-xs text-fg-subtle">
                Access is limited to authorized platform owners.
              </p>
            </CardFooter>
          </Card>
        </div>

        <p className="text-center text-xs text-fg-subtle">
          Music Distribution · Platform administration
        </p>
      </section>
    </main>
  );
}
