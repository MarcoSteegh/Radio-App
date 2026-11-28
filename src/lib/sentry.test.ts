import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sentryMock = vi.hoisted(() => ({
  init: vi.fn(),
  setTag: vi.fn(),
  setContext: vi.fn(),
  browserTracingIntegration: vi.fn(() => ({ name: 'browserTracingIntegration' })),
}))
const correlationMock = vi.hoisted(() => ({ getCorrelationId: vi.fn(() => 'corr-123') }))

vi.mock('@sentry/react', () => sentryMock)
vi.mock('./correlation', () => correlationMock)

describe('sentry bootstrap', () => {
  beforeEach(() => {
    vi.resetModules()
    sentryMock.init.mockClear()
    sentryMock.setTag.mockClear()
    sentryMock.setContext.mockClear()
    correlationMock.getCorrelationId.mockClear()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('attaches the shared correlation id when a DSN is configured', async () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.test/1')

    await import('./sentry')

    expect(sentryMock.init).toHaveBeenCalledOnce()
    expect(correlationMock.getCorrelationId).toHaveBeenCalledOnce()
    expect(sentryMock.setTag).toHaveBeenCalledWith('correlation_id', 'corr-123')
    expect(sentryMock.setContext).toHaveBeenCalledWith('session', { id: 'corr-123' })
  })

  it('does not initialise Sentry without a DSN', async () => {
    vi.stubEnv('VITE_SENTRY_DSN', '')

    await import('./sentry')

    expect(sentryMock.init).not.toHaveBeenCalled()
    expect(sentryMock.setTag).not.toHaveBeenCalled()
  })
})
