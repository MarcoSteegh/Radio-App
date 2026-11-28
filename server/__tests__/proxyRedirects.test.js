import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { createImageProxy } from '../routes/imageProxy.js'
import { createImageCache } from '../routes/imageCache.js'
import { startValidatedStream } from '../routes/audioProxy.js'
import { requestPinned } from '../middleware/safeTarget.js'

// Keep the real resolver (so private redirects are really rejected) and stub
// only the outbound request.
vi.mock('../middleware/safeTarget.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, requestPinned: vi.fn() }
})

function createResponse() {
  return {
    statusCode: 200,
    headers: {},
    headersSent: false,
    setHeader(name, value) {
      this.headers[name] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json: vi.fn(),
    send: vi.fn(),
  }
}

function createImageResponse({ status = 200, contentType = 'image/png', location = null } = {}) {
  return {
    status,
    headers: location ? { location } : { 'content-type': contentType },
    body: Buffer.from([1, 2, 3, 4]),
  }
}

function createImageProxyInstance() {
  return createImageProxy({
    imageProxyCache: createImageCache({ ttlMs: 600000, maxItems: 500 }),
    imageProxyBlockedLogState: new Map(),
    imageProxyAllowedHosts: [],
    cacheTtlMs: 600000,
    cacheMaxItems: 500,
  })
}

// Public IP literal avoids DNS lookups in these tests.
const PUBLIC_IMAGE_URL = 'https://93.184.216.34/logo.png'

describe('image proxy redirect hardening', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    requestPinned.mockReset()
  })

  it('blocks a redirect to a private IP before fetching the second hop', async () => {
    requestPinned.mockResolvedValue(
      createImageResponse({ status: 302, location: 'http://127.0.0.1/admin' }),
    )

    const proxy = createImageProxyInstance()
    const res = createResponse()

    await proxy.handleImageProxy({ query: { url: PUBLIC_IMAGE_URL } }, res)

    expect(requestPinned).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toBe(403)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'TARGET_FORBIDDEN' }),
    )
  })

  it('rejects SVG even when the upstream claims it is an image', async () => {
    requestPinned.mockResolvedValue(
      createImageResponse({ contentType: 'image/svg+xml' }),
    )

    const proxy = createImageProxyInstance()
    const res = createResponse()

    await proxy.handleImageProxy({ query: { url: PUBLIC_IMAGE_URL } }, res)

    expect(res.statusCode).toBe(415)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'UNSUPPORTED_MEDIA_TYPE' }),
    )
  })

  it('stops after three redirects', async () => {
    requestPinned.mockResolvedValue(
      createImageResponse({ status: 301, location: 'https://93.184.216.34/next' }),
    )

    const proxy = createImageProxyInstance()
    const res = createResponse()

    await proxy.handleImageProxy({ query: { url: PUBLIC_IMAGE_URL } }, res)

    expect(requestPinned).toHaveBeenCalledTimes(4)
    expect(res.statusCode).toBe(502)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'TOO_MANY_REDIRECTS' }),
    )
  })

  it('uses the configured cache TTL in Cache-Control instead of a hardcoded hour', async () => {
    requestPinned.mockResolvedValue(createImageResponse())
    const proxy = createImageProxyInstance()
    const res = createResponse()

    await proxy.handleImageProxy({ query: { url: PUBLIC_IMAGE_URL } }, res)

    expect(res.headers['Cache-Control']).toBe('public, max-age=600')
  })
})

describe('audio proxy redirect hardening', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('revalidates redirects and never connects to a private target', async () => {
    const getSpy = vi.spyOn(http, 'get').mockImplementation((_url, _options, callback) => {
      const proxyRes = {
        statusCode: 302,
        headers: { location: 'http://127.0.0.1/admin' },
        resume: vi.fn(),
      }
      callback(proxyRes)
      return { on: vi.fn(), destroy: vi.fn() }
    })

    const res = createResponse()
    const req = { on: vi.fn() }

    await startValidatedStream(new URL('http://93.184.216.34/stream'), req, res)

    expect(getSpy).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toBe(403)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.stringContaining('Private network') }),
    )
  })

  it('pins the connection to the validated address', async () => {
    const getSpy = vi.spyOn(http, 'get').mockImplementation((_url, _options, callback) => {
      const proxyRes = {
        statusCode: 200,
        headers: { 'content-type': 'audio/mpeg' },
        on: vi.fn(),
        pipe: vi.fn(),
        destroy: vi.fn(),
      }
      callback(proxyRes)
      return { on: vi.fn(), destroy: vi.fn() }
    })

    const res = {
      ...createResponse(),
      on: vi.fn(),
      writeHead: vi.fn(),
      end: vi.fn(),
      writableEnded: false,
    }

    await startValidatedStream(new URL('http://93.184.216.34/stream'), { on: vi.fn() }, res)

    const options = getSpy.mock.calls[0][1]
    const lookup = options.lookup
    const callback = vi.fn()
    lookup('attacker.example', {}, callback)
    expect(callback).toHaveBeenCalledWith(null, '93.184.216.34', 4)
  })
})
