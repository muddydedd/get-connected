'use client'

import Link from 'next/link'
import { useId, type ReactNode } from 'react'
import type { ChessColour, ChessPieceType, GameTimeControl } from '@getconnected/contracts'
import { Header } from '@/components/shell/Header'
import { Avatar } from '@/components/ui/Avatar'
import { BackIcon, SoundGlyph } from '@/components/ludo/LudoParts'
import {
  CHESS_GLYPHS,
  CHESS_PIECE_NAMES,
  chessColourName,
  chessTimeControlOptions,
} from '@/lib/chess'
import { cn } from '@/lib/cn'
import { prefetchFor } from '@/lib/navigation'

/**
 * Small presentational pieces shared by the Chess fixture, the live board
 * screen and the in-room stage (Phase 19, UI19; reference 12): the pixel
 * icons, the nav row with the volume glyph and "Back to chat", the player
 * strip with its clock tag and the time-control picker used before a Chess
 * game (or rematch) starts. Shapes and sizes are the reference 12 SVG paths.
 */

const CLOCK_PATH =
  'M6 2h12v2H6zM2 6h2v12H2zm18 0h2v12h-2zm-2-2h2v2h-2zM4 4h2v2H4zm2 18h12v-2H6zm12-2h2v-2h-2zM4 20h2v-2H4zm7-14h2v7h-2zm2 7h2v2h-2zm2 2h2v2h-2z'
const ELLIPSIS_PATH =
  'M3 9h2v2H3zm8 0h2v2h-2zm8 0h2v2h-2zM1 11h2v2H1zm8 0h2v2h-2zm8 0h2v2h-2zM3 13h2v2H3zm8 0h2v2h-2zm8 0h2v2h-2zM5 11h2v2H5zm8 0h2v2h-2zm8 0h2v2h-2z'
const HAND_PATH =
  'M21 7h2v5h-2zm-4-2h2v7h-2zm-4-2h2v8h-2zM9 3h2v8H9zM5 5h2v8H5zm14 0h2v2h-2zm-4-2h2v2h-2zm-4-2h2v2h-2zM7 3h2v2H7zm-4 8h2v2H3zm-2 2h2v2H1zm0 2h2v2H1zm2 2h2v2H3zm2 2h2v2H5zm2 2h12v2H7zm12-2h2v2h-2zm2-7h2v7h-2zM5 13h2v2H5zm2 2h2v2H7z'
const FLAG_POLE = 'M4 2h2v20H4z'
const FLAG_CLOTH = 'M4 4h16v2H4zm12 2h2v2h-2zm-2 2h2v2h-2zm2 2h2v2h-2zM4 12h16v2H4z'
const ROTATE_PATH = 'M12 4V1L7 5l5 4V6a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8Z'

export function ClockGlyph({ size = 15 }: { size?: number }) {
  return (
    <svg
      style={{ width: size, height: size }}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      fill="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d={CLOCK_PATH} />
    </svg>
  )
}

export function EllipsisGlyph({ size = 19 }: { size?: number }) {
  return (
    <svg
      style={{ width: size, height: size }}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      fill="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d={ELLIPSIS_PATH} />
    </svg>
  )
}

export function HandGlyph({ size = 17 }: { size?: number }) {
  return (
    <svg
      style={{ width: size, height: size }}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      fill="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d={HAND_PATH} />
    </svg>
  )
}

export function FlagGlyph({ size = 17 }: { size?: number }) {
  return (
    <svg
      style={{ width: size, height: size }}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      fill="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d={FLAG_POLE} />
      <path d={FLAG_CLOTH} />
    </svg>
  )
}

export function RotateGlyph({ size = 15 }: { size?: number }) {
  return (
    <svg
      style={{ width: size, height: size }}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      fill="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d={ROTATE_PATH} />
    </svg>
  )
}

/**
 * Chess nav: the shared 92px header with the volume control and the
 * "Back to chat" ghost link. In the fixture the volume glyph is inert art; in
 * the live screens `sound` makes it the real mute toggle.
 */
