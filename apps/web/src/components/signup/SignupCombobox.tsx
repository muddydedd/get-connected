'use client'

import { useRef, useState, type KeyboardEvent } from 'react'
import { PixelIcon, type IconName } from '@/components/PixelIcon'
import type { SearchOption } from '@/lib/use-signup-catalog'

export interface SignupComboboxProps {
  id: string
  label: string
  icon: IconName
  value: string
  onValueChange: (text: string) => void
  options: readonly SearchOption[]
  selectedValue: string | null
  onSelect: (option: SearchOption) => void
  open: boolean
  onOpenChange: (open: boolean) => void
  loading?: boolean
  failed?: boolean
  onRetry?: () => void
  emptyText?: string
  failureText?: string
  placeholder?: string
  error?: string
  disabled?: boolean
  hint?: string
}

/**
 * Searchable catalog combobox for the signup journey (Phase 06, reference 41).
 *
 * At rest it is the reference `.input`: a 19px leading icon, the chosen value
 * (or typed query) and a 19px chevron. Opening it reveals the shared
 * `.combo__list` panel with server-side results; loading, empty and failure
 * states are all announced and a failed search can be retried. The search is
 * driven by the parent (`open` + `useCatalogSearch`) so the input stays a
 * normal controlled field inside the step form.
 */
export function SignupCombobox({
  id,
  label,
  icon,
  value,
  onValueChange,
  options,
  selectedValue,
  onSelect,
  open,
  onOpenChange,
  loading = false,
  failed = false,
  onRetry,
  emptyText = 'Nothing matches that search.',
  failureText = 'Couldn\u2019t load the list. Check your connection and try again.',
  placeholder,
  error,
  disabled = false,
  hint,
}: SignupComboboxProps) {
  const listId = `${id}-list`
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  const inputRef = useRef<HTMLInputElement>(null)
  const [activeIndex, setActiveIndex] = useState(-1)

  const showPanel = open && !disabled
  const activeOption = showPanel ? options[activeIndex] : undefined

  function close() {
    onOpenChange(false)
    setActiveIndex(-1)
  }

  function choose(option: SearchOption) {
    onSelect(option)
    onOpenChange(false)
    setActiveIndex(-1)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) {
        onOpenChange(true)
        setActiveIndex(options.length > 0 ? 0 : -1)
        return
      }
      if (options.length === 0) return
      setActiveIndex((index) => (index + 1) % options.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        onOpenChange(true)
        setActiveIndex(options.length > 0 ? options.length - 1 : -1)
        return
      }
      if (options.length === 0) return
      setActiveIndex((index) => (index <= 0 ? options.length - 1 : index - 1))
      return
    }
    if (event.key === 'Enter') {
      if (showPanel && activeOption) {
        event.preventDefault()
        choose(activeOption)
      }
      return
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }

  const describedBy =
    [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <div className="combo">
        <div
          className="input"
          data-invalid={error ? 'true' : undefined}
          data-disabled={disabled ? 'true' : undefined}
        >
          <PixelIcon name={icon} size={19} />
          <input
            ref={inputRef}
            id={id}
            className="input__field"
            type="text"
            role="combobox"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            aria-expanded={showPanel}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeOption ? `${listId}-${activeIndex}` : undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            placeholder={placeholder}
            disabled={disabled}
            value={value}
            onChange={(event) => {
              onValueChange(event.target.value)
              if (!open) onOpenChange(true)
              setActiveIndex(-1)
            }}
            onFocus={() => onOpenChange(true)}
            onClick={() => onOpenChange(true)}
            onBlur={close}
            onKeyDown={handleKeyDown}
          />
          <button
            type="button"
            className="signup__chevron"
            aria-label={open ? `Hide ${label} options` : `Show ${label} options`}
            tabIndex={-1}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              inputRef.current?.focus()
              onOpenChange(!open)
              setActiveIndex(-1)
            }}
          >
            <PixelIcon name="chevronDown" size={19} />
          </button>
        </div>

        {showPanel ? (
          <div className="combo__anchor">
            {failed ? (
              <div id={listId} className="combo__list signup__combo-panel">
                <span className="combo__status" role="alert">
                  {failureText}
                </span>
                {onRetry ? (
                  <button
                    type="button"
                    className="signup__textlink"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={onRetry}
                  >
                    <small className="red">Try again</small>
                  </button>
                ) : null}
              </div>
            ) : options.length > 0 ? (
              <ul id={listId} role="listbox" className="combo__list" aria-label={label}>
                {options.map((option, index) => (
                  <li
                    key={option.value}
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={selectedValue === option.value}
                    data-active={index === activeIndex ? 'true' : undefined}
                    className="combo__option"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => choose(option)}
                  >
                    <span>{option.label}</span>
                    {option.meta ? <span className="combo__option-meta">{option.meta}</span> : null}
                  </li>
                ))}
              </ul>
            ) : loading ? (
              <div id={listId} className="combo__list signup__combo-panel" role="status">
                <span className="combo__status">{'Searching\u2026'}</span>
              </div>
            ) : (
              <div id={listId} className="combo__list signup__combo-panel" role="status">
                <span className="combo__status">{emptyText}</span>
              </div>
            )}
          </div>
        ) : null}
      </div>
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
