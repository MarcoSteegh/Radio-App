import { fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useModalFocus } from './useModalFocus'

function Dialog({ onClose }: { onClose: () => void }) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  useModalFocus(panelRef, onClose, inputRef)

  return (
    <div ref={panelRef} role="dialog" aria-modal="true" tabIndex={-1}>
      <button type="button">Close</button>
      <input ref={inputRef} aria-label="Name" />
      <button type="button">Save</button>
    </div>
  )
}

function renderDialog() {
  const onClose = vi.fn()
  const opener = document.createElement('button')
  document.body.appendChild(opener)
  opener.focus()

  const view = render(<Dialog onClose={onClose} />)
  return { ...view, onClose, opener }
}

describe('useModalFocus', () => {
  it('moves initial focus into the dialog and traps Tab in both directions', () => {
    const { opener } = renderDialog()
    const input = screen.getByLabelText('Name')
    const close = screen.getByRole('button', { name: 'Close' })
    const save = screen.getByRole('button', { name: 'Save' })

    expect(input).toHaveFocus()

    close.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(save).toHaveFocus()

    save.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(close).toHaveFocus()

    expect(opener).not.toHaveFocus()
  })

  it('closes on Escape and restores focus to the previously focused element', () => {
    const { onClose, opener, unmount } = renderDialog()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    unmount()
    expect(opener).toHaveFocus()
  })
})
