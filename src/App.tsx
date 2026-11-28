import { lazy, Suspense, useEffect, useMemo, useRef, useState, useCallback, startTransition } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import FilterPanel from './components/FilterPanel'
import MapSection from './components/MapSection'
import PlayerSection from './components/PlayerSection'
import StationList from './components/StationList'
import { useAudio } from './hooks/useAudio'
import { useBluetooth } from './hooks/useBluetooth'
import { useCast } from './hooks/useCast'
import { useFavorites } from './hooks/useFavorites'
import { useGeolocation } from './hooks/useGeolocation'
import { useOfflineStations } from './hooks/useOfflineStations'
import { useRecentlyPlayed } from './hooks/useRecentlyPlayed'
import { useSleepTimer } from './hooks/useSleepTimer'
import { useStations } from './hooks/useStations'
import { useToast } from './hooks/useToast'
import { useI18n } from './lib/useI18n'
import { distanceInKm, findFallbackStation, isFallbackStation, sanitizeStation } from './utils/stationUtils'
import type { NearbyStation, Station } from './types/station'
import './App.css'

const AdminSubmissions = lazy(() => import('./components/AdminSubmissions'))
const SubmitStation = lazy(() => import('./components/SubmitStation'))

const INITIAL_SEARCH = ''

function readStoredFilters() {
  if (typeof window === 'undefined') return { country: 'all', language: 'all', tag: 'all' }
  const stored = window.localStorage.getItem('radio-filters')
  if (!stored) return { country: 'all', language: 'all', tag: 'all' }
  try {
    const parsed = JSON.parse(stored) as { country?: string; language?: string; tag?: string }
    return { country: parsed.country ?? 'all', language: parsed.language ?? 'all', tag: parsed.tag ?? 'all' }
  } catch {
    return { country: 'all', language: 'all', tag: 'all' }
  }
}

