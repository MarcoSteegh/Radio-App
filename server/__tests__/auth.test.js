import { afterEach, describe, it, expect, vi } from 'vitest'
import { createAuthService } from '../middleware/auth.js'
import { createMemoryRevocationStore } from '../middleware/tokenRevocationStore.js'

describe('createAuthService', () => {
  afterEach(() => vi.restoreAllMocks())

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

  describe('verifyCredentials', () => {
    const authService = createTestAuth()

    it('returns true for correct credentials', () => {
      expect(authService.verifyCredentials('admin', 'secret123')).toBe(true)
    })

    it('returns false for wrong password', () => {
      expect(authService.verifyCredentials('admin', 'wrong')).toBe(false)
    })

    it('returns false for wrong username', () => {
      expect(authService.verifyCredentials('other', 'secret123')).toBe(false)
    })

    it('does not truncate long secrets to a fixed buffer length', () => {
      const longPassword = 'a'.repeat(300) + 'X'
      const service = createTestAuth({ adminPassword: longPassword })

      expect(service.verifyCredentials('admin', longPassword)).toBe(true)
      // Differs only after the old 256-byte cut-off point.
      expect(service.verifyCredentials('admin', 'a'.repeat(300) + 'Y')).toBe(false)
    })

    it('rejects non-string input and unconfigured credentials', () => {
      expect(authService.verifyCredentials(undefined, undefined)).toBe(false)
      expect(createTestAuth({ adminPassword: '' }).verifyCredentials('admin', '')).toBe(false)
    })
  })

  describe('createAdminToken / verifyAdminToken', () => {
    const authService = createTestAuth()

    it('creates and verifies a valid token', async () => {
      const { token } = authService.createAdminToken()
      const result = await authService.verifyAdminToken(token)
      expect(result.ok).toBe(true)
      expect(result.payload.sub).toBe('admin')
      expect(result.payload.role).toBe('admin')
    })

    it('rejects token with wrong signature', async () => {
      const { token } = authService.createAdminToken()
      const [payload] = token.split('.')
      const forged = `${payload}.forged-signature`
      const result = await authService.verifyAdminToken(forged)
      expect(result.ok).toBe(false)
      expect(result.code).toBe('UNAUTHORIZED')
    })

    it('rejects empty token', async () => {
      const result = await authService.verifyAdminToken('')
      expect(result.ok).toBe(false)
    })

    it('rejects token without dot', async () => {
      const result = await authService.verifyAdminToken('nodothere')
      expect(result.ok).toBe(false)
    })
  })

  describe('shared token revocation', () => {
    it('revokes a token so it fails verification', async () => {
      const authService = createTestAuth()
      const { token, expiresAt } = authService.createAdminToken()
      const [, signature] = token.split('.')
      expect((await authService.revokeAdminTokenSignature(signature, expiresAt)).ok).toBe(true)
      const result = await authService.verifyAdminToken(token)
      expect(result.ok).toBe(false)
      expect(result.code).toBe('TOKEN_REVOKED')
    })

    it('honours revocation from another replica sharing the store', async () => {
      const revocationStore = createMemoryRevocationStore()
      const replicaA = createTestAuth({ revocationStore })
      const replicaB = createTestAuth({ revocationStore })

      // Both replicas use the same secret, as they would in a real deployment.
      const { token, expiresAt } = replicaA.createAdminToken()
      expect((await replicaB.verifyAdminToken(token)).ok).toBe(true)

      const [, signature] = token.split('.')
      await replicaA.revokeAdminTokenSignature(signature, expiresAt)

      const result = await replicaB.verifyAdminToken(token)
      expect(result.ok).toBe(false)
      expect(result.code).toBe('TOKEN_REVOKED')
    })

    it('fails closed when revocation state cannot be read', async () => {
      const revocationStore = {
        isRevoked: vi.fn().mockRejectedValue(new Error('DB down')),
        revoke: vi.fn().mockRejectedValue(new Error('DB down')),
      }
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const authService = createTestAuth({ revocationStore })

      const { token, expiresAt } = authService.createAdminToken()
      const [, signature] = token.split('.')

      expect(await authService.verifyAdminToken(token)).toMatchObject({
        ok: false,
        code: 'AUTH_STATE_UNAVAILABLE',
      })
      expect(await authService.revokeAdminTokenSignature(signature, expiresAt)).toMatchObject({
        ok: false,
        code: 'AUTH_STATE_UNAVAILABLE',
      })
    })
  })

  describe('requireAdminAuth', () => {
    function mockReq(authHeader, cookie) {
      return {
        headers: {
          ...(authHeader ? { authorization: authHeader } : {}),
          ...(cookie ? { cookie } : {}),
        },
      }
    }

    function mockRes() {
      const res = {
        _status: 0,
        _body: null,
        status(s) { res._status = s; return res },
        json(b) { res._body = b; return res },
      }
      return res
    }

    it('calls next with valid Bearer token', async () => {
      const authService = createTestAuth()
      const { token } = authService.createAdminToken()
      const next = vi.fn()
      await authService.requireAdminAuth(mockReq(`Bearer ${token}`), mockRes(), next)
      expect(next).toHaveBeenCalled()
    })

    it('returns 503 when not configured', async () => {
      const unconfigured = createTestAuth({ adminPassword: '', adminTokenSecret: '' })
      const next = vi.fn()
      const res = mockRes()
      await unconfigured.requireAdminAuth(mockReq('Bearer abc'), res, next)
      expect(res._status).toBe(503)
    })

    it('returns 401 for invalid token', async () => {
      const authService = createTestAuth()
      const next = vi.fn()
      const res = mockRes()
      await authService.requireAdminAuth(mockReq('Bearer invalid.token.here'), res, next)
      expect(res._status).toBe(401)
    })

    it('returns 503 instead of 401 when the revocation store is down', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const authService = createTestAuth({
        revocationStore: { isRevoked: vi.fn().mockRejectedValue(new Error('DB down')) },
      })
      const { token } = authService.createAdminToken()
      const res = mockRes()
      await authService.requireAdminAuth(mockReq(`Bearer ${token}`), res, vi.fn())
      expect(res._status).toBe(503)
      expect(res._body.code).toBe('AUTH_STATE_UNAVAILABLE')
    })
  })
})
