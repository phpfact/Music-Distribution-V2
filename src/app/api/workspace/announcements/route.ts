import { NextResponse } from "next/server";
import { listActiveTenantAnnouncements } from "@/lib/notifications/announcements";
import { resolveTenantStaffCaller } from "@/lib/notifications/caller";

export const dynamic = "force-dynamic";

/**
 * Description: Fetch active Announcement Bar banners for verified Tenant Staff ONLY.
 * Input: Request headers and `md_tenant_session` cookie.
 * Output: JSON `{ announcements }` for Tenant Staff, or 403/401 for Customers, Platform Owners, or unauthenticated callers.
 * Use case: Tenant Dashboard AnnouncementBarHost refresh.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function GET() {
  const staff = await resolveTenantStaffCaller();
  if (!staff) {
    return NextResponse.json(
      { error: "Forbidden: announcements are available to tenant staff only." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const announcements = await listActiveTenantAnnouncements(staff.db, staff.userId);
  return NextResponse.json({ announcements }, { headers: { "Cache-Control": "no-store" } });
}
