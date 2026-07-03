import { and, eq, inArray, isNotNull, lt, lte, ne, sql } from "drizzle-orm";
import { schema, type Db } from "@scheduler/db";
import type { Redis } from "ioredis";
import { nextCronRun } from "../cron.js";
import { getQueueRetryPolicy } from "../jobs.js";
import {
  failJobInTx,
  jobChangedEvent,
  publishFailureEvents,
} from "../lifecycle.js";
import { getProjectIdForQueue } from "../deps.js";
import { publishEvent, publishWake } from "../events.js";
import type { Job, Queue, RetryPolicy, Tx } from "../types.js";

const { jobs, jobExecutions, queues, schedules, workers, workerHeartbeats } = schema;

export const PROMOTION_BATCH_SIZE = 500;
export const REAP_BATCH_SIZE = 500;
export const WORKER_OFFLINE_AFTER_MS = 60_000;
export const HEARTBEAT_RETENTION_HOURS = 24;

export interface TickSummary {
  promoted: number;
  spawnedFromSchedules: number;
  reaped: number;
  workersMarkedOffline: number;
}

/** Promotes due `scheduled` jobs to `queued` and wakes their queues. */
export async function promoteScheduledJobs(db: Db, redis: Redis): Promise<Job[]> {
  const { updated, projectByQueue } = await db.transaction(async (tx) => {
    const picked = await tx.execute(
      sql`SELECT id FROM jobs
          WHERE status = 'scheduled' AND run_at <= now()
          ORDER BY run_at
          LIMIT ${PROMOTION_BATCH_SIZE}
          FOR UPDATE SKIP LOCKED`,
    );
    const ids = [...picked].flatMap((row) => {
      const id = (row as Record<string, unknown>)["id"];
      return typeof id === "string" ? [id] : [];
    });
    if (ids.length === 0) return { updated: [], projectByQueue: new Map<string, string>() };

    const rows = await tx
      .update(jobs)
      .set({ status: "queued", runAt: null })
      .where(inArray(jobs.id, ids))
      .returning();
    return { updated: rows, projectByQueue: await mapQueuesToProjects(tx, rows) };
  });

  emitJobEvents(redis, updated, projectByQueue);
  return updated;
}

async function mapQueuesToProjects(tx: Tx, rows: Job[]): Promise<Map<string, string>> {
  const queueIds = [...new Set(rows.map((j) => j.queueId))];
  if (queueIds.length === 0) return new Map();
  const queueRows = await tx
    .select({ id: queues.id, projectId: queues.projectId })
    .from(queues)
    .where(inArray(queues.id, queueIds));
  return new Map(queueRows.map((q) => [q.id, q.projectId]));
}

function emitJobEvents(
  redis: Redis,
  updated: Job[],
  projectByQueue: Map<string, string>,
): void {
  const woken = new Set<string>();
  for (const job of updated) {
    const projectId = projectByQueue.get(job.queueId);
    if (projectId) publishEvent(redis, projectId, jobChangedEvent(job));
    woken.add(job.queueId);
  }
  for (const queueId of woken) publishWake(redis, queueId);
}

interface ParsedTemplate {
  type: string;
  payload: Record<string, unknown>;
  priority?: number;
  maxAttempts?: number;
}

function parseJobTemplate(raw: unknown): ParsedTemplate | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record["type"] !== "string" || record["type"].length === 0) return null;
  const payload =
    typeof record["payload"] === "object" && record["payload"] !== null
      ? (record["payload"] as Record<string, unknown>)
      : {};
  return {
    type: record["type"],
    payload,
    ...(typeof record["priority"] === "number" && { priority: record["priority"] }),
    ...(typeof record["maxAttempts"] === "number" && {
      maxAttempts: record["maxAttempts"],
    }),
  };
}

/** Spawns jobs for due cron schedules; SKIP LOCKED keeps dual tickers safe. */
export async function fireDueSchedules(db: Db, redis: Redis): Promise<Job[]> {
  const { spawned, projectByQueue } = await db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(schedules)
      .where(and(eq(schedules.isActive, true), lte(schedules.nextRunAt, sql`now()`)))
      .for("update", { skipLocked: true });

    const rows: Job[] = [];
    for (const schedule of due) {
      const template = parseJobTemplate(schedule.jobTemplate);
      const [queue] = await tx
        .select()
        .from(queues)
        .where(eq(queues.id, schedule.queueId));
      if (!template || !queue) {
        await deactivateSchedule(tx, schedule.id);
        continue;
      }

      let nextRunAt: Date;
      try {
        nextRunAt = nextCronRun(schedule.cronExpression, schedule.timezone);
      } catch {
        await deactivateSchedule(tx, schedule.id);
        continue;
      }

      const policy = await getQueueRetryPolicy(tx, queue);
      const [job] = await tx
        .insert(jobs)
        .values({
          queueId: queue.id,
          scheduleId: schedule.id,
          type: template.type,
          payload: template.payload,
          priority: template.priority ?? queue.defaultPriority,
          status: "queued",
          maxAttempts: template.maxAttempts ?? policy.maxRetries + 1,
        })
        .returning();
      if (job) rows.push(job);

      await tx
        .update(schedules)
        .set({ nextRunAt, lastEnqueuedAt: sql`now()`, updatedAt: sql`now()` })
        .where(eq(schedules.id, schedule.id));
    }
    return { spawned: rows, projectByQueue: await mapQueuesToProjects(tx, rows) };
  });

  emitJobEvents(redis, spawned, projectByQueue);
  return spawned;
}

