import { NextRequest } from "next/server";
import { handleDeleteAttachment, handleGetAttachment } from "@/lib/support/http-handlers";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handleGetAttachment(request, "platform", id);
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handleDeleteAttachment(request, "platform", id);
}
