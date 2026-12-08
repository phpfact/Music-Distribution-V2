import { NextRequest } from "next/server";
import { handleGetPushClientConfig } from "@/lib/notifications/http-handlers";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return handleGetPushClientConfig(request, "platform");
}
