import { randomUUID } from 'node:crypto'
import {
  GAME_APPLIED_ACTION_MEMORY,
  GAME_INVITE_TTL_SECONDS,
  GAME_LEGAL_ACTIONS_MAX,
  GAME_TTL_SECONDS,
  LIVE_TTL_SECONDS,
  gameAllowedInRoom,
  gameSeatCount,
  gameTimeControlSchema,
  gameViewSchema,
  liveKeys,
  type GameActionBody,
  type GameCommand,
  type GameInviteKind,
  type GameTimeControl,
  type GameOutcomeStatus,
  type GamePhase,
  type GameSeatView,
  type GameStanding,
  type GameType,
  type GameView,
  type RoomMember,
  type RoomSnapshot,
  type RoomType,
} from '@getconnected/contracts'
import { DbError, gameRepository, type PrismaClient } from '@getconnected/db'
import type { LiveState } from '../live-state.js'
import type { Logger } from '../logger.js'
import {
  sameAction,
  seatContextsOf,
  type GameAdapter,
  type GameAdapterContext,
  type GameAdapterOutcome,
  type GameAdapterRegistry,
  type GameApplyResult,
  type GameSeatContext,
} from './adapter.js'

/**
 * Shared multiplayer game runtime (Phase 17, P17.01-P17.03).
 *
 * One authoritative record per room drives every game through the same
 * lifecycle:
 *
 *   idle -> inviting -> active -> finished | aborted
 *
 *  - idle:      no invitation is open. A persisted idle record may remember who
 *               declined the last invitation (`declinedBy`).
 *  - inviting:  one room member invited every other current room member to a
 *               game (`kind: 'START'`) or to a rematch (`kind: 'REMATCH'`).
 *               The inviter counts as accepted; the game starts only when every
 *               seat accepted. Decline, cancel or expiry returns to idle (or
 *               to finished when a rematch vote fails). Starting or restarting
 *               therefore always requires every required player to agree.
 *  - active:    the registered server adapter owns the board. Clients submit
 *               intentions only (`game:action`); the service checks membership,
 *               seat, game id, version, replay and legalActions before calling
 *               applyAction, then bumps the version atomically under a per-room
 *               lock. Nothing a client sends can name a seat, a die or a result.
 *  - finished:  the adapter reported an outcome, or a player resigned
 *               (forfeit). The result is settled in PostgreSQL exactly once
 *               (unique game_results.game_type + game_key); guest seats are
 *               anonymous (user_id NULL) and never receive a durable identity.
 *  - aborted:   the game stopped without a result (room ended, member left,
 *               penalty, block, timeout, membership changed). Aborted games are
 *               never settled.
 *
 * Live state for one room lives in `liveKeys.game('room:<roomId>')` (TTL 2 h,
 * refreshed on every change) and is deleted when the room ends. The separate
 * `gameId` minted per started game is the durable settlement key, so rematches
 * in one room each settle under their own game key. Every transition for one
 * room is serialised by `liveKeys.gameLock(roomId)`.
 *
 * Timing (Phase 19, P19.03): the service owns ONE timer per room, armed for the
 * earliest of the invitation deadline and the active board's clock deadline
 * (`adapter.deadline`). Whenever the lock is taken - sync, command, action, or
 * the timer itself - `reconcileLocked` resolves a due invitation or a due
 * clock deadline BEFORE the caller's request is evaluated, so a move that
 * arrives after the flag fell settles as a timeout, never as a move. Device
 * wall time is never trusted: every timestamp comes from `now()` on the server.
 */
export type GameFailureCode = 'GAME_UNAVAILABLE' | 'GAME_CONFLICT' | 'ILLEGAL_ACTION'

/** Persisted phases: 'idle' is only written to remember a declined invitation. */
type PersistedPhase = 'idle' | 'inviting' | 'active' | 'finished'
type ViewPhase = PersistedPhase | 'aborted'

interface GameSeatRecord {
  readonly seat: number
  /** Public member ref (member seat) or ephemeral guest id (guest seat). */
  readonly ref: string
  readonly member: RoomMember
}

interface GameInviteRecord {
  readonly byRef: string
  readonly kind: GameInviteKind
  readonly gameType: GameType
  readonly accepted: string[]
  readonly createdAt: number
  readonly expiresAt: number
  /** Clock proposed by the inviter (Phase 19); null for untimed games. */
  readonly timeControl: GameTimeControl | null
}

interface GameOutcomeRecord {
  readonly status: GameOutcomeStatus
  readonly reason: string
  readonly endedAt: string
  readonly winners: number[]
  readonly standings: GameStanding[]
  settled: boolean
}

interface GameStateRecord {
  readonly roomId: string
  readonly roomType: RoomType
  readonly roomCreatedAt: string
  phase: ViewPhase
  gameType: GameType | null
  gameId: string | null
  version: number
  readonly seats: GameSeatRecord[]
  invite: GameInviteRecord | null
  /** Clock the current (or last) game was started with; null = untimed. */
  timeControl: GameTimeControl | null
  /** Adapter-private board while active. Never sent to clients. */
  board: unknown
  /** Public snapshot frozen when the game finishes (or for a rematch vote). */
  finalSnapshot: Record<string, unknown> | null
  outcome: GameOutcomeRecord | null
  declinedByRef: string | null
  abortReason: string | null
  startedAt: number | null
  readonly appliedActions: string[]
  updatedAt: number
  expiresAt: number
}

/**
 * Personalized views of one game state. `forMember` returns the view for one
 * seat ref: identical to every other seat except `selfSeat` and the
 * `legalActions` that seat may submit right now.
 */
export interface GameViewSet {
  readonly recipients: readonly RoomMember[]
  forMember(ref: string | null): GameView
}

export type GameMutationResult =
  | { readonly ok: true; readonly changed: boolean; readonly views: GameViewSet }
  | {
      readonly ok: false
      readonly code: GameFailureCode
      readonly changed: boolean
      readonly views: GameViewSet | null
    }

