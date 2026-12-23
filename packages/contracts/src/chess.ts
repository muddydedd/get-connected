import { z } from 'zod'
import type { GameTimeControl } from './games.js'

/**
 * Shared Chess contract (Phase 19, P19.01-P19.05).
 *
 * Pure data: the server adapter (`apps/api/src/games/chess.ts`) is the only
 * authority on legality, clocks and results. The web board reads exactly this
 * public snapshot and never decides a rule locally. Seat 0 is White and seat 1
 * is Black; seat 0 moves first.
 *
 * Draws are automatic where chess.js can prove them (stalemate, insufficient
 * material, threefold repetition, fifty-move rule) and by agreement through
 * OFFER_DRAW / ACCEPT_DRAW. There is no manual claim button: see
 * `docs/CHESS.md` for the full rule list and edge cases.
 */

export const CHESS_VARIANT = 'chess'
export const CHESS_START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'

export const CHESS_COLOURS = ['w', 'b'] as const
export type ChessColour = (typeof CHESS_COLOURS)[number]
export const chessColourSchema = z.enum(CHESS_COLOURS)

export const CHESS_PIECE_TYPES = ['p', 'n', 'b', 'r', 'q', 'k'] as const
export type ChessPieceType = (typeof CHESS_PIECE_TYPES)[number]
export const chessPieceTypeSchema = z.enum(CHESS_PIECE_TYPES)

/** Promotion choices in the order the picker shows them (queen first). */
export const CHESS_PROMOTIONS = ['q', 'r', 'b', 'n'] as const
export type ChessPromotion = (typeof CHESS_PROMOTIONS)[number]
export const chessPromotionSchema = z.enum(CHESS_PROMOTIONS)

export const chessSquareSchema = z
  .string()
  .regex(/^[a-h][1-8]$/, 'A square is a file a-h followed by a rank 1-8')

/** `MOVE` submits `{from, to}` plus `promotion` when a pawn reaches the last rank. */
export const CHESS_ACTION_TYPES = ['MOVE', 'OFFER_DRAW', 'ACCEPT_DRAW', 'DECLINE_DRAW'] as const
export type ChessActionType = (typeof CHESS_ACTION_TYPES)[number]

export const CHESS_END_REASONS = [
  'checkmate',
  'stalemate',
  'insufficient_material',
  'threefold_repetition',
  'fifty_move_rule',
  'agreement',
  'timeout',
  /** The runtime ended the game because a seat resigned (forfeit). */
  'resign',
] as const
export type ChessEndReason = (typeof CHESS_END_REASONS)[number]
export const chessEndReasonSchema = z.enum(CHESS_END_REASONS)

export const chessMoveViewSchema = z
  .object({
    /** Half-move number, starting at 1 for White's first move. */
    ply: z.number().int().min(1).max(8192),
    san: z.string().min(1).max(16),
    from: chessSquareSchema,
    to: chessSquareSchema,
    colour: chessColourSchema,
    piece: chessPieceTypeSchema,
    captured: chessPieceTypeSchema.nullable(),
    promotion: chessPieceTypeSchema.nullable(),
    check: z.boolean(),
    checkmate: z.boolean(),
  })
  .strict()
export type ChessMoveView = z.infer<typeof chessMoveViewSchema>

/**
 * Server-owned clocks. `whiteMs`/`blackMs` are the remaining times at
 * `runningSince`; the side to move is running while `runningSince` is set.
 * Clients derive the display from `serverTime` and never send clock values.
 */
export const chessClockViewSchema = z
  .object({
    initialMs: z.number().int().min(0).max(7_200_000),
    incrementMs: z.number().int().min(0).max(60_000),
    /** Remaining time may exceed the initial budget through increments. */
    whiteMs: z.number().int().min(0).max(86_400_000),
    blackMs: z.number().int().min(0).max(86_400_000),
    runningSince: z.number().int().nonnegative().nullable(),
  })
  .strict()
export type ChessClockView = z.infer<typeof chessClockViewSchema>

export const chessLastMoveSchema = z
  .object({ from: chessSquareSchema, to: chessSquareSchema })
  .strict()
export type ChessLastMove = z.infer<typeof chessLastMoveSchema>

export const chessFinishedSchema = z
  .object({
    reason: chessEndReasonSchema,
    /** Seat that won, or null for a draw. */
    winnerSeat: z.union([z.literal(0), z.literal(1)]).nullable(),
  })
  .strict()
