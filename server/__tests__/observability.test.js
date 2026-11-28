import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../db.js', () => ({
  pool: { query: vi.fn() },
}))

import { pool } from '../db.js'
import { createObservabilityRoutes } from '../routes/observability.js'

function createResponse() {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  }
}

describe('observability ingest', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    pool.query.mockResolvedValue([{}])
  })

  it('accepts the batched event payload sent by the frontend', async () => {
    const { ingestEvent } = createObservabilityRoutes()
    const res = createResponse()

    await ingestEvent(
      {
        body: {
          events: [
            { eventName: 'station_select', sessionId: 'session-1', properties: { country: 'NL' } },
            { eventName: 'play_start', sessionId: 'session-1' },
          ],
        },
      },
      res,
    )

    expect(pool.query).toHaveBeenCalledTimes(2)
    expect(res.status).toHaveBeenCalledWith(202)
    expect(res.json).toHaveBeenCalledWith({ accepted: 2 })
  })

  it('still accepts a single event for backwards compatibility', async () => {
    const { ingestEvent } = createObservabilityRoutes()
    const res = createResponse()

    await ingestEvent(
      { body: { eventName: 'station_select', sessionId: 'session-1' } },
      res,
    )

    expect(pool.query).toHaveBeenCalledTimes(1)
    expect(res.json).toHaveBeenCalledWith({ accepted: 1 })
  })
})
