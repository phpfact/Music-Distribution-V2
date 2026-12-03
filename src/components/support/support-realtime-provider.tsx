"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Badge } from "@/components/ui/badge";
import type { SupportPanel, SupportRealtimeEvent } from "@/lib/support/realtime";

export type WsConnectionStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

export type InboxMessagePingEvent = {
  type: "InboxMessagePing";
  ticketId: string;
  messageId: string;
  senderActorKey: string;
  senderDisplayName: string;
  deliveryState: string;
  createdAt: string;
};

export type SupportWsIncomingEvent =
  | SupportRealtimeEvent
  | InboxMessagePingEvent
  | { type: "authenticated"; actorKey: string; serverTime: string }
  | { type: "subscribed"; ticketId: string }
  | { type: "unsubscribed"; ticketId: string }
  | { type: "inbox_subscribed" }
  | { type: "pong"; ts: number }
  | { type: "error"; code: string; message: string; ticketId?: string };

export type UnreadSummary = {
  totalUnreadMessages: number;
  unreadConversations: number;
};

type EventListener = (event: SupportWsIncomingEvent) => void;

type SupportRealtimeContextValue = {
  panel: SupportPanel;
  actorKey: string;
  connectionStatus: WsConnectionStatus;
  unreadSummary: UnreadSummary;
  presenceMap: Record<string, boolean>;
  sendFrame: (frame: Record<string, unknown>) => boolean;
  subscribeTicketRoom: (ticketId: string, listener: EventListener) => () => void;
  subscribeGlobalEvents: (listener: EventListener) => () => void;
  refreshUnreadSummary: () => Promise<void>;
  seedPresence: (entries: Record<string, boolean>) => void;
};

const SupportRealtimeContext = createContext<SupportRealtimeContextValue | null>(null);

const BACKOFF_STEPS_MS = [1000, 2000, 4000, 8000, 15000] as const;

