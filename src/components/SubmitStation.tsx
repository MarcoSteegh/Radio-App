import { useId, useRef, useActionState } from 'react'
import { findStationByUrl, submitStation } from '../lib/apiClient'
import { trackEvent } from '../lib/observability'
import { useModalFocus } from '../hooks/useModalFocus'
import { useI18n } from '../lib/useI18n'

type Props = {
  onClose: () => void
}

type ActionResult = {
  status: 'idle' | 'success' | 'duplicate' | 'error'
}

const initialResult: ActionResult = { status: 'idle' }

function validateUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

function getString(formData: FormData, key: string): string {
  return (formData.get(key) as string | null) ?? ''
}

export default function SubmitStation({ onClose }: Props) {
  const { t } = useI18n()
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement | null>(null)
  const nameInputRef = useRef<HTMLInputElement | null>(null)
  useModalFocus(panelRef, onClose, nameInputRef)

  const [result, submitAction, isPending] = useActionState(
    async (_prev: ActionResult, formData: FormData): Promise<ActionResult> => {
      const urlResolved = getString(formData, 'url_resolved').trim()

      if (!validateUrl(urlResolved)) {
        return { status: 'error' }
      }

      try {
        const existing = await findStationByUrl(urlResolved)
        if (existing) {
          trackEvent('submit_station_duplicate', { url: urlResolved })
          return { status: 'duplicate' }
        }

        const country = getString(formData, 'country').trim()
        await submitStation({
          name: getString(formData, 'name').trim().slice(0, 400),
          url_resolved: urlResolved.slice(0, 500),
          country: country.slice(0, 100),
          language: getString(formData, 'language').trim().slice(0, 200),
          tags: getString(formData, 'tags').trim().slice(0, 500),
          favicon: getString(formData, 'favicon').trim().slice(0, 500),
          user_note: getString(formData, 'user_note').trim().slice(0, 500),
        })

        trackEvent('submit_station', {
          country,
          hasFavicon: Boolean(getString(formData, 'favicon').trim()),
        })

        return { status: 'success' }
      } catch {
        return { status: 'error' }
      }
    },
    initialResult,
  )

  return (
    <div
      className="submit-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      ref={panelRef}
      tabIndex={-1}
    >
      <div className="submit-panel">
        <button
          type="button"
          className="submit-close"
          onClick={onClose}
          aria-label={t('submit.close')}
        >
          ✕
        </button>

        <p className="eyebrow">{t('submit.eyebrow')}</p>
        <h2 className="submit-title" id={titleId}>{t('submit.title')}</h2>
        <p className="submit-desc">{t('submit.description')}</p>

        {result.status === 'success' ? (
          <div className="submit-result submit-result--success">
            <p>{t('submit.success')}</p>
            <button type="button" className="secondary-btn" onClick={onClose}>
              {t('submit.close')}
            </button>
          </div>
        ) : (
          <form action={submitAction} noValidate>
            <div className="submit-fields">
              <label className="submit-label">
                {t('submit.nameLabel')}
                <input
                  ref={nameInputRef}
                  className="submit-input"
                  name="name"
                  required
                  maxLength={400}
                  placeholder={t('submit.namePlaceholder')}
                />
              </label>

              <label className="submit-label">
                {t('submit.urlLabel')}
                <input
                  className="submit-input"
                  type="url"
                  name="url_resolved"
                  required
                  maxLength={500}
                  placeholder={t('submit.urlPlaceholder')}
                />
              </label>

              <div className="submit-row">
                <label className="submit-label">
                  {t('submit.countryLabel')}
                  <input
                    className="submit-input"
                    name="country"
                    maxLength={100}
                    placeholder={t('submit.countryPlaceholder')}
                  />
                </label>

                <label className="submit-label">
                  {t('submit.languageLabel')}
                  <input
                    className="submit-input"
                    name="language"
                    maxLength={200}
                    placeholder={t('submit.languagePlaceholder')}
                  />
                </label>
              </div>

              <label className="submit-label">
                {t('submit.tagsLabel')}
                <input
                  className="submit-input"
                  name="tags"
                  maxLength={500}
                  placeholder={t('submit.tagsPlaceholder')}
                />
              </label>

              <label className="submit-label">
                {t('submit.faviconLabel')}
                <input
                  className="submit-input"
                  type="url"
                  name="favicon"
                  maxLength={500}
                  placeholder={t('submit.faviconPlaceholder')}
                />
              </label>

              <label className="submit-label">
                {t('submit.noteLabel')}
                <textarea
                  className="submit-input submit-textarea"
                  name="user_note"
                  maxLength={500}
                  rows={3}
                  placeholder={t('submit.notePlaceholder')}
                />
              </label>
            </div>

            {result.status === 'duplicate' && (
              <p className="submit-error">{t('submit.duplicateError')}</p>
            )}
            {result.status === 'error' && (
              <p className="submit-error">{t('submit.urlError')}</p>
            )}

            <div className="submit-actions">
              <button
                type="button"
                className="secondary-btn"
                onClick={onClose}
                disabled={isPending}
              >
                {t('submit.cancel')}
              </button>
              <button type="submit" disabled={isPending}>
                {isPending ? t('submit.submitting') : t('submit.submit')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
