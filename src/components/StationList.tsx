import { useRef, useState, useCallback, useEffect, memo } from 'react'
import { useVirtualizer, type ReactVirtualizer } from '@tanstack/react-virtual'
import StationRow from './StationRow'
import { useI18n } from '../lib/useI18n'
import type { NearbyStation, Station } from '../types/station'
import { ChevronDownIcon } from './Icons'

type OfflineEntry = { station: Station; offlineUntil: number }

type StationListProps = {
  isLoading: boolean
  filteredStations: Station[]
  offlineStations: OfflineEntry[]
  favoriteStations: Station[]
  nearbyStations: NearbyStation[]
  selectedStation: null | { stationuuid: string }
  favoriteIdSet: Set<string>
  query: string
  onSelectStation: (station: Station) => void
  onToggleFavorite: (station: Station) => void
  onRestoreOfflineStation: (id: string) => void
  onResetFilters: () => void
  onClearSearch: () => void
}

const FAVORITES_VIRTUAL_THRESHOLD = 30

/**
 * Collapsible list section header. Secondary sections (offline, favorites,
 * nearby) collapse by default so the top-results list stays the visual entry
 * point; the count stays readable in the collapsed state.
 */
function SectionHeading({
  id,
  title,
  count,
  isCollapsed,
  onToggle,
}: {
  id: string
  title: string
  count: number
  isCollapsed: boolean
  onToggle: () => void
}) {
  const { t } = useI18n()
  const label = t(isCollapsed ? 'list.show' : 'list.hide', { name: title })
  return (
    <button
      type="button"
      className="section-heading"
      aria-expanded={!isCollapsed}
      aria-controls={id}
      onClick={onToggle}
    >
      <span className="section-heading-title">
        {title} ({count})
      </span>
      <ChevronDownIcon size={14} className={isCollapsed ? 'chevron collapsed' : 'chevron'} />
      <span className="sr-only">{label}</span>
    </button>
  )
}

/**
 * Shared virtualized rows renderer. Previously the favorites list and the
 * top-results list each duplicated ~40 lines of absolute-positioned virtual
 * item JSX; both now render through this one memoized component.
 *
 * The virtualizer rows are absolutely positioned by the virtualizer contract
 * (top + height + translateY); children only differ by row content.
 */
const VirtualStationRows = memo(function VirtualStationRows({
  stations,
  virtualizer,
  selectedStation,
  favoriteIdSet,
  onSelectStation,
  onToggleFavorite,
  subtitleFor,
  activeIndex,
  optionIdPrefix,
}: {
  stations: Station[]
  virtualizer: ReactVirtualizer<HTMLDivElement, Element>
  selectedStation: null | { stationuuid: string }
  favoriteIdSet: Set<string>
  onSelectStation: (station: Station) => void
  onToggleFavorite: (station: Station) => void
  subtitleFor?: (station: Station) => string
  activeIndex?: number
  optionIdPrefix?: string
}) {
  return (
    <>
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const station = stations[virtualRow.index]
        if (!station) return null
        const isActive = optionIdPrefix !== undefined && virtualRow.index === activeIndex
        return (
          <div
            key={station.stationuuid}
            id={optionIdPrefix ? `${optionIdPrefix}${station.stationuuid}` : undefined}
            role={optionIdPrefix ? 'option' : undefined}
            aria-selected={optionIdPrefix ? station.stationuuid === selectedStation?.stationuuid : undefined}
            data-active={isActive || undefined}
            data-station-option-id={station.stationuuid}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: `${virtualRow.size}px`,
              transform: `translateY(${virtualRow.start}px)`,
            }}
          >
            <StationRow
              station={station}
              isSelected={station.stationuuid === selectedStation?.stationuuid}
              isFavorite={favoriteIdSet.has(station.stationuuid)}
              {...(subtitleFor ? { subtitle: subtitleFor(station) } : {})}
              onSelect={() => onSelectStation(station)}
              onToggleFavorite={() => onToggleFavorite(station)}
            />
          </div>
        )
      })}
    </>
  )
})

