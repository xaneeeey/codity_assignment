import { z } from "zod";

try {
  process.loadEnvFile(new URL("../../../.env", import.meta.url));
} catch {
  // no .env file — rely on real environment variables
}

const envSchema = z.object({
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(5),
  WORKER_QUEUES: z
    .string()
    .default("")
    .transform((s) => s.split(",").map((q) => q.trim()).filter(Boolean)),
  SCHEDULER_ENABLED: z
    .string()
    .default("true")
    .transform((s) => s !== "false"),
  SHUTDOWN_GRACE_MS: z.coerce.number().int().positive().default(30_000),
});

export type WorkerConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${parsed.error.message}`);
  }
  return parsed.data;
}
