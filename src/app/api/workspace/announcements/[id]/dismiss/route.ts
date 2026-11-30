import { NextRequest, NextResponse } from "next/server";
import { dismissTenantAnnouncement } from "@/lib/notifications/announcements";
import {
  checkNotificationRateLimit,
  resolveTenantStaffCaller,
  verifySameOriginMutationRequest,
} from "@/lib/notifications/caller";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * Description: Dismiss an announcement bar for the authenticated Tenant Staff user.
 * Input: Announcement id route parameter.
 * Output: JSON `{ ok: true }` or 403/400/404.
 * Use case: Dismiss button in Tenant Dashboard AnnouncementBarHost.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!verifySameOriginMutationRequest(request.headers)) {
    return NextResponse.json({ error: "Forbidden cross-origin request" }, { status: 403, headers: NO_STORE });
  }

  const staff = await resolveTenantStaffCaller();
  if (!staff) {
    return NextResponse.json(
      { error: "Forbidden: announcements are available to tenant staff only." },
      { status: 403, headers: NO_STORE },
    );
  }

  const guard = await checkNotificationRateLimit({
    bucket: "announcement-dismiss",
    actor: { scope: "tenant_user", area: "tenant", tenantId: staff.tenantId, userId: staff.userId },
    limit: 30,
    windowSeconds: 60,
  });
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error }, { status: guard.status, headers: NO_STORE });
  }

  const { id } = await context.params;
  const result = await dismissTenantAnnouncement(staff.db, staff.tenantId, staff.userId, id);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400, headers: NO_STORE });
  }
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
