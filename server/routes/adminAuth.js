import { sendApiError, normalizeText, parseCookies } from '../middleware/helpers.js'
import { createMemoryAuthAuditLog } from '../middleware/authAuditLog.js'

const AUDIT_UNAVAILABLE = {
  code: 'AUDIT_UNAVAILABLE',
  message: 'Admin authentication events could not be recorded. Try again shortly.',
}

export function createAdminAuthRoutes(authService, auditLog = createMemoryAuthAuditLog()) {
  async function record(event) {
    try {
      return await auditLog.record(event)
    } catch (error) {
      console.error('Failed to write admin auth audit event:', error)
      return false
    }
  }

  async function login(req, res) {
    if (!authService.isConfigured()) {
      sendApiError(res, 503, 'ADMIN_AUTH_NOT_CONFIGURED', 'Admin auth is not configured on this server.')
      return
    }

    const body = req.body ?? {}
    const username = normalizeText(body.username, 120)
    // Bound the request body, but do not truncate below the configured secret:
    // verifyCredentials() compares SHA-256 digests, so long passwords stay exact.
    const password = normalizeText(body.password, 1024)

    if (!username || !password) {
      sendApiError(res, 400, 'INVALID_PAYLOAD', 'username and password are required.')
      return
    }

    if (!authService.verifyCredentials(username, password)) {
      // A failed login is never blocked by audit availability; the 401 is the
      // correct response even if the audit store is temporarily unavailable.
      await record({ eventType: 'login_failure', outcome: 'failure', username, reason: 'UNAUTHORIZED', req })
      sendApiError(res, 401, 'UNAUTHORIZED', 'Invalid admin credentials.')
      return
    }

    const token = authService.createAdminToken()
    if (!(await record({ eventType: 'login_success', outcome: 'success', username, req }))) {
      sendApiError(res, 503, AUDIT_UNAVAILABLE.code, AUDIT_UNAVAILABLE.message)
      return
    }

    authService.setAdminSessionCookie(res, token.token, token.expiresAt)
    res.json({ authenticated: true, expiresAt: token.expiresAt })
  }

  async function authStatus(req, res) {
    if (!authService.isConfigured()) {
      res.json({ authenticated: false, reason: 'ADMIN_AUTH_NOT_CONFIGURED' })
      return
    }

    const verification = await authService.verifyAdminToken(req.adminAuth?.token ?? '')
    if (!verification.ok) {
      res.json({ authenticated: false, reason: verification.code })
      return
    }

    res.json({ authenticated: true, expiresAt: verification.expiresAt })
  }

  async function refresh(req, res) {
    const { signature, expiresAt, payload } = req.adminAuth ?? {}
    const revoked = await authService.revokeAdminTokenSignature(signature, expiresAt)
    if (!revoked.ok) {
      sendApiError(res, 503, revoked.code, revoked.message)
      return
    }

    const nextToken = authService.createAdminToken()
    const recorded = await record({
      eventType: 'refresh',
      outcome: 'success',
      username: payload?.sub ?? '',
      req,
    })
    if (!recorded) {
      sendApiError(res, 503, AUDIT_UNAVAILABLE.code, AUDIT_UNAVAILABLE.message)
      return
    }

    authService.setAdminSessionCookie(res, nextToken.token, nextToken.expiresAt)
    res.json({ authenticated: true, expiresAt: nextToken.expiresAt })
  }

  async function logout(req, res) {
    const { signature, expiresAt, payload } = req.adminAuth ?? {}
    const revoked = await authService.revokeAdminTokenSignature(signature, expiresAt)
    if (!revoked.ok) {
      sendApiError(res, 503, revoked.code, revoked.message)
      return
    }

    const recorded = await record({
      eventType: 'logout',
      outcome: 'success',
      username: payload?.sub ?? '',
      req,
    })
    if (!recorded) {
      sendApiError(res, 503, AUDIT_UNAVAILABLE.code, AUDIT_UNAVAILABLE.message)
      return
    }

    authService.clearAdminSessionCookie(res)
    res.json({ ok: true })
  }

  async function authStatusUnprotected(req, res) {
    if (!authService.isConfigured()) {
      res.json({ authenticated: false, reason: 'ADMIN_AUTH_NOT_CONFIGURED' })
      return
    }

    const allCookies = parseCookies(req)
    const cookieToken = normalizeText(allCookies[authService.cookieName ?? 'radio_admin_session'], 2000)
    const verification = await authService.verifyAdminToken(cookieToken)

    if (!verification.ok) {
      res.json({ authenticated: false, reason: verification.code })
      return
    }

    res.json({ authenticated: true, expiresAt: verification.expiresAt })
  }

  async function getAuditLog(req, res) {
    try {
      const entries = await auditLog.getRecent(req.query?.limit)
      res.json({ entries, count: entries.length })
    } catch (error) {
      console.error('Failed to read admin auth audit log:', error)
      sendApiError(res, 503, 'AUDIT_UNAVAILABLE', AUDIT_UNAVAILABLE.message)
    }
  }

  return {
    login,
    authStatus,
    authStatusUnprotected,
    refresh,
    logout,
    getAuditLog,
  }
}
