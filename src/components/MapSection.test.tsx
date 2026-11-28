import type { ReactNode } from 'react'
import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MapSection from './MapSection'
import type { Station } from '../types/station'

type MockMarker = {
  on: ReturnType<typeof vi.fn>
  bindPopup: ReturnType<typeof vi.fn>
  bindTooltip: ReturnType<typeof vi.fn>
  setPopupContent: ReturnType<typeof vi.fn>
  setTooltipContent: ReturnType<typeof vi.fn>
  getLatLng: ReturnType<typeof vi.fn>
  setLatLng: ReturnType<typeof vi.fn>
}

type LatLng = { lat: number; lng: number; equals: (other: LatLng) => boolean }

const mocks = vi.hoisted(() => {
  const cluster = {
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    on: vi.fn(),
  }
  const map = {
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    flyTo: vi.fn(),
  }
  const markers: MockMarker[] = []

  const toLatLng = (position: [number, number] | LatLng): LatLng => {
    const lat = Array.isArray(position) ? position[0] : position.lat
    const lng = Array.isArray(position) ? position[1] : position.lng
    return {
      lat,
      lng,
      equals: (other: LatLng) => other.lat === lat && other.lng === lng,
    }
  }

  const markerClusterGroup = vi.fn(() => cluster)
  const marker = vi.fn((position: [number, number]) => {
    let current = toLatLng(position)

    const result: MockMarker = {
      on: vi.fn(),
      bindPopup: vi.fn(),
      bindTooltip: vi.fn(),
      setPopupContent: vi.fn(),
      setTooltipContent: vi.fn(),
      getLatLng: vi.fn(() => current),
      setLatLng: vi.fn((next: LatLng) => { current = toLatLng(next) }),
    }

    markers.push(result)
    return result
  })
  const latLng = (lat: number, lng: number) => toLatLng([lat, lng])

  return { cluster, map, markers, markerClusterGroup, marker, latLng }
})

vi.mock('leaflet', () => ({
  default: {
    markerClusterGroup: mocks.markerClusterGroup,
    marker: mocks.marker,
    latLng: mocks.latLng,
    divIcon: () => ({}),
    point: (x: number, y: number) => ({ x, y }),
  },
}))

vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TileLayer: () => null,
  CircleMarker: () => null,
  useMap: () => mocks.map,
}))

vi.mock('./FlyToStation', () => ({ default: () => null }))
vi.mock('leaflet.markercluster', () => ({}))
vi.mock('leaflet/dist/leaflet.css', () => ({}))
vi.mock('leaflet.markercluster/dist/MarkerCluster.css', () => ({}))
vi.mock('leaflet.markercluster/dist/MarkerCluster.Default.css', () => ({}))

function makeStation(uuid: string, lat: number, lng: number): Station {
  return {
    stationuuid: uuid,
    name: `Station ${uuid}`,
    country: 'Netherlands',
    state: '',
    favicon: '',
    url_resolved: `https://stream.example/${uuid}`,
    language: 'dutch',
    tags: 'jazz',
    votes: 1,
    clickcount: 1,
    lastcheckok: 1,
    geo_lat: lat,
    geo_long: lng,
  }
}

function renderMap(stations: Station[]) {
  return render(
    <MapSection
      mapStations={stations}
      selectedStation={null}
      selectedFlyKey={0}
      locationFlyKey={0}
      userLocation={null}
      onStationClick={vi.fn()}
    />,
  )
}

describe('MapSection cluster lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.markers.length = 0
  })

  it('reuses one cluster and reconciles markers by UUID across filter changes', () => {
    const first = makeStation('s1', 52.37, 4.9)
    const second = makeStation('s2', 50.85, 4.35)
    const { rerender, unmount } = renderMap([first, second])

    expect(mocks.markerClusterGroup).toHaveBeenCalledTimes(1)
    expect(mocks.map.addLayer).toHaveBeenCalledWith(mocks.cluster)
    expect(mocks.cluster.addLayer).toHaveBeenCalledTimes(2)

    const clusterCallsAfterMount = mocks.markerClusterGroup.mock.calls.length
    const mapAddCallsAfterMount = mocks.map.addLayer.mock.calls.length

    rerender(
      <MapSection
        mapStations={[second]}
        selectedStation={null}
        selectedFlyKey={0}
        locationFlyKey={0}
        userLocation={null}
        onStationClick={vi.fn()}
      />,
    )

    expect(mocks.markerClusterGroup).toHaveBeenCalledTimes(clusterCallsAfterMount)
    expect(mocks.map.addLayer).toHaveBeenCalledTimes(mapAddCallsAfterMount)
    expect(mocks.cluster.removeLayer).toHaveBeenCalledTimes(1)
    expect(mocks.cluster.addLayer).toHaveBeenCalledTimes(2)

    unmount()
    expect(mocks.map.removeLayer).toHaveBeenCalledWith(mocks.cluster)
  })

  it('recenters on every explicit locate request, even when coordinates are unchanged', () => {
    const location = { lat: 52.37, lng: 4.9 }
    const { rerender } = render(
      <MapSection
        mapStations={[]}
        selectedStation={null}
        selectedFlyKey={0}
        locationFlyKey={0}
        userLocation={location}
        onStationClick={vi.fn()}
      />,
    )

    expect(mocks.map.flyTo).toHaveBeenCalledWith([52.37, 4.9], 6, { duration: 1.5 })

    // A second "Mijn locatie" click produces a new request key.
    rerender(
      <MapSection
        mapStations={[]}
        selectedStation={null}
        selectedFlyKey={0}
        locationFlyKey={1}
        userLocation={location}
        onStationClick={vi.fn()}
      />,
    )

    expect(mocks.map.flyTo).toHaveBeenCalledTimes(2)
  })
})
