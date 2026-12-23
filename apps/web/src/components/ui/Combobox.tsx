'use client'

import type { KeyboardEvent, ReactNode } from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import { PixelIcon, type IconName } from '@/components/PixelIcon'

export interface ComboboxOption {
  readonly value: string
  readonly label: string
  /** Secondary line (for example a short name or location). */
  readonly meta?: string
  /** Extra search terms that are not shown. */
  readonly keywords?: string
}

export interface ComboboxProps {
  options: readonly ComboboxOption[]
  value: string | null
  onChange: (value: string | null) => void
  label: ReactNode
  hideLabel?: boolean
  placeholder?: string
  hint?: ReactNode
  error?: string
  emptyText?: string
  loading?: boolean
  loadingText?: string
  disabled?: boolean
  leadingIcon?: IconName
  /** Upper bound on rendered options (default 50). */
  limit?: number
  className?: string
  id?: string
  /** Submitted with a surrounding form when provided. */
  name?: string
  /** Receives the raw query text, e.g. for a server-side search in a later phase. */
  onQueryChange?: (query: string) => void
}

/**
 * Filters options by a case-insensitive substring match over the label, meta
 * and keywords. Unicode-aware (Bangla labels match Bangla queries).
 */
export function filterOptions(
  options: readonly ComboboxOption[],
  query: string,
  limit = 50,
): ComboboxOption[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return options.slice(0, limit)
  const matched = options.filter((option) =>
    `${option.label} ${option.meta ?? ''} ${option.keywords ?? ''}`.toLowerCase().includes(needle),
  )
  return matched.slice(0, limit)
}

/**
 * Searchable combobox (Phase 04, P04.04), WAI-ARIA 1.2 "editable combobox
 * with list autocomplete": a text input with `role="combobox"` that owns a
 * listbox popup. Arrow keys move the active option, Enter selects it, Escape
 * closes the popup and returns focus to the input (the typed text stays),
 * typing filters the list and clears any previous selection. Options may be
 * long or contain Bangla text; they wrap instead of truncating.
 */
