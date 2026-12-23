'use client'

import { useMemo, type CSSProperties, type ReactNode } from 'react'
import {
  LUDO_BASE_ORIGINS,
  LUDO_COLOURS,
  LUDO_HOME_LANES,
  LUDO_ROUTE,
  ludoCellOf,
  type LudoColour,
} from '@getconnected/contracts'
import {
  LUDO_BOARD_HEX,
  ludoCellOccupants,
  ludoIsInBaseSlot,
  ludoMoveHint,
  type LudoSnapshot,
} from '@/lib/ludo'

/**
 * The approved 570px Ludo board (reference 11, Phase 18 P18.04).
 *
 * A 15x15 grid (38px cells) drawn with the exact reference styles: the light
 * track cells with their hairline borders, the four corner bases with their
 * white 2x2 slot panels, the four coloured starts and home lanes, the four
 * marked safe stars and the conic centre diamond. Tokens keep the approved
 * radial-gradient disc with its white ring and drop shadow. The whole board
 * is filtered `saturate(.56)` exactly like the reference.
 *
 * Everything is derived from the public snapshot (server state) through the
 * shared geometry in `@getconnected/contracts`; the board never decides a
 * move. Legal tokens come only from the server's `legalActions` and become
 * real buttons (keyboard and screen-reader operable); tokens that cannot move
 * are plain art. `unit` is the cell size in CSS pixels (38 = the 570px board
 * of screen 11; smaller values reuse the same art in the in-room stage).
 *
 * The board is also the resting surface under the lazy Babylon.js layer: the
 * engine mounts into the `overlay` slot (last child of the board) and only
 * adds motion for actual rolls and moves.
 */

export interface LudoBoardProps {
  snapshot: LudoSnapshot
  /** Viewer's legal token moves, straight from the server's legalActions. */
  legalTokens?: readonly number[]
  /** Viewer's seat (used for accessible labels of legal tokens). */
  selfSeat?: number | null
  /** Called with the token index when a legal token is chosen. */
  onMove?: (token: number) => void
  /** True while an intention is in flight: legal tokens are disabled. */
  busy?: boolean
  /** Cell size in CSS pixels (default 38 -> 570px board). */
  unit?: number
  /** Inert board for result views and fixtures (no token buttons). */
  readOnly?: boolean
  /** Layer rendered above the resting board (the lazy Babylon.js canvas host). */
  overlay?: ReactNode
  /** Extra class on the root. */
  className?: string
  /** Marks the board as an isolated visual-QA fixture. */
  fixture?: boolean
}

const REFERENCE_UNIT = 38

const STAR_PATH =
  'M5 20H8V22H3V16H5V20ZM21 22H16V20H19V16H21V22ZM10 20H8V18H10V20ZM16 20H14V18H16V20ZM14 18H10V16H14V18ZM7 16H5V13H7V16ZM19 16H17V13H19V16ZM5 13H3V11H5V13ZM21 13H19V11H21V13ZM9 9H3V11H1V7H9V9ZM23 11H21V9H15V7H23V11ZM11 7H9V3H11V7ZM15 7H13V3H15V7ZM13 3H11V1H13V3Z'
const CENTRE_PATH = STAR_PATH
const CELL_BORDER = '0.5px solid #3d394635'
const CELL_LIGHT = '#faf7f6'

/** Star cells (safe cells at track offsets 8, 21, 34 and 47). */
const STAR_CELLS: ReadonlySet<string> = new Set(['3:7', '7:13', '13:9', '9:3'])

/** Hidden extension of each home lane under the centre (reference markup). */
const LANE_EXTENSION: Readonly<Record<LudoColour, readonly [number, number]>> = {
  red: [8, 7],
  green: [7, 8],
  blue: [8, 9],
  yellow: [9, 8],
}

interface CellSpec {
  readonly row: number
  readonly col: number
  readonly colour: LudoColour | null
  readonly star: boolean
}

const HOME_LANE_CELLS: Readonly<Record<LudoColour, ReadonlySet<string>>> = {
  red: new Set(LUDO_HOME_LANES.red.map(([r, c]) => `${r}:${c}`)),
  green: new Set(LUDO_HOME_LANES.green.map(([r, c]) => `${r}:${c}`)),
  blue: new Set(LUDO_HOME_LANES.blue.map(([r, c]) => `${r}:${c}`)),
  yellow: new Set(LUDO_HOME_LANES.yellow.map(([r, c]) => `${r}:${c}`)),
}

