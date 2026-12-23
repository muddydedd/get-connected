import {
  CHESS_PROMOTIONS,
  CHESS_TIME_CONTROL_PRESETS,
  chessPresetId,
  chessSnapshotSchema,
  type ChessClockView,
  type ChessColour,
  type ChessEndReason,
  type ChessMoveView,
  type ChessPieceType,
  type ChessPromotion,
  type ChessSnapshot,
  type GameActionBody,
  type GameTimeControl,
  type GameView,
} from '@getconnected/contracts'

/**
 * Shared web helpers for Chess (Phase 19, P19.01-P19.05; screen 12).
 *
 * Pure presentation only: the board reads the authoritative public snapshot
 * (`chessSnapshotSchema`) and the server's `legalActions`. Nothing in this
 * module decides whether a move is legal, how much time is left or who won.
 */

export const CHESS_FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const

/** Solid black glyphs (U+265A-U+265F) for BOTH colours; ink + stroke colour them. */
export const CHESS_GLYPHS: Readonly<Record<ChessPieceType, string>> = {
  k: '\u265A',
  q: '\u265B',
  r: '\u265C',
  b: '\u265D',
  n: '\u265E',
  p: '\u265F',
}

export const CHESS_PIECE_NAMES: Readonly<Record<ChessPieceType, string>> = {
  k: 'King',
  q: 'Queen',
  r: 'Rook',
  b: 'Bishop',
  n: 'Knight',
  p: 'Pawn',
}

export const CHESS_PROMOTION_NAMES: Readonly<Record<ChessPromotion, string>> = {
  q: 'Queen',
  r: 'Rook',
  b: 'Bishop',
  n: 'Knight',
}

/** Validates a raw snapshot pushed by the server; anything else is ignored. */
export function readChessSnapshot(snapshot: Record<string, unknown> | null): ChessSnapshot | null {
  if (!snapshot) return null
  const parsed = chessSnapshotSchema.safeParse(snapshot)
  return parsed.success ? parsed.data : null
}

export interface ChessPieceOnCell {
  readonly colour: ChessColour
  readonly type: ChessPieceType
}

export interface ChessBoardCell {
  /** `a8` ... `h1`. */
  readonly square: string
  readonly file: number
  /** 8 down to 1. */
  readonly rank: number
  readonly light: boolean
  readonly piece: ChessPieceOnCell | null
}

const PIECE_CHARS: Readonly<Record<string, ChessPieceType>> = {
  p: 'p',
  n: 'n',
  b: 'b',
  r: 'r',
  q: 'q',
  k: 'k',
}

/**
 * Expands the FEN placement field into 64 cells in display order (a8 first,
 * h1 last). A malformed FEN yields an empty list, never a guessed board.
 */
export function readBoardCells(fen: string): ChessBoardCell[] {
  const placement = (fen.split(' ')[0] ?? '').trim()
  const rows = placement.split('/')
  if (rows.length !== 8) return []
  const cells: ChessBoardCell[] = []
  for (let row = 0; row < 8; row += 1) {
    const rank = 8 - row
    let file = 0
    for (const ch of rows[row] ?? '') {
      if (ch >= '1' && ch <= '8') {
        const skip = Number(ch)
        for (let step = 0; step < skip; step += 1) {
          if (file > 7) return []
          cells.push({
            square: `${CHESS_FILES[file]}${rank}`,
            file,
            rank,
            light: (file + rank) % 2 === 0,
            piece: null,
          })
          file += 1
        }
        continue
      }
      const lower = ch.toLowerCase()
      const type = PIECE_CHARS[lower]
      if (!type || file > 7) return []
      cells.push({
        square: `${CHESS_FILES[file]}${rank}`,
        file,
        rank,
        light: (file + rank) % 2 === 0,
        piece: { colour: ch === lower ? 'b' : 'w', type },
      })
      file += 1
    }
    if (file !== 8) return []
  }
  return cells
}

export interface ChessMoveTarget {
  readonly to: string
  /** Empty for an ordinary move; the four choices for a promoting pawn. */
  readonly promotions: readonly ChessPromotion[]
}

export interface ChessLegalMoves {
  /** Squares that hold a piece with at least one legal destination. */
  readonly from: ReadonlySet<string>
  /** `${from}${to}` -> promotion choices ([] when the move promotes nothing). */
  readonly targets: ReadonlyMap<string, readonly ChessPromotion[]>
}

export const NO_CHESS_MOVES: ChessLegalMoves = { from: new Set(), targets: new Map() }

