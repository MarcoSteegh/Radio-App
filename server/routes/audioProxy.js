import 'dotenv/config'
import express from 'express'
import https from 'https'
import http from 'http'
import { URL } from 'url'
import { parseEnvFlag } from '../middleware/helpers.js'
import { resolveSafeTarget, createPinnedLookup } from '../middleware/safeTarget.js'
import { createRateLimiter } from '../middleware/rateLimit.js'
import {
  addEgressBytes,
  recordEgress,
  beginEgressStream,
  endEgressStream,
  getActiveEgressStreams,
} from '../middleware/egressMetrics.js'

const MAX_AUDIO_REDIRECTS = 3
const DEFAULT_MAX_CONCURRENT_STREAMS = 20
const DEFAULT_MAX_BYTES_PER_STREAM = 25 * 1024 * 1024
const DEFAULT_IDLE_TIMEOUT_MS = 20_000

function envNumber(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  return Number.isFinite(value) ? value : fallback
}

function resolveOption(option, name, fallback) {
  return option !== undefined ? option : envNumber(name, fallback)
}

function resolveLimits(options) {
  return {
    maxConcurrentStreams: Math.max(
      1,
      resolveOption(options.maxConcurrentStreams, 'AUDIO_PROXY_MAX_CONCURRENT_STREAMS', DEFAULT_MAX_CONCURRENT_STREAMS),
    ),
    // 0 disables the byte cap for a deliberately unbounded self-hosted relay.
    maxBytesPerStream: Math.max(
      0,
      resolveOption(options.maxBytesPerStream, 'AUDIO_PROXY_MAX_BYTES_PER_STREAM', DEFAULT_MAX_BYTES_PER_STREAM),
    ),
    idleTimeoutMs: Math.max(
      1000,
      resolveOption(options.idleTimeoutMs, 'AUDIO_PROXY_IDLE_TIMEOUT_MS', DEFAULT_IDLE_TIMEOUT_MS),
    ),
  }
}

async function startValidatedStream(targetUrl, req, res, hops = 0, limits = resolveLimits({})) {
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

  if (getActiveEgressStreams() >= limits.maxConcurrentStreams) {
    res.status(503).json({ error: 'Too many active audio streams. Please try again later.' })
    return
  }

  beginEgressStream()
  recordEgress('streams_started')
  let released = false
  const releaseStream = () => {
    if (released) return
    released = true
    endEgressStream()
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

        void startValidatedStream(redirectUrl, req, res, hops + 1, limits)
        return
      }

      if (proxyRes.statusCode < 200 || proxyRes.statusCode >= 300) {
        proxyRes.resume()
        recordEgress('upstream_errors')
        recordEgress('streams_failed')
        releaseStream()
        if (!res.headersSent) {
          res.status(502).json({ error: `Upstream responded with ${proxyRes.statusCode}.` })
        }
        return
      }

      forwardStream(proxyRes, res, releaseStream, limits)
    },
  )

  const finishWithError = (status, message) => {
    recordEgress('streams_failed')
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

function createAudioProxy({ rateLimiter, limiter, ...limits } = {}) {
  const router = express.Router()
  const resolvedLimits = resolveLimits(limits)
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

    try {
      await startValidatedStream(parsed, req, res, 0, resolvedLimits)
    } catch (error) {
      console.error('Audio proxy stream failed:', error)
      if (!res.headersSent) {
        res.status(502).json({ error: 'Upstream fetch failed.' })
      } else if (!res.writableEnded) {
        res.end()
      }
    }
  })

  return router
}

function forwardStream(proxyRes, res, releaseStream, limits) {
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

  let bytes = 0
  let settled = false
  let idleTimer = null

  const clearIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
  }

  const armIdleTimer = () => {
    clearIdleTimer()
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (settled) return
      recordEgress('idle_timeouts')
      settle('streams_failed')
      proxyRes.destroy()
      if (!res.writableEnded) res.end()
    }, limits.idleTimeoutMs)
    idleTimer.unref?.()
  }

  const settle = (reason) => {
    if (settled) return
    settled = true
    clearIdleTimer()
    recordEgress(reason)
    releaseStream()
  }

  armIdleTimer()

  proxyRes.on('aborted', () => {
    recordEgress('upstream_errors')
    settle('streams_failed')
    if (!res.writableEnded) res.end()
  })
  proxyRes.on('error', () => {
    recordEgress('upstream_errors')
    settle('streams_failed')
    if (!res.writableEnded) res.end()
  })
  res.on('close', () => {
    if (!settled) recordEgress('client_aborts')
    proxyRes.destroy()
    settle('streams_failed')
  })
  res.on('finish', () => settle('streams_completed'))
  res.on('drain', () => {
    if (typeof proxyRes.resume === 'function') proxyRes.resume()
  })

  proxyRes.on('data', (chunk) => {
    if (settled) return
    armIdleTimer()

    const size = chunk?.length ?? 0
    bytes += size
    addEgressBytes(size)

    if (limits.maxBytesPerStream > 0 && bytes > limits.maxBytesPerStream) {
      recordEgress('byte_caps')
      settle('streams_failed')
      proxyRes.destroy()
      if (!res.writableEnded) res.end()
      return
    }

    if (!res.write(chunk) && typeof proxyRes.pause === 'function') {
      proxyRes.pause()
    }
  })

  proxyRes.on('end', () => {
    settle('streams_completed')
    if (!res.writableEnded) res.end()
  })

  if (typeof proxyRes.pipe === 'function' && typeof proxyRes.on !== 'function') {
    proxyRes.pipe(res)
  }
}

export { createAudioProxy, startValidatedStream }
