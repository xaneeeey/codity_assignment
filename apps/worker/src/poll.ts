import { eq, inArray } from "drizzle-orm";
import { schema } from "@scheduler/db";
import { claimJobs, type Queue, type RetryPolicy } from "@scheduler/core";
import { wakeChannelForQueue } from "@scheduler/contracts";
import {
  CLAIM_BATCH_SIZE,
  isSubscribedTo,
  LEASE_MS,
  POLL_INTERVAL_MS,
  type WorkerContext,
} from "./context.js";
import { executeClaimed } from "./execute.js";

const { queues, retryPolicies } = schema;
const WAKE_PATTERN = "wake:queue:*";
const WAKE_PREFIX = wakeChannelForQueue("");

interface WakeSignal {
  trigger(): void;
  waitOrTimeout(ms: number): Promise<void>;
}

function createWakeSignal(): WakeSignal {
  let pending: (() => void) | undefined;
  return {
    trigger() {
      pending?.();
      pending = undefined;
    },
    async waitOrTimeout(ms: number) {
      await new Promise<void>((resolve) => {
        const finish = (): void => {
          clearTimeout(timer);
          pending = undefined;
          resolve();
        };
        const timer = setTimeout(finish, ms);
        pending = finish;
      });
    },
  };
}

interface QueueWithPolicy {
  queue: Queue;
  policy: RetryPolicy;
}

async function fetchSubscribedQueues(ctx: WorkerContext): Promise<QueueWithPolicy[]> {
  const base = ctx.db
    .select({ queue: queues, policy: retryPolicies })
    .from(queues)
    .innerJoin(retryPolicies, eq(queues.retryPolicyId, retryPolicies.id));
  const rows =
    ctx.subscribedQueueIds.length === 0
      ? await base
      : await base.where(inArray(queues.id, ctx.subscribedQueueIds));
  return rows;
}

/** One claim round: fill free slots round-robin across subscribed queues. */
async function pollOnce(ctx: WorkerContext, rrOffset: number): Promise<void> {
  let freeSlots = ctx.config.WORKER_CONCURRENCY - ctx.inFlight.size;
  if (freeSlots <= 0) return;

  const queueRows = await fetchSubscribedQueues(ctx);
  if (queueRows.length === 0) return;

  const rotated = [
    ...queueRows.slice(rrOffset % queueRows.length),
    ...queueRows.slice(0, rrOffset % queueRows.length),
  ];

  for (const { queue, policy } of rotated) {
    if (freeSlots <= 0 || ctx.isShuttingDown) break;
    const claimed = await claimJobs(ctx.db, ctx.redis, {
      queue,
      workerId: ctx.workerId,
      maxJobs: Math.min(freeSlots, CLAIM_BATCH_SIZE),
      leaseMs: LEASE_MS,
    });
    freeSlots -= claimed.length;

    for (const entry of claimed) {
      const abort = new AbortController();
      const done = executeClaimed(ctx, entry, queue, policy, abort)
        .catch((err: unknown) => {
          console.error(`[worker] job ${entry.job.id} execution error:`, err);
        })
        .finally(() => {
          ctx.inFlight.delete(entry.job.id);
        });
      ctx.inFlight.set(entry.job.id, {
        job: entry.job,
        executionId: entry.execution.id,
        abort,
        done,
      });
    }
  }
}

/**
 * Main poll loop: claims every second when idle, immediately on a
 * `wake:queue:*` pub/sub nudge for a subscribed queue.
 */
export async function runPollLoop(ctx: WorkerContext): Promise<void> {
  const signal = createWakeSignal();

  await ctx.subRedis.psubscribe(WAKE_PATTERN);
  ctx.subRedis.on("pmessage", (_pattern: string, channel: string) => {
    const queueId = channel.slice(WAKE_PREFIX.length);
    if (isSubscribedTo(ctx, queueId)) signal.trigger();
  });

  let rrOffset = 0;
  while (!ctx.isShuttingDown) {
    try {
      await pollOnce(ctx, rrOffset);
      rrOffset += 1;
    } catch (err) {
      console.error("[worker] poll error:", err);
    }
    await signal.waitOrTimeout(POLL_INTERVAL_MS);
  }
}
