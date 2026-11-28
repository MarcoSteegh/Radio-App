import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const correlationMock = vi.hoisted(() => ({ getCorrelationId: vi.fn(() => 'corr-123') }))
vi.mock('./correlation', () => correlationMock)

describe('observability correlation', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    vi.stubEnv('VITE_API_BASE_URL', 'http://localhost:3000/api')
    vi.stubEnv('VITE_OBSERVABILITY_ENABLED', 'true')
    correlationMock.getCorrelationId.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('uses the shared id for both events and errors', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    const { trackEvent, trackError } = await import('./observability')

    trackEvent('app_open', { source: 'test' })
    trackError({ source: 'test', message: 'boom' })
    await vi.runAllTimersAsync()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const bodies = fetchMock.mock.calls.map((call) => String(call[1]?.body ?? ''))
    expect(bodies.every((body) => body.includes('corr-123'))).toBe(true)
    expect(correlationMock.getCorrelationId).toHaveBeenCalled()
  })
})
