import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useOfflineStations } from './useOfflineStations'
import type { Station } from '../types/station'

const station: Station = {
  stationuuid: 's1',
  name: 'Jazz NL',
  country: 'Netherlands',
  state: '',
  favicon: '',
  url_resolved: 'https://stream.example/jazz',
  language: 'dutch',
  tags: 'jazz',
  votes: 1,
  clickcount: 1,
  lastcheckok: 1,
  geo_lat: null,
  geo_long: null,
}

describe('useOfflineStations', () => {
  it('uses one expiry-driven timer instead of a 1 Hz rerender', () => {
    vi.useFakeTimers()

    try {
      let renderCount = 0
      const { result } = renderHook(() => {
        renderCount += 1
        return useOfflineStations([station])
      })

      act(() => { result.current.markStationOffline(station) })
      const renderCountAfterMark = renderCount

      act(() => { vi.advanceTimersByTime(1000) })
      expect(renderCount).toBe(renderCountAfterMark)
      expect(result.current.activeOfflineCount).toBe(1)

      act(() => { vi.advanceTimersByTime(5 * 60 * 1000 + 10) })
      expect(result.current.activeOfflineCount).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