export function Combobox({
  options,
  value,
  onChange,
  label,
  hideLabel = false,
  placeholder,
  hint,
  error,
  emptyText = 'No matches found.',
  loading = false,
  loadingText = 'Searching…',
  disabled = false,
  leadingIcon = 'search',
  limit = 50,
  className,
  id,
  name,
  onQueryChange,
}: ComboboxProps) {
  const generatedId = useId()
  const inputId = id ?? `${generatedId}-combobox`
  const listboxId = `${inputId}-listbox`
  const hintId = `${inputId}-hint`
  const errorId = `${inputId}-error`

  const selected =
    value !== null ? (options.find((option) => option.value === value) ?? null) : null
  const [query, setQuery] = useState(selected?.label ?? '')
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)

  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const optionRefs = useRef<Array<HTMLLIElement | null>>([])

  // When the popup opens with a selection, show the full list rather than
  // filtering by the selected label itself.
  const filterText = selected && query === selected.label ? '' : query
  const filtered = useMemo(
    () => filterOptions(options, filterText, limit),
    [options, filterText, limit],
  )

  // Keep the text in sync when the selection changes from the outside (only
  // `value` triggers this; typing is never overwritten while the list is open).
  useEffect(() => {
    if (selected && selected.label !== query && !open) setQuery(selected.label)
  }, [value])

  // Close when focus or a pointer leaves the component.
  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  // Keep the active option visible while arrowing through a long list.
  useEffect(() => {
    if (!open || activeIndex < 0) return
    optionRefs.current[activeIndex]?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeIndex])

  const describedBy =
    [hint && !error ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined

  const optionId = (index: number) => `${listboxId}-option-${index}`

  function openList() {
    setOpen(true)
    setActiveIndex(-1)
  }

  function closeList(restoreSelection = true) {
    setOpen(false)
    setActiveIndex(-1)
    if (restoreSelection && selected) setQuery(selected.label)
  }

  function select(option: ComboboxOption) {
    setQuery(option.label)
    setOpen(false)
    setActiveIndex(-1)
    onChange(option.value)
    onQueryChange?.(option.label)
    inputRef.current?.focus()
  }

  function handleInput(next: string) {
    setQuery(next)
    setOpen(true)
    setActiveIndex(-1)
    onQueryChange?.(next)
    if (value !== null) onChange(null)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault()
        if (!open) {
          openList()
          return
        }
        if (filtered.length === 0) return
        setActiveIndex((index) => (index + 1) % filtered.length)
        return
      }
      case 'ArrowUp': {
        event.preventDefault()
        if (!open) {
          openList()
          return
        }
        if (filtered.length === 0) return
        setActiveIndex((index) => (index <= 0 ? filtered.length - 1 : index - 1))
        return
      }
      case 'Enter': {
        if (!open) return
        const option = filtered[activeIndex]
        if (option) {
          event.preventDefault()
          select(option)
        }
        return
      }
      case 'Escape': {
        if (!open) return
        // Keep Escape inside the combobox so a surrounding dialog stays open.
        event.preventDefault()
        event.stopPropagation()
        closeList()
        return
      }
      case 'Tab': {
        if (open) closeList()
        return
      }
      default:
        return
    }
  }

  const activeOption = open ? filtered[activeIndex] : undefined

  return (
    <div ref={rootRef} className={cn('field', className)}>
      <label className={cn('field__label', hideLabel && 'sr-only')} htmlFor={inputId}>
        {label}
      </label>
      <div className="combo">
        <div
          className="input combo__control"
          data-invalid={error ? 'true' : undefined}
          data-disabled={disabled ? 'true' : undefined}
        >
          {leadingIcon ? <PixelIcon name={leadingIcon} size={19} /> : null}
          <input
            ref={inputRef}
            id={inputId}
            className="input__field"
            type="text"
            role="combobox"
            autoComplete="off"
            spellCheck={false}
            aria-expanded={open}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={activeOption ? optionId(activeIndex) : undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            placeholder={placeholder}
            disabled={disabled}
            value={query}
            onChange={(event) => handleInput(event.target.value)}
            onKeyDown={handleKeyDown}
            onClick={() => {
              if (!open) openList()
            }}
          />
          <button
            type="button"
            className="combo__toggle"
            tabIndex={-1}
            aria-label={open ? 'Hide suggestions' : 'Show suggestions'}
            disabled={disabled}
            onClick={() => {
              if (open) closeList(false)
              else {
                openList()
                inputRef.current?.focus()
              }
            }}
          >
            <PixelIcon name="chevronDown" size={19} />
          </button>
        </div>

        {open ? (
          <div className="combo__anchor">
            <ul
              id={listboxId}
              role="listbox"
              className="combo__list"
              aria-label={typeof label === 'string' ? label : 'Suggestions'}
            >
              {loading ? (
                <li className="combo__status" role="presentation">
                  {loadingText}
                </li>
              ) : filtered.length === 0 ? (
                <li className="combo__status" role="presentation">
                  {emptyText}
                </li>
              ) : (
                filtered.map((option, index) => (
                  <li
                    key={option.value}
                    id={optionId(index)}
                    ref={(element) => {
                      optionRefs.current[index] = element
                    }}
                    role="option"
                    aria-selected={option.value === value}
                    data-active={index === activeIndex ? 'true' : undefined}
                    className="combo__option"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => select(option)}
                  >
                    <span>{option.label}</span>
                    {option.meta ? <span className="combo__option-meta">{option.meta}</span> : null}
                  </li>
                ))
              )}
            </ul>
          </div>
        ) : null}

        <span className="sr-only" role="status">
          {open
            ? loading
              ? loadingText
              : `${filtered.length} ${filtered.length === 1 ? 'result' : 'results'} available.`
            : ''}
        </span>
      </div>

      {name ? <input type="hidden" name={name} value={value ?? ''} /> : null}

      {hint && !error ? (
        <span id={hintId} className="field__hint">
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={errorId} className="field__error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  )
}
