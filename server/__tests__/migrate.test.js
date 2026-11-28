import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../db.js', () => ({ pool: { getConnection: vi.fn() } }))

import { withMigrationLock } from '../migrate.js'

function makeConnection(acquired = 1) {
  const queries = []
  return {
    queries,
    query: vi.fn(async (sql) => {
      queries.push(sql)
      if (sql.includes('GET_LOCK')) return [[{ acquired }]]
      return [[]]
    }),
    release: vi.fn(),
  }
}

function poolFor(connection) {
  return { getConnection: vi.fn(async () => connection) }
}

describe('withMigrationLock', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('runs work on the locked connection and always releases both lock and connection', async () => {
    const connection = makeConnection()
    const pool = poolFor(connection)
    const work = vi.fn(async (conn) => {
      expect(conn).toBe(connection)
      return 'done'
    })

    await expect(withMigrationLock(pool, work)).resolves.toBe('done')

    expect(work).toHaveBeenCalledTimes(1)
    expect(connection.queries[0]).toContain('GET_LOCK')
    expect(connection.queries.at(-1)).toContain('RELEASE_LOCK')
    expect(connection.release).toHaveBeenCalledTimes(1)
  })

  it('skips work when another instance holds the lock', async () => {
    const connection = makeConnection(0)
    const work = vi.fn()

    await expect(withMigrationLock(poolFor(connection), work)).resolves.toBeUndefined()

    expect(work).not.toHaveBeenCalled()
    expect(connection.queries.some((sql) => sql.includes('RELEASE_LOCK'))).toBe(false)
    expect(connection.release).toHaveBeenCalledTimes(1)
  })

  it('releases the lock and connection when work fails', async () => {
    const connection = makeConnection()
    const work = vi.fn(async () => { throw new Error('migration failed') })

    await expect(withMigrationLock(poolFor(connection), work)).rejects.toThrow('migration failed')

    expect(connection.queries.at(-1)).toContain('RELEASE_LOCK')
    expect(connection.release).toHaveBeenCalledTimes(1)
  })
})
