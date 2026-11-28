import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useI18n } from '../lib/useI18n'

type FilterComboboxProps = {
  label: string
  value: string
  options: string[]
  allLabel: string
  onChange: (value: string) => void
}

type Option = {
  value: string
  label: string
  id: string
}

export default function FilterCombobox({ label, value, options, allLabel, onChange }: FilterComboboxProps) {
  const { t } = useI18n()
  const baseId = useId()
  const triggerId = `${baseId}-trigger`
  const searchId = `${baseId}-search`
  const listId = `${baseId}-list`
  const [isOpen, setIsOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [activeIndex, setActiveIndex] = useState(-1)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLUListElement | null>(null)

  const selectedLabel = value === 'all' ? allLabel : value

  const filtered = useMemo(() => {
    if (!search) return options
    const lower = search.toLowerCase()
    return options.filter((opt) => opt.toLowerCase().includes(lower))
  }, [options, search])

  const availableOptions = useMemo<Option[]>(
    () => [
      { value: 'all', label: allLabel, id: `${baseId}-option-all` },
      ...filtered.map((opt, index) => ({ value: opt, label: opt, id: `${baseId}-option-${index}` })),
    ],
    [allLabel, baseId, filtered],
  )

  const closeDropdown = (restoreFocus: boolean) => {
    setIsOpen(false)
    setActiveIndex(-1)
    if (restoreFocus) triggerRef.current?.focus()
  }

  const openDropdown = () => {
    setSearch('')
    setActiveIndex(-1)
    setIsOpen(true)
  }

  const selectOption = (nextValue: string) => {
    onChange(nextValue)
    closeDropdown(false)
  }

  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus()
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node
      if (triggerRef.current?.contains(target)) return
      if (listRef.current?.contains(target)) return
      if (inputRef.current?.contains(target)) return
      setIsOpen(false)
      setActiveIndex(-1)
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [isOpen])

  useEffect(() => {
    if (!isOpen || activeIndex < 0) return
    const option = listRef.current?.children[activeIndex]
    if (option && typeof option.scrollIntoView === 'function') {
      option.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIndex, isOpen])

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeDropdown(true)
      return
    }

    if (availableOptions.length === 0) return

    // With a search term, the first arrow-down should land on the first match.
    const firstMatchIndex = search ? Math.min(1, availableOptions.length - 1) : 0

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        setActiveIndex((current) => (current < 0 ? firstMatchIndex : (current + 1) % availableOptions.length))
        break
      case 'ArrowUp':
        event.preventDefault()
        setActiveIndex((current) => (current <= 0 ? availableOptions.length - 1 : current - 1))
        break
      case 'Home':
        event.preventDefault()
        setActiveIndex(0)
        break
      case 'End':
        event.preventDefault()
        setActiveIndex(availableOptions.length - 1)
        break
      case 'Enter': {
        event.preventDefault()
        const option = availableOptions[activeIndex >= 0 ? activeIndex : firstMatchIndex]
        if (option) {
          selectOption(option.value)
        }
        break
      }
      // Space stays a normal character in an editable combobox so multi-word
      // searches ("New York") can be typed; Enter commits the active option.
    }
  }

  return (
    <div className="combobox-wrapper">
      <label className="filter-label" htmlFor={triggerId}>{label}</label>
      <button
        ref={triggerRef}
        type="button"
        id={triggerId}
        className="combobox-trigger"
        onClick={() => isOpen ? closeDropdown(false) : openDropdown()}
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-haspopup="listbox"
        aria-label={label}
      >
        <span className="combobox-value">{selectedLabel}</span>
        <span className="combobox-chevron" aria-hidden="true">▾</span>
      </button>
      {isOpen && (
        <div className="combobox-dropdown">
          <input
            ref={inputRef}
            id={searchId}
            type="text"
            role="combobox"
            className="combobox-search"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setActiveIndex(-1)
            }}
            onKeyDown={handleKeyDown}
            placeholder={t('filter.searchPlaceholder')}
            aria-label={label}
            aria-expanded={isOpen}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeIndex >= 0 ? availableOptions[activeIndex]?.id : undefined}
          />
          <ul ref={listRef} id={listId} className="combobox-list" role="listbox" aria-label={label}>
            {availableOptions.map((option, index) => (
              <li
                key={option.id}
                id={option.id}
                className={`combobox-option ${option.value === value ? 'selected' : ''} ${index === activeIndex ? 'active' : ''}`}
                role="option"
                aria-selected={option.value === value}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => selectOption(option.value)}
              >
                {option.label}
              </li>
            ))}
            {filtered.length === 0 && (
              <li className="combobox-empty">{t('filter.noResults')}</li>
            )}
          </ul>
        </div>
      )}
    </div>
  )
}
