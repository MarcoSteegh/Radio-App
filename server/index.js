import 'dotenv/config'
import * as Sentry from '@sentry/node'
import express from 'express'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pool } from './db.js'
import { createCorsMiddleware } from './middleware/cors.js'
import { createRateLimiter } from './middleware/rateLimit.js'
import { createRateLimitStoreFromEnv } from './middleware/rateLimitStore.js'
import { createSLAMiddleware } from './middleware/sla.js'
import { createServiceKeyMiddleware } from './middleware/serviceKey.js'
import { createAuthService } from './middleware/auth.js'
import { createMysqlRevocationStore } from './middleware/tokenRevocationStore.js'
import { createMysqlAuthAuditLog } from './middleware/authAuditLog.js'
import { INSTANCE_ID } from './middleware/instanceIdentity.js'
import { createImageProxy } from './routes/imageProxy.js'
import { createImageCache } from './routes/imageCache.js'
import { createStationRoutes } from './routes/stations.js'
import { createSubmissionRoutes, createAdminSubmissionRoutes } from './routes/submissions.js'
import { createObservabilityRoutes, createAdminObservabilityRoutes } from './routes/observability.js'
import { createHealthRoute } from './routes/health.js'
import { createAdminAuthRoutes } from './routes/adminAuth.js'
import { createBulkUpsertRoute } from './routes/bulkUpsert.js'
import { createAudioProxy } from './routes/audioProxy.js'
import { createSecurityHeadersMiddleware } from './middleware/securityHeaders.js'
import { sendApiError, parseEnvFlag } from './middleware/helpers.js'
import { runMigrations } from './migrate.js'

// Read from package.json directly so the version is correct regardless of
// whether the server was started through an npm script.
const APP_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  } catch {
    return '0.0.0'
  }
})()
const SENTRY_DSN = process.env.SENTRY_DSN
if (SENTRY_DSN) {
  Sentry.init({
    dsn: SENTRY_DSN,
    environment: process.env.NODE_ENV ?? 'development',
    tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.2 : 1.0,
  })
}

const app = express()

const {
  API_PORT = '3000',
  API_HOST = '127.0.0.1',
  API_CORS_ORIGIN = '',
  SERVICE_KEY = '',
  ADMIN_USERNAME = 'admin',
  ADMIN_PASSWORD = '',
  ADMIN_TOKEN_SECRET = '',
  ADMIN_TOKEN_TTL_SECONDS = '28800',
  SUBMISSION_RATE_LIMIT_WINDOW_MS = '60000',
  SUBMISSION_RATE_LIMIT_MAX = '5',
  IMAGE_PROXY_CACHE_TTL_MS = '600000',
  IMAGE_PROXY_CACHE_MAX_ITEMS = '500',
  IMAGE_PROXY_RATE_LIMIT_WINDOW_MS = '60000',
  IMAGE_PROXY_RATE_LIMIT_MAX = '120',
  IMAGE_PROXY_ALLOWED_HOSTS = '',
  AUDIO_PROXY_RATE_LIMIT_WINDOW_MS = '60000',
  AUDIO_PROXY_RATE_LIMIT_MAX = '30',
  TRUST_PROXY = 'false',
  TRUST_FORWARDED_FOR = 'false',
  ADMIN_COOKIE_NAME = 'radio_admin_session',
  ADMIN_COOKIE_SECURE = process.env.NODE_ENV === 'production' ? 'true' : 'false',
  ADMIN_COOKIE_SAME_SITE = 'Lax',
  ADMIN_COOKIE_PATH = '/api/admin',
  // Test-only escape hatch for the production smoke test (CI has no database).
  // Never enable this in a real deployment: migrations must run before traffic.
  SKIP_MIGRATIONS_FOR_SMOKE_TEST = 'false',
} = process.env

const REQUIRED_PRODUCTION_SECRETS = [
  'SERVICE_KEY',
  'ADMIN_USERNAME',
  'ADMIN_PASSWORD',
  'ADMIN_TOKEN_SECRET',
  'MYSQL_PASSWORD',
]
const WEAK_PRODUCTION_VALUES = new Set([
  'admin',
  'change-me',
  'change-me-to-a-long-random-secret',
  'dev-secret',
  'radio',
  'secret',
  'password',
])

