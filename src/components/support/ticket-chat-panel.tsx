"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  ArrowDown,
  Download,
  FileText,
  Lock,
  RefreshCw,
  RotateCcw,
  Send,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { SupportMessagePayload, SupportPanel } from "@/lib/support/realtime";
import {
  formatAttachmentSize,
  SUPPORT_MESSAGE_MAX,
  type SupportSettingsDTO,
  type SupportTicketStatusValue,
} from "@/lib/support/rules";
import { Notice } from "@/app/platform/(console)/_components/notice";
import {
  AttachmentPickerButton,
  AttachmentPreviewStrip,
  useSupportAttachmentQueue,
  type PendingAttachmentItem,
} from "./attachment-uploader";
import { EmojiPickerPopover } from "./emoji-picker-popover";
import { DeliveryReceiptIcon, PresenceIndicator, SupportStatusBadge } from "./support-badges";
import { useSupportRealtime, type SupportWsIncomingEvent } from "./support-realtime-provider";

type TypingParticipant = {
  actorKey: string;
  displayName: string;
  expiresAt: number;
};

type LightboxAttachment = {
  id: string;
  filename: string;
  src: string;
  downloadHref: string;
};

/**
 * Description: Full-featured real-time private live chat panel for a support ticket.
 * Input: Panel scope, ticket identity/status, permissions, initial message page, attachment settings, counterpart presence, and callbacks.
 * Output: Accessible live conversation view with WS sync, typing indicators, online/offline presence, Unicode emojis, image lightbox, file downloads, and ✓ / ✓✓ / blue ✓✓ receipts.
 * Use case: Mounted in TicketDetailWorkspace across Platform, Tenant, and Customer panels.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function TicketChatPanel({
  panel,
  ticketId,
  ticketNumber,
  subject,
  ticketStatus: initialStatus,
  canReply,
  canRequestReopen,
  canManageStatus,
  initialMessages,
  initialHasMoreOlder,
  initialNextCursor,
  initialFirstUnreadMessageId,
  attachmentSettings,
  counterpart,
  onOpenReopenRequest,
  onOpenReopenAdmin,
  onTicketMutated,
}: {
  panel: SupportPanel;
  ticketId: string;
  ticketNumber: string;
  subject: string;
  ticketStatus: SupportTicketStatusValue;
  canReply: boolean;
  canRequestReopen: boolean;
  canManageStatus: boolean;
  initialMessages: SupportMessagePayload[];
  initialHasMoreOlder: boolean;
  initialNextCursor: { beforeCreatedAt: string; beforeId: string } | null;
  initialFirstUnreadMessageId: string | null;
  attachmentSettings: SupportSettingsDTO;
  counterpart: {
    actorKey: string | null;
    displayName: string;
    subtitle: string;
    isOnline: boolean;
  } | null;
  onOpenReopenRequest?: () => void;
  onOpenReopenAdmin?: () => void;
  onTicketMutated?: () => void;
}) {
  const rt        = useSupportRealtime();
  const { sendFrame, subscribeTicketRoom, seedPresence } = rt;
  const apiBase   = `/${panel}/api/support`;
  const inputId   = useId();
  const dialogId  = useId();

  const [messages, setMessages]           = useState<SupportMessagePayload[]>(initialMessages);
  const [hasMoreOlder, setHasMoreOlder]   = useState(initialHasMoreOlder);
  const [nextCursor, setNextCursor]       = useState(initialNextCursor);
  const [loadingOlder, setLoadingOlder]       = useState(false);
  const [wsStatusOverride, setWsStatusOverride] = useState<{
    base: SupportTicketStatusValue;
    next: SupportTicketStatusValue;
  } | null>(null);
  const status = wsStatusOverride && wsStatusOverride.base === initialStatus ? wsStatusOverride.next : initialStatus;
  const [revokedNotice, setRevokedNotice]     = useState<string | null>(null);
  const [draft, setDraft]                     = useState("");
  const [attachments, setAttachments]         = useState<PendingAttachmentItem[]>([]);
  const [composerError, setComposerError]     = useState<string | null>(null);
  const [typingUsers, setTypingUsers]         = useState<TypingParticipant[]>([]);
  const [unreadBelow, setUnreadBelow]         = useState(0);
  const [lightbox, setLightbox]               = useState<LightboxAttachment | null>(null);

  const viewportRef       = useRef<HTMLDivElement | null>(null);
  const textareaRef       = useRef<HTMLTextAreaElement | null>(null);
  const lightboxRef       = useRef<HTMLDialogElement | null>(null);
  const stickToBottomRef  = useRef(true);
  const lastTypingSentRef = useRef(0);
  const typingStopTimer   = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (counterpart?.actorKey) {
      seedPresence({ [counterpart.actorKey]: counterpart.isOnline });
    }
  }, [counterpart?.actorKey, counterpart?.isOnline, seedPresence]);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = viewportRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? "smooth" : "auto",
    });
    stickToBottomRef.current = true;
    setUnreadBelow(0);
  }, []);

  useEffect(() => {
    scrollToBottom(false);
  }, [ticketId, scrollToBottom]);

  const markAsRead = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    if (sendFrame({ type: "ack_read", ticketId })) {
      return;
    }
    await fetch(`${apiBase}/tickets/${ticketId}/read`, {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => undefined);
  }, [apiBase, sendFrame, ticketId]);

  useEffect(() => {
    void markAsRead();
    const onVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        void markAsRead();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityOrFocus);
    window.addEventListener("focus", onVisibilityOrFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      window.removeEventListener("focus", onVisibilityOrFocus);
    };
  }, [markAsRead]);

  // Clean up expired typing indicators on a lightweight interval.
  useEffect(() => {
    if (typingUsers.length === 0) return;
    const t = setInterval(() => {
      const now = Date.now();
      setTypingUsers((prev) => prev.filter((item) => item.expiresAt > now));
    }, 1000);
    return () => clearInterval(t);
  }, [typingUsers.length]);

  const mergeIncomingMessage = useCallback((incoming: SupportMessagePayload) => {
    setMessages((prev) => {
      const existingIdx = prev.findIndex(
        (m) =>
          m.id === incoming.id ||
          (incoming.clientMessageId && m.clientMessageId === incoming.clientMessageId),
      );
      if (existingIdx >= 0) {
        const copy = [...prev];
        copy[existingIdx] = incoming;
        return copy;
      }
      return [...prev, incoming];
    });
  }, []);

  const handleRoomEvent = useEffectEvent((event: SupportWsIncomingEvent) => {
    if (event.type === "MessageSent") {
      mergeIncomingMessage(event.message);

      const senderUserId = event.message.senderUserId ?? "";
      const isSelf =
        event.message.senderType !== "system" &&
        senderUserId !== "" &&
        rt.actorKey.startsWith(`${event.message.senderType}:`) &&
        rt.actorKey.endsWith(`:${senderUserId}`);

      if (!isSelf && event.message.senderType !== "system" && senderUserId !== "") {
        setTypingUsers((prev) =>
          prev.filter(
            (u) =>
              !(u.actorKey.startsWith(`${event.message.senderType}:`) && u.actorKey.endsWith(`:${senderUserId}`)),
          ),
        );
        void markAsRead();
      }

      requestAnimationFrame(() => {
        if (isSelf || stickToBottomRef.current) {
          scrollToBottom(true);
        } else {
          setUnreadBelow((n) => n + 1);
        }
      });
      return;
    }

    if (event.type === "MessageDelivered") {
      const idSet = new Set(event.messageIds);
      setMessages((prev) =>
        prev.map((m) =>
          idSet.has(m.id) && m.deliveryState === "sent"
            ? { ...m, deliveryState: "delivered", deliveredAt: event.deliveredAt }
            : m,
        ),
      );
      return;
    }

    if (event.type === "MessageRead") {
      const idSet = new Set(event.messageIds);
      setMessages((prev) =>
        prev.map((m) =>
          idSet.has(m.id) && (m.deliveryState === "sent" || m.deliveryState === "delivered")
            ? {
                ...m,
                deliveryState: "read",
                deliveredAt: m.deliveredAt ?? event.readAt,
                readAt: event.readAt,
              }
            : m,
        ),
      );
      return;
    }

    if (event.type === "UserTyping") {
      if (event.actorKey === rt.actorKey) return;
      setTypingUsers((prev) => {
        const filtered = prev.filter((u) => u.actorKey !== event.actorKey);
        return [
          ...filtered,
          { actorKey: event.actorKey, displayName: event.displayName, expiresAt: Date.now() + 5500 },
        ];
      });
      return;
    }

    if (event.type === "UserStoppedTyping") {
      setTypingUsers((prev) => prev.filter((u) => u.actorKey !== event.actorKey));
      return;
    }

    if (event.type === "TicketStatusChanged") {
      setWsStatusOverride({ base: initialStatus, next: event.newStatus });
      onTicketMutated?.();
      return;
    }

    if (event.type === "TicketAssigned") {
      onTicketMutated?.();
      return;
    }

    if (event.type === "AccessRevoked" && event.targetActorKeys.includes(rt.actorKey)) {
      setRevokedNotice("Your assignment or access to this ticket was changed. Live chat has been locked.");
      onTicketMutated?.();
    }
  });

  useEffect(() => {
    const unsub = subscribeTicketRoom(ticketId, (ev) => handleRoomEvent(ev));
    return unsub;
  }, [subscribeTicketRoom, ticketId]);

  useEffect(() => {
    const dlg = lightboxRef.current;
    if (!dlg) return;
    if (lightbox && !dlg.open) {
      dlg.showModal();
    } else if (!lightbox && dlg.open) {
      dlg.close();
    }
  }, [lightbox]);

  const isClosed       = status === "settled" || status === "rejected";
  const effectiveReply = canReply && !isClosed && !revokedNotice;

  const { acceptAttr, queueFiles, removeItem } = useSupportAttachmentQueue({
    panel,
    ticketId,
    settings: attachmentSettings,
    disabled: !effectiveReply,
  });

  const hasUploadingAttachments = attachments.some((a) => a.status === "uploading");

  const counterpartOnline = counterpart?.actorKey
    ? (rt.presenceMap[counterpart.actorKey] ?? counterpart.isOnline)
    : false;

  async function loadOlderMessages() {
    if (!hasMoreOlder || !nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    const el           = viewportRef.current;
    const prevHeight   = el?.scrollHeight ?? 0;
    const prevScrollTop = el?.scrollTop ?? 0;

    try {
      const qs = new URLSearchParams({
        beforeCreatedAt: nextCursor.beforeCreatedAt,
        beforeId: nextCursor.beforeId,
      });
      const res = await fetch(`${apiBase}/tickets/${ticketId}/messages?${qs.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        messages: SupportMessagePayload[];
        hasMoreOlder: boolean;
        nextCursor: { beforeCreatedAt: string; beforeId: string } | null;
      };
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        const prep = data.messages.filter((m) => !seen.has(m.id));
        return [...prep, ...prev];
      });
      setHasMoreOlder(data.hasMoreOlder);
      setNextCursor(data.nextCursor);

      requestAnimationFrame(() => {
        if (!el) return;
        const delta = el.scrollHeight - prevHeight;
        el.scrollTop = prevScrollTop + delta;
      });
    } finally {
      setLoadingOlder(false);
    }
  }

  function handleViewportScroll() {
    const el = viewportRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 80;
    if (stickToBottomRef.current && unreadBelow > 0) {
      setUnreadBelow(0);
    }
  }

  function emitTypingStart() {
    if (!effectiveReply) return;
    const now = Date.now();
    if (now - lastTypingSentRef.current >= 1800) {
      lastTypingSentRef.current = now;
      rt.sendFrame({ type: "typing_start", ticketId });
    }
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    typingStopTimer.current = setTimeout(() => {
      rt.sendFrame({ type: "typing_stop", ticketId });
    }, 3500);
  }

  function insertEmojiAtCursor(emoji: string) {
    const ta = textareaRef.current;
    if (!ta) {
      setDraft((prev) => prev + emoji);
      return;
    }
    const start = ta.selectionStart ?? draft.length;
    const end   = ta.selectionEnd ?? draft.length;
    const next  = draft.slice(0, start) + emoji + draft.slice(end);
    setDraft(next);
    requestAnimationFrame(() => {
      ta.focus();
      const pos = start + emoji.length;
      ta.setSelectionRange(pos, pos);
    });
  }

  async function dispatchMessage(opts: {
    body: string;
    attachmentIds: string[];
    clientMessageId: string;
    optimisticAttachments: SupportMessagePayload["attachments"];
  }) {
    const ownParts      = rt.actorKey.split(":");
    const myType        = (ownParts[0] === "platform_owner"
      ? "platform_owner"
      : ownParts[0] === "customer_user"
        ? "customer_user"
        : "tenant_user") as SupportMessagePayload["senderType"];
    const myUserId      = ownParts.at(-1) ?? null;

    const optimisticMsg: SupportMessagePayload = {
      id: `temp-${opts.clientMessageId}`,
      ticketId,
      senderType: myType,
      senderUserId: myUserId,
      senderName: "You",
      senderRole: null,
      messageType:
        opts.optimisticAttachments.length > 0 && !opts.body.trim()
          ? opts.optimisticAttachments.some((a) => a.isImage)
            ? "image"
            : "file"
          : "text",
      body: opts.body,
      clientMessageId: opts.clientMessageId,
      deliveryState: "sending",
      deliveredAt: null,
      readAt: null,
      createdAt: new Date().toISOString(),
      attachments: opts.optimisticAttachments,
    };

    setMessages((prev) => [...prev, optimisticMsg]);
    requestAnimationFrame(() => scrollToBottom(true));

    try {
      const res = await fetch(`${apiBase}/tickets/${ticketId}/messages`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          body: opts.body,
          attachmentIds: opts.attachmentIds,
          clientMessageId: opts.clientMessageId,
        }),
      });
      const json = (await res.json()) as { message?: SupportMessagePayload; error?: string };
      if (!res.ok || !json.message) {
        setComposerError(json.error || "Failed to send message.");
        setMessages((prev) =>
          prev.map((m) =>
            m.clientMessageId === opts.clientMessageId ? { ...m, deliveryState: "failed" } : m,
          ),
        );
        return;
      }
      mergeIncomingMessage(json.message);
      void rt.refreshUnreadSummary();
    } catch {
      setComposerError("Network error while sending message.");
      setMessages((prev) =>
        prev.map((m) =>
          m.clientMessageId === opts.clientMessageId ? { ...m, deliveryState: "failed" } : m,
        ),
      );
    }
  }

  async function handleComposerSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!effectiveReply) return;
    setComposerError(null);

    if (hasUploadingAttachments) {
      setComposerError("Wait for attachments to finish uploading before sending.");
      return;
    }
    if (attachments.some((a) => a.status === "error")) {
      setComposerError("Remove failed attachment(s) before sending.");
      return;
    }

    const uploadedItems = attachments
      .filter((a) => a.status === "uploaded" && a.uploaded)
      .map((a) => a.uploaded!);

    if (!draft.trim() && uploadedItems.length === 0) return;

    const currentBody     = draft;
    const attachmentIds   = uploadedItems.map((u) => u.id);
    const clientMessageId = crypto.randomUUID();

    setDraft("");
    setAttachments([]);
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    rt.sendFrame({ type: "typing_stop", ticketId });

    await dispatchMessage({
      body: currentBody,
      attachmentIds,
      clientMessageId,
      optimisticAttachments: uploadedItems.map((u) => ({
        id: u.id,
        originalFilename: u.originalFilename,
        mimeType: u.mimeType,
        extension: u.extension,
        sizeBytes: u.sizeBytes,
        isImage: u.isImage,
        width: u.width,
        height: u.height,
      })),
    });
  }

  function handleTextareaKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      // IME safety per modern web guidance (isComposing + Safari keyCode 229).
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  function retryFailedMessage(failed: SupportMessagePayload) {
    if (!failed.clientMessageId) return;
    setMessages((prev) => prev.filter((m) => m.id !== failed.id));
    void dispatchMessage({
      body: failed.body,
      attachmentIds: failed.attachments.map((a) => a.id),
      clientMessageId: failed.clientMessageId,
      optimisticAttachments: failed.attachments,
    });
  }

  const isOwnMessage = useCallback(
    (msg: SupportMessagePayload) => {
      if (msg.senderType === "system" || !msg.senderUserId) return false;
      return rt.actorKey.startsWith(`${msg.senderType}:`) && rt.actorKey.endsWith(`:${msg.senderUserId}`);
    },
    [rt.actorKey],
  );

  const typingText = useMemo(() => {
    if (typingUsers.length === 0) return null;
    if (typingUsers.length === 1) return `${typingUsers[0]!.displayName} is typing...`;
    return `${typingUsers.length} people are typing...`;
  }, [typingUsers]);

  return (
    <Card className="flex h-[min(78dvh,46rem)] min-h-[28rem] flex-col overflow-hidden shadow-xs">
      <CardHeader className="shrink-0 border-b border-border bg-card/60 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-sm font-semibold sm:text-base">Live Conversation</CardTitle>
              <span className="font-mono text-xs text-fg-muted">{ticketNumber}</span>
              <SupportStatusBadge status={status} />
            </div>
            {counterpart ? (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                <span className="font-medium text-fg">{counterpart.displayName}</span>
                <span>({counterpart.subtitle})</span>
                {counterpart.actorKey ? <PresenceIndicator isOnline={counterpartOnline} compact /> : null}
              </div>
            ) : (
              <p className="mt-1 truncate text-xs text-fg-muted">{subject}</p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
                rt.connectionStatus === "connected"
                  ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                  : "bg-amber-500/12 text-amber-700 dark:text-amber-300",
              )}
            >
              {rt.connectionStatus === "connected" ? (
                <Wifi aria-hidden="true" className="size-3" />
              ) : (
                <WifiOff aria-hidden="true" className="size-3" />
              )}
              {rt.connectionStatus === "connected"
                ? "Live"
                : rt.connectionStatus === "reconnecting"
                  ? "Reconnecting..."
                  : "Connecting..."}
            </span>
          </div>
        </div>
      </CardHeader>

      <CardContent className="relative flex min-h-0 flex-1 flex-col p-0">
        {revokedNotice ? (
          <div className="p-3 pb-0">
            <Notice variant="warning" title="Access Updated">
              {revokedNotice}
            </Notice>
          </div>
        ) : null}

        <div
          ref={viewportRef}
          onScroll={handleViewportScroll}
          role="log"
          aria-label={`Messages for ticket ${ticketNumber}`}
          aria-live="polite"
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4"
        >
          {hasMoreOlder ? (
            <div className="flex justify-center pb-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loadingOlder}
                onClick={() => void loadOlderMessages()}
              >
                {loadingOlder ? "Loading older messages..." : "Load earlier messages"}
              </Button>
            </div>
          ) : null}

          {messages.length === 0 ? (
            <div className="m-auto max-w-xs text-center text-xs text-fg-muted">
              Conversation started. Messages and attachments sent here appear immediately in real time.
            </div>
          ) : (
            messages.map((msg) => {
              const showUnreadDivider = initialFirstUnreadMessageId === msg.id;

              if (msg.senderType === "system") {
                return (
                  <div key={msg.id} className="my-1 flex flex-col items-center gap-2">
                    {showUnreadDivider ? (
                      <div className="flex w-full items-center gap-2 text-[11px] font-medium text-primary">
                        <span className="h-px flex-1 bg-primary/30" />
                        <span>Unread messages</span>
                        <span className="h-px flex-1 bg-primary/30" />
                      </div>
                    ) : null}
                    <p className="rounded-full border border-border bg-muted/60 px-3 py-1 text-center text-[11px] text-fg-muted">
                      {msg.body} · {new Date(msg.createdAt).toLocaleString()}
                    </p>
                  </div>
                );
              }

              const mine = isOwnMessage(msg);

              return (
                <div key={msg.id} className="flex flex-col gap-1.5">
                  {showUnreadDivider ? (
                    <div className="my-1 flex w-full items-center gap-2 text-[11px] font-medium text-primary">
                      <span className="h-px flex-1 bg-primary/30" />
                      <span>Unread messages</span>
                      <span className="h-px flex-1 bg-primary/30" />
                    </div>
                  ) : null}

                  <div className={cn("flex flex-col", mine ? "items-end" : "items-start")}>
                    <div
                      className={cn(
                        "mb-1 flex items-center gap-1.5 text-[11px] text-fg-muted",
                        mine ? "flex-row-reverse" : "flex-row",
                      )}
                    >
                      <span className="font-medium text-fg">{mine ? "You" : msg.senderName}</span>
                      {msg.senderRole ? <span>· {msg.senderRole}</span> : null}
                    </div>

                    <div
                      className={cn(
                        "max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm shadow-xs sm:max-w-[75%]",
                        mine
                          ? "rounded-tr-sm bg-primary text-primary-foreground"
                          : "rounded-tl-sm border border-border bg-card text-fg",
                      )}
                    >
                      {msg.body ? (
                        <p className="whitespace-pre-wrap break-words leading-relaxed">{msg.body}</p>
                      ) : null}

                      {msg.attachments.length > 0 ? (
                        <div className={cn("flex flex-col gap-2", msg.body ? "mt-2.5" : "")}>
                          {msg.attachments.map((att) => {
                            const src          = `${apiBase}/attachments/${att.id}`;
                            const downloadHref = `${src}?download=1`;
                            if (att.isImage) {
                              return (
                                <div key={att.id} className="group relative overflow-hidden rounded-lg border border-black/10 dark:border-white/10">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setLightbox({
                                        id: att.id,
                                        filename: att.originalFilename,
                                        src,
                                        downloadHref,
                                      })
                                    }
                                    aria-label={`Preview image ${att.originalFilename}`}
                                    className="block w-full focus-visible:outline-2 focus-visible:outline-ring"
                                  >
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={src}
                                      alt={att.originalFilename}
                                      className="max-h-60 w-auto max-w-full rounded-lg object-contain"
                                    />
                                  </button>
                                </div>
                              );
                            }

                            return (
                              <a
                                key={att.id}
                                href={downloadHref}
                                download={att.originalFilename}
                                className={cn(
                                  "flex items-center gap-2.5 rounded-lg border px-2.5 py-2 text-xs transition-colors",
                                  mine
                                    ? "border-primary-foreground/20 bg-primary-foreground/10 text-primary-foreground hover:bg-primary-foreground/20"
                                    : "border-border bg-muted/40 text-fg hover:bg-muted",
                                )}
                              >
                                <FileText aria-hidden="true" className="size-4 shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <p className="truncate font-medium">{att.originalFilename}</p>
                                  <p className="text-[11px] opacity-80">
                                    {formatAttachmentSize(att.sizeBytes)}
                                  </p>
                                </div>
                                <Download aria-hidden="true" className="size-3.5 shrink-0 opacity-80" />
                              </a>
                            );
                          })}
                        </div>
                      ) : null}

                      <div
                        className={cn(
                          "mt-1.5 flex items-center justify-end gap-1.5 text-[10px]",
                          mine ? "text-primary-foreground/80" : "text-fg-muted",
                        )}
                      >
                        <time dateTime={msg.createdAt}>
                          {new Date(msg.createdAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </time>
                        {mine ? (
                          <DeliveryReceiptIcon
                            state={msg.deliveryState}
                            deliveredAt={msg.deliveredAt}
                            readAt={msg.readAt}
                          />
                        ) : null}
                      </div>
                    </div>

                    {mine && msg.deliveryState === "failed" ? (
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        onClick={() => retryFailedMessage(msg)}
                        className="mt-0.5 h-auto gap-1 p-0 text-xs text-destructive"
                      >
                        <RefreshCw aria-hidden="true" className="size-3" />
                        Retry send
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {unreadBelow > 0 ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-24 flex justify-center">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => scrollToBottom(true)}
              className="pointer-events-auto gap-1.5 rounded-full border border-border shadow-md"
            >
              <ArrowDown aria-hidden="true" className="size-3.5" />
              {unreadBelow} new {unreadBelow === 1 ? "message" : "messages"}
            </Button>
          </div>
        ) : null}

        <div className="h-6 shrink-0 border-t border-border/60 bg-muted/20 px-4 py-1 text-xs text-fg-muted">
          {typingText ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-primary">
              <span aria-hidden="true" className="inline-flex gap-0.5">
                <span className="size-1 animate-bounce rounded-full bg-current [animation-delay:0ms]" />
                <span className="size-1 animate-bounce rounded-full bg-current [animation-delay:150ms]" />
                <span className="size-1 animate-bounce rounded-full bg-current [animation-delay:300ms]" />
              </span>
              {typingText}
            </span>
          ) : null}
        </div>

        {isClosed ? (
          <div className="shrink-0 border-t border-border bg-muted/35 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs sm:text-sm">
                <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-fg-muted" />
                <div>
                  <p className="font-medium text-fg">
                    {status === "settled"
                      ? "This ticket has been marked as Settled."
                      : "This ticket was Rejected and is permanently closed."}
                  </p>
                  <p className="text-xs text-fg-muted">
                    {status === "settled"
                      ? "Further chat replies are locked while the ticket remains settled."
                      : "Rejected tickets remain permanently closed for auditing."}
                  </p>
                </div>
              </div>

              {status === "settled" ? (
                <div className="flex flex-wrap gap-2">
                  {canRequestReopen && onOpenReopenRequest ? (
                    <Button type="button" size="sm" variant="outline" onClick={onOpenReopenRequest} className="gap-1.5">
                      <RotateCcw aria-hidden="true" className="size-3.5" />
                      Request Reopen
                    </Button>
                  ) : null}
                  {canManageStatus && onOpenReopenAdmin ? (
                    <Button type="button" size="sm" onClick={onOpenReopenAdmin} className="gap-1.5">
                      <RotateCcw aria-hidden="true" className="size-3.5" />
                      Reopen Ticket
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : !effectiveReply ? (
          <div className="shrink-0 border-t border-border bg-muted/35 px-4 py-3 text-xs text-fg-muted">
            Read-only view: you do not have permission to send messages in this ticket.
          </div>
        ) : (
          <form onSubmit={handleComposerSubmit} className="shrink-0 border-t border-border bg-card p-3">
            {composerError ? (
              <div className="mb-2">
                <Notice variant="error" onDismiss={() => setComposerError(null)}>
                  {composerError}
                </Notice>
              </div>
            ) : null}

            <AttachmentPreviewStrip
              panel={panel}
              items={attachments}
              onRemove={(item) => void removeItem(item, setAttachments)}
              className="mb-2.5"
            />

            <div className="flex items-end gap-2">
              <EmojiPickerPopover onSelect={insertEmojiAtCursor} />
              <AttachmentPickerButton
                accept={acceptAttr}
                iconOnly
                variant="ghost"
                label="Attach image or document"
                disabled={attachments.length >= attachmentSettings.maxAttachmentsPerMessage}
                onFilesSelected={(files) =>
                  queueFiles(files, attachments, setAttachments, (msg) => setComposerError(msg))
                }
              />

              <label htmlFor={inputId} className="sr-only">
                Write a reply message
              </label>
              <Textarea
                ref={textareaRef}
                id={inputId}
                rows={2}
                maxLength={SUPPORT_MESSAGE_MAX}
                value={draft}
                placeholder="Write a message... (Enter to send, Shift+Enter for new line)"
                onChange={(e) => {
                  setDraft(e.target.value);
                  emitTypingStart();
                }}
                onKeyDown={handleTextareaKeyDown}
                onPaste={(e) => {
                  const files = e.clipboardData?.files;
                  if (files && files.length > 0) {
                    queueFiles(files, attachments, setAttachments, (msg) => setComposerError(msg));
                  }
                }}
                className="min-h-10 max-h-36 flex-1 resize-y text-sm"
              />

              <Button
                type="submit"
                size="icon"
                disabled={
                  hasUploadingAttachments ||
                  (!draft.trim() && attachments.filter((a) => a.status === "uploaded").length === 0)
                }
                aria-label="Send message"
                className="size-10 shrink-0 rounded-md"
              >
                <Send aria-hidden="true" className="size-4" />
              </Button>
            </div>
          </form>
        )}
      </CardContent>

      {/* Accessible native modal dialog for image lightbox preview per Modern Web Guidance */}
      <dialog
        ref={lightboxRef}
        id={dialogId}
        aria-labelledby={`${dialogId}-title`}
        onCancel={(e) => {
          e.preventDefault();
          setLightbox(null);
        }}
        onClick={(e) => {
          const dlg = lightboxRef.current;
          if (!dlg) return;
          const r = dlg.getBoundingClientRect();
          const outside =
            e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
          if (outside) setLightbox(null);
        }}
        className="m-auto max-h-[90dvh] max-w-[92vw] rounded-xl border border-border bg-background p-4 text-fg shadow-xl backdrop:bg-black/75"
      >
        {lightbox ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-4 border-b border-border pb-2">
              <h2 id={`${dialogId}-title`} className="truncate text-sm font-semibold">
                {lightbox.filename}
              </h2>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="sm" asChild className="gap-1.5">
                  <a href={lightbox.downloadHref} download={lightbox.filename}>
                    <Download aria-hidden="true" className="size-3.5" />
                    Download
                  </a>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Close preview"
                  onClick={() => setLightbox(null)}
                >
                  <X aria-hidden="true" className="size-4" />
                </Button>
              </div>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={lightbox.src}
              alt={lightbox.filename}
              className="max-h-[75dvh] max-w-full rounded-lg object-contain"
            />
          </div>
        ) : null}
      </dialog>
    </Card>
  );
}
