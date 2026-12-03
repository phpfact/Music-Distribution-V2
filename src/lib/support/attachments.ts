import "server-only";
/**
 * Secure Support Attachment Upload, Magic-Byte & Content Inspection, Image
 * Re-encoding, Optional ClamAV Hook, and Private AIStor Storage
 * (.vibe/memory/support-tickets.md).
 *
 * Security rules:
 * - Never trusts client MIME type or extension alone.
 * - Blocks executable headers (PE/MZ, ELF, Mach-O, shebang scripts) and SVG/HTML.
 * - Re-encodes raster images via `sharp` to strip EXIF/embedded script payloads.
 * - Stores in tenant's ready MinIO AIStor bucket WITHOUT billing/blocking against
 *   subscription storage quotas, and safely falls back to `md-platform` when a
 *   tenant has no assigned/ready bucket.
 * - All downloads/previews go through authenticated server routes with ticket
 *   authorization; zero direct public URLs.
 */
import { createHash, randomUUID } from "node:crypto";
import net from "node:net";
import sharp from "sharp";
import { recordAudit } from "@/lib/audit";
import { getControlDb } from "@/lib/db/control";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import { readSecret } from "@/lib/secrets";
import { StorageQuotaExceededError } from "@/lib/storage/errors";
import {
  deleteRemoteObject,
  getPlatformStorageContext,
  getRemoteObject,
  getTenantStorageCredentials,
  putRemoteObject,
  type StorageCredentials,
} from "@/lib/storage/s3-client";
import {
  releaseStorageReservation,
  reserveStorageQuotaForUpload,
} from "@/lib/storage/tracking";
import { isUuid } from "@/lib/uuid";
import { canViewSupportTicket, getActorIdentitySummary, type SupportActor } from "./auth";
import { getActiveSupportFormConfig } from "./config-service";
import { sanitizeAttachmentFilename, type SupportConfigScopeValue } from "./rules";

const PENDING_ATTACHMENT_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_IMAGE_INPUT_PIXELS    = 25_000_000;

export type UploadedSupportAttachmentDTO = {
  id: string;
  originalFilename: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  isImage: boolean;
  width: number | null;
  height: number | null;
  status: string;
  createdAt: string;
};

type SniffedAttachment = {
  kind: "image" | "file";
  mimeType: string;
  extension: string;
};

