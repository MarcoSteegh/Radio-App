// ─── Admin token revocation store ────────────────────────────────────────────
// Revocation must be shared: an in-memory Map means a token revoked on replica
// A stays valid on replica B. The default store is memory (dev/tests); the
// server wires the MySQL store in production, using the same database and
// migration flow as the rest of the admin state.
//
// Only a hash of the signature is persisted, never the token itself.

import crypto from 'node:crypto'

function signatureHash(signature) {
  return crypto.createHash('sha256').update(String(signature), 'utf8').digest('hex')
}

export function createMemoryRevocationStore() {
  const revoked = new Map()

  return {
    type: 'memory',
    async isRevoked(signature) {
      const entry = revoked.get(signatureHash(signature))
      return Boolean(entry && entry.expiresAtMs > Date.now())
    },
    async revoke(signature, expiresAtMs) {
      if (!signature || !Number.isFinite(expiresAtMs)) return
      revoked.set(signatureHash(signature), { expiresAtMs })
      await this.cleanup()
    },
    async cleanup() {
      const now = Date.now()
      for (const [hash, entry] of revoked.entries()) {
        if (entry.expiresAtMs <= now) revoked.delete(hash)
      }
    },
  }
}

export function createMysqlRevocationStore(pool) {
  const TABLE = 'admin_token_revocations'

  return {
    type: 'mysql',
    async isRevoked(signature) {
      const [rows] = await pool.query(
        `SELECT 1 AS revoked FROM ${TABLE}
         WHERE signature_hash = ? AND expires_at_ms > ? LIMIT 1`,
        [signatureHash(signature), Date.now()],
      )
      return rows.length > 0
    },
    async revoke(signature, expiresAtMs) {
      if (!signature || !Number.isFinite(expiresAtMs)) return
      await pool.query(
        `INSERT INTO ${TABLE} (signature_hash, expires_at_ms, revoked_at_ms)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE expires_at_ms = GREATEST(expires_at_ms, VALUES(expires_at_ms))`,
        [signatureHash(signature), Math.trunc(expiresAtMs), Date.now()],
      )
      await this.cleanup()
    },
    async cleanup() {
      // Epoch milliseconds avoid mixing the app's clock with the DB timezone.
      await pool.query(`DELETE FROM ${TABLE} WHERE expires_at_ms <= ?`, [Date.now()])
    },
  }
}
