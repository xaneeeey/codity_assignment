import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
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

beforeAll(async () => {
  app = await createTestApp("scheduler_test_jobs");
  await registerUser(app, "owner@jobs.test", ownerJar, "Owner");
  await registerUser(app, "member@jobs.test", memberJar, "Member");
  asOwner = authedInject(app, ownerJar);
  asMember = authedInject(app, memberJar);
  tenant = await createTenant(app, ownerJar, "jobs-org");
  await asOwner({
    method: "POST",
    url: `/api/v1/orgs/${tenant.orgId}/members`,
    payload: { email: "member@jobs.test", role: "member" },
  });
}, 60_000);

afterAll(async () => {
  await app.close();
});

describe("job creation", () => {
  test("immediate job returns 201 queued and appears in the explorer", async () => {
    const res = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/jobs`,
      payload: { type: "echo", payload: { msg: "hi" } },
    });
    expect(res.statusCode).toBe(201);
    const job = res.json();
    expect(job.status).toBe("queued");
    expect(job.queueId).toBe(tenant.queueId);

    const list = await asOwner({
      method: "GET",
      url: `/api/v1/projects/${tenant.projectId}/jobs`,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.map((j: { id: string }) => j.id)).toContain(job.id);
  });

  test("duplicate idempotencyKey returns 200 with the SAME job", async () => {
    const payload = { type: "echo", payload: {}, idempotencyKey: "idem-1" };
    const first = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/jobs`,
      payload,
    });
    expect(first.statusCode).toBe(201);

    const second = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/jobs`,
      payload,
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().id).toBe(first.json().id);
  });

  test("delayed job (delayMs) starts as scheduled with runAt set", async () => {
    const res = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/jobs`,
      payload: { type: "sleep", payload: {}, delayMs: 60_000 },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe("scheduled");
    expect(new Date(res.json().runAt).getTime()).toBeGreaterThan(Date.now());
  });

  test("batch shares one batchId across all jobs", async () => {
    const res = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/jobs/batch`,
      payload: { jobs: [{ type: "echo" }, { type: "echo" }, { type: "sleep" }] },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.jobs).toHaveLength(3);
    for (const job of body.jobs) expect(job.batchId).toBe(body.batchId);
  });

  test("member (not just admin) can create jobs", async () => {
    const res = await asMember({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/jobs`,
      payload: { type: "echo" },
    });
    expect(res.statusCode).toBe(201);
  });
});

describe("workflows", () => {
  test("DAG: roots start queued, dependents waiting_deps", async () => {
    const res = await asOwner({
      method: "POST",
      url: `/api/v1/projects/${tenant.projectId}/workflows`,
      payload: {
        queueId: tenant.queueId,
        jobs: [
          { key: "extract", type: "echo" },
          { key: "transform", type: "echo", dependsOnKeys: ["extract"] },
          { key: "load", type: "echo", dependsOnKeys: ["transform"] },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
    const byKey = Object.fromEntries(
      res.json().jobs.map((j: { type: string; status: string }, i: number) => [i, j]),
    );
    expect(byKey[0].status).toBe("queued");
    expect(byKey[1].status).toBe("waiting_deps");
    expect(byKey[2].status).toBe("waiting_deps");

    // Enriched detail view exposes the dependency edges
    const detail = await asOwner({
      method: "GET",
      url: `/api/v1/jobs/${res.json().jobs[1].id}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().dependencies).toHaveLength(1);
    expect(detail.json().dependencies[0].id).toBe(res.json().jobs[0].id);
    expect(detail.json().queue.projectId).toBe(tenant.projectId);
  });

  test("unknown dependsOnKeys is rejected with 400", async () => {
    const res = await asOwner({
      method: "POST",
      url: `/api/v1/projects/${tenant.projectId}/workflows`,
      payload: {
        queueId: tenant.queueId,
        jobs: [{ key: "a", type: "echo", dependsOnKeys: ["ghost"] }],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
  });
});

describe("control (retry / cancel)", () => {
  test("admin can cancel a queued job", async () => {
    const created = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/jobs`,
      payload: { type: "echo" },
    });
    const res = await asOwner({
      method: "POST",
      url: `/api/v1/jobs/${created.json().id}/cancel`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("cancelled");
  });

  test("retry requires admin — member gets 403", async () => {
    const created = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/jobs`,
      payload: { type: "echo" },
    });
    await asOwner({ method: "POST", url: `/api/v1/jobs/${created.json().id}/cancel` });

    const denied = await asMember({
      method: "POST",
      url: `/api/v1/jobs/${created.json().id}/retry`,
    });
    expect(denied.statusCode).toBe(403);

    const retried = await asOwner({
      method: "POST",
      url: `/api/v1/jobs/${created.json().id}/retry`,
    });
    expect(retried.statusCode).toBe(200);
    expect(retried.json().status).toBe("queued");
    expect(retried.json().attempts).toBe(0);
  });

  test("cancelling a completed-state job is a 409 CONFLICT", async () => {
    const created = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/jobs`,
      payload: { type: "echo" },
    });
    await asOwner({ method: "POST", url: `/api/v1/jobs/${created.json().id}/cancel` });
    const again = await asOwner({
      method: "POST",
      url: `/api/v1/jobs/${created.json().id}/cancel`,
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe("CONFLICT");
  });
});

describe("explorer pagination + filters", () => {
  let pagingQueueId: string;

  beforeAll(async () => {
    const queue = await asOwner({
      method: "POST",
      url: `/api/v1/projects/${tenant.projectId}/queues`,
      payload: { name: "paging", retryPolicyId: tenant.policyId },
    });
    pagingQueueId = queue.json().id;
    await asOwner({
      method: "POST",
      url: `/api/v1/queues/${pagingQueueId}/jobs/batch`,
      payload: {
        jobs: Array.from({ length: 30 }, (_, i) => ({
          type: "paging-job",
          payload: { i },
        })),
      },
    });
  });

  test("30 jobs → page of 25 with nextCursor, then 5 with no overlap", async () => {
    const url = `/api/v1/projects/${tenant.projectId}/jobs?queueId=${pagingQueueId}`;
    const page1 = await asOwner({ method: "GET", url });
    expect(page1.statusCode).toBe(200);
    expect(page1.json().data).toHaveLength(25);
    expect(page1.json().nextCursor).toBeTruthy();

    const page2 = await asOwner({
      method: "GET",
      url: `${url}&cursor=${encodeURIComponent(page1.json().nextCursor)}`,
    });
    expect(page2.statusCode).toBe(200);
    expect(page2.json().data).toHaveLength(5);
    expect(page2.json().nextCursor).toBeNull();

    const ids1 = new Set(page1.json().data.map((j: { id: string }) => j.id));
    for (const job of page2.json().data) expect(ids1.has(job.id)).toBe(false);
  });

  test("filters by type and status", async () => {
    const byType = await asOwner({
      method: "GET",
      url: `/api/v1/projects/${tenant.projectId}/jobs?type=paging-job&limit=100`,
    });
    expect(byType.json().data).toHaveLength(30);

    const scheduled = await asOwner({
      method: "GET",
      url: `/api/v1/projects/${tenant.projectId}/jobs?status=scheduled&limit=100`,
    });
    expect(scheduled.json().data.length).toBeGreaterThan(0);
    for (const job of scheduled.json().data) expect(job.status).toBe("scheduled");
  });

  test("garbage cursor → 400 VALIDATION_ERROR", async () => {
    const res = await asOwner({
      method: "GET",
      url: `/api/v1/projects/${tenant.projectId}/jobs?cursor=not-a-cursor`,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
  });
});
