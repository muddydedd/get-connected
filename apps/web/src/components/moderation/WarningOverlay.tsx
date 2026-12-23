'use client'

import Link from 'next/link'
import { useEffect, useId, useRef } from 'react'
import { LIFELINES_MAX, warningCopy } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { cn } from '@/lib/cn'

/**
 * Private moderation warning (Phase 13, UI13; reference 48).
 *
 * Shown only to the author of a blocked message, never to peers. The fourth
 * confirmed violation uses the reference "Final warning" composition; strikes
 * 1-3 reuse the exact same modal geometry with the remaining lifelines drawn
 * as whole hearts and the earlier ones as broken hearts, plus a textual count
 * ("3 lifelines remaining") so the rule and remaining count are conveyed
 * without relying on colour.
 *
 * Closing this layer (I understand, the close glyph, or Escape) only hides it
 * in this tab. The sanction itself lives on the server; the next snapshot
 * re-asserts it and every later send is still moderated.
 */

/** Reference 48 broken-heart glyph (29px, #df828b at zero lives). */
const BROKEN_HEART_PATH =
  'M13 22h-2v-2h2v2Zm-2-2H9v-2h2v2Zm4 0h-2v-2h2v2Zm-6-2H7v-2h2v2Zm8 0h-2v-2h2v2ZM7 16H5v-2h2v2Zm12 0h-2v-2h2v2ZM5 14H3v-2h2v2Zm16 0h-2v-2h2v2ZM3 12H1V6h2v6Zm20 0h-2V6h2v6ZM13 8h-2V6h2v2ZM5 6H3V4h2v2Zm6 0H9V4h2v2Zm4 0h-2V4h2v2Zm6 0h-2V4h2v2ZM9 4H5V2h4v2Zm10 0h-4V2h4v2Z'

/** Whole-lifeline heart in the same pixel grid, used for strikes 1-3. */
const WHOLE_HEART_PATH =
  'M12 22h-2v-2h2v2Zm-2-2H8v-2h2v2Zm4 0h-2v-2h2v2ZM8 18H6v-2h2v2Zm6 0h-2v-2h2v2Zm4 0h-2v-2h2v2ZM6 16H4v-2h2v2Zm8 0h-2v-2h2v2Zm6 0h-2v-2h2v2ZM4 14H2V8h2v6Zm10 0h-2v-2h2v2ZM20 14h-2V8h2v6ZM15 10h-2V8h2v2ZM6 8H4V6h2v2Zm2-2H6V4h2v2Zm4 0H8V4h4v2Zm4 0h-2V4h2v2Zm2 2h-2V6h2v2Z'

export interface WarningDisplay {
  readonly ruleLabel: string
  readonly lifelinesRemaining: number
  readonly finalWarning: boolean
}

export interface WarningOverlayProps {
  warning: WarningDisplay
  /** Hides the modal locally; never changes the server-side sanction. */
  onDismiss: () => void
  /** `live` layers over the real app; `fixture` is the capture variant. */
  variant?: 'fixture' | 'live'
  className?: string
}

export function WarningOverlay({
  warning,
  onDismiss,
  variant = 'live',
  className,
}: WarningOverlayProps) {
  const headingId = useId()
  const bodyId = useId()
  const livesId = useId()
  const dismissRef = useRef<HTMLButtonElement | null>(null)

  const remaining = Math.max(0, Math.min(LIFELINES_MAX, Math.floor(warning.lifelinesRemaining)))
  const lost = LIFELINES_MAX - remaining
  const copy = warningCopy({
    ruleLabel: warning.ruleLabel,
    lifelinesRemaining: remaining,
    finalWarning: warning.finalWarning,
  })

  // Move focus into the alert dialog for real callers. The isolated capture
  // variant stays at rest so the reference button is shown unfocused (a
  // programmatic focus can match :focus-visible and swap the stepped shape
  // for the focus-ring fallback).
  useEffect(() => {
    if (variant !== 'live') return
    dismissRef.current?.focus({ preventScroll: true })
  }, [variant])

  return (
    <div
      className={cn('mod-overlay', variant === 'live' && 'mod-overlay--live', className)}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={headingId}
      aria-describedby={bodyId}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onDismiss()
        }
      }}
    >
      <div className="frame mod-frame">
        <div className="retrobar">
          <span className="mod-bar__title">
            <PixelIcon name="window" size={15} />
            room rules
          </span>
          <span className="mod-bar__chrome">
            <PixelIcon name="minimize" size={14} />
            <PixelIcon name="maximize" size={13} />
            <button
              type="button"
              className="mod-bar__close"
              aria-label="Hide warning"
              onClick={onDismiss}
            >
              <PixelIcon name="close" size={14} />
            </button>
          </span>
        </div>
        <div className="mod-body">
          <div className="mod-body__head">
            <h2 id={headingId}>{copy.heading}</h2>
            <p id={bodyId}>{copy.body}</p>
          </div>
          <div className="mod-lives" aria-hidden="true">
            {Array.from({ length: LIFELINES_MAX }, (_, index) => {
              const isLost = index < lost
              return (
                <svg
                  key={index}
                  className="mod-lives__glyph"
                  data-state={isLost ? 'lost' : 'kept'}
                  width="29"
                  height="29"
                  viewBox="0 0 24 24"
                  fill={isLost ? '#df828b' : 'var(--accent)'}
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path d={isLost ? BROKEN_HEART_PATH : WHOLE_HEART_PATH} />
                </svg>
              )
            })}
          </div>
          <div className="mod-lives-text">
            <b id={livesId}>{copy.lives}</b>
          </div>
          <button
            ref={dismissRef}
            type="button"
            className="btn wide main"
            onClick={onDismiss}
            aria-describedby={livesId}
          >
            I understand
          </button>
          <div className="mod-link-row">
            <Link className="mod-link" href="/guidelines" prefetch={false}>
              Read the guidelines
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}