export default function StationList({
  isLoading,
  filteredStations,
  offlineStations,
  favoriteStations,
  nearbyStations,
  selectedStation,
  favoriteIdSet,
  query,
  onSelectStation,
  onToggleFavorite,
  onRestoreOfflineStation,
  onResetFilters,
  onClearSearch,
}: StationListProps) {
  // "use no memo": disables the React Compiler for this component because
  // @tanstack/react-virtual mutates its virtualizer instance during render
  // measurement; memoization breaks scroll position updates (see
  // react-hooks/incompatible-library below).
  'use no memo'
  const { t } = useI18n()
  const virtualScrollRef = useRef<HTMLDivElement | null>(null)
  const favScrollRef = useRef<HTMLDivElement | null>(null)
  const [activeIndex, setActiveIndex] = useState(-1)

  // Favorites and nearby collapse by default so the list opens focused on top
  // results. Offline stations stay visible: they contain an actionable restore
  // button and are announced by the "offline hidden" status message.
  const [collapsedSections, setCollapsedSections] = useState(
    () => new Set(['favorites', 'nearby']),
  )
  const toggleSection = useCallback((key: string) => {
    setCollapsedSections((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])
  const expandSection = useCallback((key: string) => {
    setCollapsedSections((current) => {
      if (!current.has(key)) return current
      const next = new Set(current)
      next.delete(key)
      return next
    })
  }, [])
  const isSectionCollapsed = useCallback(
    (key: string) => collapsedSections.has(key),
    [collapsedSections],
  )

  // A location fix points at the Nearby section, so reveal it once when the
  // first nearby results arrive instead of leaving the user staring at a
  // collapsed heading.
  const revealedNearbyRef = useRef(false)
  useEffect(() => {
    if (nearbyStations.length === 0 || revealedNearbyRef.current) return
    revealedNearbyRef.current = true
    expandSection('nearby')
  }, [nearbyStations.length, expandSection])

  // When the user adds a favorite, reveal it immediately; a persisted
  // favorites list from localStorage still starts collapsed.
  const previousFavoriteCountRef = useRef(favoriteStations.length)
  useEffect(() => {
    if (favoriteStations.length > previousFavoriteCountRef.current) {
      expandSection('favorites')
    }
    previousFavoriteCountRef.current = favoriteStations.length
  }, [favoriteStations.length, expandSection])

  // Filtering can shrink the list below the currently focused row; clamp the
  // index so Enter never selects `undefined` (and so the active descendant
  // always points at a rendered option).
  useEffect(() => {
    setActiveIndex((current) => {
      if (filteredStations.length === 0) return -1
      return current >= filteredStations.length ? filteredStations.length - 1 : current
    })
  }, [filteredStations.length])

  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: filteredStations.length,
    getScrollElement: () => virtualScrollRef.current,
    estimateSize: () => 52,
    overscan: 10,
  })

  const useFavVirtualizer = favoriteStations.length > FAVORITES_VIRTUAL_THRESHOLD
  const favVirtualizer = useVirtualizer({
    count: favoriteStations.length,
    getScrollElement: () => favScrollRef.current,
    estimateSize: () => 52,
    overscan: 10,
    enabled: useFavVirtualizer,
  })

  const handleListKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex((prev) => {
          const next = Math.min(prev + 1, filteredStations.length - 1)
          virtualizer.scrollToIndex(next, { align: 'auto' })
          return next
        })
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((prev) => {
          const next = Math.max(prev - 1, 0)
          virtualizer.scrollToIndex(next, { align: 'auto' })
          return next
        })
      } else if ((e.key === 'Enter' || e.key === ' ') && activeIndex >= 0) {
        const station = filteredStations[activeIndex]
        if (!station) return
        e.preventDefault()
        onSelectStation(station)
      }
    },
    [activeIndex, filteredStations, onSelectStation, virtualizer],
  )

  const topResultsSubtitle = useCallback(
    (station: Station) => `${station.country} · ${t('list.plays', { count: String(station.clickcount) })}`,
    [t],
  )

  return (
    <div className="station-list" id="station-list" role="region" aria-label="Stations">
      {isLoading ? (
        <section className="station-section" aria-label="Stations laden">
          <h3>{t('list.loading')}</h3>
          {Array.from({ length: 6 }).map((_, index) => (
            <div className="skeleton-row" key={`skeleton-${index}`}>
              <div className="skeleton-line skeleton-title"></div>
              <div className="skeleton-line skeleton-subtitle"></div>
            </div>
          ))}
        </section>
      ) : null}

      {!isLoading && filteredStations.length === 0 ? (
        <section className="empty-state" role="status" aria-live="polite">
          <h3>{t('list.empty')}</h3>
          <p>{t('list.emptyHint')}</p>
          <div className="empty-state-actions">
            <button type="button" className="secondary-btn" onClick={onResetFilters}>
              {t('filter.reset')}
            </button>
            {query ? (
              <button type="button" className="secondary-btn" onClick={onClearSearch}>
                {t('list.emptyClear')}
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {offlineStations.length > 0 ? (
        <section className="station-section">
          <SectionHeading
            id="offline-section-body"
            title={t('list.offline')}
            count={offlineStations.length}
            isCollapsed={isSectionCollapsed('offline')}
            onToggle={() => toggleSection('offline')}
          />
          {!isSectionCollapsed('offline') ? (
            offlineStations.map((item) => (
              <StationRow
                key={`offline-${item.station.stationuuid}`}
                station={item.station}
                isSelected={false}
                isFavorite={false}
                offlineUntil={item.offlineUntil}
                onSelect={() => onSelectStation(item.station)}
                onRestore={() => onRestoreOfflineStation(item.station.stationuuid)}
              />
            ))
          ) : null}
        </section>
      ) : null}

      {favoriteStations.length > 0 ? (
        <section className="station-section">
          <SectionHeading
            id="favorites-section-body"
            title={t('list.favorites')}
            count={favoriteStations.length}
            isCollapsed={isSectionCollapsed('favorites')}
            onToggle={() => toggleSection('favorites')}
          />
          {!isSectionCollapsed('favorites') ? (
            useFavVirtualizer ? (
            <div ref={favScrollRef} className="virtual-list-scroll" style={{ maxHeight: '320px' }}>
              <div style={{ height: `${favVirtualizer.getTotalSize()}px`, position: 'relative' }}>
                <VirtualStationRows
                  stations={favoriteStations}
                  virtualizer={favVirtualizer}
                  selectedStation={selectedStation}
                  favoriteIdSet={favoriteIdSet}
                  onSelectStation={onSelectStation}
                  onToggleFavorite={onToggleFavorite}
                />
              </div>
            </div>
          ) : (
              favoriteStations.map((station) => (
                <StationRow
                  key={`fav-${station.stationuuid}`}
                  station={station}
                  isSelected={station.stationuuid === selectedStation?.stationuuid}
                  isFavorite={favoriteIdSet.has(station.stationuuid)}
                  onSelect={() => onSelectStation(station)}
                  onToggleFavorite={() => onToggleFavorite(station)}
                />
              ))
            )
          ) : null}
        </section>
      ) : null}

      {!isLoading && nearbyStations.length > 0 ? (
        <section className="station-section">
          <SectionHeading
            id="nearby-section-body"
            title={t('list.nearby')}
            count={nearbyStations.length}
            isCollapsed={isSectionCollapsed('nearby')}
            onToggle={() => toggleSection('nearby')}
          />
          {!isSectionCollapsed('nearby') ? (
            nearbyStations.map((station) => (
              <StationRow
                key={`near-${station.stationuuid}`}
                station={station}
                isSelected={station.stationuuid === selectedStation?.stationuuid}
                isFavorite={favoriteIdSet.has(station.stationuuid)}
                subtitle={`${station.country} · ${station.distanceKm.toFixed(0)} km`}
                onSelect={() => onSelectStation(station)}
                onToggleFavorite={() => onToggleFavorite(station)}
              />
            ))
          ) : null}
        </section>
      ) : null}

      {!isLoading ? (
        <section className="station-section">
          <h3 className="section-heading-static">{t('list.topResults')} ({filteredStations.length})</h3>
          <div
            ref={virtualScrollRef}
            className="virtual-list-scroll"
            role="listbox"
            aria-label={t('list.topResults')}
            tabIndex={0}
            aria-activedescendant={
              activeIndex >= 0 && filteredStations[activeIndex]
                ? `station-option-${filteredStations[activeIndex].stationuuid}`
                : undefined
            }
            onKeyDown={handleListKeyDown}
          >
            <div style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative' }}>
              <VirtualStationRows
                stations={filteredStations}
                virtualizer={virtualizer}
                selectedStation={selectedStation}
                favoriteIdSet={favoriteIdSet}
                onSelectStation={onSelectStation}
                onToggleFavorite={onToggleFavorite}
                subtitleFor={topResultsSubtitle}
                activeIndex={activeIndex}
                optionIdPrefix="station-option-"
              />
            </div>
          </div>
        </section>
      ) : null}
    </div>
  )
}
