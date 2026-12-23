'use client'

import type { KeyboardEvent, ReactNode } from 'react'
import { useId, useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import { PixelIcon, type IconName } from '@/components/PixelIcon'

export interface TabItem {
  id: string
  label: ReactNode
  icon?: IconName
  badge?: ReactNode
  content: ReactNode
  disabled?: boolean
}

export interface TabsProps {
  items: readonly TabItem[]
  /** Accessible name of the tab list. */
  label: string
  defaultId?: string
  className?: string
}

/**
 * In-page tabs (WAI-ARIA tabs pattern, Phase 04). Only the selected tab is in
 * the Tab order; Left/Right/Up/Down move between tabs (wrapping and skipping
 * disabled ones), Home/End jump to the ends, and the panel is labelled by its
 * tab. Panels are focusable so keyboard users can scroll long content.
 */
export function Tabs({ items, label, defaultId, className }: TabsProps) {
  const baseId = useId()
  const initialId =
    defaultId && items.some((item) => item.id === defaultId) ? defaultId : (items[0]?.id ?? '')
  const [selectedId, setSelectedId] = useState(initialId)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const selected = items.find((item) => item.id === selectedId) ?? items[0]

  function activate(index: number) {
    const item = items[index]
    if (!item || item.disabled) return
    setSelectedId(item.id)
    tabRefs.current[index]?.focus()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const count = items.length
    const currentIndex = items.findIndex((item) => item.id === selected?.id)
    if (count === 0 || currentIndex < 0) return

    let step: number
    let target = currentIndex
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        step = 1
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        step = -1
        break
      case 'Home':
        step = 1
        target = -1
        break
      case 'End':
        step = -1
        target = count
        break
      default:
        return
    }
    event.preventDefault()

    for (let tries = 0; tries < count; tries += 1) {
      target = (((target + step) % count) + count) % count
      if (!items[target]?.disabled) {
        activate(target)
        return
      }
    }
  }

  return (
    <div className={cn('tabs-wrap', className)}>
      <div className="tabs" role="tablist" aria-label={label} onKeyDown={handleKeyDown}>
        {items.map((item, index) => {
          const isSelected = item.id === selected?.id
          return (
            <button
              key={item.id}
              ref={(element) => {
                tabRefs.current[index] = element
              }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${item.id}`}
              className="tabs__tab"
              aria-selected={isSelected}
              aria-controls={`${baseId}-panel-${item.id}`}
              tabIndex={isSelected ? 0 : -1}
              disabled={item.disabled}
              onClick={() => setSelectedId(item.id)}
            >
              {item.icon ? <PixelIcon name={item.icon} size={16} /> : null}
              {item.label}
              {item.badge !== undefined ? <span className="badge">{item.badge}</span> : null}
            </button>
          )
        })}
      </div>
      {items.map((item) => {
        const isSelected = item.id === selected?.id
        return (
          <div
            key={item.id}
            role="tabpanel"
            id={`${baseId}-panel-${item.id}`}
            aria-labelledby={`${baseId}-tab-${item.id}`}
            className="tabs__panel"
            tabIndex={0}
            hidden={!isSelected}
          >
            {isSelected ? item.content : null}
          </div>
        )
      })}
    </div>
  )
}
