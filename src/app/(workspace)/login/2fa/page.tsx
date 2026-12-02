import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { TwoFactorVerifyCard } from "@/components/auth/two-factor-verify-card";
import { AuthLayout } from "@/components/workspace/auth-layout";
import { WorkspaceThemeRoot } from "@/components/workspace/theme-root";
import { Card, CardContent } from "@/components/ui/card";
import { getIpBlockStatus } from "@/lib/auth/ip-blocker";
import {
  readPending2faChallenge,
  type WorkspacePending2faState,
} from "@/lib/auth/pending-2fa";
import { clientIpFromForwardedFor } from "@/lib/platform-auth/rate-limit";
import { getPublicAppearance } from "@/lib/workspace/appearance";
import { getWorkspace } from "@/lib/workspace/context";
import { requireReadyWorkspace } from "@/lib/workspace/guards";
import { logoutPendingWorkspaceTwoFactorAction, verifyWorkspaceTwoFactorAction } from "./actions";

export const dynamic = "force-dynamic";

/**
 * Description: Generate tenant-branded metadata for the workspace 2FA verification page.
 * Input: None (reads Host header).
 * Output: Noindex page title with tenant name.
 * Use case: `/login/2fa` metadata.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function generateMetadata(): Promise<Metadata> {
  const workspace = await getWorkspace();
  const name      = workspace.state === "unknown" ? null : workspace.tenant.name;
  return {
    title: name ? `Two-Factor Verification · ${name}` : "Two-Factor Verification",
    robots: { index: false, follow: false },
  };
}

/**
 * Description: Render the dedicated 2FA verification page for Tenant Staff and Customer logins.
 * Input: Host workspace and active pending 2FA cookie/Redis state.
 * Output: Redirects to `/login` when pending state is missing/expired/mismatched; otherwise renders verification card.
 * Use case: `/login/2fa`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export default async function WorkspaceTwoFactorPage() {
  const workspace  = await requireReadyWorkspace();
  const appearance = await getPublicAppearance(workspace.db);
  const pending    = await readPending2faChallenge<WorkspacePending2faState>("tenant");

  if (!pending || pending.state.tenantId !== workspace.tenant.id) {
    redirect("/login");
  }

  const user = await workspace.db.user.findUnique({
    where: { id: pending.state.userId },
    select: {
      id: true,
      email: true,
      username: true,
      status: true,
      customerId: true,
      passwordHash: true,
      twoFactorEnabled: true,
      customer: { select: { status: true, parentId: true, parent: { select: { status: true } } } },
    },
  });

  const isCustomer = user?.customerId !== null;
  const suspended  =
    !user ||
    user.status !== "active" ||
    (isCustomer &&
      (user.customer?.status !== "active" ||
        (user.customer.parentId !== null && user.customer.parent?.status !== "active")));

  if (
    !user ||
    suspended ||
    !user.twoFactorEnabled ||
    !user.passwordHash ||
    user.passwordHash !== pending.state.passwordHashSnapshot
  ) {
    redirect("/login");
  }

  const clientIp   = clientIpFromForwardedFor((await headers()).get("x-forwarded-for"));
  let blockState   = { blocked: false, attemptsLeft: 3, blockedUntilMs: null as number | null };
  try {
    const status = await getIpBlockStatus("tenant", clientIp);
    blockState   = {
      blocked: status.blocked,
      attemptsLeft: status.attemptsLeft,
      blockedUntilMs: status.blockedUntilMs,
    };
  } catch {
    // Action enforces fail-closed block check.
  }

  const accountHint = user.email ?? user.username ?? "your account";

  return (
    <WorkspaceThemeRoot appearance={appearance}>
      <AuthLayout tenantName={workspace.tenant.name}>
        <Card>
          <CardContent className="pt-6">
            <TwoFactorVerifyCard
              accountHint={accountHint}
              portalLabel={workspace.tenant.name}
              initialBlockState={blockState}
              verifyAction={verifyWorkspaceTwoFactorAction}
              logoutAction={logoutPendingWorkspaceTwoFactorAction}
            />
          </CardContent>
        </Card>
      </AuthLayout>
    </WorkspaceThemeRoot>
  );
}
