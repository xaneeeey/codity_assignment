import { and, eq, isNull, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { createQueueSchema, updateQueueSchema } from "@scheduler/contracts";
import { schema } from "@scheduler/db";
import { requireProjectRole, requireQueueRole } from "../lib/access.js";
import { conflict, notFound } from "../lib/errors.js";

const projectIdParam = z.object({ projectId: z.uuid() });
const queueIdParam = z.object({ queueId: z.uuid() });

export async function queueRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db } = app;
  r.addHook("preHandler", app.authenticate);

  r.get(
    "/projects/:projectId/queues",
    { schema: { params: projectIdParam, tags: ["queues"] } },
    async (req) => {
      await requireProjectRole(db, req.userId, req.params.projectId, "member");
      const data = await db.query.queues.findMany({
        where: eq(schema.queues.projectId, req.params.projectId),
      });
      return { data };
    },
  );

  r.post(
    "/projects/:projectId/queues",
    { schema: { params: projectIdParam, body: createQueueSchema, tags: ["queues"] } },
    async (req, reply) => {
      await requireProjectRole(db, req.userId, req.params.projectId, "admin");

      const policy = await db.query.retryPolicies.findFirst({
        where: and(
          eq(schema.retryPolicies.id, req.body.retryPolicyId),
          or(
            eq(schema.retryPolicies.projectId, req.params.projectId),
            isNull(schema.retryPolicies.projectId),
          ),
        ),
      });
      if (!policy) throw notFound("Retry policy");

      const existing = await db.query.queues.findFirst({
        where: and(
          eq(schema.queues.projectId, req.params.projectId),
          eq(schema.queues.name, req.body.name),
        ),
      });
      if (existing) throw conflict("A queue with this name already exists");

      const [queue] = await db
        .insert(schema.queues)
        .values({ ...req.body, projectId: req.params.projectId })
        .returning();
      return reply.status(201).send(queue);
    },
  );

  r.get(
    "/queues/:queueId",
    { schema: { params: queueIdParam, tags: ["queues"] } },
    async (req) => {
      await requireQueueRole(db, req.userId, req.params.queueId, "member");
      const queue = await db.query.queues.findFirst({
        where: eq(schema.queues.id, req.params.queueId),
      });
      if (!queue) throw notFound("Queue");
      return queue;
    },
  );

  r.patch(
    "/queues/:queueId",
    { schema: { params: queueIdParam, body: updateQueueSchema, tags: ["queues"] } },
    async (req) => {
      await requireQueueRole(db, req.userId, req.params.queueId, "admin");
      const [queue] = await db
        .update(schema.queues)
        .set({ ...req.body, updatedAt: new Date() })
        .where(eq(schema.queues.id, req.params.queueId))
        .returning();
      return queue;
    },
  );

  r.delete(
    "/queues/:queueId",
    { schema: { params: queueIdParam, tags: ["queues"] } },
    async (req) => {
      await requireQueueRole(db, req.userId, req.params.queueId, "admin");
      await db.delete(schema.queues).where(eq(schema.queues.id, req.params.queueId));
      return { ok: true };
    },
  );

  for (const action of ["pause", "resume"] as const) {
    r.post(
      `/queues/:queueId/${action}`,
      { schema: { params: queueIdParam, tags: ["queues"] } },
      async (req) => {
        await requireQueueRole(db, req.userId, req.params.queueId, "admin");
        const [queue] = await db
          .update(schema.queues)
          .set({ isPaused: action === "pause", updatedAt: new Date() })
          .where(eq(schema.queues.id, req.params.queueId))
          .returning();
        if (!queue) throw notFound("Queue");
        return queue;
      },
    );
  }
}
