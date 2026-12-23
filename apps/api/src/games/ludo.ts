import { randomInt } from 'node:crypto'
import type { GameActionBody, GameStanding } from '@getconnected/contracts'
import {
  LUDO_BASE,
  LUDO_HOME_PROGRESS,
  LUDO_LAST_TRACK_PROGRESS,
  LUDO_START_OFFSETS,
  LUDO_TOKENS_PER_SEAT,
  LUDO_VARIANT,
  isLudoSafeOffset,
  ludoColoursForSeats,
  ludoTrackOffset,
  type LudoColour,
} from '@getconnected/contracts'
import type {
  GameAdapter,
  GameAdapterContext,
  GameAdapterOutcome,
  GameApplyResult,
  GamePublicSnapshot,
} from './adapter.js'

/**
 * Authoritative Ludo adapter for two (Duo) and four (Squad) seats (Phase 18,
 * P18.01-P18.03).
 *
 * The written rule set lives in `docs/LUDO.md`; this module is its only
 * executable form. The board is a 15x15 grid with a 52-cell clockwise shared
 * track (offsets 0-51), four colour starts at offsets 0/13/26/39, eight safe
 * cells (starts + stars at 8/21/34/47) and a private five-cell home lane per
 * colour followed by the finish.
 *
 * Token positions:
 *   -1      in the home base
 *   0       on the seat's start cell
 *   1..50   on the shared track (absolute offset = (start + position) mod 52)
 *   51..55  in the home lane (index = position - 51)
 *   56      home (finished)
 *
 * A token needs exactly 56 steps from its start cell to home (50 track steps,
 * then 6 home-lane steps). Entering from base with a six lands on progress 0.
 *
 * Dice are generated with `node:crypto.randomInt(1, 7)`. A test may inject a
 * deterministic die through `createLudoAdapter({ rollDie })`; production never
 * does.
 */

export {
  LUDO_VARIANT,
  LUDO_TRACK_LENGTH,
  LUDO_TOKENS_PER_SEAT,
  LUDO_LAST_TRACK_PROGRESS,
  LUDO_FIRST_HOME_LANE_PROGRESS,
  LUDO_HOME_PROGRESS,
  LUDO_BASE,
  LUDO_COLOURS,
  LUDO_DUO_COLOURS,
  LUDO_START_OFFSETS,
  LUDO_SAFE_OFFSETS,
  LUDO_ROUTE,
  LUDO_HOME_LANES,
  LUDO_FINISH_CELL,
  LUDO_BASE_ORIGINS,
  LUDO_BASE_SLOT_OFFSETS,
  ludoColoursForSeats,
  ludoStartOffset,
  isLudoSafeOffset,
  ludoTrackOffset,
  ludoCellOf,
  ludoBaseSlotCentre,
} from '@getconnected/contracts'
export type { LudoColour } from '@getconnected/contracts'

export type LudoActivePhase = 'awaiting_roll' | 'awaiting_move'
export type LudoPhase = LudoActivePhase | 'finished'

export interface LudoRollAction {
  readonly type: 'ROLL'
  readonly seat: number
  readonly die: number
  /** True when a third consecutive six was forfeited without a move. */
  readonly forfeited: boolean
  /** True when the roll ended the turn (forfeit or no legal move). */
  readonly endedTurn: boolean
}

export interface LudoMoveAction {
  readonly type: 'MOVE'
  readonly seat: number
  readonly token: number
  readonly from: number
  readonly to: number
  readonly captured: boolean
  /** Seat numbers whose tokens were sent to base (may repeat per token). */
  readonly capturedSeats: readonly number[]
  /** Token numbers of the captured tokens, aligned with `capturedSeats`. */
  readonly capturedTokens: readonly number[]
  readonly ranked: boolean
  readonly extraRoll: boolean
}

export type LudoLastAction = LudoRollAction | LudoMoveAction

export interface LudoState {
  readonly variant: typeof LUDO_VARIANT
  readonly seats: number
  readonly colours: readonly LudoColour[]
  /** `tokens[seat][token]` -> position (-1 base, 0..50 track, 51..55 lane, 56 home). */
  readonly tokens: readonly (readonly number[])[]
  readonly turn: number
  readonly phase: LudoPhase
  /** The rolled value while `awaiting_move`; null in `awaiting_roll`/`finished`. */
  readonly die: number | null
  /** Consecutive sixes rolled by the turn holder in the current turn chain. */
  readonly sixStreak: number
  /** Seats in finishing order. */
  readonly ranked: readonly number[]
  readonly moveCount: number
  readonly rollCount: number
  readonly lastAction: LudoLastAction | null
}

