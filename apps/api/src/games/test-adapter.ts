import type { GameActionBody, GameStanding, GameType, RoomType } from '@getconnected/contracts'
import type {
  GameAdapter,
  GameAdapterContext,
  GameAdapterOutcome,
  GameAdapterRegistry,
  GameApplyResult,
  GamePublicSnapshot,
} from './adapter.js'

/**
 * Deterministic test-only game adapter (Phase 17, P17.05).
 *
 * The real Ludo (Phase 18) and Chess (Phase 19) adapters are authoritative in
 * every environment. This tiny take-away race remains only as an isolated-way
 * to exercise the complete shared lifecycle on its own (unanimous consent,
 * turns, version bumps, rejection of illegal or out-of-turn intentions, a
 * scored finish and settlement) in 	ests/integration/games.test.ts. It uses
 * no randomness and is registered only outside production
 * (`NODE_ENV !== 'production'` and `GAMES_TEST_ADAPTER=true`); it is never
 * shipped as a playable game and the real-game suites never enable it.
 *
 * Rules: every player starts at 0; on your turn submit `{ type: 'MOVE',
 * amount: 1 | 2 | 3 }`; the first player to reach `RACE_TARGET` wins.
 */

export const TEST_RACE_VARIANT = 'test-race'
export const TEST_RACE_TARGET = 9

export interface TestRaceState {
  readonly seats: number
  readonly target: number
  readonly progress: readonly number[]
  readonly turn: number
  readonly winner: number | null
  readonly moves: number
}

function isTestRaceState(value: unknown): value is TestRaceState {
  if (!value || typeof value !== 'object') return false
  const state = value as Partial<TestRaceState>
  return (
    typeof state.seats === 'number' &&
    typeof state.target === 'number' &&
    typeof state.turn === 'number' &&
    Array.isArray(state.progress) &&
    (state.winner === null || typeof state.winner === 'number')
  )
}

function standingsFor(state: TestRaceState): GameStanding[] {
  const standings: GameStanding[] = []
  for (let seat = 0; seat < state.seats; seat += 1) {
    const winner = state.winner === seat
    standings.push({ seat, outcome: winner ? 'WIN' : 'LOSS', rank: winner ? 1 : 2 })
  }
  return standings
}

function validAmount(action: GameActionBody): number | null {
  if (action.type !== 'MOVE') return null
  const amount = action.amount
  if (typeof amount !== 'number' || !Number.isInteger(amount)) return null
  if (amount < 1 || amount > 3) return null
  return amount
}

export function createTestRaceAdapter(
  gameType: GameType,
  roomTypes: readonly RoomType[],
): GameAdapter<TestRaceState> {
  return {
    gameType,
    roomTypes,
    initialState(context: GameAdapterContext): TestRaceState {
      return {
        seats: context.seats.length,
        target: TEST_RACE_TARGET,
        progress: context.seats.map(() => 0),
        turn: 0,
        winner: null,
        moves: 0,
      }
    },
    legalActions(state, seat): readonly GameActionBody[] {
      if (state.winner !== null || state.turn !== seat || seat < 0 || seat >= state.seats) return []
      return [1, 2, 3].map((amount) => ({ type: 'MOVE', amount }))
    },
    applyAction(state, seat, action): GameApplyResult<TestRaceState> {
      if (!isTestRaceState(state)) return { ok: false, reason: 'ILLEGAL_ACTION' }
      if (state.winner !== null) return { ok: false, reason: 'ILLEGAL_ACTION' }
      if (state.turn !== seat || seat < 0 || seat >= state.seats) {
        return { ok: false, reason: 'NOT_YOUR_TURN' }
      }
      const amount = validAmount(action)
      if (amount === null) return { ok: false, reason: 'ILLEGAL_ACTION' }
      const progress = [...state.progress]
      const reached = Math.min(state.target, (progress[seat] ?? 0) + amount)
      progress[seat] = reached
      const winner = reached >= state.target ? seat : null
      return {
        ok: true,
        state: {
          seats: state.seats,
          target: state.target,
          progress,
          turn: winner === null ? (seat + 1) % state.seats : seat,
          winner,
          moves: state.moves + 1,
        },
      }
    },
    publicSnapshot(state): GamePublicSnapshot {
      return {
        variant: TEST_RACE_VARIANT,
        seats: state.seats,
        target: state.target,
        progress: [...state.progress],
        turnSeat: state.winner === null ? state.turn : null,
        winnerSeat: state.winner,
        moves: state.moves,
      }
    },
    outcome(state): GameAdapterOutcome | null {
      if (state.winner === null) return null
      return {
        status: 'FINISHED',
        reason: 'reached_target',
        winners: [state.winner],
        standings: standingsFor(state),
      }
    },
  }
}

/**
 * Registers the deterministic test adapter for both games and every room type
 * each game allows (Ludo: Duo + Squad, Chess: Duo only), replacing the real
 * adapters for the lifetime of this registry. Only 
egistry.ts calls this,
 * and only outside production with GAMES_TEST_ADAPTER=true.
 */
export function registerTestGameAdapters(registry: GameAdapterRegistry): void {
  registry.register(createTestRaceAdapter('LUDO', ['duo', 'squad']))
  registry.register(createTestRaceAdapter('CHESS', ['duo']))
}
