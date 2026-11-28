import 'dotenv/config'
import express from 'express'
import https from 'https'
import http from 'http'
import { URL } from 'url'
import { parseEnvFlag } from '../middleware/helpers.js'
import { resolveSafeTarget, createPinnedLookup } from '../middleware/safeTarget.js'
import { createRateLimiter } from '../middleware/rateLimit.js'

const MAX_AUDIO_REDIRECTS = 3
const MAX_CONCURRENT_STREAMS = 20
let activeStreams = 0

async function startValidatedStream(targetUrl, req, res, hops = 0) {
  if (hops > MAX_AUDIO_REDIRECTS) {
    if (!res.headersSent) {
      res.status(502).json({ error: 'Too many redirects.' })
    }
    return
  }

  // Validate every hop and pin the socket to the validated address, so DNS
  // rebinding between validation and connect cannot reach an internal service.
  const validation = await resolveSafeTarget(targetUrl.hostname)
  if (!validation.ok) {
    if (!res.headersSent) {
      res.status(validation.code === 'TARGET_UNRESOLVED' ? 502 : 403).json({ error: validation.message })
    }
    return
  }

  if (activeStreams >= MAX_CONCURRENT_STREAMS) {
    res.status(503).json({ error: 'Too many active audio streams. Please try again later.' })
    return
  }

  activeStreams += 1
  let released = false
  const releaseStream = () => {
    if (released) return
    released = true
    activeStreams -= 1
  }

  const client = targetUrl.protocol === 'https:' ? https : http
  const proxyReq = client.get(
    targetUrl.href,
    {
      headers: {
        'User-Agent': 'WorldRadioExplorer/1.0',
        'Icy-MetaData': '1',
      },
      lookup: createPinnedLookup(validation),
      timeout: 30000,
    },
    (proxyRes) => {
      const location = proxyRes.headers.location
      if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && location) {
        proxyRes.resume()
        releaseStream()

        let redirectUrl
        try {
          redirectUrl = new URL(Array.isArray(location) ? location[0] : location, targetUrl)
        } catch {
          if (!res.headersSent) {
            res.status(502).json({ error: 'Invalid redirect.' })
          }
          return
        }

        if (redirectUrl.protocol !== 'http:' && redirectUrl.protocol !== 'https:') {
          if (!res.headersSent) {
            res.status(403).json({ error: 'Only http/https URLs allowed.' })
          }
          return
        }

        void startValidatedStream(redirectUrl, req, res, hops + 1)
        return
      }

      if (proxyRes.statusCode < 200 || proxyRes.statusCode >= 300) {
        proxyRes.resume()
        releaseStream()
        if (!res.headersSent) {
          res.status(502).json({ error: `Upstream responded with ${proxyRes.statusCode}.` })
        }
        return
      }

      forwardStream(proxyRes, res, releaseStream)
    },
  )

  const finishWithError = (status, message) => {
    releaseStream()
    if (!res.headersSent) {
      res.status(status).json({ error: message })
    } else if (!res.writableEnded) {
      res.end()
    }
  }

  proxyReq.on('error', () => finishWithError(502, 'Upstream fetch failed.'))
  proxyReq.on('timeout', () => {
    proxyReq.destroy()
    finishWithError(504, 'Upstream timeout.')
  })
  if (typeof res.on === 'function') {
    res.on('close', () => {
      proxyReq.destroy()
      releaseStream()
    })
  }
}

function createAudioProxy({ rateLimiter, limiter } = {}) {
  const router = express.Router()
  const enforceRateLimit = rateLimiter ?? limiter ?? createRateLimiter({
    stateMap: new Map(),
    windowMs: Math.max(1000, Number(process.env.AUDIO_PROXY_RATE_LIMIT_WINDOW_MS) || 60000),
    maxRequests: Math.max(1, Number(process.env.AUDIO_PROXY_RATE_LIMIT_MAX) || 30),
    errorMessage: 'Too many audio proxy requests.',
    errorBody: { error: 'Too many audio proxy requests.' },
    trustForwardedFor: parseEnvFlag(process.env.TRUST_PROXY)
      || parseEnvFlag(process.env.TRUST_FORWARDED_FOR),
    failOpen: false,
  })

  router.get('/audio-proxy', enforceRateLimit, async (req, res) => {
    const streamUrl = req.query.url
    if (!streamUrl || typeof streamUrl !== 'string') {
      return res.status(400).json({ error: 'Missing url parameter.' })
    }

    let parsed
    try {
      parsed = new URL(streamUrl)
    } catch {
      return res.status(400).json({ error: 'Invalid URL.' })
    }

    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(400).json({ error: 'Only http/https URLs allowed.' })
    }

    await startValidatedStream(parsed, req, res)
  })

  return router
}

function forwardStream(proxyRes, res, releaseStream) {
  const contentType = proxyRes.headers['content-type'] || 'audio/mpeg'
  const icyName = proxyRes.headers['icy-name']
  const icyBr = proxyRes.headers['icy-br']
  const icyGenre = proxyRes.headers['icy-genre']

  // Upstream status is not ours to forward: a 401/404/502 body is not audio.
  // CORS is set by the global middleware; never override it with `*`.
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    ...(icyName ? { 'X-Icy-Name': icyName } : {}),
    ...(icyBr ? { 'X-Icy-Br': icyBr } : {}),
    ...(icyGenre ? { 'X-Icy-Genre': icyGenre } : {}),
  })

  proxyRes.on('aborted', releaseStream)
  proxyRes.on('error', () => {
    releaseStream()
    if (!res.writableEnded) res.end()
  })
  res.on('close', () => {
    proxyRes.destroy()
    releaseStream()
  })
  res.on('finish', releaseStream)
  proxyRes.pipe(res)
}

export { createAudioProxy, startValidatedStream }
