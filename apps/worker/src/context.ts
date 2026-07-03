import type { Db } from "@scheduler/db";
import type { Redis } from "ioredis";
import type { Job } from "@scheduler/core";
import type { WorkerConfig } from "./config.js";

export const POLL_INTERVAL_MS = 1_000;
export const CLAIM_BATCH_SIZE = 5;
export const LEASE_MS = 60_000;
export const LEASE_EXTENSION_MS = 60_000;
export const HEARTBEAT_INTERVAL_MS = 15_000;
export const SCHEDULER_TICK_MS = 1_000;
export const PRUNE_EVERY_N_TICKS = 60;
/** Cap on waiting for released survivors after the grace period. */
export const POST_ABORT_WAIT_MS = 10_000;

export interface InFlightJob {
  job: Job;
  executionId: string;
  abort: AbortController;
  done: Promise<void>;
}

export interface WorkerContext {
  db: Db;
  dbClient: { end(): Promise<void> };
  redis: Redis;
  subRedis: Redis;
  config: WorkerConfig;
  workerId: string;
  /** Queue IDs this worker serves; empty = all queues. */
  subscribedQueueIds: string[];
  inFlight: Map<string, InFlightJob>;
  isShuttingDown: boolean;
}

export function isSubscribedTo(ctx: WorkerContext, queueId: string): boolean {
  return ctx.subscribedQueueIds.length === 0 || ctx.subscribedQueueIds.includes(queueId);
}
