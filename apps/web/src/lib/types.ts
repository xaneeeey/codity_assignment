import type {
  ExecutionStatus,
  JobStatus,
  LogLevel,
  OrgRole,
  RetryStrategy,
  WorkerStatus,
} from "@scheduler/contracts";

/** Resource shapes from docs/api-contract.md (camelCase, ISO timestamps). */

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface Org {
  id: string;
  name: string;
  slug: string;
  role: OrgRole;
}

export interface OrgMember {
  userId: string;
  email: string;
  name: string;
  role: OrgRole;
  joinedAt: string;
}

export interface Project {
  id: string;
  orgId: string;
  name: string;
  slug: string;
  createdAt: string;
}

export interface Queue {
  id: string;
  projectId: string;
  name: string;
  defaultPriority: number;
  concurrencyLimit: number | null;
  rateLimitPerMinute: number | null;
  retryPolicyId: string;
  jobTimeoutMs: number;
  isPaused: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RetryPolicy {
  id: string;
  projectId: string | null;
  name: string;
  strategy: RetryStrategy;
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitter: boolean;
}

export interface Job {
  id: string;
  queueId: string;
  scheduleId: string | null;
  batchId: string | null;
  type: string;
  payload: Record<string, unknown>;
  priority: number;
  status: JobStatus;
  runAt: string | null;
  attempts: number;
  maxAttempts: number;
  idempotencyKey: string | null;
  lockedBy: string | null;
  leaseExpiresAt: string | null;
  lastError: string | null;
  result: unknown;
  createdAt: string;
  firstClaimedAt: string | null;
  completedAt: string | null;
}

export interface JobLink {
  id: string;
  type: string;
  status: JobStatus;
}

export interface JobDetail extends Job {
  executions: Execution[];
  dependencies: JobLink[];
  dependents: JobLink[];
  queue: { id: string; name: string; projectId: string };
  dlq?: { id: string; redrivenAsJobId: string | null };
}

export interface Execution {
  id: string;
  jobId: string;
  attempt: number;
  workerId: string | null;
  status: ExecutionStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  error: string | null;
  result: unknown;
}

export interface LogEntry {
  id: string;
  executionId: string;
  level: LogLevel;
  message: string;
  context: Record<string, unknown> | null;
  createdAt: string;
}

export interface Schedule {
  id: string;
  queueId: string;
  name: string;
  cronExpression: string;
  timezone: string;
  jobTemplate: {
    type: string;
    payload: Record<string, unknown>;
    priority?: number;
    maxAttempts?: number;
  };
  isActive: boolean;
  nextRunAt: string | null;
  lastEnqueuedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Worker {
  id: string;
  name: string;
  queueIds: string[];
  maxConcurrency: number;
  status: WorkerStatus;
  startedAt: string;
  lastHeartbeatAt: string;
  stoppedAt: string | null;
}

export interface WorkerSummary extends Worker {
  runningJobs: number;
}

/** Heartbeat row shape is not pinned by the contract; render defensively. */
export interface WorkerHeartbeat {
  at?: string;
  createdAt?: string;
  runningJobs?: number;
}

export interface WorkerDetail extends Worker {
  heartbeats: WorkerHeartbeat[];
  runningJobs: Job[];
}

export interface DlqEntry {
  id: string;
  jobId: string;
  queueId: string;
  payload: Record<string, unknown>;
  error: string | null;
  attempts: number;
  movedAt: string;
  redrivenAt: string | null;
  redrivenAsJobId: string | null;
  jobType: string;
  queueName: string;
}

export interface ThroughputPoint {
  minute: string;
  completed: number;
  failed: number;
}

export interface QueueDepth {
  queued: number;
  scheduled: number;
  claimed: number;
  running: number;
}

export interface StatsOverview {
  countsByStatus: Partial<Record<JobStatus, number>>;
  queues: Array<{
    queueId: string;
    name: string;
    isPaused: boolean;
    depth: QueueDepth;
  }>;
  throughput: ThroughputPoint[];
  successRate: number | null;
  avgDurationMs: number | null;
  activeWorkers: number;
  dlqCount: number;
}

export interface QueueStats {
  depth: Partial<Record<JobStatus, number>>;
  throughput: ThroughputPoint[];
  avgDurationMs: number | null;
  successRate: number | null;
}

export interface Page<T> {
  data: T[];
  nextCursor?: string | null;
}
