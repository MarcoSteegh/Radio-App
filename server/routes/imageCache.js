// ─── Image proxy cache ───────────────────────────────────────────────────────
// TTL + LRU-style cache for proxied favicons. Process-local by default; the
// interface (`get`/`set`) matches the store pattern used by the rate limiter so
// a shared backend (e.g. Redis) can be swapped in for multi-instance deploys.

export function createImageCache({ ttlMs = 600000, maxItems = 500 } = {}) {
  const map = new Map()

  function evictExpired(now) {
    for (const [key, value] of map.entries()) {
      if (value.expiresAt <= now) {
        map.delete(key)
      }
    }
  }

  function enforceLimit() {
    if (map.size <= maxItems) return
    const entries = Array.from(map.entries()).sort(
      (a, b) => a[1].cachedAt - b[1].cachedAt,
    )
    while (map.size > maxItems && entries.length > 0) {
      const next = entries.shift()
      if (!next) break
      map.delete(next[0])
    }
  }

  return {
    type: 'memory',
    get(urlString, now) {
      evictExpired(now)
      const cached = map.get(urlString)
      if (cached && cached.expiresAt > now) return cached
      return undefined
    },
    set(urlString, value, now) {
      map.set(urlString, { ...value, cachedAt: now, expiresAt: now + ttlMs })
      enforceLimit()
    },
    get size() {
      return map.size
    },
  }
}
