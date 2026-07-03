import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { wsChannelForProject } from "@scheduler/contracts";
import {
  CookieJar,
  createTenant,
  createTestApp,
  registerUser,
  type Tenant,
} from "./helper.js";

let app: FastifyInstance;
const ownerJar = new CookieJar();
let tenant: Tenant;

beforeAll(async () => {
  app = await createTestApp("scheduler_test_ws");
  await registerUser(app, "owner@ws.test", ownerJar, "Owner");
  tenant = await createTenant(app, ownerJar, "ws-org");
}, 60_000);

afterAll(async () => {
  await app.close();
});

describe("websocket gateway", () => {
  test("member receives project events published on Redis", async () => {
    const ws = await app.injectWS(`/api/v1/ws?projectId=${tenant.projectId}`, {
      headers: { cookie: ownerJar.header() },
    });

    const event = { type: "queue.changed", queueId: tenant.queueId };
    const received = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no ws message within 5s")), 5000);
      ws.on("message", (raw: Buffer) => {
        clearTimeout(timer);
        resolve(raw.toString());
      });
    });

    // The server subscribes asynchronously after the upgrade — republish
    // until the message lands instead of guessing a fixed delay.
    const publisher = setInterval(() => {
      void app.redis.publish(wsChannelForProject(tenant.projectId), JSON.stringify(event));
    }, 100);

    try {
      expect(JSON.parse(await received)).toEqual(event);
    } finally {
      clearInterval(publisher);
      ws.terminate();
    }
  });

  test("unauthenticated upgrade is closed with 4401", async () => {
    const ws = await app.injectWS(`/api/v1/ws?projectId=${tenant.projectId}`);
    const code = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("socket not closed within 5s")), 5000);
      ws.on("close", (closeCode: number) => {
        clearTimeout(timer);
        resolve(closeCode);
      });
    });
    expect(code).toBe(4401);
  });

  test("non-member is closed with 4403", async () => {
    const strangerJar = new CookieJar();
    await registerUser(app, "stranger@ws.test", strangerJar);
    const ws = await app.injectWS(`/api/v1/ws?projectId=${tenant.projectId}`, {
      headers: { cookie: strangerJar.header() },
    });
    const code = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("socket not closed within 5s")), 5000);
      ws.on("close", (closeCode: number) => {
        clearTimeout(timer);
        resolve(closeCode);
      });
    });
    expect(code).toBe(4403);
  });
});
