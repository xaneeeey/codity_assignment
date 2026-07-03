import { eq, sql } from "drizzle-orm";
import { schema, type Db } from "@scheduler/db";
import type { Redis } from "ioredis";
import { CoreError, isCoreError } from "./errors.js";
import { getProjectIdForQueue } from "./deps.js";
import { publishEvent, publishWake } from "./events.js";
import { jobChangedEvent } from "./lifecycle.js";
import type { Job } from "./types.js";

const { jobs, deadLetterJobs } = schema;

/**
 * Redrives a dead-letter entry: a FRESH job is created from the payload
 * snapshot (attempts 0, same type/queue/maxAttempts) and linked back via
 * `redriven_as_job_id`. The exhausted job's history is never mutated.
 */
export async function redriveDlq(
  db: Db,
  redis: Redis,
  dlqId: string,
): Promise<{ job: Job }> {
  const { job, projectId } = await db.transaction(async (tx) => {
    const [entry] = await tx
      .select()
      .from(deadLetterJobs)
      .where(eq(deadLetterJobs.id, dlqId))
      .for("update");
    if (!entry) throw new CoreError("NOT_FOUND", `DLQ entry ${dlqId} not found`);
    if (entry.redrivenAt) {
      throw new CoreError("CONFLICT", `DLQ entry ${dlqId} was already redriven`);
    }

    const [original] = await tx.select().from(jobs).where(eq(jobs.id, entry.jobId));
    if (!original) {
      throw new CoreError("NOT_FOUND", `Original job ${entry.jobId} not found`);
    }

    const [fresh] = await tx
      .insert(jobs)
      .values({
        queueId: entry.queueId,
        type: original.type,
        payload: entry.payload,
        priority: original.priority,
        status: "queued",
        maxAttempts: original.maxAttempts,
      })
      .returning();
    if (!fresh) throw new CoreError("CONFLICT", "Redrive insert returned no row");

    await tx
      .update(deadLetterJobs)
      .set({ redrivenAt: sql`now()`, redrivenAsJobId: fresh.id })
      .where(eq(deadLetterJobs.id, dlqId));

    return { job: fresh, projectId: await getProjectIdForQueue(tx, fresh.queueId) };
  });

  publishEvent(redis, projectId, jobChangedEvent(job));
  publishWake(redis, job.queueId);
  return { job };
}

/**
 * Redrives many DLQ entries; entries that are missing or already redriven
 * are skipped rather than failing the whole batch.
 */
export async function redriveDlqBatch(
  db: Db,
  redis: Redis,
  ids: string[],
): Promise<Array<{ dlqId: string; jobId: string }>> {
  const results: Array<{ dlqId: string; jobId: string }> = [];
  for (const dlqId of ids) {
    try {
      const { job } = await redriveDlq(db, redis, dlqId);
      results.push({ dlqId, jobId: job.id });
    } catch (err) {
      if (isCoreError(err)) continue; // skip missing / already-redriven entries
      throw err;
    }
  }
  return results;
}
