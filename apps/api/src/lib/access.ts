import { and, eq } from "drizzle-orm";
import type { Db } from "@scheduler/db";
import { schema } from "@scheduler/db";
import type { OrgRole } from "@scheduler/contracts";
import { forbidden, notFound } from "./errors.js";

const ROLE_RANK: Record<OrgRole, number> = { member: 0, admin: 1, owner: 2 };

/** Throws FORBIDDEN unless the user has at least `minRole` in the org. */
export async function requireOrgRole(
  db: Db,
  userId: string,
  orgId: string,
  minRole: OrgRole,
): Promise<OrgRole> {
  const membership = await db.query.organizationMembers.findFirst({
    where: and(
      eq(schema.organizationMembers.orgId, orgId),
      eq(schema.organizationMembers.userId, userId),
    ),
  });
  if (!membership) throw notFound("Organization");
  if (ROLE_RANK[membership.role] < ROLE_RANK[minRole]) {
    throw forbidden(`Requires ${minRole} role`);
  }
  return membership.role;
}

export async function orgIdForProject(db: Db, projectId: string): Promise<string> {
  const project = await db.query.projects.findFirst({
    where: eq(schema.projects.id, projectId),
    columns: { orgId: true },
  });
  if (!project) throw notFound("Project");
  return project.orgId;
}

export async function projectIdForQueue(db: Db, queueId: string): Promise<string> {
  const queue = await db.query.queues.findFirst({
    where: eq(schema.queues.id, queueId),
    columns: { projectId: true },
  });
  if (!queue) throw notFound("Queue");
  return queue.projectId;
}

export async function requireProjectRole(
  db: Db,
  userId: string,
  projectId: string,
  minRole: OrgRole,
) {
  const orgId = await orgIdForProject(db, projectId);
  await requireOrgRole(db, userId, orgId, minRole);
  return orgId;
}

export async function requireQueueRole(
  db: Db,
  userId: string,
  queueId: string,
  minRole: OrgRole,
) {
  const projectId = await projectIdForQueue(db, queueId);
  await requireProjectRole(db, userId, projectId, minRole);
  return projectId;
}
