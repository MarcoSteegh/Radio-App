import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { createImageProxy } from '../routes/imageProxy.js'
import { startValidatedStream } from '../routes/audioProxy.js'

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
  const body = Uint8Array.from([1, 2, 3, 4])
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        const key = name.toLowerCase()
        if (key === 'location') return location
        if (key === 'content-type') return contentType
        if (key === 'content-length') return String(body.length)
        return null
      },
    },
    arrayBuffer: vi.fn().mockResolvedValue(body.buffer),
  }
}

function createImageProxyInstance() {
  return createImageProxy({
    imageProxyCache: new Map(),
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
  })

  it('blocks a redirect to a private IP before fetching the second hop', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      createImageResponse({ status: 302, location: 'http://127.0.0.1/admin' }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const proxy = createImageProxyInstance()
    const res = createResponse()

    await proxy.handleImageProxy({ query: { url: PUBLIC_IMAGE_URL } }, res)

    // The old implementation used redirect: 'follow' and fetched the private target.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' })
    expect(res.statusCode).toBe(403)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'TARGET_FORBIDDEN' }),
    )
  })

  it('rejects SVG even when the upstream claims it is an image', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      createImageResponse({ contentType: 'image/svg+xml' }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const proxy = createImageProxyInstance()
    const res = createResponse()

    await proxy.handleImageProxy({ query: { url: PUBLIC_IMAGE_URL } }, res)

    expect(res.statusCode).toBe(415)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'UNSUPPORTED_MEDIA_TYPE' }),
    )
  })

  it('stops after three redirects', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      createImageResponse({ status: 301, location: 'https://93.184.216.34/next' }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const proxy = createImageProxyInstance()
    const res = createResponse()

    await proxy.handleImageProxy({ query: { url: PUBLIC_IMAGE_URL } }, res)

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(res.statusCode).toBe(502)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'TOO_MANY_REDIRECTS' }),
    )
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
})
