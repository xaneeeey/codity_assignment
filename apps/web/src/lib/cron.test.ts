import { describe, expect, test } from "vitest";
import { cronToEnglish, looksLikeCron } from "./cron";

describe("cronToEnglish", () => {
  test("describes every-minute", () => {
    expect(cronToEnglish("* * * * *")).toBe("Every minute");
  });

  test("describes minute steps", () => {
    expect(cronToEnglish("*/5 * * * *")).toBe("Every 5 minutes");
  });

  test("describes hourly at a minute", () => {
    expect(cronToEnglish("30 * * * *")).toBe("Every hour at :30");
  });

  test("describes hour steps", () => {
    expect(cronToEnglish("0 */6 * * *")).toBe("Every 6 hours on the hour");
  });

  test("describes daily time", () => {
    expect(cronToEnglish("0 9 * * *")).toBe("Every day at 09:00");
  });

  test("describes weekdays", () => {
    expect(cronToEnglish("15 8 * * 1-5")).toBe("Weekdays at 08:15");
  });

  test("describes named weekdays", () => {
    expect(cronToEnglish("0 12 * * 1,3")).toBe("Every Monday, Wednesday at 12:00");
  });

  test("describes monthly", () => {
    expect(cronToEnglish("0 0 1 * *")).toBe("Monthly on the 1st at 00:00");
  });

  test("returns null outside its vocabulary", () => {
    expect(cronToEnglish("0 0 1-5 * 2")).toBeNull();
    expect(cronToEnglish("bad")).toBeNull();
  });

  test("rejects out-of-range clock values", () => {
    expect(cronToEnglish("99 25 * * *")).toBeNull();
  });
});

describe("looksLikeCron", () => {
  test("accepts 5-field expressions", () => {
    expect(looksLikeCron("*/10 2-4 * * 0,6")).toBe(true);
  });

  test("rejects wrong field counts and characters", () => {
    expect(looksLikeCron("* * * *")).toBe(false);
    expect(looksLikeCron("a b c d e")).toBe(false);
  });
});
