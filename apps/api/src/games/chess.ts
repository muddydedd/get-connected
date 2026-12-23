import { Chess, type Move } from 'chess.js'
import {
  CHESS_DEFAULT_TIME_CONTROL,
  CHESS_PROMOTIONS,
  CHESS_START_FEN,
  CHESS_VARIANT,
  chessSnapshotSchema,
  type ChessColour,
  type ChessEndReason,
  type ChessFinished,
  type ChessMoveView,
  type ChessPromotion,
  type ChessSnapshot,
  type GameActionBody,
  type GameTimeControl,
} from '@getconnected/contracts'
import type {
  GameAdapter,
  GameAdapterContext,
  GameAdapterOutcome,
  GameApplyResult,
} from './adapter.js'

/**
 * Authoritative Chess adapter (Phase 19, P19.01-P19.03).
 *
 * Rules come from the pinned `chess.js` engine (BSD-2-Clause, server-side
 * only); this module adds the things the library does not own: the sealed
 * two-seat colour assignment, draw offers and agreement, the server-owned
 * clocks and timeout settlement, and a JSON-safe board state.
 *
 * State is only the list of accepted moves plus clock / draw-offer / result
 * metadata. Every call replays that list from the standard starting position,
 * so a reconnect, a service restart or a different API process rebuilds the
 * exact game - including the full position history that threefold repetition
 * needs - from the same compact record.
 *
 * Seat 0 is White and moves first; seat 1 is Black. The written rule set and
 * every documented edge case live in `docs/CHESS.md`.
 */

/** One accepted move as stored in the board state. */
export interface ChessMoveRecord {
  readonly from: string
  readonly to: string
  readonly promotion?: ChessPromotion
}

/** Server-owned clock; remaining times are as of `runningSince`. */
export interface ChessClockState {
  readonly initialMs: number
  readonly incrementMs: number
  readonly whiteMs: number
  readonly blackMs: number
  readonly runningSince: number | null
}

export interface ChessState {
  readonly variant: typeof CHESS_VARIANT
  readonly moves: readonly ChessMoveRecord[]
  readonly clock: ChessClockState | null
  readonly drawOfferBy: 0 | 1 | null
  readonly finished: ChessFinished | null
}

const MOVE_KEYS = new Set(['type', 'from', 'to', 'promotion'])
const SQUARE_PATTERN = /^[a-h][1-8]$/
const ILLEGAL = { ok: false, reason: 'ILLEGAL_ACTION' } as const

function isPromotion(value: unknown): value is ChessPromotion {
  return typeof value === 'string' && (CHESS_PROMOTIONS as readonly string[]).includes(value)
}

export function colourOfSeat(seat: number): ChessColour | null {
  if (seat === 0) return 'w'
  if (seat === 1) return 'b'
  return null
}

/** The colour whose clock runs (the side to move), derived from the move count. */
export function activeColourOf(state: ChessState): ChessColour {
  return state.moves.length % 2 === 0 ? 'w' : 'b'
}

export interface ChessReplayEntry {
  readonly move: Move
  readonly check: boolean
  readonly checkmate: boolean
}

export interface ChessReplay {
  readonly chess: Chess
  readonly entries: readonly ChessReplayEntry[]
}

/**
 * Rebuilds the exact position from the accepted move list. Replaying from the
 * standard starting position (never from a bare FEN) is what keeps repetition
 * history intact across reconnects. Returns null if a stored move is corrupt.
 */
export function replayMoves(moves: readonly ChessMoveRecord[]): ChessReplay | null {
  const chess = new Chess(CHESS_START_FEN)
  const entries: ChessReplayEntry[] = []
  for (const record of moves) {
    if (
      typeof record.from !== 'string' ||
      typeof record.to !== 'string' ||
      !SQUARE_PATTERN.test(record.from) ||
      !SQUARE_PATTERN.test(record.to)
    ) {
      return null
    }
    try {
      const applied = record.promotion
        ? chess.move({ from: record.from, to: record.to, promotion: record.promotion })
        : chess.move({ from: record.from, to: record.to })
      entries.push({ move: applied, check: chess.inCheck(), checkmate: chess.isCheckmate() })
    } catch {
      return null
    }
  }
  return { chess, entries }
}

