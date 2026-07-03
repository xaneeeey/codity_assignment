import type { JobStatus, WorkerStatus } from "./enums.js";

/**
 * Events published to Redis channel `events:project:{projectId}` and fanned
 * out to dashboard WebSocket clients subscribed to that project.
 */
export type WsEvent =
  | {
      type: "job.changed";
      jobId: string;
      queueId: string;
      status: JobStatus;
      attempt: number;
    }
  | { type: "queue.changed"; queueId: string }
  | { type: "worker.changed"; workerId: string; status: WorkerStatus }
  | { type: "dlq.added"; dlqId: string; jobId: string; queueId: string }
  | {
      type: "stats.tick";
      /** rollup for the last 60s window */
      completed: number;
      failed: number;
      queuedDepth: number;
      activeWorkers: number;
    };

export const wsChannelForProject = (projectId: string) => `events:project:${projectId}`;
export const wakeChannelForQueue = (queueId: string) => `wake:queue:${queueId}`;
