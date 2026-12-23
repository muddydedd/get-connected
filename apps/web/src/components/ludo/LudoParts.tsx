'use client'

import Link from 'next/link'
import { Header } from '@/components/shell/Header'
import { prefetchFor } from '@/lib/navigation'

/**
 * Small presentational pieces shared by the Ludo fixture and the live screen
 * (Phase 18, UI18; reference 11): the nav row with the volume icon and
 * "Back to chat", the four-colour seat label row and the pixel icons used
 * around the board. Shapes and sizes are the reference 11 SVG paths.
 */

const SOUND_ICON_PATH =
  'M13 22h-2v-2H9v-2h2V6H9V4h2V2h2v20Zm-4-4H7v-2h2v2Zm10 0h-4v-2h4v2ZM7 10H5v4h2v2H3V8h4v2Zm14 6h-2V8h2v8Zm-4-2h-2v-4h2v4ZM9 8H7V6h2v2Zm10 0h-4V6h4v2Z'

export function SoundGlyph() {
  return (
    <svg
      style={{ width: 21, height: 21 }}
      xmlns="http://www.w3.org/2000/svg"
      width={21}
      height={21}
      fill="var(--m)"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d={SOUND_ICON_PATH} />
    </svg>
  )
}

export function BackIcon() {
  return (
    <svg
      style={{ width: 18, height: 18 }}
      xmlns="http://www.w3.org/2000/svg"
      width={18}
      height={18}
      fill="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M20 11v2H4v-2zM8 13v2H6v-2zm2 2v2H8v-2zm2 2v2h-2v-2zm-4-6V9H6v2z" />
      <path d="M10 15V7H8v8zm2 2V5h-2v12z" />
    </svg>
  )
}

export function CubeGlyph() {
  return (
    <svg viewBox="0 0 24 24" width={17} height={17} fill="currentColor" aria-hidden="true">
      <path
        d="M2 2h20v20H2z M4 4v16h16V4z M6 6h3v3H6z M15 6h3v3h-3z M6 15h3v3H6z M15 15h3v3h-3z M10.5 10.5h3v3h-3z"
        fillRule="evenodd"
      />
    </svg>
  )
}

export function DiceGlyph() {
  return (
    <svg
      style={{ width: 18, height: 18 }}
      xmlns="http://www.w3.org/2000/svg"
      width={18}
      height={18}
      fill="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 4h16v2H4zm0 14h16v2H4zM2 6h2v12H2zm18 0h2v12h-2zM8 9h2v6H8z" />
      <path d="M6 11h6v2H6zm8-2h2v2h-2zm2 4h2v2h-2z" />
    </svg>
  )
}

export function ChatGlyph() {
  return (
    <svg
      style={{ width: 17, height: 17 }}
      xmlns="http://www.w3.org/2000/svg"
      width={17}
      height={17}
      fill="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M13 16h-2v-2h2v2Zm-2-2H9v-2h2v2Zm4 0h-2v-2h2v2Zm-6-2H7v-2h2v2Zm8 0h-2v-2h2v2ZM7 10H5V8h2v2Zm12 0h-2V8h2v2Z" />
    </svg>
  )
}

export function SendGlyph() {
  return (
    <svg
      style={{ width: 19, height: 19 }}
      xmlns="http://www.w3.org/2000/svg"
      width={19}
      height={19}
      fill="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 19h4v2H2v-8h2v6Zm8 0H8v-2h4v2Zm4-2h-4v-2h4v2Zm4-2h-4v-2h4v2Zm-10-2H4v-2h6v2Zm12 0h-2v-2h2v2ZM8 5H4v6H2V3h6v2Zm12 6h-4V9h4v2Zm-4-2h-4V7h4v2Zm-4-2H8V5h4v2Z" />
    </svg>
  )
}

/**
 * Ludo nav: the shared 92px header with the volume control and the
 * "Back to chat" ghost link. In the fixture the volume glyph is inert art;
 * in the live screen `sound` makes it the real mute toggle.
 */
export function LudoNav({
  roomHref,
  sound,
}: {
  roomHref: string
  sound?: { readonly on: boolean; readonly onToggle: () => void }
}) {
  return (
    <Header>
      <div className="ludo-nav">
        {sound ? (
          <button
            type="button"
            className="ludo-soundbtn"
            aria-pressed={sound.on}
            aria-label={
              sound.on ? 'Sound is on. Mute room sounds.' : 'Sound is muted. Turn room sounds on.'
            }
            onClick={sound.onToggle}
          >
            <SoundGlyph />
          </button>
        ) : (
          <SoundGlyph />
        )}
        <Link className="btn ghost sm" href={roomHref} prefetch={prefetchFor(roomHref)}>
          <BackIcon />
          Back to chat
        </Link>
      </div>
    </Header>
  )
}

export interface LudoSeatLabel {
  readonly seat: number
  readonly label: string
  readonly hex: string
  readonly turn?: boolean
  readonly finished?: boolean
  readonly rank?: number | null
}

export function LudoSeatLabels({ seats }: { seats: readonly LudoSeatLabel[] }) {
  return (
    <div className="ludo-seats" data-ludo-seats="true">
      {seats.map((entry) => (
        <span
          key={entry.seat}
          className="ludo-seat"
          data-seat={entry.seat}
          data-turn={entry.turn ? 'true' : undefined}
          data-finished={entry.finished ? 'true' : undefined}
        >
          <span
            className="ludo-seat__swatch"
            style={{ background: entry.hex }}
            aria-hidden="true"
          />
          {entry.label}
          {entry.rank ? (
            <span className="ludo-seat__rank" aria-label={`rank ${entry.rank}`}>
              #{entry.rank}
            </span>
          ) : null}
        </span>
      ))}
    </div>
  )
}
