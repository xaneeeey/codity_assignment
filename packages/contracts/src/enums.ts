export const JOB_STATUSES = [
  "waiting_deps",
  "scheduled",
  "queued",
  "claimed",
  "running",
  "completed",
  "failed",
  "dead_letter",
  "cancelled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const EXECUTION_STATUSES = [
  "running",
  "succeeded",
  "failed",
  "timed_out",
  "lost",
] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

export const RETRY_STRATEGIES = ["fixed", "linear", "exponential"] as const;
export type RetryStrategy = (typeof RETRY_STRATEGIES)[number];

export const WORKER_STATUSES = ["online", "draining", "offline"] as const;
export type WorkerStatus = (typeof WORKER_STATUSES)[number];

export const ORG_ROLES = ["owner", "admin", "member"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