/**
 * Automatic end of a position, in the documented priority order:
 * checkmate, stalemate, insufficient material, threefold repetition, then the
 * fifty-move rule. Every draw here is automatic - there is no manual claim.
 */
export function chessFinishFrom(chess: Chess): ChessFinished | null {
  if (chess.isCheckmate()) {
    // The side to move is mated; the other seat won.
    return { reason: 'checkmate', winnerSeat: chess.turn() === 'w' ? 1 : 0 }
  }
  const draw = (reason: ChessEndReason): ChessFinished => ({ reason, winnerSeat: null })
  if (chess.isStalemate()) return draw('stalemate')
  if (chess.isInsufficientMaterial()) return draw('insufficient_material')
  if (chess.isThreefoldRepetition()) return draw('threefold_repetition')
  if (chess.isDrawByFiftyMoves()) return draw('fifty_move_rule')
  return null
}

/** Every legal move as an intention, promoting pawns listed with all four choices. */
export function chessMoveActions(chess: Chess): GameActionBody[] {
  if (chess.isGameOver()) return []
  const verbose = chess.moves({ verbose: true })
  const actions: GameActionBody[] = []
  for (const move of verbose) {
    actions.push(
      move.promotion
        ? { type: 'MOVE', from: move.from, to: move.to, promotion: move.promotion }
        : { type: 'MOVE', from: move.from, to: move.to },
    )
  }
  return actions
}

/** Draw intentions available to one seat in a playing position. */
function drawActions(drawOfferBy: 0 | 1 | null, seat: number): GameActionBody[] {
  if (drawOfferBy === null) return [{ type: 'OFFER_DRAW' }]
  if (drawOfferBy === seat) return []
  return [{ type: 'ACCEPT_DRAW' }, { type: 'DECLINE_DRAW' }]
}

function buildSnapshot(state: ChessState, replay: ChessReplay): ChessSnapshot {
  const { chess, entries } = replay
  const playing = state.finished === null
  const moves: ChessMoveView[] = entries.map((entry, index) => ({
    ply: index + 1,
    san: entry.move.san,
    from: entry.move.from,
    to: entry.move.to,
    colour: entry.move.color,
    piece: entry.move.piece,
    captured: entry.move.captured ?? null,
    promotion: entry.move.promotion ?? null,
    check: entry.check,
    checkmate: entry.checkmate,
  }))
  const captured: { w: ChessMoveView['piece'][]; b: ChessMoveView['piece'][] } = { w: [], b: [] }
  for (const entry of entries) {
    const taken = entry.move.captured
    // w lists White's lost pieces (taken by Black),  lists Black's.
    if (taken) captured[entry.move.color === 'w' ? 'b' : 'w'].push(taken)
  }
  const last = entries.length > 0 ? entries[entries.length - 1] : undefined
  const turn = playing ? chess.turn() : null
  return chessSnapshotSchema.parse({
    variant: CHESS_VARIANT,
    fen: chess.fen(),
    turn,
    turnSeat: turn === null ? null : turn === 'w' ? 0 : 1,
    check: playing && chess.inCheck(),
    phase: playing ? 'playing' : 'finished',
    moves,
    lastMove: last ? { from: last.move.from, to: last.move.to } : null,
    captured,
    clock: state.clock
      ? {
          initialMs: state.clock.initialMs,
          incrementMs: state.clock.incrementMs,
          whiteMs: state.clock.whiteMs,
          blackMs: state.clock.blackMs,
          runningSince: state.clock.runningSince,
        }
      : null,
    drawOfferBy: state.drawOfferBy,
    finished: state.finished,
  })
}

function outcomeOf(state: ChessState): GameAdapterOutcome | null {
  const finished = state.finished
  if (!finished) return null
  if (finished.winnerSeat === null) {
    return {
      status: 'FINISHED',
      reason: finished.reason,
      winners: [],
      standings: [
        { seat: 0, outcome: 'DRAW', rank: null },
        { seat: 1, outcome: 'DRAW', rank: null },
      ],
    }
  }
  const winner = finished.winnerSeat
  return {
    status: 'FINISHED',
    reason: finished.reason,
    winners: [winner],
    // Standings always list seats in seat order (0 then 1).
    standings: [0, 1].map((seat) =>
      seat === winner
        ? { seat, outcome: 'WIN' as const, rank: 1 }
        : { seat, outcome: 'LOSS' as const, rank: 2 },
    ),
  }
}

