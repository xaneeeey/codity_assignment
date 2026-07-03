import os from "node:os";
import { inArray } from "drizzle-orm";
import { schema, type Db } from "@scheduler/db";
import type { WorkerConfig } from "./config.js";

const { queues, workers } = schema;

/** Resolves WORKER_QUEUES names to queue IDs; empty config = all queues. */
export async function resolveQueueIds(db: Db, config: WorkerConfig): Promise<string[]> {
  if (config.WORKER_QUEUES.length === 0) return [];
  const rows = await db
    .select({ id: queues.id })
    .from(queues)
    .where(inArray(queues.name, config.WORKER_QUEUES));
  if (rows.length === 0) {
    console.warn(
      `[worker] no queues matched WORKER_QUEUES=${config.WORKER_QUEUES.join(",")}`,
    );
  }
  return rows.map((r) => r.id);
}

/** Registers this process as a worker row and returns its ID. */
export async function registerWorker(
  db: Db,
  config: WorkerConfig,
  queueIds: string[],
): Promise<string> {
  const [worker] = await db
    .insert(workers)
    .values({
      name: `${os.hostname()}-${process.pid}`,
      queueIds,
      maxConcurrency: config.WORKER_CONCURRENCY,
      status: "online",
    })
    .returning();
  if (!worker) throw new Error("Worker registration returned no row");
  return worker.id;
}
