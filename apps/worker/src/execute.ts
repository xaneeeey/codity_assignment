import { and, eq } from "drizzle-orm";
import { schema } from "@scheduler/db";
import {
  completeJob,
  createBufferedLogger,
  failJob,
  handlers,
  isCoreError,
  jobChangedEvent,
  publishEvent,
  releaseJob,
  serializeError,
  type ClaimedJob,
  type Job,
  type Queue,
  type RetryPolicy,
} from "@scheduler/core";
import type { WorkerContext } from "./context.js";

const { jobs } = schema;

/**
 * Runs one claimed job to completion: claimed → running, handler execution
 * under an AbortController (timeout = queue.jobTimeoutMs), then
 * completeJob / failJob / releaseJob depending on the outcome.
 */
export async function executeClaimed(
  ctx: WorkerContext,
  claimed: ClaimedJob,
  queue: Queue,
  policy: RetryPolicy,
  abort: AbortController,
): Promise<void> {
  const { job, execution } = claimed;

  const running = await markRunning(ctx, job);
  if (!running) return; // lost to the lease reaper before we could start

  publishEvent(ctx.redis, queue.projectId, jobChangedEvent(running));

  const { logger, drain } = createBufferedLogger();
  const handler = handlers.get(job.type);
  if (!handler) {
    await settleFailure(ctx, {
      job: running,
      executionId: execution.id,
      error: {
        name: "UnknownHandler",
        message: `No handler registered for job type "${job.type}"`,
      },
      kind: "failed",
      policy,
      logs: drain(),
    });
    return;
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort(new Error(`Job timed out after ${queue.jobTimeoutMs}ms`));
  }, queue.jobTimeoutMs);

  try {
    const result = await handler({
      payload: running.payload as Record<string, unknown>,
      jobId: running.id,
      attempt: running.attempts,
      logger,
      signal: abort.signal,
    });
    await settleSuccess(ctx, running, execution.id, result, drain());
  } catch (err) {
    if (ctx.isShuttingDown && !timedOut) {
      await settleRelease(ctx, running, execution.id);
    } else {
      await settleFailure(ctx, {
        job: running,
        executionId: execution.id,
        error: serializeError(err),
        kind: timedOut ? ("timed_out" as const) : ("failed" as const),
        policy,
        logs: drain(),
      });
    }
  } finally {
    clearTimeout(timer);
  }
}

async function markRunning(ctx: WorkerContext, job: Job): Promise<Job | null> {
  const [running] = await ctx.db
    .update(jobs)
    .set({ status: "running" })
    .where(and(eq(jobs.id, job.id), eq(jobs.status, "claimed")))
    .returning();
  return running ?? null;
}

async function settleSuccess(
  ctx: WorkerContext,
  job: Job,
  executionId: string,
  result: unknown,
  logs: Parameters<typeof completeJob>[2]["logs"],
): Promise<void> {
  try {
    await completeJob(ctx.db, ctx.redis, {
      job,
      executionId,
      result,
      ...(logs !== undefined && { logs }),
    });
  } catch (err) {
    warnIfConflict("complete", job.id, err);
  }
}

async function settleFailure(
  ctx: WorkerContext,
  args: Parameters<typeof failJob>[2],
): Promise<void> {
  try {
    await failJob(ctx.db, ctx.redis, args);
  } catch (err) {
    warnIfConflict("fail", args.job.id, err);
  }
}

async function settleRelease(
  ctx: WorkerContext,
  job: Job,
  executionId: string,
): Promise<void> {
  try {
    await releaseJob(ctx.db, ctx.redis, {
      job,
      executionId,
      reason: "worker shutdown",
    });
  } catch (err) {
    warnIfConflict("release", job.id, err);
  }
}

function warnIfConflict(action: string, jobId: string, err: unknown): void {
  if (isCoreError(err) && err.code === "CONFLICT") {
    console.warn(`[worker] ${action} skipped — job ${jobId} no longer held by us`);
    return;
  }
  console.error(`[worker] failed to ${action} job ${jobId}:`, err);
}
