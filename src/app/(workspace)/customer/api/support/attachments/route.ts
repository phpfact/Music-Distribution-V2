import { NextRequest } from "next/server";
import { handlePostAttachment } from "@/lib/support/http-handlers";

export const dynamic = "force-dynamic";

export function POST(request: NextRequest) {
  return handlePostAttachment(request, "customer");
}
