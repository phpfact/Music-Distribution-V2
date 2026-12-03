"use client";

import { useCallback, useEffect, useId, useRef } from "react";
import { FileText, Loader2, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { UploadedSupportAttachmentDTO } from "@/lib/support/attachments";
import type { SupportPanel } from "@/lib/support/realtime";
import { formatAttachmentSize, type SupportSettingsDTO } from "@/lib/support/rules";

export type PendingAttachmentItem = {
  localId: string;
  status: "uploading" | "uploaded" | "error";
  progress: number;
  filename: string;
  sizeBytes: number;
  isImage: boolean;
  error?: string;
  uploaded?: UploadedSupportAttachmentDTO;
  previewObjectUrl?: string;
};

/**
 * Hook encapsulating immediate XHR multipart attachment uploads with real progress tracking,
 * image thumbnail previews, client-side size/count validation, and removal (`DELETE`).
 */
export function useSupportAttachmentQueue(options: {
  panel: SupportPanel;
  ticketId?: string;
  settings: SupportSettingsDTO;
  disabled?: boolean;
}) {
  const { panel, ticketId, settings, disabled = false } = options;
  const apiBase = `/${panel}/api/support`;

  const uploadSingleFile = useCallback(
    (
      file: File,
      localId: string,
      onUpdate: (localId: string, patch: Partial<PendingAttachmentItem>) => void,
    ) => {
      const formData = new FormData();
      formData.append("file", file);
      if (ticketId) formData.append("ticketId", ticketId);

      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${apiBase}/attachments`);
      xhr.withCredentials = true;

      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable) return;
        const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
        onUpdate(localId, { progress: pct });
      };

      xhr.onload = () => {
        try {
          const parsed = JSON.parse(xhr.responseText || "{}") as {
            attachment?: UploadedSupportAttachmentDTO;
            error?: string;
          };
          if (xhr.status >= 200 && xhr.status < 300 && parsed.attachment) {
            onUpdate(localId, {
              status: "uploaded",
              progress: 100,
              uploaded: parsed.attachment,
              isImage: parsed.attachment.isImage,
              filename: parsed.attachment.originalFilename,
              sizeBytes: parsed.attachment.sizeBytes,
            });
            return;
          }
          onUpdate(localId, {
            status: "error",
            progress: 0,
            error: parsed.error || `Upload failed (${xhr.status}).`,
          });
        } catch {
          onUpdate(localId, {
            status: "error",
            progress: 0,
            error: "Unexpected server response during upload.",
          });
        }
      };

      xhr.onerror = () => {
        onUpdate(localId, {
          status: "error",
          progress: 0,
          error: "Network error while uploading file.",
        });
      };

      xhr.send(formData);
    },
    [apiBase, ticketId],
  );

  const buildAcceptedAcceptAttr = useCallback(() => {
    const mimes = settings.allowedImageMimeTypes;
    const exts  = settings.allowedFileExtensions.map((e) => (e.startsWith(".") ? e : `.${e}`));
    return [...mimes, ...exts].join(",");
  }, [settings]);

  const queueFiles = useCallback(
    (
      files: FileList | File[],
      currentItems: PendingAttachmentItem[],
      setItems: React.Dispatch<React.SetStateAction<PendingAttachmentItem[]>>,
      onReject?: (message: string) => void,
    ) => {
      if (disabled) return;
      const incoming  = Array.from(files);
      const remaining = Math.max(0, settings.maxAttachmentsPerMessage - currentItems.length);
      if (remaining === 0) {
        onReject?.(`You can attach up to ${settings.maxAttachmentsPerMessage} files at a time.`);
        return;
      }

      const selected = incoming.slice(0, remaining);
      if (incoming.length > remaining) {
        onReject?.(
          `Only the first ${remaining} file(s) were queued (max ${settings.maxAttachmentsPerMessage} per submission).`,
        );
      }

      const updateItem = (localId: string, patch: Partial<PendingAttachmentItem>) => {
        setItems((prev) => prev.map((item) => (item.localId === localId ? { ...item, ...patch } : item)));
      };

      const staged: PendingAttachmentItem[] = [];
      for (const file of selected) {
        const localId = crypto.randomUUID();
        const isImg   = file.type.startsWith("image/");
        if (file.size === 0) {
          staged.push({
            localId,
            status: "error",
            progress: 0,
            filename: file.name,
            sizeBytes: file.size,
            isImage: isImg,
            error: "Cannot attach an empty file.",
          });
          continue;
        }
        if (file.size > settings.maxAttachmentSizeBytes) {
          staged.push({
            localId,
            status: "error",
            progress: 0,
            filename: file.name,
            sizeBytes: file.size,
            isImage: isImg,
            error: `File exceeds max limit of ${formatAttachmentSize(settings.maxAttachmentSizeBytes)}.`,
          });
          continue;
        }

        const previewObjectUrl = isImg ? URL.createObjectURL(file) : undefined;
        staged.push({
          localId,
          status: "uploading",
          progress: 5,
          filename: file.name,
          sizeBytes: file.size,
          isImage: isImg,
          previewObjectUrl,
        });
        uploadSingleFile(file, localId, updateItem);
      }

      if (staged.length > 0) {
        setItems((prev) => [...prev, ...staged]);
      }
    },
    [disabled, settings.maxAttachmentSizeBytes, settings.maxAttachmentsPerMessage, uploadSingleFile],
  );

  const removeItem = useCallback(
    async (
      item: PendingAttachmentItem,
      setItems: React.Dispatch<React.SetStateAction<PendingAttachmentItem[]>>,
    ) => {
      if (item.previewObjectUrl) {
        URL.revokeObjectURL(item.previewObjectUrl);
      }
      setItems((prev) => prev.filter((x) => x.localId !== item.localId));
      if (item.uploaded?.id) {
        await fetch(`${apiBase}/attachments/${item.uploaded.id}`, {
          method: "DELETE",
          credentials: "same-origin",
        }).catch(() => undefined);
      }
    },
    [apiBase],
  );

  return {
    acceptAttr: buildAcceptedAcceptAttr(),
    queueFiles,
    removeItem,
  };
}

/**
 * Description: Visual list of queued/uploaded attachments with upload progress bars, image previews, and remove controls.
 * Input: Panel identifier, attachment items array, removal callback, and disabled flag.
 * Output: Accessible strip of attachment preview chips/cards.
 * Use case: Both DynamicTicketForm and TicketChatPanel composer.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function AttachmentPreviewStrip({
  panel,
  items,
  onRemove,
  disabled = false,
  className,
}: {
  panel: SupportPanel;
  items: readonly PendingAttachmentItem[];
  onRemove: (item: PendingAttachmentItem) => void;
  disabled?: boolean;
  className?: string;
}) {
  const objectUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    for (const item of items) {
      if (item.previewObjectUrl) objectUrlsRef.current.add(item.previewObjectUrl);
    }
  }, [items]);

  useEffect(() => {
    const tracked = objectUrlsRef.current;
    return () => {
      for (const url of tracked) {
        URL.revokeObjectURL(url);
      }
      tracked.clear();
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <ul className={cn("flex flex-wrap gap-2", className)} aria-label="Pending attachments">
      {items.map((item) => {
        const previewSrc =
          item.uploaded && item.uploaded.isImage
            ? `/${panel}/api/support/attachments/${item.uploaded.id}`
            : item.isImage
              ? item.previewObjectUrl
              : undefined;

        return (
          <li
            key={item.localId}
            className={cn(
              "relative flex items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-xs shadow-xs",
              item.status === "error" ? "border-destructive/50 bg-destructive/5" : "border-border",
            )}
          >
            {previewSrc ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewSrc}
                alt={item.filename}
                className="size-9 shrink-0 rounded border border-border object-cover"
              />
            ) : (
              <span className="grid size-9 shrink-0 place-items-center rounded bg-muted text-fg-muted">
                <FileText aria-hidden="true" className="size-4" />
              </span>
            )}

            <div className="min-w-0 max-w-44">
              <p className="truncate font-medium text-fg" title={item.filename}>
                {item.filename}
              </p>
              {item.status === "uploading" ? (
                <div className="mt-1 flex items-center gap-1.5">
                  <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-primary transition-all duration-150"
                      style={{ width: `${item.progress}%` }}
                    />
                  </div>
                  <span className="tabular-nums text-[10px] text-fg-muted">{item.progress}%</span>
                </div>
              ) : item.status === "error" ? (
                <p className="truncate text-[11px] text-destructive" title={item.error}>
                  {item.error}
                </p>
              ) : (
                <p className="text-[11px] text-fg-muted">{formatAttachmentSize(item.sizeBytes)}</p>
              )}
            </div>

            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={disabled}
              onClick={() => onRemove(item)}
              aria-label={`Remove ${item.filename}`}
              className="size-6 shrink-0 rounded-full text-fg-muted hover:text-destructive"
            >
              {item.status === "uploading" ? (
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              ) : (
                <X aria-hidden="true" className="size-3.5" />
              )}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Reusable accessible file trigger button wrapping a hidden multi-file `<input>`.
 */
export function AttachmentPickerButton({
  accept,
  multiple = true,
  disabled = false,
  onFilesSelected,
  label = "Attach files or images",
  variant = "outline",
  size = "sm",
  iconOnly = false,
}: {
  accept: string;
  multiple?: boolean;
  disabled?: boolean;
  onFilesSelected: (files: FileList) => void;
  label?: string;
  variant?: "ghost" | "outline" | "secondary";
  size?: "sm" | "default" | "icon";
  iconOnly?: boolean;
}) {
  const inputId  = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);

  return (
    <>
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        className="sr-only"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onFilesSelected(e.target.files);
          }
          e.target.value = "";
        }}
      />
      <Button
        type="button"
        variant={variant}
        size={iconOnly ? "icon" : size}
        disabled={disabled}
        aria-label={label}
        onClick={() => inputRef.current?.click()}
        className={iconOnly ? "size-9 shrink-0 rounded-md text-fg-muted hover:text-fg" : "gap-1.5"}
      >
        <Paperclip aria-hidden="true" className="size-4" />
        {iconOnly ? null : <span>{label}</span>}
      </Button>
    </>
  );
}