export function createChessAdapter(): GameAdapter<ChessState> {
  function initialState(context: GameAdapterContext): ChessState {
    const control = context.timeControl
    const clock: ChessClockState | null = control
      ? {
          initialMs: control.initialSeconds * 1000,
          incrementMs: control.incrementSeconds * 1000,
          whiteMs: control.initialSeconds * 1000,
          blackMs: control.initialSeconds * 1000,
          // White moves first, so White's clock starts the moment the game starts.
          runningSince: context.nowMs,
        }
      : null
    return { variant: CHESS_VARIANT, moves: [], clock, drawOfferBy: null, finished: null }
  }

  function legalActions(state: ChessState, seat: number): readonly GameActionBody[] {
    if (state.finished) return []
    const colour = colourOfSeat(seat)
    if (!colour) return []
    const replay = replayMoves(state.moves)
    if (!replay) return []
    const actions: GameActionBody[] = []
    // Moves only for the side to move; draw decisions for either seat at any time.
    if (replay.chess.turn() === colour) actions.push(...chessMoveActions(replay.chess))
    actions.push(...drawActions(state.drawOfferBy, seat))
    return actions
  }

  function finish(
    state: ChessState,
    finished: ChessFinished,
    clock: ChessClockState | null,
  ): ChessState {
    return {
      ...state,
      clock: clock ? { ...clock, runningSince: null } : null,
      drawOfferBy: null,
      finished,
    }
  }

  function applyMove(
    state: ChessState,
    seat: number,
    action: GameActionBody,
    context: GameAdapterContext,
  ): GameApplyResult<ChessState> {
    const colour = colourOfSeat(seat)
    if (!colour) return ILLEGAL
    for (const key of Object.keys(action)) {
      if (!MOVE_KEYS.has(key)) return ILLEGAL
    }
    const from = action.from
    const to = action.to
    if (typeof from !== 'string' || typeof to !== 'string') return ILLEGAL
    if (!SQUARE_PATTERN.test(from) || !SQUARE_PATTERN.test(to)) return ILLEGAL
    if (
      action.promotion !== undefined &&
      action.promotion !== null &&
      !isPromotion(action.promotion)
    ) {
      return ILLEGAL
    }
    // `promotion: null` is treated exactly like an omitted promotion.
    const requestedPromotion = isPromotion(action.promotion) ? action.promotion : undefined

    const replay = replayMoves(state.moves)
    if (!replay) return ILLEGAL
    const { chess } = replay
    if (chess.turn() !== colour) return { ok: false, reason: 'NOT_YOUR_TURN' }

    let applied: Move
    try {
      // chess.js refuses a promotion without (or with an unknown) choice, and
      // ignores `promotion` on every other move.
      applied = requestedPromotion
        ? chess.move({ from, to, promotion: requestedPromotion })
        : chess.move({ from, to })
    } catch {
      return ILLEGAL
    }
    if (applied.color !== colour) return ILLEGAL
    // A promotion choice on a move that does not promote is a forged intention.
    if (requestedPromotion !== undefined && applied.promotion === undefined) return ILLEGAL

    let clock = state.clock
    if (clock && clock.runningSince !== null) {
      const remainingAtMove = colour === 'w' ? clock.whiteMs : clock.blackMs
      const elapsed = Math.max(0, context.nowMs - clock.runningSince)
      const remaining = remainingAtMove - elapsed
      // Defensive: a move arriving at or after the flag fell is never accepted.
      // The service resolves the deadline first, so this is unreachable there.
      if (remaining <= 0) return ILLEGAL
      const afterIncrement = remaining + clock.incrementMs
      clock = {
        ...clock,
        whiteMs: colour === 'w' ? afterIncrement : clock.whiteMs,
        blackMs: colour === 'b' ? afterIncrement : clock.blackMs,
        runningSince: context.nowMs,
      }
    }

    const record: ChessMoveRecord = isPromotion(applied.promotion)
      ? { from: applied.from, to: applied.to, promotion: applied.promotion }
      : { from: applied.from, to: applied.to }
    const moved: ChessState = {
      ...state,
      moves: [...state.moves, record],
      clock,
      // Any accepted move lapses an open draw offer.
      drawOfferBy: null,
    }
    const finished = chessFinishFrom(chess)
    return { ok: true, state: finished ? finish(moved, finished, clock) : moved }
  }

  function applyAction(
    state: ChessState,
    seat: number,
    action: GameActionBody,
    context: GameAdapterContext,
  ): GameApplyResult<ChessState> {
    if (state.finished) return ILLEGAL
    const colour = colourOfSeat(seat)
    if (!colour) return ILLEGAL

    if (action.type === 'MOVE') return applyMove(state, seat, action, context)

    if (action.type === 'OFFER_DRAW') {
      if (Object.keys(action).length !== 1) return ILLEGAL
      if (state.drawOfferBy !== null) return ILLEGAL
      const replay = replayMoves(state.moves)
      if (!replay || replay.chess.isGameOver()) return ILLEGAL
      return { ok: true, state: { ...state, drawOfferBy: seat === 0 ? 0 : 1 } }
    }

    if (action.type === 'ACCEPT_DRAW' || action.type === 'DECLINE_DRAW') {
      if (Object.keys(action).length !== 1) return ILLEGAL
      const offer = state.drawOfferBy
      if (offer === null || offer === seat) return ILLEGAL
      if (action.type === 'DECLINE_DRAW')
        return { ok: true, state: { ...state, drawOfferBy: null } }
      const replay = replayMoves(state.moves)
      if (!replay || replay.chess.isGameOver()) return ILLEGAL
      return {
        ok: true,
        state: finish(state, { reason: 'agreement', winnerSeat: null }, state.clock),
      }
    }

    return ILLEGAL
  }

  function publicSnapshot(state: ChessState): Record<string, unknown> {
    const replay = replayMoves(state.moves)
    if (!replay) {
      return chessSnapshotSchema.parse({
        variant: CHESS_VARIANT,
        fen: CHESS_START_FEN,
        turn: null,
        turnSeat: null,
        check: false,
        phase: 'finished',
        moves: [],
        lastMove: null,
        captured: { w: [], b: [] },
        clock: null,
        drawOfferBy: null,
        finished: state.finished ?? { reason: 'agreement', winnerSeat: null },
      })
    }
    return buildSnapshot(state, replay)
  }

  function deadline(state: ChessState): number | null {
    const clock = state.clock
    if (state.finished || !clock || clock.runningSince === null) return null
    const activeMs = activeColourOf(state) === 'w' ? clock.whiteMs : clock.blackMs
    return clock.runningSince + activeMs
  }

  function applyDeadline(
    state: ChessState,
    context: GameAdapterContext,
  ): GameApplyResult<ChessState> {
    const expiresAt = deadline(state)
    const clock = state.clock
    if (state.finished || !clock || expiresAt === null) return ILLEGAL
    // Never settles early: the clock only flags once the server time reaches it.
    if (context.nowMs < expiresAt) return ILLEGAL
    const loserColour = activeColourOf(state)
    const loserSeat = loserColour === 'w' ? 0 : 1
    const flagged: ChessClockState = {
      ...clock,
      whiteMs: loserColour === 'w' ? 0 : clock.whiteMs,
      blackMs: loserColour === 'b' ? 0 : clock.blackMs,
      runningSince: null,
    }
    return {
      ok: true,
      state: finish(state, { reason: 'timeout', winnerSeat: loserSeat === 0 ? 1 : 0 }, flagged),
    }
  }

  /** Runtime-driven ending (resignation): stop the clocks, freeze the offer. */
  function concede(state: ChessState, winnerSeat: number | null): ChessState {
    if (state.finished) return state
    const stopped = state.clock ? { ...state.clock, runningSince: null } : null
    const finished: ChessFinished =
      winnerSeat === 0 || winnerSeat === 1
        ? { reason: 'resign', winnerSeat }
        : { reason: 'agreement', winnerSeat: null }
    return { ...state, drawOfferBy: null, clock: stopped, finished }
  }

  return {
    gameType: 'CHESS',
    // Chess is a two-player game: Duo rooms only, never Squad.
    roomTypes: ['duo'],
    initialState,
    legalActions,
    applyAction,
    publicSnapshot,
    outcome: outcomeOf,
    deadline,
    applyDeadline,
    defaultTimeControl: (): GameTimeControl => ({ ...CHESS_DEFAULT_TIME_CONTROL }),
    concede,
  }
}
