import { describe, expect, test } from "vitest";
import { backoffDelayMs, backoffSchedule } from "./backoff";

const base = { maxRetries: 4, baseDelayMs: 1000, maxDelayMs: 10_000 };

describe("backoffDelayMs", () => {
  test("fixed strategy repeats the base delay", () => {
    const params = { ...base, strategy: "fixed" as const };
    expect(backoffDelayMs(params, 1)).toBe(1000);
    expect(backoffDelayMs(params, 4)).toBe(1000);
  });

  test("linear strategy grows by attempt", () => {
    const params = { ...base, strategy: "linear" as const };
    expect(backoffDelayMs(params, 3)).toBe(3000);
  });

  test("exponential strategy doubles and caps at maxDelayMs", () => {
    const params = { ...base, strategy: "exponential" as const };
    expect(backoffDelayMs(params, 1)).toBe(1000);
    expect(backoffDelayMs(params, 3)).toBe(4000);
    expect(backoffDelayMs(params, 10)).toBe(10_000);
  });
});

describe("backoffSchedule", () => {
  test("returns one delay per retry", () => {
    expect(backoffSchedule({ ...base, strategy: "linear" })).toEqual([1000, 2000, 3000, 4000]);
  });

  test("returns empty for zero retries", () => {
    expect(backoffSchedule({ ...base, maxRetries: 0, strategy: "fixed" })).toEqual([]);
  });
});