/** Start cell of each colour (offset 0 / 13 / 26 / 39 of the shared track). */
const START_CELLS: Readonly<Record<LudoColour, readonly [number, number]>> = {
  red: LUDO_ROUTE[0] ?? [7, 2],
  green: LUDO_ROUTE[13] ?? [2, 9],
  blue: LUDO_ROUTE[26] ?? [9, 14],
  yellow: LUDO_ROUTE[39] ?? [14, 7],
}

function cellColour(row: number, col: number): LudoColour | null {
  for (const colour of LUDO_COLOURS) {
    const start = START_CELLS[colour]
    if (start[0] === row && start[1] === col) return colour
    if (HOME_LANE_CELLS[colour].has(`${row}:${col}`)) return colour
    const hidden = LANE_EXTENSION[colour]
    if (hidden[0] === row && hidden[1] === col) return colour
  }
  return null
}

const CELLS: readonly CellSpec[] = (() => {
  const list: CellSpec[] = []
  for (let row = 1; row <= 15; row += 1) {
    for (let col = 1; col <= 15; col += 1) {
      list.push({
        row,
        col,
        colour: cellColour(row, col),
        star: STAR_CELLS.has(`${row}:${col}`),
      })
    }
  }
  return list
})()

const BASE_AREA: Readonly<Record<LudoColour, string>> = {
  red: '1 / 1 / span 6 / span 6',
  green: '1 / 10 / span 6 / span 6',
  blue: '10 / 10 / span 6 / span 6',
  yellow: '10 / 1 / span 6 / span 6',
}

const CENTRE_GRADIENT =
  'conic-gradient(from -45deg,#22be8d 25%,#4589ee 25% 50%,#ffb52e 50% 75%,#f73f57 75%)'

function scaled(unit: number, value: number): string {
  if (unit === REFERENCE_UNIT) return `${value}px`
  return `${Math.round((value * unit * 1000) / REFERENCE_UNIT) / 1000}px`
}

export function ludoTokenBackground(colour: LudoColour): string {
  return `radial-gradient(circle at 30% 20%,white,${LUDO_BOARD_HEX[colour]} 37%,#0008 170%)`
}

/** Shared inline look of one token disc (reference 11 inline style). */
export function ludoTokenStyle(colour: LudoColour, unit: number): CSSProperties {
  return {
    width: scaled(unit, 26),
    height: scaled(unit, 26),
    borderRadius: '50%',
    background: ludoTokenBackground(colour),
    boxShadow: '0 0 0 2px #fff,0 4px 6px #12122255,inset 0 -4px #0004',
  }
}

interface TrackToken {
  readonly seat: number
  readonly token: number
  readonly colour: LudoColour
  readonly row: number
  readonly col: number
  readonly progress: number
  /** Offset in cell units from the cell centre when several tokens share it. */
  readonly dx: number
  readonly dy: number
}

