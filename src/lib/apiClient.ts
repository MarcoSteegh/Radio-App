import type { ZodType } from 'zod'
import type { Station } from '../types/station'
import type {
  AdminLoginResponse,
  AdminSubmission,
  StationSubmissionPayload,
} from '../../shared/contracts.js'

export type { AdminLoginResponse, AdminSubmission }
import {
  adminLoginResponseSchema,
  adminSubmissionListSchema,
  stationListSchema,
  submissionResultSchema,
} from '../../shared/contracts.js'
import { trackApiOutcome, trackEvent } from './observability'

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH'
  body?: unknown
  signal?: AbortSignal
  headers?: Record<string, string>
  timeoutMs?: number
}

type ApiErrorContext =
  | 'station_search'
  | 'map_geo'
  | 'admin'
  | 'submission'
  | 'generic'

export type ObservabilityEventCount = {
  event_name: string
  count: number
}

export type AdminObservabilitySummary = {
  last24h: {
    eventsByName: ObservabilityEventCount[]
    errorCount: number
    activeSessions: number
    funnel?: Array<{
      eventName: string
      sessions: number
      conversionFromPreviousPct: number
      conversionFromStartPct: number
    }>
    funnelCompletenessPct?: number
    previousFunnelCompletenessPct?: number
    funnelCompletenessTrendPct?: number
    funnelCompletenessSeries7d?: Array<{
      day: string
      completenessPct: number
    }>
    endpointErrorRates?: Array<{
      endpoint: string
      totalRequests: number
      errorRequests: number
      errorRatePct: number
    }>
    kpis?: {
      activation: {
        appOpenSessions: number
        activatedSessions: number
        activationRatePct: number | null
      }
      retention: {
        d1: {
          cohortSize: number
          retainedSessions: number
          retentionRatePct: number | null
        }
        d7: {
          cohortSize: number
          retainedSessions: number
          retentionRatePct: number | null
        }
      }
      cast: {
        attempts: number
        successes: number
        failures: number
        cancels: number
        successRatePct: number | null
      }
      streamStart: {
        attempts: number
        successes: number
        successRatePct: number | null
      }
    }
    sla?: {
      target_pct: number
      availability_pct: number | null
      error_budget_remaining_pct: number | null
      p95_latency_ms: number | null
      total_requests_tracked: number
    }
  }
}

export class ApiError extends Error {
  status: number
  code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    if (code !== undefined) {
      this.code = code
    }
  }
}

const DEFAULT_TIMEOUT_MS = 8000
const GEO_TIMEOUT_MS = 12000
const MAX_GET_RETRIES = 2

// Express serves the SPA and the API from one origin. A relative base keeps
// same-origin requests (and CSP connect-src 'self') intact in Docker; Vite's
// dev proxy forwards /api to localhost:3000 during development. Only set
// VITE_API_BASE_URL to an absolute URL for a genuinely separate API host.
const API_BASE_URL = ((import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() || '/api')
  .replace(/\/+$/, '')

// Telemetry must not inherit the querystring or per-record ids: the server
// normalizes SLA paths the same way, so one route stays one metric bucket.
function normalizeApiPath(path: string): string {
  const withoutQuery = path.split('?')[0] ?? path
  return withoutQuery
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/\/\d+(?=\/|$)/g, '/:id')
}

function buildUrl(path: string, query?: Record<string, string | number | undefined>) {
  const url = `${API_BASE_URL}${path}`
  if (!query) return url

  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) search.set(key, String(value))
  }
  const queryString = search.toString()
  return queryString ? `${url}?${queryString}` : url
}

function shouldIncludeCredentials(path: string): boolean {
  return path.startsWith('/admin/')
}

function isIdempotentMethod(method: string): boolean {
  return method === 'GET'
}

function shouldRetryStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

function getDefaultTimeoutMs(path: string): number {
  if (path.startsWith('/stations/geo')) {
    return GEO_TIMEOUT_MS
  }
  return DEFAULT_TIMEOUT_MS
}

function getMaxRetries(method: string): number {
  if (!isIdempotentMethod(method)) {
    return 0
  }
  return MAX_GET_RETRIES
}

function isAbortError(value: unknown): value is DOMException {
  return value instanceof DOMException && value.name === 'AbortError'
}

function isTimeoutError(value: unknown): value is DOMException {
  return value instanceof DOMException && value.name === 'TimeoutError'
}

