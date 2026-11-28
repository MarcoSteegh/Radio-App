export default {
  name: '005_admin_auth_audit_log',
  up: `CREATE TABLE IF NOT EXISTS admin_auth_audit_log (
    id              BIGINT AUTO_INCREMENT PRIMARY KEY,
    event_type      VARCHAR(32)   NOT NULL,
    outcome         VARCHAR(16)   NOT NULL,
    username_hash   CHAR(64)      NOT NULL DEFAULT '',
    ip_hash         CHAR(64)      NOT NULL DEFAULT '',
    user_agent      VARCHAR(300)  NOT NULL DEFAULT '',
    reason          VARCHAR(120)  NOT NULL DEFAULT '',
    occurred_at_ms  BIGINT        NOT NULL,
    INDEX idx_admin_auth_audit_occurred (occurred_at_ms DESC),
    INDEX idx_admin_auth_audit_type (event_type, occurred_at_ms DESC)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
}