export function isChessPromotion(value: unknown): value is ChessPromotion {
  return typeof value === 'string' && (CHESS_PROMOTIONS as readonly string[]).includes(value)
}

/** Builds the legal-move map strictly from the server's `legalActions`. */
export function chessLegalMoves(view: GameView | null | undefined): ChessLegalMoves {
  if (!view || view.phase !== 'active' || view.gameType !== 'CHESS' || view.selfSeat === null) {
    return NO_CHESS_MOVES
  }
  const from = new Set<string>()
  const targets = new Map<string, ChessPromotion[]>()
  for (const action of view.legalActions) {
    if (action.type !== 'MOVE') continue
    const source = action.from
    const dest = action.to
    if (typeof source !== 'string' || typeof dest !== 'string') continue
    from.add(source)
    const key = `${source}${dest}`
    const list = targets.get(key) ?? []
    if (isChessPromotion(action.promotion) && !list.includes(action.promotion)) {
      list.push(action.promotion)
    }
    targets.set(key, list)
  }
  return { from, targets }
}

/** Legal destinations from one square, in file/rank order the server listed them. */
export function chessTargetsFrom(legal: ChessLegalMoves, from: string): ChessMoveTarget[] {
  const out: ChessMoveTarget[] = []
  for (const [key, promotions] of legal.targets) {
    if (key.startsWith(from) && key.length === 4) out.push({ to: key.slice(2), promotions })
  }
  return out
}

/** The MOVE intention for a chosen pair (plus promotion when the server offered choices). */
export function chessMoveAction(
  from: string,
  to: string,
  promotion?: ChessPromotion | null,
): GameActionBody {
  return promotion ? { type: 'MOVE', from, to, promotion } : { type: 'MOVE', from, to }
}

export function chessDrawAction(
  type: 'OFFER_DRAW' | 'ACCEPT_DRAW' | 'DECLINE_DRAW',
): GameActionBody {
  return { type }
}

/** True when the server currently offers this draw intention to the viewer. */
export function chessOffersAction(view: GameView, type: string): boolean {
  return view.phase === 'active' && view.legalActions.some((action) => action.type === type)
}

export function chessColourOfSeat(seat: number | null | undefined): ChessColour | null {
  if (seat === 0) return 'w'
  if (seat === 1) return 'b'
  return null
}

export function chessColourName(colour: ChessColour): string {
  return colour === 'w' ? 'White' : 'Black'
}

/** Seat names for the player strips: nickname plus public tag when the member has one. */
export function chessSeatName(
  view: GameView,
  seat: number,
): { nickname: string; tag: string | null } {
  const member = view.seats.find((entry) => entry.seat === seat)?.member
  if (!member) return { nickname: '', tag: null }
  const tag =
    member.kind === 'member' && typeof member.tag === 'string' && member.tag.length > 0
      ? `#${member.tag}`
      : null
  return { nickname: member.nickname, tag }
}

/** Short turn line for the board's status row ("Your turn", "Waiting for Nadia"). */
export function chessStatusText(view: GameView, snapshot: ChessSnapshot): string {
  if (snapshot.phase === 'finished' || snapshot.finished) return chessFinishedText(snapshot)
  if (snapshot.turnSeat !== null && snapshot.turnSeat === view.selfSeat) {
    return snapshot.check ? 'Your turn \u2014 check' : 'Your turn'
  }
  const name = view.seats.find((seat) => seat.seat === snapshot.turnSeat)?.member.nickname
  if (name) return `Waiting for ${name}`
  return 'In progress'
}

const ENDING_TEXT: Readonly<Record<ChessEndReason, string>> = {
  checkmate: 'Checkmate',
  stalemate: 'Draw by stalemate',
  insufficient_material: 'Draw by insufficient material',
  threefold_repetition: 'Draw by threefold repetition',
  fifty_move_rule: 'Draw by the fifty-move rule',
  agreement: 'Draw agreed',
  timeout: 'Time out',
  resign: 'Resignation',
}

export function chessEndingLabel(reason: ChessEndReason | string | null | undefined): string {
  if (!reason) return 'Game over'
  return ENDING_TEXT[reason as ChessEndReason] ?? String(reason).replace(/_/g, ' ')
}

/** Final line derived from the snapshot alone (used when only the board is known). */
export function chessFinishedText(snapshot: ChessSnapshot): string {
  const finished = snapshot.finished
  if (!finished) return 'Game over'
  const ending = chessEndingLabel(finished.reason)
  if (finished.winnerSeat === null) return `${ending}.`
  const winner = finished.winnerSeat === 0 ? 'White' : 'Black'
  return `${ending} \u2014 ${winner} wins.`
}

