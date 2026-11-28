import { describe, it, expect, vi } from 'vitest'
import { createRateLimiter } from '../middleware/rateLimit.js'
import { createAudioProxy } from '../routes/audioProxy.js'

describe('createRateLimiter', () => {
  function mockReq(ip = '127.0.0.1', headers = {}) {
    return { ip, headers }
  }

  function mockRes() {
    const res = {
      _status: 0,
      _body: null,
      status(s) { res._status = s; return res },
      json(b) { res._body = b; return res },
    }
    return res
  }

  it('calls next when under limit', async () => {
    const stateMap = new Map()
    const middleware = createRateLimiter({ stateMap, windowMs: 60000, maxRequests: 5, errorMessage: 'rate limited' })
    const next = vi.fn()
    await middleware(mockReq(), mockRes(), next)
    expect(next).toHaveBeenCalledOnce()
  })

  it('returns 429 when over limit', async () => {
    const stateMap = new Map()
    const middleware = createRateLimiter({ stateMap, windowMs: 60000, maxRequests: 2, errorMessage: 'too many' })
    const next = vi.fn()
    await middleware(mockReq(), mockRes(), next)
    await middleware(mockReq(), mockRes(), next)
    const res = mockRes()
    await middleware(mockReq(), res, next)
    expect(res._status).toBe(429)
    expect(res._body).toEqual({ code: 'RATE_LIMITED', message: 'too many' })
  })

  it('resets after window expires', async () => {
    const stateMap = new Map()
    const middleware = createRateLimiter({ stateMap, windowMs: 100, maxRequests: 1, errorMessage: 'rate limited' })
    const next = vi.fn()
    await middleware(mockReq(), mockRes(), next)
    const res = mockRes()
    await middleware(mockReq(), res, next)
    expect(res._status).toBe(429)

    // Advance time past window
    const entry = stateMap.get('127.0.0.1')
    entry.windowStart = Date.now() - 200

    const next2 = vi.fn()
    await middleware(mockReq(), mockRes(), next2)
    expect(next2).toHaveBeenCalled()
  })

  it('ignores x-forwarded-for unless explicitly trusted', async () => {
    const stateMap = new Map()
    const middleware = createRateLimiter({ stateMap, windowMs: 60000, maxRequests: 5, errorMessage: 'rate limited' })
    await middleware(mockReq('203.0.113.10', { 'x-forwarded-for': '1.2.3.4' }), mockRes(), vi.fn())

    expect(stateMap.has('203.0.113.10')).toBe(true)
    expect(stateMap.has('1.2.3.4')).toBe(false)
  })

  it('uses the first forwarded-for entry when trust is enabled', async () => {
    const stateMap = new Map()
    const middleware = createRateLimiter({
      stateMap,
      windowMs: 60000,
      maxRequests: 5,
      errorMessage: 'rate limited',
      trustForwardedFor: true,
    })
    await middleware(mockReq('203.0.113.10', { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }), mockRes(), vi.fn())

    expect(stateMap.has('1.2.3.4')).toBe(true)
    expect(stateMap.has('203.0.113.10')).toBe(false)
  })

  it('supports a custom client identifier factory', async () => {
    const stateMap = new Map()
    const middleware = createRateLimiter({
      stateMap,
      windowMs: 60000,
      maxRequests: 1,
      clientIdentifier: (req) => req.apiKey,
    })
    const req = { ip: '127.0.0.1', headers: {}, apiKey: 'api-key-42' }

    await middleware(req, mockRes(), vi.fn())

    expect(stateMap.has('api-key-42')).toBe(true)
  })

  it('uses a custom 429 body for the audio proxy', async () => {
    const middleware = createRateLimiter({
      stateMap: new Map(),
      windowMs: 60000,
      maxRequests: 1,
      errorMessage: 'Too many audio proxy requests.',
      errorBody: { error: 'Too many audio proxy requests.' },
    })
    await middleware(mockReq(), mockRes(), vi.fn())
    const res = mockRes()
    await middleware(mockReq(), res, vi.fn())

    expect(res._status).toBe(429)
    expect(res._body).toEqual({ error: 'Too many audio proxy requests.' })
  })

  it('supports a function for the custom 429 body', async () => {
    const middleware = createRateLimiter({
      stateMap: new Map(),
      windowMs: 60000,
      maxRequests: 1,
      errorResponse: ({ clientId }) => ({ error: `slow down ${clientId}` }),
    })
    await middleware(mockReq(), mockRes(), vi.fn())
    const res = mockRes()
    await middleware(mockReq(), res, vi.fn())

    expect(res._body).toEqual({ error: 'slow down 127.0.0.1' })
  })

  it('cleans up expired entries deterministically', async () => {
    const stateMap = new Map([['stale', { count: 9, windowStart: Date.now() - 1000 }]])
    const middleware = createRateLimiter({ stateMap, windowMs: 100, maxRequests: 5, errorMessage: 'rate limited' })

    await middleware(mockReq(), mockRes(), vi.fn())

    expect(stateMap.has('stale')).toBe(false)
    expect(stateMap.has('127.0.0.1')).toBe(true)
  })
})

