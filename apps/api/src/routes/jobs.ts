import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, getTableColumns, gt, gte, lte, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  createBatchSchema,
  createJobSchema,
  createWorkflowSchema,
  cursorPageSchema,
  jobFilterSchema,
} from "@scheduler/contracts";
import {
  createJob,
  createJobs,
  createWorkflow,
  cancelJob,
  jobChangedEvent,
  publishEvent,
  publishWake,
  retryJob,
  type Job,
  type WorkflowJobInput,
} from "@scheduler/core";
import { schema, type Db } from "@scheduler/db";
import type { OrgRole } from "@scheduler/contracts";
import { requireProjectRole, requireQueueRole } from "../lib/access.js";
import { runCore } from "../lib/core.js";
import { decodeIdCursor, decodeTimeCursor, encodeTimeCursor } from "../lib/cursor.js";
import { notFound } from "../lib/errors.js";

const { jobs, jobDependencies, jobExecutions, jobLogs, queues, deadLetterJobs } = schema;

const queueIdParam = z.object({ queueId: z.uuid() });
const projectIdParam = z.object({ projectId: z.uuid() });
const jobIdParam = z.object({ jobId: z.uuid() });
const executionIdParam = z.object({ executionId: z.uuid() });

async function getQueueOrThrow(db: Db, queueId: string) {
  const queue = await db.query.queues.findFirst({ where: eq(queues.id, queueId) });
  if (!queue) throw notFound("Queue");
  return queue;
}

/** Loads a job and authorizes the caller against its owning project. */
async function requireJobAccess(db: Db, userId: string, jobId: string, minRole: OrgRole) {
  const job = await db.query.jobs.findFirst({ where: eq(jobs.id, jobId) });
  if (!job) throw notFound("Job");
  const projectId = await requireQueueRole(db, userId, job.queueId, minRole);
  return { job, projectId };
}

/** Fan out job.changed events + wake workers for freshly created jobs. */
function announceCreated(
  app: FastifyInstance,
  projectId: string,
  queueId: string,
  created: Job[],
) {
  for (const job of created) {
    publishEvent(app.redis, projectId, jobChangedEvent(job));
  }
  if (created.some((j) => j.status === "queued")) {
    publishWake(app.redis, queueId);
  }
}

