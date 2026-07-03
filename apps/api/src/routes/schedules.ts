import { asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  createScheduleSchema,
  jobTemplateSchema,
  updateScheduleSchema,
  type JobInput,
  type JobTemplate,
} from "@scheduler/contracts";
import { createJobs, nextCronRun } from "@scheduler/core";
import { schema, type Db } from "@scheduler/db";
import { requireQueueRole } from "../lib/access.js";
import { runCore, runCoreSync } from "../lib/core.js";
import { notFound } from "../lib/errors.js";
import { announceCreated, getQueueOrThrow } from "./jobs.js";

const { schedules, jobs } = schema;

const queueIdParam = z.object({ queueId: z.uuid() });
const scheduleIdParam = z.object({ scheduleId: z.uuid() });

async function getScheduleOrThrow(db: Db, scheduleId: string) {
  const schedule = await db.query.schedules.findFirst({
    where: eq(schedules.id, scheduleId),
  });
  if (!schedule) throw notFound("Schedule");
  return schedule;
}

function templateToJobInput(template: JobTemplate): JobInput {
  return {
    type: template.type,
    payload: template.payload,
    dependsOn: [],
    ...(template.priority !== undefined && { priority: template.priority }),
    ...(template.maxAttempts !== undefined && { maxAttempts: template.maxAttempts }),
  };
}

export async function scheduleRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db } = app;
  r.addHook("preHandler", app.authenticate);

  r.get(
    "/queues/:queueId/schedules",
    { schema: { params: queueIdParam, tags: ["schedules"] } },
    async (req) => {
      await requireQueueRole(db, req.userId, req.params.queueId, "member");
      const data = await db.query.schedules.findMany({
        where: eq(schedules.queueId, req.params.queueId),
        orderBy: asc(schedules.createdAt),
      });
      return { data };
    },
  );

  r.post(
    "/queues/:queueId/schedules",
    { schema: { params: queueIdParam, body: createScheduleSchema, tags: ["schedules"] } },
    async (req, reply) => {
      await requireQueueRole(db, req.userId, req.params.queueId, "admin");
      const nextRunAt = runCoreSync(() =>
        nextCronRun(req.body.cronExpression, req.body.timezone),
      );
      const [schedule] = await db
        .insert(schedules)
        .values({ ...req.body, queueId: req.params.queueId, nextRunAt })
        .returning();
      return reply.status(201).send(schedule);
    },
  );

  r.get(
    "/schedules/:scheduleId",
    { schema: { params: scheduleIdParam, tags: ["schedules"] } },
    async (req) => {
      const schedule = await getScheduleOrThrow(db, req.params.scheduleId);
      await requireQueueRole(db, req.userId, schedule.queueId, "member");
      return schedule;
    },
  );

  r.patch(
    "/schedules/:scheduleId",
    { schema: { params: scheduleIdParam, body: updateScheduleSchema, tags: ["schedules"] } },
    async (req) => {
      const existing = await getScheduleOrThrow(db, req.params.scheduleId);
      await requireQueueRole(db, req.userId, existing.queueId, "admin");

      const cron = req.body.cronExpression ?? existing.cronExpression;
      const tz = req.body.timezone ?? existing.timezone;
      const affectsNextRun =
        req.body.cronExpression !== undefined ||
        req.body.timezone !== undefined ||
        req.body.isActive !== undefined;
      const nextRunAt = affectsNextRun
        ? runCoreSync(() => nextCronRun(cron, tz))
        : undefined;

      const [schedule] = await db
        .update(schedules)
        .set({
          ...req.body,
          ...(nextRunAt !== undefined && { nextRunAt }),
          updatedAt: new Date(),
        })
        .where(eq(schedules.id, existing.id))
        .returning();
      return schedule;
    },
  );

  r.delete(
    "/schedules/:scheduleId",
    { schema: { params: scheduleIdParam, tags: ["schedules"] } },
    async (req) => {
      const existing = await getScheduleOrThrow(db, req.params.scheduleId);
      await requireQueueRole(db, req.userId, existing.queueId, "admin");
      await db.delete(schedules).where(eq(schedules.id, existing.id));
      return { ok: true };
    },
  );

  r.post(
    "/schedules/:scheduleId/toggle",
    { schema: { params: scheduleIdParam, tags: ["schedules"] } },
    async (req) => {
      const existing = await getScheduleOrThrow(db, req.params.scheduleId);
      await requireQueueRole(db, req.userId, existing.queueId, "admin");

      const activating = !existing.isActive;
      const [schedule] = await db
        .update(schedules)
        .set({
          isActive: activating,
          // Recompute from now when re-activating so missed runs are skipped
          ...(activating && {
            nextRunAt: runCoreSync(() =>
              nextCronRun(existing.cronExpression, existing.timezone),
            ),
          }),
          updatedAt: new Date(),
        })
        .where(eq(schedules.id, existing.id))
        .returning();
      return schedule;
    },
  );

  r.post(
    "/schedules/:scheduleId/run-now",
    { schema: { params: scheduleIdParam, tags: ["schedules"] } },
    async (req, reply) => {
      const schedule = await getScheduleOrThrow(db, req.params.scheduleId);
      const projectId = await requireQueueRole(db, req.userId, schedule.queueId, "admin");
      const queue = await getQueueOrThrow(db, schedule.queueId);

      const template = jobTemplateSchema.parse(schedule.jobTemplate);
      const [created] = await runCore(() =>
        createJobs(db, queue, [templateToJobInput(template)]),
      );
      if (!created) throw notFound("Job");

      // createJobs has no schedule provenance — stamp it post-insert.
      const [job] = await db
        .update(jobs)
        .set({ scheduleId: schedule.id })
        .where(eq(jobs.id, created.id))
        .returning();
      await db
        .update(schedules)
        .set({ lastEnqueuedAt: new Date(), updatedAt: new Date() })
        .where(eq(schedules.id, schedule.id));

      if (job) announceCreated(app, projectId, queue.id, [job]);
      return reply.status(201).send(job ?? created);
    },
  );
}
