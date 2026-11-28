import { useState, useEffect, useCallback, useRef } from 'react'

type ToastFn = (text: string, tone: 'info' | 'success' | 'error') => void

export function useSleepTimer(onExpire?: () => void) {
  const [sleepEndsAt, setSleepEndsAt] = useState<number | null>(null)
  const sleepTimerRef = useRef<number | null>(null)
  const onExpireRef = useRef(onExpire)

  useEffect(() => {
    onExpireRef.current = onExpire
  }, [onExpire])

  useEffect(() => {
    return () => {
      if (sleepTimerRef.current !== null) {
        window.clearTimeout(sleepTimerRef.current)
      }
    }
  }, [])

  const activateSleepTimer = useCallback((
    minutes: number,
    audioRef: React.RefObject<HTMLAudioElement | null>,
    showToast: ToastFn,
    expiredMessage: string,
  ) => {
    if (sleepTimerRef.current !== null) {
      window.clearTimeout(sleepTimerRef.current)
      sleepTimerRef.current = null
    }

    if (minutes <= 0) {
      setSleepEndsAt(null)
      return
    }

    const durationMs = minutes * 60 * 1000
    setSleepEndsAt(Date.now() + durationMs)

    sleepTimerRef.current = window.setTimeout(() => {
      audioRef.current?.pause()
      onExpireRef.current?.()
      setSleepEndsAt(null)
      showToast(expiredMessage, 'info')
      sleepTimerRef.current = null
    }, durationMs)
  }, [])

  return {
    sleepEndsAt,
    activateSleepTimer,
  }
}
