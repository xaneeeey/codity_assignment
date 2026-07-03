import { z } from "zod";
import { ORG_ROLES } from "../enums.js";

const slug = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes only");

export const createOrgSchema = z.object({
  name: z.string().min(1).max(100),
  slug,
});

export const updateOrgSchema = z.object({
  name: z.string().min(1).max(100).optional(),
});

export const addMemberSchema = z.object({
  email: z.email().transform((e) => e.toLowerCase()),
  role: z.enum(ORG_ROLES),
});

export const updateMemberSchema = z.object({
  role: z.enum(ORG_ROLES),
});

export const createProjectSchema = z.object({
  name: z.string().min(1).max(100),
  slug,
});

export const updateProjectSchema = z.object({
  name: z.string().min(1).max(100).optional(),
});
