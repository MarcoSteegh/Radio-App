import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const serverPath = resolve(process.cwd(), 'server/index.js')

async function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolvePort(port))
    })
  })
}

function startProductionServer(port) {
  const child = spawn(process.execPath, [serverPath], {
    // Outside the project so dotenv cannot pick up the local .env.
    cwd: tmpdir(),
    env: {
      ...process.env,
      // Production fail-fast is covered by productionConfig.test.js. Here we
      // boot the same server wiring with migrations skipped (no DB in CI),
      // which is explicitly forbidden when NODE_ENV=production.
      NODE_ENV: 'test',
      API_HOST: '127.0.0.1',
      API_PORT: String(port),
      SERVICE_KEY: 'smoke-unique-service-key',
      ADMIN_USERNAME: 'smoke-admin',
      ADMIN_PASSWORD: 'smoke-unique-password',
      ADMIN_TOKEN_SECRET: 'smoke-unique-token-secret',
      MYSQL_PASSWORD: 'smoke-unique-db-password',
      MYSQL_HOST: '127.0.0.1',
      MYSQL_PORT: '1',
      ADMIN_COOKIE_SECURE: 'true',
      SENTRY_DSN: '',
      SKIP_MIGRATIONS_FOR_SMOKE_TEST: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })

  return { child, getOutput: () => output }
}

async function waitForHealth(port, child, getOutput) {
  const deadline = Date.now() + 15_000
  let lastError

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early (code ${child.exitCode}):\n${getOutput()}`)
    }

    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(1000),
      })
      return { response, body: await response.json() }
    } catch (error) {
      lastError = error
      await new Promise((done) => setTimeout(done, 100))
    }
  }

  throw new Error(`Server never became healthy:\n${getOutput()}\n${lastError}`)
}

async function stopServer(child) {
  if (child.exitCode !== null) return

  child.kill('SIGTERM')
  await Promise.race([
    new Promise((done) => child.once('exit', done)),
    new Promise((done) => setTimeout(() => {
      child.kill('SIGKILL')
      done()
    }, 5000)),
  ])
}

describe('production server smoke test', () => {
  let running

  afterEach(async () => {
    if (running) await stopServer(running.child)
    running = undefined
  })

  it('boots with injected secrets and serves health plus readiness', async () => {
    const port = await findFreePort()
    running = startProductionServer(port)

    const { response, body } = await waitForHealth(port, running.child, running.getOutput)

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      ok: true,
      version: expect.any(String),
      instance_id: expect.any(String),
      db_available: false,
      sla_target_pct: expect.any(Number),
      uptime_seconds: expect.any(Number),
      egress: expect.objectContaining({ active_streams: expect.any(Number) }),
    })
    expect(['ok', 'degraded']).toContain(body.status)

    // Liveness says the process is up; readiness must reject traffic because
    // the database is unavailable in this environment.
    const ready = await fetch(`http://127.0.0.1:${port}/api/readyz`)
    expect(ready.status).toBe(503)
    await expect(ready.json()).resolves.toMatchObject({
      ok: false,
      status: 'not_ready',
      instance_id: expect.any(String),
      reason: 'db_unavailable',
    })
  }, 30_000)
})
