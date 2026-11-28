import {
  sendApiError,
  getClientIdentifier as getDefaultClientIdentifier,
} from './helpers.js'
import { createMapStore, isFailOpenConfigured } from './rateLimitStore.js'

const DEFAULT_WINDOW_MS = 60000
const DEFAULT_MAX_REQUESTS = 5
const DEFAULT_ERROR_MESSAGE = 'Too many requests. Please try again later.'
const DEFAULT_CLEANUP_INTERVAL_MS = 60_000

function resolveCustomBody(value, context) {
  return typeof value === 'function' ? value(context) : value
}

/**
 * Canonical rate limiter for all API routes.
 *
 * State lives in a pluggable store (see `rateLimitStore.js`). By default that
 * is in-memory (single process); set RATE_LIMIT_STORE=redis + REDIS_URL for
 * shared state across horizontally scaled instances.
 *
 * Existing callers can keep passing `stateMap` (a Map); it is adapted to the
 * store interface internally. Additional options:
 * - `store`: pluggable backing store; `increment` is preferred (atomic).
 * - `trustForwardedFor`: opt in to the first `x-forwarded-for` value (off by default).
 * - `clientIdentifier`: custom `(req) => key` factory, overriding the default lookup.
 * - `errorBody` / `errorResponse`: custom 429 body (object or `(context) => body`).
 * - `errorCode`: code used by the default `{ code, message }` error shape.
 * - `cleanupIntervalMs`: throttle periodic cleanup of expired state entries.
 * - `failOpen`: when the store errors, allow the request instead of failing it.
 *   Security-sensitive limiters should pass `false`.
 */
export function createRateLimiter({
  stateMap,
  store,
  windowMs = DEFAULT_WINDOW_MS,
  maxRequests = DEFAULT_MAX_REQUESTS,
  errorMessage = DEFAULT_ERROR_MESSAGE,
  errorCode = 'RATE_LIMITED',
  errorBody,
  errorResponse,
  trustForwardedFor = false,
  clientIdentifier,
  cleanupIntervalMs = DEFAULT_CLEANUP_INTERVAL_MS,
  failOpen,
} = {}) {
  const stateStore = store ?? createMapStore(stateMap ?? new Map())
  const failOpenOnStoreError = failOpen ?? isFailOpenConfigured(process.env)
  let lastCleanupAt = 0

  async function cleanupExpired(now) {
    if (cleanupIntervalMs > 0 && now - lastCleanupAt < cleanupIntervalMs) return
    lastCleanupAt = now
    await stateStore.cleanup(windowMs, now)
  }

  function identifyClient(req) {
    if (typeof clientIdentifier === 'function') {
      return clientIdentifier(req)
    }
    return getDefaultClientIdentifier(req, { trustForwardedFor })
  }

  // Prefer the store's atomic increment. The get/set fallback keeps custom
  // stores working, but is only race-free for a single process.
  async function consumeSlot(clientId, now) {
    if (typeof stateStore.increment === 'function') {
      return stateStore.increment(clientId, windowMs, now)
    }
    let current = await stateStore.get(clientId)
    if (!current || now - current.windowStart >= windowMs) {
      current = { count: 0, windowStart: now }
    }
    current.count += 1
    await stateStore.set(clientId, current, windowMs)
    return current
  }

  return async (req, res, next) => {
    const clientId = identifyClient(req)
    const now = Date.now()

    try {
      await cleanupExpired(now)
      const { count } = await consumeSlot(clientId, now)

      if (count > maxRequests) {
        const context = { req, res, clientId, count, errorMessage }
        const customResponse =
          resolveCustomBody(errorResponse, context) ??
          resolveCustomBody(errorBody, context)

        if (customResponse !== undefined && customResponse !== null) {
          res.status(429).json(customResponse)
          return
        }

        sendApiError(res, 429, errorCode, errorMessage)
        return
      }

      next()
    } catch (error) {
      // Store outage: fail open only where explicitly allowed. Limiting for
      // proxies and admin endpoints must fail closed (503).
      if (failOpenOnStoreError) {
        console.error(`[rate-limit] store error, failing open: ${error.message}`)
        next()
        return
      }
      console.error(`[rate-limit] store error, failing closed: ${error.message}`)
      sendApiError(res, 503, 'RATE_LIMIT_UNAVAILABLE', 'Rate limit state unavailable.')
    }
  }
}
