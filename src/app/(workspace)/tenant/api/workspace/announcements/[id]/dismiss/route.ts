import { NextRequest } from "next/server";
import { handleDismissTenantAnnouncement } from "@/lib/notifications/http-handlers";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return handleDismissTenantAnnouncement(request, id);
}
