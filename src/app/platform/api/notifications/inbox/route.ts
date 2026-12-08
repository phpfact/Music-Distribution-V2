import { NextRequest } from "next/server";
import { handleGetNotificationInbox, handlePatchNotificationInbox } from "@/lib/notifications/http-handlers";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return handleGetNotificationInbox(request, "platform");
}

export function PATCH(request: NextRequest) {
  return handlePatchNotificationInbox(request, "platform");
}