/**
 * Description: Panel-wide WebSocket real-time support client provider.
 * Input: Panel identifier (`platform` | `tenant` | `customer`), caller `actorKey`, initial unread summary, children.
 * Output: React context managing WS auth token minting, auto-reconnect, presence heartbeats, global delivery acks, and unread count sync.
 * Use case: Mounted in Platform Console, Tenant Workspace, and Customer Portal layouts.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function SupportRealtimeProvider({
  panel,
  actorKey,
  initialUnreadSummary = { totalUnreadMessages: 0, unreadConversations: 0 },
  children,
}: {
  panel: SupportPanel;
  actorKey: string;
  initialUnreadSummary?: UnreadSummary;
  children: ReactNode;
}) {
  const [connectionStatus, setConnectionStatus] = useState<WsConnectionStatus>("connecting");
  const [unreadSummary, setUnreadSummary]       = useState<UnreadSummary>(initialUnreadSummary);
  const [presenceMap, setPresenceMap]           = useState<Record<string, boolean>>({});

  const wsRef               = useRef<WebSocket | null>(null);
  const authenticatedRef    = useRef(false);
  const unmountedRef        = useRef(false);
  const attemptRef          = useRef(0);
  const reconnectTimerRef   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatTimerRef   = useRef<ReturnType<typeof setInterval> | null>(null);
  const unreadDebounceRef   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ticketListenersRef  = useRef<Map<string, Set<EventListener>>>(new Map());
  const globalListenersRef  = useRef<Set<EventListener>>(new Set());

  const apiBase = `/${panel}/api/support`;

  const sendFrame = useCallback((frame: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }, []);

  const refreshUnreadSummary = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch(`${apiBase}/unread`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as UnreadSummary;
      if (typeof data.totalUnreadMessages === "number" && typeof data.unreadConversations === "number") {
        setUnreadSummary({
          totalUnreadMessages: data.totalUnreadMessages,
          unreadConversations: data.unreadConversations,
        });
      }
    } catch {
      // Non-fatal network jitter
    }
  }, [apiBase]);

  const scheduleUnreadRefresh = useCallback(() => {
    if (unreadDebounceRef.current) clearTimeout(unreadDebounceRef.current);
    unreadDebounceRef.current = setTimeout(() => {
      void refreshUnreadSummary();
    }, 220);
  }, [refreshUnreadSummary]);

  const handleIncomingEvent = useEffectEvent((event: SupportWsIncomingEvent) => {
    if (event.type === "authenticated") {
      authenticatedRef.current = true;
      attemptRef.current       = 0;
      setConnectionStatus("connected");
      sendFrame({ type: "subscribe_inbox" });
      for (const ticketId of ticketListenersRef.current.keys()) {
        sendFrame({ type: "subscribe", ticketId });
      }
    } else if (event.type === "UserOnline") {
      setPresenceMap((prev) => (prev[event.actorKey] === true ? prev : { ...prev, [event.actorKey]: true }));
    } else if (event.type === "UserOffline") {
      setPresenceMap((prev) => (prev[event.actorKey] === false ? prev : { ...prev, [event.actorKey]: false }));
    } else if (event.type === "UnreadCountUpdated") {
      scheduleUnreadRefresh();
    } else if (event.type === "InboxMessagePing") {
      if (event.senderActorKey !== actorKey && event.senderActorKey !== "system") {
        sendFrame({
          type: "ack_delivered",
          ticketId: event.ticketId,
          messageIds: [event.messageId],
        });
      }
      scheduleUnreadRefresh();
    } else if (event.type === "MessageSent") {
      const msg              = event.message;
      const senderMatchSame  = msg.senderType !== "system" && msg.senderUserId === actorKey.split(":").at(-1);
      const isSelf           =
        msg.senderType !== "system" &&
        actorKey.startsWith(`${msg.senderType}:`) &&
        senderMatchSame;
      if (!isSelf && msg.senderType !== "system") {
        sendFrame({
          type: "ack_delivered",
          ticketId: event.ticketId,
          messageIds: [msg.id],
        });
      }
      scheduleUnreadRefresh();
    }

    if ("ticketId" in event && typeof event.ticketId === "string") {
      const listeners = ticketListenersRef.current.get(event.ticketId);
      if (listeners) {
        for (const cb of listeners) cb(event);
      }
    }
    for (const cb of globalListenersRef.current) cb(event);
  });

  useEffect(() => {
    unmountedRef.current = false;

    const clearTimers = () => {
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (heartbeatTimerRef.current) {
        clearInterval(heartbeatTimerRef.current);
        heartbeatTimerRef.current = null;
      }
    };

    const connect = async () => {
      if (unmountedRef.current) return;
      clearTimers();
      authenticatedRef.current = false;

      let token = "";
      try {
        const res = await fetch(`${apiBase}/ws-token`, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as { token: string };
        token = json.token;
      } catch {
        if (unmountedRef.current) return;
        setConnectionStatus("reconnecting");
        const delay = BACKOFF_STEPS_MS[Math.min(attemptRef.current, BACKOFF_STEPS_MS.length - 1)]!;
        attemptRef.current += 1;
        reconnectTimerRef.current = setTimeout(() => void connect(), delay + Math.floor(Math.random() * 400));
        return;
      }

      if (unmountedRef.current) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws    = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.addEventListener("open", () => {
        if (unmountedRef.current) {
          ws.close();
          return;
        }
        sendFrame({ type: "auth", token });
        heartbeatTimerRef.current = setInterval(() => {
          sendFrame({ type: "ping", ts: Date.now() });
        }, 20_000);
      });

      ws.addEventListener("message", (msgEvent) => {
        try {
          const parsed = JSON.parse(String(msgEvent.data)) as SupportWsIncomingEvent;
          handleIncomingEvent(parsed);
        } catch {
          // Ignore invalid JSON frames
        }
      });

      ws.addEventListener("close", () => {
        authenticatedRef.current = false;
        if (wsRef.current === ws) wsRef.current = null;
        if (heartbeatTimerRef.current) {
          clearInterval(heartbeatTimerRef.current);
          heartbeatTimerRef.current = null;
        }
        if (unmountedRef.current) {
          setConnectionStatus("disconnected");
          return;
        }
        setConnectionStatus("reconnecting");
        const delay = BACKOFF_STEPS_MS[Math.min(attemptRef.current, BACKOFF_STEPS_MS.length - 1)]!;
        attemptRef.current += 1;
        reconnectTimerRef.current = setTimeout(() => void connect(), delay + Math.floor(Math.random() * 400));
      });
    };

    void connect();

    return () => {
      unmountedRef.current = true;
      clearTimers();
      if (unreadDebounceRef.current) clearTimeout(unreadDebounceRef.current);
      const active = wsRef.current;
      wsRef.current = null;
      if (active && (active.readyState === WebSocket.OPEN || active.readyState === WebSocket.CONNECTING)) {
        active.close(1000, "Unmount");
      }
    };
  }, [apiBase, sendFrame]);

  const subscribeTicketRoom = useCallback(
    (ticketId: string, listener: EventListener) => {
      let bucket = ticketListenersRef.current.get(ticketId);
      const isFirst = !bucket;
      if (!bucket) {
        bucket = new Set();
        ticketListenersRef.current.set(ticketId, bucket);
      }
      bucket.add(listener);

      if (isFirst && authenticatedRef.current) {
        sendFrame({ type: "subscribe", ticketId });
      }

      return () => {
        const current = ticketListenersRef.current.get(ticketId);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) {
          ticketListenersRef.current.delete(ticketId);
          if (authenticatedRef.current) {
            sendFrame({ type: "unsubscribe", ticketId });
          }
        }
      };
    },
    [sendFrame],
  );

  const subscribeGlobalEvents = useCallback((listener: EventListener) => {
    globalListenersRef.current.add(listener);
    return () => {
      globalListenersRef.current.delete(listener);
    };
  }, []);

  const seedPresence = useCallback((entries: Record<string, boolean>) => {
    setPresenceMap((prev) => {
      let changed = false;
      for (const [key, val] of Object.entries(entries)) {
        if (prev[key] !== val) {
          changed = true;
          break;
        }
      }
      return changed ? { ...prev, ...entries } : prev;
    });
  }, []);

  const value = useMemo<SupportRealtimeContextValue>(
    () => ({
      panel,
      actorKey,
      connectionStatus,
      unreadSummary,
      presenceMap,
      sendFrame,
      subscribeTicketRoom,
      subscribeGlobalEvents,
      refreshUnreadSummary,
      seedPresence,
    }),
    [
      panel,
      actorKey,
      connectionStatus,
      unreadSummary,
      presenceMap,
      sendFrame,
      subscribeTicketRoom,
      subscribeGlobalEvents,
      refreshUnreadSummary,
      seedPresence,
    ],
  );

  return <SupportRealtimeContext.Provider value={value}>{children}</SupportRealtimeContext.Provider>;
}

/**
 * Access the SupportRealtimeContext inside any panel protected by SupportRealtimeProvider.
 */
