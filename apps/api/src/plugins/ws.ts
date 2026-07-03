import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { Redis } from "ioredis";
import { z } from "zod";
import { wsChannelForProject } from "@scheduler/contracts";
import { requireProjectRole } from "../lib/access.js";
import { ACCESS_COOKIE } from "../lib/tokens.js";

const COALESCE_WINDOW_MS = 250;
const HEARTBEAT_INTERVAL_MS = 30_000;
const WS_OPEN = 1;
const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_FORBIDDEN = 4403;

/** Minimal structural view of a `ws` socket (ws ships no bundled types). */
interface WsSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  ping(): void;
  on(event: "pong" | "close" | "error", listener: () => void): void;
}

interface CoalesceState {
  lastSentAt: number;
  pending?: string;
  timer?: NodeJS.Timeout;
}

/**
 * Dashboard event fan-out: one shared Redis subscriber for the whole app,
 * lazily subscribed per project channel (refcounted by connected sockets).
 * `job.changed` bursts for the same job are coalesced to one message per
 * 250ms window (trailing send), so hot jobs can't flood the browser.
 */
export async function wsPlugin(app: FastifyInstance) {
  const subscriber = new Redis(app.config.REDIS_URL, { maxRetriesPerRequest: 2 });
  const socketsByProject = new Map<string, Set<WsSocket>>();
  const coalesce = new Map<string, CoalesceState>();
  const isAlive = new WeakMap<WsSocket, boolean>();

  function deliver(projectId: string, raw: string) {
    const sockets = socketsByProject.get(projectId);
    if (!sockets) return;
    for (const socket of sockets) {
      if (socket.readyState === WS_OPEN) socket.send(raw);
    }
  }

  function fanOut(projectId: string, raw: string) {
    let jobId: string | null = null;
    try {
      const event: unknown = JSON.parse(raw);
      if (
        typeof event === "object" &&
        event !== null &&
        (event as { type?: string }).type === "job.changed"
      ) {
        jobId = (event as { jobId?: string }).jobId ?? null;
      }
    } catch {
      return; // malformed payload — drop
    }
    if (!jobId) {
      deliver(projectId, raw);
      return;
    }

    const key = `${projectId}:${jobId}`;
    const now = Date.now();
    const state = coalesce.get(key);
    if (!state || now - state.lastSentAt >= COALESCE_WINDOW_MS) {
      if (state?.timer) clearTimeout(state.timer);
      coalesce.set(key, { lastSentAt: now });
      deliver(projectId, raw);
      return;
    }
    // Inside the window: remember the latest event, send trailing edge once.
    state.pending = raw;
    state.timer ??= setTimeout(
      () => {
        const s = coalesce.get(key);
        coalesce.set(key, { lastSentAt: Date.now() });
        if (s?.pending) deliver(projectId, s.pending);
      },
      COALESCE_WINDOW_MS - (now - state.lastSentAt),
    );
  }

  subscriber.on("message", (channel: string, raw: string) => {
    const projectId = channel.slice(channel.lastIndexOf(":") + 1);
    fanOut(projectId, raw);
  });

  async function addSocket(projectId: string, socket: WsSocket) {
    let sockets = socketsByProject.get(projectId);
    if (!sockets) {
      sockets = new Set();
      socketsByProject.set(projectId, sockets);
      await subscriber.subscribe(wsChannelForProject(projectId));
    }
    sockets.add(socket);
  }

  function removeSocket(projectId: string, socket: WsSocket) {
    const sockets = socketsByProject.get(projectId);
    if (!sockets) return;
    sockets.delete(socket);
    if (sockets.size === 0) {
      socketsByProject.delete(projectId);
      subscriber.unsubscribe(wsChannelForProject(projectId)).catch(() => undefined);
    }
  }

  const heartbeat = setInterval(() => {
    for (const sockets of socketsByProject.values()) {
      for (const socket of sockets) {
        if (isAlive.get(socket) === false) {
          socket.terminate();
          continue;
        }
        isAlive.set(socket, false);
        socket.ping();
      }
    }
    // Prune stale coalescing state (no pending timer, window long past).
    const cutoff = Date.now() - COALESCE_WINDOW_MS * 4;
    for (const [key, state] of coalesce) {
      if (!state.timer && state.lastSentAt < cutoff) coalesce.delete(key);
    }
  }, HEARTBEAT_INTERVAL_MS);

  app.addHook("onClose", async () => {
    clearInterval(heartbeat);
    for (const state of coalesce.values()) {
      if (state.timer) clearTimeout(state.timer);
    }
    await subscriber.quit().catch(() => undefined);
  });

  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get(
    "/api/v1/ws",
    {
      websocket: true,
      schema: { querystring: z.object({ projectId: z.uuid() }), tags: ["ws"] },
    },
    (connection, req) => {
      const socket = connection as unknown as WsSocket;
      const { projectId } = req.query;

      void (async () => {
        const token = req.cookies[ACCESS_COOKIE];
        const userId = token ? await app.tokens.verify(token, "access") : null;
        if (!userId) {
          socket.close(CLOSE_UNAUTHORIZED, "Authentication required");
          return;
        }
        try {
          await requireProjectRole(app.db, userId, projectId, "member");
        } catch {
          socket.close(CLOSE_FORBIDDEN, "Not a member of this project");
          return;
        }

        isAlive.set(socket, true);
        socket.on("pong", () => isAlive.set(socket, true));
        socket.on("close", () => removeSocket(projectId, socket));
        socket.on("error", () => socket.terminate());
        await addSocket(projectId, socket);
      })().catch(() => socket.terminate());
    },
  );
}