export interface GameAbortResult {
  readonly changed: boolean
  readonly views: GameViewSet | null
}

export interface GameActionInput {
  readonly gameId: string
  readonly version: number
  readonly actionId: string
  readonly action: GameActionBody
}

export interface GameServiceOptions {
  liveState: LiveState
  prisma: PrismaClient
  logger: Logger
  now: () => Date
  adapters: GameAdapterRegistry
  /** Invitation lifetime in seconds (default GAME_INVITE_TTL_SECONDS). */
  inviteTtlSeconds?: number
  /** Server-initiated state changes (invite expiry) are pushed here. */
  publish?: (views: GameViewSet) => void
}

export interface GameService {
  /** The caller's current view of the room's game (idle when none). */
  sync(room: RoomSnapshot, callerRef: string): Promise<GameView>
  /** Lifecycle command: INVITE, ACCEPT, DECLINE, CANCEL, REMATCH or RESIGN. */
  command(
    room: RoomSnapshot,
    callerRef: string,
    commandName: GameCommand,
    gameType?: GameType,
    timeControl?: GameTimeControl | null,
  ): Promise<GameMutationResult>
  /** One player intention for the caller's own seat. */
  action(room: RoomSnapshot, callerRef: string, input: GameActionInput): Promise<GameMutationResult>
  /**
   * Aborts an open or active game (without a result) and releases every key of
   * the room game. A finished game is kept for its result and only cleaned up.
   */
  abortRoom(roomId: string, reason: string): Promise<GameAbortResult>
  /** Releases all timers (shutdown). */
  stop(): void
}

const LOCK_TTL_SECONDS = LIVE_TTL_SECONDS.gameLock
const GAME_TTL_MS = GAME_TTL_SECONDS * 1000

/** The seat ref of a room member: public member ref, or ephemeral guest id. */
export function viewRefOfMember(member: RoomMember): string {
  return member.kind === 'member' ? member.publicRef : member.guestId
}

function stateKey(roomId: string): string {
  return liveKeys.game(`room:${roomId}`)
}

function seatContexts(state: GameStateRecord): GameSeatContext[] {
  return state.seats.map((seat) => ({ seat: seat.seat, ref: seat.ref, member: seat.member }))
}

function contextOf(
  state: GameStateRecord,
  gameType: GameType,
  startedAt: number,
  nowMs: number,
): GameAdapterContext {
  return {
    gameId: state.gameId ?? '',
    gameType,
    roomType: state.roomType,
    seats: seatContexts(state),
    startedAt,
    nowMs,
    timeControl: state.timeControl,
  }
}

function parseTimeControl(raw: unknown): GameTimeControl | null {
  if (raw === null || raw === undefined) return null
  const parsed = gameTimeControlSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

function sameTimeControl(a: GameTimeControl | null, b: GameTimeControl | null): boolean {
  if (a === null || b === null) return a === b
  return a.initialSeconds === b.initialSeconds && a.incrementSeconds === b.incrementSeconds
}

function snapshotFromState(state: GameStateRecord): RoomSnapshot {
  return {
    roomId: state.roomId,
    roomType: state.roomType,
    createdAt: state.roomCreatedAt,
    members: state.seats.map((seat) => seat.member),
  }
}

function sanitizeReason(reason: string): string {
  const trimmed = reason.trim().slice(0, 32)
  return /^[a-z0-9_]+$/.test(trimmed) ? trimmed : 'finished'
}

function sanitizeOutcome(raw: GameAdapterOutcome, seatCount: number): GameAdapterOutcome | null {
  if (raw.status !== 'FINISHED') return null
  const seen = new Set<number>()
  const standings: GameStanding[] = []
  for (const standing of raw.standings) {
    if (
      !Number.isInteger(standing.seat) ||
      standing.seat < 0 ||
      standing.seat >= seatCount ||
      seen.has(standing.seat) ||
      (standing.outcome !== 'WIN' && standing.outcome !== 'LOSS' && standing.outcome !== 'DRAW')
    ) {
      return null
    }
    seen.add(standing.seat)
    standings.push({ seat: standing.seat, outcome: standing.outcome, rank: standing.rank ?? null })
  }
  if (standings.length !== seatCount) return null
  const winners = [...new Set(raw.winners)].filter(
    (seat) => Number.isInteger(seat) && seat >= 0 && seat < seatCount,
  )
  return {
    status: 'FINISHED',
    reason: sanitizeReason(raw.reason),
    winners,
    standings,
  }
}

function parseState(raw: string | null): GameStateRecord | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<GameStateRecord>
    if (
      typeof value.roomId !== 'string' ||
      (value.roomType !== 'duo' && value.roomType !== 'squad') ||
      typeof value.roomCreatedAt !== 'string' ||
      (value.phase !== 'idle' &&
        value.phase !== 'inviting' &&
        value.phase !== 'active' &&
        value.phase !== 'finished') ||
      typeof value.version !== 'number' ||
      !Array.isArray(value.seats) ||
      value.seats.length < 2 ||
      value.seats.length > 4 ||
      typeof value.updatedAt !== 'number' ||
      typeof value.expiresAt !== 'number'
    ) {
      return null
    }
    const seats: GameSeatRecord[] = []
    for (const [index, seat] of value.seats.entries()) {
      const member: unknown = seat?.member
      const validMember =
        member !== null &&
        typeof member === 'object' &&
        (((member as { kind?: unknown }).kind === 'member' &&
          typeof (member as { publicRef?: unknown }).publicRef === 'string') ||
          ((member as { kind?: unknown }).kind === 'guest' &&
            typeof (member as { guestId?: unknown }).guestId === 'string')) &&
        typeof (member as { nickname?: unknown }).nickname === 'string'
      if (
        !seat ||
        typeof seat !== 'object' ||
        seat.seat !== index ||
        typeof seat.ref !== 'string' ||
        !validMember
      ) {
        return null
      }
      seats.push({ seat: index, ref: seat.ref, member: member as RoomMember })
    }
    return {
      roomId: value.roomId,
      roomType: value.roomType,
      roomCreatedAt: value.roomCreatedAt,
      phase: value.phase,
      gameType: value.gameType === 'LUDO' || value.gameType === 'CHESS' ? value.gameType : null,
      gameId: typeof value.gameId === 'string' ? value.gameId : null,
      version: value.version,
      seats,
      invite:
        value.invite &&
        typeof value.invite === 'object' &&
        typeof value.invite.byRef === 'string' &&
        (value.invite.kind === 'START' || value.invite.kind === 'REMATCH') &&
        (value.invite.gameType === 'LUDO' || value.invite.gameType === 'CHESS') &&
        Array.isArray(value.invite.accepted) &&
        typeof value.invite.createdAt === 'number' &&
        typeof value.invite.expiresAt === 'number'
          ? {
              byRef: value.invite.byRef,
              kind: value.invite.kind,
              gameType: value.invite.gameType,
              accepted: value.invite.accepted.filter(
                (ref): ref is string => typeof ref === 'string',
              ),
              createdAt: value.invite.createdAt,
              expiresAt: value.invite.expiresAt,
              timeControl: parseTimeControl(value.invite.timeControl),
            }
          : null,
      timeControl: parseTimeControl(value.timeControl),
      board: value.board ?? null,
      finalSnapshot:
        value.finalSnapshot && typeof value.finalSnapshot === 'object' ? value.finalSnapshot : null,
      outcome:
        value.outcome &&
        typeof value.outcome === 'object' &&
        Array.isArray(value.outcome.standings) &&
        Array.isArray(value.outcome.winners) &&
        typeof value.outcome.reason === 'string' &&
        typeof value.outcome.endedAt === 'string' &&
        (value.outcome.status === 'FINISHED' ||
          value.outcome.status === 'ABORTED' ||
          value.outcome.status === 'FORFEIT')
          ? {
              status: value.outcome.status,
              reason: value.outcome.reason,
              endedAt: value.outcome.endedAt,
              winners: value.outcome.winners.filter(
                (seat): seat is number => typeof seat === 'number',
              ),
              standings: value.outcome.standings,
              settled: value.outcome.settled === true,
            }
          : null,
      declinedByRef: typeof value.declinedByRef === 'string' ? value.declinedByRef : null,
      abortReason: null,
      startedAt: typeof value.startedAt === 'number' ? value.startedAt : null,
      appliedActions: Array.isArray(value.appliedActions)
        ? value.appliedActions.filter((id): id is string => typeof id === 'string')
        : [],
      updatedAt: value.updatedAt,
      expiresAt: value.expiresAt,
    }
  } catch {
    return null
  }
}

