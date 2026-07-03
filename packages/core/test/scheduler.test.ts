import { and, eq, sql } from "drizzle-orm";
import { schema } from "@scheduler/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { claimJobs } from "../src/claim.js";
import { createJobs } from "../src/jobs.js";
import {
  fireDueSchedules,
  markStaleWorkersOffline,
  promoteScheduledJobs,
  reapExpiredLeases,
} from "../src/scheduler/tick.js";
import {
  createTestDb,
  makeRedis,
  seedFixture,
  seedWorker,
  type TestDb,
} from "./helper.js";

let testDb: TestDb;
const redis = makeRedis();

beforeAll(async () => {
  testDb = await createTestDb("scheduler_test_core_scheduler");
});

afterAll(async () => {
  redis.disconnect();
  await testDb.client.end();
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("lease reaper", () => {
  test("expired lease marks the execution lost and requeues the job", async () => {
    // Arrange: claim with a 200ms lease and never heartbeat
    const { db } = testDb;
    const fixture = await seedFixture(db);
    const worker = await seedWorker(db);
    const [job] = await createJobs(db, fixture.queue, [
      { type: "sleep", payload: { ms: 60_000 }, dependsOn: [] },
    ]);
    const claimed = await claimJobs(db, redis, {
      queue: fixture.queue,
      workerId: worker.id,
      maxJobs: 1,
      leaseMs: 200,
    });
    expect(claimed.length).toBe(1);

    // Act
    await sleep(300);
    const reaped = await reapExpiredLeases(db, redis);
    expect(reaped).toBe(1);

    // Assert: execution lost, job routed through the retry decision
    const [execution] = await db
      .select()
      .from(schema.jobExecutions)
      .where(eq(schema.jobExecutions.jobId, job!.id));
    expect(execution?.status).toBe("lost");

    const [reapedJob] = await db
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.id, job!.id));
    expect(["scheduled", "queued"]).toContain(reapedJob?.status);
    expect(reapedJob?.lockedBy).toBeNull();

    // ...and another worker can pick it up after promotion (backoff = 0ms)
    await promoteScheduledJobs(db, redis);
    const other = await seedWorker(db);
    const reclaimed = await claimJobs(db, redis, {
      queue: fixture.queue,
      workerId: other.id,
      maxJobs: 1,
      leaseMs: 60_000,
    });
    expect(reclaimed.length).toBe(1);
    expect(reclaimed[0]?.job.id).toBe(job!.id);
    expect(reclaimed[0]?.job.attempts).toBe(2);
  });
});

describe("cron schedules", () => {
  test("two racing ticks fire a due schedule exactly once", async () => {
    // Arrange: a schedule that has been due for a minute
    const { db } = testDb;
    const fixture = await seedFixture(db);
    const [schedule] = await db
      .insert(schema.schedules)
      .values({
        queueId: fixture.queue.id,
        name: "every-5-min",
        cronExpression: "*/5 * * * *",
        timezone: "UTC",
        jobTemplate: { type: "echo", payload: { from: "cron" } },
        isActive: true,
        nextRunAt: sql`now() - interval '1 minute'`,
      })
      .returning();

    // Act: dual schedulers race on the same tick
    const [first, second] = await Promise.all([
      fireDueSchedules(db, redis),
      fireDueSchedules(db, redis),
    ]);

    // Assert: exactly ONE job spawned (SKIP LOCKED)
    expect(first.length + second.length).toBe(1);
    const spawned = await db
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.scheduleId, schedule!.id));
    expect(spawned.length).toBe(1);
    expect(spawned[0]?.status).toBe("queued");
    expect(spawned[0]?.type).toBe("echo");

    // nextRunAt advanced into the future; lastEnqueuedAt stamped
    const [updated] = await db
      .select()
      .from(schema.schedules)
      .where(eq(schema.schedules.id, schedule!.id));
    expect(updated?.nextRunAt?.getTime()).toBeGreaterThan(Date.now());
    expect(updated?.lastEnqueuedAt).not.toBeNull();
  });

  test("due delayed jobs are promoted to queued", async () => {
    const { db } = testDb;
    const fixture = await seedFixture(db);
    const [job] = await createJobs(db, fixture.queue, [
      { type: "echo", payload: {}, delayMs: 1, dependsOn: [] },
    ]);
    expect(job?.status).toBe("scheduled");

    await sleep(20);
    const promoted = await promoteScheduledJobs(db, redis);
    expect(promoted.some((p) => p.id === job!.id)).toBe(true);

    const [row] = await db
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.id, job!.id));
    expect(row?.status).toBe("queued");
    expect(row?.runAt).toBeNull();
  });
});

describe("worker liveness", () => {
  test("silent workers are marked offline after 60s", async () => {
    const { db } = testDb;
    const stale = await seedWorker(db, "stale-worker");
    const fresh = await seedWorker(db, "fresh-worker");
    await db
      .update(schema.workers)
      .set({ lastHeartbeatAt: sql`now() - interval '2 minutes'` })
      .where(eq(schema.workers.id, stale.id));

    const marked = await markStaleWorkersOffline(db, redis);
    expect(marked).toBeGreaterThanOrEqual(1);

    const [staleRow] = await db
      .select()
      .from(schema.workers)
      .where(eq(schema.workers.id, stale.id));
    expect(staleRow?.status).toBe("offline");
    expect(staleRow?.stoppedAt).not.toBeNull();

    const [freshRow] = await db
      .select()
      .from(schema.workers)
      .where(and(eq(schema.workers.id, fresh.id), eq(schema.workers.status, "online")));
    expect(freshRow).toBeDefined();
  });
});