// ------------------------------------------------------------------ clocks

/** Remaining milliseconds for both colours at `nowMs` (server-aligned). */
export function chessClockRemaining(
  clock: ChessClockView,
  runningColour: ChessColour | null,
  nowMs: number,
): { w: number; b: number } {
  if (runningColour === null || clock.runningSince === null) {
    return { w: clock.whiteMs, b: clock.blackMs }
  }
  const elapsed = Math.max(0, nowMs - clock.runningSince)
  return {
    w: runningColour === 'w' ? Math.max(0, clock.whiteMs - elapsed) : clock.whiteMs,
    b: runningColour === 'b' ? Math.max(0, clock.blackMs - elapsed) : clock.blackMs,
  }
}

/** The colour whose clock is running right now, or null when no clock runs. */
export function chessRunningColour(snapshot: ChessSnapshot): ChessColour | null {
  if (snapshot.phase === 'finished' || !snapshot.clock || snapshot.clock.runningSince === null) {
    return null
  }
  return snapshot.turn
}

/**
 * `04:38` above 20 s (rounded up to the next whole second so 00:00 only shows
 * at zero) and tenths `00:09.4` under 20 s.
 */
export function formatChessClock(ms: number): string {
  const clamped = Math.max(0, ms)
  if (clamped < 20_000) {
    const tenths = Math.floor(clamped / 100)
    const seconds = Math.floor(tenths / 10)
    const rest = tenths % 10
    return `00:${String(seconds).padStart(2, '0')}.${rest}`
  }
  const totalSeconds = Math.ceil(clamped / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

// ----------------------------------------------------------------- history

/**
 * Move-pair strings for the history row, e.g. `1.  e4  e5`, `2. Nf3 Nc6`.
 * SAN tokens are right-aligned in width 3 like the approved screen-12 row.
 * Only the last `maxPairs` pairs are returned.
 */
export function formatChessPairs(moves: readonly ChessMoveView[], maxPairs = 3): string[] {
  const totalPairs = Math.ceil(moves.length / 2)
  if (totalPairs === 0) return []
  const first = Math.max(1, totalPairs - maxPairs + 1)
  const lines: string[] = []
  for (let pair = first; pair <= totalPairs; pair += 1) {
    const white = moves[(pair - 1) * 2]?.san ?? ''
    const black = moves[(pair - 1) * 2 + 1]?.san ?? ''
    const whiteCell = white ? white.padStart(3) : '   '
    const blackCell = black ? black.padStart(3) : ''
    // `1.  e4  e5`, `2. Nf3 Nc6`: every SAN token is right-aligned in 3 chars.
    lines.push(`${pair}. ${whiteCell}${blackCell ? ` ${blackCell}` : ''}`.trimEnd())
  }
  return lines
}

/** Full history as numbered pair rows for the "All moves" disclosure. */
export function formatChessHistory(moves: readonly ChessMoveView[]): string[] {
  return formatChessPairs(moves, Number.MAX_SAFE_INTEGER)
}

// ---------------------------------------------------------- time controls

export interface ChessTimeControlOption {
  readonly id: string
  readonly label: string
  readonly timeControl: GameTimeControl | null
}

/** Picker options: Untimed, Bullet, Blitz 3+2, Blitz 5 min, Rapid. */
export function chessTimeControlOptions(): ChessTimeControlOption[] {
  return CHESS_TIME_CONTROL_PRESETS.map((preset) => ({
    id: preset.id,
    label: `${preset.name} \u00b7 ${preset.detail}`,
    timeControl: preset.timeControl ? { ...preset.timeControl } : null,
  }))
}

/** Resolves a picker value back to the exact time control sent to the server. */
export function chessTimeControlForId(id: string): GameTimeControl | null {
  const preset = CHESS_TIME_CONTROL_PRESETS.find((entry) => entry.id === id)
  if (!preset) return null
  return preset.timeControl ? { ...preset.timeControl } : null
}

/** The picker id for an existing time control (custom clocks fall back to 5 min). */
export function chessTimeControlId(timeControl: GameTimeControl | null): string {
  const id = chessPresetId(timeControl)
  return id === 'custom' ? 'blitz' : id
}

// ------------------------------------------------------- captured pieces

/** Pieces captured BY a colour, as glyphs: White's captures are Black's lost pieces. */
export function chessCapturedBy(snapshot: ChessSnapshot, colour: ChessColour): ChessPieceType[] {
  return colour === 'w' ? [...snapshot.captured.b] : [...snapshot.captured.w]
}
