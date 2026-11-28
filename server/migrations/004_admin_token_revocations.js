export default {
  name: '004_admin_token_revocations',
  up: `CREATE TABLE IF NOT EXISTS admin_token_revocations (
    signature_hash  CHAR(64)      NOT NULL PRIMARY KEY,
    expires_at_ms   BIGINT        NOT NULL,
    revoked_at_ms   BIGINT        NOT NULL,
    INDEX idx_admin_token_revocations_expiry (expires_at_ms)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
}
