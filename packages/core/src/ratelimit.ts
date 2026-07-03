import type { Redis } from "ioredis";

const BUCKET_TTL_MS = 120_000;
const MS_PER_MINUTE = 60_000;

export const rateLimitKeyForQueue = (queueId: string): string =>
  `ratelimit:queue:${queueId}`;

/**
 * Atomic token-bucket take. State lives in a Redis hash
 * `{tokens, ts}`; refill rate = ratePerMinute/60 per second; burst =
 * ratePerMinute. Returns how many of the `n` requested tokens were granted.
 */
const TAKE_LUA = `
local key = KEYS[1]
local rate = tonumber(ARGV[1])
local burst = tonumber(ARGV[2])
local requested = tonumber(ARGV[3])
local now = tonumber(ARGV[4])
local data = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(data[1])
local ts = tonumber(data[2])
if tokens == nil or ts == nil then
  tokens = burst
  ts = now
end
local elapsed = now - ts
if elapsed < 0 then elapsed = 0 end
tokens = math.min(burst, tokens + elapsed * rate / ${MS_PER_MINUTE})
local granted = math.floor(math.min(tokens, requested))
if granted < 0 then granted = 0 end
tokens = tokens - granted
redis.call('HSET', key, 'tokens', tostring(tokens), 'ts', tostring(now))
redis.call('PEXPIRE', key, ${BUCKET_TTL_MS})
return granted
`;

/** Atomic token return (for tokens taken but not used), capped at burst. */
const RETURN_LUA = `
local key = KEYS[1]
local burst = tonumber(ARGV[1])
local returned = tonumber(ARGV[2])
local data = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(data[1])
local ts = tonumber(data[2])
if tokens == nil then tokens = burst end
if ts == nil then ts = tonumber(ARGV[3]) end
tokens = math.min(burst, tokens + returned)
redis.call('HSET', key, 'tokens', tostring(tokens), 'ts', tostring(ts))
redis.call('PEXPIRE', key, ${BUCKET_TTL_MS})
return 1
`;

export async function takeTokens(
  redis: Redis,
  key: string,
  ratePerMinute: number,
  n: number,
  now: number = Date.now(),
): Promise<number> {
  if (n <= 0) return 0;
  const granted = await redis.eval(
    TAKE_LUA,
    1,
    key,
    String(ratePerMinute),
    String(ratePerMinute),
    String(n),
    String(now),
  );
  return typeof granted === "number" ? granted : Number(granted);
}

export async function returnTokens(
  redis: Redis,
  key: string,
  ratePerMinute: number,
  n: number,
  now: number = Date.now(),
): Promise<void> {
  if (n <= 0) return;
  await redis.eval(RETURN_LUA, 1, key, String(ratePerMinute), String(n), String(now));
}
