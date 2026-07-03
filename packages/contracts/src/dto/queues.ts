import { z } from "zod";
import { RETRY_STRATEGIES } from "../enums.js";

export const createQueueSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(60)
    .regex(/^[a-z0-9][a-z0-9._-]*$/, "lowercase letters, digits, dots, dashes"),
  defaultPriority: z.number().int().min(-100).max(100).default(0),
  concurrencyLimit: z.number().int().min(1).max(1000).nullable().default(null),
  rateLimitPerMinute: z.number().int().min(1).max(100_000).nullable().default(null),
  retryPolicyId: z.uuid(),
  jobTimeoutMs: z.number().int().min(1000).max(3_600_000).default(60_000),
});

export const updateQueueSchema = createQueueSchema.partial().omit({ name: true });

export const createRetryPolicySchema = z.object({
  name: z.string().min(1).max(100),
  strategy: z.enum(RETRY_STRATEGIES),
  maxRetries: z.number().int().min(0).max(50),
  baseDelayMs: z.number().int().min(0).max(3_600_000),
  maxDelayMs: z.number().int().min(0).max(86_400_000),
  jitter: z.boolean().default(true),
});

export const updateRetryPolicySchema = createRetryPolicySchema.partial();