function assertProductionConfig() {
  if (process.env.NODE_ENV !== 'production') return

  const missing = REQUIRED_PRODUCTION_SECRETS.filter((key) => !String(process.env[key] ?? '').trim())
  const weak = REQUIRED_PRODUCTION_SECRETS.filter((key) =>
    WEAK_PRODUCTION_VALUES.has(String(process.env[key] ?? '').trim().toLowerCase()),
  )

  if (missing.length > 0) {
    throw new Error(`Missing required production environment variables: ${missing.join(', ')}`)
  }
  if (weak.length > 0) {
    throw new Error(`Weak or default values are not allowed in production: ${weak.join(', ')}`)
  }
  if (ADMIN_COOKIE_SECURE !== 'true') {
    throw new Error('ADMIN_COOKIE_SECURE must be true in production.')
  }
  if (parseEnvFlag(SKIP_MIGRATIONS_FOR_SMOKE_TEST)) {
    throw new Error('SKIP_MIGRATIONS_FOR_SMOKE_TEST is forbidden in production; migrations must run before traffic.')
  }
}

assertProductionConfig()

// Forwarded headers are only used for rate-limit keys when a trusted proxy is configured.
const trustForwardedFor = parseEnvFlag(TRUST_PROXY) || parseEnvFlag(TRUST_FORWARDED_FOR)

// ─── CORS ───────────────────────────────────────────────────────────────────
const configuredCorsOrigins = API_CORS_ORIGIN
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean)

const defaultCorsOrigins = process.env.NODE_ENV === 'production'
  ? []
  : ['http://localhost:5173', 'http://127.0.0.1:5173']

const allowedCorsOrigins = new Set(
  [...defaultCorsOrigins, ...configuredCorsOrigins]
    .map((origin) => origin.toLowerCase()),
)

app.use(createCorsMiddleware(allowedCorsOrigins, {
  allowLocalhostDev: process.env.NODE_ENV !== 'production',
}))
app.use(createSecurityHeadersMiddleware())
app.use(express.json({ limit: '2mb' }))
app.use(createSLAMiddleware())

// ─── Shared State ───────────────────────────────────────────────────────────
// Rate limiting and caches are process-local by default. Set
// RATE_LIMIT_STORE=redis + REDIS_URL so all instances share one limiter state
// when running more than one API replica.
const rateLimitStore = await createRateLimitStoreFromEnv()

// Block-log de-duplication is best-effort and stays process-local.
const imageProxyBlockedLogState = new Map()
const imageProxyCache = createImageCache({
  ttlMs: Math.max(30000, Number(IMAGE_PROXY_CACHE_TTL_MS) || 600000),
  maxItems: Math.max(50, Number(IMAGE_PROXY_CACHE_MAX_ITEMS) || 500),
})
const imageProxyAllowedHosts = IMAGE_PROXY_ALLOWED_HOSTS
  .split(',')
  .map((item) => item.trim().toLowerCase())
  .filter(Boolean)

// ─── Auth Service ───────────────────────────────────────────────────────────
// Revocation and the audit trail are shared via MySQL: an in-memory Map would
// let a revoked token stay valid on another replica. Migrations 004/005 create
// both tables before the server accepts traffic.
const adminTokenRevocations = createMysqlRevocationStore(pool)
const adminAuthAuditLog = createMysqlAuthAuditLog(pool)

const authService = createAuthService({
  adminUsername: ADMIN_USERNAME,
  adminPassword: ADMIN_PASSWORD,
  adminTokenSecret: ADMIN_TOKEN_SECRET,
  adminTokenTtlSeconds: ADMIN_TOKEN_TTL_SECONDS,
  adminCookieName: ADMIN_COOKIE_NAME,
  adminCookieSecure: ADMIN_COOKIE_SECURE,
  adminCookieSameSite: ADMIN_COOKIE_SAME_SITE,
  adminCookiePath: ADMIN_COOKIE_PATH,
  revocationStore: adminTokenRevocations,
})

