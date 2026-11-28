import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAudio } from './useAudio'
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
