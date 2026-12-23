'use client'

import { useId, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { HOBBY_LIMIT, type NormalizedHobby } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { INTEREST_ICONS } from '@/lib/qa-fixture'
import { addHobbies, removeHobby, splitPastedHobbies } from '@/lib/signup'

export interface InterestChoice {
  readonly slug: string
  readonly label: string
  readonly category?: string
}

export interface HobbyChoice {
  readonly slug: string
  readonly label: string
  readonly tag: string
}

export interface InterestHobbyEditorProps {
  /** Catalog interests to choose from. */
  readonly interestOptions: readonly InterestChoice[]
  /** Selected interest slugs. */
  readonly selectedInterests: readonly string[]
  readonly onInterestsChange: (slugs: string[]) => void
  /** Committed hobbies with their normalised keys. */
  readonly hobbies: readonly NormalizedHobby[]
  readonly onHobbiesChange: (hobbies: NormalizedHobby[]) => void
  /** Autocomplete suggestions (catalog hobby tags such as `#Gardening`). */
  readonly hobbySuggestions?: readonly HobbyChoice[]
  readonly interestsLoading?: boolean
  readonly interestsError?: string | null
  readonly onRetryInterests?: () => void
  readonly disabled?: boolean
  /** Prefix for generated element ids (stable per instance). */
  readonly idPrefix?: string
}

const MAX_SUGGESTIONS = 8

function suggestionTerm(hobby: HobbyChoice): string {
  return hobby.tag.normalize('NFKC').replace(/^#+/u, '').toLocaleLowerCase('en-US')
}

/**
 * Interest and hobby editor (Phase 06, P06.03; reference 42).
 *
 * - Interests are multi-select chips with icons and `aria-pressed`.
 * - Hobbies are typed hashtags: Enter adds, suggestions autocomplete,
 *   pasting several adds them all, each chip can be removed, and duplicates
 *   are rejected on the Unicode-normalised key (NFKC + case fold).
 * - Both sets may be empty; nothing here requires a selection.
 *
 * Built to be reused unchanged by the Phase 08 settings screen.
 */
export function InterestHobbyEditor({
  interestOptions,
  selectedInterests,
  onInterestsChange,
  hobbies,
  onHobbiesChange,
  hobbySuggestions = [],
  interestsLoading = false,
  interestsError = null,
  onRetryInterests,
  disabled = false,
  idPrefix,
}: InterestHobbyEditorProps) {
  const generated = useId()
  const base = idPrefix ?? `signup-editor-${generated}`
  const inputId = `${base}-hobby`
  const listboxId = `${base}-hobby-list`
  const errorId = `${base}-hobby-error`
  const hintId = `${base}-hobby-hint`

  const [input, setInput] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)

  const query = input.normalize('NFKC').replace(/^#+/u, '').trim().toLocaleLowerCase('en-US')

  const suggestions = useMemo(() => {
    const chosen = new Set(hobbies.map((hobby) => hobby.key))
    const remaining = hobbySuggestions.filter((hobby) => !chosen.has(suggestionTerm(hobby)))
    const matched = query
      ? remaining.filter((hobby) => suggestionTerm(hobby).includes(query))
      : remaining
    // Prefix matches first, then alphabetical.
    const sorted = [...matched].sort((a, b) => {
      const aTerm = suggestionTerm(a)
      const bTerm = suggestionTerm(b)
      const aPrefix = aTerm.startsWith(query) ? 0 : 1
      const bPrefix = bTerm.startsWith(query) ? 0 : 1
      return aPrefix - bPrefix || aTerm.localeCompare(bTerm)
    })
    return sorted.slice(0, MAX_SUGGESTIONS)
  }, [hobbySuggestions, hobbies, query])

  const showList = open && !disabled && suggestions.length > 0

  function toggleInterest(slug: string) {
    if (disabled) return
    onInterestsChange(
      selectedInterests.includes(slug)
        ? selectedInterests.filter((item) => item !== slug)
        : [...selectedInterests, slug],
    )
  }

  function commit(rawInputs: readonly string[], clearInput: boolean) {
    const result = addHobbies(hobbies, rawInputs, HOBBY_LIMIT)
    if (result.added > 0) onHobbiesChange(result.hobbies)
    setError(result.error)
    if (clearInput) setInput('')
    setOpen(false)
    setActiveIndex(-1)
    return result.added
  }

  function commitSuggestion(hobby: HobbyChoice) {
    commit([hobby.tag], true)
    inputRef.current?.focus()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) {
        setOpen(true)
        setActiveIndex(suggestions.length > 0 ? 0 : -1)
        return
      }
      if (suggestions.length === 0) return
      setActiveIndex((index) => (index + 1) % suggestions.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        setOpen(true)
        setActiveIndex(suggestions.length > 0 ? suggestions.length - 1 : -1)
        return
      }
      if (suggestions.length === 0) return
      setActiveIndex((index) => (index <= 0 ? suggestions.length - 1 : index - 1))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const active = showList ? suggestions[activeIndex] : undefined
      if (active) {
        commitSuggestion(active)
        return
      }
      if (!input.trim()) return
      commit([input], true)
      return
    }
    if (event.key === 'Escape') {
      if (open) {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        setActiveIndex(-1)
      }
      return
    }
    if (event.key === 'Backspace' && input === '' && hobbies.length > 0) {
      const last = hobbies[hobbies.length - 1]
      if (last) onHobbiesChange(removeHobby(hobbies, last.key))
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData('text/plain')
    const tokens = splitPastedHobbies(text)
    // A single token behaves like typing it; several tokens are all added.
    if (tokens.length <= 1) return
    event.preventDefault()
    commit(tokens, true)
  }

  const activeOption = showList ? suggestions[activeIndex] : undefined

  return (
    <>
      <div className="signup-editor__interests">
        {interestOptions.length > 0 ? (
          <div className="signup__chips" role="group" aria-label="Interests">
            {interestOptions.map((interest) => {
              const selected = selectedInterests.includes(interest.slug)
              const icon = INTEREST_ICONS[interest.slug]
              return (
                <button
                  key={interest.slug}
                  type="button"
                  className={selected ? 'tag sel' : 'tag'}
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => toggleInterest(interest.slug)}
                >
                  {icon ? <PixelIcon name={icon} size={15} /> : null}
                  {interest.label}
                </button>
              )
            })}
          </div>
        ) : interestsLoading ? (
          <small role="status">{'Loading interests\u2026'}</small>
        ) : interestsError ? (
          <div className="signup-editor__status">
            <small role="alert">
              {interestsError} You can still continue and add them later from your profile.
            </small>
            {onRetryInterests ? (
              <button
                type="button"
                className="signup__textlink signup-editor__retry"
                onClick={onRetryInterests}
              >
                <small className="red">Try again</small>
              </button>
            ) : null}
          </div>
        ) : (
          <small>No interests are available right now. You can continue without picking any.</small>
        )}
      </div>

      <div className="field">
        <label className="field__label" htmlFor={inputId}>
          Hobbies
        </label>
        <div className="combo">
          <div
            className="input"
            data-invalid={error ? 'true' : undefined}
            data-disabled={disabled ? 'true' : undefined}
          >
            <PixelIcon name="sliders" size={19} />
            <input
              ref={inputRef}
              id={inputId}
              className="input__field"
              type="text"
              role="combobox"
              autoComplete="off"
              spellCheck={false}
              aria-expanded={showList}
              aria-controls={listboxId}
              aria-autocomplete="list"
              aria-activedescendant={activeOption ? `${listboxId}-${activeIndex}` : undefined}
              aria-invalid={error ? true : undefined}
              aria-describedby={[error ? errorId : null, hintId].filter(Boolean).join(' ')}
              placeholder="Type a #hobby and press Enter"
              disabled={disabled}
              value={input}
              onChange={(event) => {
                setInput(event.target.value)
                setError(null)
                setOpen(true)
                setActiveIndex(-1)
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onFocus={() => setOpen(true)}
              onBlur={() => {
                setOpen(false)
                setActiveIndex(-1)
              }}
            />
          </div>
          {showList ? (
            <div className="combo__anchor">
              <ul
                id={listboxId}
                role="listbox"
                className="combo__list"
                aria-label="Hobby suggestions"
              >
                {suggestions.map((suggestion, index) => (
                  <li
                    key={suggestion.slug}
                    id={`${listboxId}-${index}`}
                    role="option"
                    aria-selected={index === activeIndex}
                    data-active={index === activeIndex ? 'true' : undefined}
                    className="combo__option"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => commitSuggestion(suggestion)}
                  >
                    <span>{suggestion.tag}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <span className="sr-only" role="status">
            {showList
              ? `${suggestions.length} hobby ${suggestions.length === 1 ? 'suggestion' : 'suggestions'} available.`
              : ''}
          </span>
        </div>
        <span id={hintId} className="sr-only">
          Press Enter to add a hobby. Paste several hobbies to add them together.
        </span>
        {error ? (
          <span id={errorId} className="field__error" role="alert">
            {error}
          </span>
        ) : null}
      </div>

      {hobbies.length > 0 ? (
        <div className="signup__chips" role="list" aria-label="Your hobbies">
          {hobbies.map((hobby) => (
            <span key={hobby.key} className="tag sel signup__hobby" role="listitem">
              <span>{hobby.tag}</span>
              {/*
                Reference 42 renders a selected hobby as "#Gardening x": the
                remove control is the trailing " x" itself (mono space + x),
                so the resting chip measures the same as the approved render.
                aria-label keeps the accessible name descriptive.
              */}
              <button
                type="button"
                className="signup__hobby-remove"
                aria-label={`Remove ${hobby.tag}`}
                disabled={disabled}
                onClick={() => onHobbiesChange(removeHobby(hobbies, hobby.key))}
              >
                {' \u00D7'}
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </>
  )
}
