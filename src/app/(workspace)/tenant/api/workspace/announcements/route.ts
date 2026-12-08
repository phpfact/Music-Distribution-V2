import { handleGetTenantAnnouncements } from "@/lib/notifications/http-handlers";

export const dynamic = "force-dynamic";

export function GET() {
  return handleGetTenantAnnouncements();
}