async function deactivateSchedule(tx: Tx, scheduleId: string): Promise<void> {
  await tx
    .update(schedules)
    .set({ isActive: false, updatedAt: sql`now()` })
    .where(eq(schedules.id, scheduleId));
}

/**
 * Reclaims jobs whose lease expired without a heartbeat: the open execution
 * is marked `lost` and the job is routed through the normal retry decision.
 */
export async function reapExpiredLeases(db: Db, redis: Redis): Promise<number> {
  const events: Array<() => void> = [];
  const reaped = await db.transaction(async (tx) => {
    const expired = await tx
      .select()
      .from(jobs)
      .where(
        and(
          inArray(jobs.status, ["claimed", "running"]),
          isNotNull(jobs.leaseExpiresAt),
          lt(jobs.leaseExpiresAt, sql`now()`),
        ),
      )
      .limit(REAP_BATCH_SIZE)
      .for("update", { skipLocked: true });

    const policyCache = new Map<string, { queue: Queue; policy: RetryPolicy }>();
    let count = 0;
    for (const job of expired) {
      let cached = policyCache.get(job.queueId);
      if (!cached) {
        const [queue] = await tx.select().from(queues).where(eq(queues.id, job.queueId));
        if (!queue) continue;
        cached = { queue, policy: await getQueueRetryPolicy(tx, queue) };
        policyCache.set(job.queueId, cached);
      }

      const [execution] = await tx
        .select()
        .from(jobExecutions)
        .where(
          and(eq(jobExecutions.jobId, job.id), eq(jobExecutions.attempt, job.attempts)),
        );
      if (!execution) continue;

      const outcome = await failJobInTx(tx, {
        job,
        executionId: execution.id,
        error: { name: "LeaseExpired", message: "Worker lease expired (job lost)" },
        kind: "lost",
        policy: cached.policy,
      });
      const projectId = cached.queue.projectId;
      events.push(() => publishFailureEvents(redis, projectId, outcome));
      count += 1;
    }
    return count;
  });

  for (const emit of events) emit();
  return reaped;
}

/** Marks workers offline after 60s of heartbeat silence. */
export async function markStaleWorkersOffline(db: Db, redis: Redis): Promise<number> {
  const stale = await db
    .update(workers)
    .set({ status: "offline", stoppedAt: sql`now()` })
    .where(
      and(
        ne(workers.status, "offline"),
        lt(
          workers.lastHeartbeatAt,
          sql`now() - make_interval(secs => ${WORKER_OFFLINE_AFTER_MS / 1000})`,
        ),
      ),
    )
    .returning();

  for (const worker of stale) {
    const projectIds = await projectIdsForWorker(db, worker.queueIds);
    for (const projectId of projectIds) {
      publishEvent(redis, projectId, {
        type: "worker.changed",
        workerId: worker.id,
        status: "offline",
      });
    }
  }
  return stale.length;
}

/** Projects a worker's events should fan out to ([] queueIds = all projects). */
export async function projectIdsForWorker(
  db: Db,
  queueIds: string[],
): Promise<string[]> {
  const rows =
    queueIds.length === 0
      ? await db.selectDistinct({ projectId: queues.projectId }).from(queues)
      : await db
          .selectDistinct({ projectId: queues.projectId })
          .from(queues)
          .where(inArray(queues.id, queueIds));
  return rows.map((r) => r.projectId);
}

/** Deletes heartbeat telemetry older than the retention window. */
export async function pruneWorkerHeartbeats(db: Db): Promise<void> {
  await db
    .delete(workerHeartbeats)
    .where(
      lt(
        workerHeartbeats.createdAt,
        sql`now() - make_interval(hours => ${HEARTBEAT_RETENTION_HOURS})`,
      ),
    );
}

/** One scheduler tick — run every second by the current leader. */
export async function runTick(
  db: Db,
  redis: Redis,
  opts?: { pruneWorkerData?: boolean },
): Promise<TickSummary> {
  const promoted = await promoteScheduledJobs(db, redis);
  const spawned = await fireDueSchedules(db, redis);
  const reaped = await reapExpiredLeases(db, redis);
  const workersMarkedOffline = await markStaleWorkersOffline(db, redis);
  if (opts?.pruneWorkerData) await pruneWorkerHeartbeats(db);
  return {
    promoted: promoted.length,
    spawnedFromSchedules: spawned.length,
    reaped,
    workersMarkedOffline,
  };
}

export { getProjectIdForQueue };
