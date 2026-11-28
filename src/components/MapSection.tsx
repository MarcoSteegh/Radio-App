import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet.markercluster'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import 'leaflet.markercluster/dist/MarkerCluster.Default.css'
import { CircleMarker, MapContainer, TileLayer, useMap } from 'react-leaflet'
import FlyToStation from './FlyToStation'
import type { Station } from '../types/station'

const DEFAULT_CENTER: [number, number] = [24, 11]

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function FlyToUserLocation({
  location,
  requestKey,
}: {
  location: { lat: number; lng: number } | null
  requestKey: number
}) {
  const map = useMap()
  const flownKeyRef = useRef<number | null>(null)

  useEffect(() => {
    if (!location || flownKeyRef.current === requestKey) return
    flownKeyRef.current = requestKey
    map.flyTo([location.lat, location.lng], 6, { duration: 1.5 })
  }, [location, map, requestKey])

  return null
}

type PositionedStation = Station & { geo_lat: number; geo_long: number }

type MarkerEntry = {
  marker: L.Marker
  station: PositionedStation
}

function stationPopupContent(station: Station): string {
  const safeName = escapeHtml(station.name)
  const safeCountry = escapeHtml(station.country)
  const safeState = escapeHtml(station.state)
  return `<strong>${safeName}</strong><div>${safeCountry}${safeState ? `, ${safeState}` : ''}</div>`
}

function MarkerClusterLayer({
  stations,
  onStationClick,
}: {
  stations: Station[]
  onStationClick?: (station: Station) => void
}) {
  const map = useMap()
  const clusterRef = useRef<L.MarkerClusterGroup | null>(null)
  const markersRef = useRef<Map<string, MarkerEntry>>(new Map())
  const stationsByIdRef = useRef<Map<string, PositionedStation>>(new Map())
  const callbackRef = useRef(onStationClick)
  useEffect(() => { callbackRef.current = onStationClick })

  // The cluster belongs to the map instance, not to the station list.
  useEffect(() => {
    const clusterGroup = L.markerClusterGroup({
      chunkedLoading: true,
      maxClusterRadius: 50,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      iconCreateFunction: (cluster) => {
        const count = cluster.getChildCount()
        let sizeClass = 'cluster-sm'
        let size = 36
        if (count > 100) { sizeClass = 'cluster-lg'; size = 52 }
        else if (count > 20) { sizeClass = 'cluster-md'; size = 44 }
        return L.divIcon({
          html: `<div class="cluster-icon ${sizeClass}">${count}</div>`,
          className: '',
          iconSize: L.point(size, size),
        })
      },
    })
    map.addLayer(clusterGroup)
    clusterRef.current = clusterGroup
    const markers = markersRef.current
    const stationsById = stationsByIdRef.current

    return () => {
      map.removeLayer(clusterGroup)
      clusterRef.current = null
      markers.clear()
      stationsById.clear()
    }
  }, [map])

  // Reconcile markers by station UUID; never tear down the cluster on filter changes.
  useEffect(() => {
    const clusterGroup = clusterRef.current
    if (!clusterGroup) return

    const nextById = new Map<string, PositionedStation>()
    for (const station of stations) {
      const { geo_lat, geo_long } = station
      if (geo_lat === null || geo_long === null) continue
      nextById.set(station.stationuuid, { ...station, geo_lat, geo_long })
    }
    stationsByIdRef.current = nextById

    for (const [stationId, entry] of markersRef.current) {
      if (nextById.has(stationId)) continue
      clusterGroup.removeLayer(entry.marker)
      markersRef.current.delete(stationId)
    }

    for (const [stationId, station] of nextById) {
      const nextContent = stationPopupContent(station)
      const existing = markersRef.current.get(stationId)

      if (existing) {
        const latLng = L.latLng(station.geo_lat, station.geo_long)
        if (!existing.marker.getLatLng().equals(latLng)) {
          existing.marker.setLatLng(latLng)
        }
        existing.station = station
        existing.marker.setPopupContent(nextContent)
        existing.marker.setTooltipContent(nextContent)
        continue
      }

      const icon = L.divIcon({
        html: '<div class="station-dot"></div>',
        className: '',
        iconSize: L.point(10, 10),
      })
      const marker = L.marker([station.geo_lat, station.geo_long], { icon })
      marker.bindPopup(nextContent)
      marker.bindTooltip(nextContent, { direction: 'top', offset: L.point(0, -8) })
      marker.on('click', () => {
        const current = stationsByIdRef.current.get(stationId)
        if (current) callbackRef.current?.(current)
      })
      clusterGroup.addLayer(marker)
      markersRef.current.set(stationId, { marker, station })
    }
  }, [stations])

  return null
}

type MapSectionProps = {
  mapStations: Station[]
  selectedStation: Station | null
  selectedFlyKey: number
  locationFlyKey: number
  userLocation: { lat: number; lng: number } | null
  onStationClick: (station: Station) => void
}

export default function MapSection({ mapStations, selectedStation, selectedFlyKey, locationFlyKey, userLocation, onStationClick }: MapSectionProps) {
  return (
    <MapContainer
      center={DEFAULT_CENTER}
      zoom={2}
      minZoom={2}
      maxZoom={18}
      scrollWheelZoom
      className="map"
      worldCopyJump
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <MarkerClusterLayer stations={mapStations} onStationClick={onStationClick} />
      {selectedStation?.geo_lat != null && selectedStation?.geo_long != null && (
        <CircleMarker
          center={[selectedStation.geo_lat, selectedStation.geo_long]}
          radius={10}
          pathOptions={{ color: '#ffffff', fillColor: '#e74c3c', fillOpacity: 1, weight: 2 }}
        />
      )}
      <FlyToStation
        latitude={selectedStation?.geo_lat ?? null}
        longitude={selectedStation?.geo_long ?? null}
        requestKey={selectedFlyKey}
      />
      <FlyToUserLocation location={userLocation} requestKey={locationFlyKey} />
    </MapContainer>
  )
}
