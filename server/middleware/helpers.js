import net from 'node:net'
import ipaddr from 'ipaddr.js'

export function sendApiError(res, status, code, message) {
  res.status(status).json({ code, message })
}

export function parseOffset(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return 0
  return Math.max(0, Math.floor(numeric))
}

export function parseLimit(value, fallback, max) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(Math.max(Math.floor(numeric), 1), max)
}

export function normalizeText(value, maxLength) {
  return String(value ?? '').trim().slice(0, maxLength)
}

export function parseEnvFlag(value) {
  return ['true', '1', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase())
}

export function getClientIdentifier(req, options = {}) {
  // Forwarded headers are client-controlled unless a trusted proxy is configured.
  const trustForwardedFor = typeof options === 'boolean'
    ? options
    : options?.trustForwardedFor === true

  if (trustForwardedFor) {
    const forwardedFor = req?.headers?.['x-forwarded-for']
    const firstValue = Array.isArray(forwardedFor)
      ? forwardedFor[0]
      : typeof forwardedFor === 'string'
        ? forwardedFor.split(',')[0]
        : ''
    const clientId = String(firstValue ?? '').trim()
    if (clientId) return clientId
  }

  return req?.ip ?? 'unknown'
}

export function parseCookies(req) {
  const raw = req.headers.cookie
  if (typeof raw !== 'string' || !raw.trim()) {
    return {}
  }

  return raw.split(';').reduce((acc, part) => {
    const [rawName, ...rawValueParts] = part.split('=')
    const name = String(rawName ?? '').trim()
    if (!name) {
      return acc
    }

    const value = rawValueParts.join('=')
    // A malformed percent escape is client-controlled input, not a server error.
    try {
      acc[name] = decodeURIComponent(value ?? '')
    } catch {
      acc[name] = value ?? ''
    }
    return acc
  }, {})
}

/** Strip the brackets URL.hostname adds around IPv6 literals. */
export function normalizeIpLiteral(value) {
  const raw = String(value ?? '').trim()
  return raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw
}

// Only globally unicast addresses are considered public. ipaddr.js ranges
// cover loopback, link-local, unique-local, CGNAT, documentation, ipv4-mapped
// and the rest of the special-purpose space; a hand-maintained prefix list
// missed `::ffff:169.254.169.254` and friends.
function isNonGlobalIp(ip) {
  try {
    return ipaddr.parse(ip).range() !== 'unicast'
  } catch {
    return true
  }
}

export function isPrivateIpv4(ip) {
  const normalized = normalizeIpLiteral(ip)
  return net.isIP(normalized) === 4 && isNonGlobalIp(normalized)
}

export function isPrivateIpv6(ip) {
  const normalized = normalizeIpLiteral(ip)
  return net.isIP(normalized) === 6 && isNonGlobalIp(normalized)
}

export function isPrivateIp(ip) {
  const normalized = normalizeIpLiteral(ip)
  const family = net.isIP(normalized)
  if (family === 4) return isPrivateIpv4(normalized)
  if (family === 6) {
    try {
      const parsed = ipaddr.parse(normalized)
      if (parsed.range() === 'ipv4Mapped' || parsed.range() === 'ipv4Compat') {
        return isNonGlobalIp(parsed.toIPv4Address().toString())
      }
    } catch {
      return true
    }
    return isPrivateIpv6(normalized)
  }
  return false
}

/** True when `ip` is a globally routable literal (and only such literals). */
export function isPublicIp(ip) {
  const normalized = normalizeIpLiteral(ip)
  return net.isIP(normalized) > 0 && !isPrivateIp(normalized)
}
