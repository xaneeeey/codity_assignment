/**
 * Demo seed — a fully populated workspace so every dashboard page has data
 * on first login. Re-runnable: wipes and recreates the demo org each time.
 *
 *   demo@codity.ai / password123  (owner)
 *   sam@codity.ai  / password123  (member)
 */
import argon2 from "argon2";
import { eq, inArray } from "drizzle-orm";
import { createDb } from "./index.js";
import {
  deadLetterJobs,
  jobExecutions,
  jobDependencies,
  jobLogs,
  jobs,
  organizationMembers,
  organizations,
  projects,
  queues,
  retryPolicies,
  schedules,
  users,
  workerHeartbeats,
  workers,
} from "./schema/index.js";

try {
  process.loadEnvFile(new URL("../../../.env", import.meta.url));
} catch {
  // rely on real environment variables
}

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");

const { db, client } = createDb(url, { max: 1 });

const DEMO_EMAILS = ["demo@codity.ai", "sam@codity.ai"];
const DEMO_ORG_SLUG = "codity-demo";
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000);

// ── wipe previous demo data (org cascade takes projects→queues→jobs→…) ──
const previousOrg = await db.query.organizations.findFirst({
  where: eq(organizations.slug, DEMO_ORG_SLUG),
});
if (previousOrg) {
  await db.delete(organizations).where(eq(organizations.id, previousOrg.id));
  await db.delete(users).where(inArray(users.email, DEMO_EMAILS));
  await db.delete(retryPolicies).where(eq(retryPolicies.name, "Default (exponential)"));
  console.log("seed: removed previous demo workspace");
}

// ── users, org, membership ──────────────────────────────────────────────
const passwordHash = await argon2.hash("password123", { type: argon2.argon2id });
const [demoUser, samUser] = await db
  .insert(users)
  .values([
    { email: "demo@codity.ai", passwordHash, name: "Demo Owner" },
    { email: "sam@codity.ai", passwordHash, name: "Sam Member" },
  ])
  .returning();

const [org] = await db
  .insert(organizations)
  .values({ name: "Codity Demo", slug: DEMO_ORG_SLUG })
  .returning();

await db.insert(organizationMembers).values([
  { orgId: org!.id, userId: demoUser!.id, role: "owner" },
  { orgId: org!.id, userId: samUser!.id, role: "member" },
]);

const [project] = await db
  .insert(projects)
  .values({ orgId: org!.id, name: "Main App", slug: "main-app" })
  .returning();

// ── retry policies ──────────────────────────────────────────────────────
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
const [expPolicy, fixedPolicy, linearPolicy] = policies;

// ── queues (one of each flavor, incl. a paused one) ─────────────────────
const seededQueues = await db
  .insert(queues)
  .values([
    {
      projectId: project!.id,
      name: "emails",
      defaultPriority: 10,
      concurrencyLimit: 5,
      retryPolicyId: expPolicy!.id,
      jobTimeoutMs: 30_000,
    },
    {
      projectId: project!.id,
      name: "reports",
      defaultPriority: 0,
      concurrencyLimit: 2,
      retryPolicyId: linearPolicy!.id,
      jobTimeoutMs: 120_000,
    },
    {
      projectId: project!.id,
      name: "webhooks",
      defaultPriority: 5,
      concurrencyLimit: 10,
      rateLimitPerMinute: 60,
      retryPolicyId: fixedPolicy!.id,
      jobTimeoutMs: 15_000,
    },
    {
      projectId: project!.id,
      name: "image-processing",
      defaultPriority: 0,
      concurrencyLimit: 3,
      retryPolicyId: expPolicy!.id,
      jobTimeoutMs: 300_000,
      isPaused: true, // shows the paused state + resume flow
    },
  ])
  .returning();
const [emailQ, reportQ, webhookQ, imageQ] = seededQueues;

// ── a retired worker with heartbeat history (Workers page has an offline card) ──
const [retiredWorker] = await db
  .insert(workers)
  .values({
    name: "worker-legacy-01",
    queueIds: [],
    maxConcurrency: 5,
    status: "offline",
    startedAt: minutesAgo(300),
    lastHeartbeatAt: minutesAgo(45),
    stoppedAt: minutesAgo(45),
  })
  .returning();
await db.insert(workerHeartbeats).values(
  Array.from({ length: 16 }, (_, i) => ({
    workerId: retiredWorker!.id,
    runningJobs: [0, 1, 2, 3, 2, 4][i % 6]!,
    metrics: { rssBytes: 95_000_000 + i * 1_500_000 },
    createdAt: minutesAgo(45 + (16 - i) * 15),
  })),
);

