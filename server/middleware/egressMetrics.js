// ─── Audio proxy egress counters ─────────────────────────────────────────────
// Process-local counters for the open audio relay. Exposed via /api/health and
// the admin observability summary so a single replica's bandwidth can be
// attributed before it becomes an incident.

const counters = {
  streams_started: 0,
  streams_completed: 0,
  streams_failed: 0,
  byte_caps: 0,
  idle_timeouts: 0,
  upstream_errors: 0,
  client_aborts: 0,
  bytes_egressed: 0,
}

let activeStreams = 0

export function recordEgress(event) {
  if (Object.hasOwn(counters, event)) counters[event] += 1
}

export function addEgressBytes(bytes = 0) {
  if (Number.isFinite(bytes) && bytes > 0) counters.bytes_egressed += bytes
}

export function beginEgressStream() {
  activeStreams += 1
  return activeStreams
}

export function endEgressStream() {
  activeStreams = Math.max(0, activeStreams - 1)
  return activeStreams
}

export function getActiveEgressStreams() {
  return activeStreams
}

export function getEgressSnapshot() {
  return { ...counters, active_streams: activeStreams }
}

/** Test helper: keeps counters isolated between test cases. */
export function resetEgressMetrics() {
  for (const key of Object.keys(counters)) counters[key] = 0
  activeStreams = 0
}
