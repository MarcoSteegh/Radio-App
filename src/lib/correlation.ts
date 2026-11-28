// One anonymous id per browser tab. It is deliberately not tied to a user,
// account or IP: it only lets an analytics event, an error report and a Sentry
// event from the same session be correlated without collecting PII.
const CORRELATION_KEY = 'world-radio-explorer-correlation-id'
let inMemoryCorrelationId: string | null = null

function createCorrelationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function getCorrelationId(): string {
  try {
    const existing = sessionStorage.getItem(CORRELATION_KEY)
    if (existing) {
      return existing
    }

    const next = createCorrelationId()
    sessionStorage.setItem(CORRELATION_KEY, next)
    return next
  } catch {
    // Private mode / disabled storage: keep a stable id for this page only.
    inMemoryCorrelationId ??= createCorrelationId()
    return inMemoryCorrelationId
  }
}
