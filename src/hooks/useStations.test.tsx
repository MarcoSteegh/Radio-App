import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useStations } from './useStations'
import { fetchGeoStations, fetchStations, probeApiHealth } from '../lib/apiClient'
import type { Station } from '../types/station'

vi.mock('../lib/apiClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/apiClient')>()
  return {
    ...actual,
    probeApiHealth: vi.fn(),
    fetchStations: vi.fn(),
    fetchGeoStations: vi.fn(),
  }
})

const station: Station = {
  stationuuid: 's1',
  name: 'Jazz NL',
  country: 'Netherlands',
  state: '',
  favicon: '',
  url_resolved: 'https://stream.example/1',
  language: 'dutch',
  tags: 'jazz',
  votes: 1,
  clickcount: 1,
  lastcheckok: 1,
  geo_lat: 52.37,
  geo_long: 4.9,
}

describe('useStations', () => {
  beforeEach(() => {
    vi.mocked(probeApiHealth).mockResolvedValue(true)
    vi.mocked(fetchStations).mockResolvedValue([station])
    vi.mocked(fetchGeoStations).mockResolvedValue([])
  })

  it('does not re-run the initial load when the station count changes', async () => {
    const { result } = renderHook(() => useStations())

    await waitFor(() => {
      expect(result.current.stations).toHaveLength(1)
    })
    // The old implementation keyed loadStations on stations.length, so the startup
    // effect fired a second worldwide load as soon as the first batch arrived.
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(fetchStations).toHaveBeenCalledTimes(3)
  })
})
