import type { Redis } from "ioredis";

export const LEADER_KEY = "scheduler:leader";
export const LEADER_TTL_MS = 10_000;
export const LEADER_RENEW_INTERVAL_MS = 3_000;

const RENEW_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 1
end
return 0
`;

const RELEASE_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return 1
end
return 0
`;

/** Attempts to become the scheduler leader (SET NX with a TTL). */
export async function tryAcquireLeadership(
  redis: Redis,
  workerId: string,
  key: string = LEADER_KEY,
): Promise<boolean> {
  const result = await redis.set(key, workerId, "PX", LEADER_TTL_MS, "NX");
  return result === "OK";
}

/** Extends the lease only if this worker still holds it (compare-and-set). */
export async function renewLeadership(
  redis: Redis,
  workerId: string,
  key: string = LEADER_KEY,
): Promise<boolean> {
  const result = await redis.eval(RENEW_LUA, 1, key, workerId, String(LEADER_TTL_MS));
  return result === 1;
}

/** Releases the lease only if this worker still holds it. */
export async function releaseLeadership(
  redis: Redis,
  workerId: string,
  key: string = LEADER_KEY,
): Promise<void> {
  await redis.eval(RELEASE_LUA, 1, key, workerId);
}