/** Dice source: returns a uniform integer in 1..6. */
export type LudoDie = () => number

/** Cryptographic die used in production: uniform over 1..6. */
export const rollCryptoDie: LudoDie = () => randomInt(1, 7)

/**
 * Test-only deterministic die (never used in production). The same seed
 * produces the same sequence on every run so seeded full games are repeatable.
 */
export function createSeededLudoDie(seed: string | number): LudoDie {
  const text = String(seed)
  let h = 2166136261 >>> 0
  for (let index = 0; index < text.length; index += 1) {
    h ^= text.charCodeAt(index)
    h = Math.imul(h, 16777619)
  }
  let state = h >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    const ratio = ((t ^ (t >>> 14)) >>> 0) / 4294967296
    return 1 + Math.floor(ratio * 6)
  }
}

function isLudoState(value: unknown): value is LudoState {
  if (!value || typeof value !== 'object') return false
  const state = value as Partial<LudoState>
  return (
    state.variant === LUDO_VARIANT &&
    typeof state.seats === 'number' &&
    Array.isArray(state.tokens) &&
    typeof state.turn === 'number' &&
    (state.phase === 'awaiting_roll' ||
      state.phase === 'awaiting_move' ||
      state.phase === 'finished') &&
    Array.isArray(state.ranked)
  )
}

function isRollAction(action: GameActionBody): boolean {
  const keys = Object.keys(action)
  return keys.length === 1 && action.type === 'ROLL'
}

function tokenFromAction(action: GameActionBody): number | null {
  const keys = Object.keys(action)
  if (keys.length !== 2 || action.type !== 'MOVE') return null
  const token = action.token
  if (typeof token !== 'number' || !Number.isInteger(token)) return null
  if (token < 0 || token >= LUDO_TOKENS_PER_SEAT) return null
  return token
}

function isRanked(state: LudoState, seat: number): boolean {
  return state.ranked.includes(seat)
}

function allHome(state: LudoState, seat: number): boolean {
  const tokens = state.tokens[seat]
  return tokens !== undefined && tokens.every((position) => position === LUDO_HOME_PROGRESS)
}

/** Token indexes the seat may move right now (empty unless it is their move). */
export function legalLudoTokens(state: LudoState, seat: number): number[] {
  if (state.phase !== 'awaiting_move' || state.die === null) return []
  if (state.turn !== seat || seat < 0 || seat >= state.seats || isRanked(state, seat)) return []
  const die = state.die
  const tokens = state.tokens[seat]
  if (!tokens) return []
  const legal: number[] = []
  for (let token = 0; token < LUDO_TOKENS_PER_SEAT; token += 1) {
    const position = tokens[token] ?? LUDO_BASE
    if (position === LUDO_BASE) {
      if (die === 6) legal.push(token)
      continue
    }
    if (position >= LUDO_HOME_PROGRESS) continue
    if (position + die <= LUDO_HOME_PROGRESS) legal.push(token)
  }
  return legal
}

/** Next seat in ascending cyclic order that is not yet ranked. */
function nextActiveSeat(state: LudoState, after: number): number {
  for (let step = 1; step <= state.seats; step += 1) {
    const candidate = (after + step) % state.seats
    if (!isRanked(state, candidate)) return candidate
  }
  return after
}

function turnEnds(
  state: LudoState,
  seat: number,
): Pick<LudoState, 'turn' | 'phase' | 'die' | 'sixStreak'> {
  return {
    turn: nextActiveSeat(state, seat),
    phase: 'awaiting_roll',
    die: null,
    sixStreak: 0,
  }
}

function cloneLastAction(action: LudoLastAction): LudoLastAction {
  if (action.type === 'ROLL') return { ...action }
  return {
    ...action,
    capturedSeats: [...action.capturedSeats],
    capturedTokens: [...action.capturedTokens],
  }
}

function standingsFor(state: LudoState): GameStanding[] {
  return state.ranked.map((seat, index) => ({
    seat,
    outcome: index === 0 ? 'WIN' : 'LOSS',
    rank: index + 1,
  }))
}

