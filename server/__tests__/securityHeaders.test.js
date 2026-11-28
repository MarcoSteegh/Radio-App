import { describe, expect, it, vi } from 'vitest'
import { createSecurityHeadersMiddleware } from '../middleware/securityHeaders.js'

function runMiddleware() {
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value } }
  createSecurityHeadersMiddleware()({}, res, vi.fn())
  return res
}

describe('security headers', () => {
  it('allows the OpenStreetMap tile hosts in CSP img-src', () => {
    const res = runMiddleware()
    const csp = res.headers['Content-Security-Policy']
    expect(csp).toContain("img-src 'self' data: blob: https://*.tile.openstreetmap.org")
  })

  it('keeps API traffic same-origin in CSP connect-src', () => {
    const res = runMiddleware()
    expect(res.headers['Content-Security-Policy']).toContain("connect-src 'self'")
  })
})