describe('audio proxy shared rate limiter', () => {
  function mockRes() {
    const res = {
      _status: 0,
      _body: null,
      status(s) { res._status = s; return res },
      json(b) { res._body = b; return res },
    }
    return res
  }

  function audioReq() {
    return {
      ip: '10.0.0.1',
      headers: { 'x-forwarded-for': '1.2.3.4' },
      query: { url: 'https://example.com/stream' },
      on: vi.fn(),
    }
  }

  function firstHandler(proxy) {
    const route = proxy.stack.find((item) => item.route?.path === '/audio-proxy')?.route
    expect(route).toBeDefined()
    return route.stack[0].handle
  }

  it('uses the injected shared limiter and ignores spoofed forwarded-for by default', async () => {
    const stateMap = new Map()
    const limiter = createRateLimiter({
      stateMap,
      windowMs: 60000,
      maxRequests: 1,
      errorMessage: 'Too many audio proxy requests.',
      errorBody: { error: 'Too many audio proxy requests.' },
    })
    const enforceRateLimit = firstHandler(createAudioProxy({ rateLimiter: limiter }))
    const req = audioReq()

    const firstNext = vi.fn()
    await enforceRateLimit(req, mockRes(), firstNext)
    expect(firstNext).toHaveBeenCalledOnce()
    expect(stateMap.has('10.0.0.1')).toBe(true)
    expect(stateMap.has('1.2.3.4')).toBe(false)

    const res = mockRes()
    const secondNext = vi.fn()
    await enforceRateLimit(req, res, secondNext)
    expect(secondNext).not.toHaveBeenCalled()
    expect(res._status).toBe(429)
    expect(res._body).toEqual({ error: 'Too many audio proxy requests.' })
  })

  it('keys the injected limiter by forwarded-for only when configured', async () => {
    const stateMap = new Map()
    const limiter = createRateLimiter({
      stateMap,
      windowMs: 60000,
      maxRequests: 2,
      trustForwardedFor: true,
    })
    const enforceRateLimit = firstHandler(createAudioProxy({ limiter }))

    await enforceRateLimit(audioReq(), mockRes(), vi.fn())

    expect(stateMap.has('1.2.3.4')).toBe(true)
    expect(stateMap.has('10.0.0.1')).toBe(false)
  })

  it('lets a custom injected limiter short-circuit the route', () => {
    const injected = vi.fn((_req, res) => {
      res.status(429).json({ custom: true })
    })
    const enforceRateLimit = firstHandler(createAudioProxy({ rateLimiter: injected }))
    const req = audioReq()
    const res = mockRes()
    const next = vi.fn()

    enforceRateLimit(req, res, next)

    expect(injected).toHaveBeenCalledWith(req, res, next)
    expect(next).not.toHaveBeenCalled()
    expect(res._body).toEqual({ custom: true })
  })
})