export interface LudoAdapterOptions {
  /** Test-only deterministic die. Production omits it (crypto dice). */
  readonly rollDie?: LudoDie
}

export function createLudoAdapter(options: LudoAdapterOptions = {}): GameAdapter<LudoState> {
  const rollDie = options.rollDie ?? rollCryptoDie

  return {
    gameType: 'LUDO',
    roomTypes: ['duo', 'squad'],

    initialState(context: GameAdapterContext): LudoState {
      const seats = context.seats.length
      const colours = ludoColoursForSeats(seats)
      return {
        variant: LUDO_VARIANT,
        seats,
        colours,
        tokens: colours.map(() => Array.from({ length: LUDO_TOKENS_PER_SEAT }, () => LUDO_BASE)),
        turn: 0,
        phase: 'awaiting_roll',
        die: null,
        sixStreak: 0,
        ranked: [],
        moveCount: 0,
        rollCount: 0,
        lastAction: null,
      }
    },

    legalActions(state, seat): readonly GameActionBody[] {
      if (!isLudoState(state) || state.phase === 'finished') return []
      if (seat !== state.turn || seat < 0 || seat >= state.seats || isRanked(state, seat)) {
        return []
      }
      if (state.phase === 'awaiting_roll') return [{ type: 'ROLL' }]
      return legalLudoTokens(state, seat).map((token) => ({ type: 'MOVE', token }))
    },

    applyAction(state, seat, action): GameApplyResult<LudoState> {
      if (!isLudoState(state)) return { ok: false, reason: 'ILLEGAL_ACTION' }
      if (state.phase === 'finished') return { ok: false, reason: 'ILLEGAL_ACTION' }
      if (state.turn !== seat || seat < 0 || seat >= state.seats || isRanked(state, seat)) {
        return { ok: false, reason: 'NOT_YOUR_TURN' }
      }

      // ------------------------------------------------------------- ROLL
      if (isRollAction(action)) {
        if (state.phase !== 'awaiting_roll') return { ok: false, reason: 'ILLEGAL_ACTION' }
        const die = rollDie()
        if (!Number.isInteger(die) || die < 1 || die > 6) {
          throw new Error(`Ludo die returned an invalid value: ${String(die)}`)
        }
        const rollCount = state.rollCount + 1

        // Third consecutive six: the roll is forfeited and the turn ends.
        if (die === 6 && state.sixStreak >= 2) {
          return {
            ok: true,
            state: {
              ...state,
              ...turnEnds(state, seat),
              rollCount,
              lastAction: { type: 'ROLL', seat, die, forfeited: true, endedTurn: true },
            },
          }
        }

        const sixStreak = die === 6 ? state.sixStreak + 1 : 0
        const withDie: LudoState = { ...state, phase: 'awaiting_move', die, sixStreak, rollCount }
        const movable = legalLudoTokens(withDie, seat).length > 0
        if (!movable) {
          // No legal move: the turn ends at once (even after a six).
          return {
            ok: true,
            state: {
              ...state,
              ...turnEnds(state, seat),
              rollCount,
              lastAction: { type: 'ROLL', seat, die, forfeited: false, endedTurn: true },
            },
          }
        }
        return {
          ok: true,
          state: {
            ...state,
            phase: 'awaiting_move',
            die,
            sixStreak,
            rollCount,
            lastAction: { type: 'ROLL', seat, die, forfeited: false, endedTurn: false },
          },
        }
      }

      // ------------------------------------------------------------- MOVE
      const token = tokenFromAction(action)
      if (token === null) return { ok: false, reason: 'ILLEGAL_ACTION' }
      if (state.phase !== 'awaiting_move' || state.die === null) {
        return { ok: false, reason: 'ILLEGAL_ACTION' }
      }
      if (!legalLudoTokens(state, seat).includes(token)) {
        return { ok: false, reason: 'ILLEGAL_ACTION' }
      }
      const die = state.die
      const tokens = state.tokens.map((row) => [...row])
      const own = tokens[seat]
      if (!own) return { ok: false, reason: 'ILLEGAL_ACTION' }
      const from = own[token] ?? LUDO_BASE
      const to = from === LUDO_BASE ? 0 : from + die
      own[token] = to

      // Capture: only on an unsafe shared-track cell. Every opposing token on
      // that absolute cell goes back to base; own tokens and safe cells stay.
      const capturedSeats: number[] = []
      const capturedTokens: number[] = []
      if (to >= 0 && to <= LUDO_LAST_TRACK_PROGRESS) {
        const startOffset = LUDO_START_OFFSETS[state.colours[seat] ?? 'red']
        const absolute = ludoTrackOffset(startOffset, to)
        if (absolute !== null && !isLudoSafeOffset(absolute)) {
          for (let other = 0; other < state.seats; other += 1) {
            if (other === seat) continue
            const opponent = tokens[other]
            const opponentColour = state.colours[other]
            if (!opponent || !opponentColour) continue
            const opponentStart = LUDO_START_OFFSETS[opponentColour]
            for (let index = 0; index < opponent.length; index += 1) {
              const position = opponent[index] ?? LUDO_BASE
              if (position < 0 || position > LUDO_LAST_TRACK_PROGRESS) continue
              if (ludoTrackOffset(opponentStart, position) === absolute) {
                opponent[index] = LUDO_BASE
                capturedSeats.push(other)
                capturedTokens.push(index)
              }
            }
          }
        }
      }
      const captured = capturedSeats.length > 0
      const moveCount = state.moveCount + 1

      // Ranking: a seat that just brought its fourth token home is ranked.
      let ranked = state.ranked
      let justRanked = false
      if (!isRanked(state, seat) && allHome({ ...state, tokens }, seat)) {
        ranked = [...state.ranked, seat]
        justRanked = true
      }

      // Only one unranked seat left: the game is over, append it as last.
      if (ranked.length >= state.seats - 1) {
        if (ranked.length === state.seats - 1) {
          const last = Array.from({ length: state.seats }, (_, index) => index).filter(
            (candidate) => !ranked.includes(candidate),
          )
          ranked = [...ranked, ...last]
        }
        return {
          ok: true,
          state: {
            ...state,
            tokens,
            ranked,
            phase: 'finished',
            die: null,
            sixStreak: 0,
            moveCount,
            lastAction: {
              type: 'MOVE',
              seat,
              token,
              from,
              to,
              captured,
              capturedSeats,
              capturedTokens,
              ranked: justRanked,
              extraRoll: false,
            },
          },
        }
      }

      const extraRoll = !justRanked && (die === 6 || captured)
      const lastAction: LudoMoveAction = {
        type: 'MOVE',
        seat,
        token,
        from,
        to,
        captured,
        capturedSeats,
        capturedTokens,
        ranked: justRanked,
        extraRoll,
      }
      if (extraRoll) {
        return {
          ok: true,
          state: {
            ...state,
            tokens,
            ranked,
            turn: seat,
            phase: 'awaiting_roll',
            die: null,
            // A six keeps the streak; a capture on a non-six keeps the reset 0.
            sixStreak: die === 6 ? state.sixStreak : 0,
            moveCount,
            lastAction,
          },
        }
      }
      return {
        ok: true,
        state: {
          ...state,
          tokens,
          ranked,
          ...turnEnds({ ...state, ranked }, seat),
          moveCount,
          lastAction,
        },
      }
    },

    publicSnapshot(state): GamePublicSnapshot {
      const lastAction = state.lastAction ? cloneLastAction(state.lastAction) : null
      const lastCue =
        lastAction === null
          ? null
          : lastAction.type === 'ROLL'
            ? 'dice'
            : lastAction.captured
              ? 'capture'
              : 'move'
      return {
        variant: LUDO_VARIANT,
        seats: state.seats,
        colours: [...state.colours],
        tokens: state.tokens.map((row) => [...row]),
        turnSeat: state.phase === 'finished' ? null : state.turn,
        phase: state.phase,
        die: state.die,
        sixStreak: state.sixStreak,
        ranked: [...state.ranked],
        moveCount: state.moveCount,
        rollCount: state.rollCount,
        lastAction,
        lastCue,
      }
    },

    outcome(state): GameAdapterOutcome | null {
      if (state.phase !== 'finished' || state.ranked.length < state.seats) return null
      return {
        status: 'FINISHED',
        reason: 'all_ranked',
        winners: [state.ranked[0] ?? 0],
        standings: standingsFor(state),
      }
    },
  }
}
