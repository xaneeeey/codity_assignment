import type { RetryStrategy } from "@scheduler/contracts";

export interface BackoffParams {
  strategy: RetryStrategy;
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

/** Delay before retry N (1-based), mirroring the engine's strategy semantics. */
export const backoffDelayMs = (params: BackoffParams, attempt: number): number => {
  const { strategy, baseDelayMs, maxDelayMs } = params;
  const raw =
    strategy === "fixed"
      ? baseDelayMs
      : strategy === "linear"
        ? baseDelayMs * attempt
        : baseDelayMs * 2 ** (attempt - 1);
  return Math.min(raw, maxDelayMs);
};

/** The full schedule of delays for visualization: one entry per retry. */
export const backoffSchedule = (params: BackoffParams): number[] =>
  Array.from({ length: Math.max(0, params.maxRetries) }, (_, i) =>
    backoffDelayMs(params, i + 1),
  );
