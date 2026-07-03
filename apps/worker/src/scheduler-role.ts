import {
  LEADER_RENEW_INTERVAL_MS,
  releaseLeadership,
  renewLeadership,
  runTick,
  tryAcquireLeadership,
} from "@scheduler/core";
import {
  PRUNE_EVERY_N_TICKS,
  SCHEDULER_TICK_MS,
  type WorkerContext,
} from "./context.js";

interface SchedulerRoleState {
  isLeader: boolean;
  lastRenewAt: number;
  tickCount: number;
}

/**
 * Optional scheduler role: compete for Redis-based leadership and, while
 * leading, run the periodic tick (promotion, cron firing, lease reaping,
 * worker liveness).
 */
export function startSchedulerRole(ctx: WorkerContext): {
  timer: NodeJS.Timeout;
  stop(): Promise<void>;
} {
  const state: SchedulerRoleState = { isLeader: false, lastRenewAt: 0, tickCount: 0 };
  let running = false;

  const tick = async (): Promise<void> => {
    if (running || ctx.isShuttingDown) return;
    running = true;
    try {
      const now = Date.now();
      if (state.isLeader) {
        if (now - state.lastRenewAt >= LEADER_RENEW_INTERVAL_MS) {
          state.isLeader = await renewLeadership(ctx.redis, ctx.workerId);
          state.lastRenewAt = now;
        }
      } else {
        state.isLeader = await tryAcquireLeadership(ctx.redis, ctx.workerId);
        state.lastRenewAt = now;
      }
      if (state.isLeader) {
        state.tickCount += 1;
        await runTick(ctx.db, ctx.redis, {
          pruneWorkerData: state.tickCount % PRUNE_EVERY_N_TICKS === 0,
        });
      }
    } catch (err) {
      console.error("[worker] scheduler tick failed:", err);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), SCHEDULER_TICK_MS);
  return {
    timer,
    async stop() {
      clearInterval(timer);
      if (state.isLeader) await releaseLeadership(ctx.redis, ctx.workerId);
    },
  };
}
