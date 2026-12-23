'use client'

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { copyText } from '@/lib/browser-files'
import { useToast } from '@/stores/toast'

export interface ProfileDotsMenuProps {
  /** Full account ID copied by the first item (`Nickname#TAG`). */
  readonly accountId: string
  readonly nickname: string
  /** Whether the details region below the card is currently open. */
  readonly moreOpen: boolean
  readonly onToggleMore: () => void
}

/**
 * Three-dot profile options menu (references 14/45-47/52-53).
 *
 * The resting look is the plain 22px pixel dots glyph. The button keeps a
 * 44px touch target through negative margins, so it adds no visual weight.
 * Keyboard: Enter/Space/ArrowDown opens the menu and moves focus to the first
 * item, ArrowUp/ArrowDown/Home/End move between items, Escape closes it and
 * returns focus to the trigger, and a pointer press outside closes it.
 */
export function ProfileDotsMenu({
  accountId,
  nickname,
  moreOpen,
  onToggleMore,
}: ProfileDotsMenuProps) {
  const { push } = useToast()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (!open) return
    itemRefs.current[0]?.focus()
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function close(returnFocus: boolean) {
    setOpen(false)
    if (returnFocus) triggerRef.current?.focus()
  }

  async function handleCopy() {
    const copied = await copyText(accountId)
    close(true)
    push(
      copied ? 'Account ID copied.' : 'Couldn\u2019t copy automatically. Select the tag instead.',
      copied ? undefined : { tone: 'danger' },
    )
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = itemRefs.current.filter((item): item is HTMLButtonElement => item !== null)
    if (items.length === 0) return
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      items[(index + 1) % items.length]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      items[(index - 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      items[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      items[items.length - 1]?.focus()
    } else if (event.key === 'Tab') {
      setOpen(false)
    }
  }

  return (
    <div className="profile-dots" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="profile-dots__trigger"
        aria-label="Profile options"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? 'profile-options-menu' : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault()
            setOpen(true)
          }
        }}
      >
        <PixelIcon name="dots" size={22} />
      </button>
      {open ? (
        <div
          id="profile-options-menu"
          className="profile-dots__menu"
          role="menu"
          aria-label="Profile options"
          onKeyDown={onMenuKeyDown}
        >
          <button
            ref={(element) => {
              itemRefs.current[0] = element
            }}
            type="button"
            role="menuitem"
            className="profile-dots__item"
            onClick={() => {
              void handleCopy()
            }}
          >
            <PixelIcon name="copy" size={15} />
            Copy account ID
          </button>
          <button
            ref={(element) => {
              itemRefs.current[1] = element
            }}
            type="button"
            role="menuitem"
            className="profile-dots__item"
            aria-expanded={moreOpen}
            aria-controls="more-about"
            onClick={() => {
              setOpen(false)
              triggerRef.current?.focus()
              onToggleMore()
            }}
          >
            <PixelIcon name="chevronDown" size={15} />
            {moreOpen ? `Hide details about ${nickname}` : `More about ${nickname}`}
          </button>
        </div>
      ) : null}
    </div>
  )
}
