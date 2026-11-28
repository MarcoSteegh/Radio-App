import { createRef } from 'react'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useSleepTimer } from './useSleepTimer'

describe('useSleepTimer', () => {
  it('pauses audio, updates shared state and shows the translated message on expiry', () => {
    vi.useFakeTimers()

    try {
      const onExpire = vi.fn()
      const showToast = vi.fn()
      const audioRef = createRef<HTMLAudioElement>()
      const audio = document.createElement('audio')
      audio.pause = vi.fn()
      audioRef.current = audio

      const { result } = renderHook(() => useSleepTimer(onExpire))

      act(() => {
        result.current.activateSleepTimer(1, audioRef, showToast, 'Sleep timer: audio gepauzeerd.')
      })
      expect(result.current.sleepEndsAt).toBeGreaterThan(Date.now())

      act(() => { vi.advanceTimersByTime(60 * 1000 + 10) })

      expect(audio.pause).toHaveBeenCalledOnce()
      expect(onExpire).toHaveBeenCalledOnce()
      expect(showToast).toHaveBeenCalledWith('Sleep timer: audio gepauzeerd.', 'info')
      expect(result.current.sleepEndsAt).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
