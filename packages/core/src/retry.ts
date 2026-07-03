import type { RetryStrategy } from "@scheduler/contracts";

/** Jitter spreads retries by ±25% to avoid thundering herds. */
export const JITTER_FRACTION = 0.25;

/**
 * Pure backoff computation.
 *
 * - fixed:        base
 * - linear:       base × attempt
 * - exponential:  base × 2^(attempt−1)
 *
 * The result is capped at `maxDelayMs` BEFORE jitter, then jittered by
 * ±25% when enabled. `rng` (returning [0,1)) is injectable for tests.
 */
export function computeBackoffMs(
  strategy: RetryStrategy,
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  jitter: boolean,
  rng: () => number = Math.random,
): number {
  const safeAttempt = Math.max(1, attempt);
  const raw =
    strategy === "fixed"
      ? baseDelayMs
      : strategy === "linear"
        ? baseDelayMs * safeAttempt
        : baseDelayMs * 2 ** (safeAttempt - 1);
  const capped = Math.min(raw, maxDelayMs);
  if (!jitter) return capped;
  const factor = 1 + (rng() * 2 - 1) * JITTER_FRACTION;
  return Math.round(capped * factor);
}

/** The subset of a retry-policy row the decision needs. */
export interface RetryPolicyLike {
  strategy: RetryStrategy;
  baseDelayMs: number;
  maxDelayMs: number;
  jitter: boolean;
}

export type RetryDecision =
  | { action: "retry"; runAt: Date }
  | { action: "dead_letter" };

/**
 * Decides what happens to a job after a failed attempt.
 * `attempts` is the number of attempts already consumed (including the
 * one that just failed); once it reaches `maxAttempts` the job is dead.
 */
export function decideRetry(args: {
  attempts: number;
  maxAttempts: number;
  policy: RetryPolicyLike;
  now?: Date;
  rng?: () => number;
}): RetryDecision {
  const { attempts, maxAttempts, policy } = args;
  if (attempts >= maxAttempts) return { action: "dead_letter" };
  const now = args.now ?? new Date();
  const delayMs = computeBackoffMs(
    policy.strategy,
    attempts,
    policy.baseDelayMs,
    policy.maxDelayMs,
    policy.jitter,
    args.rng ?? Math.random,
  );
  return { action: "retry", runAt: new Date(now.getTime() + delayMs) };
}
