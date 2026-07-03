import { and, eq, gte, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { JOB_STATUSES, type JobStatus } from "@scheduler/contracts";
import { schema, type Db } from "@scheduler/db";
import { requireProjectRole, requireQueueRole } from "../lib/access.js";
import { workerScopeCondition } from "./workers.js";

const { jobs, jobExecutions, queues, workers, deadLetterJobs } = schema;

const projectIdParam = z.object({ projectId: z.uuid() });
const queueIdParam = z.object({ queueId: z.uuid() });

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const HEARTBEAT_ACTIVE_WINDOW_MS = 60 * 1000;
const OVERVIEW_DEPTH_STATUSES = ["queued", "scheduled", "claimed", "running"] as const;

type ThroughputBucket = { minute: string; completed: number; failed: number };

/** Per-minute completed/failed over the last 60 minutes, gaps filled with 0. */
async function throughputLastHour(db: Db, scope: SQL): Promise<ThroughputBucket[]> {
  const since = new Date(Date.now() - HOUR_MS);
  const rows = await db
    .select({
      minute: sql<Date>`date_trunc('minute', ${jobExecutions.finishedAt})`.as("minute"),
      completed: sql<number>`(count(*) filter (where ${jobExecutions.status} = 'succeeded'))::int`,
      failed: sql<number>`(count(*) filter (where ${jobExecutions.status} in ('failed', 'timed_out', 'lost')))::int`,
    })
    .from(jobExecutions)
    .innerJoin(jobs, eq(jobExecutions.jobId, jobs.id))
    .innerJoin(queues, eq(jobs.queueId, queues.id))
    .where(and(scope, gte(jobExecutions.finishedAt, since)))
    .groupBy(sql`minute`);

  const byMinute = new Map(
    rows.map((r) => [new Date(r.minute).toISOString(), r] as const),
  );
  const nowMinute = Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS;
  const buckets: ThroughputBucket[] = [];
  for (let i = 59; i >= 0; i--) {
    const minute = new Date(nowMinute - i * MINUTE_MS).toISOString();
    const hit = byMinute.get(minute);
    buckets.push({ minute, completed: hit?.completed ?? 0, failed: hit?.failed ?? 0 });
  }
  return buckets;
}

/** successRate (0..1) and avgDurationMs over the last hour; null with no data. */
async function outcomeAggregates(db: Db, scope: SQL) {
  const since = new Date(Date.now() - HOUR_MS);
  const [agg] = await db
    .select({
      ok: sql<number>`(count(*) filter (where ${jobExecutions.status} = 'succeeded'))::int`,
      bad: sql<number>`(count(*) filter (where ${jobExecutions.status} in ('failed', 'timed_out', 'lost')))::int`,
      avg: sql<string | null>`avg(${jobExecutions.durationMs})`,
    })
    .from(jobExecutions)
    .innerJoin(jobs, eq(jobExecutions.jobId, jobs.id))
    .innerJoin(queues, eq(jobs.queueId, queues.id))
    .where(and(scope, gte(jobExecutions.finishedAt, since)));

  const finished = (agg?.ok ?? 0) + (agg?.bad ?? 0);
  return {
    successRate: finished > 0 ? (agg?.ok ?? 0) / finished : null,
    avgDurationMs: agg?.avg == null ? null : Math.round(Number(agg.avg)),
  };
}

function emptyStatusCounts(): Record<JobStatus, number> {
  return Object.fromEntries(JOB_STATUSES.map((s) => [s, 0])) as Record<JobStatus, number>;
}

export async function statsRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db } = app;
  r.addHook("preHandler", app.authenticate);

  r.get(
    "/projects/:projectId/stats/overview",
    { schema: { params: projectIdParam, tags: ["stats"] } },
    async (req) => {
      const { projectId } = req.params;
      await requireProjectRole(db, req.userId, projectId, "member");
      const projectScope = eq(queues.projectId, projectId);

      // One grouped query feeds both countsByStatus and per-queue depth.
      const [statusRows, queueRows, throughput, outcomes] = await Promise.all([
        db
          .select({
            queueId: jobs.queueId,
            status: jobs.status,
            n: sql<number>`count(*)::int`,
          })
          .from(jobs)
          .innerJoin(queues, eq(jobs.queueId, queues.id))
          .where(projectScope)
          .groupBy(jobs.queueId, jobs.status),
        db
          .select({ id: queues.id, name: queues.name, isPaused: queues.isPaused })
          .from(queues)
          .where(projectScope),
        throughputLastHour(db, projectScope),
        outcomeAggregates(db, projectScope),
      ]);

      const countsByStatus = emptyStatusCounts();
      const depthByQueue = new Map<string, Record<string, number>>();
      for (const row of statusRows) {
        countsByStatus[row.status] += row.n;
        const depth = depthByQueue.get(row.queueId) ?? {};
        depth[row.status] = row.n;
        depthByQueue.set(row.queueId, depth);
      }

      const queueIds = queueRows.map((q) => q.id);
      const [activeWorkerRow] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(workers)
        .where(
          and(
            workerScopeCondition(queueIds),
            ne(workers.status, "offline"),
            gte(
              workers.lastHeartbeatAt,
              new Date(Date.now() - HEARTBEAT_ACTIVE_WINDOW_MS),
            ),
          ),
        );
      const [dlqRow] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(deadLetterJobs)
        .innerJoin(queues, eq(deadLetterJobs.queueId, queues.id))
        .where(and(projectScope, isNull(deadLetterJobs.redrivenAt)));

      return {
        countsByStatus,
        queues: queueRows.map((q) => {
          const found = depthByQueue.get(q.id) ?? {};
          return {
            queueId: q.id,
            name: q.name,
            isPaused: q.isPaused,
            depth: Object.fromEntries(
              OVERVIEW_DEPTH_STATUSES.map((s) => [s, found[s] ?? 0]),
            ),
          };
        }),
        throughput,
        ...outcomes,
        activeWorkers: activeWorkerRow?.n ?? 0,
        dlqCount: dlqRow?.n ?? 0,
      };
    },
  );

  r.get(
    "/queues/:queueId/stats",
    { schema: { params: queueIdParam, tags: ["stats"] } },
    async (req) => {
      const { queueId } = req.params;
      await requireQueueRole(db, req.userId, queueId, "member");
      const queueScope = eq(jobs.queueId, queueId);

      const [statusRows, throughput, outcomes] = await Promise.all([
        db
          .select({ status: jobs.status, n: sql<number>`count(*)::int` })
          .from(jobs)
          .where(queueScope)
          .groupBy(jobs.status),
        throughputLastHour(db, queueScope),
        outcomeAggregates(db, queueScope),
      ]);

      const depth = emptyStatusCounts();
      for (const row of statusRows) depth[row.status] = row.n;

      return { depth, throughput, ...outcomes };
    },
  );
}
