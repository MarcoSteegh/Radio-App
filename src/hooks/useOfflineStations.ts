import { useState, useEffect, useCallback, useMemo } from 'react'
import type { Station } from '../types/station'

const STATION_RECHECK_MS = 5 * 60 * 1000

export type OfflineEntry = {
  station: Station
  offlineUntil: number
}

export function useOfflineStations(stations: Station[], favoritesById: Record<string, Station> = {}) {
  // State contains only active offline markers; expiry removes entries.
  const [offlineUntilById, setOfflineUntilById] = useState<Record<string, number>>({})

  // One timeout for the next expiry instead of a global 1 Hz rerender.
  useEffect(() => {
    const now = Date.now()
    let nextExpiry = Number.POSITIVE_INFINITY

    for (const offlineUntil of Object.values(offlineUntilById)) {
      if (offlineUntil > now) {
        nextExpiry = Math.min(nextExpiry, offlineUntil)
      }
    }

    if (!Number.isFinite(nextExpiry)) return

    const timerId = window.setTimeout(() => {
      setOfflineUntilById((previous) => {
        const expiredAt = Date.now()
        let changed = false
        const updated: Record<string, number> = {}

        for (const [stationId, offlineUntil] of Object.entries(previous)) {
          if (offlineUntil > expiredAt) {
            updated[stationId] = offlineUntil
          } else {
            changed = true
          }
        }

        return changed ? updated : previous
      })
    }, Math.max(0, nextExpiry - now) + 1)

    return () => window.clearTimeout(timerId)
  }, [offlineUntilById])

  const markStationOffline = useCallback((station: Station) => {
    const shouldShowToast = !offlineUntilById[station.stationuuid]

    setOfflineUntilById((previous) => {
      if (previous[station.stationuuid]) {
        return previous
      }

      return {
        ...previous,
        [station.stationuuid]: Date.now() + STATION_RECHECK_MS,
      }
    })

    return shouldShowToast
  }, [offlineUntilById])

  const markStationHealthy = useCallback((station: Station) => {
    setOfflineUntilById((previous) => {
      if (!previous[station.stationuuid]) {
        return previous
      }

      const updated = { ...previous }
      delete updated[station.stationuuid]
      return updated
    })
  }, [])

  const resetOfflineStations = useCallback(() => {
    setOfflineUntilById({})
  }, [])

  const activeOfflineCount = useMemo(
    () => Object.keys(offlineUntilById).length,
    [offlineUntilById],
  )

  const offlineStations = useMemo<OfflineEntry[]>(() => {
    const stationsById = new Map<string, Station>()

    for (const station of stations) {
      stationsById.set(station.stationuuid, station)
    }

    for (const station of Object.values(favoritesById)) {
      if (!stationsById.has(station.stationuuid)) {
        stationsById.set(station.stationuuid, station)
      }
    }

    return Object.entries(offlineUntilById)
      .map(([stationId, offlineUntil]) => {
        const station = stationsById.get(stationId)
        if (!station) return null
        return { station, offlineUntil }
      })
      .filter((item): item is OfflineEntry => Boolean(item))
      .sort((a, b) => a.offlineUntil - b.offlineUntil)
  }, [offlineUntilById, stations, favoritesById])

  return {
    offlineUntilById,
    activeOfflineCount,
    offlineStations,
    markStationOffline,
    markStationHealthy,
    resetOfflineStations,
  }
}