export function useSupportRealtime(): SupportRealtimeContextValue {
  const ctx = useContext(SupportRealtimeContext);
  if (!ctx) {
    throw new Error("useSupportRealtime must be used inside SupportRealtimeProvider");
  }
  return ctx;
}

/**
 * Safely read SupportRealtimeContext if mounted, returning null otherwise (e.g. unit test harnesses).
 */
export function useOptionalSupportRealtime(): SupportRealtimeContextValue | null {
  return useContext(SupportRealtimeContext);
}

/**
 * Description: Live sidebar/navigation badge showing unread support message count.
 * Input: None (reads SupportRealtimeContext cleanly if mounted).
 * Output: Compact primary Badge showing unread count or null when 0.
 * Use case: Sidebar Support link across Platform, Tenant, and Customer panels.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function SupportSidebarUnreadBadge() {
  const rt    = useOptionalSupportRealtime();
  const count = rt?.unreadSummary.totalUnreadMessages ?? 0;
  if (count <= 0) return null;

  return (
    <Badge
      variant="default"
      aria-label={`${count} unread support messages`}
      className="ml-auto h-5 min-w-5 justify-center rounded-full px-1.5 text-[10px] font-semibold tabular-nums"
    >
      {count > 99 ? "99+" : count}
    </Badge>
  );
}
