import { pool } from '../db.js'
import { getRecentEntries, calcAvailability, calcP95, SLA_TARGET } from '../middleware/sla.js'
import { INSTANCE_ID } from '../middleware/instanceIdentity.js'
import { getEgressSnapshot } from '../middleware/egressMetrics.js'

export function createHealthRoute(appVersion = '0.0.0', instanceId = INSTANCE_ID) {
  async function getHealth(_req, res) {
    const start = Date.now()
    try {
      await pool.query('SELECT 1')
      const dbLatencyMs = Date.now() - start

      const allEntries = getRecentEntries()
      const availabilityPct = calcAvailability(allEntries)
      const p95LatencyMs = calcP95(allEntries)
      const totalRequests = allEntries.length
      const status =
        availabilityPct === null || availabilityPct >= SLA_TARGET ? 'ok' : 'degraded'

      res.json({
        ok: true,
        status,
        version: appVersion,
        instance_id: instanceId,
        db_available: true,
        db_latency_ms: dbLatencyMs,
        uptime_seconds: Math.floor(process.uptime()),
        memory_mb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        sla_target_pct: SLA_TARGET,
        availability_pct: availabilityPct,
        p95_latency_ms: p95LatencyMs,
        total_requests_tracked: totalRequests,
        egress: getEgressSnapshot(),
      })
    } catch {
      res.json({
        ok: true,
        status: 'degraded',
        version: appVersion,
        instance_id: instanceId,
        db_available: false,
        db_latency_ms: null,
        uptime_seconds: Math.floor(process.uptime()),
        memory_mb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        sla_target_pct: SLA_TARGET,
        availability_pct: null,
        p95_latency_ms: null,
        total_requests_tracked: 0,
        egress: getEgressSnapshot(),
      })
    }
  }

  // Liveness (/api/health) stays 200 so orchestrators can still see the
  // process; readiness (/api/readyz) fails hard when dependencies are down so
  // load balancers do not send traffic to a server that cannot serve it.
  async function getReadiness(_req, res) {
    try {
      await pool.query('SELECT 1')
      res.status(200).json({ ok: true, status: 'ready', version: appVersion, instance_id: instanceId })
    } catch {
      res.status(503).json({
        ok: false,
        status: 'not_ready',
        version: appVersion,
        instance_id: instanceId,
        reason: 'db_unavailable',
      })
    }
  }

  return { getHealth, getReadiness }
}