export async function jobRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db } = app;
  r.addHook("preHandler", app.authenticate);

  r.post(
    "/queues/:queueId/jobs",
    { schema: { params: queueIdParam, body: createJobSchema, tags: ["jobs"] } },
    async (req, reply) => {
      const projectId = await requireQueueRole(db, req.userId, req.params.queueId, "member");
      const queue = await getQueueOrThrow(db, req.params.queueId);
      const { job, created } = await runCore(() => createJob(db, queue, req.body));
      if (created) announceCreated(app, projectId, queue.id, [job]);
      return reply.status(created ? 201 : 200).send(job);
    },
  );

  r.post(
    "/queues/:queueId/jobs/batch",
    { schema: { params: queueIdParam, body: createBatchSchema, tags: ["jobs"] } },
    async (req, reply) => {
      const projectId = await requireQueueRole(db, req.userId, req.params.queueId, "member");
      const queue = await getQueueOrThrow(db, req.params.queueId);
      const batchId = randomUUID();
      const jobRows = await runCore(() => createJobs(db, queue, req.body.jobs, { batchId }));
      announceCreated(app, projectId, queue.id, jobRows);
      return reply.status(201).send({ batchId, jobs: jobRows });
    },
  );

  r.post(
    "/projects/:projectId/workflows",
    { schema: { params: projectIdParam, body: createWorkflowSchema, tags: ["jobs"] } },
    async (req, reply) => {
      await requireProjectRole(db, req.userId, req.params.projectId, "member");
      const queue = await getQueueOrThrow(db, req.body.queueId);
      if (queue.projectId !== req.params.projectId) throw notFound("Queue");

      const workflowJobs: WorkflowJobInput[] = req.body.jobs.map((j) => ({
        key: j.key,
        type: j.type,
        payload: j.payload,
        dependsOnKeys: j.dependsOnKeys,
        ...(j.priority !== undefined && { priority: j.priority }),
        ...(j.maxAttempts !== undefined && { maxAttempts: j.maxAttempts }),
      }));
      const created = await runCore(() => createWorkflow(db, queue, workflowJobs));
      announceCreated(app, req.params.projectId, queue.id, created);
      return reply.status(201).send({ jobs: created });
    },
  );

  r.get(
    "/projects/:projectId/jobs",
    { schema: { params: projectIdParam, querystring: jobFilterSchema, tags: ["jobs"] } },
    async (req) => {
      await requireProjectRole(db, req.userId, req.params.projectId, "member");
      const q = req.query;

      const conds = [eq(queues.projectId, req.params.projectId)];
      if (q.status) conds.push(eq(jobs.status, q.status));
      if (q.queueId) conds.push(eq(jobs.queueId, q.queueId));
      if (q.type) conds.push(eq(jobs.type, q.type));
      if (q.batchId) conds.push(eq(jobs.batchId, q.batchId));
      if (q.scheduleId) conds.push(eq(jobs.scheduleId, q.scheduleId));
      if (q.from) conds.push(gte(jobs.createdAt, q.from));
      if (q.to) conds.push(lte(jobs.createdAt, q.to));
      // Postgres stores microseconds but JS Dates only carry milliseconds, so
      // keyset comparison and ordering both truncate to ms for consistency.
      const createdAtMs = sql`date_trunc('milliseconds', ${jobs.createdAt})`;
      if (q.cursor) {
        const c = decodeTimeCursor(q.cursor);
        conds.push(
          sql`(${createdAtMs}, ${jobs.id}) < (${c.createdAt}::timestamptz, ${c.id}::uuid)`,
        );
      }

      const rows = await db
        .select(getTableColumns(jobs))
        .from(jobs)
        .innerJoin(queues, eq(jobs.queueId, queues.id))
        .where(and(...conds))
        .orderBy(sql`${createdAtMs} desc`, desc(jobs.id))
        .limit(q.limit + 1);

      const data = rows.slice(0, q.limit);
      const last = data[data.length - 1];
      const nextCursor =
        rows.length > q.limit && last ? encodeTimeCursor(last.createdAt, last.id) : null;
      return { data, nextCursor };
    },
  );

  r.get(
    "/jobs/:jobId",
    { schema: { params: jobIdParam, tags: ["jobs"] } },
    async (req) => {
      const { job } = await requireJobAccess(db, req.userId, req.params.jobId, "member");

      const depCols = { id: jobs.id, type: jobs.type, status: jobs.status };
      const [queue, executions, dependencies, dependents, dlqRow] = await Promise.all([
        db.query.queues.findFirst({
          where: eq(queues.id, job.queueId),
          columns: { id: true, name: true, projectId: true },
        }),
        db.query.jobExecutions.findMany({
          where: eq(jobExecutions.jobId, job.id),
          orderBy: asc(jobExecutions.attempt),
        }),
        db
          .select(depCols)
          .from(jobDependencies)
          .innerJoin(jobs, eq(jobDependencies.dependsOnJobId, jobs.id))
          .where(eq(jobDependencies.jobId, job.id)),
        db
          .select(depCols)
          .from(jobDependencies)
          .innerJoin(jobs, eq(jobDependencies.jobId, jobs.id))
          .where(eq(jobDependencies.dependsOnJobId, job.id)),
        db.query.deadLetterJobs.findFirst({
          where: eq(deadLetterJobs.jobId, job.id),
          columns: { id: true, redrivenAsJobId: true },
        }),
      ]);

      return {
        ...job,
        executions,
        dependencies,
        dependents,
        queue,
        ...(dlqRow && { dlq: dlqRow }),
      };
    },
  );

  r.get(
    "/jobs/:jobId/executions",
    { schema: { params: jobIdParam, tags: ["jobs"] } },
    async (req) => {
      const { job } = await requireJobAccess(db, req.userId, req.params.jobId, "member");
      const data = await db.query.jobExecutions.findMany({
        where: eq(jobExecutions.jobId, job.id),
        orderBy: asc(jobExecutions.attempt),
      });
      return { data };
    },
  );

  r.get(
    "/executions/:executionId/logs",
    { schema: { params: executionIdParam, querystring: cursorPageSchema, tags: ["jobs"] } },
    async (req) => {
      const [row] = await db
        .select({ projectId: queues.projectId })
        .from(jobExecutions)
        .innerJoin(jobs, eq(jobExecutions.jobId, jobs.id))
        .innerJoin(queues, eq(jobs.queueId, queues.id))
        .where(eq(jobExecutions.id, req.params.executionId));
      if (!row) throw notFound("Execution");
      await requireProjectRole(db, req.userId, row.projectId, "member");

      const conds = [eq(jobLogs.executionId, req.params.executionId)];
      if (req.query.cursor) conds.push(gt(jobLogs.id, decodeIdCursor(req.query.cursor)));

      const rows = await db
        .select()
        .from(jobLogs)
        .where(and(...conds))
        .orderBy(asc(jobLogs.id))
        .limit(req.query.limit + 1);

      const data = rows.slice(0, req.query.limit);
      const last = data[data.length - 1];
      const nextCursor = rows.length > req.query.limit && last ? String(last.id) : null;
      return { data, nextCursor };
    },
  );

  r.post(
    "/jobs/:jobId/retry",
    { schema: { params: jobIdParam, tags: ["jobs"] } },
    async (req) => {
      await requireJobAccess(db, req.userId, req.params.jobId, "admin");
      return runCore(() => retryJob(db, app.redis, req.params.jobId));
    },
  );

  r.post(
    "/jobs/:jobId/cancel",
    { schema: { params: jobIdParam, tags: ["jobs"] } },
    async (req) => {
      await requireJobAccess(db, req.userId, req.params.jobId, "admin");
      return runCore(() => cancelJob(db, app.redis, req.params.jobId));
    },
  );
}

// Re-exported for sibling route modules (schedules run-now spawns jobs).
export { getQueueOrThrow, announceCreated };
