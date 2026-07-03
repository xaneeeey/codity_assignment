import type { Db } from "@scheduler/db";
import { schema } from "@scheduler/db";

/** Row types inferred from the Drizzle schema — the engine's working vocabulary. */
export type Job = typeof schema.jobs.$inferSelect;
export type NewJob = typeof schema.jobs.$inferInsert;
export type Queue = typeof schema.queues.$inferSelect;
export type RetryPolicy = typeof schema.retryPolicies.$inferSelect;
export type JobExecution = typeof schema.jobExecutions.$inferSelect;
export type Schedule = typeof schema.schedules.$inferSelect;
export type Worker = typeof schema.workers.$inferSelect;
export type DeadLetterJob = typeof schema.deadLetterJobs.$inferSelect;

/** A transaction handle produced by `db.transaction()`. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Query surface accepted by helpers that run inside OR outside a transaction. */
export type DbOrTx = Db | Tx;

/** Buffered handler log row, flushed into `job_logs` with the closing tx. */
export interface JobLogRow {
  level: "debug" | "info" | "warn" | "error";
  message: string;
  context?: Record<string, unknown>;
}
