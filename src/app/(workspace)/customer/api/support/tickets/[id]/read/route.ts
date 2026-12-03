import { NextRequest } from "next/server";
import { handlePostReadAck } from "@/lib/support/http-handlers";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handlePostReadAck(request, "customer", id);
}