// ─── Rate Limiters ──────────────────────────────────────────────────────────
const enforceSubmissionRateLimit = createRateLimiter({
  store: rateLimitStore,
  windowMs: Math.max(1000, Number(SUBMISSION_RATE_LIMIT_WINDOW_MS) || 60000),
  maxRequests: Math.max(1, Number(SUBMISSION_RATE_LIMIT_MAX) || 5),
  errorMessage: 'Too many submissions. Please try again later.',
  trustForwardedFor,
})

const enforceImageProxyRateLimit = createRateLimiter({
  store: rateLimitStore,
  windowMs: Math.max(1000, Number(IMAGE_PROXY_RATE_LIMIT_WINDOW_MS) || 60000),
  maxRequests: Math.max(1, Number(IMAGE_PROXY_RATE_LIMIT_MAX) || 120),
  errorMessage: 'Too many image proxy requests. Please try again later.',
  trustForwardedFor,
  // A proxy without a working limiter is an open SSRF/bandwidth relay.
  failOpen: false,
})

const enforceObservabilityRateLimit = createRateLimiter({
  store: rateLimitStore,
  windowMs: 60000,
  maxRequests: 240,
  errorMessage: 'Too many observability events. Please try again later.',
  trustForwardedFor,
})

const enforceAdminLoginRateLimit = createRateLimiter({
  store: rateLimitStore,
  windowMs: 60000,
  maxRequests: 10,
  errorMessage: 'Too many login attempts. Please try again later.',
  trustForwardedFor,
  failOpen: false,
})

const enforceAudioProxyRateLimit = createRateLimiter({
  store: rateLimitStore,
  windowMs: Math.max(1000, Number(AUDIO_PROXY_RATE_LIMIT_WINDOW_MS) || 60000),
  maxRequests: Math.max(1, Number(AUDIO_PROXY_RATE_LIMIT_MAX) || 30),
  errorMessage: 'Too many audio proxy requests.',
  errorBody: { error: 'Too many audio proxy requests.' },
  trustForwardedFor,
  // Same reasoning as the image proxy: no store means no relay.
  failOpen: false,
})

const requireServiceKey = createServiceKeyMiddleware(SERVICE_KEY)

// ─── Routes ─────────────────────────────────────────────────────────────────
const stationRoutes = createStationRoutes()
const submissionRoutes = createSubmissionRoutes({ trustForwardedFor })
const adminSubmissionRoutes = createAdminSubmissionRoutes({ trustForwardedFor })
const observabilityRoutes = createObservabilityRoutes()
const adminObservabilityRoutes = createAdminObservabilityRoutes()
const healthRoute = createHealthRoute(APP_VERSION)
const adminAuthRoutes = createAdminAuthRoutes(authService, adminAuthAuditLog)
const bulkUpsertRoute = createBulkUpsertRoute()
const imageProxy = createImageProxy({
  imageProxyCache,
  imageProxyBlockedLogState,
  imageProxyAllowedHosts,
  cacheTtlMs: Math.max(30000, Number(IMAGE_PROXY_CACHE_TTL_MS) || 600000),
  cacheMaxItems: Math.max(50, Number(IMAGE_PROXY_CACHE_MAX_ITEMS) || 500),
})

// ─── Health ─────────────────────────────────────────────────────────────────
app.get('/api/health', healthRoute.getHealth)
app.get('/api/readyz', healthRoute.getReadiness)

// ─── Observability Ingest ───────────────────────────────────────────────────
app.post('/api/observability/events', enforceObservabilityRateLimit, observabilityRoutes.ingestEvent)
app.post('/api/observability/errors', enforceObservabilityRateLimit, observabilityRoutes.ingestError)

// ─── Admin Auth ─────────────────────────────────────────────────────────────
app.post('/api/admin/login', enforceAdminLoginRateLimit, adminAuthRoutes.login)
app.get('/api/admin/auth-status', adminAuthRoutes.authStatusUnprotected)
app.post('/api/admin/refresh', authService.requireAdminAuth, adminAuthRoutes.refresh)
app.post('/api/admin/logout', authService.requireAdminAuth, adminAuthRoutes.logout)
app.get('/api/admin/auth/audit', authService.requireAdminAuth, adminAuthRoutes.getAuditLog)

