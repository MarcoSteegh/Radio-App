import crypto from 'node:crypto'
import { sendApiError, normalizeText, parseCookies } from './helpers.js'
import { createMemoryRevocationStore } from './tokenRevocationStore.js'

const AUTH_STATE_UNAVAILABLE = {
  ok: false,
  code: 'AUTH_STATE_UNAVAILABLE',
  message: 'Admin auth state is temporarily unavailable. Try again shortly.',
}

export function createAuthService({
  adminUsername,
  adminPassword,
  adminTokenSecret,
  adminTokenTtlSeconds,
  adminCookieName,
  adminCookieSecure,
  adminCookieSameSite,
  adminCookiePath,
  revocationStore,
}) {
  // Memory is the default for dev/tests; index.js injects the shared MySQL
  // store so one API replica cannot keep a token alive after another revokes it.
  const tokenRevocations = revocationStore ?? createMemoryRevocationStore()

  // Hash both sides once: timingSafeEqual on equal-length digests avoids both
  // the old 256-byte truncation (two long passwords could compare equal after
  // being cut off) and any plaintext comparison. SHA-256 is used for a constant-
  // time equality check against an env secret, not for password storage; a
  // salted KDF is only needed when credentials are persisted in a database.
  function digest(value) {
    return crypto.createHash('sha256').update(value, 'utf8').digest()
  }

  const configuredUsernameHash = typeof adminUsername === 'string' ? digest(adminUsername) : null
  const configuredPasswordHash =
    typeof adminPassword === 'string' && adminPassword ? digest(adminPassword) : null

  function toBase64Url(input) {
    return Buffer.from(input)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '')
  }

  function createAdminToken() {
    const ttlSeconds = Math.max(300, Number(adminTokenTtlSeconds) || 28800)
    const expiresAt = Date.now() + ttlSeconds * 1000
    const payload = {
      sub: adminUsername,
      role: 'admin',
      exp: expiresAt,
    }

    const payloadEncoded = toBase64Url(JSON.stringify(payload))
    const signature = crypto
      .createHmac('sha256', adminTokenSecret)
      .update(payloadEncoded)
      .digest('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '')

    return {
      token: `${payloadEncoded}.${signature}`,
      expiresAt,
    }
  }

  async function verifyAdminToken(token) {
    if (!token || !token.includes('.')) {
      return { ok: false, code: 'UNAUTHORIZED', message: 'Missing or invalid token.' }
    }

    const [payloadEncoded, signature] = token.split('.')
    if (!payloadEncoded || !signature) {
      return { ok: false, code: 'UNAUTHORIZED', message: 'Missing or invalid token.' }
    }

    const expected = crypto
      .createHmac('sha256', adminTokenSecret)
      .update(payloadEncoded)
      .digest('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '')

    const expectedBytes = Buffer.from(expected)
    const signatureBytes = Buffer.from(signature)
    if (expectedBytes.length !== signatureBytes.length || !crypto.timingSafeEqual(expectedBytes, signatureBytes)) {
      return { ok: false, code: 'UNAUTHORIZED', message: 'Invalid token signature.' }
    }

    let payload
    try {
      payload = JSON.parse(Buffer.from(payloadEncoded, 'base64url').toString('utf8'))
    } catch {
      return { ok: false, code: 'UNAUTHORIZED', message: 'Invalid token payload.' }
    }

    if (payload.sub !== adminUsername || payload.role !== 'admin') {
      return { ok: false, code: 'UNAUTHORIZED', message: 'Invalid token payload.' }
    }

    const expiresAt = Number(payload.exp)
    if (!payload.exp || Date.now() > expiresAt) {
      return { ok: false, code: 'TOKEN_EXPIRED', message: 'Admin token expired.' }
    }

    // Fail closed: if revocation state cannot be read we must not treat a
    // possibly revoked token as valid, even on a replica with a healthy HMAC.
    try {
      if (await tokenRevocations.isRevoked(signature)) {
        return { ok: false, code: 'TOKEN_REVOKED', message: 'Admin token has been revoked.' }
      }
    } catch (error) {
      console.error('Failed to read admin token revocation state:', error)
      return AUTH_STATE_UNAVAILABLE
    }

    return { ok: true, payload, signature, expiresAt }
  }

  async function revokeAdminTokenSignature(signature, expiresAt) {
    if (!signature || !Number.isFinite(expiresAt)) return { ok: true }
    try {
      await tokenRevocations.revoke(signature, expiresAt)
      return { ok: true }
    } catch (error) {
      console.error('Failed to persist admin token revocation:', error)
      return AUTH_STATE_UNAVAILABLE
    }
  }

  function setAdminSessionCookie(res, token, expiresAt) {
    const ttlSeconds = Math.max(1, Math.floor((expiresAt - Date.now()) / 1000))
    const sameSite = ['Strict', 'Lax', 'None'].includes(adminCookieSameSite) ? adminCookieSameSite : 'Lax'
    const secure = String(adminCookieSecure).toLowerCase() === 'true'

    const parts = [
      `${adminCookieName}=${encodeURIComponent(token)}`,
      `Path=${adminCookiePath}`,
      'HttpOnly',
      `SameSite=${sameSite}`,
      `Max-Age=${ttlSeconds}`,
    ]

    if (secure) {
      parts.push('Secure')
    }

    res.setHeader('Set-Cookie', parts.join('; '))
  }

  function clearAdminSessionCookie(res) {
    const sameSite = ['Strict', 'Lax', 'None'].includes(adminCookieSameSite) ? adminCookieSameSite : 'Lax'
    const secure = String(adminCookieSecure).toLowerCase() === 'true'
    const parts = [
      `${adminCookieName}=`,
      `Path=${adminCookiePath}`,
      'HttpOnly',
      `SameSite=${sameSite}`,
      'Max-Age=0',
    ]

    if (secure) {
      parts.push('Secure')
    }

    res.setHeader('Set-Cookie', parts.join('; '))
  }

  async function requireAdminAuth(req, res, next) {
    if (!adminPassword || !adminTokenSecret) {
      sendApiError(res, 503, 'ADMIN_AUTH_NOT_CONFIGURED', 'Admin auth is not configured on this server.')
      return
    }

    const authHeader = req.headers.authorization
    const bearerToken = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : ''
    const cookies = parseCookies(req)
    const cookieToken = normalizeText(cookies[adminCookieName], 2000)
    const token = bearerToken || cookieToken

    let verification
    try {
      verification = await verifyAdminToken(token)
    } catch (error) {
      console.error('Unexpected error during admin token verification:', error)
      sendApiError(res, 503, AUTH_STATE_UNAVAILABLE.code, AUTH_STATE_UNAVAILABLE.message)
      return
    }

    if (!verification.ok) {
      sendApiError(res, verification.code === 'AUTH_STATE_UNAVAILABLE' ? 503 : 401, verification.code, verification.message)
      return
    }

    req.adminAuth = {
      token,
      signature: verification.signature,
      expiresAt: verification.expiresAt,
      payload: verification.payload,
    }

    next()
  }

  function verifyCredentials(username, password) {
    if (!configuredUsernameHash || !configuredPasswordHash) return false
    if (typeof username !== 'string' || typeof password !== 'string') return false

    // Compute both comparisons before combining them so a wrong username does
    // not short-circuit the password check and leak which field was wrong.
    const usernameMatch = crypto.timingSafeEqual(digest(username), configuredUsernameHash)
    const passwordMatch = crypto.timingSafeEqual(digest(password), configuredPasswordHash)
    return usernameMatch && passwordMatch
  }

  return {
    createAdminToken,
    verifyAdminToken,
    revokeAdminTokenSignature,
    setAdminSessionCookie,
    clearAdminSessionCookie,
    requireAdminAuth,
    verifyCredentials,
    cookieName: adminCookieName,
    isConfigured: () => Boolean(adminPassword && adminTokenSecret),
  }
}
