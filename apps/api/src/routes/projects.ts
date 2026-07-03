import { and, eq, isNull, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  createProjectSchema,
  createRetryPolicySchema,
  updateProjectSchema,
  updateRetryPolicySchema,
} from "@scheduler/contracts";
import { schema } from "@scheduler/db";
import { requireOrgRole, requireProjectRole } from "../lib/access.js";
import { conflict, notFound } from "../lib/errors.js";

const orgIdParam = z.object({ orgId: z.uuid() });
const projectIdParam = z.object({ projectId: z.uuid() });
const policyIdParam = z.object({ policyId: z.uuid() });

export async function projectRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db } = app;
  r.addHook("preHandler", app.authenticate);

  r.get(
    "/orgs/:orgId/projects",
    { schema: { params: orgIdParam, tags: ["projects"] } },
    async (req) => {
      await requireOrgRole(db, req.userId, req.params.orgId, "member");
      const data = await db.query.projects.findMany({
        where: eq(schema.projects.orgId, req.params.orgId),
      });
      return { data };
    },
  );

  r.post(
    "/orgs/:orgId/projects",
    { schema: { params: orgIdParam, body: createProjectSchema, tags: ["projects"] } },
    async (req, reply) => {
      await requireOrgRole(db, req.userId, req.params.orgId, "admin");
      const existing = await db.query.projects.findFirst({
        where: and(
          eq(schema.projects.orgId, req.params.orgId),
          eq(schema.projects.slug, req.body.slug),
        ),
      });
      if (existing) throw conflict("A project with this slug already exists");
      const [project] = await db
        .insert(schema.projects)
        .values({ ...req.body, orgId: req.params.orgId })
        .returning();
      return reply.status(201).send(project);
    },
  );

  r.get(
    "/projects/:projectId",
    { schema: { params: projectIdParam, tags: ["projects"] } },
    async (req) => {
      await requireProjectRole(db, req.userId, req.params.projectId, "member");
      const project = await db.query.projects.findFirst({
        where: eq(schema.projects.id, req.params.projectId),
      });
      if (!project) throw notFound("Project");
      return project;
    },
  );

  r.patch(
    "/projects/:projectId",
    { schema: { params: projectIdParam, body: updateProjectSchema, tags: ["projects"] } },
    async (req) => {
      await requireProjectRole(db, req.userId, req.params.projectId, "admin");
      const [project] = await db
        .update(schema.projects)
        .set({ ...req.body, updatedAt: new Date() })
        .where(eq(schema.projects.id, req.params.projectId))
        .returning();
      return project;
    },
  );

  r.delete(
    "/projects/:projectId",
    { schema: { params: projectIdParam, tags: ["projects"] } },
    async (req) => {
      await requireProjectRole(db, req.userId, req.params.projectId, "owner");
      await db.delete(schema.projects).where(eq(schema.projects.id, req.params.projectId));
      return { ok: true };
    },
  );

  // --- Retry policies (project-scoped; NULL project = system defaults) ---

  r.get(
    "/projects/:projectId/retry-policies",
    { schema: { params: projectIdParam, tags: ["retry-policies"] } },
    async (req) => {
      await requireProjectRole(db, req.userId, req.params.projectId, "member");
      const data = await db.query.retryPolicies.findMany({
        where: or(
          eq(schema.retryPolicies.projectId, req.params.projectId),
          isNull(schema.retryPolicies.projectId),
        ),
      });
      return { data };
    },
  );

  r.post(
    "/projects/:projectId/retry-policies",
    {
      schema: { params: projectIdParam, body: createRetryPolicySchema, tags: ["retry-policies"] },
    },
    async (req, reply) => {
      await requireProjectRole(db, req.userId, req.params.projectId, "admin");
      const [policy] = await db
        .insert(schema.retryPolicies)
        .values({ ...req.body, projectId: req.params.projectId })
        .returning();
      return reply.status(201).send(policy);
    },
  );

  r.patch(
    "/retry-policies/:policyId",
    { schema: { params: policyIdParam, body: updateRetryPolicySchema, tags: ["retry-policies"] } },
    async (req) => {
      const policy = await db.query.retryPolicies.findFirst({
        where: eq(schema.retryPolicies.id, req.params.policyId),
      });
      if (!policy || !policy.projectId) throw notFound("Retry policy"); // system defaults are immutable
      await requireProjectRole(db, req.userId, policy.projectId, "admin");
      const [updated] = await db
        .update(schema.retryPolicies)
        .set(req.body)
        .where(eq(schema.retryPolicies.id, req.params.policyId))
        .returning();
      return updated;
    },
  );

  r.delete(
    "/retry-policies/:policyId",
    { schema: { params: policyIdParam, tags: ["retry-policies"] } },
    async (req) => {
      const policy = await db.query.retryPolicies.findFirst({
        where: eq(schema.retryPolicies.id, req.params.policyId),
      });
      if (!policy || !policy.projectId) throw notFound("Retry policy");
      await requireProjectRole(db, req.userId, policy.projectId, "admin");
      const inUse = await db.query.queues.findFirst({
        where: eq(schema.queues.retryPolicyId, req.params.policyId),
      });
      if (inUse) throw conflict("Policy is in use by a queue");
      await db
        .delete(schema.retryPolicies)
        .where(eq(schema.retryPolicies.id, req.params.policyId));
      return { ok: true };
    },
  );
}
