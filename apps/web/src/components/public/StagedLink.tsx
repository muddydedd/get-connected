'use client'

import Link from 'next/link'
import type { ReactNode } from 'react'
import { isImplemented, prefetchFor } from '@/lib/navigation'
import type { StagedKey } from '@/lib/public-links'
import { openStagedNotice } from '@/stores/staged-notice'

export interface StagedLinkProps {
  /** Destination owned by a later phase until it is added to IMPLEMENTED_ROUTES. */
  href: string
  /** Which notice to show while the destination is still staged. */
  staged: StagedKey
  className?: string
  children: ReactNode
  /** Accessible name for icon-only controls (rail glyphs). */
  ariaLabel?: string
  /** Marks the current section (`aria-current="page"`) on the live link. */
  ariaCurrent?: 'page'
  /** Called before navigating (for example to close a drawer or popover). */
  onNavigate?: () => void
}

/**
 * Public entry point that becomes a real link exactly when its route ships
 * (Phase 05, P05.05).
 *
 * While `href` is in IMPLEMENTED_ROUTES this renders a normal `<Link>` with
 * the given classes, so the day the owner phase registers the route the same
 * control is live. Before that it renders a `<button>` with the identical
 * classes (same resting pixels) that opens a short, honest notice instead of
 * navigating to a 404. The button is marked `data-staged="<key>"` so tests can
 * tell the two states apart without relying on copy.
 */
export function StagedLink({
  href,
  staged,
  className,
  children,
  ariaLabel,
  ariaCurrent,
  onNavigate,
}: StagedLinkProps) {
  if (isImplemented(href)) {
    return (
      <Link
        href={href}
        className={className}
        prefetch={prefetchFor(href)}
        aria-label={ariaLabel}
        aria-current={ariaCurrent}
        onClick={onNavigate}
      >
        {children}
      </Link>
    )
  }

  // The notice is held in a root-level host (StagedNoticeHost) so it stays
  // open even when the popover or drawer that owns this button closes.
  return (
    <button
      type="button"
      className={className}
      data-staged={staged}
      aria-label={ariaLabel}
      aria-current={ariaCurrent}
      aria-haspopup="dialog"
      onClick={() => {
        onNavigate?.()
        openStagedNotice(staged)
      }}
    >
      {children}
    </button>
  )
}
