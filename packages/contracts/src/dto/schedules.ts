import { z } from "zod";

export const jobTemplateSchema = z.object({
  type: z.string().min(1).max(100),
  payload: z.record(z.string(), z.unknown()).default({}),
  priority: z.number().int().min(-100).max(100).optional(),
  maxAttempts: z.number().int().min(1).max(51).optional(),
});
export type JobTemplate = z.infer<typeof jobTemplateSchema>;

export const createScheduleSchema = z.object({
  name: z.string().min(1).max(100),
  /** 5-field cron; validated against cron-parser at the route */
  cronExpression: z.string().min(1).max(100),
  timezone: z.string().min(1).max(60).default("UTC"),
  jobTemplate: jobTemplateSchema,
  isActive: z.boolean().default(true),
});

export const updateScheduleSchema = createScheduleSchema.partial();
