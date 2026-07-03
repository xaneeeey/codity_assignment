import type { Redis } from "ioredis";
import {
  wakeChannelForQueue,
  wsChannelForProject,
  type WsEvent,
} from "@scheduler/contracts";

/**
 * Fire-and-forget publish of a dashboard event to the project channel.
 * Event delivery must never fail a job transition, so errors only warn.
 */
export function publishEvent(redis: Redis, projectId: string, event: WsEvent): void {
  redis
    .publish(wsChannelForProject(projectId), JSON.stringify(event))
    .catch((err: unknown) => {
      console.warn(`[core] publishEvent failed for project ${projectId}:`, err);
    });
}

/** Nudges workers subscribed to a queue to poll immediately. */
export function publishWake(redis: Redis, queueId: string): void {
  redis.publish(wakeChannelForQueue(queueId), "wake").catch((err: unknown) => {
    console.warn(`[core] publishWake failed for queue ${queueId}:`, err);
  });
}
