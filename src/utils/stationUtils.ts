import type { Station } from '../types/station'
import { stationSchema } from '../../shared/contracts.js'

// Coercion and defaults live in the shared zod contract; this helper is just
// the "parse or ignore" boundary used by localStorage and third-party data.
export function sanitizeStation(value: unknown): Station | null {
  const result = stationSchema.safeParse(value)
  return result.success ? result.data : null
}

export function isFallbackStation(station: Station): boolean {
  return station.isFallback === true || station.stationuuid.startsWith('fallback-')
}

export function dedupeStationsByUuid(stations: Station[]): Station[] {
  return Array.from(new Map(stations.map((station) => [station.stationuuid, station])).values())
}

export function parseStoredFavorites(storageKey: string): Record<string, Station> {
  try {
    const stored = localStorage.getItem(storageKey)
    if (!stored) {
      return {}
    }

    const parsed = JSON.parse(stored) as unknown
    const stations: Station[] = []

    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const sanitized = sanitizeStation(item)
        if (sanitized) {
          stations.push(sanitized)
        }
      }
    } else if (parsed && typeof parsed === 'object') {
      for (const item of Object.values(parsed)) {
        const sanitized = sanitizeStation(item)
        if (sanitized) {
          stations.push(sanitized)
        }
      }
    }

    return stations.reduce<Record<string, Station>>((accumulator, station) => {
      accumulator[station.stationuuid] = station
      return accumulator
    }, {})
  } catch {
    return {}
  }
}

export function formatOptions(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean))).sort((a, b) =>
    a.localeCompare(b),
  )
}

export function findFallbackStation(failed: Station, candidates: Station[]): Station | null {
  const available = candidates.filter((s) => s.stationuuid !== failed.stationuuid)
  if (available.length === 0) return null

  const failedTags = new Set(failed.tags.toLowerCase().split(',').map((t) => t.trim()).filter(Boolean))
  const failedLat = failed.geo_lat
  const failedLong = failed.geo_long
  const hasGeo = failedLat != null && failedLong != null
  let bestScore = -Infinity
  let best: Station | undefined

  for (const candidate of available) {
    let score = 0

    if (failedTags.size > 0) {
      for (const tag of candidate.tags.toLowerCase().split(',').map((t) => t.trim()).filter(Boolean)) {
        if (failedTags.has(tag)) score += 1
      }
    }

    if (candidate.country === failed.country) {
      score += 3
    }

    if (hasGeo && candidate.geo_lat != null && candidate.geo_long != null) {
      const dist = distanceInKm(failedLat, failedLong, candidate.geo_lat, candidate.geo_long)
      score -= dist / 500
    }

    if (best === undefined || score > bestScore) { bestScore = score; best = candidate }
  }

  return best ?? null
}

export function distanceInKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (value: number) => (value * Math.PI) / 180
  const earthRadiusKm = 6371
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2)

  return earthRadiusKm * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)))
}

export function formatCountdown(msRemaining: number): string {
  const totalSeconds = Math.max(0, Math.ceil(msRemaining / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${seconds.toString().padStart(2, '0')}s`
}

export function getCountdownTone(msRemaining: number):
  | 'countdown-soon'
  | 'countdown-mid'
  | 'countdown-late' {
  if (msRemaining <= 60_000) {
    return 'countdown-soon'
  }

  if (msRemaining <= 180_000) {
    return 'countdown-mid'
  }

  return 'countdown-late'
}
