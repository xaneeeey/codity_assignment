import { and, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { cursorPageSchema } from "@scheduler/contracts";
import { redriveDlq, redriveDlqBatch } from "@scheduler/core";
import { schema } from "@scheduler/db";
import { requireProjectRole } from "../lib/access.js";
import { runCore } from "../lib/core.js";
import { decodeTimeCursor, encodeTimeCursor } from "../lib/cursor.js";
import { notFound } from "../lib/errors.js";

const { deadLetterJobs, jobs, queues } = schema;

const projectIdParam = z.object({ projectId: z.uuid() });
const dlqIdParam = z.object({ dlqId: z.uuid() });
const redriveBatchSchema = z.object({ ids: z.array(z.uuid()).min(1).max(100) });

export async function dlqRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db } = app;
  r.addHook("preHandler", app.authenticate);

  r.get(
    "/projects/:projectId/dlq",
    { schema: { params: projectIdParam, querystring: cursorPageSchema, tags: ["dlq"] } },
    async (req) => {
      await requireProjectRole(db, req.userId, req.params.projectId, "member");

      const conds = [eq(queues.projectId, req.params.projectId)];
      // ms-truncated on both sides: JS Dates can't round-trip Postgres microseconds
      const movedAtMs = sql`date_trunc('milliseconds', ${deadLetterJobs.movedAt})`;
      if (req.query.cursor) {
        const c = decodeTimeCursor(req.query.cursor);
        conds.push(
          sql`(${movedAtMs}, ${deadLetterJobs.id}) < (${c.createdAt}::timestamptz, ${c.id}::uuid)`,
        );
      }

      const rows = await db
        .select({
          ...getTableColumns(deadLetterJobs),
          jobType: jobs.type,
          queueName: queues.name,
        })
        .from(deadLetterJobs)
        .innerJoin(jobs, eq(deadLetterJobs.jobId, jobs.id))
        .innerJoin(queues, eq(deadLetterJobs.queueId, queues.id))
        .where(and(...conds))
        .orderBy(sql`${movedAtMs} desc`, desc(deadLetterJobs.id))
        .limit(req.query.limit + 1);

      const data = rows.slice(0, req.query.limit);
      const last = data[data.length - 1];
      const nextCursor =
        rows.length > req.query.limit && last ? encodeTimeCursor(last.movedAt, last.id) : null;
      return { data, nextCursor };
    },
  );

  r.post(
    "/dlq/:dlqId/redrive",
    { schema: { params: dlqIdParam, tags: ["dlq"] } },
    async (req, reply) => {
      const [entry] = await db
        .select({ projectId: queues.projectId })
        .from(deadLetterJobs)
        .innerJoin(queues, eq(deadLetterJobs.queueId, queues.id))
        .where(eq(deadLetterJobs.id, req.params.dlqId));
      if (!entry) throw notFound("DLQ entry");
      await requireProjectRole(db, req.userId, entry.projectId, "admin");

      const result = await runCore(() => redriveDlq(db, app.redis, req.params.dlqId));
      return reply.status(201).send(result);
    },
  );

  r.post(
    "/dlq/redrive-batch",
    { schema: { body: redriveBatchSchema, tags: ["dlq"] } },
    async (req) => {
      // Authorize against every project the requested entries belong to.
      const owners = await db
        .selectDistinct({ projectId: queues.projectId })
        .from(deadLetterJobs)
        .innerJoin(queues, eq(deadLetterJobs.queueId, queues.id))
        .where(inArray(deadLetterJobs.id, req.body.ids));
      if (owners.length === 0) return { data: [] };
      for (const owner of owners) {
        await requireProjectRole(db, req.userId, owner.projectId, "admin");
      }

      const data = await runCore(() => redriveDlqBatch(db, app.redis, req.body.ids));
      return { data };
    },
  );
}
