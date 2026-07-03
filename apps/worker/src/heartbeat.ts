import { and, eq, inArray, sql } from "drizzle-orm";
import { schema } from "@scheduler/db";
import { projectIdsForWorker, publishEvent } from "@scheduler/core";
import {
  HEARTBEAT_INTERVAL_MS,
  LEASE_EXTENSION_MS,
  type WorkerContext,
} from "./context.js";

const { jobs, workers, workerHeartbeats } = schema;

/** One heartbeat: refresh liveness, extend own leases, record telemetry. */
export async function heartbeatOnce(ctx: WorkerContext): Promise<void> {
  await ctx.db
    .update(workers)
    .set({ lastHeartbeatAt: sql`now()` })
    .where(eq(workers.id, ctx.workerId));

  await ctx.db
    .update(jobs)
    .set({
      leaseExpiresAt: sql`now() + make_interval(secs => ${LEASE_EXTENSION_MS / 1000})`,
    })
    .where(
      and(eq(jobs.lockedBy, ctx.workerId), inArray(jobs.status, ["claimed", "running"])),
    );

  await ctx.db.insert(workerHeartbeats).values({
    workerId: ctx.workerId,
    runningJobs: ctx.inFlight.size,
    metrics: { rssBytes: process.memoryUsage().rss },
  });

  const status = ctx.isShuttingDown ? ("draining" as const) : ("online" as const);
  for (const projectId of await projectIdsForWorker(ctx.db, ctx.subscribedQueueIds)) {
    publishEvent(ctx.redis, projectId, {
      type: "worker.changed",
      workerId: ctx.workerId,
      status,
    });
  }
}

export function startHeartbeat(ctx: WorkerContext): NodeJS.Timeout {
  return setInterval(() => {
    heartbeatOnce(ctx).catch((err: unknown) => {
      console.error("[worker] heartbeat failed:", err);
    });
  }, HEARTBEAT_INTERVAL_MS);
}
