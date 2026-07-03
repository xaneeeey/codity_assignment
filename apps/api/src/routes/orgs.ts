import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  addMemberSchema,
  createOrgSchema,
  updateMemberSchema,
  updateOrgSchema,
} from "@scheduler/contracts";
import { schema } from "@scheduler/db";
import { requireOrgRole } from "../lib/access.js";
import { conflict, forbidden, notFound } from "../lib/errors.js";

const orgIdParam = z.object({ orgId: z.uuid() });
const memberParams = z.object({ orgId: z.uuid(), userId: z.uuid() });

export async function orgRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db } = app;
  r.addHook("preHandler", app.authenticate);

  r.get("/", { schema: { tags: ["orgs"] } }, async (req) => {
    const rows = await db
      .select({
        id: schema.organizations.id,
        name: schema.organizations.name,
        slug: schema.organizations.slug,
        role: schema.organizationMembers.role,
      })
      .from(schema.organizationMembers)
      .innerJoin(
        schema.organizations,
        eq(schema.organizationMembers.orgId, schema.organizations.id),
      )
      .where(eq(schema.organizationMembers.userId, req.userId));
    return { data: rows };
  });

  r.post("/", { schema: { body: createOrgSchema, tags: ["orgs"] } }, async (req, reply) => {
    const created = await db.transaction(async (tx) => {
      const existing = await tx.query.organizations.findFirst({
        where: eq(schema.organizations.slug, req.body.slug),
      });
      if (existing) throw conflict("Slug is already taken");
      const [org] = await tx.insert(schema.organizations).values(req.body).returning();
      await tx.insert(schema.organizationMembers).values({
        orgId: org!.id,
        userId: req.userId,
        role: "owner",
      });
      return org!;
    });
    return reply.status(201).send(created);
  });

  r.get("/:orgId", { schema: { params: orgIdParam, tags: ["orgs"] } }, async (req) => {
    await requireOrgRole(db, req.userId, req.params.orgId, "member");
    const org = await db.query.organizations.findFirst({
      where: eq(schema.organizations.id, req.params.orgId),
    });
    if (!org) throw notFound("Organization");
    return org;
  });

  r.patch(
    "/:orgId",
    { schema: { params: orgIdParam, body: updateOrgSchema, tags: ["orgs"] } },
    async (req) => {
      await requireOrgRole(db, req.userId, req.params.orgId, "owner");
      const [org] = await db
        .update(schema.organizations)
        .set(req.body)
        .where(eq(schema.organizations.id, req.params.orgId))
        .returning();
      return org;
    },
  );

  r.get(
    "/:orgId/members",
    { schema: { params: orgIdParam, tags: ["orgs"] } },
    async (req) => {
      await requireOrgRole(db, req.userId, req.params.orgId, "member");
      const rows = await db
        .select({
          userId: schema.users.id,
          email: schema.users.email,
          name: schema.users.name,
          role: schema.organizationMembers.role,
          joinedAt: schema.organizationMembers.createdAt,
        })
        .from(schema.organizationMembers)
        .innerJoin(schema.users, eq(schema.organizationMembers.userId, schema.users.id))
        .where(eq(schema.organizationMembers.orgId, req.params.orgId));
      return { data: rows };
    },
  );

  r.post(
    "/:orgId/members",
    { schema: { params: orgIdParam, body: addMemberSchema, tags: ["orgs"] } },
    async (req, reply) => {
      await requireOrgRole(db, req.userId, req.params.orgId, "owner");
      const user = await db.query.users.findFirst({
        where: eq(schema.users.email, req.body.email),
      });
      if (!user) throw notFound("User with this email");
      const existing = await db.query.organizationMembers.findFirst({
        where: and(
          eq(schema.organizationMembers.orgId, req.params.orgId),
          eq(schema.organizationMembers.userId, user.id),
        ),
      });
      if (existing) throw conflict("User is already a member");
      await db.insert(schema.organizationMembers).values({
        orgId: req.params.orgId,
        userId: user.id,
        role: req.body.role,
      });
      return reply.status(201).send({ userId: user.id, role: req.body.role });
    },
  );

  r.patch(
    "/:orgId/members/:userId",
    { schema: { params: memberParams, body: updateMemberSchema, tags: ["orgs"] } },
    async (req) => {
      await requireOrgRole(db, req.userId, req.params.orgId, "owner");
      if (req.params.userId === req.userId) {
        throw forbidden("Owners cannot change their own role");
      }
      const [updated] = await db
        .update(schema.organizationMembers)
        .set({ role: req.body.role })
        .where(
          and(
            eq(schema.organizationMembers.orgId, req.params.orgId),
            eq(schema.organizationMembers.userId, req.params.userId),
          ),
        )
        .returning();
      if (!updated) throw notFound("Member");
      return updated;
    },
  );

  r.delete(
    "/:orgId/members/:userId",
    { schema: { params: memberParams, tags: ["orgs"] } },
    async (req) => {
      await requireOrgRole(db, req.userId, req.params.orgId, "owner");
      if (req.params.userId === req.userId) {
        throw forbidden("Owners cannot remove themselves");
      }
      await db
        .delete(schema.organizationMembers)
        .where(
          and(
            eq(schema.organizationMembers.orgId, req.params.orgId),
            eq(schema.organizationMembers.userId, req.params.userId),
          ),
        );
      return { ok: true };
    },
  );
}
