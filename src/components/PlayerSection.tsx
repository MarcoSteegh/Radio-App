import { memo, useState, useCallback } from 'react'
import type { ChangeEvent, RefObject } from 'react'
import type { Station, Toast } from '../types/station'
import { useI18n } from '../lib/useI18n'
import {
  CloseIcon,
  LoadingIcon,
  PauseIcon,
  PlayIcon,
  StarFilledIcon,
  StarOutlineIcon,
  VolumeHighIcon,
  VolumeLowIcon,
  VolumeMuteIcon,
} from './Icons'

type PlayerSectionProps = {
  selectedStation: Station | null
  audioRef: RefObject<HTMLAudioElement | null>
  isAudioPlaying: boolean
  isCastActive: boolean
  isBuffering: boolean
  autoPlayBlocked: boolean
  volume: number
  onVolumeChange: (v: number) => void
  sleepEndsAt: number | null
  favoriteIdSet: Set<string>
  filteredRecentlyPlayed: Station[]
  fallbackMessage: string | null
  recoveryMessage: string | null
  error: string | null
  onRetryLoad: () => void
  toast: Toast | null
  importInputRef: RefObject<HTMLInputElement | null>
  onToggleFavorite: (station: Station) => void
  onSelectStation: (station: Station) => void
  onCanPlay: () => void
  onPlaying: () => void
  onWaiting: () => void
  onCanPlayThrough: () => void
  onPause: () => void
  onError: () => void
  onEnsureAudioContext: () => void
  onRetryPlayback: () => void
  onCastPause: () => void
  onCastPlay: () => void
  onSleepTimer: (minutes: number) => void
  onDismissToast: () => void
  onExportFavorites: () => void
  onTriggerImport: () => void
  onImportFavorites: (e: ChangeEvent<HTMLInputElement>) => void
}

