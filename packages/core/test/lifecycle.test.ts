import { eq } from "drizzle-orm";
import { schema } from "@scheduler/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { claimJobs, type ClaimedJob } from "../src/claim.js";
import { cancelJob } from "../src/control.js";
import { redriveDlq } from "../src/dlq.js";
import { CoreError } from "../src/errors.js";
import { createJobs } from "../src/jobs.js";
import { completeJob, failJob, releaseJob } from "../src/lifecycle.js";
import { promoteScheduledJobs } from "../src/scheduler/tick.js";
import {
  createTestDb,
  makeRedis,
  seedFixture,
  seedWorker,
  type Fixture,
  type TestDb,
} from "./helper.js";

let testDb: TestDb;
const redis = makeRedis();

beforeAll(async () => {
  testDb = await createTestDb("scheduler_test_core_lifecycle");
});

afterAll(async () => {
  redis.disconnect();
  await testDb.client.end();
});

async function claimOne(fixture: Fixture, workerId: string): Promise<ClaimedJob> {
  const claimed = await claimJobs(testDb.db, redis, {
    queue: fixture.queue,
    workerId,
    maxJobs: 1,
    leaseMs: 60_000,
  });
  const first = claimed[0];
  if (!first) throw new Error("expected a claimable job");
  return first;
}

async function getJob(jobId: string) {
  const [job] = await testDb.db
    .select()
    .from(schema.jobs)
    .where(eq(schema.jobs.id, jobId));
  if (!job) throw new Error(`job ${jobId} missing`);
  return job;
}

describe("retry → DLQ → redrive", () => {
  test("job dead-letters after maxAttempts failures and can be redriven", async () => {
    // Arrange: maxRetries 2 → maxAttempts 3, zero backoff for instant retries
    const { db } = testDb;
    const fixture = await seedFixture(db);
    const worker = await seedWorker(db);
    const [job] = await createJobs(db, fixture.queue, [
      { type: "fail-n-times", payload: { failuresBeforeSuccess: 99 }, dependsOn: [] },
    ]);
    expect(job?.maxAttempts).toBe(3);

    // Act: fail all three attempts
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const claimed = await claimOne(fixture, worker.id);
      expect(claimed.job.attempts).toBe(attempt);
      await failJob(db, redis, {
        job: claimed.job,
        executionId: claimed.execution.id,
        error: { name: "Error", message: `boom ${attempt}` },
        kind: "failed",
        policy: fixture.policy,
      });
      if (attempt < 3) {
        // backoff is 0ms → the retry is immediately due
        await promoteScheduledJobs(db, redis);
      }
    }

    // Assert: dead-lettered with a DLQ row
    const dead = await getJob(job!.id);
    expect(dead.status).toBe("dead_letter");
    const [dlqRow] = await db
      .select()
      .from(schema.deadLetterJobs)
      .where(eq(schema.deadLetterJobs.jobId, dead.id));
    expect(dlqRow).toBeDefined();
    expect(dlqRow?.attempts).toBe(3);

    // Act: redrive
    const { job: fresh } = await redriveDlq(db, redis, dlqRow!.id);

    // Assert: fresh queued job, linked back, second redrive rejected
    expect(fresh.status).toBe("queued");
    expect(fresh.attempts).toBe(0);
    expect(fresh.type).toBe("fail-n-times");
    const [updatedDlq] = await db
      .select()
      .from(schema.deadLetterJobs)
      .where(eq(schema.deadLetterJobs.id, dlqRow!.id));
    expect(updatedDlq?.redrivenAsJobId).toBe(fresh.id);
    expect(updatedDlq?.redrivenAt).not.toBeNull();
    await expect(redriveDlq(db, redis, dlqRow!.id)).rejects.toThrowError(CoreError);
  });
});

