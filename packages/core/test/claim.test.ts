import { and, count, eq, inArray } from "drizzle-orm";
import { schema } from "@scheduler/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { claimJobs } from "../src/claim.js";
import {
  createTestDb,
  makeRedis,
  seedFixture,
  seedQueuedJobs,
  seedWorker,
  type TestDb,
} from "./helper.js";

const LEASE_MS = 60_000;

let testDb: TestDb;
const redis = makeRedis();

beforeAll(async () => {
  testDb = await createTestDb("scheduler_test_core_claim");
});

afterAll(async () => {
  redis.disconnect();
  await testDb.client.end();
});

describe("claimJobs", () => {
  test("10 concurrent claimers never double-claim across 200 jobs", async () => {
    // Arrange
    const { db } = testDb;
    const { queue } = await seedFixture(db);
    await seedQueuedJobs(db, queue.id, 200);
    const workers = await Promise.all(
      Array.from({ length: 10 }, (_, i) => seedWorker(db, `claimer-${i}`)),
    );

    // Act: each claimer loops until the queue is empty
    const perWorker = await Promise.all(
      workers.map(async (worker) => {
        const claimedIds: string[] = [];
        for (;;) {
          const claimed = await claimJobs(db, redis, {
            queue,
            workerId: worker.id,
            maxJobs: 10,
            leaseMs: LEASE_MS,
          });
          if (claimed.length === 0) break;
          claimedIds.push(...claimed.map((c) => c.job.id));
        }
        return claimedIds;
      }),
    );

    // Assert: every job claimed exactly once
    const allIds = perWorker.flat();
    expect(allIds.length).toBe(200);
    expect(new Set(allIds).size).toBe(200);

    const [executions] = await db
      .select({ value: count() })
      .from(schema.jobExecutions)
      .innerJoin(schema.jobs, eq(schema.jobExecutions.jobId, schema.jobs.id))
      .where(eq(schema.jobs.queueId, queue.id));
    expect(executions?.value).toBe(200);

    const distinctJobs = await db
      .selectDistinct({ jobId: schema.jobExecutions.jobId })
      .from(schema.jobExecutions)
      .innerJoin(schema.jobs, eq(schema.jobExecutions.jobId, schema.jobs.id))
      .where(eq(schema.jobs.queueId, queue.id));
    expect(distinctJobs.length).toBe(200);
  });

  test("concurrencyLimit is never overshot by racing workers", async () => {
    // Arrange
    const { db } = testDb;
    const { queue } = await seedFixture(db, { queue: { concurrencyLimit: 3 } });
    await seedQueuedJobs(db, queue.id, 20);
    const workers = await Promise.all(
      Array.from({ length: 5 }, (_, i) => seedWorker(db, `limited-${i}`)),
    );

    const activeCount = async (): Promise<number> => {
      const [row] = await db
        .select({ value: count() })
        .from(schema.jobs)
        .where(
          and(
            inArray(schema.jobs.status, ["claimed", "running"]),
            eq(schema.jobs.queueId, queue.id),
          ),
        );
      return row?.value ?? 0;
    };

    // Act + Assert: hammer claims without ever completing anything
    const ROUNDS = 4;
    for (let round = 0; round < ROUNDS; round += 1) {
      await Promise.all(
        workers.map((worker) =>
          claimJobs(db, redis, {
            queue,
            workerId: worker.id,
            maxJobs: 5,
            leaseMs: LEASE_MS,
          }),
        ),
      );
      expect(await activeCount()).toBeLessThanOrEqual(3);
    }
    expect(await activeCount()).toBe(3);
  });

  test("claims in priority DESC, created_at ASC order", async () => {
    // Arrange
    const { db } = testDb;
    const { queue } = await seedFixture(db);
    const seeded = await seedQueuedJobs(db, queue.id, 5, {
      priorities: [0, 10, 5, 10, 0],
    });
    const bySeedIndex = new Map(
      seeded.map((job) => [(job.payload as { index: number }).index, job.id]),
    );
    const worker = await seedWorker(db);

    // Act
    const claimed = await claimJobs(db, redis, {
      queue,
      workerId: worker.id,
      maxJobs: 5,
      leaseMs: LEASE_MS,
    });

    // Assert: [10 (older), 10 (newer), 5, 0 (older), 0 (newer)]
    expect(claimed.map((c) => c.job.id)).toEqual([
      bySeedIndex.get(1),
      bySeedIndex.get(3),
      bySeedIndex.get(2),
      bySeedIndex.get(0),
      bySeedIndex.get(4),
    ]);
  });

  test("returns nothing from a paused queue", async () => {
    const { db } = testDb;
    const { queue } = await seedFixture(db, { queue: { isPaused: true } });
    await seedQueuedJobs(db, queue.id, 3);
    const worker = await seedWorker(db);

    const claimed = await claimJobs(db, redis, {
      queue,
      workerId: worker.id,
      maxJobs: 5,
      leaseMs: LEASE_MS,
    });
    expect(claimed).toEqual([]);
  });

  test("rate-limited queue claims at most the granted tokens", async () => {
    const { db } = testDb;
    const { queue } = await seedFixture(db, { queue: { rateLimitPerMinute: 2 } });
    await seedQueuedJobs(db, queue.id, 10);
    const worker = await seedWorker(db);

    const first = await claimJobs(db, redis, {
      queue,
      workerId: worker.id,
      maxJobs: 10,
      leaseMs: LEASE_MS,
    });
    const second = await claimJobs(db, redis, {
      queue,
      workerId: worker.id,
      maxJobs: 10,
      leaseMs: LEASE_MS,
    });
    expect(first.length).toBe(2);
    expect(second.length).toBe(0);
  });
});
