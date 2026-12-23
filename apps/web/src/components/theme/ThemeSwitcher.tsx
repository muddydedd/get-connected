'use client'

import type { KeyboardEvent } from 'react'
import { useEffect, useId, useRef, useState } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { cn } from '@/lib/cn'
import { THEMES, themeLabel, themeMeta } from '@/lib/preferences'
import { useAppearanceStore } from '@/stores/appearance'

export interface ThemeSwitcherProps {
  className?: string
}

/**
 * Keyboard-accessible theme switcher (Phase 04, P04.03).
 *
 * The trigger is the 18px moon glyph from the reference header inside a 44px
 * hit area (the negative margins keep the resting layout identical). The
 * popup is a radio group: Enter/Space/ArrowDown opens it and focuses the
 * checked theme; Up/Down/Left/Right move focus and select immediately (so
 * the change is visible and remembered at once); Home/End jump to the ends;
 * Escape closes it and returns focus to the trigger; Tab closes it and moves
 * on; a pointer press outside closes it. Each option shows the theme's
 * preview swatch from reference 21.
 */
export function ThemeSwitcher({ className }: ThemeSwitcherProps) {
  const theme = useAppearanceStore((state) => state.theme)
  const setTheme = useAppearanceStore((state) => state.setTheme)
  const [open, setOpen] = useState(false)
  const [focusIndex, setFocusIndex] = useState(0)

  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const labelId = useId()
  const popupId = useId()

  function openMenu() {
    const currentIndex = Math.max(
      0,
      THEMES.findIndex((item) => item.key === theme),
    )
    setFocusIndex(currentIndex)
    setOpen(true)
  }

  function closeMenu(returnFocus: boolean) {
    setOpen(false)
    if (returnFocus) triggerRef.current?.focus()
  }

  // Move focus to the active option whenever the popup opens or the active
  // index changes while it is open.
  useEffect(() => {
    if (open) optionRefs.current[focusIndex]?.focus()
  }, [open, focusIndex])

  // A pointer press outside the switcher closes the popup.
  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      openMenu()
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      closeMenu(false)
    }
  }

  function moveTo(index: number) {
    const count = THEMES.length
    const next = ((index % count) + count) % count
    const option = THEMES[next]
    if (!option) return
    setFocusIndex(next)
    setTheme(option.key)
  }

  function handlePopupKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowRight':
        event.preventDefault()
        moveTo(focusIndex + 1)
        return
      case 'ArrowUp':
      case 'ArrowLeft':
        event.preventDefault()
        moveTo(focusIndex - 1)
        return
      case 'Home':
        event.preventDefault()
        moveTo(0)
        return
      case 'End':
        event.preventDefault()
        moveTo(THEMES.length - 1)
        return
      case 'Escape':
        event.preventDefault()
        event.stopPropagation()
        closeMenu(true)
        return
      case 'Tab':
        // Let focus move naturally, but do not leave the popup behind.
        setOpen(false)
        return
      default:
    }
  }

  return (
    <div ref={rootRef} className={cn('theme-switch', className)}>
      <button
        ref={triggerRef}
        type="button"
        className="icon-btn icon-btn--head"
        aria-label={`Change theme. Current theme: ${themeLabel(theme)}`}
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        onClick={() => {
          if (open) closeMenu(false)
          else openMenu()
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <PixelIcon name="moon" size={18} />
      </button>

      {open ? (
        <div
          id={popupId}
          className="theme-switch__pop"
          role="radiogroup"
          aria-labelledby={labelId}
          onKeyDown={handlePopupKeyDown}
        >
          <small id={labelId} className="theme-switch__label">
            Theme
          </small>
          {THEMES.map((option, index) => {
            const checked = option.key === theme
            return (
              <button
                key={option.key}
                ref={(element) => {
                  optionRefs.current[index] = element
                }}
                type="button"
                role="radio"
                aria-checked={checked}
                tabIndex={index === focusIndex ? 0 : -1}
                className="theme-option"
                onClick={() => {
                  setTheme(option.key)
                  setFocusIndex(index)
                }}
                onFocus={() => setFocusIndex(index)}
              >
                <span
                  className="theme-swatch"
                  style={{ background: option.swatch, color: option.swatchIcon }}
                  aria-hidden="true"
                >
                  <PixelIcon
                    name={themeMeta(option.key).icon === 'sun' ? 'sun' : 'moon'}
                    size={16}
                  />
                </span>
                <span>{option.label}</span>
                {checked ? (
                  <span className="theme-option__state" aria-hidden="true">
                    Active
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