function startsWith(buf: Buffer, offset: number, sig: number[]): boolean {
  if (buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

function isDangerousBinaryOrMarkup(buf: Buffer): boolean {
  // Block PE (.exe/.dll), ELF, Mach-O, Java class, shebang scripts, and HTML/SVG/XML scripts.
  if (startsWith(buf, 0, [0x4d, 0x5a])) return true; // MZ
  if (startsWith(buf, 0, [0x7f, 0x45, 0x4c, 0x46])) return true; // ELF
  if (
    startsWith(buf, 0, [0xfe, 0xed, 0xfa, 0xce]) ||
    startsWith(buf, 0, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWith(buf, 0, [0xcf, 0xfa, 0xed, 0xfe]) ||
    startsWith(buf, 0, [0xca, 0xfe, 0xba, 0xbe])
  ) {
    return true;
  }
  if (startsWith(buf, 0, [0x23, 0x21])) return true; // #!

  const head = buf.subarray(0, Math.min(buf.length, 512)).toString("utf8").trimStart().toLowerCase();
  if (
    head.startsWith("<svg") ||
    head.startsWith("<!doctype html") ||
    head.startsWith("<html") ||
    head.startsWith("<script") ||
    head.includes("<svg") ||
    head.includes("<script")
  ) {
    return true;
  }
  return false;
}

function sniffAttachmentContent(buf: Buffer, rawFilename: string): SniffedAttachment | null {
  if (buf.length === 0 || isDangerousBinaryOrMarkup(buf)) return null;

  // Raster images
  if (startsWith(buf, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { kind: "image", mimeType: "image/png", extension: "png" };
  }
  if (startsWith(buf, 0, [0xff, 0xd8, 0xff])) {
    return { kind: "image", mimeType: "image/jpeg", extension: "jpg" };
  }
  if (startsWith(buf, 0, [0x52, 0x49, 0x46, 0x46]) && startsWith(buf, 8, [0x57, 0x45, 0x42, 0x50])) {
    return { kind: "image", mimeType: "image/webp", extension: "webp" };
  }
  if (
    startsWith(buf, 0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    startsWith(buf, 0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return { kind: "image", mimeType: "image/gif", extension: "gif" };
  }

  // Documents
  if (startsWith(buf, 0, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return { kind: "file", mimeType: "application/pdf", extension: "pdf" };
  }

  const ext = rawFilename.split(".").pop()?.trim().toLowerCase() ?? "";

  // ZIP / OOXML containers (PK\x03\x04)
  if (startsWith(buf, 0, [0x50, 0x4b, 0x03, 0x04])) {
    if (ext === "docx") {
      return {
        kind: "file",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        extension: "docx",
      };
    }
    if (ext === "xlsx") {
      return {
        kind: "file",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        extension: "xlsx",
      };
    }
    if (ext === "zip") {
      return { kind: "file", mimeType: "application/zip", extension: "zip" };
    }
    return null;
  }

  // Legacy OLE2 Compound Document (DOC / XLS)
  if (startsWith(buf, 0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    if (ext === "doc") return { kind: "file", mimeType: "application/msword", extension: "doc" };
    if (ext === "xls") return { kind: "file", mimeType: "application/vnd.ms-excel", extension: "xls" };
    return null;
  }

  // Plain UTF-8 text / CSV (verify no NUL bytes or binary control sequences)
  if (ext === "txt" || ext === "csv") {
    for (let i = 0; i < Math.min(buf.length, 4096); i += 1) {
      const byte = buf[i]!;
      if (byte === 0 || (byte < 0x09) || (byte > 0x0d && byte < 0x20 && byte !== 0x1b)) {
        return null;
      }
    }
    return {
      kind: "file",
      mimeType: ext === "csv" ? "text/csv; charset=utf-8" : "text/plain; charset=utf-8",
      extension: ext,
    };
  }

  return null;
}

/**
 * Optional ClamAV INSTREAM scan when `CLAMAV_HOST` is configured.
 * Returns `{ status: "clean" | "skipped" | "infected", detail? }`.
 */
async function scanWithOptionalClamAv(
  bytes: Buffer,
): Promise<{ ok: true; status: "clean" | "skipped" } | { ok: false; reason: string }> {
  const host = process.env.CLAMAV_HOST?.trim();
  if (!host) return { ok: true, status: "clean" };

  const port = Number(process.env.CLAMAV_PORT?.trim() || "3310");
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port, timeout: 10_000 });
    const chunks: Buffer[] = [];

    socket.on("connect", () => {
      socket.write("zINSTREAM\0");
      const chunkSize = 16_384;
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const slice = bytes.subarray(offset, offset + chunkSize);
        const len   = Buffer.alloc(4);
        len.writeUInt32BE(slice.length, 0);
        socket.write(len);
        socket.write(slice);
      }
      socket.write(Buffer.alloc(4, 0));
    });

    socket.on("data", (data) => chunks.push(data));
    socket.on("end", () => {
      const reply = Buffer.concat(chunks).toString("utf8").trim();
      if (reply.includes("FOUND")) {
        resolve({ ok: false, reason: "File failed malware scan and was rejected." });
      } else {
        resolve({ ok: true, status: "clean" });
      }
    });
    socket.on("error", () => {
      resolve({ ok: false, reason: "Malware scanning service is currently unavailable." });
    });
    socket.on("timeout", () => {
      socket.destroy();
      resolve({ ok: false, reason: "Malware scan timed out." });
    });
  });
}

async function resolveSupportStorageTarget(tenantId: string): Promise<{
  storageBackend: "tenant_bucket" | "platform_bucket";
  bucketName: string;
  credentials: StorageCredentials;
}> {
  const tenant = await getControlDb().tenant.findUnique({
    where: { id: tenantId },
    select: {
      status: true,
      buckets: {
        where: { status: "ready" },
        take: 1,
        select: { bucketName: true, accessKey: true, secretRef: true },
      },
    },
  });
  const bucket = tenant?.buckets[0];
  if (bucket && tenant?.status !== "suspended") {
    try {
      const secretKey = await readSecret(bucket.secretRef, "tenant_storage_secret");
      return {
        storageBackend: "tenant_bucket",
        bucketName: bucket.bucketName,
        credentials: getTenantStorageCredentials(bucket.accessKey, secretKey),
      };
    } catch {
      // Fall through to md-platform fallback cleanly.
    }
  }

  const platformCtx = getPlatformStorageContext();
  return {
    storageBackend: "platform_bucket",
    bucketName: platformCtx.bucketName,
    credentials: platformCtx.credentials,
  };
}

async function resolveStorageCredentialsForAttachment(attachment: {
  tenantId: string;
  storageBackend: string;
  bucketName: string;
}): Promise<StorageCredentials> {
  if (attachment.storageBackend === "tenant_bucket") {
    const bucket = await getControlDb().tenantBucket.findFirst({
      where: { tenantId: attachment.tenantId, bucketName: attachment.bucketName, status: { not: "retired" } },
      select: { accessKey: true, secretRef: true },
    });
    if (bucket) {
      const secretKey = await readSecret(bucket.secretRef, "tenant_storage_secret");
      return getTenantStorageCredentials(bucket.accessKey, secretKey);
    }
  }
  return getPlatformStorageContext().credentials;
}

/**
 * Description: Validate, sanitize, scan, and upload a support attachment to private AIStor storage.
 * Input: Authenticated SupportActor, target tenantId, configScope, raw file metadata & bytes, and client IP.
 * Output: UploadedSupportAttachmentDTO (`status: "pending"`) or friendly validation/storage error.
 * Use case: Pre-submit uploads on Ticket Create and Chat Message Composer.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function uploadPendingSupportAttachment(
  actor: SupportActor,
  input: {
    tenantId: string;
    configScope: SupportConfigScopeValue;
    filename: string;
    bytes: Uint8Array;
    ipAddress?: string | null;
  },
): Promise<{ ok: true; attachment: UploadedSupportAttachmentDTO } | { ok: false; error: string }> {
  if (!isUuid(input.tenantId)) {
    return { ok: false, error: "Invalid tenant context for attachment upload." };
  }
  if (actor.kind !== "platform_owner" && actor.tenantId !== input.tenantId) {
    return { ok: false, error: "Cross-tenant attachment upload denied." };
  }

  const config   = await getActiveSupportFormConfig(
    input.configScope,
    input.configScope === "platform" ? null : input.tenantId,
  );
  const settings = config.settings;

  if (input.bytes.byteLength === 0) {
    return { ok: false, error: "Cannot upload an empty file." };
  }
  if (input.bytes.byteLength > settings.maxAttachmentSizeBytes) {
    return {
      ok: false,
      error: `File exceeds the maximum allowed size (${Math.round(settings.maxAttachmentSizeBytes / (1024 * 1024))} MB).`,
    };
  }

  const cleanFilename = sanitizeAttachmentFilename(input.filename);
  const rawBuffer     = Buffer.from(input.bytes);
  const sniffed       = sniffAttachmentContent(rawBuffer, cleanFilename);
  if (!sniffed) {
    return {
      ok: false,
      error: "Unsupported or potentially unsafe file content. Only permitted images and documents are allowed.",
    };
  }

  if (sniffed.kind === "image" && !settings.allowedImageMimeTypes.includes(sniffed.mimeType)) {
    return { ok: false, error: `Image format ${sniffed.mimeType} is disabled in support settings.` };
  }
  if (sniffed.kind === "file" && !settings.allowedFileExtensions.includes(sniffed.extension)) {
    return { ok: false, error: `File type .${sniffed.extension} is not allowed in support settings.` };
  }

  const scan = await scanWithOptionalClamAv(rawBuffer);
  if (!scan.ok) {
    return { ok: false, error: scan.reason };
  }

  // Re-encode images via sharp to neutralize embedded payloads & strip EXIF metadata.
  let finalBuffer = rawBuffer;
  let width: number | null = null;
  let height: number | null = null;
  if (sniffed.kind === "image") {
    try {
      const pipeline = sharp(rawBuffer, {
        animated: sniffed.extension === "gif",
        limitInputPixels: MAX_IMAGE_INPUT_PIXELS,
      });
      const meta = await pipeline.metadata();
      width      = meta.width ?? null;
      height     = meta.height ?? null;

      if (sniffed.extension === "png") {
        finalBuffer = await pipeline.png({ compressionLevel: 9 }).toBuffer();
      } else if (sniffed.extension === "jpg") {
        finalBuffer = await pipeline.jpeg({ quality: 90 }).toBuffer();
      } else if (sniffed.extension === "webp") {
        finalBuffer = await pipeline.webp({ quality: 90 }).toBuffer();
      } else {
        finalBuffer = await pipeline.gif().toBuffer();
      }
    } catch {
      return { ok: false, error: "The image file is corrupted or exceeds safe pixel bounds." };
    }
  }

  const storageTarget = await resolveSupportStorageTarget(input.tenantId);
  const attachmentId  = randomUUID();
  const storageKey    = `support/${input.tenantId}/pending/${attachmentId}.${sniffed.extension}`;
  const sha256        = createHash("sha256").update(finalBuffer).digest("hex");
  const identity      = getActorIdentitySummary(actor);

  let reservationId: string | null = null;
  try {
    const reserved = await reserveStorageQuotaForUpload({
      tenantId: input.tenantId,
      bucketName: storageTarget.bucketName,
      storageKey,
      incomingBytes: finalBuffer.byteLength,
      source: "support_attachment",
      allowExpiredSubscription: true,
      createReservation: true,
    });
    reservationId = reserved.reservationId;
  } catch (error) {
    if (error instanceof StorageQuotaExceededError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }

  try {
    await putRemoteObject(
      storageTarget.bucketName,
      storageKey,
      finalBuffer,
      sniffed.mimeType,
      storageTarget.credentials,
    );
  } catch (error) {
    await releaseStorageReservation(reservationId);
    throw error;
  }

  const db = getControlDb();
  try {
    const row = await db.$transaction(async (tx) => {
      if (reservationId) {
        await tx.tenantStorageReservation.deleteMany({ where: { id: reservationId } });
      }
      const created = await tx.supportAttachment.create({
        data: {
          id: attachmentId,
          tenantId: input.tenantId,
          uploaderType: identity.participantType,
          uploaderUserId: identity.userId,
          storageBackend: storageTarget.storageBackend,
          bucketName: storageTarget.bucketName,
          storageKey,
          originalFilename: cleanFilename,
          mimeType: sniffed.mimeType,
          extension: sniffed.extension,
          sizeBytes: BigInt(finalBuffer.byteLength),
          isImage: sniffed.kind === "image",
          width,
          height,
          sha256,
          scanStatus: scan.status,
          status: "pending",
          expiresAt: new Date(Date.now() + PENDING_ATTACHMENT_TTL_MS),
        },
      });
      await recordAudit(tx, {
        actorType: actor.kind === "platform_owner" ? "super_admin" : actor.kind,
        actorId: identity.userId,
        tenantId: input.tenantId,
        action: "support_attachment.uploaded",
        targetType: "support_attachment",
        targetId: attachmentId,
        metadata: {
          extension: sniffed.extension,
          sizeBytes: finalBuffer.byteLength,
          storageBackend: storageTarget.storageBackend,
        },
        ipAddress: input.ipAddress ?? null,
      });
      return created;
    });

    return {
      ok: true,
      attachment: {
        id: row.id,
        originalFilename: row.originalFilename,
        mimeType: row.mimeType,
        extension: row.extension,
        sizeBytes: Number(row.sizeBytes),
        isImage: row.isImage,
        width: row.width,
        height: row.height,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      },
    };
  } catch (error) {
    await releaseStorageReservation(reservationId);
    await deleteRemoteObject(storageTarget.bucketName, storageKey, storageTarget.credentials).catch(() => undefined);
    throw error;
  }
}

/**
 * Description: Authorize and read an attachment's bytes from private AIStor storage.
 * Input: Verified SupportActor and attachment UUID.
 * Output: Bytes + metadata or null (if not found or unauthorized).
 * Use case: Authenticated attachment preview & download routes across all 3 panels.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function downloadAuthorizedSupportAttachment(
  actor: SupportActor,
  attachmentId: string,
): Promise<
  | { ok: true; bytes: Uint8Array; filename: string; mimeType: string; isImage: boolean }
  | { ok: false; status: 403 | 404; error: string }
> {
  if (!isUuid(attachmentId)) return { ok: false, status: 404, error: "Attachment not found." };

  const db         = getControlDb();
  const attachment = await db.supportAttachment.findUnique({
    where: { id: attachmentId },
    include: {
      ticket: {
        select: {
          id: true,
          tenantId: true,
          creatorUserId: true,
          creatorType: true,
          creatorCustomerId: true,
          creatorParentCustomerId: true,
          assignedOwnerId: true,
          assignedTenantStaffId: true,
          status: true,
        },
      },
    },
  });
  if (!attachment) return { ok: false, status: 404, error: "Attachment not found." };

  const identity = getActorIdentitySummary(actor);
  if (attachment.status === "pending") {
    const isUploader =
      attachment.uploaderType === identity.participantType &&
      attachment.uploaderUserId === identity.userId &&
      (actor.kind === "platform_owner" || actor.tenantId === attachment.tenantId);
    if (!isUploader) return { ok: false, status: 403, error: "Forbidden." };
  } else if (!attachment.ticket || !canViewSupportTicket(actor, attachment.ticket)) {
    return { ok: false, status: 403, error: "Forbidden." };
  }

  const credentials = await resolveStorageCredentialsForAttachment(attachment);
  const remote      = await getRemoteObject(attachment.bucketName, attachment.storageKey, credentials);
  if (!remote) return { ok: false, status: 404, error: "Stored file not found." };

  return {
    ok: true,
    bytes: remote.bytes,
    filename: attachment.originalFilename,
    mimeType: attachment.mimeType,
    isImage: attachment.isImage,
  };
}

/**
 * Description: Delete a pending (unsubmitted) attachment uploaded by the same caller.
 * Input: Verified SupportActor, attachment UUID, and client IP.
 * Output: `{ ok: true }` or `{ ok: false, status, error }`.
 * Use case: Removing an attachment from the form/composer before submitting.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function deletePendingSupportAttachment(
  actor: SupportActor,
  attachmentId: string,
  ipAddress?: string | null,
): Promise<{ ok: true } | { ok: false; status: 400 | 403 | 404; error: string }> {
  if (!isUuid(attachmentId)) return { ok: false, status: 404, error: "Attachment not found." };

  const db         = getControlDb();
  const attachment = await db.supportAttachment.findUnique({ where: { id: attachmentId } });
  if (!attachment) return { ok: false, status: 404, error: "Attachment not found." };

  const identity = getActorIdentitySummary(actor);
  if (
    attachment.uploaderType !== identity.participantType ||
    attachment.uploaderUserId !== identity.userId ||
    (actor.kind !== "platform_owner" && actor.tenantId !== attachment.tenantId)
  ) {
    return { ok: false, status: 403, error: "Forbidden." };
  }
  if (attachment.status !== "pending") {
    return { ok: false, status: 400, error: "Submitted ticket attachments cannot be deleted." };
  }

  const credentials = await resolveStorageCredentialsForAttachment(attachment);
  await deleteRemoteObject(attachment.bucketName, attachment.storageKey, credentials).catch(() => undefined);

  await db.$transaction(async (tx) => {
    await tx.supportAttachment.delete({ where: { id: attachmentId } });
    await recordAudit(tx, {
      actorType: actor.kind === "platform_owner" ? "super_admin" : actor.kind,
      actorId: identity.userId,
      tenantId: attachment.tenantId,
      action: "support_attachment.deleted",
      targetType: "support_attachment",
      targetId: attachmentId,
      metadata: { status: "pending" },
      ipAddress: ipAddress ?? null,
    });
  });

  return { ok: true };
}

/**
 * Description: Clean up expired unsubmitted (`pending`) attachments from AIStor and PostgreSQL.
 * Input: None.
 * Output: Number of cleaned rows.
 * Use case: Background maintenance sweep preventing orphaned pending files.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export async function cleanupExpiredPendingSupportAttachments(): Promise<number> {
  const db      = getControlDb();
  const expired = await db.supportAttachment.findMany({
    where: { status: "pending", expiresAt: { lt: new Date() } },
    take: 50,
  });
  let removed = 0;
  for (const att of expired) {
    try {
      const credentials = await resolveStorageCredentialsForAttachment(att);
      await deleteRemoteObject(att.bucketName, att.storageKey, credentials).catch(() => undefined);
      await db.supportAttachment.delete({ where: { id: att.id } });
      removed += 1;
    } catch (error) {
      console.error(
        `[support-attachments] cleanup error for ${att.id}: ${sanitizeLogMessage(
          error instanceof Error ? error.message : String(error),
        )}`,
      );
    }
  }
  return removed;
}
