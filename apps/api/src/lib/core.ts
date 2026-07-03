import { isCoreError } from "@scheduler/core";
import { AppError } from "./errors.js";

/**
 * Maps a thrown @scheduler/core CoreError onto the API error envelope.
 * Core codes (NOT_FOUND | CONFLICT | VALIDATION_ERROR) are a subset of the
 * API's ErrorCode union, so they map 1:1.
 */
export function toAppError(err: unknown): unknown {
  if (isCoreError(err)) return new AppError(err.code, err.message);
  return err;
}

/** Runs a core engine call, translating CoreError → AppError. */
export async function runCore<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toAppError(err);
  }
}

/** Synchronous variant (e.g. nextCronRun). */
export function runCoreSync<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw toAppError(err);
  }
}
