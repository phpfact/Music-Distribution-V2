import { LogOut, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

type PlatformImpersonationBannerProps = {
  tenantName: string;
  tenantEmail: string;
  logoutAction: () => Promise<void>;
};

/**
 * Description: Non-dismissible red announcement bar shown at the top of the Tenant
 *   Panel whenever the active session was opened via Platform Owner -> Tenant Login.
 * Input: Tenant display name, tenant email address, and tenant-only logout Server Action.
 * Output: High-contrast red banner displaying impersonation notice, tenant name,
 *   tenant email, and a Logout button that terminates ONLY the tenant session.
 * Use case: src/app/(workspace)/tenant/layout.tsx only (never shown for normal logins).
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
export function PlatformImpersonationBanner({
  tenantName,
  tenantEmail,
  logoutAction,
}: PlatformImpersonationBannerProps) {
  return (
    <div
      role="status"
      aria-label="Platform owner tenant access notice"
      data-testid="platform-impersonation-banner"
      className="flex flex-wrap items-center justify-between gap-3 border-b border-red-800 bg-red-600 px-4 py-2.5 text-xs text-white sm:px-6 sm:text-sm"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <ShieldAlert aria-hidden="true" className="size-4 shrink-0" />
          You are currently logged in as a tenant user.
        </span>
        <span className="text-red-100">
          Tenant: <strong className="font-semibold text-white">{tenantName}</strong>
        </span>
        <span className="text-red-100">
          Email: <strong className="font-semibold text-white">{tenantEmail}</strong>
        </span>
      </div>
      <form action={logoutAction} className="shrink-0">
        <Button
          type="submit"
          size="sm"
          variant="outline"
          className="h-7 border-white/50 bg-red-700/80 px-2.5 text-xs font-semibold text-white hover:bg-red-800 hover:text-white"
        >
          <LogOut aria-hidden="true" className="mr-1.5 size-3.5" />
          Logout
        </Button>
      </form>
    </div>
  );
}
