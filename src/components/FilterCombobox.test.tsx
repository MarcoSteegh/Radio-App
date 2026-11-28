import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '../lib/i18n'
import FilterCombobox from './FilterCombobox'

function renderCombobox() {
  const onChange = vi.fn()
  render(
    <I18nProvider>
      <FilterCombobox
        label="Land"
        value="all"
        options={['Nederland', 'Duitsland']}
        allLabel="Alle landen"
        onChange={onChange}
      />
    </I18nProvider>,
  )
  return { onChange, trigger: screen.getByRole('button', { name: 'Land' }) }
}

function openCombobox() {
  const trigger = screen.getByRole('button', { name: 'Land' })
  fireEvent.click(trigger)
  const input = screen.getByRole('combobox', { name: 'Land' })
  const listbox = screen.getByRole('listbox', { name: 'Land' })
  return { trigger, input, listbox }
}

describe('FilterCombobox', () => {
  it('opens with focus in the search input and wires ARIA attributes', () => {
    renderCombobox()
    const { trigger, input, listbox } = openCombobox()

    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-expanded', 'true')
    expect(input).toHaveAttribute('aria-controls', listbox.id)
    expect(input).toHaveAttribute('aria-autocomplete', 'list')
    expect(input).not.toHaveAttribute('aria-activedescendant')

    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(3)
    for (const option of options) {
      expect(option.id).toBeTruthy()
      expect(option).toHaveAttribute('aria-selected')
    }
  })

  it('supports arrow wrapping, Home/End and Enter selection while Space stays text input', () => {
    const { onChange } = renderCombobox()
    const { trigger, input } = openCombobox()
    const [allOption, firstOption, lastOption] = screen.getAllByRole('option')
    if (!allOption || !firstOption || !lastOption) {
      throw new Error('Expected the combobox to render three options.')
    }

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input).toHaveAttribute('aria-activedescendant', allOption.id)

    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(input).toHaveAttribute('aria-activedescendant', lastOption.id)

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input).toHaveAttribute('aria-activedescendant', allOption.id)

    fireEvent.keyDown(input, { key: 'End' })
    expect(input).toHaveAttribute('aria-activedescendant', lastOption.id)

    fireEvent.keyDown(input, { key: 'Home' })
    expect(input).toHaveAttribute('aria-activedescendant', allOption.id)

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input).toHaveAttribute('aria-activedescendant', firstOption.id)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('Nederland')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    openCombobox()
    const search = screen.getByRole('combobox', { name: 'Land' })
    fireEvent.keyDown(search, { key: 'End' })
    fireEvent.keyDown(search, { key: ' ' })
    // Space is a search character ("New..."), not a commit key.
    expect(onChange).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith('Duitsland')
  })

  it('resets the active option when the search changes and closes on Escape', () => {
    const { trigger } = renderCombobox()
    const { input } = openCombobox()

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input).toHaveAttribute('aria-activedescendant')

    fireEvent.change(input, { target: { value: 'Dui' } })
    expect(input).not.toHaveAttribute('aria-activedescendant')
    expect(screen.getAllByRole('option')).toHaveLength(2)

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('moves to the first matching option after typing a search term', () => {
    const { onChange } = renderCombobox()
    const { input } = openCombobox()

    fireEvent.change(input, { target: { value: 'Dui' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'Duitsland' }).id)

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('Duitsland')
  })

  it('keeps mouse selection working', () => {
    const { onChange } = renderCombobox()
    openCombobox()

    fireEvent.click(screen.getByRole('option', { name: 'Duitsland' }))
    expect(onChange).toHaveBeenCalledWith('Duitsland')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })
})
