import type {
  GameActionBody,
  GameStanding,
  GameTimeControl,
  GameType,
  RoomMember,
  RoomSnapshot,
  RoomType,
} from '@getconnected/contracts'
import { gameAllowedInRoom } from '@getconnected/contracts'

/**
 * Server-side game adapter contract (Phase 17, P17.01).
 *
 * An adapter is the single authority on one board game's rules. The shared
 * runtime in `service.ts` owns invitations, consent, versions, persistence and
 * settlement; it never inspects a board. Every method is a pure function of
 * the state it is given:
 *
 *   initialState(context)             -> fresh board for the seated players
 *   legalActions(state, seat)         -> intentions that seat may submit now
 *   applyAction(state, seat, action)  -> next state, or a refusal
 *   publicSnapshot(state)             -> JSON-safe snapshot for every client
 *   outcome(state)                    -> final standings, or null while running
 *
 * `dispose(state)` is the optional shared teardown hook: it runs exactly once
 * when a game finishes or is aborted so an adapter can release timers or
 * caches (the real Ludo/Chess adapters arrive in Phases 18-19).
 */

/** Room sizes an adapter can seat: a Duo room seats 2, a Squad room seats 4. */
export type GameRoomType = RoomType

export interface GameSeatContext {
  readonly seat: number
  /** Public member ref (member seat) or ephemeral guest id (guest seat). */
  readonly ref: string
  readonly member: RoomMember
}

export interface GameAdapterContext {
  readonly gameId: string
  readonly gameType: GameType
  readonly roomType: GameRoomType
  readonly seats: readonly GameSeatContext[]
  readonly startedAt: number
  /** Server time of the operation being applied (never a client value). */
  readonly nowMs: number
  /** Clock agreed in the invitation, or null for untimed games. */
  readonly timeControl: GameTimeControl | null
}

export type GameApplyResult<TState> =
  | { readonly ok: true; readonly state: TState }
  | { readonly ok: false; readonly reason: 'ILLEGAL_ACTION' | 'NOT_YOUR_TURN' }

export interface GameAdapterOutcome {
  /** Adapter-reported finishes are always scored results. */
  readonly status: 'FINISHED'
  /** Short machine-readable reason, e.g. `checkmate` or `reached_target`. */
  readonly reason: string
  readonly winners: readonly number[]
  readonly standings: readonly GameStanding[]
}

/** JSON-safe public board snapshot. `turnSeat` tells clients whose turn it is. */
export type GamePublicSnapshot = Record<string, unknown>

export interface GameAdapter<TState> {
  readonly gameType: GameType
  /** Room types this adapter seats. Seats === room capacity (2 or 4). */
  readonly roomTypes: readonly GameRoomType[]
  initialState(context: GameAdapterContext): TState
  legalActions(state: TState, seat: number): readonly GameActionBody[]
  applyAction(
    state: TState,
    seat: number,
    action: GameActionBody,
    context: GameAdapterContext,
  ): GameApplyResult<TState>
  publicSnapshot(state: TState): GamePublicSnapshot
  outcome(state: TState): GameAdapterOutcome | null
  /** Shared teardown hook: releases per-game resources after finish/abort. */
  dispose?(state: TState): void
  /** Epoch ms at which the running clock expires, or null when none runs. */
  deadline?(state: TState): number | null
  /** Resolves the state after its deadline passed (e.g. flags fell). */
  applyDeadline?(state: TState, context: GameAdapterContext): GameApplyResult<TState>
  /** Clock used when an invitation omits `timeControl`; null/absent = untimed. */
  defaultTimeControl?(): GameTimeControl | null
  /**
   * Freezes the board when the runtime ends the game without the adapter
   * (a resignation forfeit): stops running clocks and records the ending in
   * the final snapshot. Must return an already-finished state unchanged.
   */
  concede?(state: TState, winnerSeat: number | null): TState
}

export interface GameAdapterRegistry {
  /** Registers an adapter for every room type it declares (ready immediately). */
  register<TState>(adapter: GameAdapter<TState>): void
  /** The adapter seated for this game in this room, or null while not ready. */
  forGame(gameType: GameType, roomType: GameRoomType): GameAdapter<unknown> | null
  /** True only when a server adapter is registered and allowed in the room. */
  ready(gameType: GameType, roomType: GameRoomType): boolean
  /** Every registered adapter once (for the public catalogue). */
  list(): readonly { readonly gameType: GameType; readonly roomTypes: readonly GameRoomType[] }[]
}

/** Field-by-field comparison of two scalar intention objects. */
export function sameAction(a: GameActionBody, b: GameActionBody): boolean {
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (a[key] !== b[key]) return false
  }
  return true
}

export function createGameAdapterRegistry(): GameAdapterRegistry {
  const adapters = new Map<string, GameAdapter<unknown>>()
  const entries: Array<{ gameType: GameType; roomTypes: GameRoomType[] }> = []

  const key = (gameType: GameType, roomType: GameRoomType): string => `${gameType}:${roomType}`

  return {
    register<TState>(adapter: GameAdapter<TState>): void {
      const erased = adapter as unknown as GameAdapter<unknown>
      const roomTypes = [...new Set(adapter.roomTypes)]
      if (roomTypes.length === 0) return
      for (const roomType of roomTypes) {
        // An adapter can never opt a game into a room type the contract denies
        // (for example Chess in Squad rooms stays impossible).
        if (!gameAllowedInRoom(adapter.gameType, roomType)) continue
        adapters.set(key(adapter.gameType, roomType), erased)
      }
      // A later registration for the same game replaces the earlier listing
      // (the deterministic test override, for example).
      const existing = entries.findIndex((entry) => entry.gameType === adapter.gameType)
      if (existing >= 0) entries.splice(existing, 1, { gameType: adapter.gameType, roomTypes })
      else entries.push({ gameType: adapter.gameType, roomTypes })
    },
    forGame(gameType, roomType) {
      if (!gameAllowedInRoom(gameType, roomType)) return null
      return adapters.get(key(gameType, roomType)) ?? null
    },
    ready(gameType, roomType) {
      return this.forGame(gameType, roomType) !== null
    },
    list() {
      return entries
    },
  }
}

/** The seats of a room snapshot in join order; seat index === array index. */
export function seatContextsOf(room: RoomSnapshot): GameSeatContext[] {
  return room.members.map((member, seat) => ({
    seat,
    ref: member.kind === 'member' ? member.publicRef : member.guestId,
    member,
  }))
}
