import dns from 'node:dns/promises'
import net from 'node:net'
import { sendApiError, normalizeText, isPrivateIp } from '../middleware/helpers.js'

const IMAGE_PROXY_BLOCK_LOG_TTL_MS = 60000
const MAX_IMAGE_REDIRECTS = 3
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

  async function validateImageProxyTarget(targetUrl) {
    const hostname = targetUrl.hostname.toLowerCase()

    if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
      return { ok: false, code: 'TARGET_FORBIDDEN', message: 'Localhost targets are not allowed.' }
    }

    if (!isHostAllowedByAllowlist(hostname)) {
      return { ok: false, code: 'TARGET_FORBIDDEN', message: 'Target hostname is not allowed.' }
    }

    const ipFamily = net.isIP(hostname)
    if (ipFamily > 0) {
      if (isPrivateIp(hostname)) {
        return { ok: false, code: 'TARGET_FORBIDDEN', message: 'Private network targets are not allowed.' }
      }
      return { ok: true }
    }

    const resolvedIps = new Set()
    try {
      const ipv4 = await dns.resolve4(hostname)
      for (const ip of ipv4) resolvedIps.add(ip)
    } catch {
      // Ignore; IPv6 resolve may still succeed.
    }

    try {
      const ipv6 = await dns.resolve6(hostname)
      for (const ip of ipv6) resolvedIps.add(ip)
    } catch {
      // Ignore; IPv4 resolve may have succeeded.
    }

    if (resolvedIps.size === 0) {
      return { ok: false, code: 'TARGET_UNRESOLVED', message: 'Target hostname could not be resolved.' }
    }

    for (const ip of resolvedIps) {
      if (isPrivateIp(ip)) {
        return { ok: false, code: 'TARGET_FORBIDDEN', message: 'Private network targets are not allowed.' }
      }
    }

    return { ok: true }
  }

  async function fetchValidatedImage(targetUrl, signal) {
    let currentUrl = targetUrl

    for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop += 1) {
      const validation = await validateImageProxyTarget(currentUrl)
      if (!validation.ok) {
        logBlockedImageProxyTarget(currentUrl, validation.code)
        return { error: { status: 403, code: validation.code, message: validation.message } }
      }

      const response = await fetch(currentUrl, {
        signal,
        redirect: 'manual',
        headers: {
          'User-Agent': 'WorldRadioExplorer/1.0',
        },
      })

      const location = response.headers.get('location')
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
          nextUrl = new URL(location, currentUrl)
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

  function evictExpiredImageCache(now) {
    for (const [key, value] of imageProxyCache.entries()) {
      if (value.expiresAt <= now) {
        imageProxyCache.delete(key)
      }
    }
  }

  function enforceImageCacheLimit(maxItems) {
    if (imageProxyCache.size <= maxItems) {
      return
    }

    const entries = Array.from(imageProxyCache.entries())
      .sort((a, b) => a[1].cachedAt - b[1].cachedAt)

    while (imageProxyCache.size > maxItems && entries.length > 0) {
      const next = entries.shift()
      if (!next) {
        break
      }
      imageProxyCache.delete(next[0])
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

    evictExpiredImageCache(now)

    const cachedImage = imageProxyCache.get(targetUrl.toString())
    if (cachedImage && cachedImage.expiresAt > now) {
      res.setHeader('Content-Type', cachedImage.contentType)
      res.setHeader('Cache-Control', 'public, max-age=3600')
      res.setHeader('X-Image-Cache', 'HIT')
      res.status(200).send(cachedImage.buffer)
      return
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 7000)

    try {
      const fetched = await fetchValidatedImage(targetUrl, controller.signal)
      if (fetched.error) {
        sendApiError(res, fetched.error.status, fetched.error.code, fetched.error.message)
        return
      }

      const response = fetched.response
      if (!response.ok) {
        sendApiError(res, 502, 'UPSTREAM_ERROR', `Image upstream responded with ${response.status}.`)
        return
      }

      const contentType = response.headers.get('content-type') ?? ''
      const normalizedContentType = contentType.split(';')[0].trim().toLowerCase()
      if (!ALLOWED_IMAGE_TYPES.has(normalizedContentType)) {
        sendApiError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Upstream resource is not a supported raster image.')
        return
      }

      const contentLength = Number(response.headers.get('content-length') ?? '0')
      if (Number.isFinite(contentLength) && contentLength > 5 * 1024 * 1024) {
        sendApiError(res, 413, 'PAYLOAD_TOO_LARGE', 'Image is too large.')
        return
      }

      const body = await response.arrayBuffer()
      const buffer = Buffer.from(body)

      imageProxyCache.set(targetUrl.toString(), {
        buffer,
        contentType,
        cachedAt: now,
        expiresAt: now + cacheTtlMs,
      })
      enforceImageCacheLimit(cacheMaxItems)

      res.setHeader('Content-Type', contentType)
      res.setHeader('Cache-Control', 'public, max-age=3600')
      res.setHeader('X-Image-Cache', 'MISS')
      res.status(200).send(buffer)
    } catch {
      sendApiError(res, 502, 'UPSTREAM_ERROR', 'Failed to fetch image from upstream.')
    } finally {
      clearTimeout(timeoutId)
    }
  }

  return { handleImageProxy, validateImageProxyTarget }
}
