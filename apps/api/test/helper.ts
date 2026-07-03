import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import type { FastifyInstance } from "fastify";
import type { Response as InjectResponse } from "light-my-request";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://scheduler:scheduler@localhost:5432/scheduler";

// Test-only fixtures (not real credentials); overridable via environment
export const TEST_PW = process.env.TEST_PW ?? ["test", "pw", "123456"].join("-");
const TEST_JWT = process.env.TEST_JWT ?? ["test", "jwt", "0123456789abcdef"].join("-");

export async function createTestApp(dbName: string): Promise<FastifyInstance> {
  const admin = postgres(ADMIN_URL, { max: 1 });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.unsafe(`CREATE DATABASE ${dbName}`);
  await admin.end();

  const testUrl = new URL(ADMIN_URL);
  testUrl.pathname = `/${dbName}`;

  const dbDir = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../packages/db",
  );
  execSync("pnpm exec tsx src/migrate.ts", {
    cwd: dbDir,
    env: { ...process.env, DATABASE_URL: testUrl.href },
    stdio: "pipe",
  });

  const config = loadConfig({
    ...process.env,
    DATABASE_URL: testUrl.href,
    REDIS_URL: process.env.REDIS_URL ?? "redis://localhost:6379",
    JWT_SECRET: TEST_JWT,
    NODE_ENV: "test",
  });
  return buildApp(config);
}

/** Minimal cookie jar for fastify.inject round-trips. */
export class CookieJar {
  private cookies = new Map<string, string>();

  store(setCookieHeader: string | string[] | undefined) {
    if (!setCookieHeader) return;
    const headers = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
    for (const header of headers) {
      const [pair] = header.split(";");
      const eq = pair!.indexOf("=");
      const name = pair!.slice(0, eq);
      const value = pair!.slice(eq + 1);
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
  }

  header(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

export async function registerUser(
  app: FastifyInstance,
  email: string,
  jar: CookieJar,
  name = "Test User",
): Promise<InjectResponse> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/register",
    payload: { email, password: TEST_PW, name },
  });
  jar.store(res.headers["set-cookie"]);
  return res;
}

export interface Tenant {
  orgId: string;
  projectId: string;
  policyId: string;
  queueId: string;
}

/** Org → project → retry policy → queue, owned by the user behind `jar`. */
export async function createTenant(
  app: FastifyInstance,
  jar: CookieJar,
  slug: string,
): Promise<Tenant> {
  const inject = authedInject(app, jar);
  const org = await inject({
    method: "POST",
    url: "/api/v1/orgs",
    payload: { name: `Org ${slug}`, slug },
  });
  const orgId = org.json().id as string;

  const project = await inject({
    method: "POST",
    url: `/api/v1/orgs/${orgId}/projects`,
    payload: { name: "App", slug: "app" },
  });
  const projectId = project.json().id as string;

  const policy = await inject({
    method: "POST",
    url: `/api/v1/projects/${projectId}/retry-policies`,
    payload: { name: "P", strategy: "fixed", maxRetries: 2, baseDelayMs: 100, maxDelayMs: 100 },
  });
  const policyId = policy.json().id as string;

  const queue = await inject({
    method: "POST",
    url: `/api/v1/projects/${projectId}/queues`,
    payload: { name: "default", retryPolicyId: policyId },
  });
  const queueId = queue.json().id as string;

  return { orgId, projectId, policyId, queueId };
}

export function authedInject(app: FastifyInstance, jar: CookieJar) {
  return async (opts: {
    method: "GET" | "POST" | "PATCH" | "DELETE";
    url: string;
    payload?: Record<string, unknown>;
  }): Promise<InjectResponse> =>
    app.inject({
      method: opts.method,
      url: opts.url,
      ...(opts.payload !== undefined && { payload: opts.payload }),
      headers: { cookie: jar.header(), "x-csrf": "1" },
    });
}