export function LudoBoard({
  snapshot,
  legalTokens = [],
  selfSeat = null,
  onMove,
  busy = false,
  unit = REFERENCE_UNIT,
  readOnly = false,
  overlay,
  className,
  fixture = false,
}: LudoBoardProps) {
  const interactive = !readOnly && typeof onMove === 'function' && legalTokens.length > 0

  const seatOfColour = useMemo(() => {
    const map = new Map<LudoColour, number>()
    snapshot.colours.forEach((colour, seat) => map.set(colour, seat))
    return map
  }, [snapshot.colours])

  const { trackTokens, baseSlots, targetCells } = useMemo(() => {
    const occupants = ludoCellOccupants(snapshot)
    const track: TrackToken[] = []
    for (const list of occupants.values()) {
      list.forEach((entry, index) => {
        const cell = ludoCellOf(entry.colour, entry.position)
        if (!cell) return
        const spread = 7 / 38
        const dx = list.length === 1 ? 0 : (index - (list.length - 1) / 2) * spread
        const dy = list.length === 1 ? 0 : (index - (list.length - 1) / 2) * spread
        track.push({
          seat: entry.seat,
          token: entry.token,
          colour: entry.colour,
          row: cell[0],
          col: cell[1],
          progress: entry.position,
          dx,
          dy,
        })
      })
    }
    const bases = new Map<LudoColour, Array<number | null>>()
    for (const colour of LUDO_COLOURS) bases.set(colour, [null, null, null, null])
    snapshot.tokens.forEach((row, seat) => {
      const colour = snapshot.colours[seat]
      if (!colour) return
      const slots = bases.get(colour)
      if (!slots) return
      row.forEach((position, token) => {
        if (ludoIsInBaseSlot(position)) slots[token] = position
      })
    })
    const targets = new Set<string>()
    if (interactive && selfSeat !== null && snapshot.phase === 'awaiting_move') {
      for (const token of legalTokens) {
        const hint = ludoMoveHint(snapshot, selfSeat, token)
        if (hint.toCell) targets.add(`${hint.toCell[0]}:${hint.toCell[1]}`)
      }
    }
    return { trackTokens: track, baseSlots: bases, targetCells: targets }
  }, [snapshot, legalTokens, selfSeat, interactive])

  function tokenAttributes(
    seat: number | undefined,
    token: number,
    colour: LudoColour,
    position: number,
  ) {
    return {
      'data-seat': seat,
      'data-token': token,
      'data-colour': colour,
      'data-progress': position,
    } as const
  }

  const activeSeatColours = snapshot.colours
  const legalLabel = (token: number, colour: LudoColour): string => {
    const seat = seatOfColour.get(colour)
    if (seat === undefined || selfSeat === null) return `${colour} token ${token + 1}`
    return ludoMoveHint(snapshot, selfSeat, token).label
  }

  const boardStyle: CSSProperties = {
    gridTemplateColumns: 'repeat(15,minmax(0,1fr))',
    gap: 0,
    width: scaled(unit, 570),
    height: scaled(unit, 570),
    filter: 'saturate(.56)',
    gridTemplateRows: `repeat(15,${scaled(unit, 38)})`,
    borderRadius: scaled(unit, 12),
    overflow: 'hidden',
  }

  return (
    <div
      className={className ? `ludo-board-frame ${className}` : 'ludo-board-frame'}
      data-ludo-frame="true"
      data-unit={unit}
      style={{ width: scaled(unit, 570), height: scaled(unit, 570) }}
    >
      <div
        className="ludo-board"
        data-ludo-board="true"
        data-fixture={fixture ? 'true' : undefined}
        data-seats={snapshot.seats}
        data-phase={snapshot.phase}
        role="group"
        aria-label={`Ludo board, ${snapshot.seats} seats`}
        style={boardStyle}
      >
        {CELLS.map((cell) => {
          const key = `${cell.row}:${cell.col}`
          const background = cell.colour ? LUDO_BOARD_HEX[cell.colour] : CELL_LIGHT
          const targeted = targetCells.has(key)
          const cellTokens = trackTokens.filter(
            (entry) => entry.row === cell.row && entry.col === cell.col,
          )
          return (
            <div
              key={key}
              className={targeted ? 'ludo-cell ludo-cell--target' : 'ludo-cell'}
              data-cell={key}
              data-cell-colour={cell.colour ?? undefined}
              data-star={cell.star ? 'true' : undefined}
              style={{
                gridColumn: cell.col,
                gridRow: cell.row,
                background,
                border: CELL_BORDER,
              }}
            >
              {cell.star ? (
                <svg
                  style={{ width: scaled(unit, 21), height: scaled(unit, 21) }}
                  xmlns="http://www.w3.org/2000/svg"
                  width={Math.round((21 * unit) / REFERENCE_UNIT)}
                  height={Math.round((21 * unit) / REFERENCE_UNIT)}
                  fill="#576178"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path d={STAR_PATH} />
                </svg>
              ) : null}
              {cellTokens.map((entry) => {
                // Track tokens are children of their cell (exactly like the
                // reference markup), so the next cell's hairline border paints
                // over the token's drop shadow. Stacks shift with a transform
                // and a token on a safe star overlays the star at its centre.
                const tokenStyle = ludoTokenStyle(entry.colour, unit)
                const legal =
                  interactive && entry.seat === selfSeat && legalTokens.includes(entry.token)
                const shift: string[] = []
                if (entry.dx !== 0 || entry.dy !== 0) {
                  shift.push(
                    `translate(${Math.round(entry.dx * unit * 1000) / 1000}px, ${Math.round(entry.dy * unit * 1000) / 1000}px)`,
                  )
                }
                const layoutStyle: CSSProperties = { ...tokenStyle }
                if (cell.star) layoutStyle.marginLeft = scaled(unit, -33)
                if (shift.length > 0) layoutStyle.transform = shift.join(' ')
                const attrs = tokenAttributes(entry.seat, entry.token, entry.colour, entry.progress)
                return legal ? (
                  <button
                    key={`track-${entry.seat}-${entry.token}`}
                    type="button"
                    className="ludo-token ludo-token--track ludo-token--legal"
                    style={{ ...layoutStyle, padding: 0, border: 0 }}
                    disabled={busy}
                    aria-label={legalLabel(entry.token, entry.colour)}
                    data-cell={key}
                    {...attrs}
                    onClick={() => onMove?.(entry.token)}
                  />
                ) : (
                  <div
                    key={`track-${entry.seat}-${entry.token}`}
                    className="ludo-token ludo-token--track"
                    style={layoutStyle}
                    aria-hidden="true"
                    data-cell={key}
                    {...attrs}
                  />
                )
              })}
            </div>
          )
        })}

        {LUDO_COLOURS.map((colour) => {
          const origin = LUDO_BASE_ORIGINS[colour]
          const active = activeSeatColours.includes(colour)
          const slots = baseSlots.get(colour) ?? [null, null, null, null]
          const seat = seatOfColour.get(colour)
          return (
            <div
              key={`base-${colour}`}
              className={active ? 'ludo-base' : 'ludo-base ludo-base--idle'}
              data-base={colour}
              data-active={active ? 'true' : 'false'}
              data-base-origin={`${origin[0]}:${origin[1]}`}
              style={{
                gridArea: BASE_AREA[colour],
                zIndex: 2,
                background: LUDO_BOARD_HEX[colour],
              }}
            >
              <div
                className="ludo-base__slots"
                style={{
                  gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
                  gap: scaled(unit, 24),
                  background: 'white',
                  padding: scaled(unit, 22),
                  borderRadius: scaled(unit, 28),
                }}
              >
                {slots.map((position, token) => {
                  const occupied = position !== null
                  const home = occupied && position >= 56
                  // Only a token actually waiting in the base can be moved
                  // from its slot: a legal token already on the track (or in
                  // the home lane) is offered on its board cell instead.
                  const legal =
                    interactive &&
                    occupied &&
                    !home &&
                    seat !== undefined &&
                    seat === selfSeat &&
                    legalTokens.includes(token)
                  const tokenStyle = ludoTokenStyle(colour, unit)
                  const attrs = tokenAttributes(seat, token, colour, position ?? -1)
                  return (
                    <div
                      key={`slot-${colour}-${token}`}
                      className="ludo-slot"
                      data-slot={`${colour}:${token}`}
                      style={{
                        width: scaled(unit, 48),
                        height: scaled(unit, 48),
                        background: `${LUDO_BOARD_HEX[colour]}44`,
                        borderRadius: '50%',
                      }}
                    >
                      {legal ? (
                        <button
                          type="button"
                          className="ludo-token ludo-token--legal"
                          style={{ ...tokenStyle, padding: 0, border: 0 }}
                          disabled={busy}
                          aria-label={legalLabel(token, colour)}
                          data-cell={origin.join(':')}
                          {...attrs}
                          onClick={() => onMove?.(token)}
                        >
                          {home ? <HomeMark unit={unit} /> : null}
                        </button>
                      ) : occupied ? (
                        <div
                          className="ludo-token"
                          style={tokenStyle}
                          data-home={home ? 'true' : undefined}
                          aria-hidden="true"
                          {...attrs}
                        >
                          {home ? <HomeMark unit={unit} /> : null}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })}

        <div
          className="ludo-cell ludo-centre"
          data-ludo-centre="true"
          style={{
            gridArea: '7 / 7 / span 3 / span 3',
            background: CENTRE_GRADIENT,
            zIndex: 2,
          }}
        >
          <svg
            style={{ width: scaled(unit, 35), height: scaled(unit, 35) }}
            xmlns="http://www.w3.org/2000/svg"
            width={Math.round((35 * unit) / REFERENCE_UNIT)}
            height={Math.round((35 * unit) / REFERENCE_UNIT)}
            fill="white"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path d={CENTRE_PATH} />
          </svg>
        </div>

        {overlay}
      </div>
    </div>
  )
}

/** Small white tick drawn on a token that has reached home. */
function HomeMark({ unit }: { unit: number }) {
  return (
    <svg
      className="ludo-token__home"
      style={{ width: scaled(unit, 12), height: scaled(unit, 12) }}
      viewBox="0 0 24 24"
      fill="none"
      stroke="#fff"
      strokeWidth="4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12.5 10 17.5 19 7" />
    </svg>
  )
}

/** The 225 board cells the component renders (row, column, colour, star). */
export const LUDO_BOARD_CELLS = CELLS

/** Colour → data colours used by tests (board art before saturation). */
export const LUDO_BOARD_PALETTE = LUDO_BOARD_HEX
