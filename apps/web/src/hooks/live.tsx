import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { WsEvent } from "@scheduler/contracts";
import { keys } from "../lib/queryKeys";

/** Polling cadence: relaxed while the socket is open, tight when it is not. */
const POLL_WS_OPEN_MS = 30_000;
const POLL_WS_CLOSED_MS = 5_000;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

interface LiveState {
  isConnected: boolean;
  pollInterval: number;
  lastTick: Extract<WsEvent, { type: "stats.tick" }> | null;
}

const LiveContext = createContext<LiveState>({
  isConnected: false,
  pollInterval: POLL_WS_CLOSED_MS,
  lastTick: null,
});

const parseEvent = (raw: unknown): WsEvent | null => {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as { type?: unknown };
    return typeof parsed.type === "string" ? (parsed as WsEvent) : null;
  } catch {
    return null;
  }
};

/**
 * Opens /api/v1/ws?projectId=… and translates WsEvents into query
 * invalidations. Auto-reconnects with exponential backoff.
 */
export function LiveProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [isConnected, setIsConnected] = useState(false);
  const [lastTick, setLastTick] = useState<Extract<WsEvent, { type: "stats.tick" }> | null>(null);
  const attemptRef = useRef(0);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let reconnectTimer: number | undefined;
    let isDisposed = false;

    const handleEvent = (event: WsEvent): void => {
      const invalidate = (key: readonly unknown[]) =>
        void queryClient.invalidateQueries({ queryKey: key });
      switch (event.type) {
        case "job.changed":
          invalidate(keys.jobsRoot(projectId));
          invalidate(keys.job(event.jobId));
          invalidate(keys.statsOverview(projectId));
          invalidate(keys.queueStats(event.queueId));
          break;
        case "queue.changed":
          invalidate(keys.queues(projectId));
          invalidate(keys.queue(event.queueId));
          invalidate(keys.queueStats(event.queueId));
          break;
        case "worker.changed":
          invalidate(keys.workers(projectId));
          invalidate(keys.worker(event.workerId));
          break;
        case "dlq.added":
          invalidate(keys.dlq(projectId));
          invalidate(keys.statsOverview(projectId));
          break;
        case "stats.tick":
          setLastTick(event);
          break;
      }
    };

    const connect = (): void => {
      if (isDisposed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(
        `${proto}//${window.location.host}/api/v1/ws?projectId=${encodeURIComponent(projectId)}`,
      );
      socket.onopen = () => {
        attemptRef.current = 0;
        setIsConnected(true);
      };
      socket.onmessage = (msg) => {
        const event = parseEvent(msg.data);
        if (event) handleEvent(event);
      };
      socket.onclose = () => {
        setIsConnected(false);
        if (isDisposed) return;
        const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attemptRef.current);
        attemptRef.current += 1;
        reconnectTimer = window.setTimeout(connect, delay);
      };
      socket.onerror = () => socket?.close();
    };

    connect();
    return () => {
      isDisposed = true;
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, [projectId, queryClient]);

  const value = useMemo<LiveState>(
    () => ({
      isConnected,
      pollInterval: isConnected ? POLL_WS_OPEN_MS : POLL_WS_CLOSED_MS,
      lastTick,
    }),
    [isConnected, lastTick],
  );

  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export function useLive(): LiveState {
  return useContext(LiveContext);
}
