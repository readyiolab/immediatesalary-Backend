/**
 * Atomic Lua Scripts for Distributed Rate Limiting in Redis.
 *
 * Eliminates TOCTOU (Time-of-Check to Time-of-Use) race conditions across
 * distributed application nodes by running check-and-act operations atomically
 * in Redis's single execution thread.
 */

const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local cost = tonumber(ARGV[3]) or 1
local now = tonumber(ARGV[4])
local ttl = tonumber(ARGV[5]) or 3600

local data = redis.call('HMGET', key, 'tokens', 'last')
local stored_tokens = tonumber(data[1])
local last_refill = tonumber(data[2])

if stored_tokens == nil then
  stored_tokens = capacity
  last_refill = now
else
  local delta = math.max(0, now - last_refill)
  stored_tokens = math.min(capacity, stored_tokens + (delta * rate))
  last_refill = now
end

if stored_tokens < cost then
  local time_to_wait = math.ceil((cost - stored_tokens) / rate)
  redis.call('HMSET', key, 'tokens', stored_tokens, 'last', last_refill)
  redis.call('EXPIRE', key, ttl)
  return {0, math.floor(stored_tokens), time_to_wait}
else
  stored_tokens = stored_tokens - cost
  redis.call('HMSET', key, 'tokens', stored_tokens, 'last', last_refill)
  redis.call('EXPIRE', key, ttl)
  return {1, math.floor(stored_tokens), 0}
end
`;

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local cost = tonumber(ARGV[4]) or 1
local cutoff = now - window

redis.call('ZREMRANGEBYSCORE', key, 0, cutoff)
local current_count = redis.call('ZCARD', key)

if current_count + cost > limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry_after = 1
  if oldest and oldest[2] then
    local oldest_time = tonumber(oldest[2])
    retry_after = math.max(1, math.ceil((oldest_time + window - now) / 1000))
  end
  local ttl = math.ceil(window / 1000)
  redis.call('EXPIRE', key, ttl)
  return {0, math.max(0, limit - current_count), retry_after}
else
  for i = 1, cost do
    local member = tostring(now) .. ':' .. tostring(i) .. ':' .. tostring(math.random(1000, 9999))
    redis.call('ZADD', key, now, member)
  end
  local ttl = math.ceil(window / 1000)
  redis.call('EXPIRE', key, ttl)
  return {1, limit - current_count - cost, 0}
end
`;

const ATOMIC_FIXED_WINDOW_LUA = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])

local current = redis.call('INCR', key)
if current == 1 then
  redis.call('EXPIRE', key, window)
end

local ttl = redis.call('TTL', key)
if ttl < 0 then
  redis.call('EXPIRE', key, window)
  ttl = window
end

if current > limit then
  return {0, 0, ttl}
else
  return {1, limit - current, 0}
end
`;

module.exports = {
  TOKEN_BUCKET_LUA,
  SLIDING_WINDOW_LUA,
  ATOMIC_FIXED_WINDOW_LUA,
};
