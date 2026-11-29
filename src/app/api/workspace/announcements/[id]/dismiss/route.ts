import { NextRequest, NextResponse } from "next/server";
import { dismissTenantAnnouncement } from "@/lib/notifications/announcements";
import { resolveTenantStaffCaller } from "@/lib/notifications/caller";

export const dynamic = "force-dynamic";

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
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const staff = await resolveTenantStaffCaller();
  if (!staff) {
    return NextResponse.json(
      { error: "Forbidden: announcements are available to tenant staff only." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { id } = await context.params;
  const result = await dismissTenantAnnouncement(staff.db, staff.tenantId, staff.userId, id);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