export function ChessNav({
  roomHref,
  sound,
}: {
  roomHref: string
  sound?: { readonly on: boolean; readonly onToggle: () => void }
}) {
  return (
    <Header>
      <div className="chess-nav">
        {sound ? (
          <button
            type="button"
            className="chess-soundbtn"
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

export interface ChessPlayerStripProps {
  readonly colour: ChessColour
  readonly name: string
  readonly tag: string | null
  readonly avatarKey: string | undefined
  /** True only for the fixture's top (opponent) strip, like the reference. */
  readonly live?: boolean
  /** Formatted clock (`04:42`) or null when the game is untimed. */
  readonly clock: string | null
  /** True while this side is to move (or flagged): the tag turns accent. */
  readonly active?: boolean
  /** Pieces this player has captured, as glyphs. */
  readonly captured?: readonly ChessPieceType[]
  /** Low-time cue under 20 seconds. */
  readonly lowTime?: boolean
  /** Accessible prefix for the clock ("White clock" / "Black clock"). */
  readonly clockLabel?: string
  readonly children?: ReactNode
}

/** One player strip above or below the board: avatar, name, colour, clock tag. */
export function ChessPlayerStrip({
  colour,
  name,
  tag,
  avatarKey,
  live = false,
  clock,
  active = false,
  captured = [],
  lowTime = false,
  clockLabel,
  children,
}: ChessPlayerStripProps) {
  const colourName = chessColourName(colour)
  return (
    <div
      className="chess-strip chess-between"
      data-chess-strip={colour}
      data-active={active ? 'true' : 'false'}
    >
      <div className="chess-row" style={{ gap: 12 }}>
        <Avatar avatarKey={avatarKey} size={37} live={live} />
        <div className="chess-col" style={{ gap: 1 }}>
          <b className="chess-strip__name">
            {name}
            {tag ? <span className="mut chess-strip__tag">{tag}</span> : null}
          </b>
          <small>{colourName}</small>
        </div>
      </div>
      <div className="chess-row" style={{ gap: 12 }}>
        {captured.length > 0 ? (
          <span
            className={cn(
              'chess-captured',
              colour === 'w' ? 'chess-captured--w' : 'chess-captured--b',
            )}
            data-chess-captured={colour}
            aria-label={`Pieces ${name || colourName} captured: ${captured
              .map((type) => CHESS_PIECE_NAMES[type])
              .join(', ')}`}
          >
            {captured.map((type, index) => (
              <span key={`${type}-${index}`} aria-hidden="true">
                {CHESS_GLYPHS[type]}
              </span>
            ))}
          </span>
        ) : null}
        {clock !== null ? (
          <div
            className={cn('tag', active && 'sel', lowTime && 'chess-clock--low')}
            data-chess-clock={colour}
            data-low={lowTime ? 'true' : undefined}
            role="timer"
            aria-label={clockLabel ? `${clockLabel}: ${clock}` : undefined}
          >
            <ClockGlyph />
            {clock}
          </div>
        ) : null}
        {children}
      </div>
    </div>
  )
}

/**
 * Time-control picker (Untimed, Bullet, Blitz 3+2, Blitz 5 min, Rapid).
 * Shown before a Chess invitation is sent and before a rematch is asked for,
 * so both players see and accept the same clock before the game starts.
 */
export function ChessTimeControlPicker({
  value,
  onChange,
  disabled = false,
  legend = 'Time control',
  name,
}: {
  value: string
  onChange: (id: string) => void
  disabled?: boolean
  legend?: string
  name?: string
}) {
  const auto = useId()
  const group = name ?? `chess-tc-${auto}`
  return (
    <fieldset className="chess-clockpick" data-chess-clockpick="true" disabled={disabled}>
      <legend>{legend}</legend>
      <div className="chess-clockpick__options">
        {chessTimeControlOptions().map((option) => (
          <label
            key={option.id}
            className="chess-clockpick__opt"
            data-preset={option.id}
            data-selected={option.id === value ? 'true' : 'false'}
          >
            <input
              type="radio"
              name={group}
              value={option.id}
              checked={option.id === value}
              onChange={() => onChange(option.id)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/** Shared helper for the live screens: the exact time control a picker id means. */
export type ChessTimeControlValue = GameTimeControl | null
