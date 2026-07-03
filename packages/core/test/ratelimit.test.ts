import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, test } from "vitest";
import { returnTokens, takeTokens } from "../src/ratelimit.js";
import {
  releaseLeadership,
  renewLeadership,
  tryAcquireLeadership,
} from "../src/scheduler/leader.js";
import { makeRedis } from "./helper.js";

const redis = makeRedis();
const keys: string[] = [];

function freshKey(): string {
  const key = `test:ratelimit:${randomUUID()}`;
  keys.push(key);
  return key;
}

afterAll(async () => {
  if (keys.length > 0) await redis.del(...keys);
  redis.disconnect();
});

describe("token bucket", () => {
  test("grants up to the burst and then runs dry", async () => {
    const key = freshKey();
    const now = Date.now();
    expect(await takeTokens(redis, key, 60, 100, now)).toBe(60);
    expect(await takeTokens(redis, key, 60, 10, now)).toBe(0);
  });

  test("refills at rate/60 per second", async () => {
    const key = freshKey();
    const now = Date.now();
    expect(await takeTokens(redis, key, 60, 60, now)).toBe(60);
    // 30s later → 30 tokens refilled
    expect(await takeTokens(redis, key, 60, 60, now + 30_000)).toBe(30);
    // Refill never exceeds the burst
    expect(await takeTokens(redis, key, 60, 120, now + 10 * 60_000)).toBe(60);
  });

  test("grants partially when fewer tokens remain than requested", async () => {
    const key = freshKey();
    const now = Date.now();
    expect(await takeTokens(redis, key, 10, 4, now)).toBe(4);
    expect(await takeTokens(redis, key, 10, 10, now)).toBe(6);
  });

  test("returnTokens puts unused tokens back, capped at burst", async () => {
    const key = freshKey();
    const now = Date.now();
    expect(await takeTokens(redis, key, 10, 10, now)).toBe(10);
    await returnTokens(redis, key, 10, 4, now);
    expect(await takeTokens(redis, key, 10, 10, now)).toBe(4);
    // Returning more than taken cannot exceed the burst
    await returnTokens(redis, key, 10, 999, now);
    expect(await takeTokens(redis, key, 10, 20, now)).toBe(10);
  });
});

describe("leader election", () => {
  test("only one holder; renew and release are compare-and-set", async () => {
    const key = freshKey();
    expect(await tryAcquireLeadership(redis, "worker-a", key)).toBe(true);
    expect(await tryAcquireLeadership(redis, "worker-b", key)).toBe(false);
    expect(await renewLeadership(redis, "worker-a", key)).toBe(true);
    expect(await renewLeadership(redis, "worker-b", key)).toBe(false);
    await releaseLeadership(redis, "worker-b", key); // no-op: not the holder
    expect(await renewLeadership(redis, "worker-a", key)).toBe(true);
    await releaseLeadership(redis, "worker-a", key);
    expect(await tryAcquireLeadership(redis, "worker-b", key)).toBe(true);
  });
});
