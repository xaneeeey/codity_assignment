import { and, count, eq, inArray, sql } from "drizzle-orm";
import { schema, type Db } from "@scheduler/db";
import type { Redis } from "ioredis";
import { rateLimitKeyForQueue, returnTokens, takeTokens } from "./ratelimit.js";
import type { Job, JobExecution, Queue, Tx } from "./types.js";

const { jobs, jobExecutions, queues } = schema;

const ACTIVE_JOB_STATUSES = ["claimed", "running"] as const;

export interface ClaimOptions {
  queue: Queue;
  workerId: string;
  maxJobs: number;
  leaseMs: number;
}

export interface ClaimedJob {
  job: Job;
  execution: JobExecution;
}

/**
 * Claims up to `maxJobs` queued jobs for a worker, atomically and safely
 * under concurrency:
 *
 * 1. A per-queue advisory xact lock serializes claim transactions, so the
 *    queue's `concurrencyLimit` can never be overshot by racing workers
 *    (SKIP LOCKED alone only prevents double-claiming a row).
 * 2. The queue row is re-read under that lock (pause + limit are current).
 * 3. If the queue is rate-limited, tokens are taken from a Redis bucket
 *    BEFORE the transaction; unused tokens are returned afterwards.
 * 4. Candidate rows are picked with FOR UPDATE SKIP LOCKED, ordered by
 *    priority DESC, created_at ASC.
 */
export async function claimJobs(
  db: Db,
  redis: Redis,
  opts: ClaimOptions,
): Promise<ClaimedJob[]> {
  const { queue, workerId, maxJobs, leaseMs } = opts;
  if (maxJobs <= 0 || queue.isPaused) return [];

  let budget = maxJobs;
  const rate = queue.rateLimitPerMinute;
  if (rate !== null) {
    budget = await takeTokens(redis, rateLimitKeyForQueue(queue.id), rate, maxJobs);
    if (budget <= 0) return [];
  }

  const claimed = await db.transaction(async (tx) =>
    claimInTx(tx, { queueId: queue.id, workerId, budget, leaseMs }),
  );

  if (rate !== null && claimed.length < budget) {
    await returnTokens(
      redis,
      rateLimitKeyForQueue(queue.id),
      rate,
      budget - claimed.length,
    );
  }
  return claimed;
}

async function claimInTx(
  tx: Tx,
  args: { queueId: string; workerId: string; budget: number; leaseMs: number },
): Promise<ClaimedJob[]> {
  const { queueId, workerId, budget, leaseMs } = args;

  // 1. Serialize claims per queue for the rest of this transaction.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`queue-claim:${queueId}`}, 0))`,
  );

  // 2. Re-read the queue under the lock.
  const [queue] = await tx.select().from(queues).where(eq(queues.id, queueId));
  if (!queue || queue.isPaused) return [];

  // 3. Respect the concurrency limit using a live count.
  let n = budget;
  if (queue.concurrencyLimit !== null) {
    const [active] = await tx
      .select({ value: count() })
      .from(jobs)
      .where(
        and(eq(jobs.queueId, queueId), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])),
      );
    const availableSlots = queue.concurrencyLimit - (active?.value ?? 0);
    n = Math.min(n, availableSlots);
  }
  if (n <= 0) return [];

  // 4. Pick candidates without blocking on rows other txs already hold.
  const picked = await tx.execute(
    sql`SELECT id FROM jobs
        WHERE queue_id = ${queueId} AND status = 'queued'
        ORDER BY priority DESC, created_at ASC
        LIMIT ${n}
        FOR UPDATE SKIP LOCKED`,
  );
  const ids = [...picked].flatMap((row) => {
    const id = (row as Record<string, unknown>)["id"];
    return typeof id === "string" ? [id] : [];
  });
  if (ids.length === 0) return [];

  // 5. Transition to claimed with a lease.
  const claimedJobs = await tx
    .update(jobs)
    .set({
      status: "claimed",
      lockedBy: workerId,
      attempts: sql`${jobs.attempts} + 1`,
      leaseExpiresAt: sql`now() + make_interval(secs => ${leaseMs / 1000})`,
      firstClaimedAt: sql`COALESCE(${jobs.firstClaimedAt}, now())`,
    })
    .where(inArray(jobs.id, ids))
    .returning();

  // Preserve claim (priority) order — UPDATE...RETURNING order is unspecified.
  const byId = new Map(claimedJobs.map((j) => [j.id, j]));
  const orderedJobs = ids.flatMap((id) => {
    const job = byId.get(id);
    return job ? [job] : [];
  });

  // 6. One execution row per attempt.
  const executions = await tx
    .insert(jobExecutions)
    .values(
      orderedJobs.map((job) => ({
        jobId: job.id,
        attempt: job.attempts,
        workerId,
        status: "running" as const,
      })),
    )
    .returning();

  const executionByJob = new Map(executions.map((e) => [e.jobId, e]));
  return orderedJobs.flatMap((job) => {
    const execution = executionByJob.get(job.id);
    return execution ? [{ job, execution }] : [];
  });
}
