import { eq } from "drizzle-orm";
import { schema, type Db } from "@scheduler/db";
import type { Redis } from "ioredis";
import { CoreError } from "./errors.js";
import { cancelDependents, getProjectIdForQueue } from "./deps.js";
import { publishEvent, publishWake } from "./events.js";
import { jobChangedEvent } from "./lifecycle.js";
import type { Job, Tx } from "./types.js";

const { jobs, deadLetterJobs } = schema;

const CANCELLABLE_STATUSES = new Set(["queued", "scheduled", "waiting_deps"]);
const RETRYABLE_STATUSES = new Set(["failed", "dead_letter", "cancelled"]);

async function getJobForUpdate(tx: Tx, jobId: string): Promise<Job> {
  const [job] = await tx
    .select()
    .from(jobs)
    .where(eq(jobs.id, jobId))
    .for("update");
  if (!job) throw new CoreError("NOT_FOUND", `Job ${jobId} not found`);
  return job;
}

/**
 * Cancels a not-yet-started job and transitively cancels its dependents.
 * Only `queued`, `scheduled`, and `waiting_deps` jobs can be cancelled.
 */
export async function cancelJob(db: Db, redis: Redis, jobId: string): Promise<Job> {
  const { updated, cancelled, projectId } = await db.transaction(async (tx) => {
    const job = await getJobForUpdate(tx, jobId);
    if (!CANCELLABLE_STATUSES.has(job.status)) {
      throw new CoreError(
        "CONFLICT",
        `Job ${jobId} has status "${job.status}" and cannot be cancelled`,
      );
    }
    const [row] = await tx
      .update(jobs)
      .set({ status: "cancelled", runAt: null })
      .where(eq(jobs.id, jobId))
      .returning();
    if (!row) throw new CoreError("CONFLICT", `Job ${jobId} vanished during cancel`);
    return {
      updated: row,
      cancelled: await cancelDependents(tx, jobId),
      projectId: await getProjectIdForQueue(tx, row.queueId),
    };
  });

  publishEvent(redis, projectId, jobChangedEvent(updated));
  for (const dependent of cancelled) {
    publishEvent(redis, projectId, jobChangedEvent(dependent));
  }
  return updated;
}

/**
 * Re-queues a terminally failed job on the SAME row: attempts reset to 0,
 * error cleared, and any dead-letter entry removed.
 */
export async function retryJob(db: Db, redis: Redis, jobId: string): Promise<Job> {
  const { updated, projectId } = await db.transaction(async (tx) => {
    const job = await getJobForUpdate(tx, jobId);
    if (!RETRYABLE_STATUSES.has(job.status)) {
      throw new CoreError(
        "CONFLICT",
        `Job ${jobId} has status "${job.status}" and cannot be retried`,
      );
    }
    const [row] = await tx
      .update(jobs)
      .set({
        status: "queued",
        attempts: 0,
        lastError: null,
        result: null,
        runAt: null,
        lockedBy: null,
        leaseExpiresAt: null,
        completedAt: null,
      })
      .where(eq(jobs.id, jobId))
      .returning();
    if (!row) throw new CoreError("CONFLICT", `Job ${jobId} vanished during retry`);
    await tx.delete(deadLetterJobs).where(eq(deadLetterJobs.jobId, jobId));
    return { updated: row, projectId: await getProjectIdForQueue(tx, row.queueId) };
  });

  publishEvent(redis, projectId, jobChangedEvent(updated));
  publishWake(redis, updated.queueId);
  return updated;
}
