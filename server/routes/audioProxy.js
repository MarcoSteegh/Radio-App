import 'dotenv/config'
import express from 'express'
import https from 'https'
import http from 'http'
import dns from 'node:dns/promises'
import net from 'node:net'
import { URL } from 'url'
import { isPrivateIp, parseEnvFlag } from '../middleware/helpers.js'
import { createRateLimiter } from '../middleware/rateLimit.js'

const MAX_AUDIO_REDIRECTS = 3

async function validateAudioTarget(parsed) {
  const hostname = parsed.hostname.toLowerCase()

  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    return { ok: false, message: 'Localhost targets are not allowed.' }
  }

  const ipFamily = net.isIP(hostname)
  if (ipFamily > 0) {
    if (isPrivateIp(hostname)) {
      return { ok: false, message: 'Private network targets are not allowed.' }
    }
    return { ok: true }
  }

  const resolvedIps = new Set()
  try {
    const ipv4 = await dns.resolve4(hostname)
    for (const ip of ipv4) resolvedIps.add(ip)
  } catch { /* ipv6 may still succeed */ }

  try {
    const ipv6 = await dns.resolve6(hostname)
    for (const ip of ipv6) resolvedIps.add(ip)
  } catch { /* ipv4 may have succeeded */ }

  if (resolvedIps.size === 0) {
    return { ok: false, message: 'Target hostname could not be resolved.' }
  }

  for (const ip of resolvedIps) {
    if (isPrivateIp(ip)) {
      return { ok: false, message: 'Private network targets are not allowed.' }
    }
  }

  return { ok: true }
}

async function startValidatedStream(targetUrl, req, res, hops = 0) {
  if (hops > MAX_AUDIO_REDIRECTS) {
    if (!res.headersSent) {
      res.status(502).json({ error: 'Too many redirects.' })
    }
    return
  }

  const validation = await validateAudioTarget(targetUrl)
  if (!validation.ok) {
    if (!res.headersSent) {
      res.status(403).json({ error: validation.message })
    }
    return
  }

  const client = targetUrl.protocol === 'https:' ? https : http
  const proxyReq = client.get(
    targetUrl.href,
    {
      headers: {
        'User-Agent': 'WorldRadioExplorer/1.0',
        'Icy-MetaData': '1',
      },
      timeout: 30000,
    },
    (proxyRes) => {
      const location = proxyRes.headers.location
      if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && location) {
        proxyRes.resume()

        let redirectUrl
        try {
          redirectUrl = new URL(location, targetUrl)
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

      forwardStream(proxyRes, res)
    },
  )

  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.status(502).json({ error: 'Upstream fetch failed.' })
    }
  })

  proxyReq.on('timeout', () => {
    proxyReq.destroy()
    if (!res.headersSent) {
      res.status(504).json({ error: 'Upstream timeout.' })
    }
  })

  req.on('close', () => {
    proxyReq.destroy()
  })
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

function forwardStream(proxyRes, res) {
  const contentType = proxyRes.headers['content-type'] || 'audio/mpeg'
  const icyName = proxyRes.headers['icy-name']
  const icyBr = proxyRes.headers['icy-br']
  const icyGenre = proxyRes.headers['icy-genre']

  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'Access-Control-Allow-Origin': '*',
    'Transfer-Encoding': 'chunked',
    ...(icyName ? { 'X-Icy-Name': icyName } : {}),
    ...(icyBr ? { 'X-Icy-Br': icyBr } : {}),
    ...(icyGenre ? { 'X-Icy-Genre': icyGenre } : {}),
  })

  proxyRes.pipe(res)
}

export { createAudioProxy, startValidatedStream }
