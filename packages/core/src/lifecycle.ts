import { and, eq, inArray, sql } from "drizzle-orm";
import { schema, type Db } from "@scheduler/db";
import type { Redis } from "ioredis";
import type { WsEvent } from "@scheduler/contracts";
import { CoreError } from "./errors.js";
import { decideRetry, type RetryPolicyLike } from "./retry.js";
import {
  cancelDependents,
  closeExecution,
  getProjectIdForQueue,
  insertJobLogs,
  promoteDependents,
} from "./deps.js";
import { publishEvent, publishWake } from "./events.js";
import type { DeadLetterJob, Job, JobLogRow, Tx } from "./types.js";

const { jobs, deadLetterJobs } = schema;

/** Statuses a worker-held job can be in while its outcome is recorded. */
const ACTIVE_STATUSES = ["claimed", "running"] as const;

export type FailureKind = "failed" | "timed_out" | "lost";

export function jobChangedEvent(job: Job): WsEvent {
  return {
    type: "job.changed",
    jobId: job.id,
    queueId: job.queueId,
    status: job.status,
    attempt: job.attempts,
  };
}

export interface CompleteJobArgs {
  job: Job;
  executionId: string;
  result: unknown;
  logs?: JobLogRow[];
}

/**
 * Marks a job completed in one transaction: job row terminalized, execution
 * closed as `succeeded`, buffered logs flushed, and `waiting_deps` dependents
 * with no remaining dependencies promoted to `queued`.
 */
export async function completeJob(
  db: Db,
  redis: Redis,
  args: CompleteJobArgs,
): Promise<Job> {
  const { job, executionId, result, logs = [] } = args;

  const outcome = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(jobs)
      .set({
        status: "completed",
        completedAt: sql`now()`,
        result: result ?? null,
        lockedBy: null,
        leaseExpiresAt: null,
      })
      .where(and(eq(jobs.id, job.id), inArray(jobs.status, [...ACTIVE_STATUSES])))
      .returning();
    if (!updated) {
      throw new CoreError("CONFLICT", `Job ${job.id} is no longer claimed/running`);
    }
    await closeExecution(tx, executionId, "succeeded", { result });
    await insertJobLogs(tx, executionId, logs);
    const promoted = await promoteDependents(tx, job.id);
    const projectId = await getProjectIdForQueue(tx, job.queueId);
    return { updated, promoted, projectId };
  });

  publishEvent(redis, outcome.projectId, jobChangedEvent(outcome.updated));
  const wokenQueues = new Set<string>();
  for (const dependent of outcome.promoted) {
    publishEvent(redis, outcome.projectId, jobChangedEvent(dependent));
    wokenQueues.add(dependent.queueId);
  }
  for (const queueId of wokenQueues) publishWake(redis, queueId);
  return outcome.updated;
}

export interface FailJobArgs {
  job: Job;
  executionId: string;
  error: Record<string, unknown>;
  kind: FailureKind;
  policy: RetryPolicyLike;
  logs?: JobLogRow[];
}

interface FailOutcome {
  updated: Job;
  dlqRow: DeadLetterJob | null;
  cancelled: Job[];
}

/**
 * Records a failed attempt inside an EXISTING transaction (shared by the
 * worker failure path and the scheduler's lease reaper).
 */
export async function failJobInTx(tx: Tx, args: FailJobArgs): Promise<FailOutcome> {
  const { job, executionId, error, kind, policy, logs = [] } = args;

  await closeExecution(tx, executionId, kind, { error });
  await insertJobLogs(tx, executionId, logs);

  const decision = decideRetry({
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    policy,
  });

  if (decision.action === "retry") {
    const [updated] = await tx
      .update(jobs)
      .set({
        status: "scheduled",
        runAt: decision.runAt,
        lockedBy: null,
        leaseExpiresAt: null,
        lastError: error,
      })
      .where(and(eq(jobs.id, job.id), inArray(jobs.status, [...ACTIVE_STATUSES])))
      .returning();
    if (!updated) {
      throw new CoreError("CONFLICT", `Job ${job.id} is no longer claimed/running`);
    }
    return { updated, dlqRow: null, cancelled: [] };
  }

  const [updated] = await tx
    .update(jobs)
    .set({
      status: "dead_letter",
      lockedBy: null,
      leaseExpiresAt: null,
      lastError: error,
    })
    .where(and(eq(jobs.id, job.id), inArray(jobs.status, [...ACTIVE_STATUSES])))
    .returning();
  if (!updated) {
    throw new CoreError("CONFLICT", `Job ${job.id} is no longer claimed/running`);
  }
  const [dlqRow] = await tx
    .insert(deadLetterJobs)
    .values({
      jobId: updated.id,
      queueId: updated.queueId,
      payload: updated.payload,
      error,
      attempts: updated.attempts,
    })
    .returning();
  const cancelled = await cancelDependents(tx, updated.id);
  return { updated, dlqRow: dlqRow ?? null, cancelled };
}

/**
 * Worker-facing failure entry point: runs `failJobInTx` in a fresh
 * transaction and publishes the resulting events.
 */
export async function failJob(db: Db, redis: Redis, args: FailJobArgs): Promise<Job> {
  const { outcome, projectId } = await db.transaction(async (tx) => ({
    outcome: await failJobInTx(tx, args),
    projectId: await getProjectIdForQueue(tx, args.job.queueId),
  }));
  publishFailureEvents(redis, projectId, outcome);
  return outcome.updated;
}

export function publishFailureEvents(
  redis: Redis,
  projectId: string,
  outcome: FailOutcome,
): void {
  publishEvent(redis, projectId, jobChangedEvent(outcome.updated));
  if (outcome.dlqRow) {
    publishEvent(redis, projectId, {
      type: "dlq.added",
      dlqId: outcome.dlqRow.id,
      jobId: outcome.dlqRow.jobId,
      queueId: outcome.dlqRow.queueId,
    });
  }
  for (const job of outcome.cancelled) {
    publishEvent(redis, projectId, jobChangedEvent(job));
  }
}

export interface ReleaseJobArgs {
  job: Job;
  executionId: string;
  reason: string;
}

/**
 * Releases a claim during graceful shutdown: the interrupted execution is
 * recorded as failed, but the job is requeued with the attempt refunded so
 * a shutdown never counts against the retry budget.
 */
export async function releaseJob(
  db: Db,
  redis: Redis,
  args: ReleaseJobArgs,
): Promise<Job> {
  const { job, executionId, reason } = args;
  const { updated, projectId } = await db.transaction(async (tx) => {
    await closeExecution(tx, executionId, "failed", {
      error: { name: "WorkerShutdown", message: reason },
    });
    const [released] = await tx
      .update(jobs)
      .set({
        status: "queued",
        attempts: sql`GREATEST(0, ${jobs.attempts} - 1)`,
        lockedBy: null,
        leaseExpiresAt: null,
      })
      .where(and(eq(jobs.id, job.id), inArray(jobs.status, [...ACTIVE_STATUSES])))
      .returning();
    if (!released) {
      throw new CoreError("CONFLICT", `Job ${job.id} is no longer claimed/running`);
    }
    return {
      updated: released,
      projectId: await getProjectIdForQueue(tx, job.queueId),
    };
  });
  publishEvent(redis, projectId, jobChangedEvent(updated));
  publishWake(redis, updated.queueId);
  return updated;
}
