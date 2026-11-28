import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  calcAvailability,
  calcP95,
  createSLAMiddleware,
  getRecentEntries,
  normalizeEndpointPath,
  resetMetrics,
} from '../middleware/sla.js'

describe('SLA middleware', () => {
  beforeEach(() => resetMetrics())

  describe('normalizeEndpointPath', () => {
    it('collapses UUIDs, hex ids and numeric ids into one bucket per route', () => {
      expect(normalizeEndpointPath('/api/stations/550e8400-e29b-41d4-a716-446655440000'))
        .toBe('/api/stations/:id')
      expect(normalizeEndpointPath('/api/stations/0123456789abcdef0123456789abcdef'))
        .toBe('/api/stations/:id')
      expect(normalizeEndpointPath('/api/admin/submissions/42'))
        .toBe('/api/admin/submissions/:id')
    })

    it('strips query strings and trailing slashes', () => {
      expect(normalizeEndpointPath('/api/stations/search?q=jazz&offset=10'))
        .toBe('/api/stations/search')
      expect(normalizeEndpointPath('/api/health/')).toBe('/api/health')
      expect(normalizeEndpointPath('/')).toBe('/')
    })

    it('leaves static routes untouched', () => {
      expect(normalizeEndpointPath('/api/image-proxy')).toBe('/api/image-proxy')
    })
  })

  it('records normalized endpoints and excludes observability traffic', () => {
    const middleware = createSLAMiddleware()
    const handlers = {}
    const res = {
      statusCode: 200,
      on: vi.fn((event, handler) => { handlers[event] = handler }),
    }
    const next = vi.fn()

    middleware({ path: '/api/stations/550e8400-e29b-41d4-a716-446655440000' }, res, next)
    expect(next).toHaveBeenCalledTimes(1)
    handlers.finish()

    middleware({ path: '/api/observability/events' }, res, next)
    handlers.finish()

    const entries = getRecentEntries('/api/stations')
    expect(entries).toHaveLength(1)
    expect(entries[0].ok).toBe(true)
    expect(getRecentEntries('/api/observability')).toHaveLength(0)
  })

  it('computes p95 latency and availability from recorded entries', () => {
    const middleware = createSLAMiddleware()
    const finishHandlers = []

    function record(statusCode) {
      const handlers = {}
      const res = {
        statusCode,
        on: vi.fn((event, handler) => { handlers[event] = handler }),
      }
      middleware({ path: '/api/health' }, res, vi.fn())
      finishHandlers.push(handlers.finish)
    }

    record(500)
    record(200)
    finishHandlers.forEach((handler) => handler())

    const entries = getRecentEntries('/api/health')
    expect(entries).toHaveLength(2)
    expect(calcP95(entries)).toBeGreaterThanOrEqual(0)
    expect(calcAvailability(entries)).toBe(50)
    expect(calcP95([])).toBeNull()
    expect(calcAvailability([])).toBeNull()
  })
})
