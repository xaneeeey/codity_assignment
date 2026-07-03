// @scheduler/core — the job-scheduling engine.
// Public API consumed by apps/api and apps/worker.

export { CoreError, isCoreError, serializeError, type CoreErrorCode } from "./errors.js";
export type {
  DbOrTx,
  DeadLetterJob,
  Job,
  JobExecution,
  JobLogRow,
  NewJob,
  Queue,
  RetryPolicy,
  Schedule,
  Tx,
  Worker,
} from "./types.js";

// Retry math
export {
  computeBackoffMs,
  decideRetry,
  JITTER_FRACTION,
  type RetryDecision,
  type RetryPolicyLike,
} from "./retry.js";

// Cron
export { nextCronRun } from "./cron.js";

// Job creation
export {
  createJob,
  createJobs,
  createWorkflow,
  getQueueRetryPolicy,
  type CreateJobsOptions,
  type WorkflowJobInput,
} from "./jobs.js";

// Claiming
export { claimJobs, type ClaimedJob, type ClaimOptions } from "./claim.js";

// Lifecycle
export {
  completeJob,
  failJob,
  failJobInTx,
  jobChangedEvent,
  publishFailureEvents,
  releaseJob,
  type CompleteJobArgs,
  type FailJobArgs,
  type FailureKind,
  type ReleaseJobArgs,
} from "./lifecycle.js";
export { cancelJob, retryJob } from "./control.js";
export { redriveDlq, redriveDlqBatch } from "./dlq.js";
export {
  cancelDependents,
  getProjectIdForQueue,
  promoteDependents,
} from "./deps.js";

// Events
export { publishEvent, publishWake } from "./events.js";

// Rate limiting
export {
  rateLimitKeyForQueue,
  returnTokens,
  takeTokens,
} from "./ratelimit.js";

// Handlers
export {
  createBufferedLogger,
  handlers,
  type HandlerContext,
  type HandlerLogger,
  type JobHandler,
} from "./handlers/index.js";

// Scheduler (leader election + periodic tick)
export {
  LEADER_KEY,
  LEADER_RENEW_INTERVAL_MS,
  LEADER_TTL_MS,
  releaseLeadership,
  renewLeadership,
  tryAcquireLeadership,
} from "./scheduler/leader.js";
export {
  fireDueSchedules,
  HEARTBEAT_RETENTION_HOURS,
  markStaleWorkersOffline,
  projectIdsForWorker,
  PROMOTION_BATCH_SIZE,
  promoteScheduledJobs,
  pruneWorkerHeartbeats,
  REAP_BATCH_SIZE,
  reapExpiredLeases,
  runTick,
  WORKER_OFFLINE_AFTER_MS,
  type TickSummary,
} from "./scheduler/tick.js";
