import { describe, expect, test } from "vitest";
import { computeBackoffMs, decideRetry } from "../src/retry.js";
import { nextCronRun } from "../src/cron.js";
import { CoreError } from "../src/errors.js";

describe("computeBackoffMs", () => {
  test("fixed strategy always returns base delay", () => {
    expect(computeBackoffMs("fixed", 1, 500, 60_000, false)).toBe(500);
    expect(computeBackoffMs("fixed", 7, 500, 60_000, false)).toBe(500);
  });

  test("linear strategy scales with attempt", () => {
    expect(computeBackoffMs("linear", 1, 100, 60_000, false)).toBe(100);
    expect(computeBackoffMs("linear", 3, 100, 60_000, false)).toBe(300);
  });

  test("exponential strategy doubles per attempt", () => {
    expect(computeBackoffMs("exponential", 1, 100, 60_000, false)).toBe(100);
    expect(computeBackoffMs("exponential", 4, 100, 60_000, false)).toBe(800);
  });

  test("caps at maxDelayMs before jitter", () => {
    expect(computeBackoffMs("exponential", 20, 1000, 5_000, false)).toBe(5_000);
    expect(computeBackoffMs("linear", 100, 1000, 2_500, false)).toBe(2_500);
  });

  test("jitter stays within ±25% and uses the injected rng", () => {
    // Arrange: rng pinned to extremes
    const low = computeBackoffMs("fixed", 1, 1000, 60_000, true, () => 0);
    const high = computeBackoffMs("fixed", 1, 1000, 60_000, true, () => 0.999_999);
    const mid = computeBackoffMs("fixed", 1, 1000, 60_000, true, () => 0.5);

    // Assert
    expect(low).toBe(750);
    expect(high).toBeGreaterThanOrEqual(1249);
    expect(high).toBeLessThanOrEqual(1250);
    expect(mid).toBe(1000);
  });
});

describe("decideRetry", () => {
  const policy = {
    strategy: "fixed" as const,
    baseDelayMs: 1000,
    maxDelayMs: 60_000,
    jitter: false,
  };

  test("retries with a backoff runAt while attempts remain", () => {
    const now = new Date("2026-07-03T00:00:00Z");
    const decision = decideRetry({ attempts: 1, maxAttempts: 3, policy, now });
    expect(decision).toEqual({
      action: "retry",
      runAt: new Date(now.getTime() + 1000),
    });
  });

  test("dead-letters when attempts reach maxAttempts", () => {
    expect(decideRetry({ attempts: 3, maxAttempts: 3, policy })).toEqual({
      action: "dead_letter",
    });
  });
});

describe("nextCronRun", () => {
  test("computes the next occurrence after `from`", () => {
    const from = new Date("2026-07-03T10:02:00Z");
    const next = nextCronRun("*/5 * * * *", "UTC", from);
    expect(next.toISOString()).toBe("2026-07-03T10:05:00.000Z");
  });

  test("skips missed occurrences by computing from now", () => {
    const next = nextCronRun("0 0 * * *", "UTC");
    expect(next.getTime()).toBeGreaterThan(Date.now());
  });

  test("respects timezones", () => {
    const from = new Date("2026-07-03T00:00:00Z");
    // 09:00 in Seoul = 00:00 UTC
    const next = nextCronRun("0 9 * * *", "Asia/Seoul", from);
    expect(next.toISOString()).toBe("2026-07-04T00:00:00.000Z");
  });

  test("throws a typed CoreError on an invalid expression", () => {
    expect(() => nextCronRun("not a cron", "UTC")).toThrowError(CoreError);
  });
});
