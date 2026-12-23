'use client'

import { useEffect, useId, useRef } from 'react'
import { GAME_LABELS, type GameType } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { cn } from '@/lib/cn'

/**
 * Game invitation overlay (Phase 17, UI17; reference 51).
 *
 * "Ready for a game?" - shown over the room whenever someone invited the
 * viewer to a game and they have not answered yet. It is the screen 51
 * composition: the 508px "game invite" retro frame, the typed invitation
 * ("Nadia invited you to play Chess."), the chess illustration plate and the
 * Accept invitation / Decline actions.
 *
 * Two variants share the markup:
 *   - `fixture`: the isolated visual-QA capture (presentation only, no focus
 *     is moved so the primary button rests unfocused like the reference);
 *   - `live`: layered fixed over the real room (dimmed + blurred backdrop),
 *     focus moves to Accept invitation on open, Escape dismisses it locally.
 *     Dismissing never drops the invitation: the game panel keeps the same
 *     Accept / Decline controls until the server reports the decision or the
 *     60-second expiry. The overlay is rendered by the room itself, so it is
 *     reachable with every panel and drawer closed.
 */
export interface GameInviteOverlayProps {
  inviterName: string
  gameType: GameType
  onAccept: () => void
  onDecline: () => void
  /** Local dismiss (close glyph / Escape). The invitation stays pending on the server. */
  onDismiss: () => void
  /** Which action (if any) is in flight; disables both buttons while set. */
  busy?: 'accept' | 'decline' | null
  /** Refusal or status line under the actions (live variant). */
  message?: string | null
  variant?: 'fixture' | 'live'
  className?: string
}

export function GameInviteOverlay({
  inviterName,
  gameType,
  onAccept,
  onDecline,
  onDismiss,
  busy = null,
  message = null,
  variant = 'live',
  className,
}: GameInviteOverlayProps) {
  const headingId = useId()
  const bodyId = useId()
  const acceptRef = useRef<HTMLButtonElement | null>(null)
  const pending = busy !== null

  // Real invitations move focus to the primary action. The capture variant
  // rests unfocused so the reference button keeps its resting shape.
  useEffect(() => {
    if (variant !== 'live') return
    acceptRef.current?.focus({ preventScroll: true })
  }, [variant])

  return (
    <div
      className={cn(
        'mod-overlay game-invite-overlay',
        variant === 'live' && 'mod-overlay--live',
        className,
      )}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={headingId}
      aria-describedby={bodyId}
      data-game-invite={variant}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onDismiss()
        }
      }}
    >
      <div className="frame mod-frame game-invite__frame">
        <div className="retrobar">
          <span className="mod-bar__title">
            <PixelIcon name="window" size={15} />
            game invite
          </span>
          <span className="mod-bar__chrome">
            <PixelIcon name="minimize" size={14} />
            <PixelIcon name="maximize" size={13} />
            <button
              type="button"
              className="mod-bar__close"
              aria-label="Dismiss invitation"
              onClick={onDismiss}
            >
              <PixelIcon name="close" size={14} />
            </button>
          </span>
        </div>
        <div className="mod-body game-invite__body">
          <div className="mod-body__head">
            <h2 id={headingId}>Ready for a game?</h2>
            <p id={bodyId}>{`${inviterName} invited you to play ${GAME_LABELS[gameType]}.`}</p>
          </div>
          <div className="plate u-center game-invite__plate" aria-hidden="true">
            <div className="game-invite__art" />
          </div>
          <button
            ref={acceptRef}
            type="button"
            className="btn wide main"
            disabled={pending}
            aria-busy={busy === 'accept' || undefined}
            onClick={onAccept}
          >
            {busy === 'accept' ? 'Accepting\u2026' : 'Accept invitation'}
          </button>
          <div className="u-center game-invite__decline-row">
            <small>
              <button
                type="button"
                className="game-invite__decline"
                disabled={pending}
                aria-busy={busy === 'decline' || undefined}
                onClick={onDecline}
              >
                {busy === 'decline' ? 'Declining\u2026' : 'Decline'}
              </button>
            </small>
          </div>
          {message ? (
            <p className="game-invite__status" role="status">
              {message}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  )
}
