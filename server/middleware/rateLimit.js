import { sendApiError, getClientIdentifier as getDefaultClientIdentifier } from './helpers.js'

const DEFAULT_WINDOW_MS = 60000
const DEFAULT_MAX_REQUESTS = 5
const DEFAULT_ERROR_MESSAGE = 'Too many requests. Please try again later.'
const DEFAULT_CLEANUP_INTERVAL_MS = 60_000

function resolveCustomBody(value, context) {
  return typeof value === 'function' ? value(context) : value
}

/**
 * Canonical in-memory rate limiter for all API routes.
 *
 * Existing callers can keep passing `stateMap`, `windowMs`, `maxRequests` and
 * `errorMessage`. Additional options:
 * - `trustForwardedFor`: opt in to the first `x-forwarded-for` value (off by default).
 * - `clientIdentifier`: custom `(req) => key` factory, overriding the default lookup.
 * - `errorBody` / `errorResponse`: custom 429 body (object or `(context) => body`).
 * - `errorCode`: code used by the default `{ code, message }` error shape.
 * - `cleanupIntervalMs`: throttle periodic cleanup of expired state entries.
 */
export function createRateLimiter({
  stateMap = new Map(),
  windowMs = DEFAULT_WINDOW_MS,
  maxRequests = DEFAULT_MAX_REQUESTS,
  errorMessage = DEFAULT_ERROR_MESSAGE,
  errorCode = 'RATE_LIMITED',
  errorBody,
  errorResponse,
  trustForwardedFor = false,
  clientIdentifier,
  cleanupIntervalMs = DEFAULT_CLEANUP_INTERVAL_MS,
} = {}) {
  let lastCleanupAt = 0

  function cleanupExpired(now) {
    if (cleanupIntervalMs > 0 && now - lastCleanupAt < cleanupIntervalMs) return
    lastCleanupAt = now

    for (const [key, entry] of stateMap.entries()) {
      if (now - entry.windowStart >= windowMs) {
        stateMap.delete(key)
      }
    }
  }

  function identifyClient(req) {
    if (typeof clientIdentifier === 'function') {
      return clientIdentifier(req)
    }
    return getDefaultClientIdentifier(req, { trustForwardedFor })
  }

  return (req, res, next) => {
    const clientId = identifyClient(req)
    const now = Date.now()

    cleanupExpired(now)

    const current = stateMap.get(clientId) ?? { count: 0, windowStart: now }
    if (now - current.windowStart >= windowMs) {
      current.count = 0
      current.windowStart = now
    }

    current.count += 1
    stateMap.set(clientId, current)

    if (current.count > maxRequests) {
      const context = { req, res, clientId, count: current.count, errorMessage }
      const customResponse = resolveCustomBody(errorResponse, context)
        ?? resolveCustomBody(errorBody, context)

      if (customResponse !== undefined && customResponse !== null) {
        res.status(429).json(customResponse)
        return
      }

      sendApiError(res, 429, errorCode, errorMessage)
      return
    }

    next()
  }
}
