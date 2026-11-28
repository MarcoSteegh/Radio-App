// ─── Rate limit state stores ─────────────────────────────────────────────────
// Pluggable backing store for the shared rate limiter. The default keeps all
// state in memory (single process). For horizontally scaled deployments set
// RATE_LIMIT_STORE=redis and install `ioredis`: every instance then shares one
// counter space, so limits stay correct across replicas.
//
// Store interface (all methods may be async):
//   increment(key, windowMs, now) -> { count, windowStart }  (atomic)
//   get(key)                -> entry | undefined
//   set(key, entry)         -> void
//   delete(key)             -> void
//   cleanup(windowMs, now)  -> void
//
// `increment` is the method the limiter uses. get/set remain for compatibility
// with existing callers and tests; the memory stores implement increment with
// a single synchronous map mutation, Redis implements it with one EVAL so two
// replicas can never read and write back the same count.

import { parseEnvFlag } from './helpers.js'

const REDIS_KEY_PREFIX = 'radio:rl:'

function createMapBackedStore(map) {
  return {
    type: 'memory',
    async get(key) {
      return map.get(key)
    },
    async set(key, value) {
      map.set(key, value)
    },
    async delete(key) {
      map.delete(key)
    },
    async increment(key, windowMs, now) {
      const current = map.get(key)
      if (!current || now - current.windowStart >= windowMs) {
        const fresh = { count: 1, windowStart: now }
        map.set(key, fresh)
        return fresh
      }
      // Map operations are synchronous: no await between read and write, so
      // concurrent requests in one process cannot lose an increment.
      current.count += 1
      return current
    },
    async cleanup(windowMs, now) {
      for (const [key, entry] of map.entries()) {
        if (now - entry.windowStart >= windowMs) {
          map.delete(key)
        }
      }
    },
  }
}

export function createMemoryStore() {
  return createMapBackedStore(new Map())
}

/** Adapts a plain Map so existing callers passing `stateMap` keep working. */
export function createMapStore(map) {
  return createMapBackedStore(map)
}

// INCR is atomic. EXPIRE is only set for the first increment in a window, so
// steady traffic cannot keep a key alive forever. TTL + remaining TTL give us
// a windowStart consistent with the in-memory store.
const REDIS_INCREMENT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('TTL', KEYS[1])
return { count, ttl }
`

export function createRedisStore(redisClient) {
  const redisKey = (key) => `${REDIS_KEY_PREFIX}${key}`

  async function evalIncrement(key, ttlSeconds) {
    if (typeof redisClient.eval === 'function') {
      return redisClient.eval(REDIS_INCREMENT_SCRIPT, 1, redisKey(key), String(ttlSeconds))
    }
    if (typeof redisClient.sendCommand === 'function') {
      return redisClient.sendCommand([
        'EVAL', REDIS_INCREMENT_SCRIPT, '1', redisKey(key), String(ttlSeconds),
      ])
    }
    throw new Error('Redis client does not support EVAL (required for atomic rate limits).')
  }

  return {
    type: 'redis',
    async get(key) {
      const raw = await redisClient.get(redisKey(key))
      return raw ? JSON.parse(raw) : undefined
    },
    async set(key, value, windowMs) {
      await redisClient.set(redisKey(key), JSON.stringify(value), {
        EX: Math.max(1, Math.ceil(windowMs / 1000)),
      })
    },
    async delete(key) {
      await redisClient.del(redisKey(key))
    },
    async increment(key, windowMs, now) {
      const ttlSeconds = Math.max(1, Math.ceil(windowMs / 1000))
      const [rawCount, rawTtl] = await evalIncrement(key, ttlSeconds)
      const count = Number(rawCount)
      const remainingMs = Number(rawTtl) > 0 ? Number(rawTtl) * 1000 : windowMs
      return {
        count,
        windowStart: now - Math.max(0, windowMs - Math.min(windowMs, remainingMs)),
      }
    },
    async cleanup() {
      // Expiry is delegated to the Redis TTL set by the increment script.
    },
  }
}

/**
 * Builds a store from environment configuration. Falls back to in-memory with
 * a loud warning when redis is requested but `ioredis` is not installed, so a
 * missing dependency never takes the API down.
 */
export async function createRateLimitStoreFromEnv(env = process.env, log = console) {
  const requested = String(env.RATE_LIMIT_STORE ?? 'memory').trim().toLowerCase()
  if (requested !== 'redis') {
    return createMemoryStore()
  }

  const url = String(env.REDIS_URL ?? '').trim()
  if (!url) {
    log.warn(
      'RATE_LIMIT_STORE=redis but REDIS_URL is not set; falling back to in-memory rate limiting.',
    )
    return createMemoryStore()
  }

  try {
    // Non-literal specifier so bundlers (vite/vitest) do not statically resolve
    // `ioredis`, which is an optional dependency for scaled deployments.
    const specifier = ['io', 'redis'].join('')
    const { default: Redis } = await import(/* @vite-ignore */ specifier)
    const client = new Redis(url)
    log.info(
      `Rate limiting backed by Redis (${url.replace(/:\/\/[^@]*@/, '://***@')}).`,
    )
    return createRedisStore(client)
  } catch (error) {
    log.warn(
      `RATE_LIMIT_STORE=redis but ioredis is not installed (${error.message}); falling back to in-memory rate limiting.`,
    )
    return createMemoryStore()
  }
}

export function isFailOpenConfigured(env = process.env) {
  // General availability policy: when the backing store errors out the limiter
  // fails OPEN by default so a Redis outage never takes the whole API down.
  // Security-sensitive limiters (image/audio proxy, admin login) override this
  // with `failOpen: false` in server/index.js.
  return !parseEnvFlag(env.RATE_LIMIT_FAIL_CLOSED)
}
