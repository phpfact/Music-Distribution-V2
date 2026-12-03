import { NextRequest } from "next/server";
import { handlePostWsToken } from "@/lib/support/http-handlers";

export const dynamic = "force-dynamic";

export function POST(request: NextRequest) {
  return handlePostWsToken(request, "platform");
}