function createCombinedAbortSignal(signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const valid = signals.filter((signal): signal is AbortSignal => Boolean(signal))
  if (valid.length === 0) {
    return undefined
  }
  if (valid.length === 1) {
    return valid[0]
  }

  const controller = new AbortController()
  const abortOnce = () => {
    if (!controller.signal.aborted) {
      controller.abort()
    }
  }

  for (const signal of valid) {
    if (signal.aborted) {
      abortOnce()
      break
    }
    signal.addEventListener('abort', abortOnce, { once: true })
  }

  return controller.signal
}

function backoffDelayMs(attempt: number): number {
  const base = 300 * 2 ** attempt
  const jitter = Math.floor(Math.random() * 120)
  return base + jitter
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

export function getApiErrorUserMessage(error: unknown, context: ApiErrorContext = 'generic'): string {
  if (!(error instanceof ApiError)) {
    if (context === 'map_geo') {
      return 'Kaartgegevens zijn tijdelijk niet bereikbaar. Probeer opnieuw. (E-NET-00)'
    }
    return 'De server is tijdelijk niet bereikbaar. Probeer het zo opnieuw. (E-NET-00)'
  }

  if (error.code === 'API_TIMEOUT') {
    if (context === 'map_geo') {
      return 'Het laden van kaartgegevens duurt te lang. Probeer opnieuw. (E-TIME-01)'
    }
    return 'De server reageert te traag. Probeer het over een paar seconden opnieuw. (E-TIME-01)'
  }

  if (error.code === 'API_NETWORK_UNAVAILABLE') {
    return 'Geen verbinding met de server. Controleer netwerk/API en probeer opnieuw. (E-NET-01)'
  }

  if (error.status === 429) {
    return 'Te veel verzoeken tegelijk. Wacht even en probeer opnieuw. (E-RATE-01)'
  }

  if (error.status >= 500) {
    if (context === 'admin') {
      return 'Admin-service tijdelijk niet beschikbaar. Probeer opnieuw. (E-SRV-ADMIN)'
    }
    if (context === 'map_geo') {
      return 'Kaartservice tijdelijk niet beschikbaar. Probeer opnieuw. (E-SRV-MAP)'
    }
    return 'De server heeft tijdelijk een probleem. Probeer het zo opnieuw. (E-SRV-01)'
  }

  if (error.status >= 400) {
    return `${error.message} (E-REQ-${error.status})`
  }

  return 'Er ging iets mis bij het laden. Probeer opnieuw. (E-APP-01)'
}

async function request<T>(
  path: string,
  options: RequestOptions = {},
  query?: Record<string, string | number | undefined>,
  responseSchema?: ZodType<T>,
): Promise<T> {
  const endpoint = normalizeApiPath(path)
  const method = options.method ?? 'GET'
  const hasBody = options.body !== undefined
  const body = hasBody ? JSON.stringify(options.body) : undefined
  const timeoutMs = options.timeoutMs ?? getDefaultTimeoutMs(path)
  const maxRetries = getMaxRetries(method)
  const requestHeaders: Record<string, string> = {
    ...(options.headers ?? {}),
  }
  if (hasBody) {
    requestHeaders['Content-Type'] = 'application/json'
  }

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const timeoutController = new AbortController()
    const timeoutId = window.setTimeout(() => {
      timeoutController.abort(new DOMException('Request timed out', 'TimeoutError'))
    }, timeoutMs)

    try {
      const combinedSignal = createCombinedAbortSignal([options.signal, timeoutController.signal])
      const response = await fetch(buildUrl(path, query), {
        method,
        credentials: shouldIncludeCredentials(path) ? 'include' : 'same-origin',
        headers: requestHeaders,
        ...(body !== undefined ? { body } : {}),
        ...(combinedSignal ? { signal: combinedSignal } : {}),
      })

      if (!response.ok) {
        let message = `API request failed with status ${response.status}`
        let code: string | undefined

        try {
          const parsed = await response.json() as { message?: string; code?: string }
          if (parsed.message) {
            message = parsed.message
          }
          if (parsed.code) {
            code = parsed.code
          }
        } catch {
          // Use fallback message when body is not JSON.
        }

        const canRetry = attempt < maxRetries && shouldRetryStatus(response.status)
        if (canRetry) {
          const delayMs = backoffDelayMs(attempt)
          trackEvent('api_retry_scheduled', {
            path: endpoint,
            method,
            status: response.status,
            attempt: attempt + 1,
            retryInMs: delayMs,
          })
          await wait(delayMs)
          continue
        }

        trackApiOutcome({
          path: endpoint,
          method,
          status: response.status,
          ...(code !== undefined ? { code } : {}),
          message,
        })

        throw new ApiError(message, response.status, code)
      }

      const rawResponse: unknown = await response.json()
      if (responseSchema) {
        const parsed = responseSchema.safeParse(rawResponse)
        if (!parsed.success) {
          trackApiOutcome({
            path: endpoint,
            method,
            status: response.status,
            code: 'INVALID_RESPONSE',
            message: 'API response did not match the shared contract.',
          })
          throw new ApiError('API response did not match the shared contract.', response.status, 'INVALID_RESPONSE')
        }
        trackApiOutcome({ path: endpoint, method, status: response.status })
        return parsed.data
      }

      trackApiOutcome({
        path: endpoint,
        method,
        status: response.status,
      })

      return rawResponse as T
    } catch (error) {
      if (options.signal?.aborted && isAbortError(error)) {
        throw error
      }

      // Re-throw ApiError instances that originated from HTTP error handling above
      // (they were thrown inside the try block and must not be re-wrapped).
      if (error instanceof ApiError) {
        throw error
      }

      const timeoutHappened = timeoutController.signal.aborted && isTimeoutError(timeoutController.signal.reason)
      const transientNetworkError = error instanceof TypeError || timeoutHappened || isTimeoutError(error)
      const canRetry = attempt < maxRetries && transientNetworkError

      if (canRetry) {
        const delayMs = backoffDelayMs(attempt)
        trackEvent('api_retry_scheduled', {
          path: endpoint,
          method,
          status: 0,
          attempt: attempt + 1,
          retryInMs: delayMs,
          reason: timeoutHappened ? 'timeout' : 'network',
        })
        await wait(delayMs)
        continue
      }

      const code = timeoutHappened ? 'API_TIMEOUT' : 'API_NETWORK_UNAVAILABLE'
      const message = timeoutHappened
        ? 'Request timed out while contacting API'
        : 'Unable to reach API service'

      trackApiOutcome({
        path: endpoint,
        method,
        status: 0,
        code,
        message,
      })

      throw new ApiError(message, 0, code)
    } finally {
      window.clearTimeout(timeoutId)
    }
  }

  throw new ApiError('Request failed after retries', 0, 'API_RETRY_EXHAUSTED')
}

