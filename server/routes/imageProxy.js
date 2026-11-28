import { sendApiError, normalizeText } from '../middleware/helpers.js'
import { resolveSafeTarget, requestPinned } from '../middleware/safeTarget.js'

const IMAGE_PROXY_BLOCK_LOG_TTL_MS = 60000
const MAX_IMAGE_REDIRECTS = 3
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
])

export function createImageProxy({
  imageProxyCache,
  imageProxyBlockedLogState,
  imageProxyAllowedHosts,
  cacheTtlMs,
  cacheMaxItems,
}) {
  function logBlockedImageProxyTarget(targetUrl, code) {
    const key = `${String(code)}|${targetUrl.toString()}`
    const now = Date.now()
    const lastLoggedAt = imageProxyBlockedLogState.get(key) ?? 0

    if (now - lastLoggedAt < IMAGE_PROXY_BLOCK_LOG_TTL_MS) {
      return
    }

    imageProxyBlockedLogState.set(key, now)
    console.warn(`[image-proxy] blocked target: ${targetUrl.toString()} (${code})`)

    if (imageProxyBlockedLogState.size > 5000) {
      for (const [entryKey, timestamp] of imageProxyBlockedLogState.entries()) {
        if (now - timestamp > IMAGE_PROXY_BLOCK_LOG_TTL_MS * 5) {
          imageProxyBlockedLogState.delete(entryKey)
        }
      }
    }
  }

  function isHostAllowedByAllowlist(hostname) {
    if (imageProxyAllowedHosts.length === 0) {
      return true
    }

    const lowerHost = hostname.toLowerCase()
    for (const pattern of imageProxyAllowedHosts) {
      if (pattern.startsWith('*.')) {
        const suffix = pattern.slice(1)
        if (lowerHost.endsWith(suffix)) {
          return true
        }
        continue
      }

      if (lowerHost === pattern) {
        return true
      }
    }

    return false
  }

  const cacheMaxAge = `public, max-age=${Math.max(0, Math.floor(cacheTtlMs / 1000))}`

  async function validateImageProxyTarget(targetUrl) {
    if (!isHostAllowedByAllowlist(targetUrl.hostname.toLowerCase())) {
      return { ok: false, code: 'TARGET_FORBIDDEN', message: 'Target hostname is not allowed.' }
    }
    return resolveSafeTarget(targetUrl.hostname)
  }

  async function fetchValidatedImage(targetUrl) {
    let currentUrl = targetUrl

    for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop += 1) {
      // Re-resolve every hop and pin the connection to the validated address.
      const pin = await validateImageProxyTarget(currentUrl)
      if (!pin.ok) {
        logBlockedImageProxyTarget(currentUrl, pin.code)
        return { error: { status: pin.code === 'TARGET_UNRESOLVED' ? 502 : 403, code: pin.code, message: pin.message } }
      }

      let response
      try {
        response = await requestPinned(currentUrl, pin, {
          headers: { 'User-Agent': 'WorldRadioExplorer/1.0' },
          timeoutMs: 7000,
          maxBytes: MAX_IMAGE_BYTES,
        })
      } catch {
        return { error: { status: 502, code: 'UPSTREAM_ERROR', message: 'Failed to fetch image from upstream.' } }
      }

      const location = response.headers.location
      if (response.status >= 300 && response.status < 400 && location) {
        if (hop === MAX_IMAGE_REDIRECTS) {
          return {
            error: {
              status: 502,
              code: 'TOO_MANY_REDIRECTS',
              message: 'Image upstream redirected too many times.',
            },
          }
        }

        let nextUrl
        try {
          nextUrl = new URL(Array.isArray(location) ? location[0] : location, currentUrl)
        } catch {
          return {
            error: { status: 502, code: 'INVALID_REDIRECT', message: 'Invalid redirect target.' },
          }
        }

        if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
          return {
            error: { status: 403, code: 'TARGET_FORBIDDEN', message: 'Only http and https protocols are allowed.' },
          }
        }

        currentUrl = nextUrl
        continue
      }

      return { response }
    }

    return {
      error: {
        status: 502,
        code: 'TOO_MANY_REDIRECTS',
        message: 'Image upstream redirected too many times.',
      },
    }
  }

  async function handleImageProxy(req, res) {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : ''
    if (!rawUrl) {
      sendApiError(res, 400, 'INVALID_QUERY', 'url query param is required.')
      return
    }

    let targetUrl
    try {
      targetUrl = new URL(rawUrl)
    } catch {
      sendApiError(res, 400, 'INVALID_QUERY', 'url must be a valid absolute URL.')
      return
    }

    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
      sendApiError(res, 400, 'INVALID_QUERY', 'Only http and https protocols are allowed.')
      return
    }

    const now = Date.now()

    const cachedImage = imageProxyCache.get(targetUrl.toString(), now)
    if (cachedImage) {
      res.setHeader('Content-Type', cachedImage.contentType)
      res.setHeader('Cache-Control', cacheMaxAge)
      res.setHeader('X-Image-Cache', 'HIT')
      res.status(200).send(cachedImage.buffer)
      return
    }

    try {
      const fetched = await fetchValidatedImage(targetUrl)
      if (fetched.error) {
        sendApiError(res, fetched.error.status, fetched.error.code, fetched.error.message)
        return
      }

      const response = fetched.response
      if (response.status < 200 || response.status >= 300) {
        sendApiError(res, 502, 'UPSTREAM_ERROR', `Image upstream responded with ${response.status}.`)
        return
      }

      const contentType = String(response.headers['content-type'] ?? '')
      const normalizedContentType = contentType.split(';')[0].trim().toLowerCase()
      if (!ALLOWED_IMAGE_TYPES.has(normalizedContentType)) {
        sendApiError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Upstream resource is not a supported raster image.')
        return
      }

      // requestPinned enforces MAX_IMAGE_BYTES while streaming, so the body is
      // already bounded regardless of what Content-Length claimed (or omitted).
      const buffer = response.body
      if (buffer.length > MAX_IMAGE_BYTES) {
        sendApiError(res, 413, 'PAYLOAD_TOO_LARGE', 'Image is too large.')
        return
      }

      imageProxyCache.set(targetUrl.toString(), {
        buffer,
        contentType,
      }, now)

      res.setHeader('Content-Type', contentType)
      res.setHeader('Cache-Control', cacheMaxAge)
      res.setHeader('X-Image-Cache', 'MISS')
      res.status(200).send(buffer)
    } catch {
      sendApiError(res, 502, 'UPSTREAM_ERROR', 'Failed to fetch image from upstream.')
    }
  }

  return { handleImageProxy, validateImageProxyTarget }
}
