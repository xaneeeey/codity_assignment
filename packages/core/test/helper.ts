import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { Redis } from "ioredis";
import { createDb, schema, type Db } from "@scheduler/db";
import type { Queue, RetryPolicy } from "../src/types.js";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://scheduler:scheduler@localhost:5432/scheduler";
export const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

export interface TestDb {
  db: Db;
  client: postgres.Sql;
  url: string;
}

/** Creates a fresh database, runs migrations, returns a connected client. */
export async function createTestDb(dbName: string): Promise<TestDb> {
  const admin = postgres(ADMIN_URL, { max: 1 });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.unsafe(`CREATE DATABASE ${dbName}`);
  await admin.end();

  const testUrl = new URL(ADMIN_URL);
  testUrl.pathname = `/${dbName}`;

  const dbDir = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../packages/db",
  );
  execSync("pnpm exec tsx src/migrate.ts", {
    cwd: dbDir,
    env: { ...process.env, DATABASE_URL: testUrl.href },
    stdio: "pipe",
  });

  const { db, client } = createDb(testUrl.href, { max: 15 });
  return { db, client, url: testUrl.href };
}

export function makeRedis(): Redis {
  return new Redis(REDIS_URL);
}

export interface Fixture {
  projectId: string;
  queue: Queue;
  policy: RetryPolicy;
}

export interface FixtureOverrides {
  queue?: Partial<typeof schema.queues.$inferInsert>;
  policy?: Partial<typeof schema.retryPolicies.$inferInsert>;
}

/** Seeds org → project → retry policy → queue and returns the fixture. */
export async function seedFixture(db: Db, overrides?: FixtureOverrides): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const [org] = await db
    .insert(schema.organizations)
    .values({ name: `Test Org ${suffix}`, slug: `test-org-${suffix}` })
    .returning();
  if (!org) throw new Error("org seed failed");

  const [project] = await db
    .insert(schema.projects)
    .values({ orgId: org.id, name: `Test Project ${suffix}`, slug: `proj-${suffix}` })
    .returning();
  if (!project) throw new Error("project seed failed");

  const [policy] = await db
    .insert(schema.retryPolicies)
    .values({
      projectId: project.id,
      name: `policy-${suffix}`,
      strategy: "fixed",
      maxRetries: 2,
      baseDelayMs: 0,
      maxDelayMs: 1000,
      jitter: false,
      ...overrides?.policy,
    })
    .returning();
  if (!policy) throw new Error("policy seed failed");

  const [queue] = await db
    .insert(schema.queues)
    .values({
      projectId: project.id,
      name: `queue-${suffix}`,
      retryPolicyId: policy.id,
      ...overrides?.queue,
    })
    .returning();
  if (!queue) throw new Error("queue seed failed");

  return { projectId: project.id, queue, policy };
}

/** Registers a worker row (jobs.locked_by is an FK onto workers). */
export async function seedWorker(db: Db, name = `test-worker-${randomUUID().slice(0, 8)}`) {
  const [worker] = await db
    .insert(schema.workers)
    .values({ name, maxConcurrency: 10 })
    .returning();
  if (!worker) throw new Error("worker seed failed");
  return worker;
}

/** Bulk-inserts queued jobs with deterministic created_at ordering. */
export async function seedQueuedJobs(
  db: Db,
  queueId: string,
  count: number,
  opts?: { priorities?: number[]; maxAttempts?: number },
) {
  const base = Date.now() - count * 10;
  const rows = Array.from({ length: count }, (_, i) => ({
    queueId,
    type: "echo",
    payload: { index: i },
    priority: opts?.priorities?.[i] ?? 0,
    status: "queued" as const,
    maxAttempts: opts?.maxAttempts ?? 3,
    createdAt: new Date(base + i * 10),
  }));
  return db.insert(schema.jobs).values(rows).returning();
}
