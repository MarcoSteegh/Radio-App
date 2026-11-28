import { afterEach, describe, it, expect, vi } from 'vitest'
import { createAuthService } from '../middleware/auth.js'
import { createMysqlRevocationStore } from '../middleware/tokenRevocationStore.js'
import { createMemoryAuthAuditLog, createMysqlAuthAuditLog } from '../middleware/authAuditLog.js'
import { createAdminAuthRoutes } from '../routes/adminAuth.js'

afterEach(() => vi.restoreAllMocks())

function mockRes() {
  const res = {
    _status: 0,
    _body: null,
    _headers: {},
    status(s) { res._status = s; return res },
    json(b) { res._body = b; return res },
    setHeader(key, value) { res._headers[key] = value; return res },
  }
  return res
}

function createTestAuth(overrides = {}) {
  return createAuthService({
    adminUsername: 'admin',
    adminPassword: 'secret123',
    adminTokenSecret: 'token-secret-key',
    adminTokenTtlSeconds: 3600,
    adminCookieName: 'radio_admin_session',
    adminCookieSecure: 'false',
    adminCookieSameSite: 'Lax',
    adminCookiePath: '/api/admin',
    ...overrides,
  })
}

describe('MySQL token revocation store', () => {
  it('stores only a signature hash and epoch milliseconds', async () => {
    const entries = new Map()
    const pool = {
      query: vi.fn(async (sql, params) => {
        if (sql.startsWith('INSERT')) {
          entries.set(params[0], { expiresAt: params[1], revokedAt: params[2] })
          return [{ affectedRows: 1 }]
        }
        if (sql.startsWith('SELECT')) {
          const entry = entries.get(params[0])
          return [entry && entry.expiresAt > params[1] ? [{ revoked: 1 }] : []]
        }
        return [{ affectedRows: 0 }]
      }),
    }
    const store = createMysqlRevocationStore(pool)
    const signature = 'a-very-sensitive-token-signature'

    expect(await store.isRevoked(signature)).toBe(false)
    await store.revoke(signature, 1_800_000_000_000)

    const params = pool.query.mock.calls.find(([sql]) => sql.startsWith('INSERT'))[1]
    expect(params[0]).not.toContain(signature)
    expect(params[0]).toMatch(/^[a-f0-9]{64}$/)
    expect(params[1]).toBe(1_800_000_000_000)
    expect(await store.isRevoked(signature)).toBe(true)
  })
})

describe('admin auth audit log', () => {
  it('records events without plaintext usernames or IPs', async () => {
    const auditLog = createMemoryAuthAuditLog()
    expect(await auditLog.record({
      eventType: 'login_success',
      outcome: 'success',
      username: 'admin',
      req: { ip: '203.0.113.9', headers: { 'user-agent': 'vitest' } },
    })).toBe(true)

    const [entry] = await auditLog.getRecent(10)
    expect(entry.event_type).toBe('login_success')
    expect(entry.username_hash).toMatch(/^[a-f0-9]{64}$/)
    expect(entry.username_hash).not.toContain('admin')
    expect(entry.ip_hash).not.toContain('203.0.113.9')
    expect(entry.user_agent).toBe('vitest')
  })

  it('writes to MySQL with the same normalized fields', async () => {
    const pool = { query: vi.fn().mockResolvedValue([{ affectedRows: 1 }]) }
    const auditLog = createMysqlAuthAuditLog(pool)

    await auditLog.record({
      eventType: 'logout',
      outcome: 'success',
      username: 'admin',
      reason: 'ok',
      req: { socket: { remoteAddress: '::ffff:203.0.113.9' }, headers: {} },
    })

    const [sql, params] = pool.query.mock.calls[0]
    expect(sql).toContain('INSERT INTO admin_auth_audit_log')
    expect(params[0]).toBe('logout')
    expect(params[1]).toBe('success')
    expect(params[2]).toMatch(/^[a-f0-9]{64}$/)
    expect(params[3]).toMatch(/^[a-f0-9]{64}$/)
    expect(params[6]).toBeTypeOf('number')
  })

  it('ignores unknown event types', async () => {
    const auditLog = createMemoryAuthAuditLog()
    expect(await auditLog.record({ eventType: 'unknown', req: {} })).toBe(false)
    expect(await auditLog.getRecent()).toEqual([])
  })
})

describe('admin auth routes', () => {
  function req(overrides = {}) {
    return {
      ip: '203.0.113.9',
      headers: { 'user-agent': 'vitest' },
      body: {},
      query: {},
      ...overrides,
    }
  }

  it('logs successful and failed logins', async () => {
    const authService = createTestAuth()
    const auditLog = createMemoryAuthAuditLog()
    const routes = createAdminAuthRoutes(authService, auditLog)

    const okRes = mockRes()
    await routes.login(req({ body: { username: 'admin', password: 'secret123' } }), okRes)
    expect(okRes._status).toBe(0) // res.json() directly, no error status
    expect(okRes._body.authenticated).toBe(true)

    const failRes = mockRes()
    await routes.login(req({ body: { username: 'admin', password: 'wrong' } }), failRes)
    expect(failRes._status).toBe(401)

    const entries = await auditLog.getRecent(10)
    expect(entries.map((entry) => entry.event_type)).toEqual(['login_failure', 'login_success'])
  })

  it('fails closed when a successful login cannot be audited', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const authService = createTestAuth()
    const routes = createAdminAuthRoutes(authService, {
      record: vi.fn().mockRejectedValue(new Error('DB down')),
    })
    const res = mockRes()

    await routes.login(req({ body: { username: 'admin', password: 'secret123' } }), res)
    expect(res._status).toBe(503)
    expect(res._body.code).toBe('AUDIT_UNAVAILABLE')
    expect(res._headers['Set-Cookie']).toBeUndefined()
  })

  it('does not clear the session cookie if revocation fails on logout', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const authService = createTestAuth({
      revocationStore: { revoke: vi.fn().mockRejectedValue(new Error('DB down')) },
    })
    const routes = createAdminAuthRoutes(authService)
    const { token, expiresAt } = authService.createAdminToken()
    const [, signature] = token.split('.')
    const res = mockRes()

    await routes.logout(req({ adminAuth: { signature, expiresAt, payload: { sub: 'admin' } } }), res)
    expect(res._status).toBe(503)
    expect(res._body.code).toBe('AUTH_STATE_UNAVAILABLE')
    expect(res._headers['Set-Cookie']).toBeUndefined()
  })

  it('exposes recent audit entries through the route', async () => {
    const auditLog = createMemoryAuthAuditLog()
    await auditLog.record({ eventType: 'refresh', outcome: 'success', req: req() })
    const routes = createAdminAuthRoutes(createTestAuth(), auditLog)
    const res = mockRes()

    await routes.getAuditLog(req({ query: { limit: '5' } }), res)
    expect(res._body.count).toBe(1)
    expect(res._body.entries[0].event_type).toBe('refresh')
  })
})