// ─── Audio Proxy ─────────────────────────────────────────────────────────────
const audioProxy = createAudioProxy({ rateLimiter: enforceAudioProxyRateLimit })
app.use('/api', audioProxy)

// ─── Image Proxy ────────────────────────────────────────────────────────────
app.get('/api/image-proxy', enforceImageProxyRateLimit, imageProxy.handleImageProxy)

// ─── Station Queries ────────────────────────────────────────────────────────
app.get('/api/stations/search', stationRoutes.searchStations)
app.get('/api/stations/geo-count', stationRoutes.getGeoStationCount)
app.get('/api/stations/geo', stationRoutes.getGeoStations)
app.get('/api/stations/by-url', stationRoutes.getStationByUrl)

// ─── Submissions ────────────────────────────────────────────────────────────
app.post('/api/submissions', enforceSubmissionRateLimit, submissionRoutes.submitStation)

// ─── Admin Submissions ──────────────────────────────────────────────────────
app.get('/api/admin/submissions', authService.requireAdminAuth, adminSubmissionRoutes.getSubmissions)
app.get('/api/admin/submissions/count', authService.requireAdminAuth, adminSubmissionRoutes.getSubmissionsCount)
app.patch('/api/admin/submissions/:id', authService.requireAdminAuth, adminSubmissionRoutes.updateSubmission)

// ─── Admin Observability ────────────────────────────────────────────────────
app.get('/api/admin/observability/summary', authService.requireAdminAuth, async (_req, res) => {
  const { getRecentEntries, calcAvailability, calcP95, SLA_TARGET } = await import('./middleware/sla.js')
  const allServerEntries = getRecentEntries()
  const serverAvailabilityPct = calcAvailability(allServerEntries)
  const serverP95LatencyMs = calcP95(allServerEntries)
  const errorBudgetRemainingPct = serverAvailabilityPct === null
    ? null
    : Number((Math.max(0, serverAvailabilityPct - SLA_TARGET) / (100 - SLA_TARGET) * 100).toFixed(2))

  res.locals.sla = {
    instance_id: INSTANCE_ID,
    target_pct: SLA_TARGET,
    availability_pct: serverAvailabilityPct,
    error_budget_remaining_pct: errorBudgetRemainingPct,
    p95_latency_ms: serverP95LatencyMs,
    total_requests_tracked: allServerEntries.length,
  }

  adminObservabilityRoutes.getSummary(_req, res)
})

// ─── Bulk Upsert ────────────────────────────────────────────────────────────
app.post('/api/admin/stations/bulk-upsert', requireServiceKey, bulkUpsertRoute.bulkUpsert)

// ─── API 404 + Static SPA ───────────────────────────────────────────────────
app.use('/api', (_req, res) => {
  sendApiError(res, 404, 'NOT_FOUND', 'Endpoint not found.')
})

const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist')
if (fs.existsSync(path.join(distDir, 'index.html'))) {
  app.use(express.static(distDir, { index: false }))
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next()
      return
    }
    res.sendFile(path.join(distDir, 'index.html'))
  })
}

// ─── Sentry Error Handler ───────────────────────────────────────────────────
if (SENTRY_DSN) {
  Sentry.setupExpressErrorHandler(app)
}

// ─── Initialize & Start ─────────────────────────────────────────────────────
async function start() {
  if (!parseEnvFlag(SKIP_MIGRATIONS_FOR_SMOKE_TEST)) {
    try {
      await runMigrations()
    } catch (error) {
      console.error('Migrations failed:', error)
      if (SENTRY_DSN) {
        Sentry.captureException(error, { tags: { phase: 'migrations' } })
      }
      process.exit(1)
    }
  }
  const server = app.listen(Number(API_PORT), API_HOST, () => {
    console.log(`API listening on http://${API_HOST}:${API_PORT}`)
  })

  const shutdown = (signal) => {
    console.log(`\n${signal} received, shutting down gracefully...`)
    server.close(() => {
      console.log('HTTP server closed.')
      void pool.end().then(() => {
        console.log('Database pool closed.')
        process.exit(0)
      })
    })
    setTimeout(() => {
      console.error('Forced shutdown after timeout.')
      process.exit(1)
    }, 10_000)
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

void start()