describe("dependency DAG", () => {
  test("completing the root promotes all satisfied dependents", async () => {
    // Arrange: A ← B, A ← C
    const { db } = testDb;
    const fixture = await seedFixture(db);
    const worker = await seedWorker(db);
    const [jobA] = await createJobs(db, fixture.queue, [
      { type: "echo", payload: { node: "A" }, dependsOn: [] },
    ]);
    const [jobB, jobC] = await createJobs(db, fixture.queue, [
      { type: "echo", payload: { node: "B" }, dependsOn: [jobA!.id] },
      { type: "echo", payload: { node: "C" }, dependsOn: [jobA!.id] },
    ]);
    expect(jobB?.status).toBe("waiting_deps");
    expect(jobC?.status).toBe("waiting_deps");

    // Act: run A to completion
    const claimed = await claimOne(fixture, worker.id);
    expect(claimed.job.id).toBe(jobA!.id);
    await completeJob(db, redis, {
      job: claimed.job,
      executionId: claimed.execution.id,
      result: { ok: true },
    });

    // Assert: B and C promoted
    expect((await getJob(jobB!.id)).status).toBe("queued");
    expect((await getJob(jobC!.id)).status).toBe("queued");
  });

  test("dead-lettering a job transitively cancels its dependents", async () => {
    // Arrange: A ← B ← C with maxAttempts 1 (first failure is fatal)
    const { db } = testDb;
    const fixture = await seedFixture(db);
    const worker = await seedWorker(db);
    const [jobA] = await createJobs(db, fixture.queue, [
      { type: "echo", payload: {}, dependsOn: [], maxAttempts: 1 },
    ]);
    const [jobB] = await createJobs(db, fixture.queue, [
      { type: "echo", payload: {}, dependsOn: [jobA!.id] },
    ]);
    const [jobC] = await createJobs(db, fixture.queue, [
      { type: "echo", payload: {}, dependsOn: [jobB!.id] },
    ]);

    // Act
    const claimed = await claimOne(fixture, worker.id);
    await failJob(db, redis, {
      job: claimed.job,
      executionId: claimed.execution.id,
      error: { name: "Error", message: "fatal" },
      kind: "failed",
      policy: fixture.policy,
    });

    // Assert: A dead-lettered; B and C cancelled with DEPENDENCY_FAILED
    expect((await getJob(jobA!.id)).status).toBe("dead_letter");
    for (const dependent of [jobB!, jobC!]) {
      const row = await getJob(dependent.id);
      expect(row.status).toBe("cancelled");
      expect(row.lastError).toMatchObject({ code: "DEPENDENCY_FAILED" });
    }
  });

  test("cancelJob rejects running jobs and cancels waiting dependents", async () => {
    const { db } = testDb;
    const fixture = await seedFixture(db);
    const worker = await seedWorker(db);
    const [root] = await createJobs(db, fixture.queue, [
      { type: "echo", payload: {}, dependsOn: [] },
    ]);
    const [dependent] = await createJobs(db, fixture.queue, [
      { type: "echo", payload: {}, dependsOn: [root!.id] },
    ]);

    const cancelled = await cancelJob(db, redis, root!.id);
    expect(cancelled.status).toBe("cancelled");
    expect((await getJob(dependent!.id)).status).toBe("cancelled");

    // A claimed job cannot be cancelled
    const [active] = await createJobs(db, fixture.queue, [
      { type: "echo", payload: {}, dependsOn: [] },
    ]);
    await claimOne(fixture, worker.id);
    await expect(cancelJob(db, redis, active!.id)).rejects.toThrowError(CoreError);
  });
});

describe("releaseJob (graceful shutdown)", () => {
  test("requeues the job with the attempt refunded", async () => {
    const { db } = testDb;
    const fixture = await seedFixture(db);
    const worker = await seedWorker(db);
    await createJobs(db, fixture.queue, [{ type: "sleep", payload: { ms: 1 }, dependsOn: [] }]);

    const claimed = await claimOne(fixture, worker.id);
    expect(claimed.job.attempts).toBe(1);

    const released = await releaseJob(db, redis, {
      job: claimed.job,
      executionId: claimed.execution.id,
      reason: "worker shutdown",
    });

    expect(released.status).toBe("queued");
    expect(released.attempts).toBe(0);
    expect(released.lockedBy).toBeNull();
    const [execution] = await db
      .select()
      .from(schema.jobExecutions)
      .where(eq(schema.jobExecutions.id, claimed.execution.id));
    expect(execution?.status).toBe("failed");
  });
});