export async function probeApiHealth(signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(buildUrl('/health'), {
      method: 'GET',
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    })
    return response.ok
  } catch {
    return false
  }
}

export async function fetchStations(params: {
  term: string
  offset: number
  limit: number
  signal?: AbortSignal
}): Promise<Station[]> {
  return request<Station[]>('/stations/search', params.signal ? { signal: params.signal } : {}, {
    q: params.term,
    offset: params.offset,
    limit: params.limit,
  }, stationListSchema)
}

export async function fetchGeoStations(params: { offset: number; limit: number }): Promise<Station[]> {
  return request<Station[]>('/stations/geo', {}, {
    offset: params.offset,
    limit: params.limit,
  }, stationListSchema)
}

export async function findStationByUrl(url: string): Promise<{ stationuuid: string } | null> {
  return request<{ stationuuid: string } | null>('/stations/by-url', {}, { url })
}

export async function submitStation(payload: StationSubmissionPayload): Promise<{ id: number; stationuuid: string }> {
  return request<{ id: number; stationuuid: string }>('/submissions', {
    method: 'POST',
    body: payload,
  }, undefined, submissionResultSchema)
}

export async function fetchAdminSubmissions(params: {
  status?: 'pending' | 'approved' | 'all'
  offset?: number
  limit?: number
}): Promise<AdminSubmission[]> {
  return request<AdminSubmission[]>(
    '/admin/submissions',
    {},
    {
      status: params.status ?? 'pending',
      offset: params.offset ?? 0,
      limit: params.limit ?? 100,
    },
    adminSubmissionListSchema,
  )
}

export async function updateAdminSubmission(params: {
  id: number
  approved: boolean
}): Promise<AdminSubmission | null> {
  return request<AdminSubmission | null>(
    `/admin/submissions/${params.id}`,
    {
      method: 'PATCH',
      body: { approved: params.approved },
    },
  )
}

export async function loginAdmin(params: {
  username: string
  password: string
}): Promise<AdminLoginResponse> {
  return request<AdminLoginResponse>('/admin/login', {
    method: 'POST',
    body: {
      username: params.username,
      password: params.password,
    },
  }, undefined, adminLoginResponseSchema)
}

export async function logoutAdmin(): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/admin/logout', {
    method: 'POST',
  })
}

export async function fetchAdminObservabilitySummary(): Promise<AdminObservabilitySummary> {
  return request<AdminObservabilitySummary>('/admin/observability/summary')
}
