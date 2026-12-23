'use client'

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { PixelIcon, type IconName } from '@/components/PixelIcon'

export interface FriendRowMenuProps {
  readonly nickname: string
  /** Disables the actions while another request is in flight. */
  readonly busy?: boolean
  readonly onInvite: () => void
  readonly onRemove: () => void
  readonly onBlock: () => void
}

interface MenuItem {
  readonly key: 'invite' | 'remove' | 'block'
  readonly label: string
  readonly icon: IconName
}

const ITEMS: readonly MenuItem[] = [
  { key: 'invite', label: 'Invite', icon: 'games' },
  { key: 'remove', label: 'Remove friend', icon: 'trash' },
  { key: 'block', label: 'Block', icon: 'shield' },
]

/**
 * Overflow menu on a friends row (Phase 10, UI10).
 *
 * Resting look is the 20px pixel dots glyph in the muted colour, with a 44px
 * touch target given back through negative margins so the row keeps the
 * reference rhythm (20px glyphs, 24px gap). The menu exposes invite, remove
 * and block, where each action is authorized by the server: removing and
 * blocking live in Phases 10, while inviting a friend to a game arrives with
 * games (Phase 17) and opens an honest staged notice today. Keyboard follows
 * the same pattern as the profile options menu: Enter/Space/ArrowDown opens,
 * arrows/Home/End move, Escape closes and returns focus, outside press closes.
 */
export function FriendRowMenu({
  nickname,
  busy = false,
  onInvite,
  onRemove,
  onBlock,
}: FriendRowMenuProps) {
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

  function choose(key: MenuItem['key']) {
    close(true)
    if (key === 'invite') onInvite()
    else if (key === 'remove') onRemove()
    else onBlock()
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

  const menuId = `friend-menu-${nickname.replace(/[^A-Za-z0-9_-]/g, '')}`

  return (
    <div className="friends-menu" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="friends-iconbtn"
        aria-label={`More options for ${nickname}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault()
            setOpen(true)
          }
        }}
      >
        <PixelIcon name="dots" size={20} />
      </button>
      {open ? (
        <div
          id={menuId}
          className="friends-menu__panel"
          role="menu"
          aria-label={`Options for ${nickname}`}
          onKeyDown={onMenuKeyDown}
        >
          {ITEMS.map((item, index) => (
            <button
              key={item.key}
              ref={(element) => {
                itemRefs.current[index] = element
              }}
              type="button"
              role="menuitem"
              className="friends-menu__item"
              disabled={busy && item.key !== 'invite'}
              onClick={() => choose(item.key)}
            >
              <PixelIcon name={item.icon} size={15} />
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
