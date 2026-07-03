import { and, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { schema } from "@scheduler/db";
import { requireProjectRole } from "../lib/access.js";
import { notFound } from "../lib/errors.js";

const { workers, workerHeartbeats, jobs, queues, projects, organizationMembers } = schema;

const projectIdParam = z.object({ projectId: z.uuid() });
const workerIdParam = z.object({ workerId: z.uuid() });

const ACTIVE_JOB_STATUSES = ["claimed", "running"] as const;

/** Workers subscribed to any of `queueIds`, or to all queues (empty array). */
export function workerScopeCondition(queueIds: string[]): SQL {
  const allQueues = sql`cardinality(${workers.queueIds}) = 0`;
  if (queueIds.length === 0) return allQueues;
  const idList = sql.join(
    queueIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  return sql`(${allQueues} OR ${workers.queueIds} && ARRAY[${idList}])`;
}

export async function workerRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db } = app;
  r.addHook("preHandler", app.authenticate);

  r.get(
    "/projects/:projectId/workers",
    { schema: { params: projectIdParam, tags: ["workers"] } },
    async (req) => {
      await requireProjectRole(db, req.userId, req.params.projectId, "member");

      const queueRows = await db
        .select({ id: queues.id })
        .from(queues)
        .where(eq(queues.projectId, req.params.projectId));
      const queueIds = queueRows.map((q) => q.id);

      const workerRows = await db
        .select()
        .from(workers)
        .where(workerScopeCondition(queueIds))
        .orderBy(desc(workers.lastHeartbeatAt));
      if (workerRows.length === 0) return { data: [] };

      const counts = await db
        .select({ workerId: jobs.lockedBy, running: count() })
        .from(jobs)
        .where(
          and(
            inArray(jobs.lockedBy, workerRows.map((w) => w.id)),
            inArray(jobs.status, [...ACTIVE_JOB_STATUSES]),
          ),
        )
        .groupBy(jobs.lockedBy);
      const runningByWorker = new Map(counts.map((c) => [c.workerId, c.running]));

      return {
        data: workerRows.map((w) => ({ ...w, runningJobs: runningByWorker.get(w.id) ?? 0 })),
      };
    },
  );

  r.get(
    "/workers/:workerId",
    { schema: { params: workerIdParam, tags: ["workers"] } },
    async (req) => {
      const worker = await db.query.workers.findFirst({
        where: eq(workers.id, req.params.workerId),
      });
      if (!worker) throw notFound("Worker");

      // Workers are shared infrastructure: a worker subscribed to specific
      // queues is visible to members of any org owning one of those queues'
      // projects; an all-queues worker (queueIds = []) is visible to any
      // authenticated user. 404 (not 403) on failure — no existence leak.
      if (worker.queueIds.length > 0) {
        const [access] = await db
          .select({ ok: sql<number>`1` })
          .from(queues)
          .innerJoin(projects, eq(queues.projectId, projects.id))
          .innerJoin(organizationMembers, eq(projects.orgId, organizationMembers.orgId))
          .where(
            and(
              inArray(queues.id, worker.queueIds),
              eq(organizationMembers.userId, req.userId),
            ),
          )
          .limit(1);
        if (!access) throw notFound("Worker");
      }

      const [heartbeats, runningJobs] = await Promise.all([
        db.query.workerHeartbeats.findMany({
          where: eq(workerHeartbeats.workerId, worker.id),
          orderBy: desc(workerHeartbeats.createdAt),
          limit: 20,
        }),
        db
          .select()
          .from(jobs)
          .where(
            and(
              eq(jobs.lockedBy, worker.id),
              inArray(jobs.status, [...ACTIVE_JOB_STATUSES]),
            ),
          ),
      ]);

      return { ...worker, heartbeats, runningJobs };
    },
  );
}
