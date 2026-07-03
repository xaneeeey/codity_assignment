import { z } from "zod";
import { JOB_STATUSES } from "../enums.js";

const MAX_DELAY_MS = 30 * 24 * 3_600_000; // 30 days

export const jobInputSchema = z.object({
  type: z.string().min(1).max(100),
  payload: z.record(z.string(), z.unknown()).default({}),
  priority: z.number().int().min(-100).max(100).optional(),
  /** Absolute time to run (status starts as 'scheduled') */
  runAt: z.coerce.date().optional(),
  /** Relative delay — mutually exclusive with runAt */
  delayMs: z.number().int().min(1).max(MAX_DELAY_MS).optional(),
  idempotencyKey: z.string().min(1).max(255).optional(),
  /** Existing job IDs this job must wait for */
  dependsOn: z.array(z.uuid()).max(50).default([]),
  /** Overrides the queue retry policy's max attempts when set */
  maxAttempts: z.number().int().min(1).max(51).optional(),
});
export type JobInput = z.infer<typeof jobInputSchema>;

export const createJobSchema = jobInputSchema.refine(
  (j) => !(j.runAt && j.delayMs),
  { message: "runAt and delayMs are mutually exclusive" },
);

export const createBatchSchema = z.object({
  jobs: z.array(jobInputSchema).min(1).max(1000),
});

/** Whole-DAG creation: dependsOnKeys reference other jobs in the same request. */
export const workflowJobSchema = z.object({
  key: z.string().min(1).max(100),
  type: z.string().min(1).max(100),
  payload: z.record(z.string(), z.unknown()).default({}),
  priority: z.number().int().min(-100).max(100).optional(),
  maxAttempts: z.number().int().min(1).max(51).optional(),
  dependsOnKeys: z.array(z.string()).max(50).default([]),
});

export const createWorkflowSchema = z
  .object({
    queueId: z.uuid(),
    jobs: z.array(workflowJobSchema).min(1).max(100),
  })
  .refine(
    (w) => new Set(w.jobs.map((j) => j.key)).size === w.jobs.length,
    { message: "workflow job keys must be unique" },
  )
  .refine(
    (w) => {
      const keys = new Set(w.jobs.map((j) => j.key));
      return w.jobs.every((j) => j.dependsOnKeys.every((k) => keys.has(k) && k !== j.key));
    },
    { message: "dependsOnKeys must reference other jobs in this workflow" },
  );

export const jobFilterSchema = z.object({
  status: z.enum(JOB_STATUSES).optional(),
  queueId: z.uuid().optional(),
  type: z.string().max(100).optional(),
  batchId: z.uuid().optional(),
  scheduleId: z.uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type JobFilter = z.infer<typeof jobFilterSchema>;

export const cursorPageSchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
