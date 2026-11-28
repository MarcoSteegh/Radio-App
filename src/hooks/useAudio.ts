import { useState, useRef, useCallback, useEffect } from 'react'
import type { Station } from '../types/station'
import { trackEvent } from '../lib/observability'

const hasAudioContext = typeof AudioContext !== 'undefined' || typeof (globalThis as Record<string, unknown>).webkitAudioContext !== 'undefined'

const ERROR_DEBOUNCE_MS = 30_000
const ERRORS_BEFORE_FALLBACK = 2

export function useAudio(
  selectedStation: Station | null,
  options: {
    onStationOffline: (station: Station) => boolean
    onFallbackExhausted: () => void
    onFallbackTriggered: (from: Station, to: Station) => void
    filteredStations: Station[]
    isCastActive: boolean
    setIsAudioPlaying: (playing: boolean) => void
  },
) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [volume, setVolumeState] = useState(0.4)
  const [isBuffering, setIsBuffering] = useState(false)
  const [autoPlayBlocked, setAutoPlayBlocked] = useState(false)
  const volumeRef = useRef(0.4)
  const didManualPlayRef = useRef(false)
  const playStartTrackedIdRef = useRef<string | null>(null)
  const play3MinTimerRef = useRef<number | null>(null)
  const requestedStationRef = useRef<Station | null>(null)
  // Every playStation() call gets a unique id. Late media events and a late
  // play() rejection belong to the request that was active when they started,
  // not to whichever station happens to be selected by the time they arrive.
  const requestIdRef = useRef(0)
  const activeRequestRef = useRef<{ id: number; station: Station } | null>(null)
  const selectedStationRef = useRef(selectedStation)
  const optionsRef = useRef(options)
  const errorTimestampsRef = useRef<number[]>([])
  const fallbackTriggeredForRef = useRef<string | null>(null)

  const audioCtxRef = useRef<AudioContext | null>(null)
  const gainNodeRef = useRef<GainNode | null>(null)
  const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null)
  const sourceConnectedRef = useRef(false)

  useEffect(() => {
    optionsRef.current = options
  })

  useEffect(() => {
    selectedStationRef.current = selectedStation
  })

  const ensureAudioContext = useCallback(() => {
    if (!hasAudioContext) return
    const audio = audioRef.current
    if (!audio) return

    if (!audioCtxRef.current) {
      const Ctor = (globalThis.AudioContext ?? (globalThis as Record<string, unknown>).webkitAudioContext) as typeof AudioContext
      audioCtxRef.current = new Ctor()
      gainNodeRef.current = audioCtxRef.current.createGain()
      gainNodeRef.current.gain.value = volumeRef.current
      gainNodeRef.current.connect(audioCtxRef.current.destination)
    }

    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {})
    }

    if (!sourceConnectedRef.current && gainNodeRef.current) {
      try {
        sourceNodeRef.current = audioCtxRef.current!.createMediaElementSource(audio)
        sourceNodeRef.current.connect(gainNodeRef.current)
        sourceConnectedRef.current = true
      } catch {
        // Already connected or CORS issue
      }
    }
  }, [])

  // Once a MediaElementAudioSourceNode is connected, audio.volume is applied
  // before the GainNode. Setting both to `v` multiplies the attenuation (e.g.
  // 0.4 * 0.4 = 0.16). Keep the element at unity and control only the graph,
  // or control only the element when no graph exists.
  const applyVolume = useCallback((value: number) => {
    const audio = audioRef.current
    if (sourceConnectedRef.current && gainNodeRef.current) {
      if (audio && audio.volume !== 1) audio.volume = 1
      gainNodeRef.current.gain.value = value
    } else if (audio && audio.volume !== value) {
      audio.volume = value
    }
  }, [])

  const setVolume = useCallback((v: number) => {
    volumeRef.current = v
    setVolumeState(v)
    applyVolume(v)
  }, [applyVolume])

  const clearPlay3MinTimer = useCallback(() => {
    if (play3MinTimerRef.current !== null) {
      window.clearTimeout(play3MinTimerRef.current)
      play3MinTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      clearPlay3MinTimer()
    }
  }, [clearPlay3MinTimer])

  const onAudioPlaying = useCallback(() => {
    setIsBuffering(false)
    setAutoPlayBlocked(false)
    if (!optionsRef.current.isCastActive) {
      optionsRef.current.setIsAudioPlaying(true)
    }
    ensureAudioContext()
    applyVolume(volumeRef.current)
    const current = activeRequestRef.current?.station ?? selectedStationRef.current
    if (!current) return

    // Do not clear the error window here: a `playing` event can arrive between
    // two genuine `error` events and would otherwise hide a failing stream.
    // playStation() already starts a fresh window for every new request.
    if (fallbackTriggeredForRef.current === current.stationuuid) {
      fallbackTriggeredForRef.current = null
    }

    const stationId = current.stationuuid
    if (playStartTrackedIdRef.current !== stationId) {
      playStartTrackedIdRef.current = stationId
      trackEvent('play_start', {
        stationuuid: stationId,
        country: current.country,
      })
    }

    clearPlay3MinTimer()
    play3MinTimerRef.current = window.setTimeout(() => {
      const currentId = activeRequestRef.current?.station.stationuuid ?? selectedStationRef.current?.stationuuid
      if (currentId === stationId) {
        trackEvent('play_3min', {
          stationuuid: stationId,
          country: current.country,
        })
      }
      play3MinTimerRef.current = null
    }, 180000)
  }, [applyVolume, clearPlay3MinTimer, ensureAudioContext])

  const onAudioPauseLike = useCallback(() => {
    setIsBuffering(false)
    if (!optionsRef.current.isCastActive) {
      optionsRef.current.setIsAudioPlaying(false)
    }
    clearPlay3MinTimer()
  }, [clearPlay3MinTimer])

  const onAudioWaiting = useCallback(() => {
    setIsBuffering(true)
  }, [])

  const onAudioCanPlayThrough = useCallback(() => {
    setIsBuffering(false)
  }, [])

  const onAudioError = useCallback(() => {
    // Changing src / calling load() or pause() aborts the previous load. The
    // resulting MEDIA_ERR_ABORTED is a normal switch, not a dead station.
    if (audioRef.current?.error?.code === 1) return
    const current = activeRequestRef.current?.station ?? requestedStationRef.current ?? selectedStationRef.current
    if (!current) return

    const now = Date.now()
    const timestamps = errorTimestampsRef.current.filter((t) => now - t < ERROR_DEBOUNCE_MS)
    timestamps.push(now)
    errorTimestampsRef.current = timestamps

    if (fallbackTriggeredForRef.current === current.stationuuid) return

    if (timestamps.length >= ERRORS_BEFORE_FALLBACK) {
      fallbackTriggeredForRef.current = current.stationuuid
      optionsRef.current.onStationOffline(current)
    }
  }, [])

  const playStation = useCallback((station: Station) => {
    const requestId = ++requestIdRef.current
    activeRequestRef.current = { id: requestId, station }
    requestedStationRef.current = station
    errorTimestampsRef.current = []
    fallbackTriggeredForRef.current = null

    trackEvent('station_select', {
      stationuuid: station.stationuuid,
      country: station.country,
    })

    try {
      localStorage.setItem('world-radio-explorer-last-station', JSON.stringify(station))
    } catch (err) {
      console.error(err)
    }

    const nextUrl = new URL(window.location.href)
    nextUrl.searchParams.set('station', station.stationuuid)
    history.replaceState({}, '', `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`)

    const audio = audioRef.current
    if (!audio || !station.url_resolved) {
      setAutoPlayBlocked(false)
      return
    }

    setAutoPlayBlocked(false)
    didManualPlayRef.current = true
    audio.pause()
    audio.src = `/api/audio-proxy?url=${encodeURIComponent(station.url_resolved)}`

    ensureAudioContext()
    applyVolume(volumeRef.current)

    audio.load()
    const playPromise = audio.play()
    if (playPromise && typeof playPromise.catch === 'function') {
      void playPromise.catch((err: unknown) => {
        // A rejected play() from a station we already switched away from must
        // not show the autoplay prompt for the new station.
        if (requestId !== requestIdRef.current) return
        didManualPlayRef.current = false
        if (!optionsRef.current.isCastActive) {
          optionsRef.current.setIsAudioPlaying(false)
        }
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          setAutoPlayBlocked(true)
        }
      })
    }
  }, [applyVolume, ensureAudioContext])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    const station = selectedStation
    if (!station) return
    navigator.mediaSession.metadata = new MediaMetadata({
      title: station.name,
      artist: station.country,
      album: 'World Radio Explorer',
      artwork: station.favicon ? [{ src: station.favicon, sizes: '96x96', type: 'image/png' }] : [],
    })
  }, [selectedStation])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.setActionHandler('play', () => { audioRef.current?.play() })
    navigator.mediaSession.setActionHandler('pause', () => { audioRef.current?.pause() })
    navigator.mediaSession.setActionHandler('stop', () => { audioRef.current?.pause() })
    return () => {
      navigator.mediaSession.setActionHandler('play', null)
      navigator.mediaSession.setActionHandler('pause', null)
      navigator.mediaSession.setActionHandler('stop', null)
    }
  }, [])

  return {
    audioRef,
    volume,
    setVolume,
    isBuffering,
    autoPlayBlocked,
    requestedStationRef,
    activeRequestRef,
    onAudioPlaying,
    onAudioPauseLike,
    onAudioError,
    onAudioWaiting,
    onAudioCanPlayThrough,
    playStation,
    didManualPlayRef,
    ensureAudioContext,
  }
}
