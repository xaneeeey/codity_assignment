import { eq, sql } from "drizzle-orm";
import { schema } from "@scheduler/db";
import { projectIdsForWorker, publishEvent } from "@scheduler/core";
import type { WorkerStatus } from "@scheduler/contracts";
import { POST_ABORT_WAIT_MS, type WorkerContext } from "./context.js";

const { workers } = schema;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function setWorkerStatus(ctx: WorkerContext, status: WorkerStatus): Promise<void> {
  await ctx.db
    .update(workers)
    .set({
      status,
      ...(status === "offline" && { stoppedAt: sql`now()` }),
    })
    .where(eq(workers.id, ctx.workerId));
  for (const projectId of await projectIdsForWorker(ctx.db, ctx.subscribedQueueIds)) {
    publishEvent(ctx.redis, projectId, {
      type: "worker.changed",
      workerId: ctx.workerId,
      status,
    });
  }
}

async function awaitInFlight(ctx: WorkerContext, timeoutMs: number): Promise<void> {
  const pending = [...ctx.inFlight.values()].map((entry) => entry.done);
  if (pending.length === 0) return;
  await Promise.race([Promise.allSettled(pending), sleep(timeoutMs)]);
}

/**
 * Graceful drain:
 *  1. status → draining (poll loop stops claiming),
 *  2. wait up to SHUTDOWN_GRACE_MS for in-flight jobs,
 *  3. abort survivors — executeClaimed releases them back to `queued`
 *     with the attempt refunded,
 *  4. status → offline, close connections.
 */
export async function drainAndShutdown(
  ctx: WorkerContext,
  stopExtras: () => Promise<void>,
): Promise<void> {
  if (ctx.isShuttingDown) return;
  ctx.isShuttingDown = true;
  console.log("[worker] shutdown requested — draining");

  try {
    await setWorkerStatus(ctx, "draining");
    await awaitInFlight(ctx, ctx.config.SHUTDOWN_GRACE_MS);

    for (const entry of ctx.inFlight.values()) {
      entry.abort.abort(new Error("worker shutdown"));
    }
    await awaitInFlight(ctx, POST_ABORT_WAIT_MS);

    await stopExtras();
    await setWorkerStatus(ctx, "offline");
  } catch (err) {
    console.error("[worker] error during shutdown:", err);
  } finally {
    ctx.subRedis.disconnect();
    ctx.redis.disconnect();
    await ctx.dbClient.end().catch(() => undefined);
  }
  console.log("[worker] shutdown complete");
}
