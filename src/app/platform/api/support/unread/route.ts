import { handleGetUnread } from "@/lib/support/http-handlers";

export const dynamic = "force-dynamic";

export function GET() {
  return handleGetUnread("platform");
}
