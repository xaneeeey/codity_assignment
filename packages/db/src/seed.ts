import argon2 from "argon2";
import { createDb } from "./index.js";
import {
  jobs,
  organizationMembers,
  organizations,
  projects,
  queues,
  retryPolicies,
  schedules,
  users,
} from "./schema/index.js";

try {
  process.loadEnvFile(new URL("../../../.env", import.meta.url));
} catch {
  // rely on real environment variables
}

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");

const { db, client } = createDb(url, { max: 1 });

const existing = await db.query.users.findFirst();
if (existing) {
  console.log("seed: database already seeded, skipping");
  await client.end();
  process.exit(0);
}

const [user] = await db
  .insert(users)
  .values({
    email: "demo@codity.ai",
    passwordHash: await argon2.hash("password123", { type: argon2.argon2id }),
    name: "Demo User",
  })
  .returning();

const [org] = await db
  .insert(organizations)
  .values({ name: "Codity Demo", slug: "codity-demo" })
  .returning();

await db.insert(organizationMembers).values({
  orgId: org!.id,
  userId: user!.id,
  role: "owner",
});

const [project] = await db
  .insert(projects)
  .values({ orgId: org!.id, name: "Main App", slug: "main-app" })
  .returning();

const policies = await db
  .insert(retryPolicies)
  .values([
    {
      projectId: null, // system default
      name: "Default (exponential)",
      strategy: "exponential",
      maxRetries: 3,
      baseDelayMs: 1000,
      maxDelayMs: 60_000,
      jitter: true,
    },
    {
      projectId: project!.id,
      name: "Aggressive (fixed)",
      strategy: "fixed",
      maxRetries: 5,
      baseDelayMs: 2000,
      maxDelayMs: 2000,
      jitter: false,
    },
    {
      projectId: project!.id,
      name: "Gentle (linear)",
      strategy: "linear",
      maxRetries: 4,
      baseDelayMs: 5000,
      maxDelayMs: 120_000,
      jitter: true,
    },
  ])
  .returning();

const defaultPolicy = policies[0]!;

const seededQueues = await db
  .insert(queues)
  .values([
    {
      projectId: project!.id,
      name: "emails",
      defaultPriority: 10,
      concurrencyLimit: 5,
      retryPolicyId: defaultPolicy.id,
      jobTimeoutMs: 30_000,
    },
    {
      projectId: project!.id,
      name: "reports",
      defaultPriority: 0,
      concurrencyLimit: 2,
      retryPolicyId: policies[2]!.id,
      jobTimeoutMs: 120_000,
    },
    {
      projectId: project!.id,
      name: "webhooks",
      defaultPriority: 5,
      concurrencyLimit: 10,
      rateLimitPerMinute: 60,
      retryPolicyId: policies[1]!.id,
      jobTimeoutMs: 15_000,
    },
  ])
  .returning();

const emailQ = seededQueues[0]!;
const reportQ = seededQueues[1]!;

await db.insert(jobs).values([
  // Immediate jobs for the worker to chew through
  ...Array.from({ length: 8 }, (_, i) => ({
    queueId: emailQ.id,
    type: "sleep",
    payload: { ms: 1500 + i * 500 },
    priority: i % 3 === 0 ? 20 : 10,
    maxAttempts: 4,
  })),
  // A job that fails twice then succeeds — demos retries
  {
    queueId: emailQ.id,
    type: "fail-n-times",
    payload: { failuresBeforeSuccess: 2 },
    maxAttempts: 4,
  },
  // A job that always fails — demos the DLQ
  {
    queueId: reportQ.id,
    type: "fail-n-times",
    payload: { failuresBeforeSuccess: 99 },
    maxAttempts: 5,
  },
  // A delayed job
  {
    queueId: reportQ.id,
    type: "echo",
    payload: { message: "I was delayed by 2 minutes" },
    status: "scheduled" as const,
    runAt: new Date(Date.now() + 2 * 60_000),
    maxAttempts: 5,
  },
]);

await db.insert(schedules).values({
  queueId: reportQ.id,
  name: "Nightly report",
  cronExpression: "*/5 * * * *", // every 5 min so the demo shows activity
  timezone: "UTC",
  jobTemplate: { type: "echo", payload: { message: "recurring report" } },
  nextRunAt: new Date(Date.now() + 60_000),
});

console.log("seed: demo@codity.ai / password123 — org, project, 3 queues, 11 jobs, 1 schedule");
await client.end();
