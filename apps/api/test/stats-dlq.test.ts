import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { schema } from "@scheduler/db";
import {
  CookieJar,
  authedInject,
  createTenant,
  createTestApp,
  registerUser,
  type Tenant,
} from "./helper.js";

let app: FastifyInstance;
const ownerJar = new CookieJar();
const memberJar = new CookieJar();
let tenant: Tenant;
let asOwner: ReturnType<typeof authedInject>;
let asMember: ReturnType<typeof authedInject>;
let dlqId: string;
let deadJobId: string;

async function seedDeadLetterJob(type: string): Promise<{ jobId: string; dlqId: string }> {
  const [job] = await app.db
    .insert(schema.jobs)
    .values({
      queueId: tenant.queueId,
      type,
      payload: { n: 1 },
      status: "dead_letter",
      attempts: 3,
      maxAttempts: 3,
      lastError: { message: "kaboom" },
    })
    .returning();
  const [entry] = await app.db
    .insert(schema.deadLetterJobs)
    .values({
      jobId: job!.id,
      queueId: tenant.queueId,
      payload: { n: 1 },
      error: { message: "kaboom" },
      attempts: 3,
    })
    .returning();
  return { jobId: job!.id, dlqId: entry!.id };
}

beforeAll(async () => {
  app = await createTestApp("scheduler_test_stats_dlq");
  await registerUser(app, "owner@stats.test", ownerJar, "Owner");
  await registerUser(app, "member@stats.test", memberJar, "Member");
  asOwner = authedInject(app, ownerJar);
  asMember = authedInject(app, memberJar);
  tenant = await createTenant(app, ownerJar, "stats-org");
  await asOwner({
    method: "POST",
    url: `/api/v1/orgs/${tenant.orgId}/members`,
    payload: { email: "member@stats.test", role: "member" },
  });

  // 3 queued via the API
  for (let i = 0; i < 3; i++) {
    await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/jobs`,
      payload: { type: "echo", payload: { i } },
    });
  }
  // 2 completed + 1 failed seeded directly
  const [completedJob] = await app.db
    .insert(schema.jobs)
    .values([
      { queueId: tenant.queueId, type: "echo", status: "completed", maxAttempts: 3, attempts: 1 },
      { queueId: tenant.queueId, type: "echo", status: "completed", maxAttempts: 3, attempts: 1 },
    ])
    .returning();
  await app.db.insert(schema.jobs).values({
    queueId: tenant.queueId,
    type: "echo",
    status: "failed",
    maxAttempts: 3,
    attempts: 3,
  });
  // One succeeded execution finished just now (feeds throughput + aggregates)
  await app.db.insert(schema.jobExecutions).values({
    jobId: completedJob!.id,
    attempt: 1,
    status: "succeeded",
    startedAt: new Date(Date.now() - 1000),
    finishedAt: new Date(),
    durationMs: 120,
  });
  // One dead-letter job with a DLQ entry
  const seeded = await seedDeadLetterJob("boom");
  dlqId = seeded.dlqId;
  deadJobId = seeded.jobId;
}, 60_000);

afterAll(async () => {
  await app.close();
});

describe("stats overview", () => {
  test("countsByStatus, queue depth, throughput, aggregates, dlqCount", async () => {
    const res = await asOwner({
      method: "GET",
      url: `/api/v1/projects/${tenant.projectId}/stats/overview`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.countsByStatus.queued).toBe(3);
    expect(body.countsByStatus.completed).toBe(2);
    expect(body.countsByStatus.failed).toBe(1);
    expect(body.countsByStatus.dead_letter).toBe(1);
    expect(body.countsByStatus.running).toBe(0);

    const queue = body.queues.find((q: { queueId: string }) => q.queueId === tenant.queueId);
    expect(queue).toBeDefined();
    expect(queue.depth).toEqual({ queued: 3, scheduled: 0, claimed: 0, running: 0 });

    expect(body.throughput).toHaveLength(60);
    const completedSum = body.throughput.reduce(
      (acc: number, b: { completed: number }) => acc + b.completed,
      0,
    );
    expect(completedSum).toBe(1);

    expect(body.successRate).toBe(1);
    expect(body.avgDurationMs).toBe(120);
    expect(body.activeWorkers).toBe(0);
    expect(body.dlqCount).toBe(1);
  });

  test("queue stats returns full depth map", async () => {
    const res = await asOwner({ method: "GET", url: `/api/v1/queues/${tenant.queueId}/stats` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.depth.queued).toBe(3);
    expect(body.depth.completed).toBe(2);
    expect(body.depth.failed).toBe(1);
    expect(body.depth.dead_letter).toBe(1);
    expect(body.depth.cancelled).toBe(0);
    expect(body.successRate).toBe(1);
  });

  test("stats require project membership", async () => {
    const outsiderJar = new CookieJar();
    await registerUser(app, "outsider@stats.test", outsiderJar);
    const res = await authedInject(app, outsiderJar)({
      method: "GET",
      url: `/api/v1/projects/${tenant.projectId}/stats/overview`,
    });
    expect(res.statusCode).toBe(404); // no existence leak
  });
});

describe("dlq", () => {
  test("list is enriched with jobType and queueName", async () => {
    const res = await asOwner({
      method: "GET",
      url: `/api/v1/projects/${tenant.projectId}/dlq`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({
      id: dlqId,
      jobId: deadJobId,
      jobType: "boom",
      queueName: "default",
      redrivenAt: null,
    });
    expect(body.nextCursor).toBeNull();
  });

  test("redrive requires admin — member gets 403", async () => {
    const res = await asMember({ method: "POST", url: `/api/v1/dlq/${dlqId}/redrive` });
    expect(res.statusCode).toBe(403);
  });

  test("redrive creates a FRESH queued job and links it back", async () => {
    const res = await asOwner({ method: "POST", url: `/api/v1/dlq/${dlqId}/redrive` });
    expect(res.statusCode).toBe(201);
    const { job } = res.json();
    expect(job.id).not.toBe(deadJobId);
    expect(job.status).toBe("queued");
    expect(job.attempts).toBe(0);
    expect(job.type).toBe("boom");

    const list = await asOwner({
      method: "GET",
      url: `/api/v1/projects/${tenant.projectId}/dlq`,
    });
    expect(list.json().data[0].redrivenAsJobId).toBe(job.id);

    // dlqCount only counts entries not yet redriven
    const stats = await asOwner({
      method: "GET",
      url: `/api/v1/projects/${tenant.projectId}/stats/overview`,
    });
    expect(stats.json().dlqCount).toBe(0);
  });

  test("second redrive of the same entry is a 409", async () => {
    const res = await asOwner({ method: "POST", url: `/api/v1/dlq/${dlqId}/redrive` });
    expect(res.statusCode).toBe(409);
  });

  test("redrive-batch redrives fresh entries and skips already-redriven ones", async () => {
    const extra = await seedDeadLetterJob("boom-batch");
    const res = await asOwner({
      method: "POST",
      url: "/api/v1/dlq/redrive-batch",
      payload: { ids: [extra.dlqId, dlqId] },
    });
    expect(res.statusCode).toBe(200);
    const { data } = res.json();
    expect(data).toHaveLength(1);
    expect(data[0].dlqId).toBe(extra.dlqId);
    expect(data[0].jobId).toBeTruthy();
  });
});