// ── historical completed/failed jobs over the past hour (charts + explorer) ──
const JOB_TYPES = ["echo", "sleep", "http.webhook"] as const;
const historyQueues = [emailQ!, reportQ!, webhookQ!];
const historicalJobs: (typeof jobs.$inferInsert)[] = [];
for (let i = 0; i < 120; i++) {
  const createdAt = minutesAgo(59 - Math.floor(i / 2.2));
  const queue = historyQueues[i % 3]!;
  const failedForever = i % 24 === 23; // ~5 jobs exhausted retries → DLQ
  const retriedOnce = !failedForever && i % 9 === 8;
  historicalJobs.push({
    queueId: queue.id,
    type: JOB_TYPES[i % 3]!,
    payload:
      i % 3 === 0
        ? { message: `hello #${i}` }
        : i % 3 === 1
          ? { ms: 400 + (i % 7) * 300 }
          : { url: `https://example.com/hooks/${i}`, method: "POST" },
    priority: queue.defaultPriority + (i % 5 === 0 ? 10 : 0),
    status: failedForever ? ("dead_letter" as const) : ("completed" as const),
    attempts: failedForever ? 4 : retriedOnce ? 2 : 1,
    maxAttempts: 4,
    createdAt,
    firstClaimedAt: new Date(createdAt.getTime() + 300),
    completedAt: failedForever ? null : new Date(createdAt.getTime() + 2500),
    result: failedForever ? null : { ok: true, index: i },
    lastError: failedForever
      ? { name: "Error", message: "Upstream returned 503 Service Unavailable" }
      : null,
  });
}
const insertedHistory = await db.insert(jobs).values(historicalJobs).returning();

// executions + logs for the history (retries show up in job detail timelines)
const executionRows: (typeof jobExecutions.$inferInsert)[] = [];
for (const job of insertedHistory) {
  const base = job.firstClaimedAt ?? job.createdAt;
  for (let attempt = 1; attempt <= job.attempts; attempt++) {
    const isLast = attempt === job.attempts;
    const succeeded = isLast && job.status === "completed";
    const startedAt = new Date(base.getTime() + (attempt - 1) * 4000);
    const durationMs = 250 + ((job.attempts * 37 + attempt * 13) % 2200);
    executionRows.push({
      jobId: job.id,
      attempt,
      workerId: retiredWorker!.id,
      status: succeeded ? "succeeded" : "failed",
      startedAt,
      finishedAt: new Date(startedAt.getTime() + durationMs),
      durationMs,
      result: succeeded ? { ok: true } : null,
      error: succeeded
        ? null
        : { name: "Error", message: "Upstream returned 503 Service Unavailable" },
    });
  }
}
const insertedExecutions = await db.insert(jobExecutions).values(executionRows).returning();

const logRows: (typeof jobLogs.$inferInsert)[] = [];
for (const exec of insertedExecutions.slice(0, 200)) {
  logRows.push(
    {
      executionId: exec.id,
      level: "info",
      message: `attempt ${exec.attempt} started`,
      createdAt: exec.startedAt,
    },
    exec.status === "succeeded"
      ? {
          executionId: exec.id,
          level: "info",
          message: `finished in ${exec.durationMs}ms`,
          context: { durationMs: exec.durationMs },
          createdAt: exec.finishedAt ?? exec.startedAt,
        }
      : {
          executionId: exec.id,
          level: "error",
          message: "Upstream returned 503 Service Unavailable",
          context: { status: 503, willRetry: true },
          createdAt: exec.finishedAt ?? exec.startedAt,
        },
  );
}
await db.insert(jobLogs).values(logRows);

// ── DLQ entries for the exhausted jobs (one already redriven) ───────────
const deadJobs = insertedHistory.filter((j) => j.status === "dead_letter");
const [redrivenReplacement] = await db
  .insert(jobs)
  .values({
    queueId: deadJobs[0]!.queueId,
    type: deadJobs[0]!.type,
    payload: deadJobs[0]!.payload as Record<string, unknown>,
    status: "completed",
    attempts: 1,
    maxAttempts: 4,
    createdAt: minutesAgo(8),
    firstClaimedAt: minutesAgo(8),
    completedAt: minutesAgo(7),
    result: { ok: true, redriven: true },
  })
  .returning();
