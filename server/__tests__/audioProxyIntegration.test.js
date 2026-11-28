import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import http from 'node:http'
import { createAudioProxy } from '../routes/audioProxy.js'
import { createCorsMiddleware } from '../middleware/cors.js'
import { getEgressSnapshot, resetEgressMetrics } from '../middleware/egressMetrics.js'

// The proxy's SSRF guard must not accept loopback in production. For this
// integration test only, allow a real local upstream so the route, Express,
// CORS and the socket-level backpressure path are all exercised end-to-end.
// `createPinnedLookup` stays real, so the connection is still pinned to the
// address returned by validation.
vi.mock('../middleware/safeTarget.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    resolveSafeTarget: vi.fn(async (hostname) => {
      const normalized = String(hostname).replace(/^\[/, '').replace(/\]$/, '').toLowerCase()
      if (normalized === '127.0.0.1') {
        return { ok: true, address: '127.0.0.1', family: 4 }
      }
      return actual.resolveSafeTarget(hostname)
    }),
  }
})

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function close(server) {
  if (!server) return Promise.resolve()
  return new Promise((resolve) => {
    server.closeAllConnections?.()
    server.close(() => resolve())
  })
}

function portOf(server) {
  const address = server.address()
  return typeof address === 'object' && address ? address.port : 0
}

function request(url, { method = 'GET', headers = {}, delayMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = []
    const req = http.request(url, { method, headers }, (res) => {
      const meta = { status: res.statusCode ?? 0, headers: res.headers }
      res.on('data', (chunk) => {
        chunks.push(Buffer.from(chunk))
        if (delayMs > 0) {
          res.pause()
          setTimeout(() => res.resume(), delayMs)
        }
      })
      res.on('end', () => resolve({ ...meta, body: Buffer.concat(chunks) }))
      res.on('aborted', () => resolve({ ...meta, body: Buffer.concat(chunks), aborted: true }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}

function createUpstream({ body, mode = 'finite', contentType = 'audio/mpeg' } = {}) {
  const app = express()
  app.get('/stream', (_req, res) => {
    res.writeHead(200, {
      'Content-Type': contentType,
      'Icy-Name': 'Test Radio',
      'Icy-Br': '128',
    })

    if (mode === 'stall') {
      res.write(body.subarray(0, 4))
      return
    }

    let offset = 0
    const send = () => {
      while (offset < body.length) {
        const chunk = body.subarray(offset, offset + 64 * 1024)
        offset += chunk.length
        if (!res.write(chunk)) {
          res.once('drain', send)
          return
        }
      }
      res.end()
    }
    send()
  })
  return listen(app)
}

function createProxy({ maxBytesPerStream = 2 * 1024 * 1024, idleTimeoutMs = 1000, onWrite } = {}) {
  const app = express()
  app.use(createCorsMiddleware(new Set(['https://app.example'])))
  app.use((_req, res, next) => {
    if (!onWrite) {
      next()
      return
    }
    const originalWrite = res.write
    res.write = function (...args) {
      const result = originalWrite.apply(this, args)
      if (result === false) onWrite()
      return result
    }
    next()
  })
  app.use('/api', createAudioProxy({
    rateLimiter: (_req, _res, next) => next(),
    maxBytesPerStream,
    idleTimeoutMs,
  }))
  return listen(app)
}

function proxyUrl(proxy, upstream, upstreamPath) {
  const target = `http://127.0.0.1:${portOf(upstream)}${upstreamPath}`
  return `http://127.0.0.1:${portOf(proxy)}/api/audio-proxy?url=${encodeURIComponent(target)}`
}

describe('audio proxy HTTP integration', () => {
  let upstream = null
  let proxy = null

  beforeEach(() => {
    resetEgressMetrics()
  })

  afterEach(async () => {
    await Promise.allSettled([close(proxy), close(upstream)])
  })

  it('streams all bytes with CORS and Icy metadata headers', async () => {
    const payload = Buffer.alloc(200_000, 0x41)
    upstream = await createUpstream({ body: payload })
    proxy = await createProxy()

    const response = await request(proxyUrl(proxy, upstream, '/stream'), {
      headers: { Origin: 'https://app.example' },
    })

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('audio/mpeg')
    expect(response.headers['access-control-allow-origin']).toBe('https://app.example')
    expect(response.headers['x-icy-name']).toBe('Test Radio')
    expect(response.headers['x-icy-br']).toBe('128')
    expect(response.headers['cache-control']).toBe('no-cache, no-store, must-revalidate')
    expect(response.body.equals(payload)).toBe(true)
    expect(getEgressSnapshot()).toMatchObject({
      streams_started: 1,
      streams_completed: 1,
      streams_failed: 0,
      bytes_egressed: payload.length,
      active_streams: 0,
    })
  })

  it('answers preflight and rejects a disallowed origin before proxying', async () => {
    upstream = await createUpstream({ body: Buffer.from('audio') })
    proxy = await createProxy()

    const preflight = await request(proxyUrl(proxy, upstream, '/stream'), {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.example',
        'Access-Control-Request-Method': 'GET',
      },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers['access-control-allow-origin']).toBe('https://app.example')

    const denied = await request(proxyUrl(proxy, upstream, '/stream'), {
      headers: { Origin: 'https://evil.example' },
    })
    expect(denied.status).toBe(403)
    expect(getEgressSnapshot().streams_started).toBe(0)
  })

  it('applies backpressure instead of buffering the whole stream in memory', async () => {
    let backpressureEvents = 0
    const payload = Buffer.alloc(512 * 1024, 0x42)
    upstream = await createUpstream({ body: payload })
    proxy = await createProxy({ onWrite: () => { backpressureEvents += 1 } })

    const response = await request(proxyUrl(proxy, upstream, '/stream'), { delayMs: 4 })

    expect(response.body.equals(payload)).toBe(true)
    expect(backpressureEvents).toBeGreaterThan(0)
    expect(getEgressSnapshot()).toMatchObject({
      streams_completed: 1,
      bytes_egressed: payload.length,
      active_streams: 0,
    })
  })

  it('ends a stream that exceeds the byte cap and records it', async () => {
    upstream = await createUpstream({ body: Buffer.alloc(64 * 1024, 0x43) })
    proxy = await createProxy({ maxBytesPerStream: 1024 })

    const response = await request(proxyUrl(proxy, upstream, '/stream'))

    expect(response.body.length).toBeLessThan(64 * 1024)
    expect(getEgressSnapshot()).toMatchObject({
      byte_caps: 1,
      streams_failed: 1,
      streams_completed: 0,
      active_streams: 0,
    })
  })

  it('ends a stalled stream after the configured idle timeout', async () => {
    upstream = await createUpstream({ body: Buffer.from('audio'), mode: 'stall' })
    proxy = await createProxy({ idleTimeoutMs: 1000 })

    const response = await request(proxyUrl(proxy, upstream, '/stream'))

    expect(response.body.length).toBe(4)
    expect(getEgressSnapshot()).toMatchObject({
      idle_timeouts: 1,
      streams_failed: 1,
      active_streams: 0,
    })
  })
})
