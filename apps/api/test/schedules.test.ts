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
let tenant: Tenant;
let asOwner: ReturnType<typeof authedInject>;

beforeAll(async () => {
  app = await createTestApp("scheduler_test_schedules");
  await registerUser(app, "owner@schedules.test", ownerJar, "Owner");
  asOwner = authedInject(app, ownerJar);
  tenant = await createTenant(app, ownerJar, "schedules-org");
}, 60_000);

afterAll(async () => {
  await app.close();
});

describe("schedules", () => {
  test("create with valid cron computes a future nextRunAt", async () => {
    const res = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/schedules`,
      payload: {
        name: "every-5m",
        cronExpression: "*/5 * * * *",
        timezone: "UTC",
        jobTemplate: { type: "echo", payload: { hello: "cron" } },
      },
    });
    expect(res.statusCode).toBe(201);
    const schedule = res.json();
    expect(schedule.isActive).toBe(true);
    expect(new Date(schedule.nextRunAt).getTime()).toBeGreaterThan(Date.now());
  });

  test("invalid cron expression is rejected with 400", async () => {
    const res = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/schedules`,
      payload: {
        name: "broken",
        cronExpression: "not a cron",
        jobTemplate: { type: "echo" },
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    expect(res.json().error.message).toContain("cron");
  });

  test("toggle flips isActive and recomputes nextRunAt on re-activation", async () => {
    const created = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/schedules`,
      payload: {
        name: "toggler",
        cronExpression: "0 * * * *",
        jobTemplate: { type: "echo" },
      },
    });
    const id = created.json().id;

    const off = await asOwner({ method: "POST", url: `/api/v1/schedules/${id}/toggle` });
    expect(off.statusCode).toBe(200);
    expect(off.json().isActive).toBe(false);

    const on = await asOwner({ method: "POST", url: `/api/v1/schedules/${id}/toggle` });
    expect(on.json().isActive).toBe(true);
    expect(new Date(on.json().nextRunAt).getTime()).toBeGreaterThan(Date.now());
  });

  test("PATCH with a new cron recomputes nextRunAt", async () => {
    const created = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/schedules`,
      payload: {
        name: "patchable",
        cronExpression: "0 0 * * *",
        jobTemplate: { type: "echo" },
      },
    });
    const res = await asOwner({
      method: "PATCH",
      url: `/api/v1/schedules/${created.json().id}`,
      payload: { cronExpression: "*/1 * * * *" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().cronExpression).toBe("*/1 * * * *");
    const nextRun = new Date(res.json().nextRunAt).getTime();
    expect(nextRun - Date.now()).toBeLessThanOrEqual(60_000);
  });

  test("run-now spawns a job stamped with the scheduleId", async () => {
    const created = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/schedules`,
      payload: {
        name: "runner",
        cronExpression: "0 0 1 1 *",
        jobTemplate: { type: "echo", payload: { from: "run-now" }, priority: 7 },
      },
    });
    const scheduleId = created.json().id;

    const res = await asOwner({
      method: "POST",
      url: `/api/v1/schedules/${scheduleId}/run-now`,
    });
    expect(res.statusCode).toBe(201);
    const job = res.json();
    expect(job.scheduleId).toBe(scheduleId);
    expect(job.status).toBe("queued");
    expect(job.priority).toBe(7);

    const filtered = await asOwner({
      method: "GET",
      url: `/api/v1/projects/${tenant.projectId}/jobs?scheduleId=${scheduleId}`,
    });
    expect(filtered.json().data.map((j: { id: string }) => j.id)).toContain(job.id);
  });

  test("delete removes the schedule", async () => {
    const created = await asOwner({
      method: "POST",
      url: `/api/v1/queues/${tenant.queueId}/schedules`,
      payload: {
        name: "doomed",
        cronExpression: "0 0 * * 0",
        jobTemplate: { type: "echo" },
      },
    });
    const id = created.json().id;
    const del = await asOwner({ method: "DELETE", url: `/api/v1/schedules/${id}` });
    expect(del.statusCode).toBe(200);
    const gone = await asOwner({ method: "GET", url: `/api/v1/schedules/${id}` });
    expect(gone.statusCode).toBe(404);
  });
});
