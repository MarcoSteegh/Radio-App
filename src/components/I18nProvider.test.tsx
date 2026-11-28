import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { I18nProvider } from '../lib/i18n'
import { useI18n } from '../lib/useI18n'

function Probe() {
  const { t, setLocale, locale } = useI18n()
  return (
    <div>
      <span data-testid="locale">{locale}</span>
      <span data-testid="plays">{t('list.plays', { count: '3' })}</span>
      <span data-testid="favorite">{t('player.favoriteAddFor', { name: 'Radio 2' })}</span>
      <button type="button" onClick={() => setLocale('en')}>EN</button>
      <button type="button" onClick={() => setLocale('de')}>DE</button>
    </div>
  )
}

describe('I18nProvider', () => {
  it('sets the document language initially and keeps it in sync with the locale', () => {
    window.localStorage.setItem('radio-locale', 'fr')
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    )

    expect(document.documentElement.lang).toBe('fr')

    fireEvent.click(screen.getByRole('button', { name: 'EN' }))
    expect(document.documentElement.lang).toBe('en')
    expect(window.localStorage.getItem('radio-locale')).toBe('en')
    expect(screen.getByTestId('plays')).toHaveTextContent('Played 3 times')

    fireEvent.click(screen.getByRole('button', { name: 'DE' }))
    expect(document.documentElement.lang).toBe('de')
    expect(window.localStorage.getItem('radio-locale')).toBe('de')
    expect(screen.getByTestId('favorite')).toHaveTextContent('Radio 2 zu Favoriten hinzufügen')
  })

  it('interpolates translated names and counts', () => {
    window.localStorage.setItem('radio-locale', 'nl')
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    )

    expect(screen.getByTestId('plays')).toHaveTextContent('3 keer gespeeld')
    expect(screen.getByTestId('favorite')).toHaveTextContent('Voeg Radio 2 toe aan favorieten')
  })
})
