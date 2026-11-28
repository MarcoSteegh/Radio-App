import { useState, useReducer, useRef, useCallback, useEffect } from 'react'
import type { Station } from '../types/station'
import { trackEvent } from '../lib/observability'

const hasAudioContext = typeof AudioContext !== 'undefined' || typeof (globalThis as Record<string, unknown>).webkitAudioContext !== 'undefined'

const ERROR_DEBOUNCE_MS = 30_000
const ERRORS_BEFORE_FALLBACK = 2

// Playback is a state machine, not a set of independent booleans. A station is
// either idle, requested, playing, paused, blocked by autoplay policy or in
// error; buffering only exists while a request is still active. Every media
// event carries the id of the play request that caused it, so late events from
// a previous station cannot move the machine into the wrong state.
type PlaybackState =
  | { status: 'idle'; requestId: number | null }
  | { status: 'requested'; requestId: number; station: Station; buffering: boolean }
  | { status: 'playing'; requestId: number; station: Station; buffering: boolean }
  | { status: 'paused'; requestId: number; station: Station }
  | { status: 'autoplay_blocked'; requestId: number; station: Station }
  | { status: 'error'; requestId: number; station: Station }

export type PlaybackEvent =
  | { type: 'select'; requestId: number; station: Station }
  | { type: 'playing'; requestId: number; station: Station }
  | { type: 'waiting'; requestId: number; station: Station }
  | { type: 'canplaythrough'; requestId: number; station: Station }
  | { type: 'pause'; requestId: number; station: Station }
  | { type: 'play_failed'; requestId: number; station: Station }
  | { type: 'autoplay_blocked'; requestId: number; station: Station }
  | { type: 'error'; requestId: number; station: Station }

export const INITIAL_PLAYBACK_STATE: PlaybackState = { status: 'idle', requestId: null }

export function playbackReducer(state: PlaybackState, event: PlaybackEvent): PlaybackState {
  if (event.type === 'select') {
    return { status: 'requested', requestId: event.requestId, station: event.station, buffering: false }
  }

  // Media events can arrive after a station switch. Ignore anything that does
  // not belong to the active request, except the first event before an
  // explicit play request (e.g. Media Session resuming on page load).
  if (state.status !== 'idle' && event.requestId !== state.requestId) {
    return state
  }

  if (event.type === 'play_failed') {
    return { status: 'paused', requestId: event.requestId, station: event.station }
  }

  switch (event.type) {
    case 'playing':
      return { status: 'playing', requestId: event.requestId, station: event.station, buffering: false }
    case 'waiting':
      if (state.status === 'requested' || state.status === 'playing') {
        return { ...state, buffering: true }
      }
      return state
    case 'canplaythrough':
      if (state.status === 'requested' || state.status === 'playing') {
        return { ...state, buffering: false }
      }
      return state
    case 'pause':
      // `audio.pause()` during a source switch emits a late pause for the
      // previous source; it must not cancel the new request. A blocked or
      // failed request has nothing playing that a pause could stop.
      if (state.status === 'requested' || state.status === 'autoplay_blocked' || state.status === 'error') {
        return state
      }
      return { status: 'paused', requestId: event.requestId, station: event.station }
    case 'autoplay_blocked':
      return { status: 'autoplay_blocked', requestId: event.requestId, station: event.station }
    case 'error':
      return { status: 'error', requestId: event.requestId, station: event.station }
  }
}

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
  const [playbackState, dispatchPlayback] = useReducer(playbackReducer, INITIAL_PLAYBACK_STATE)
  const [volume, setVolumeState] = useState(0.4)
  const isBuffering = playbackState.status === 'requested' || playbackState.status === 'playing'
    ? playbackState.buffering
    : false
  const autoPlayBlocked = playbackState.status === 'autoplay_blocked'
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

  // Media elements do not tell us which play request an event belongs to; the
  // active request ref does. Request id 0 means "no explicit request yet".
  const getEventTarget = useCallback(() => {
    const active = activeRequestRef.current
    const station = active?.station ?? selectedStationRef.current
    if (!station) return null
    return { requestId: active?.id ?? 0, station }
  }, [])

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
    const target = getEventTarget()
    if (!target) return
    dispatchPlayback({ type: 'playing', ...target })

    if (!optionsRef.current.isCastActive) {
      optionsRef.current.setIsAudioPlaying(true)
    }
    ensureAudioContext()
    applyVolume(volumeRef.current)

    const current = target.station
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
  }, [applyVolume, clearPlay3MinTimer, ensureAudioContext, getEventTarget])

  const onAudioPauseLike = useCallback(() => {
    const target = getEventTarget()
    if (target) {
      dispatchPlayback({ type: 'pause', ...target })
    }
    if (!optionsRef.current.isCastActive) {
      optionsRef.current.setIsAudioPlaying(false)
    }
    clearPlay3MinTimer()
  }, [clearPlay3MinTimer, getEventTarget])

  const onAudioWaiting = useCallback(() => {
    const target = getEventTarget()
    if (target) {
      dispatchPlayback({ type: 'waiting', ...target })
    }
  }, [getEventTarget])

  const onAudioCanPlayThrough = useCallback(() => {
    const target = getEventTarget()
    if (target) {
      dispatchPlayback({ type: 'canplaythrough', ...target })
    }
  }, [getEventTarget])

  const onAudioError = useCallback(() => {
    // Changing src / calling load() or pause() aborts the previous load. The
    // resulting MEDIA_ERR_ABORTED is a normal switch, not a dead station.
    if (audioRef.current?.error?.code === 1) return
    const active = activeRequestRef.current
    const current = active?.station ?? requestedStationRef.current ?? selectedStationRef.current
    if (!current) return
    dispatchPlayback({ type: 'error', requestId: active?.id ?? 0, station: current })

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
    dispatchPlayback({ type: 'select', requestId, station })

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
      return
    }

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
        const blocked = err instanceof DOMException && err.name === 'NotAllowedError'
        dispatchPlayback({
          type: blocked ? 'autoplay_blocked' : 'play_failed',
          requestId,
          station,
        })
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
    playbackState,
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
