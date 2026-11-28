// ─── Admin auth audit log ─────────────────────────────────────────────────────
// Records login success/failure, logout and refresh. Hashes of username/IP are
// stored instead of plaintext so the audit trail can answer "which identity
// from which host" without becoming a second credential store. Epoch ms avoids
// mixing the app clock with the DB timezone.

import crypto from 'node:crypto'
import { normalizeText } from './helpers.js'

const EVENT_TYPES = new Set(['login_success', 'login_failure', 'logout', 'refresh'])
const OUTCOMES = new Set(['success', 'failure'])
const MAX_ENTRIES = 500

function hash(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex')
}

function clientIp(req) {
  const raw = req.ip || req.socket?.remoteAddress || ''
  return String(raw).replace(/^::ffff:/, '')
}

function normalizeEvent(event) {
  if (!EVENT_TYPES.has(event?.eventType)) return null
  return {
    eventType: event.eventType,
    outcome: OUTCOMES.has(event.outcome) ? event.outcome : 'success',
    usernameHash: hash(event.username ?? ''),
    ipHash: hash(clientIp(event.req)),
    userAgent: normalizeText(event.req?.headers?.['user-agent'], 300),
    reason: normalizeText(event.reason, 120),
    occurredAtMs: Date.now(),
  }
}

function publicEntry(entry) {
  return {
    event_type: entry.eventType,
    outcome: entry.outcome,
    username_hash: entry.usernameHash,
    ip_hash: entry.ipHash,
    user_agent: entry.userAgent,
    reason: entry.reason,
    occurred_at_ms: entry.occurredAtMs,
  }
}

export function createMemoryAuthAuditLog() {
  const entries = []

  return {
    type: 'memory',
    async record(event) {
      const normalized = normalizeEvent(event)
      if (!normalized) return false
      entries.push(normalized)
      if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
      return true
    },
    async getRecent(limit = 50) {
      const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50))
      return entries.slice(-safeLimit).reverse().map(publicEntry)
    },
  }
}

export function createMysqlAuthAuditLog(pool) {
  return {
    type: 'mysql',
    async record(event) {
      const entry = normalizeEvent(event)
      if (!entry) return false
      await pool.query(
        `INSERT INTO admin_auth_audit_log
          (event_type, outcome, username_hash, ip_hash, user_agent, reason, occurred_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.eventType,
          entry.outcome,
          entry.usernameHash,
          entry.ipHash,
          entry.userAgent,
          entry.reason,
          entry.occurredAtMs,
        ],
      )
      return true
    },
    async getRecent(limit = 50) {
      const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50))
      const [rows] = await pool.query(
        `SELECT event_type, outcome, username_hash, ip_hash, user_agent, reason, occurred_at_ms
         FROM admin_auth_audit_log
         ORDER BY occurred_at_ms DESC, id DESC
         LIMIT ?`,
        [safeLimit],
      )
      return rows
    },
  }
}