await db.insert(deadLetterJobs).values(
  deadJobs.map((job, i) => ({
    jobId: job.id,
    queueId: job.queueId,
    payload: job.payload as Record<string, unknown>,
    error: job.lastError as Record<string, unknown>,
    attempts: job.attempts,
    movedAt: minutesAgo(50 - i * 9),
    ...(i === 0
      ? { redrivenAt: minutesAgo(8), redrivenAsJobId: redrivenReplacement!.id }
      : {}),
  })),
);

// ── live jobs for the worker to process on boot ─────────────────────────
await db.insert(jobs).values([
  ...Array.from({ length: 6 }, (_, i) => ({
    queueId: emailQ!.id,
    type: "sleep",
    payload: { ms: 2000 + i * 800 },
    priority: i % 2 === 0 ? 20 : 10,
    maxAttempts: 4,
  })),
  {
    queueId: emailQ!.id,
    type: "fail-n-times",
    payload: { failuresBeforeSuccess: 2 },
    maxAttempts: 4,
  },
  {
    queueId: reportQ!.id,
    type: "fail-n-times",
    payload: { failuresBeforeSuccess: 99 }, // will exhaust retries → live DLQ demo
    maxAttempts: 5,
  },
  {
    queueId: reportQ!.id,
    type: "echo",
    payload: { message: "I was delayed by 5 minutes" },
    status: "scheduled" as const,
    runAt: minutesFromNow(5),
    maxAttempts: 5,
  },
  {
    queueId: imageQ!.id, // paused queue → stays queued until resumed from the UI
    type: "echo",
    payload: { message: "resume the image-processing queue to run me" },
    maxAttempts: 4,
  },
  {
    queueId: webhookQ!.id,
    type: "echo",
    payload: { message: "cancelled by an operator before running" },
    status: "cancelled" as const,
    maxAttempts: 6,
    createdAt: minutesAgo(20),
  },
]);

// ── a pending workflow DAG (root delayed so dependents stay waiting_deps) ──
const [fetchJob] = await db
  .insert(jobs)
  .values({
    queueId: reportQ!.id,
    type: "sleep",
    payload: { ms: 1500, step: "fetch-source-data" },
    status: "scheduled" as const,
    runAt: minutesFromNow(10),
    maxAttempts: 5,
  })
  .returning();
const dagChildren = await db
  .insert(jobs)
  .values(
    ["aggregate-metrics", "render-pdf"].map((step) => ({
      queueId: reportQ!.id,
      type: "echo",
      payload: { step },
      status: "waiting_deps" as const,
      maxAttempts: 5,
    })),
  )
  .returning();
const [publishJob] = await db
  .insert(jobs)
  .values({
    queueId: reportQ!.id,
    type: "echo",
    payload: { step: "publish-report" },
    status: "waiting_deps" as const,
    maxAttempts: 5,
  })
  .returning();
await db.insert(jobDependencies).values([
  ...dagChildren.map((child) => ({ jobId: child.id, dependsOnJobId: fetchJob!.id })),
  ...dagChildren.map((child) => ({ jobId: publishJob!.id, dependsOnJobId: child.id })),
]);

// ── schedules ───────────────────────────────────────────────────────────
await db.insert(schedules).values([
  {
    queueId: reportQ!.id,
    name: "Recurring report",
    cronExpression: "*/5 * * * *",
    timezone: "UTC",
    jobTemplate: { type: "echo", payload: { message: "recurring report" } },
    nextRunAt: minutesFromNow(1),
    lastEnqueuedAt: minutesAgo(4),
  },
  {
    queueId: emailQ!.id,
    name: "Weekly digest",
    cronExpression: "0 9 * * 1",
    timezone: "Europe/Berlin",
    jobTemplate: { type: "echo", payload: { message: "weekly digest" }, priority: 15 },
    nextRunAt: minutesFromNow(60),
  },
  {
    queueId: webhookQ!.id,
    name: "Nightly cleanup (disabled)",
    cronExpression: "30 2 * * *",
    timezone: "UTC",
    jobTemplate: { type: "echo", payload: { message: "cleanup" } },
    isActive: false,
  },
]);

console.log(`seed: demo workspace ready
  owner:  demo@codity.ai / password123
  member: sam@codity.ai  / password123
  1 org · 1 project · 4 queues (1 paused) · 3 retry policies
  ${120 + 12} jobs across every status · ${executionRows.length} executions · DLQ with redrive example
  1 pending 4-node workflow DAG · 3 schedules · 1 offline worker with history`);
await client.end();
