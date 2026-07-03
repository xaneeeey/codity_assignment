import { pgEnum } from "drizzle-orm/pg-core";
import {
  EXECUTION_STATUSES,
  JOB_STATUSES,
  LOG_LEVELS,
  ORG_ROLES,
  RETRY_STRATEGIES,
  WORKER_STATUSES,
} from "@scheduler/contracts";

export const jobStatusEnum = pgEnum("job_status", JOB_STATUSES);
export const executionStatusEnum = pgEnum("execution_status", EXECUTION_STATUSES);
export const retryStrategyEnum = pgEnum("retry_strategy", RETRY_STRATEGIES);
export const workerStatusEnum = pgEnum("worker_status", WORKER_STATUSES);
export const orgRoleEnum = pgEnum("org_role", ORG_ROLES);
export const logLevelEnum = pgEnum("log_level", LOG_LEVELS);
