import { loadConfig } from "./config.js";

const config = loadConfig();
console.log(
  `[worker] starting — concurrency=${config.WORKER_CONCURRENCY} scheduler=${config.SCHEDULER_ENABLED}`,
);
// Worker loop lands in Phase 3a.
