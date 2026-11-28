import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const serverPath = resolve(process.cwd(), 'server/index.js')

function runServer(overrides = {}) {
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    SERVICE_KEY: '',
    ADMIN_USERNAME: '',
    ADMIN_PASSWORD: '',
    ADMIN_TOKEN_SECRET: '',
    MYSQL_PASSWORD: '',
    ADMIN_COOKIE_SECURE: 'true',
    SENTRY_DSN: '',
    ...overrides,
  }

  // Run outside the project directory so dotenv/config cannot fill in a local .env.
  return spawnSync(process.execPath, [serverPath], {
    cwd: tmpdir(),
    env,
    encoding: 'utf8',
    timeout: 15000,
  })
}

describe('production configuration fail-fast', () => {
  it('refuses to start with weak/default secrets', () => {
    const result = runServer({
      SERVICE_KEY: 'change-me',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'admin',
      ADMIN_TOKEN_SECRET: 'dev-secret',
      MYSQL_PASSWORD: 'radio',
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Weak or default values are not allowed in production')
  }, 20_000)

  it('refuses to start when required secrets are missing', () => {
    const result = runServer()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Missing required production environment variables')
  }, 20_000)

  it('requires secure admin cookies in production', () => {
    const result = runServer({
      SERVICE_KEY: 'a-unique-random-service-key',
      ADMIN_USERNAME: ' radio-admin ',
      ADMIN_PASSWORD: 'a-unique-random-password',
      ADMIN_TOKEN_SECRET: 'a-unique-random-token-secret-value',
      MYSQL_PASSWORD: 'a-unique-random-db-password',
      ADMIN_COOKIE_SECURE: 'false',
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('ADMIN_COOKIE_SECURE must be true in production')
  }, 20_000)

  it('never allows skipping migrations in production', () => {
    const result = runServer({
      SERVICE_KEY: 'a-unique-random-service-key',
      ADMIN_USERNAME: 'a-unique-random-user',
      ADMIN_PASSWORD: 'a-unique-random-password',
      ADMIN_TOKEN_SECRET: 'a-unique-random-token-secret-value',
      MYSQL_PASSWORD: 'a-unique-random-db-password',
      SKIP_MIGRATIONS_FOR_SMOKE_TEST: 'true',
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('SKIP_MIGRATIONS_FOR_SMOKE_TEST is forbidden in production')
  }, 20_000)
})
