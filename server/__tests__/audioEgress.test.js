import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { EventEmitter } from 'node:events'
import { startValidatedStream } from '../routes/audioProxy.js'
import { getEgressSnapshot, resetEgressMetrics } from '../middleware/egressMetrics.js'

const PUBLIC_STREAM = 'http://93.184.216.34/stream'

function createProxyResponse() {
  const proxyRes = new EventEmitter()
  proxyRes.headers = { 'content-type': 'audio/mpeg' }
  proxyRes.statusCode = 200
  proxyRes.destroy = vi.fn()
  proxyRes.pause = vi.fn()
  proxyRes.resume = vi.fn()
  return proxyRes
}

function createTestResponse() {
  const res = new EventEmitter()
  res.headersSent = false
  res.writableEnded = false
  res.statusCode = 0
  res.writeHead = vi.fn(() => { res.headersSent = true })
  res.write = vi.fn(() => true)
  res.end = vi.fn(() => { res.writableEnded = true })
  res.status = vi.fn((code) => { res.statusCode = code; return res })
  res.json = vi.fn()
  return res
}

function mockUpstream(proxyRes) {
  const proxyReq = new EventEmitter()
  proxyReq.destroy = vi.fn()
  return vi.spyOn(http, 'get').mockImplementation((_url, _options, callback) => {
    callback(proxyRes)
    return proxyReq
  })
}

describe('audio proxy egress limits', () => {
  beforeEach(() => resetEgressMetrics())
  afterEach(() => vi.restoreAllMocks())

  it('aborts a stream that exceeds the per-stream byte cap', async () => {
    const proxyRes = createProxyResponse()
    mockUpstream(proxyRes)
    const res = createTestResponse()

    await startValidatedStream(new URL(PUBLIC_STREAM), { on: vi.fn() }, res, 0, {
      maxBytesPerStream: 4,
      idleTimeoutMs: 1000,
    })
    proxyRes.emit('data', Buffer.from('12345'))

    expect(proxyRes.destroy).toHaveBeenCalled()
    expect(res.end).toHaveBeenCalled()
    expect(getEgressSnapshot()).toMatchObject({
      streams_started: 1,
      streams_failed: 1,
      byte_caps: 1,
      bytes_egressed: 5,
    })
  })

  it('aborts a stream that goes idle', async () => {
    const proxyRes = createProxyResponse()
    mockUpstream(proxyRes)
    const res = createTestResponse()

    await startValidatedStream(new URL(PUBLIC_STREAM), { on: vi.fn() }, res, 0, {
      maxBytesPerStream: 100,
      idleTimeoutMs: 1000,
    })
    await new Promise((resolve) => setTimeout(resolve, 1100))

    expect(proxyRes.destroy).toHaveBeenCalled()
    expect(getEgressSnapshot()).toMatchObject({ idle_timeouts: 1, streams_failed: 1 })
  })

  it('tracks completed streams and egress bytes', async () => {
    const proxyRes = createProxyResponse()
    mockUpstream(proxyRes)
    const res = createTestResponse()

    await startValidatedStream(new URL(PUBLIC_STREAM), { on: vi.fn() }, res, 0, {
      maxBytesPerStream: 100,
      idleTimeoutMs: 1000,
    })
    proxyRes.emit('data', Buffer.from('abc'))
    proxyRes.emit('end')

    expect(res.write).toHaveBeenCalledWith(Buffer.from('abc'))
    expect(getEgressSnapshot()).toMatchObject({
      streams_started: 1,
      streams_completed: 1,
      streams_failed: 0,
      bytes_egressed: 3,
      active_streams: 0,
    })
  })

  it('returns 503 when the concurrent stream cap is reached', async () => {
    const proxyRes = createProxyResponse()
    mockUpstream(proxyRes)
    const firstRes = createTestResponse()
    const secondRes = createTestResponse()

    await startValidatedStream(new URL(PUBLIC_STREAM), { on: vi.fn() }, firstRes, 0, {
      maxConcurrentStreams: 1,
      maxBytesPerStream: 100,
      idleTimeoutMs: 1000,
    })
    await startValidatedStream(new URL(PUBLIC_STREAM), { on: vi.fn() }, secondRes, 0, {
      maxConcurrentStreams: 1,
      maxBytesPerStream: 100,
      idleTimeoutMs: 1000,
    })

    expect(secondRes.status).toHaveBeenCalledWith(503)
    expect(getEgressSnapshot().active_streams).toBe(1)
    proxyRes.emit('end')
    expect(getEgressSnapshot().active_streams).toBe(0)
  })
})
