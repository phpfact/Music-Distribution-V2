import { NextRequest } from "next/server";
import { handleDeletePushSubscription, handlePostPushSubscription } from "@/lib/notifications/http-handlers";

export const dynamic = "force-dynamic";

export function POST(request: NextRequest) {
  return handlePostPushSubscription(request, "tenant");
}

export function DELETE(request: NextRequest) {
  return handleDeletePushSubscription(request, "tenant");
}
