import { Redis } from "ioredis";
import { createDb } from "@scheduler/db";
import { loadConfig } from "./config.js";
import { startHeartbeat, heartbeatOnce } from "./heartbeat.js";
import { runPollLoop } from "./poll.js";
import { registerWorker, resolveQueueIds } from "./register.js";
import { startSchedulerRole } from "./scheduler-role.js";
import { drainAndShutdown } from "./shutdown.js";
import type { WorkerContext } from "./context.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const { db, client } = createDb(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL);
  const subRedis = new Redis(config.REDIS_URL);

  const queueIds = await resolveQueueIds(db, config);
  const workerId = await registerWorker(db, config, queueIds);

  const ctx: WorkerContext = {
    db,
    dbClient: client,
    redis,
    subRedis,
    config,
    workerId,
    subscribedQueueIds: queueIds,
    inFlight: new Map(),
    isShuttingDown: false,
  };

  console.log(
    `[worker] ${workerId} online — concurrency=${config.WORKER_CONCURRENCY} ` +
      `queues=${queueIds.length === 0 ? "all" : queueIds.length} ` +
      `scheduler=${config.SCHEDULER_ENABLED}`,
  );

  const heartbeatTimer = startHeartbeat(ctx);
  await heartbeatOnce(ctx);
  const schedulerRole = config.SCHEDULER_ENABLED ? startSchedulerRole(ctx) : null;

  const shutdown = (): void => {
    void drainAndShutdown(ctx, async () => {
      clearInterval(heartbeatTimer);
      if (schedulerRole) await schedulerRole.stop();
    }).then(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  await runPollLoop(ctx);
}

main().catch((err: unknown) => {
  console.error("[worker] fatal:", err);
  process.exit(1);
});
