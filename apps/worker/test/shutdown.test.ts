import { execSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inArray } from "drizzle-orm";
import postgres from "postgres";
import { createDb, schema, type Db } from "@scheduler/db";
import { afterAll, beforeAll, expect, test } from "vitest";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://scheduler:scheduler@localhost:5432/scheduler";
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const DB_NAME = "scheduler_test_worker_shutdown";

const workerDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbDir = path.join(workerDir, "../../packages/db");

let db: Db;
let client: postgres.Sql;
let testUrl: string;
let child: ChildProcess | null = null;

beforeAll(async () => {
  const admin = postgres(ADMIN_URL, { max: 1 });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  await admin.unsafe(`CREATE DATABASE ${DB_NAME}`);
  await admin.end();

  const url = new URL(ADMIN_URL);
  url.pathname = `/${DB_NAME}`;
  testUrl = url.href;
  execSync("pnpm exec tsx src/migrate.ts", {
    cwd: dbDir,
    env: { ...process.env, DATABASE_URL: testUrl },
    stdio: "pipe",
  });
  ({ db, client } = createDb(testUrl, { max: 5 }));
});

afterAll(async () => {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  await client.end();
});

async function seedQueueWithSleepJobs(): Promise<{ queueId: string }> {
  const suffix = randomUUID().slice(0, 8);
  const [org] = await db
    .insert(schema.organizations)
    .values({ name: "e2e", slug: `e2e-${suffix}` })
    .returning();
  const [project] = await db
    .insert(schema.projects)
    .values({ orgId: org!.id, name: "e2e", slug: `e2e-${suffix}` })
    .returning();
  const [policy] = await db
    .insert(schema.retryPolicies)
    .values({
      projectId: project!.id,
      name: "e2e",
      strategy: "fixed",
      baseDelayMs: 0,
      jitter: false,
    })
    .returning();
  const [queue] = await db
    .insert(schema.queues)
    .values({ projectId: project!.id, name: `e2e-${suffix}`, retryPolicyId: policy!.id })
    .returning();

  await db.insert(schema.jobs).values(
    Array.from({ length: 2 }, () => ({
      queueId: queue!.id,
      type: "sleep",
      payload: { ms: 60_000 }, // far longer than the grace period
      status: "queued" as const,
      maxAttempts: 3,
    })),
  );
  return { queueId: queue!.id };
}

async function waitFor(
  predicate: () => Promise<boolean>,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

test("SIGTERM mid-flight drains: no claimed jobs remain, worker goes offline", async () => {
  // Arrange
  await seedQueueWithSleepJobs();

  // Spawn node directly (single process) so SIGTERM reaches the worker itself
  child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: workerDir,
    env: {
      ...process.env,
      DATABASE_URL: testUrl,
      REDIS_URL,
      WORKER_CONCURRENCY: "2",
      WORKER_QUEUES: "",
      SCHEDULER_ENABLED: "false",
      SHUTDOWN_GRACE_MS: "1000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));

  const exited = new Promise<number | null>((resolve) => {
    child?.once("exit", (code) => resolve(code));
  });

  // Wait until both sleep jobs are in-flight
  await waitFor(
    async () => {
      const running = await db
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(inArray(schema.jobs.status, ["claimed", "running"]));
      return running.length === 2;
    },
    15_000,
    "jobs to be claimed/running",
  ).catch((err: unknown) => {
    throw new Error(`${String(err)}\nworker output:\n${output.join("")}`);
  });

  // Act: interrupt mid-flight
  child.kill("SIGTERM");
  const exitCode = await Promise.race([
    exited,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000)),
  ]);

  // Assert: clean exit, nothing left claimed/running, attempts refunded
  expect(exitCode, `worker output:\n${output.join("")}`).toBe(0);

  const leftover = await db
    .select()
    .from(schema.jobs)
    .where(inArray(schema.jobs.status, ["claimed", "running"]));
  expect(leftover).toEqual([]);

  const requeued = await db
    .select()
    .from(schema.jobs)
    .where(inArray(schema.jobs.status, ["queued"]));
  expect(requeued.length).toBe(2);
  for (const job of requeued) {
    expect(job.attempts).toBe(0);
    expect(job.lockedBy).toBeNull();
  }

  const [worker] = await db.select().from(schema.workers);
  expect(worker?.status).toBe("offline");
  expect(worker?.stoppedAt).not.toBeNull();
});
