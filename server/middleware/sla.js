// ─── In-memory SLA metrics ring-buffer ───────────────────────────────────────
// Tracks server-side request outcomes (status + duration) for the last
// METRICS_MAX_ENTRIES entries per endpoint. Used to compute p95 latency and
// server-side availability without a DB query.

const METRICS_MAX_ENTRIES = 2000
const METRICS_WINDOW_MS = 24 * 60 * 60 * 1000  // 24 h
const SLA_TARGET_PCT = 99.5

/** @type {Map<string, Array<{ts: number, duration: number, ok: boolean}>>} */
const metricsStore = new Map()

// req.path is the raw pathname: /api/stations/<uuid> would otherwise create a
// separate ring buffer per station and grow without bound. Normalize ids (and
// trailing slashes) so one route maps to one metric bucket.
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const HEX_ID_PATTERN = /\b[0-9a-f]{16,}\b/gi
const NUMERIC_SEGMENT_PATTERN = /\/(\d+)(?=\/|$)/g

export function normalizeEndpointPath(rawPath) {
  let path = String(rawPath ?? '').split('?')[0]
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1)
  path = path
    .replace(UUID_PATTERN, ':id')
    .replace(HEX_ID_PATTERN, ':id')
    .replace(NUMERIC_SEGMENT_PATTERN, '/:id')
  return path || '/'
}

function recordMetric(endpoint, duration, status) {
  const ok = status > 0 && status < 500
  const entry = { ts: Date.now(), duration, ok }
  let entries = metricsStore.get(endpoint)
  if (!entries) {
    entries = []
    metricsStore.set(endpoint, entries)
  }
  entries.push(entry)
  if (entries.length > METRICS_MAX_ENTRIES) {
    entries.splice(0, entries.length - METRICS_MAX_ENTRIES)
  }
}

export function createSLAMiddleware() {
  return (req, res, next) => {
    const start = Date.now()
    res.on('finish', () => {
      const endpoint = normalizeEndpointPath(req.path)
      if (endpoint.startsWith('/api/observability')) return
      recordMetric(endpoint, Date.now() - start, res.statusCode)
    })
    next()
  }
}

export function getRecentEntries(endpointFilter) {
  const cutoff = Date.now() - METRICS_WINDOW_MS
  const result = []
  for (const [ep, entries] of metricsStore.entries()) {
    if (endpointFilter && !ep.startsWith(endpointFilter)) continue
    for (const entry of entries) {
      if (entry.ts >= cutoff) result.push(entry)
    }
  }
  return result
}

export function calcP95(entries) {
  if (entries.length === 0) return null
  const sorted = entries.map((e) => e.duration).sort((a, b) => a - b)
  const idx = Math.floor(sorted.length * 0.95)
  return sorted[Math.min(idx, sorted.length - 1)]
}

export function calcAvailability(entries) {
  if (entries.length === 0) return null
  const successCount = entries.filter((e) => e.ok).length
  return Number(((successCount / entries.length) * 100).toFixed(3))
}

/** Test helper: keeps endpoint buckets isolated between test cases. */
export function resetMetrics() {
  metricsStore.clear()
}

export const SLA_TARGET = SLA_TARGET_PCT
