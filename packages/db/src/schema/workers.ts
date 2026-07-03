import {
  bigserial,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { workerStatusEnum } from "./enums.js";

export const workers = pgTable(
  "workers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(), // hostname-pid
    // Queue subscriptions; empty array = all queues. Workers are few, so an
    // array beats a join table here.
    queueIds: uuid("queue_ids").array().notNull().default([]),
    maxConcurrency: integer("max_concurrency").notNull(),
    status: workerStatusEnum("status").notNull().default("online"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
  },
  (t) => [
    index("workers_alive_idx")
      .on(t.lastHeartbeatAt)
      .where(sql`${t.status} <> 'offline'`),
  ],
);

/** Append-only telemetry; rows older than 24h are pruned by the scheduler. */
export const workerHeartbeats = pgTable(
  "worker_heartbeats",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    workerId: uuid("worker_id")
      .notNull()
      .references(() => workers.id, { onDelete: "cascade" }),
    runningJobs: integer("running_jobs").notNull(),
    metrics: jsonb("metrics"), // { rssBytes, heapUsedBytes, ... }
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("worker_heartbeats_worker_idx").on(t.workerId, t.createdAt.desc())],
);
