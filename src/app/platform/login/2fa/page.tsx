import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { TwoFactorVerifyCard } from "@/components/auth/two-factor-verify-card";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { getIpBlockStatus } from "@/lib/auth/ip-blocker";
import {
  type PlatformPending2faState,
  readPending2faChallenge,
} from "@/lib/auth/pending-2fa";
import { getControlDb } from "@/lib/db/control";
import { getPlatformSession } from "@/lib/platform-auth/dal";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { Icon } from "../../(console)/_components/icons";
import { logoutPendingPlatformTwoFactorAction, verifyPlatformTwoFactorAction } from "./actions";

export const dynamic = "force-dynamic";

/**
 * Description: Render the dedicated Platform Owner 2FA OTP verification page when a valid pending 2FA challenge exists.
 * Input: Request headers and pending 2FA cookie/Redis state.
 * Output: Redirects to dashboard if already authenticated, to `/platform/login` if no pending 2FA state, or renders verification card.
 * Use case: `/platform/login/2fa` second step after credential authentication.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export default async function PlatformTwoFactorPage() {
  if (await getPlatformSession()) {
    redirect("/platform/dashboard");
  }

  const pending = await readPending2faChallenge<PlatformPending2faState>("platform");
  if (!pending) {
    redirect("/platform/login");
  }

  const owner = await getControlDb().platformOwner.findUnique({
    where: { id: pending.state.ownerId },
    select: {
      id: true,
      email: true,
      username: true,
      status: true,
      passwordHash: true,
      twoFactorEnabled: true,
    },
  });

  if (
    !owner ||
    owner.status !== "active" ||
    !owner.twoFactorEnabled ||
    owner.passwordHash !== pending.state.passwordHashSnapshot
  ) {
    redirect("/platform/login");
  }

  const clientIp   = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  let blockState   = { blocked: false, attemptsLeft: 3, blockedUntilMs: null as number | null };
  try {
    const status = await getIpBlockStatus("platform", clientIp);
    blockState   = {
      blocked: status.blocked,
      attemptsLeft: status.attemptsLeft,
      blockedUntilMs: status.blockedUntilMs,
    };
  } catch {
    // Action still enforces server-side fail-closed protection.
  }

  const accountHint = owner.email ?? owner.username;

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

        <div className="mx-auto my-auto w-full max-w-md space-y-4 py-12">
          <p className="text-xs font-medium tracking-wider text-primary uppercase">
            Two-factor protection
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-fg xl:text-3xl">
            Verify your identity before entering the control plane.
          </h1>
          <p className="text-sm leading-6 text-fg-muted">
            Your session remains locked until you verify the current 6-digit TOTP code from your enrolled authenticator app.
          </p>
        </div>

        <p className="text-xs text-fg-subtle">
          Control plane access · Enforced TOTP verification
        </p>
      </section>

      <section className="flex min-w-0 flex-col justify-between px-4 py-8 sm:px-8 lg:px-12">
        <div className="flex items-center gap-2 lg:hidden">
          <Icon name="disc-3" className="size-5 shrink-0 text-primary" />
          <span className="text-sm font-semibold tracking-tight text-fg">Music Distribution</span>
          <span className="text-xs text-fg-subtle">· 2FA Verification</span>
        </div>

        <div className="mx-auto my-auto w-full max-w-[420px] py-10">
          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="sr-only">
              <CardTitle>Platform Owner Two-Factor Authentication</CardTitle>
              <CardDescription>Verify your 6-digit authenticator code to complete sign-in.</CardDescription>
            </CardHeader>
            <CardContent className="p-6">
              <TwoFactorVerifyCard
                accountHint={accountHint}
                portalLabel="Platform Owner Console"
                initialBlockState={blockState}
                verifyAction={verifyPlatformTwoFactorAction}
                logoutAction={logoutPendingPlatformTwoFactorAction}
              />
            </CardContent>
            <Separator />
            <CardFooter className="justify-center bg-surface-2/40 px-6 py-3.5">
              <p className="text-center text-xs text-fg-subtle">
                Access is blocked until verification succeeds or you log out cleanly.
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