function App() {
  const { locale, setLocale, t } = useI18n()
  const [query, setQuery] = useState(() => {
    if (typeof window === 'undefined') return INITIAL_SEARCH
    return window.localStorage.getItem('radio-search') ?? INITIAL_SEARCH
  })
  const [selectedStation, setSelectedStation] = useState<Station | null>(null)
  const [selectedFlyKey, setSelectedFlyKey] = useState(0)
  const [locationFlyKey, setLocationFlyKey] = useState(0)
  const [{ country: countryFilter, language: languageFilter, tag: tagFilter }, setFilters] = useState(readStoredFilters)
  const [showAdmin, setShowAdmin] = useState(false)
  const [showSubmit, setShowSubmit] = useState(false)
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    if (typeof window === 'undefined') return 'dark'
    const stored = window.localStorage.getItem('radio-theme')
    if (stored === 'light' || stored === 'dark') return stored
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
  })
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null)
  const [fallbackMessage, setFallbackMessage] = useState<string | null>(null)

  const searchDebounceTimerRef = useRef<number | null>(null)
  const importInputRef = useRef<HTMLInputElement | null>(null)
  const lastFailedStationRef = useRef<{ uuid: string; name: string } | null>(null)
  const playStationRef = useRef<(station: Station) => void>(() => {})
  const hasAutoSelectedRef = useRef(false)
  const pendingAutoPlayRef = useRef<string | null>(null)

  const { toast, showToast, dismissToast } = useToast()
  const { stations, mapStations, isLoading, error, lastLoadedTerm, listableStations, countryOptions, languageOptions, tagOptions, loadStations, urlStationIdRef } = useStations()
  const { favoritesById, favoriteIdSet, favoriteStations, toggleFavorite, importFavorites, updateFavoritesFromStations } = useFavorites()
  const { userLocation, isLocating, locationError, locateUser } = useGeolocation()
  const { bluetoothDeviceName, bluetoothError, isBluetoothConnecting, connectBluetoothDevice } = useBluetooth()
  const { isCastAvailable, isCasting, castDeviceName, castError, isCastLoading, isAudioPlaying, setIsAudioPlaying, connectGoogleHome, castToStation, refreshCastSession, setCastVolume, castPause, castPlay } = useCast(selectedStation)
  const isCastActive = Boolean(castDeviceName)
  const { offlineUntilById, activeOfflineCount, offlineStations, markStationOffline, markStationHealthy, resetOfflineStations } = useOfflineStations(stations, favoritesById)
  // The sleep timer must stop Cast as well as local audio: Cast keeps playing
  // on the TV even after the browser's <audio> element has been paused.
  const handleSleepTimerExpire = useCallback(() => {
    setIsAudioPlaying(false)
    if (isCastActive) castPause()
  }, [castPause, isCastActive, setIsAudioPlaying])
  const { sleepEndsAt, activateSleepTimer } = useSleepTimer(handleSleepTimerExpire)
  const { recentlyPlayed, addToRecentlyPlayed } = useRecentlyPlayed()

  // -- Derived state --------------------------------------------------------

  const dataStatus = useMemo<'live' | 'fallback'>(
    () => (stations.some(isFallbackStation) ? 'fallback' : 'live'),
    [stations],
  )

  const healthyStations = useMemo(
    () => listableStations.filter((station) => !offlineUntilById[station.stationuuid]),
    [offlineUntilById, listableStations],
  )

  const matchesActiveFilters = useCallback(
    (station: Station) => {
      if (countryFilter !== 'all' && station.country !== countryFilter) return false
      const langs = station.language.split(',').map((p) => p.trim()).filter(Boolean)
      if (languageFilter !== 'all' && !langs.includes(languageFilter)) return false
      if (tagFilter !== 'all' && !station.tags.toLowerCase().includes(tagFilter)) return false
      return true
    },
    [countryFilter, languageFilter, tagFilter],
  )

  const filteredStations = useMemo(
    () => healthyStations.filter(matchesActiveFilters),
    [healthyStations, matchesActiveFilters],
  )

  const filteredRecentlyPlayed = useMemo(
    () => recentlyPlayed.filter(matchesActiveFilters),
    [matchesActiveFilters, recentlyPlayed],
  )

  // The map follows the same country/language/tag/search state as the list.
  const filteredMapStations = useMemo(() => {
    const term = lastLoadedTerm.trim().toLowerCase()

    return mapStations.filter((station) => {
      if (offlineUntilById[station.stationuuid]) return false
      if (!matchesActiveFilters(station)) return false
      if (!term) return true

      return [station.name, station.country, station.state, station.language, station.tags]
        .some((value) => value.toLowerCase().includes(term))
    })
  }, [lastLoadedTerm, mapStations, matchesActiveFilters, offlineUntilById])

  const nearbyStations = useMemo<NearbyStation[]>(() => {
    if (!userLocation) return []
    return filteredStations
      .map((s) => {
        if (s.geo_lat === null || s.geo_long === null) return null
        return { ...s, distanceKm: distanceInKm(userLocation.lat, userLocation.lng, s.geo_lat, s.geo_long) }
      })
      .filter((s): s is NearbyStation => s !== null)
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, 10)
  }, [filteredStations, userLocation])

  // -- Callbacks ------------------------------------------------------------

  const onFallbackExhausted = useCallback(() => {
    setFallbackMessage(t('error.noFallback'))
  }, [t])

  const onStationOffline = useCallback(
    (station: Station) => {
      const shouldToast = markStationOffline(station)
      lastFailedStationRef.current = { uuid: station.stationuuid, name: station.name }
      setRecoveryMessage(null)
      if (shouldToast) showToast(`${station.name} ${t('error.offline')}`, 'error')

      const fallback = findFallbackStation(station, filteredStations)
      if (fallback) {
        setFallbackMessage(null)
        showToast(`${t('error.fallback')} ${fallback.name}`, 'info')
        setSelectedStation(fallback)
        setSelectedFlyKey((k) => k + 1)
        addToRecentlyPlayed(fallback)
        playStationRef.current(fallback)
      } else {
        onFallbackExhausted()
      }
      return shouldToast
    },
    [addToRecentlyPlayed, filteredStations, markStationOffline, onFallbackExhausted, showToast, t],
  )

  const onFallbackTriggered = useCallback(
    (from: Station, to: Station) => {
      setFallbackMessage(null)
      showToast(t('error.fallbackSwitch', { from: from.name, to: to.name }), 'info')
    },
    [showToast, t],
  )

  const { audioRef, volume, setVolume: setLocalVolume, isBuffering, autoPlayBlocked, playStation, activeRequestRef, onAudioPlaying, onAudioPauseLike, onAudioError, onAudioWaiting, onAudioCanPlayThrough, ensureAudioContext } = useAudio(selectedStation, {
    onStationOffline,
    onFallbackExhausted,
    onFallbackTriggered,
    filteredStations,
    isCastActive,
    setIsAudioPlaying,
  })

  // Local audio and Cast share one playback state; only the active sink is started.
  const startPlayback = useCallback(
    (station: Station) => {
      if (isCastActive) {
        audioRef.current?.pause()
        void castToStation(station)
        return
      }
      playStation(station)
    },
    [audioRef, castToStation, isCastActive, playStation],
  )

  const setVolume = useCallback((v: number) => {
    setLocalVolume(v)
    setCastVolume(v)
  }, [setLocalVolume, setCastVolume])

  useEffect(() => { playStationRef.current = startPlayback }, [startPlayback])

  const onAudioCanPlay = useCallback(() => {
    // Media events come from one shared <audio> element. A late `canplay` from
    // the previous source must not clear the offline mark of the station we
    // just failed over from; use the station of the current play request.
    const station = activeRequestRef.current?.station ?? selectedStation
    if (!station) return
    markStationHealthy(station)
    const failed = lastFailedStationRef.current
    if (failed && failed.uuid === station.stationuuid) {
      const msg = `${t('error.recovery')} ${failed.name}.`
      setRecoveryMessage(msg)
      showToast(msg, 'success')
      lastFailedStationRef.current = null
    }
  }, [activeRequestRef, markStationHealthy, selectedStation, showToast, t])

  const onSelectStation = useCallback(
    (station: Station) => {
      const isDifferentStation = selectedStation?.stationuuid !== station.stationuuid
      const hasCoordinates = station.geo_lat !== null && station.geo_long !== null

      setSelectedStation(station)
      if (hasCoordinates) {
        setSelectedFlyKey((k) => k + 1)
      } else if (isDifferentStation) {
        setFallbackMessage(null)
        showToast(t('error.noLocation', { name: station.name }), 'info')
      }

      const wasFailed = lastFailedStationRef.current?.uuid === station.stationuuid
      lastFailedStationRef.current = null
      if (wasFailed) {
        const msg = `${t('error.recovery')} ${station.name}.`
        setRecoveryMessage(msg)
        showToast(msg, 'success')
      } else {
        setRecoveryMessage(null)
      }

      addToRecentlyPlayed(station)
      startPlayback(station)
    },
    [addToRecentlyPlayed, selectedStation, showToast, startPlayback, t],
  )

  const onSearch = useCallback(
    (event: FormEvent) => {
      event.preventDefault()
      if (searchDebounceTimerRef.current !== null) window.clearTimeout(searchDebounceTimerRef.current)
      void loadStations(query.trim())
    },
    [query, loadStations],
  )

  const onQueryChange = useCallback(
    (nextValue: string) => {
      setQuery(nextValue)
      if (searchDebounceTimerRef.current !== null) window.clearTimeout(searchDebounceTimerRef.current)
      searchDebounceTimerRef.current = window.setTimeout(() => void loadStations(nextValue.trim()), 450)
    },
    [loadStations],
  )

  const resetFilters = useCallback(() => {
    setFilters({ country: 'all', language: 'all', tag: 'all' })
  }, [])

  const clearSearch = useCallback(() => {
    setQuery(INITIAL_SEARCH)
    void loadStations(INITIAL_SEARCH)
  }, [loadStations])

  const restoreOfflineStation = useCallback(
    (stationId: string) => {
      const station =
        stations.find((s) => s.stationuuid === stationId) ??
        Object.values(favoritesById).find((s) => s.stationuuid === stationId)
      if (!station) return
      markStationHealthy(station)
      const wasFailed = lastFailedStationRef.current?.uuid === station.stationuuid
      if (wasFailed) {
        const msg = `${t('error.recovery')} ${station.name}.`
        setRecoveryMessage(msg)
        showToast(msg, 'success')
        lastFailedStationRef.current = null
      }
      setSelectedStation(station)
      setSelectedFlyKey((k) => k + 1)
      startPlayback(station)
    },
    [favoritesById, markStationHealthy, showToast, startPlayback, stations, t],
  )

  const exportFavorites = useCallback(() => {
    const items = Object.values(favoritesById)
    if (items.length === 0) { showToast(t('player.noFavorites'), 'info'); return }
    const blob = new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'radio-favorieten.json'
    anchor.click()
    URL.revokeObjectURL(url)
    showToast(t('player.exportSuccess', { count: String(items.length) }), 'success')
  }, [favoritesById, showToast, t])

  const triggerImport = useCallback(() => { importInputRef.current?.click() }, [])

  const onImportFavorites = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file) return
      try {
        const parsed = JSON.parse(await file.text()) as unknown
        if (!Array.isArray(parsed)) throw new Error(t('player.importFormatError'))
        const imported = parsed.map((item) => sanitizeStation(item)).filter((s): s is Station => Boolean(s))
        importFavorites(imported)
    showToast(t('player.importSuccess', { count: String(imported.length) }), 'success')
      } catch {
        showToast(t('player.importError'), 'error')
      }
    },
    [importFavorites, showToast, t],
  )

  const handleSleepTimer = useCallback(
    (minutes: number) => {
      activateSleepTimer(minutes, audioRef, showToast, t('player.sleepTimerPaused'))
    },
    [activateSleepTimer, audioRef, showToast, t],
  )

  const retryPlayback = useCallback(() => {
    if (!selectedStation) return
    startPlayback(selectedStation)
  }, [selectedStation, startPlayback])

  const retryLoad = useCallback(() => {
    void loadStations(query.trim())
  }, [loadStations, query])

  // Each explicit "Mijn locatie" click gets its own fly-to request; a repeated
  // fix at the same coordinates should still recenter the map.
  const locateUserWithFly = useCallback(() => {
    setLocationFlyKey((key) => key + 1)
    locateUser()
  }, [locateUser])

  const toggleTheme = useCallback(() => setTheme((value) => (value === 'dark' ? 'light' : 'dark')), [])
  const openSubmit = useCallback(() => setShowSubmit(true), [])
  const toggleAdmin = useCallback(() => setShowAdmin((value) => !value), [])
  const connectBluetooth = useCallback(() => { void connectBluetoothDevice() }, [connectBluetoothDevice])
  const connectGoogleHomeWithToast = useCallback(() => { void connectGoogleHome(showToast) }, [connectGoogleHome, showToast])
  const refreshCastSessionWithToast = useCallback(() => { refreshCastSession(showToast) }, [refreshCastSession, showToast])
  const handleFilterChange = useCallback(
    (patch: { country?: string; language?: string; tag?: string }) => {
      setFilters((current) => ({ ...current, ...patch }))
    },
    [],
  )

  // -- Effects --------------------------------------------------------------

  useEffect(() => { window.localStorage.setItem('radio-theme', theme) }, [theme])
  useEffect(() => { window.localStorage.setItem('radio-search', query) }, [query])
  useEffect(() => {
    window.localStorage.setItem('radio-filters', JSON.stringify({ country: countryFilter, language: languageFilter, tag: tagFilter }))
  }, [countryFilter, languageFilter, tagFilter])

  const updateFavoritesRef = useRef(updateFavoritesFromStations)
  useEffect(() => { updateFavoritesRef.current = updateFavoritesFromStations }, [updateFavoritesFromStations])
  useEffect(() => { updateFavoritesRef.current(stations) }, [stations])

  useEffect(() => {
    if (hasAutoSelectedRef.current || stations.length === 0) return

    // Deep links (?station=<uuid>) win over the default first station.
    const requestedId = urlStationIdRef.current
    urlStationIdRef.current = null
    const initial = (requestedId ? stations.find((station) => station.stationuuid === requestedId) : null) ?? stations[0]
    if (!initial) return

    hasAutoSelectedRef.current = true
    // Initial auto-selection: startTransition moves setState out of the synchronous effect body.
    // Playback starts in the effect below, after the <audio> element has been committed.
    startTransition(() => {
      setSelectedStation(initial)
      setSelectedFlyKey((k) => k + 1)
      addToRecentlyPlayed(initial)
    })
    if (!isFallbackStation(initial)) {
      pendingAutoPlayRef.current = initial.stationuuid
    }
  }, [addToRecentlyPlayed, stations, urlStationIdRef])

  useEffect(() => {
    if (!selectedStation || pendingAutoPlayRef.current !== selectedStation.stationuuid) return
    if (!audioRef.current && !isCastActive) return
    pendingAutoPlayRef.current = null
    startPlayback(selectedStation)
  }, [audioRef, error, isCastActive, selectedStation, startPlayback])

  // Deep links can also change while the app is open (back/forward buttons).
  useEffect(() => {
    const onPopState = () => {
      const requestedId = new URLSearchParams(window.location.search).get('station')
      if (!requestedId) return
      const station = stations.find((item) => item.stationuuid === requestedId)
      if (!station || station.stationuuid === activeRequestRef.current?.station.stationuuid) return
      onSelectStation(station)
    }

    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [activeRequestRef, onSelectStation, stations])

  const effectiveFallbackMessage = fallbackMessage ?? (dataStatus === 'fallback' ? t('status.fallbackData') : null)

  useEffect(() => {
    return () => {
      if (searchDebounceTimerRef.current !== null) window.clearTimeout(searchDebounceTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const audio = audioRef.current
    return () => {
      if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load() }
    }
  }, [audioRef])

  useEffect(() => {
    if (navigator.geolocation) locateUser()
  }, [locateUser])

  // -- Render ---------------------------------------------------------------

  return (
    <main className="app-shell" data-theme={theme}>
      <a href="#station-list" className="skip-link">
        {t('skipToContent')}
      </a>

      <header className="app-header" role="banner">
        <FilterPanel
          query={query}
          isLoading={isLoading}
          theme={theme}
          countryFilter={countryFilter}
          languageFilter={languageFilter}
          tagFilter={tagFilter}
          countryOptions={countryOptions}
          languageOptions={languageOptions}
          tagOptions={tagOptions}
          isLocating={isLocating}
          isBluetoothConnecting={isBluetoothConnecting}
          isCasting={isCasting}
          isCastLoading={isCastLoading}
          isCastAvailable={isCastAvailable}
          castError={castError}
          castDeviceName={castDeviceName}
          locationError={locationError}
          userLocation={userLocation}
          bluetoothDeviceName={bluetoothDeviceName}
          bluetoothError={bluetoothError}
          activeOfflineCount={activeOfflineCount}
          dataStatus={dataStatus}
          showAdmin={showAdmin}
          onSearch={onSearch}
          onQueryChange={onQueryChange}
          onClearSearch={clearSearch}
          onResetFilters={resetFilters}
          onResetOfflineStations={resetOfflineStations}
          onLocateUser={locateUserWithFly}
          onConnectBluetooth={connectBluetooth}
          onConnectGoogleHome={connectGoogleHomeWithToast}
          onRefreshCastSession={refreshCastSessionWithToast}
          onShowSubmit={openSubmit}
          onToggleAdmin={toggleAdmin}
          onToggleTheme={toggleTheme}
          onFilterChange={handleFilterChange}
          locale={locale}
          onLocaleChange={setLocale}
        />
      </header>

      <section className="content-grid" role="main" aria-label={t('app.mapAndStations')}>
        <div className="map-wrap">
          <MapSection
            mapStations={filteredMapStations}
            selectedStation={selectedStation}
            selectedFlyKey={selectedFlyKey}
            locationFlyKey={locationFlyKey}
            userLocation={userLocation}
            onStationClick={onSelectStation}
          />
        </div>

        <aside className="panel">
          <PlayerSection
            selectedStation={selectedStation}
            audioRef={audioRef}
            isAudioPlaying={isAudioPlaying}
            isCastActive={isCastActive}
            isBuffering={isBuffering}
            autoPlayBlocked={autoPlayBlocked}
            volume={volume}
            onVolumeChange={setVolume}
            sleepEndsAt={sleepEndsAt}
            favoriteIdSet={favoriteIdSet}
            filteredRecentlyPlayed={filteredRecentlyPlayed}
            fallbackMessage={effectiveFallbackMessage}
            recoveryMessage={recoveryMessage}
            error={error}
            onRetryLoad={retryLoad}
            toast={toast}
            importInputRef={importInputRef}
            onToggleFavorite={toggleFavorite}
            onSelectStation={onSelectStation}
            onCanPlay={onAudioCanPlay}
            onPlaying={onAudioPlaying}
            onWaiting={onAudioWaiting}
            onCanPlayThrough={onAudioCanPlayThrough}
            onPause={onAudioPauseLike}
            onError={onAudioError}
            onEnsureAudioContext={ensureAudioContext}
            onRetryPlayback={retryPlayback}
            onCastPause={castPause}
            onCastPlay={castPlay}
            onSleepTimer={handleSleepTimer}
            onDismissToast={dismissToast}
            onExportFavorites={exportFavorites}
            onTriggerImport={triggerImport}
            onImportFavorites={onImportFavorites}
          />
          <StationList
            isLoading={isLoading}
            filteredStations={filteredStations}
            offlineStations={offlineStations}
            favoriteStations={favoriteStations}
            nearbyStations={nearbyStations}
            selectedStation={selectedStation}
            favoriteIdSet={favoriteIdSet}
            query={query}
            onSelectStation={onSelectStation}
            onToggleFavorite={toggleFavorite}
            onRestoreOfflineStation={restoreOfflineStation}
            onResetFilters={resetFilters}
            onClearSearch={clearSearch}
          />
        </aside>
      </section>

      {showSubmit && (
        <Suspense fallback={<div className="submit-overlay"><div className="submit-panel">{t('search.loading')}</div></div>}>
          <SubmitStation onClose={() => setShowSubmit(false)} />
        </Suspense>
      )}
      {showAdmin && (
        <Suspense fallback={<div className="submit-overlay"><div className="submit-panel">{t('search.loading')}</div></div>}>
          <AdminSubmissions onClose={() => setShowAdmin(false)} />
        </Suspense>
      )}
    </main>
  )
}

export default App
