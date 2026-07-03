import {
  bigserial,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { executionStatusEnum, jobStatusEnum, logLevelEnum } from "./enums.js";
import { queues, schedules } from "./queues.js";
import { workers } from "./workers.js";

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    queueId: uuid("queue_id")
      .notNull()
      .references(() => queues.id, { onDelete: "cascade" }),
    // Provenance for cron-spawned jobs
    scheduleId: uuid("schedule_id").references(() => schedules.id, {
      onDelete: "set null",
    }),
    batchId: uuid("batch_id"),
    type: text("type").notNull(), // handler name: sleep | echo | fail-n-times | http.webhook
    payload: jsonb("payload").notNull().default({}),
    priority: integer("priority").notNull().default(0), // higher = claimed first
    status: jobStatusEnum("status").notNull().default("queued"),
    runAt: timestamp("run_at", { withTimezone: true }), // when status='scheduled'
    attempts: integer("attempts").notNull().default(0),
    // Snapshotted from the queue's retry policy at creation time
    maxAttempts: integer("max_attempts").notNull(),
    idempotencyKey: text("idempotency_key"),
    lockedBy: uuid("locked_by").references(() => workers.id, { onDelete: "set null" }),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    lastError: jsonb("last_error"),
    result: jsonb("result"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    firstClaimedAt: timestamp("first_claimed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    // Claim hot path: partial index only over claimable rows
    index("jobs_claim_idx")
      .on(t.queueId, t.priority.desc(), t.createdAt.asc())
      .where(sql`${t.status} = 'queued'`),
    // Scheduler promotion of delayed / retry-backoff jobs
    index("jobs_promotion_idx")
      .on(t.runAt)
      .where(sql`${t.status} = 'scheduled'`),
    // Lease reaper
    index("jobs_lease_idx")
      .on(t.leaseExpiresAt)
      .where(sql`${t.status} IN ('claimed', 'running')`),
    // Explorer / stats
    index("jobs_queue_status_idx").on(t.queueId, t.status),
    index("jobs_created_idx").on(t.createdAt.desc()),
    index("jobs_batch_idx")
      .on(t.batchId)
      .where(sql`${t.batchId} IS NOT NULL`),
    // Submission dedup
    uniqueIndex("jobs_idempotency_uq")
      .on(t.queueId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
  ],
);

export const jobDependencies = pgTable(
  "job_dependencies",
  {
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    dependsOnJobId: uuid("depends_on_job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.jobId, t.dependsOnJobId] }),
    // Find dependents when a job completes
    index("job_deps_reverse_idx").on(t.dependsOnJobId),
  ],
);

/** One row per attempt — this table IS the retry history. */
export const jobExecutions = pgTable(
  "job_executions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    workerId: uuid("worker_id").references(() => workers.id, { onDelete: "set null" }),
    status: executionStatusEnum("status").notNull().default("running"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    error: jsonb("error"),
    result: jsonb("result"),
  },
  (t) => [
    // Double-execution of the same attempt is structurally impossible to record
    unique("job_executions_attempt_uq").on(t.jobId, t.attempt),
    index("job_executions_job_idx").on(t.jobId),
    index("job_executions_worker_idx").on(t.workerId, t.startedAt),
    index("job_executions_finished_idx").on(t.finishedAt),
  ],
);

export const jobLogs = pgTable(
  "job_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    executionId: uuid("execution_id")
      .notNull()
      .references(() => jobExecutions.id, { onDelete: "cascade" }),
    level: logLevelEnum("level").notNull().default("info"),
    message: text("message").notNull(),
    context: jsonb("context"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("job_logs_execution_idx").on(t.executionId, t.id)],
);

/**
 * Operational inbox for permanently failed jobs. The job row also carries
 * status='dead_letter'; redrive creates a FRESH job (linked below) so the
 * exhausted job's history is never mutated.
 */
export const deadLetterJobs = pgTable(
  "dead_letter_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .unique()
      .references(() => jobs.id, { onDelete: "cascade" }),
    queueId: uuid("queue_id")
      .notNull()
      .references(() => queues.id, { onDelete: "cascade" }),
    payload: jsonb("payload").notNull(), // snapshot at time of death
    error: jsonb("error"),
    attempts: integer("attempts").notNull(),
    movedAt: timestamp("moved_at", { withTimezone: true }).notNull().defaultNow(),
    redrivenAt: timestamp("redriven_at", { withTimezone: true }),
    redrivenAsJobId: uuid("redriven_as_job_id"),
  },
  (t) => [index("dlq_queue_idx").on(t.queueId, t.movedAt.desc())],
);
