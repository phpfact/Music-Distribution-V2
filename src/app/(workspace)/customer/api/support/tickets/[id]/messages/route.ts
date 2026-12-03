import { NextRequest } from "next/server";
import { handleGetMessages, handlePostMessage } from "@/lib/support/http-handlers";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handleGetMessages(request, "customer", id);
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handlePostMessage(request, "customer", id);
}
