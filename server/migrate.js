import { readdir } from 'fs/promises'
import { fileURLToPath, pathToFileURL } from 'url'
import { dirname, join } from 'path'
import { pool } from './db.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const MIGRATION_LOCK_NAME = 'radio_app:schema_migrations'
const MIGRATION_LOCK_TIMEOUT_SECONDS = 60

/**
 * MySQL advisory locks are scoped to a single connection. Run `work` on one
 * checked-out connection so GET_LOCK and RELEASE_LOCK always apply to the same
 * session; pool.query() could hop connections between statements.
 */
export async function withMigrationLock(pool, work) {
  const connection = await pool.getConnection()
  try {
    const [rows] = await connection.query(
      'SELECT GET_LOCK(?, ?) AS acquired',
      [MIGRATION_LOCK_NAME, MIGRATION_LOCK_TIMEOUT_SECONDS],
    )
    const acquired = Number(rows?.[0]?.acquired) === 1
    if (!acquired) {
      console.log('[migrate] Another instance is running migrations; skipping.')
      return undefined
    }

    try {
      return await work(connection)
    } finally {
      await connection.query('SELECT RELEASE_LOCK(?)', [MIGRATION_LOCK_NAME])
    }
  } finally {
    connection.release()
  }
}

async function getAppliedMigrations(connection) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(50) NOT NULL PRIMARY KEY,
      applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)
  const [rows] = await connection.query('SELECT version FROM schema_migrations ORDER BY version')
  return new Set(rows.map((r) => r.version))
}

async function loadMigrations() {
  const migrationsDir = join(__dirname, 'migrations')
  const files = (await readdir(migrationsDir))
    .filter((f) => f.endsWith('.js'))
    .sort()

  const migrations = []
  for (const file of files) {
    const mod = await import(pathToFileURL(join(migrationsDir, file)).href)
    migrations.push(mod.default)
  }
  return migrations
}

async function migrateOnConnection(connection) {
  const applied = await getAppliedMigrations(connection)
  const migrations = await loadMigrations()

  let ran = 0
  for (const migration of migrations) {
    if (applied.has(migration.name)) continue

    console.log(`[migrate] Running ${migration.name}...`)
    const statements = Array.isArray(migration.up) ? migration.up : [migration.up]
    for (const sql of statements) {
      await connection.query(sql)
    }
    await connection.query(
      'INSERT INTO schema_migrations (version) VALUES (?)',
      [migration.name],
    )
    ran++
  }

  if (ran > 0) {
    console.log(`[migrate] Applied ${ran} migration(s)`)
  } else {
    console.log('[migrate] Database is up to date')
  }
}

export async function runMigrations() {
  await withMigrationLock(pool, migrateOnConnection)
}
