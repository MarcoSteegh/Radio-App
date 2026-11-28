import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useCastMedia } from './useCastMedia'

vi.mock('../lib/observability', () => ({ trackEvent: vi.fn() }))

describe('useCastMedia', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).cast
  })

  it('updates the shared playback state on Cast pause and play', () => {
    const pause = vi.fn()
    const play = vi.fn()
    const setIsAudioPlaying = vi.fn()

    ;(window as unknown as Record<string, unknown>).cast = {
      framework: {
        CastContext: {
          getInstance: () => ({
            getCurrentSession: () => ({
              getMediaSession: () => ({ pause, play }),
            }),
          }),
        },
      },
    }

    const { result } = renderHook(() => useCastMedia(vi.fn(), setIsAudioPlaying))

    act(() => result.current.castPause())
    expect(pause).toHaveBeenCalledOnce()
    expect(setIsAudioPlaying).toHaveBeenLastCalledWith(false)

    act(() => result.current.castPlay())
    expect(play).toHaveBeenCalledOnce()
    expect(setIsAudioPlaying).toHaveBeenLastCalledWith(true)
  })
})
