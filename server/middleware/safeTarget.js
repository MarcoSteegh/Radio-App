// ─── SSRF-safe target resolution ─────────────────────────────────────────────
// Validation and connection must use the same IP. Resolving twice (once to
// check, once inside fetch/http.request) leaves a DNS-rebinding window in
// which a public hostname resolves to a private address after validation.
// `resolveSafeTarget` validates every resolved address and returns one pinned
// address; `requestPinned` forces the socket to use exactly that address.

import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { isPublicIp, normalizeIpLiteral } from './helpers.js'

export async function resolveSafeTarget(rawHostname) {
  const hostname = normalizeIpLiteral(rawHostname).toLowerCase()
  if (!hostname) {
    return { ok: false, code: 'TARGET_INVALID', message: 'Invalid target hostname.' }
  }
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    return { ok: false, code: 'TARGET_FORBIDDEN', message: 'Localhost targets are not allowed.' }
  }

  const literalFamily = net.isIP(hostname)
  if (literalFamily > 0) {
    if (!isPublicIp(hostname)) {
      return { ok: false, code: 'TARGET_FORBIDDEN', message: 'Private network targets are not allowed.' }
    }
    return { ok: true, address: hostname, family: literalFamily }
  }

  const resolved = new Set()
  try {
    for (const ip of await dns.resolve4(hostname)) resolved.add(ip)
  } catch {
    // IPv6-only hosts are valid.
  }
  try {
    for (const ip of await dns.resolve6(hostname)) resolved.add(ip)
  } catch {
    // IPv4-only hosts are valid.
  }

  if (resolved.size === 0) {
    return { ok: false, code: 'TARGET_UNRESOLVED', message: 'Target hostname could not be resolved.' }
  }
  for (const ip of resolved) {
    if (!isPublicIp(ip)) {
      return { ok: false, code: 'TARGET_FORBIDDEN', message: 'Private network targets are not allowed.' }
    }
  }

  // Prefer IPv4 where both families are available: dual-stack proxies that
  // silently fall back to another address would break the pin.
  const addresses = [...resolved].sort((a, b) => net.isIP(a) - net.isIP(b))
  const address = addresses[0]
  return { ok: true, address, family: net.isIP(address) }
}

export function createPinnedLookup(target) {
  return (_hostname, _options, callback) => {
    callback(null, target.address, target.family)
  }
}

/**
 * One-shot buffered request with a hard byte cap. Used by the image proxy so
 * a missing/lying Content-Length cannot turn into an unbounded allocation.
 */
export function requestPinned(
  targetUrl,
  pin,
  { method = 'GET', headers = {}, timeoutMs = 7000, maxBytes = 5 * 1024 * 1024 } = {},
) {
  return new Promise((resolve, reject) => {
    const client = targetUrl.protocol === 'https:' ? https : http
    const req = client.request(
      targetUrl,
      {
        method,
        headers,
        timeout: timeoutMs,
        lookup: createPinnedLookup(pin),
      },
      (res) => {
        const chunks = []
        let size = 0

        res.on('data', (chunk) => {
          size += chunk.length
          if (size > maxBytes) {
            req.destroy(new Error('Upstream response exceeded the size limit.'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers ?? {},
            body: Buffer.concat(chunks),
          })
        })
        res.on('error', reject)
      },
    )

    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('Upstream timeout.')))
    req.end()
  })
}
