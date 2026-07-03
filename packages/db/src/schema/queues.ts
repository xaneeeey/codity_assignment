import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { retryStrategyEnum } from "./enums.js";
import { projects } from "./auth.js";

export const retryPolicies = pgTable("retry_policies", {
  id: uuid("id").primaryKey().defaultRandom(),
  // NULL project_id = system default policy available to every project
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  strategy: retryStrategyEnum("strategy").notNull(),
  maxRetries: integer("max_retries").notNull().default(3),
  baseDelayMs: integer("base_delay_ms").notNull().default(1000),
  maxDelayMs: integer("max_delay_ms").notNull().default(60_000),
  jitter: boolean("jitter").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const queues = pgTable(
  "queues",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    defaultPriority: integer("default_priority").notNull().default(0),
    // NULL = unlimited concurrent jobs
    concurrencyLimit: integer("concurrency_limit"),
    // NULL = no rate limit
    rateLimitPerMinute: integer("rate_limit_per_minute"),
    retryPolicyId: uuid("retry_policy_id")
      .notNull()
      .references(() => retryPolicies.id, { onDelete: "restrict" }),
    jobTimeoutMs: integer("job_timeout_ms").notNull().default(60_000),
    isPaused: boolean("is_paused").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("queues_project_name_uq").on(t.projectId, t.name)],
);

/**
 * Recurring (cron) definitions are templates, not job instances: each due tick
 * spawns a fresh row in `jobs`, keeping the jobs table an auditable ledger.
 */
export const schedules = pgTable(
  "schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    queueId: uuid("queue_id")
      .notNull()
      .references(() => queues.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    cronExpression: text("cron_expression").notNull(),
    timezone: text("timezone").notNull().default("UTC"),
    // { type, payload, priority?, maxAttempts? }
    jobTemplate: jsonb("job_template").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastEnqueuedAt: timestamp("last_enqueued_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("schedules_due_idx")
      .on(t.nextRunAt)
      .where(sql`${t.isActive}`),
  ],
);