export function createGameService(options: GameServiceOptions): GameService {
  const { liveState, prisma, logger, now, adapters } = options
  const inviteTtlMs = (options.inviteTtlSeconds ?? GAME_INVITE_TTL_SECONDS) * 1000
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  function logWarn(message: string, error?: unknown): void {
    logger.warn(message, {
      error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
    })
  }

  function clearTimer(roomId: string): void {
    const timer = timers.get(roomId)
    if (timer) {
      clearTimeout(timer)
      timers.delete(roomId)
    }
  }

  function adapterFor(gameType: GameType | null, roomType: RoomType): GameAdapter<unknown> | null {
    if (!gameType) return null
    return adapters.forGame(gameType, roomType)
  }

  function disposeBoard(adapter: GameAdapter<unknown> | null, board: unknown): void {
    if (!adapter?.dispose || board === null) return
    try {
      adapter.dispose(board)
    } catch (error) {
      logWarn('game adapter dispose failed', error)
    }
  }

  function safeSnapshot(
    adapter: GameAdapter<unknown> | null,
    board: unknown,
  ): Record<string, unknown> | null {
    if (!adapter || board === null) return null
    try {
      return adapter.publicSnapshot(board)
    } catch (error) {
      logWarn('game adapter publicSnapshot failed', error)
      return null
    }
  }

  async function readState(roomId: string): Promise<GameStateRecord | null> {
    const key = stateKey(roomId)
    const state = parseState(await liveState.get(key))
    if (!state || state.roomId !== roomId) {
      if (state) await liveState.del(key)
      return null
    }
    return state
  }

  async function saveState(state: GameStateRecord, nowMs: number): Promise<void> {
    if (state.phase === 'aborted') return
    const ttl = Math.max(1, Math.ceil((state.expiresAt - nowMs) / 1000))
    await liveState.set(stateKey(state.roomId), JSON.stringify(state), ttl)
  }

  async function deleteState(state: GameStateRecord): Promise<void> {
    clearTimer(state.roomId)
    await liveState.del(stateKey(state.roomId))
  }

  function adapterDeadline(adapter: GameAdapter<unknown> | null, board: unknown): number | null {
    if (!adapter?.deadline || board === null || board === undefined) return null
    try {
      const value = adapter.deadline(board)
      return typeof value === 'number' && Number.isFinite(value) ? value : null
    } catch (error) {
      logWarn('game adapter deadline failed', error)
      return null
    }
  }

  /** The next moment the room needs the server: invite expiry or clock deadline. */
  function nextWakeAt(state: GameStateRecord | null): number | null {
    if (!state) return null
    let at: number | null = state.invite ? state.invite.expiresAt : null
    if (state.phase === 'active') {
      const deadline = adapterDeadline(adapterFor(state.gameType, state.roomType), state.board)
      if (deadline !== null) at = at === null ? deadline : Math.min(at, deadline)
    }
    return at
  }

  /** (Re)arms the single per-room timer for the next wake moment, if any. */
  function arm(roomId: string, at: number | null): void {
    clearTimer(roomId)
    if (at === null) return
    const delay = Math.max(0, at - now().getTime()) + 25
    const timer = setTimeout(() => {
      timers.delete(roomId)
      void fireWake(roomId).catch((error: unknown) => {
        logWarn('game timer failed', error)
      })
    }, delay)
    timer.unref?.()
    timers.set(roomId, timer)
  }

  function publish(views: GameViewSet): void {
    try {
      options.publish?.(views)
    } catch (error) {
      logWarn('game update publish failed', error)
    }
  }

  // ------------------------------------------------------------ view building

  function buildViews(
    room: RoomSnapshot,
    state: GameStateRecord | null,
    nowMs: number,
  ): GameViewSet {
    const seats: GameSeatRecord[] = state
      ? state.seats
      : seatContextsOf(room).map(({ seat, ref, member }) => ({ seat, ref, member }))
    const adapter = state ? adapterFor(state.gameType, room.roomType) : null
    const recipients = seats.map((seat) => seat.member)

    return {
      recipients,
      forMember(ref: string | null): GameView {
        const ownSeat = ref === null ? undefined : seats.find((seat) => seat.ref === ref)
        const selfSeat = ownSeat ? ownSeat.seat : null
        const seatViews: GameSeatView[] = seats.map((seat) => ({
          seat: seat.seat,
          member: seat.member,
        }))
        const phase: GamePhase = state ? state.phase : 'idle'
        let snapshot: Record<string, unknown> | null = null
        if (state) {
          snapshot = state.finalSnapshot ?? safeSnapshot(adapter, state.board)
        }
        let legalActions: GameActionBody[] = []
        if (state?.phase === 'active' && selfSeat !== null && adapter) {
          try {
            legalActions = adapter
              .legalActions(state.board, selfSeat)
              .slice(0, GAME_LEGAL_ACTIONS_MAX)
              .map((action) => ({ ...action }))
          } catch (error) {
            logWarn('game adapter legalActions failed', error)
            legalActions = []
          }
        }
        let invite: GameView['invite'] = null
        if (state?.invite) {
          const by = seats.find((seat) => seat.ref === state.invite?.byRef)?.member
          if (by) {
            invite = {
              by,
              kind: state.invite.kind,
              gameType: state.invite.gameType,
              accepted: [...state.invite.accepted],
              createdAt: state.invite.createdAt,
              expiresAt: state.invite.expiresAt,
              timeControl: state.invite.timeControl,
            }
          }
        }
        const declinedBy = state?.declinedByRef
          ? (seats.find((seat) => seat.ref === state.declinedByRef)?.member ?? null)
          : null
        return gameViewSchema.parse({
          roomId: room.roomId,
          roomType: room.roomType,
          phase,
          gameType: state?.gameType ?? null,
          seats: seatViews,
          gameId: state?.gameId ?? null,
          version: state?.version ?? 0,
          invite,
          snapshot,
          outcome: state?.outcome
            ? {
                status: state.outcome.status,
                reason: state.outcome.reason,
                endedAt: state.outcome.endedAt,
                winners: [...state.outcome.winners],
                standings: state.outcome.standings.map((standing) => ({ ...standing })),
                settled: state.outcome.settled,
              }
            : null,
          declinedBy,
          abortReason: state?.abortReason ?? null,
          selfSeat,
          legalActions,
          serverTime: nowMs,
        })
      },
    }
  }

  // -------------------------------------------------------------- settlement

  async function memberIdsForSeats(seats: readonly GameSeatRecord[]): Promise<Map<string, string>> {
    const refs = seats
      .filter((seat) => seat.member.kind === 'member')
      .map((seat) => seat.member.kind === 'member' && seat.member.publicRef)
      .filter((ref): ref is string => typeof ref === 'string' && ref.length > 0)
    const ids = new Map<string, string>()
    if (refs.length === 0) return ids
    const users = await prisma.user.findMany({
      where: { publicRef: { in: refs } },
      select: { id: true, publicRef: true },
    })
    for (const user of users) ids.set(user.publicRef, user.id)
    return ids
  }

  /**
   * Writes the scored result once. Members get a match_history row in the same
   * transaction (profile stats count those rows); guest seats carry
   * user_id NULL and contribute only to aggregate counts. A retry that hits
   * the unique (game_type, game_key) constraint means the result was already
   * recorded by an earlier attempt, which counts as settled.
   */
  async function settleOutcome(state: GameStateRecord): Promise<boolean> {
    if (!state.gameType || !state.gameId || !state.outcome) return false
    try {
      const memberIds = await memberIdsForSeats(state.seats)
      await gameRepository.settleGame(prisma, {
        gameType: state.gameType,
        gameKey: state.gameId,
        conversationRef: null,
        startedAt: state.startedAt !== null ? new Date(state.startedAt) : null,
        endedAt: new Date(state.outcome.endedAt),
        players: state.outcome.standings.map((standing) => {
          const seat = state.seats[standing.seat]
          return {
            userId: seat ? (memberIds.get(seat.ref) ?? null) : null,
            seat: standing.seat,
            outcome: standing.outcome,
            rank: standing.rank,
          }
        }),
      })
      return true
    } catch (error) {
      if (error instanceof DbError && error.kind === 'UNIQUE_VIOLATION') return true
      logWarn('game settlement failed', error)
      return false
    }
  }

  // ------------------------------------------------------- locked transitions

  async function expireInviteLocked(
    state: GameStateRecord,
    nowMs: number,
  ): Promise<{ state: GameStateRecord | null; changed: boolean }> {
    const invite = state.invite
    if (!invite || invite.expiresAt > nowMs) return { state, changed: false }
    clearTimer(state.roomId)
    if (invite.kind === 'REMATCH') {
      const next: GameStateRecord = {
        ...state,
        phase: 'finished',
        invite: null,
        version: state.version + 1,
        updatedAt: nowMs,
        expiresAt: nowMs + GAME_TTL_MS,
      }
      await saveState(next, nowMs)
      return { state: next, changed: true }
    }
    // A START invitation simply lapses back to idle.
    await deleteState(state)
    return { state: null, changed: true }
  }

  function sameMembers(room: RoomSnapshot, state: GameStateRecord): boolean {
    if (room.roomType !== state.roomType) return false
    if (room.members.length !== state.seats.length) return false
    return state.seats.every((seat, index) => {
      const member = room.members[index]
      return member !== undefined && viewRefOfMember(member) === seat.ref
    })
  }

  interface ReconcileResult {
    state: GameStateRecord | null
    changed: boolean
    mismatch: boolean
  }

  function safeOutcome(
    adapter: GameAdapter<unknown> | null,
    board: unknown,
    seatCount: number,
  ): GameAdapterOutcome | null {
    if (!adapter) return null
    try {
      const raw = adapter.outcome(board)
      return raw ? sanitizeOutcome(raw, seatCount) : null
    } catch (error) {
      logWarn('game adapter outcome failed', error)
      return null
    }
  }

  /**
   * Resolves an active game whose clock deadline has passed (Phase 19). The
   * adapter decides the consequence (Chess: the side to move flags and loses);
   * the service freezes the outcome at the deadline moment and settles once.
   */
  async function resolveDeadlineLocked(
    state: GameStateRecord,
    adapter: GameAdapter<unknown>,
    deadline: number,
    nowMs: number,
  ): Promise<GameStateRecord | null> {
    if (!adapter.applyDeadline || !state.gameType) return null
    const context = contextOf(state, state.gameType, state.startedAt ?? nowMs, nowMs)
    let applied: GameApplyResult<unknown>
    try {
      applied = adapter.applyDeadline(state.board, context)
    } catch (error) {
      logWarn('game adapter applyDeadline failed', error)
      return null
    }
    if (!applied.ok) return null
    const board = applied.state
    const outcome = safeOutcome(adapter, board, state.seats.length)
    if (outcome) {
      // The clock stopped at the deadline: the result is dated then, not at
      // the moment the server happened to notice.
      return applyOutcomeLocked({ ...state, board }, outcome, nowMs, deadline)
    }
    const next: GameStateRecord = {
      ...state,
      board,
      version: state.version + 1,
      updatedAt: nowMs,
      expiresAt: nowMs + GAME_TTL_MS,
    }
    await saveState(next, nowMs)
    return next
  }

  /**
   * Brings a loaded state up to date under the lock: lapses a due invitation,
   * settles a clock that ran out, drops a game whose seats no longer match the
   * room membership and retries an unsettled finish. Always leaves the single
   * room timer armed for whatever comes next.
   */
  async function reconcileLocked(
    room: RoomSnapshot,
    loaded: GameStateRecord | null,
    nowMs: number,
  ): Promise<ReconcileResult> {
    let state = loaded
    let changed = false
    if (!state) {
      arm(room.roomId, null)
      return { state: null, changed: false, mismatch: false }
    }

    if (state.invite && state.invite.expiresAt <= nowMs) {
      const expired = await expireInviteLocked(state, nowMs)
      state = expired.state
      changed = changed || expired.changed
      if (!state) return { state: null, changed, mismatch: false }
    }

    // A clock that ran out is resolved before anything else is evaluated: a
    // move arriving after the flag fell therefore becomes a timeout, never a
    // move on a dead position.
    if (state.phase === 'active') {
      const adapter = adapterFor(state.gameType, state.roomType)
      const deadline = adapterDeadline(adapter, state.board)
      if (adapter && deadline !== null && deadline <= nowMs) {
        const resolved = await resolveDeadlineLocked(state, adapter, deadline, nowMs)
        if (resolved) {
          state = resolved
          changed = true
        }
      }
    }

    if (!sameMembers(room, state)) {
      const adapter = adapterFor(state.gameType, state.roomType)
      disposeBoard(adapter, state.board)
      await deleteState(state)
      return { state: null, changed: true, mismatch: true }
    }

    if (state.phase === 'finished' && state.outcome && !state.outcome.settled) {
      const settled = await settleOutcome(state)
      if (settled) {
        state = {
          ...state,
          outcome: { ...state.outcome, settled: true },
          updatedAt: nowMs,
          expiresAt: nowMs + GAME_TTL_MS,
        }
        await saveState(state, nowMs)
        changed = true
      }
    }
    arm(state.roomId, nextWakeAt(state))
    return { state, changed, mismatch: false }
  }

  function invitationRecord(
    callerRef: string,
    kind: GameInviteKind,
    gameType: GameType,
    nowMs: number,
    timeControl: GameTimeControl | null,
  ): GameInviteRecord {
    return {
      byRef: callerRef,
      kind,
      gameType,
      accepted: [callerRef],
      createdAt: nowMs,
      expiresAt: nowMs + inviteTtlMs,
      timeControl,
    }
  }

  /**
   * Creates the fresh game once every seat accepted. Returns null when the
   * adapter failed to produce an initial board (caller falls back to idle).
   */
  async function startGameLocked(
    state: GameStateRecord,
    gameType: GameType,
    adapter: GameAdapter<unknown>,
    nowMs: number,
  ): Promise<GameStateRecord | null> {
    const gameId = randomUUID()
    // The clock agreed in the invitation (resolved when the invite was made).
    const timeControl = state.invite?.timeControl ?? null
    let board: unknown
    try {
      board = adapter.initialState({
        gameId,
        gameType,
        roomType: state.roomType,
        seats: seatContexts(state),
        startedAt: nowMs,
        nowMs,
        timeControl,
      })
    } catch (error) {
      logWarn('game adapter initialState failed', error)
      return null
    }
    const next: GameStateRecord = {
      ...state,
      phase: 'active',
      gameType,
      gameId,
      version: state.version + 1,
      invite: null,
      timeControl,
      board,
      finalSnapshot: null,
      outcome: null,
      declinedByRef: null,
      abortReason: null,
      startedAt: nowMs,
      appliedActions: [],
      updatedAt: nowMs,
      expiresAt: nowMs + GAME_TTL_MS,
    }
    await saveState(next, nowMs)
    arm(state.roomId, nextWakeAt(next))
    return next
  }

  /** Freezes the outcome, disposes the board and settles once. */
  async function applyOutcomeLocked(
    state: GameStateRecord,
    outcome: Omit<GameAdapterOutcome, 'status'> & { status: GameOutcomeStatus },
    nowMs: number,
    endedAtMs: number = nowMs,
  ): Promise<GameStateRecord> {
    const adapter = adapterFor(state.gameType, state.roomType)
    // A runtime-driven ending (resignation forfeit) lets the adapter freeze its
    // board first, so running clocks stop and the final snapshot agrees with
    // the outcome. Adapter-reported endings are already frozen and unchanged.
    let finalBoard = state.board
    if (finalBoard !== null && adapter?.concede) {
      try {
        const winnerSeat = outcome.winners.length === 1 ? (outcome.winners[0] ?? null) : null
        finalBoard = adapter.concede(finalBoard, winnerSeat)
      } catch (error) {
        logWarn('game adapter concede failed', error)
      }
    }
    const finalSnapshot = state.finalSnapshot ?? safeSnapshot(adapter, finalBoard)
    disposeBoard(adapter, finalBoard)
    clearTimer(state.roomId)
    let next: GameStateRecord = {
      ...state,
      phase: 'finished',
      invite: null,
      board: null,
      finalSnapshot,
      version: state.version + 1,
      outcome: {
        status: outcome.status,
        reason: sanitizeReason(outcome.reason),
        endedAt: new Date(endedAtMs).toISOString(),
        winners: [...outcome.winners],
        standings: outcome.standings.map((standing) => ({ ...standing })),
        settled: false,
      },
      declinedByRef: null,
      abortReason: null,
      updatedAt: nowMs,
      expiresAt: nowMs + GAME_TTL_MS,
    }
    const settled = await settleOutcome(next)
    if (settled && next.outcome) next = { ...next, outcome: { ...next.outcome, settled: true } }
    await saveState(next, nowMs)
    return next
  }

  // -------------------------------------------------------------- requests

  async function sync(room: RoomSnapshot, callerRef: string): Promise<GameView> {
    return liveState.withLock(liveKeys.gameLock(room.roomId), LOCK_TTL_SECONDS, async () => {
      const nowMs = now().getTime()
      const loaded = await readState(room.roomId)
      const reconciled = await reconcileLocked(room, loaded, nowMs)
      return buildViews(room, reconciled.state, nowMs).forMember(callerRef)
    })
  }

  /**
   * The single timer callback: takes the room lock, lets `reconcileLocked`
   * resolve whatever came due (an invitation or a clock deadline) and pushes
   * the resulting views to every seat.
   */
  async function fireWake(roomId: string): Promise<void> {
    const outcome = await liveState.withLock(
      liveKeys.gameLock(roomId),
      LOCK_TTL_SECONDS,
      async (): Promise<{ views: GameViewSet | null; armAt: number | null }> => {
        const nowMs = now().getTime()
        const loaded = await readState(roomId)
        if (!loaded) return { views: null, armAt: null }
        const room = snapshotFromState(loaded)
        const reconciled = await reconcileLocked(room, loaded, nowMs)
        const nextAt = nextWakeAt(reconciled.state)
        // reconcileLocked already armed the timer; a wake time that is still
        // due (an adapter refusing its own deadline) retries later, not hot.
        const armAt = nextAt !== null && nextAt <= nowMs ? nowMs + 1000 : null
        const views = reconciled.changed ? buildViews(room, reconciled.state, nowMs) : null
        return { views, armAt }
      },
    )
    if (outcome.armAt !== null) arm(roomId, outcome.armAt)
    if (outcome.views) publish(outcome.views)
  }

  async function command(
    room: RoomSnapshot,
    callerRef: string,
    commandName: GameCommand,
    gameType?: GameType,
    requestedTimeControl?: GameTimeControl | null,
  ): Promise<GameMutationResult> {
    return liveState.withLock(liveKeys.gameLock(room.roomId), LOCK_TTL_SECONDS, async () => {
      const nowMs = now().getTime()
      const loaded = await readState(room.roomId)
      const reconciled = await reconcileLocked(room, loaded, nowMs)
      let state = reconciled.state
      let changed = reconciled.changed

      const viewsOf = (): GameViewSet => buildViews(room, state, nowMs)
      const fail = (code: GameFailureCode, forceChanged = false): GameMutationResult => {
        const didChange = changed || forceChanged
        return { ok: false, code, changed: didChange, views: didChange ? viewsOf() : null }
      }
      const succeed = (): GameMutationResult => ({ ok: true, changed, views: viewsOf() })
      // When the invitation lapsed just now, the decision commands have nothing
      // left to decide on; tell the caller while pushing the lapsed view.
      const lapsed = changed

      if (commandName === 'INVITE' || commandName === 'REMATCH') {
        const wanted =
          gameType ?? (commandName === 'REMATCH' ? (state?.gameType ?? undefined) : undefined)
        if (!wanted) return fail('GAME_UNAVAILABLE')
        const adapter = adapters.forGame(wanted, room.roomType)
        if (!adapter || !gameAllowedInRoom(wanted, room.roomType)) return fail('GAME_UNAVAILABLE')
        const capacity = gameSeatCount(room.roomType)
        if (room.members.length !== capacity) return fail('GAME_UNAVAILABLE')
        // Time controls belong to timed games only: an adapter without a clock
        // default (Ludo, the test race) refuses any timeControl the caller sends.
        if (
          requestedTimeControl !== undefined &&
          typeof adapter.defaultTimeControl !== 'function'
        ) {
          return fail('GAME_UNAVAILABLE')
        }
        const timeControl =
          requestedTimeControl === undefined
            ? (adapter.defaultTimeControl?.() ?? null)
            : parseTimeControl(requestedTimeControl)

        if (commandName === 'INVITE') {
          if (state?.phase === 'active') return fail('GAME_CONFLICT')
          if (state?.phase === 'finished') return fail('GAME_CONFLICT')
          if (state?.phase === 'inviting' && state.invite) {
            // A repeated identical invitation is idempotent; anything else is a
            // race that the first invitation already won.
            if (
              state.invite.byRef === callerRef &&
              state.invite.kind === 'START' &&
              state.invite.gameType === wanted &&
              sameTimeControl(state.invite.timeControl, timeControl)
            ) {
              return succeed()
            }
            return fail('GAME_CONFLICT')
          }
          const seats: GameSeatRecord[] = seatContextsOf(room).map(({ seat, ref, member }) => ({
            seat,
            ref,
            member,
          }))
          const next: GameStateRecord = {
            roomId: room.roomId,
            roomType: room.roomType,
            roomCreatedAt: room.createdAt,
            phase: 'inviting',
            gameType: wanted,
            gameId: null,
            version: (state?.version ?? 0) + 1,
            seats,
            invite: invitationRecord(callerRef, 'START', wanted, nowMs, timeControl),
            timeControl,
            board: null,
            finalSnapshot: null,
            outcome: null,
            declinedByRef: null,
            abortReason: null,
            startedAt: null,
            appliedActions: [],
            updatedAt: nowMs,
            expiresAt: nowMs + GAME_TTL_MS,
          }
          await saveState(next, nowMs)
          state = next
          changed = true
          arm(room.roomId, next.invite?.expiresAt ?? null)
          return succeed()
        }

        // REMATCH: only after a finished game, with every required player's consent.
        if (!state || state.phase !== 'finished') return fail('GAME_CONFLICT')
        if (state.invite) return fail('GAME_CONFLICT')
        if (!state.gameId) return fail('GAME_CONFLICT')
        const invite = invitationRecord(callerRef, 'REMATCH', wanted, nowMs, timeControl)
        const next: GameStateRecord = {
          ...state,
          phase: 'inviting',
          invite,
          timeControl,
          version: state.version + 1,
          declinedByRef: null,
          updatedAt: nowMs,
          expiresAt: nowMs + GAME_TTL_MS,
        }
        await saveState(next, nowMs)
        state = next
        changed = true
        arm(room.roomId, invite.expiresAt)
        return succeed()
      }

      if (commandName === 'ACCEPT') {
        if (lapsed) return fail('GAME_CONFLICT')
        if (!state || state.phase !== 'inviting' || !state.invite) return fail('GAME_CONFLICT')
        const invite = state.invite
        if (!state.seats.some((seat) => seat.ref === callerRef)) return fail('GAME_CONFLICT')
        if (invite.accepted.includes(callerRef)) return succeed()
        const targetType = invite.kind === 'REMATCH' ? invite.gameType : state.gameType
        const adapter = targetType ? adapters.forGame(targetType, room.roomType) : null
        if (!targetType || !adapter || !gameAllowedInRoom(targetType, room.roomType)) {
          return fail('GAME_UNAVAILABLE')
        }
        const accepted = [...invite.accepted, callerRef]
        const allAccepted = state.seats.every((seat) => accepted.includes(seat.ref))
        if (!allAccepted) {
          const next: GameStateRecord = {
            ...state,
            invite: { ...invite, accepted },
            version: state.version + 1,
            declinedByRef: null,
            updatedAt: nowMs,
            expiresAt: nowMs + GAME_TTL_MS,
          }
          await saveState(next, nowMs)
          state = next
          changed = true
          return succeed()
        }
        // Unanimous: start (or restart) the game.
        const started = await startGameLocked(state, targetType, adapter, nowMs)
        if (!started) {
          if (invite.kind === 'REMATCH') {
            const fallback: GameStateRecord = {
              ...state,
              phase: 'finished',
              invite: null,
              version: state.version + 1,
              updatedAt: nowMs,
              expiresAt: nowMs + GAME_TTL_MS,
            }
            await saveState(fallback, nowMs)
            state = fallback
          } else {
            await deleteState(state)
            state = null
          }
          changed = true
          return fail('GAME_UNAVAILABLE', true)
        }
        state = started
        changed = true
        return succeed()
      }

      if (commandName === 'DECLINE' || commandName === 'CANCEL') {
        if (!state || state.phase !== 'inviting' || !state.invite) return fail('GAME_CONFLICT')
        const invite = state.invite
        const isInviter = invite.byRef === callerRef
        const isSeat = state.seats.some((seat) => seat.ref === callerRef)
        if (!isSeat) return fail('GAME_CONFLICT')
        if (commandName === 'CANCEL') {
          if (!isInviter) return fail('GAME_CONFLICT')
        } else {
          // The inviter withdrawing is a cancel; an accepted seat cannot decline.
          if (isInviter) return fail('GAME_CONFLICT')
          if (invite.accepted.includes(callerRef)) return fail('GAME_CONFLICT')
        }
        clearTimer(room.roomId)
        if (invite.kind === 'REMATCH') {
          const next: GameStateRecord = {
            ...state,
            phase: 'finished',
            invite: null,
            version: state.version + 1,
            declinedByRef: commandName === 'DECLINE' ? callerRef : null,
            updatedAt: nowMs,
            expiresAt: nowMs + GAME_TTL_MS,
          }
          await saveState(next, nowMs)
          state = next
        } else {
          // Idle with the memory of who declined, so the inviter sees it.
          const next: GameStateRecord = {
            ...state,
            phase: 'idle',
            gameType: null,
            gameId: null,
            invite: null,
            version: state.version + 1,
            declinedByRef: commandName === 'DECLINE' ? callerRef : null,
            updatedAt: nowMs,
            expiresAt: nowMs + GAME_TTL_MS,
          }
          await saveState(next, nowMs)
          state = next
        }
        changed = true
        return succeed()
      }

      // RESIGN: a seated player concedes an active game; the others win.
      if (lapsed) return fail('GAME_CONFLICT')
      if (!state || state.phase !== 'active' || !state.gameId) return fail('GAME_CONFLICT')
      const seat = state.seats.find((candidate) => candidate.ref === callerRef)
      if (!seat) return fail('GAME_CONFLICT')
      const resigning = state
      const standings: GameStanding[] = resigning.seats.map((candidate) =>
        candidate.seat === seat.seat
          ? { seat: candidate.seat, outcome: 'LOSS', rank: resigning.seats.length }
          : { seat: candidate.seat, outcome: 'WIN', rank: null },
      )
      const winners = resigning.seats
        .filter((candidate) => candidate.seat !== seat.seat)
        .map((candidate) => candidate.seat)
      state = await applyOutcomeLocked(
        state,
        { status: 'FORFEIT', reason: 'resign', winners, standings },
        nowMs,
      )
      changed = true
      return succeed()
    })
  }

  async function action(
    room: RoomSnapshot,
    callerRef: string,
    input: GameActionInput,
  ): Promise<GameMutationResult> {
    return liveState.withLock(liveKeys.gameLock(room.roomId), LOCK_TTL_SECONDS, async () => {
      const nowMs = now().getTime()
      const loaded = await readState(room.roomId)
      const reconciled = await reconcileLocked(room, loaded, nowMs)
      let state = reconciled.state
      const changed = reconciled.changed
      const viewsOf = (): GameViewSet => buildViews(room, state, nowMs)
      const fail = (code: GameFailureCode): GameMutationResult => ({
        ok: false,
        code,
        changed,
        views: changed ? viewsOf() : null,
      })

      if (!state || state.phase !== 'active' || !state.gameId) return fail('GAME_CONFLICT')
      // Stale or foreign game id, stale version: nothing is applied.
      if (state.gameId !== input.gameId || state.version !== input.version) {
        return fail('GAME_CONFLICT')
      }
      // A replayed action id is refused even if its version were forged to match.
      if (state.appliedActions.includes(input.actionId)) return fail('GAME_CONFLICT')
      const seat = state.seats.find((candidate) => candidate.ref === callerRef)
      if (!seat) return fail('GAME_CONFLICT')
      const adapter = adapterFor(state.gameType, state.roomType)
      if (!adapter || !state.gameType) return fail('GAME_UNAVAILABLE')

      const context = contextOf(state, state.gameType, state.startedAt ?? nowMs, nowMs)
      let legal: readonly GameActionBody[]
      try {
        legal = adapter.legalActions(state.board, seat.seat)
      } catch (error) {
        logWarn('game adapter legalActions failed', error)
        return fail('GAME_UNAVAILABLE')
      }
      // Impossible turns and illegal intentions are refused before the adapter
      // mutates anything: the turn, board and version stay exactly as they were.
      if (!legal.some((candidate) => sameAction(candidate, input.action))) {
        return fail('ILLEGAL_ACTION')
      }
      let applied
      try {
        applied = adapter.applyAction(state.board, seat.seat, input.action, context)
      } catch (error) {
        logWarn('game adapter applyAction failed', error)
        return fail('GAME_UNAVAILABLE')
      }
      if (!applied.ok) return fail('ILLEGAL_ACTION')

      const board = applied.state
      const appliedActions = [...state.appliedActions, input.actionId].slice(
        -GAME_APPLIED_ACTION_MEMORY,
      )
      const rawOutcome = (() => {
        try {
          return adapter.outcome(board)
        } catch (error) {
          logWarn('game adapter outcome failed', error)
          return null
        }
      })()
      const outcome = rawOutcome ? sanitizeOutcome(rawOutcome, state.seats.length) : null
      if (outcome) {
        state = await applyOutcomeLocked({ ...state, board, appliedActions }, outcome, nowMs)
      } else {
        const next: GameStateRecord = {
          ...state,
          board,
          appliedActions,
          version: state.version + 1,
          updatedAt: nowMs,
          expiresAt: nowMs + GAME_TTL_MS,
        }
        await saveState(next, nowMs)
        state = next
        // The active clock moved: re-arm the single room timer for the new
        // deadline (or disarm it when the adapter has no running clock).
        arm(room.roomId, nextWakeAt(next))
      }
      return { ok: true, changed: true, views: viewsOf() }
    })
  }

  async function abortRoom(roomId: string, reason: string): Promise<GameAbortResult> {
    return liveState.withLock(liveKeys.gameLock(roomId), LOCK_TTL_SECONDS, async () => {
      const nowMs = now().getTime()
      const loaded = await readState(roomId)
      const state = loaded
      if (!state) {
        clearTimer(roomId)
        return { changed: false, views: null }
      }
      const adapter = adapterFor(state.gameType, state.roomType)
      if (state.phase === 'inviting' || state.phase === 'active') {
        const finalSnapshot = state.finalSnapshot ?? safeSnapshot(adapter, state.board)
        disposeBoard(adapter, state.board)
        const aborted: GameStateRecord = {
          ...state,
          phase: 'aborted',
          invite: null,
          board: null,
          finalSnapshot,
          abortReason: sanitizeReason(reason),
          version: state.version + 1,
          updatedAt: nowMs,
          expiresAt: nowMs,
        }
        await deleteState(state)
        return {
          changed: true,
          views: buildViews(snapshotFromState(state), aborted, nowMs),
        }
      }
      // Finished (or idle): keep a finished result settled before cleaning up.
      if (state.phase === 'finished' && state.outcome && !state.outcome.settled) {
        await settleOutcome(state)
      }
      disposeBoard(adapter, state.board)
      await deleteState(state)
      return { changed: false, views: null }
    })
  }

  function stop(): void {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  }

  return { sync, command, action, abortRoom, stop }
}
