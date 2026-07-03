import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { CookieJar, TEST_PW, authedInject, createTestApp, registerUser } from "./helper.js";

const WRONG_PW = `${TEST_PW}-wrong`;
let app: FastifyInstance;

beforeAll(async () => {
  app = await createTestApp("scheduler_test_auth");
}, 60_000);

afterAll(async () => {
  await app.close();
});

describe("auth", () => {
  test("register sets httpOnly cookies and returns the user", async () => {
    const jar = new CookieJar();
    const res = await registerUser(app, "alice@example.com", jar, "Alice");

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ email: "alice@example.com", name: "Alice" });

    const setCookies = res.headers["set-cookie"] as string[];
    expect(setCookies.some((c) => c.startsWith("access_token=") && c.includes("HttpOnly"))).toBe(true);
    expect(setCookies.some((c) => c.startsWith("refresh_token=") && c.includes("HttpOnly"))).toBe(true);
  });

  test("duplicate email returns 409 CONFLICT envelope", async () => {
    const jar = new CookieJar();
    const res = await registerUser(app, "alice@example.com", jar);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("CONFLICT");
  });

  test("login with wrong password returns 401 without revealing which field failed", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: "alice@example.com", password: WRONG_PW },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.message).toBe("Invalid email or password");
  });

  test("login normalizes email case", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: "ALICE@example.com", password: TEST_PW },
    });
    expect(res.statusCode).toBe(200);
  });

  test("/me requires authentication", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/auth/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
  });

  test("/me returns the current user with a valid cookie", async () => {
    const jar = new CookieJar();
    await registerUser(app, "bob@example.com", jar, "Bob");
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: jar.header() },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().email).toBe("bob@example.com");
  });

  test("mutating request without x-csrf header is rejected", async () => {
    const jar = new CookieJar();
    await registerUser(app, "carol@example.com", jar);
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/orgs",
      headers: { cookie: jar.header() },
      payload: { name: "No CSRF", slug: "no-csrf" },
    });
    expect(res.statusCode).toBe(403);
  });

  test("refresh rotates tokens", async () => {
    const jar = new CookieJar();
    await registerUser(app, "dave@example.com", jar);
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: jar.header(), "x-csrf": "1" },
    });
    expect(res.statusCode).toBe(200);
    const setCookies = res.headers["set-cookie"] as string[];
    expect(setCookies.some((c) => c.startsWith("access_token="))).toBe(true);
    expect(setCookies.some((c) => c.startsWith("refresh_token="))).toBe(true);
  });

  test("invalid body returns 400 VALIDATION_ERROR with field details", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: "not-an-email", password: "x", name: "" },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.details.length).toBeGreaterThan(0);
  });
});

describe("rbac", () => {
  const ownerJar = new CookieJar();
  const memberJar = new CookieJar();
  const outsiderJar = new CookieJar();
  let orgId: string;
  let projectId: string;
  let policyId: string;

  beforeAll(async () => {
    await registerUser(app, "owner@rbac.test", ownerJar, "Owner");
    await registerUser(app, "member@rbac.test", memberJar, "Member");
    await registerUser(app, "outsider@rbac.test", outsiderJar, "Outsider");
    const asOwner = authedInject(app, ownerJar);

    const org = await asOwner({
      method: "POST",
      url: "/api/v1/orgs",
      payload: { name: "RBAC Org", slug: "rbac-org" },
    });
    orgId = org.json().id;

    await asOwner({
      method: "POST",
      url: `/api/v1/orgs/${orgId}/members`,
      payload: { email: "member@rbac.test", role: "member" },
    });

    const project = await asOwner({
      method: "POST",
      url: `/api/v1/orgs/${orgId}/projects`,
      payload: { name: "App", slug: "app" },
    });
    projectId = project.json().id;

    const policy = await asOwner({
      method: "POST",
      url: `/api/v1/projects/${projectId}/retry-policies`,
      payload: { name: "P", strategy: "fixed", maxRetries: 1, baseDelayMs: 100, maxDelayMs: 100 },
    });
    policyId = policy.json().id;
  });

  test("member can read queues but cannot create them", async () => {
    const asMember = authedInject(app, memberJar);
    const list = await asMember({ method: "GET", url: `/api/v1/projects/${projectId}/queues` });
    expect(list.statusCode).toBe(200);

    const create = await asMember({
      method: "POST",
      url: `/api/v1/projects/${projectId}/queues`,
      payload: { name: "q1", retryPolicyId: policyId },
    });
    expect(create.statusCode).toBe(403);
    expect(create.json().error.code).toBe("FORBIDDEN");
  });

  test("owner can create queues and pause them", async () => {
    const asOwner = authedInject(app, ownerJar);
    const create = await asOwner({
      method: "POST",
      url: `/api/v1/projects/${projectId}/queues`,
      payload: { name: "q1", retryPolicyId: policyId, concurrencyLimit: 3 },
    });
    expect(create.statusCode).toBe(201);
    const queueId = create.json().id;

    const pause = await asOwner({ method: "POST", url: `/api/v1/queues/${queueId}/pause` });
    expect(pause.statusCode).toBe(200);
    expect(pause.json().isPaused).toBe(true);
  });

  test("outsider gets 404 (not 403) for orgs they don't belong to — no existence leak", async () => {
    const asOutsider = authedInject(app, outsiderJar);
    const res = await asOutsider({ method: "GET", url: `/api/v1/orgs/${orgId}` });
    expect(res.statusCode).toBe(404);
  });

  test("member cannot manage org members", async () => {
    const asMember = authedInject(app, memberJar);
    const res = await asMember({
      method: "POST",
      url: `/api/v1/orgs/${orgId}/members`,
      payload: { email: "outsider@rbac.test", role: "member" },
    });
    expect(res.statusCode).toBe(403);
  });
});
