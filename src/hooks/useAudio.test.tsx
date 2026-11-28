import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { INITIAL_PLAYBACK_STATE, playbackReducer, useAudio } from './useAudio'
import type { Station } from '../types/station'

vi.mock('../lib/observability', () => ({ trackEvent: vi.fn() }))

const station: Station = {
  stationuuid: 's2',
  name: 'Pop BE',
  country: 'Belgium',
  state: '',
  favicon: '',
  url_resolved: 'https://stream.example/pop',
  language: 'french',
  tags: 'pop',
  votes: 5,
  clickcount: 9,
  lastcheckok: 1,
  geo_lat: 50.85,
  geo_long: 4.35,
}

const otherStation: Station = {
  ...station,
  stationuuid: 's3',
  name: 'Rock NL',
  url_resolved: 'https://stream.example/rock',
}

function renderUseAudio(isCastActive: boolean, setIsAudioPlaying: (playing: boolean) => void) {
  return renderHook(
    ({ castActive }) => useAudio(station, {
      onStationOffline: vi.fn(() => false),
      onFallbackExhausted: vi.fn(),
      onFallbackTriggered: vi.fn(),
      filteredStations: [station],
      isCastActive: castActive,
      setIsAudioPlaying,
    }),
    { initialProps: { castActive: isCastActive } },
  )
}

function attachAudio(audioRef: { current: HTMLAudioElement | null }) {
  const audio = document.createElement('audio')
  audio.play = vi.fn().mockResolvedValue(undefined)
  audio.pause = vi.fn()
  audio.load = vi.fn()
  audioRef.current = audio
  return audio
}

describe('useAudio shared playback state', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
  })

  it('does not let local audio events overwrite Cast playback state', () => {
    const setIsAudioPlaying = vi.fn<(playing: boolean) => void>()
    const { result, rerender } = renderUseAudio(true, setIsAudioPlaying)
    attachAudio(result.current.audioRef)

    act(() => result.current.onAudioPlaying())
    act(() => result.current.onAudioPauseLike())
    expect(setIsAudioPlaying).not.toHaveBeenCalled()

    rerender({ castActive: false })
    act(() => result.current.onAudioPlaying())
    expect(setIsAudioPlaying).toHaveBeenLastCalledWith(true)

    act(() => result.current.onAudioPauseLike())
    expect(setIsAudioPlaying).toHaveBeenLastCalledWith(false)
  })

  it('writes the deep link while preserving other query parameters and the hash', () => {
    window.history.replaceState({}, '', '/?sort=name#top')
    const setIsAudioPlaying = vi.fn<(playing: boolean) => void>()
    const { result } = renderUseAudio(false, setIsAudioPlaying)
    const audio = attachAudio(result.current.audioRef)

    act(() => result.current.playStation(station))

    const url = new URL(window.location.href)
    expect(url.searchParams.get('station')).toBe(station.stationuuid)
    expect(url.searchParams.get('sort')).toBe('name')
    expect(url.hash).toBe('#top')
    expect(audio.src).toContain(encodeURIComponent(station.url_resolved))
  })
})

describe('playbackReducer', () => {
  const requested = playbackReducer(INITIAL_PLAYBACK_STATE, { type: 'select', requestId: 1, station })

  it('starts in requested state and ignores events from a previous request', () => {
    expect(requested).toMatchObject({ status: 'requested', requestId: 1, buffering: false })
    expect(playbackReducer(requested, { type: 'playing', requestId: 0, station: otherStation })).toBe(requested)
  })

  it('keeps buffering inside the active playing/requested state', () => {
    const waiting = playbackReducer(requested, { type: 'waiting', requestId: 1, station })
    expect(waiting).toMatchObject({ status: 'requested', buffering: true })

    const playing = playbackReducer(waiting, { type: 'playing', requestId: 1, station })
    expect(playing).toMatchObject({ status: 'playing', buffering: false })

    const rebuffer = playbackReducer(playing, { type: 'waiting', requestId: 1, station })
    expect(rebuffer).toMatchObject({ status: 'playing', buffering: true })
    expect(playbackReducer(rebuffer, { type: 'canplaythrough', requestId: 1, station }))
      .toMatchObject({ status: 'playing', buffering: false })
  })

  it('ignores late or irrelevant pause events but accepts a real pause', () => {
    expect(playbackReducer(requested, { type: 'pause', requestId: 1, station })).toBe(requested)

    const blocked = playbackReducer(requested, { type: 'autoplay_blocked', requestId: 1, station })
    expect(playbackReducer(blocked, { type: 'pause', requestId: 1, station })).toBe(blocked)

    const playing = playbackReducer(requested, { type: 'playing', requestId: 1, station })
    expect(playbackReducer(playing, { type: 'pause', requestId: 1, station }))
      .toMatchObject({ status: 'paused' })
  })

  it('models autoplay-blocked, play-failed and media-error as explicit states', () => {
    expect(playbackReducer(requested, { type: 'autoplay_blocked', requestId: 1, station }))
      .toMatchObject({ status: 'autoplay_blocked' })
    expect(playbackReducer(requested, { type: 'play_failed', requestId: 1, station }))
      .toMatchObject({ status: 'paused' })
    expect(playbackReducer(requested, { type: 'error', requestId: 1, station }))
      .toMatchObject({ status: 'error' })
  })
})

describe('useAudio playback state', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
  })

  it('derives isBuffering from the state and clears it on canplaythrough', () => {
    const { result } = renderUseAudio(false, vi.fn())
    attachAudio(result.current.audioRef)

    act(() => result.current.playStation(station))
    expect(result.current.playbackState.status).toBe('requested')

    act(() => result.current.onAudioWaiting())
    expect(result.current.isBuffering).toBe(true)

    act(() => result.current.onAudioCanPlayThrough())
    expect(result.current.isBuffering).toBe(false)

    act(() => result.current.onAudioPlaying())
    expect(result.current.playbackState.status).toBe('playing')
  })

  it('marks autoplay as blocked when the active play() rejects with NotAllowedError', async () => {
    const { result } = renderUseAudio(false, vi.fn())
    const audio = document.createElement('audio')
    audio.play = vi.fn().mockRejectedValue(new DOMException('blocked', 'NotAllowedError'))
    audio.pause = vi.fn()
    audio.load = vi.fn()
    result.current.audioRef.current = audio

    await act(async () => { result.current.playStation(station) })

    expect(result.current.autoPlayBlocked).toBe(true)
    expect(result.current.playbackState.status).toBe('autoplay_blocked')
  })

  it('uses a paused state for non-autoplay play() rejections', async () => {
    const { result } = renderUseAudio(false, vi.fn())
    const audio = document.createElement('audio')
    audio.play = vi.fn().mockRejectedValue(new Error('network'))
    audio.pause = vi.fn()
    audio.load = vi.fn()
    result.current.audioRef.current = audio

    await act(async () => { result.current.playStation(station) })

    expect(result.current.autoPlayBlocked).toBe(false)
    expect(result.current.playbackState.status).toBe('paused')
  })

  it('records a media error as an explicit state', () => {
    const { result } = renderUseAudio(false, vi.fn())
    attachAudio(result.current.audioRef)

    act(() => result.current.playStation(station))
    act(() => result.current.onAudioError())

    expect(result.current.playbackState.status).toBe('error')
  })
})
