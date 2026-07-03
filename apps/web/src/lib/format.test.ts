import { describe, expect, test } from "vitest";
import { countdown, formatDuration, formatPercent, shortId, timeAgo } from "./format";

describe("formatDuration", () => {
  test("formats milliseconds, seconds, minutes and hours", () => {
    expect(formatDuration(420)).toBe("420ms");
    expect(formatDuration(2500)).toBe("2.5s");
    expect(formatDuration(95_000)).toBe("1m 35s");
    expect(formatDuration(3_720_000)).toBe("1h 2m");
  });

  test("returns em dash for missing values", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(undefined)).toBe("—");
  });
});

describe("timeAgo", () => {
  test("formats relative past times against a fixed now", () => {
    const now = new Date("2026-07-03T12:00:00Z").getTime();
    expect(timeAgo("2026-07-03T11:59:57Z", now)).toBe("3s ago");
    expect(timeAgo("2026-07-03T11:30:00Z", now)).toBe("30m ago");
    expect(timeAgo(null, now)).toBe("—");
  });
});

describe("countdown", () => {
  test("formats future instants and clamps past ones", () => {
    const now = new Date("2026-07-03T12:00:00Z").getTime();
    expect(countdown("2026-07-03T12:00:30Z", now)).toBe("in 30s");
    expect(countdown("2026-07-03T12:04:12Z", now)).toBe("in 4m 12s");
    expect(countdown("2026-07-03T11:00:00Z", now)).toBe("due now");
  });
});

describe("shortId / formatPercent", () => {
  test("shortens uuids to 8 chars", () => {
    expect(shortId("a1b2c3d4-0000-0000-0000-000000000000")).toBe("a1b2c3d4");
  });

  test("formats ratios as percentages", () => {
    expect(formatPercent(0.985)).toBe("98.5%");
    expect(formatPercent(null)).toBe("—");
  });
});
