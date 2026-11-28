import { createRef } from 'react'
import type { ComponentProps } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PlayerSection from './PlayerSection'
import { I18nProvider } from '../lib/i18n'
import type { Station } from '../types/station'

const station: Station = {
  stationuuid: 's1',
  name: 'Jazz NL',
  country: 'Netherlands',
  state: '',
  favicon: '',
  url_resolved: 'https://stream.example/jazz',
  language: 'dutch',
  tags: 'jazz',
  votes: 10,
  clickcount: 15,
  lastcheckok: 1,
  geo_lat: 52.37,
  geo_long: 4.9,
}

function renderPlayer(overrides: Partial<ComponentProps<typeof PlayerSection>> = {}) {
  const onRetryLoad = vi.fn()
  const props: ComponentProps<typeof PlayerSection> = {
    selectedStation: station,
    audioRef: createRef<HTMLAudioElement>(),
    isAudioPlaying: false,
    isCastActive: false,
    isBuffering: false,
    autoPlayBlocked: false,
    volume: 0.4,
    onVolumeChange: vi.fn(),
    sleepEndsAt: null,
    favoriteIdSet: new Set<string>(),
    filteredRecentlyPlayed: [],
    fallbackMessage: null,
    recoveryMessage: null,
    error: null,
    onRetryLoad,
    toast: null,
    importInputRef: createRef<HTMLInputElement>(),
    onToggleFavorite: vi.fn(),
    onSelectStation: vi.fn(),
    onCanPlay: vi.fn(),
    onPlaying: vi.fn(),
    onWaiting: vi.fn(),
    onCanPlayThrough: vi.fn(),
    onPause: vi.fn(),
    onError: vi.fn(),
    onEnsureAudioContext: vi.fn(),
    onRetryPlayback: vi.fn(),
    onCastPause: vi.fn(),
    onCastPlay: vi.fn(),
    onSleepTimer: vi.fn(),
    onDismissToast: vi.fn(),
    onExportFavorites: vi.fn(),
    onTriggerImport: vi.fn(),
    onImportFavorites: vi.fn(),
    ...overrides,
  }

  render(
    <I18nProvider>
      <PlayerSection {...props} />
    </I18nProvider>,
  )

  return { onRetryLoad, props }
}

describe('PlayerSection', () => {
  beforeEach(() => {
    localStorage.setItem('radio-locale', 'nl')
  })

  it('keeps the player mounted on load error and exposes a retry action', () => {
    const { onRetryLoad } = renderPlayer({ error: 'Kan stations niet laden.' })

    expect(screen.getByRole('alert')).toHaveTextContent('Kan stations niet laden.')
    expect(screen.getByRole('heading', { name: 'Jazz NL' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Probeer opnieuw' }))
    expect(onRetryLoad).toHaveBeenCalledOnce()
  })

  it('routes play/pause through Cast when a Cast session is active', () => {
    const { props } = renderPlayer({ isCastActive: true })

    fireEvent.click(screen.getByRole('button', { name: 'Afspelen' }))
    expect(props.onCastPlay).toHaveBeenCalledOnce()
    expect(props.onEnsureAudioContext).not.toHaveBeenCalled()
  })
})
