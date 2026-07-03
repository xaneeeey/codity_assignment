import { eq } from "drizzle-orm";
import { schema } from "@scheduler/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CoreError } from "../src/errors.js";
import { createJob, createJobs, createWorkflow } from "../src/jobs.js";
import { createBufferedLogger, handlers } from "../src/handlers/index.js";
import { createTestDb, makeRedis, seedFixture, type TestDb } from "./helper.js";

let testDb: TestDb;
const redis = makeRedis();

beforeAll(async () => {
  testDb = await createTestDb("scheduler_test_core_jobs");
});

afterAll(async () => {
  redis.disconnect();
  await testDb.client.end();
});

describe("createJob / createJobs", () => {
  test("applies queue defaults and retry-policy maxAttempts", async () => {
    const { db } = testDb;
    const { queue } = await seedFixture(db, { queue: { defaultPriority: 7 } });
    const [job] = await createJobs(db, queue, [
      { type: "echo", payload: { a: 1 }, dependsOn: [] },
    ]);
    expect(job?.priority).toBe(7);
    expect(job?.maxAttempts).toBe(3); // maxRetries 2 + 1
    expect(job?.status).toBe("queued");
  });

  test("duplicate idempotencyKey returns the existing job (created=false)", async () => {
    const { db } = testDb;
    const { queue } = await seedFixture(db);
    const input = {
      type: "echo",
      payload: { v: 1 },
      idempotencyKey: "dedupe-1",
      dependsOn: [],
    };
    const first = await createJob(db, queue, input);
    const second = await createJob(db, queue, { ...input, payload: { v: 2 } });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.job.id).toBe(first.job.id);
    expect(second.job.payload).toEqual({ v: 1 });
  });

  test("delayMs schedules the job; batchId is stamped", async () => {
    const { db } = testDb;
    const { queue } = await seedFixture(db);
    const batchId = crypto.randomUUID();
    const [job] = await createJobs(
      db,
      queue,
      [{ type: "echo", payload: {}, delayMs: 60_000, dependsOn: [] }],
      { batchId },
    );
    expect(job?.status).toBe("scheduled");
    expect(job?.runAt?.getTime()).toBeGreaterThan(Date.now());
    expect(job?.batchId).toBe(batchId);
  });

  test("rejects dependsOn jobs from another project", async () => {
    const { db } = testDb;
    const fixtureA = await seedFixture(db);
    const fixtureB = await seedFixture(db);
    const [foreign] = await createJobs(db, fixtureB.queue, [
      { type: "echo", payload: {}, dependsOn: [] },
    ]);
    await expect(
      createJobs(db, fixtureA.queue, [
        { type: "echo", payload: {}, dependsOn: [foreign!.id] },
      ]),
    ).rejects.toThrowError(CoreError);
  });

  test("dependsOn on an already-completed job queues immediately", async () => {
    const { db } = testDb;
    const { queue } = await seedFixture(db);
    const [dep] = await createJobs(db, queue, [
      { type: "echo", payload: {}, dependsOn: [] },
    ]);
    await db
      .update(schema.jobs)
      .set({ status: "completed" })
      .where(eq(schema.jobs.id, dep!.id));
    const [job] = await createJobs(db, queue, [
      { type: "echo", payload: {}, dependsOn: [dep!.id] },
    ]);
    expect(job?.status).toBe("queued");
  });
});

describe("createWorkflow", () => {
  test("inserts a DAG topologically in one transaction", async () => {
    const { db } = testDb;
    const { queue } = await seedFixture(db);
    const jobs = await createWorkflow(db, queue, [
      { key: "c", type: "echo", payload: {}, dependsOnKeys: ["a", "b"] },
      { key: "a", type: "echo", payload: {}, dependsOnKeys: [] },
      { key: "b", type: "echo", payload: {}, dependsOnKeys: ["a"] },
    ]);
    // Returned in input order: [c, a, b]
    expect(jobs.map((j) => j.status)).toEqual(["waiting_deps", "queued", "waiting_deps"]);

    const depRows = await db
      .select()
      .from(schema.jobDependencies)
      .where(eq(schema.jobDependencies.jobId, jobs[0]!.id));
    expect(depRows.length).toBe(2);
  });

  test("rejects a cyclic workflow", async () => {
    const { db } = testDb;
    const { queue } = await seedFixture(db);
    await expect(
      createWorkflow(db, queue, [
        { key: "a", type: "echo", payload: {}, dependsOnKeys: ["b"] },
        { key: "b", type: "echo", payload: {}, dependsOnKeys: ["a"] },
      ]),
    ).rejects.toThrowError(CoreError);
  });
});

describe("built-in handlers", () => {
  const baseCtx = (payload: Record<string, unknown>, attempt = 1) => {
    const { logger, drain } = createBufferedLogger();
    return {
      ctx: {
        payload,
        jobId: "test-job",
        attempt,
        logger,
        signal: new AbortController().signal,
      },
      drain,
    };
  };

  test("echo returns its payload", async () => {
    const { ctx } = baseCtx({ hello: "world" });
    await expect(handlers.get("echo")!(ctx)).resolves.toEqual({ hello: "world" });
  });

  test("sleep resolves after ms and rejects on abort", async () => {
    const { ctx } = baseCtx({ ms: 10 });
    await expect(handlers.get("sleep")!(ctx)).resolves.toEqual({ sleptMs: 10 });

    const abort = new AbortController();
    const { logger } = createBufferedLogger();
    const pending = handlers.get("sleep")!({
      payload: { ms: 5_000 },
      jobId: "j",
      attempt: 1,
      logger,
      signal: abort.signal,
    });
    abort.abort(new Error("stop"));
    await expect(pending).rejects.toThrow("stop");
  });

  test("fail-n-times throws until attempts exceed the threshold", async () => {
    const failing = baseCtx({ failuresBeforeSuccess: 2 }, 2);
    await expect(handlers.get("fail-n-times")!(failing.ctx)).rejects.toThrow();
    const succeeding = baseCtx({ failuresBeforeSuccess: 2 }, 3);
    await expect(handlers.get("fail-n-times")!(succeeding.ctx)).resolves.toEqual({
      succeededOnAttempt: 3,
    });
  });

  test("buffered logger drains collected rows", () => {
    const { logger, drain } = createBufferedLogger();
    logger.info("one");
    logger.error("two", { code: 500 });
    expect(drain()).toEqual([
      { level: "info", message: "one" },
      { level: "error", message: "two", context: { code: 500 } },
    ]);
  });
});