function PlayerSection({
  selectedStation,
  audioRef,
  isAudioPlaying,
  isCastActive,
  isBuffering,
  autoPlayBlocked,
  volume,
  onVolumeChange,
  sleepEndsAt,
  favoriteIdSet,
  filteredRecentlyPlayed,
  fallbackMessage,
  recoveryMessage,
  error,
  onRetryLoad,
  toast,
  importInputRef,
  onToggleFavorite,
  onSelectStation,
  onCanPlay,
  onPlaying,
  onWaiting,
  onCanPlayThrough,
  onPause,
  onError,
  onEnsureAudioContext,
  onRetryPlayback,
  onCastPause,
  onCastPlay,
  onSleepTimer,
  onDismissToast,
  onExportFavorites,
  onTriggerImport,
  onImportFavorites,
}: PlayerSectionProps) {
  const { t } = useI18n()
  const [isConnecting, setIsConnecting] = useState(false)

  const onStreamPlaying = useCallback(() => {
    setIsConnecting(false)
    onPlaying()
  }, [onPlaying])

  const onStreamError = useCallback(() => {
    setIsConnecting(false)
    onError()
  }, [onError])

  const togglePlayback = () => {
    if (isCastActive) {
      if (isAudioPlaying) onCastPause()
      else onCastPlay()
      return
    }

    const audio = audioRef.current
    if (!audio) return
    if (isAudioPlaying) {
      audio.pause()
      setIsConnecting(false)
    } else {
      setIsConnecting(true)
      onEnsureAudioContext()
      audio.play().catch(() => setIsConnecting(false))
    }
  }

  const showConnecting = isConnecting || (isBuffering && !isAudioPlaying)

  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}{' '}
          <button type="button" className="mini-action" onClick={onRetryLoad}>
            {t('error.retry')}
          </button>
        </p>
      )}

      {toast ? (
        <div className={`toast toast-${toast.tone}`} role="status" aria-live="polite">
          <span>{toast.text}</span>
          <button type="button" className="toast-close" onClick={onDismissToast} aria-label={t('player.dismissToast')}>
            <CloseIcon size={14} />
          </button>
        </div>
      ) : null}

      {fallbackMessage ? (
        <p className="helper error-text" role="status">{fallbackMessage}</p>
      ) : null}

      {recoveryMessage ? (
        <p className="helper success-text" role="status">{recoveryMessage}</p>
      ) : null}

      <div className="favorites-tools">
        <button type="button" className="mini-action" onClick={onExportFavorites}>
          {t('player.export')}
        </button>
        <button type="button" className="mini-action" onClick={onTriggerImport}>
          {t('player.import')}
        </button>
        <input
          ref={importInputRef}
          className="hidden-input"
          type="file"
          accept="application/json"
          onChange={onImportFavorites}
        />
      </div>

      {selectedStation ? (
        <>
          <div className="now-playing">
            <p className="eyebrow">{t('player.nowPlaying')}</p>
            <h2>{selectedStation.name}</h2>
            <p>
              {selectedStation.country}
              {selectedStation.state ? `, ${selectedStation.state}` : ''}
            </p>
            {showConnecting && (
              <p className="connecting-indicator" role="status" aria-live="polite">
                {t('player.connecting')}...
              </p>
            )}
            {autoPlayBlocked && !showConnecting && !isCastActive && (
              <div className="autoplay-prompt" role="status">
                <p>{t('player.autoPlayBlocked')}</p>
                <button type="button" className="mini-action" onClick={onRetryPlayback}>
                  {t('player.startPlayback')}
                </button>
              </div>
            )}
            <p className="meta">
              {selectedStation.language || t('player.unknownLanguage')} · {selectedStation.tags || t('player.unknownTags')}
            </p>
            <div className="station-actions-row">
              <button type="button" className="fav-toggle" onClick={() => onToggleFavorite(selectedStation)}>
                {favoriteIdSet.has(selectedStation.stationuuid) ? t('player.favoriteRemove') : t('player.favoriteAdd')}
              </button>
            </div>
          </div>

          <audio
            ref={audioRef}
            autoPlay
            preload="none"
            aria-label={selectedStation.name}
            onError={onStreamError}
            onCanPlay={onCanPlay}
            onPlaying={onStreamPlaying}
            onPause={onPause}
            onWaiting={onWaiting}
            onCanPlayThrough={onCanPlayThrough}
            className="hidden-audio"
          >
            {t('player.browserNotSupported')}
          </audio>

          <div className="player-controls">
            <button
              type="button"
              className={`play-btn${showConnecting ? ' connecting' : ''}`}
              onClick={togglePlayback}
              disabled={showConnecting}
              aria-label={showConnecting ? t('player.connecting') : isAudioPlaying ? t('player.pause') : t('player.play')}
            >
              {showConnecting ? <LoadingIcon size={20} /> : isAudioPlaying ? <PauseIcon size={20} /> : <PlayIcon size={20} />}
            </button>

            <div className="volume-row">
              <span className="volume-label" aria-hidden="true">
                {volume === 0 ? <VolumeMuteIcon /> : volume < 0.5 ? <VolumeLowIcon /> : <VolumeHighIcon />}
              </span>
              <label htmlFor="volume-slider" className="sr-only">{t('player.volume')}</label>
              <input
                id="volume-slider"
                type="range"
                className="volume-slider"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={(e) => onVolumeChange(Number(e.target.value))}
                aria-label={t('player.volume')}
              />
              <span className="volume-value">{Math.round(volume * 100)}%</span>
            </div>
          </div>

          {isAudioPlaying && (
            <div className="sleep-timer-row">
              <div className="sleep-presets">
                <span className="sleep-label">{t('player.sleepTimer')}</span>
                {[15, 30, 45, 60].map((minutes) => (
                  <button key={minutes} type="button" className="mini-action" onClick={() => onSleepTimer(minutes)}>
                    {minutes}m
                  </button>
                ))}
                {sleepEndsAt && (
                  <button type="button" className="mini-action" onClick={() => onSleepTimer(0)}>
                    {t('player.stopSleepTimer')}
                  </button>
                )}
              </div>
              {sleepEndsAt && (
                <p className="sleep-label">
                  {t('player.sleepActive')} {new Date(sleepEndsAt).toLocaleTimeString()}
                </p>
              )}
            </div>
          )}

          {filteredRecentlyPlayed.length > 0 && (
            <section className="station-section">
              <h3>{t('player.recentlyPlayed')}</h3>
              {filteredRecentlyPlayed.map((station) => (
                <div className="station-row" key={`recent-${station.stationuuid}`}>
                  <button
                    type="button"
                    className={station.stationuuid === selectedStation.stationuuid ? 'station active' : 'station'}
                    onClick={() => onSelectStation(station)}
                  >
                    <span className="station-marker" aria-hidden="true" />
                    <span className="station-text">
                      <span className="station-title">{station.name}</span>
                      <small>{station.country}</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="mini-action"
                    onClick={() => onToggleFavorite(station)}
                    aria-label={favoriteIdSet.has(station.stationuuid)
                      ? t('player.favoriteRemoveFor', { name: station.name })
                      : t('player.favoriteAddFor', { name: station.name })}
                  >
                    {favoriteIdSet.has(station.stationuuid) ? <StarFilledIcon size={14} /> : <StarOutlineIcon size={14} />}
                  </button>
                </div>
              ))}
            </section>
          )}
        </>
      ) : null}
    </>
  )
}

export default memo(PlayerSection)