export type ChessFinished = z.infer<typeof chessFinishedSchema>

const capturedListSchema = z.array(chessPieceTypeSchema).max(15)

export const chessSnapshotSchema = z
  .object({
    variant: z.literal(CHESS_VARIANT),
    fen: z.string().min(16).max(128),
    turn: chessColourSchema.nullable(),
    turnSeat: z.union([z.literal(0), z.literal(1)]).nullable(),
    check: z.boolean(),
    phase: z.enum(['playing', 'finished']),
    moves: z.array(chessMoveViewSchema).max(8192),
    lastMove: chessLastMoveSchema.nullable(),
    /**
     * Pieces captured so far: `w` lists White's lost pieces (taken by Black),
     * `b` lists Black's lost pieces (taken by White), in capture order.
     */
    captured: z.object({ w: capturedListSchema, b: capturedListSchema }).strict(),
    /** Null for untimed games. */
    clock: chessClockViewSchema.nullable(),
    drawOfferBy: z.union([z.literal(0), z.literal(1)]).nullable(),
    finished: chessFinishedSchema.nullable(),
  })
  .strict()
export type ChessSnapshot = z.infer<typeof chessSnapshotSchema>

// ---------------------------------------------------------------------------
// Time controls
// ---------------------------------------------------------------------------

export interface ChessTimeControlPreset {
  id: string
  name: string
  detail: string
  /** Null is the untimed preset. */
  timeControl: GameTimeControl | null
}

export const CHESS_DEFAULT_TIME_CONTROL: GameTimeControl = {
  initialSeconds: 300,
  incrementSeconds: 0,
}

export const CHESS_TIME_CONTROL_PRESETS: readonly ChessTimeControlPreset[] = [
  { id: 'untimed', name: 'Untimed', detail: 'No clock', timeControl: null },
  {
    id: 'bullet',
    name: 'Bullet',
    detail: '1 min',
    timeControl: { initialSeconds: 60, incrementSeconds: 0 },
  },
  {
    id: 'blitz3',
    name: 'Blitz',
    detail: '3 + 2',
    timeControl: { initialSeconds: 180, incrementSeconds: 2 },
  },
  {
    id: 'blitz',
    name: 'Blitz',
    detail: '5 min',
    timeControl: { initialSeconds: 300, incrementSeconds: 0 },
  },
  {
    id: 'rapid',
    name: 'Rapid',
    detail: '10 min',
    timeControl: { initialSeconds: 600, incrementSeconds: 0 },
  },
]

export function chessPresetId(timeControl: GameTimeControl | null): string {
  if (!timeControl) return 'untimed'
  const match = CHESS_TIME_CONTROL_PRESETS.find(
    (preset) =>
      preset.timeControl !== null &&
      preset.timeControl.initialSeconds === timeControl.initialSeconds &&
      preset.timeControl.incrementSeconds === timeControl.incrementSeconds,
  )
  return match ? match.id : 'custom'
}

function clockDetail(timeControl: GameTimeControl): string {
  const { initialSeconds, incrementSeconds } = timeControl
  const base =
    initialSeconds % 60 === 0
      ? `${initialSeconds / 60} min`
      : `${Math.floor(initialSeconds / 60)}:${String(initialSeconds % 60).padStart(2, '0')}`
  return incrementSeconds > 0 ? `${base} + ${incrementSeconds}` : base
}

function clockName(timeControl: GameTimeControl): string {
  if (timeControl.initialSeconds < 180) return 'Bullet'
  if (timeControl.initialSeconds < 600) return 'Blitz'
  if (timeControl.initialSeconds <= 1800) return 'Rapid'
  return 'Classical'
}

/** e.g. `Blitz  /  5 min` (the screen-12 subtitle) or `Untimed`. */
export function chessTimeControlLabel(timeControl: GameTimeControl | null): string {
  if (!timeControl) return 'Untimed'
  return `${clockName(timeControl)}  /  ${clockDetail(timeControl)}`
}

/** Short form for buttons and tags, e.g. `5 min`, `3 + 2`, `Untimed`. */
export function chessTimeControlShort(timeControl: GameTimeControl | null): string {
  if (!timeControl) return 'Untimed'
  return clockDetail(timeControl)
}
