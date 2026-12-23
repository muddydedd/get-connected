import { randomUUID } from 'node:crypto'
import {
  LIVE_TTL_SECONDS,
  MATCH_ATTEMPTS_PER_CYCLE,
  MATCH_GOOD_SIMILARITY,
  MATCH_HISTORY_LIMIT,
  MATCH_RECENT_HISTORY_LIMIT,
  MATCH_SCAN_LIMIT,
  PRESENCE_KEY_PREFIX,
  QUEUE_ENTRY_KEY_PREFIX,
  RESERVATION_KEY_PREFIX,
  ROOM_CAPACITY,
  ROOM_KEY_PREFIX,
  ROOM_TYPES,
  dhakaCalendarDate,
  liveKeys,
  type MatchAnalyticsMetric,
  type MatchFoundEvent,
  type MatchmakingSnapshot,
  type RoomMember,
  type RoomSnapshot,
  type RoomType,
} from '@getconnected/contracts'
import {
  adminRepository,
  matchmakingRepository,
  type MatchProfileRow,
  type PrismaClient,
} from '@getconnected/db'
import type { LiveState } from '../live-state.js'
import type { Logger } from '../logger.js'
import {
  buildSimilarityIndex,
  createSeededRng,
  sampleOne,
  shuffled,
  type MatchProfileInput,
  type Rng,
} from './scoring.js'

/**
 * Matchmaking service (Phase 12, P12.02-P12.05).
 *
 * State machine per principal: idle -> queued -> reserved -> in_room -> idle.
 *
 *  - `idle`      no live entry.
 *  - `queued`    waiting in exactly one room-type queue (one entry per principal).
 *  - `reserved`  selected for a room; seats are held by an expiring reservation
 *                while the commit rechecks presence, eligibility and blocks.
 *  - `in_room`   member of a live room (one room at a time).
 *
 * Every transition runs under the matchmaking lock (`liveState.withLock`), the
 * "equivalent transaction" for the multi-key changes: the per-principal entry
 * (`gc:queue:entry:<ref>`), the per-type queue list, the reservation and the
 * room keys are always written together. The matching worker, explicit
 * cancel, disconnect cleanup, revocation and recovery sweeps all take it.
 *
 * Storage layout
 *   queue(roomType)          JSON array of principal refs ordered by joinedAt
 *   queueEntry(ref)          JSON EntryRecord (the principal's live state)
 *   reservation(id)          JSON ReservationRecord, TTL = LIVE_TTL_SECONDS.reservation
 *   room(roomId)             JSON RoomRecord, TTL = LIVE_TTL_SECONDS.room
 *   roomMembers(roomId)      JSON array of principal refs
 *   recentPartners(ref)      JSON array of recent partner refs (members only)
 *   matchHistory(ref)        JSON array of minimal match records (members only)
 *
 * Principal refs are `m:<internal userId>` and `g:<guestId>`; they never leave
 * the server. Clients only ever see `RoomMember` views.
 */

export type MatchPrincipal =
  | { readonly kind: 'member'; readonly userId: string; readonly publicRef: string }
  | { readonly kind: 'guest'; readonly guestId: string; readonly nickname: string }

type EntryState = 'queued' | 'reserved' | 'in_room'

interface EntryRecord {
  principalRef: string
  kind: 'member' | 'guest'
  roomType: RoomType
  state: EntryState
  /** When the principal originally joined the queue; preserved across re-queues. */
  joinedAt: number
  /** Deadline of the queue ticket itself (independent of reservations). */
  queueExpiresAt: number
  /** Live deadline of the current state: queue ticket, reservation or room. */
  expiresAt: number
  reservationId?: string
  roomId?: string
  /** Guest nickname captured at join (guests have no durable profile row). */
  nickname?: string
  /**
   * Reserved seat of a friend-room invitation (Phase 16). A private entry is
   * never returned to the public queue when its reservation is released, and
   * its holders do not need a live presence lease to commit: friends who
   * accepted stay seated while offline until the room or invite expires.
   */
  private?: boolean
}

interface ReservationRecord {
  id: string
  roomType: RoomType
  anchorRef: string
  members: string[]
  createdAt: number
  expiresAt: number
}

interface RoomRecord {
  roomId: string
  roomType: RoomType
  createdAt: string
  expiresAt: number
  members: Array<{ principalRef: string; view: RoomMember }>
}

interface HistoryRecord {
  roomId: string
  roomType: RoomType
  partners: string[]
  matchedAt: string
}

/**
 * Short-lived recent-room reporting reference (Phase 15, P15.02): the room id,
 * its type and the member identities it had at closing time. Stored per
 * principal for LIVE_TTL_SECONDS.recentRoom; never contains messages.
 */
export interface RecentRoomRecord {
  roomId: string
  roomType: RoomType
  closedAt: string
  members: Array<{ principalRef: string; view: RoomMember }>
}

export type JoinOutcome =
  | { readonly ok: true; readonly snapshot: MatchmakingSnapshot }
  | { readonly ok: false; readonly code: 'QUEUE_CONFLICT' | 'INELIGIBLE' }

/** Result of an explicit room leave or of an eviction, for peer notices (Phase 14). */
export interface LeftRoomResult {
  /** Room the caller was in, when it was still identified. */
  readonly roomId: string | null
  /** Room dissolved by this call, with the peers still in it; null otherwise. */
  readonly dissolved: { readonly roomId: string; readonly peers: RoomMember[] } | null
}

export interface MatchmakingServiceOptions {
  liveState: LiveState
  prisma: PrismaClient
  logger: Logger
  now: () => Date
  /** Injectable RNG for deterministic tests (default: seeded per process). */
  rng?: Rng
  /**
   * Age-group mixing (Phase 22, P22.02). While false (the default, wired from
   * `AGE_GROUP_MIXING_APPROVED`) members under 18 and adults never share a
   * room, neither in the public queue nor in friend rooms. The owner must
   * approve mixing explicitly before it can be switched on.
   */
  ageGroupMixingApproved?: boolean
  /** Seconds an anchor waits before its candidate pool widens (P12.04). */
  widenAfterSeconds?: number
  /** Worker tick in milliseconds. */
  tickMs?: number
  /** Reservation lifetime in seconds (default LIVE_TTL_SECONDS.reservation). */
  reservationTtlSeconds?: number
  /**
   * Reconnect timeout in milliseconds (Phase 14, P14.05; default 60 s). A room
   * ends with reason `timeout` once any member has held no presence lease for
   * this long; peers are notified through `onRoomEnded` and offered a fresh
   * search. Nobody is silently replaced.
   */
  reconnectGraceMs?: number
  /** Called once when a room is dissolved because a member timed out. */
  onRoomEnded?: (event: { roomId: string; reason: 'timeout'; peers: RoomMember[] }) => void
  /**
   * Phase 21: called once per finished queue wait — when a principal is
   * matched or when its wait is abandoned (left, expired, penalized). Feeds
   * the wait samples behind average, p50 and p95. Must not throw or block.
   */
  onWaitSample?: (sample: {
    roomType: RoomType
    outcome: 'matched' | 'abandoned'
    waitMs: number
    at: Date
  }) => void
  /** Called once per participant when a room commits. */
  emitMatch: (principalRef: string, event: MatchFoundEvent) => void
  /**
   * Extra guest eligibility hook (Phase 13, P13.04): returns false while the
   * guest's browser reference is inside a moderation penalty. Members already
   * carry DB sanctions, so this hook is consulted for guest refs only.
   */
  guestEligible?: (guestId: string) => Promise<boolean>
  /**
   * Test seam: runs after reservations were created (lock released) and
   * before their commits, so a test can deterministically simulate a cancel,
   * a competing worker, a clock jump, a presence loss or a sanction landing
   * between reserve and commit.
   */
  afterReserve?: (reservationIds: readonly string[]) => Promise<void> | void
  /**
   * Phase 16: true while the member is inside a moderation penalty. Private
   * friend rooms apply the same penalty rule as the public queue: a penalized
   * member cannot enter a room until the server deadline has passed.
   */
  memberPenalized?: (userId: string) => Promise<boolean>
  /**
   * Phase 16: called after a member successfully joins the public queue.
   * Invitations service cancels pending friend-room invitations they sent or
   * had accepted, so nobody holds a public and a private seat at once.
   */
  onPublicJoin?: (principal: MatchPrincipal) => Promise<void> | void
}

/** Result of trying to form a private friend room (Phase 16, P16.04). */
export type PrivateRoomOutcome =
  | { readonly ok: true; readonly room: RoomSnapshot }
  | { readonly ok: false; readonly code: 'QUEUE_CONFLICT' | 'INELIGIBLE' | 'ROOM_UNAVAILABLE' }

const QUEUE_TTL_MS = LIVE_TTL_SECONDS.queueEntry * 1000
const ROOM_TTL_MS = LIVE_TTL_SECONDS.room * 1000
const LOCK_TTL_SECONDS = LIVE_TTL_SECONDS.matchLock

/**
 * Matching pool for guests (P22.02). Guest mode stores no date of birth, so
 * while minor and adult pools are separate a guest is placed in the adult
 * pool: a guest can then never share a room with a member under 18. Guest
 * age assurance is an open owner decision before public launch
 * (docs/POLICY.md); this constant is the single place to change if the owner
 * closes guest mode to adults-only verification or bars guests entirely.
 */
const GUEST_AGE_GROUP = 'adult' as const

/**
 * Matchmaking's own principal key: `m:<userId>` for members, `g:<guestId>`
 * for guests. Exported so callers that need to evict a matched principal
 * (for example a penalized guest) use exactly the key stored in live state
 * instead of rebuilding it. Moderation keys differ (`m:<userId>` vs
 * `b:<browserRef>`), so the two must never be mixed up.
 */
export function principalRefOf(principal: MatchPrincipal): string {
  return principal.kind === 'member' ? `m:${principal.userId}` : `g:${principal.guestId}`
}

function memberUserId(ref: string): string | null {
  return ref.startsWith('m:') ? ref.slice(2) : null
}

function guestIdOf(ref: string): string | null {
  return ref.startsWith('g:') ? ref.slice(2) : null
}

function ttlUntil(expiresAt: number, nowMs: number): number {
  return Math.max(1, Math.ceil((expiresAt - nowMs) / 1000))
}

function dayLabel(date: Date): string {
  const { year, month, day } = dhakaCalendarDate(date)
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function parseEntry(raw: string | null): EntryRecord | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<EntryRecord>
    if (
      typeof value.principalRef !== 'string' ||
      (value.kind !== 'member' && value.kind !== 'guest') ||
      (value.roomType !== 'duo' && value.roomType !== 'squad') ||
      (value.state !== 'queued' && value.state !== 'reserved' && value.state !== 'in_room') ||
      typeof value.joinedAt !== 'number' ||
      typeof value.queueExpiresAt !== 'number' ||
      typeof value.expiresAt !== 'number'
    ) {
      return null
    }
    return {
      principalRef: value.principalRef,
      kind: value.kind,
      roomType: value.roomType,
      state: value.state,
      joinedAt: value.joinedAt,
      queueExpiresAt: value.queueExpiresAt,
      expiresAt: value.expiresAt,
      ...(typeof value.reservationId === 'string' ? { reservationId: value.reservationId } : {}),
      ...(typeof value.roomId === 'string' ? { roomId: value.roomId } : {}),
      ...(typeof value.nickname === 'string' ? { nickname: value.nickname } : {}),
      ...(value.private === true ? { private: true } : {}),
    }
  } catch {
    return null
  }
}

function parseReservation(raw: string | null): ReservationRecord | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<ReservationRecord>
    if (
      typeof value.id !== 'string' ||
      (value.roomType !== 'duo' && value.roomType !== 'squad') ||
      typeof value.anchorRef !== 'string' ||
      !Array.isArray(value.members) ||
      value.members.some((ref) => typeof ref !== 'string') ||
      typeof value.createdAt !== 'number' ||
      typeof value.expiresAt !== 'number'
    ) {
      return null
    }
    return {
      id: value.id,
      roomType: value.roomType,
      anchorRef: value.anchorRef,
      members: value.members as string[],
      createdAt: value.createdAt,
      expiresAt: value.expiresAt,
    }
  } catch {
    return null
  }
}

function parseRoom(raw: string | null): RoomRecord | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<RoomRecord>
    if (
      typeof value.roomId !== 'string' ||
      (value.roomType !== 'duo' && value.roomType !== 'squad') ||
      typeof value.createdAt !== 'string' ||
      typeof value.expiresAt !== 'number' ||
      !Array.isArray(value.members)
    ) {
      return null
    }
    const members: RoomRecord['members'] = []
    for (const member of value.members) {
      if (
        !member ||
        typeof member.principalRef !== 'string' ||
        !member.view ||
        typeof member.view !== 'object'
      ) {
        continue
      }
      members.push({ principalRef: member.principalRef, view: member.view as RoomMember })
    }
    if (members.length === 0) return null
    return {
      roomId: value.roomId,
      roomType: value.roomType,
      createdAt: value.createdAt,
      expiresAt: value.expiresAt,
      members,
    }
  } catch {
    return null
  }
}

function parseRefList(raw: string | null): string[] {
  if (!raw) return []
  try {
    const value = JSON.parse(raw) as unknown
    if (!Array.isArray(value)) return []
    return value.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

function parseHistory(raw: string | null): HistoryRecord[] {
  if (!raw) return []
  try {
    const value = JSON.parse(raw) as unknown
    if (!Array.isArray(value)) return []
    return value.filter((item): item is HistoryRecord => {
      if (!item || typeof item !== 'object') return false
      const record = item as Partial<HistoryRecord>
      return (
        typeof record.roomId === 'string' &&
        (record.roomType === 'duo' || record.roomType === 'squad') &&
        Array.isArray(record.partners) &&
        typeof record.matchedAt === 'string'
      )
    })
  } catch {
    return []
  }
}

export function createMatchmakingService(options: MatchmakingServiceOptions) {
  const { liveState, prisma, logger, now } = options
  const rng = options.rng ?? createSeededRng(0x6d2b79f5)
  const ageGroupMixingApproved = options.ageGroupMixingApproved === true
  const widenAfterSeconds = Math.max(1, options.widenAfterSeconds ?? 6)
  const reservationTtlMs =
    Math.max(1, options.reservationTtlSeconds ?? LIVE_TTL_SECONDS.reservation) * 1000
  const tickMs = Math.max(50, options.tickMs ?? 500)

  let timer: NodeJS.Timeout | null = null
  let running = false

  // ----------------------------------------------------------------- helpers

  function withLock<T>(task: () => Promise<T>): Promise<T> {
    return liveState.withLock(liveKeys.matchLock(), LOCK_TTL_SECONDS, task)
  }

  async function analytics(
    metric: MatchAnalyticsMetric,
    roomType: RoomType,
    delta: number,
  ): Promise<void> {
    if (delta <= 0) return
    try {
      await adminRepository.incrementAnalytics(prisma, {
        day: dayLabel(now()),
        metric,
        dimension: roomType,
        delta: Math.round(delta),
      })
    } catch (error) {
      logger.warn('matchmaking analytics failed', {
        metric,
        error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
      })
    }
  }

  function emitWaitSample(entry: EntryRecord, outcome: 'matched' | 'abandoned', nowMs: number) {
    try {
      options.onWaitSample?.({
        roomType: entry.roomType,
        outcome,
        waitMs: Math.max(0, nowMs - entry.joinedAt),
        at: new Date(nowMs),
      })
    } catch (error) {
      logger.warn('matchmaking wait sample failed', {
        error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
      })
    }
  }

  async function recordMatched(entry: EntryRecord, nowMs: number): Promise<void> {
    await analytics('matchmaking_matched', entry.roomType, 1)
    await analytics('matchmaking_wait_ms', entry.roomType, Math.max(0, nowMs - entry.joinedAt))
    await analytics('matchmaking_wait_samples', entry.roomType, 1)
    emitWaitSample(entry, 'matched', nowMs)
  }

  async function recordAbandoned(entry: EntryRecord, nowMs: number): Promise<void> {
    await analytics('matchmaking_abandoned', entry.roomType, 1)
    await analytics(
      'matchmaking_abandoned_wait_ms',
      entry.roomType,
      Math.max(0, nowMs - entry.joinedAt),
    )
    await analytics('matchmaking_abandoned_samples', entry.roomType, 1)
    emitWaitSample(entry, 'abandoned', nowMs)
  }

  async function readEntry(ref: string): Promise<EntryRecord | null> {
    return parseEntry(await liveState.get(liveKeys.queueEntry(ref)))
  }

  async function writeEntry(entry: EntryRecord, nowMs: number): Promise<void> {
    await liveState.set(
      liveKeys.queueEntry(entry.principalRef),
      JSON.stringify(entry),
      ttlUntil(entry.expiresAt, nowMs),
    )
  }

  async function readQueueList(roomType: RoomType): Promise<string[]> {
    return parseRefList(await liveState.get(liveKeys.queue(roomType)))
  }

  async function writeQueueList(roomType: RoomType, refs: readonly string[]): Promise<void> {
    if (refs.length === 0) {
      await liveState.del(liveKeys.queue(roomType))
      return
    }
    await liveState.set(liveKeys.queue(roomType), JSON.stringify(refs), LIVE_TTL_SECONDS.queueEntry)
  }

  async function removeFromQueueList(roomType: RoomType, ref: string): Promise<void> {
    const list = await readQueueList(roomType)
    if (!list.includes(ref)) return
    await writeQueueList(
      roomType,
      list.filter((item) => item !== ref),
    )
  }

  /** Inserts `ref` into the room-type list keeping ascending joinedAt (FIFO). */
  async function enqueueSorted(roomType: RoomType, ref: string, joinedAt: number): Promise<void> {
    const list = (await readQueueList(roomType)).filter((item) => item !== ref)
    let index = list.length
    for (let i = 0; i < list.length; i += 1) {
      const other = await readEntry(list[i]!)
      if (other && other.joinedAt > joinedAt) {
        index = i
        break
      }
    }
    list.splice(index, 0, ref)
    await writeQueueList(roomType, list)
  }

  async function readReservation(id: string): Promise<ReservationRecord | null> {
    return parseReservation(await liveState.get(liveKeys.reservation(id)))
  }

  async function readRoom(roomId: string): Promise<RoomRecord | null> {
    return parseRoom(await liveState.get(liveKeys.room(roomId)))
  }

  function toPublicRoom(room: RoomRecord): RoomSnapshot {
    return {
      roomId: room.roomId,
      roomType: room.roomType,
      createdAt: room.createdAt,
      members: room.members.map((member) => member.view),
    }
  }

  function idleSnapshot(nowMs: number): MatchmakingSnapshot {
    return {
      state: 'idle',
      queue: null,
      reservation: null,
      room: null,
      self: null,
      serverTime: nowMs,
    }
  }

  /** Set of principal refs that hold an unexpired presence lease (incl. grace). */
  async function livePresenceRefs(nowMs: number): Promise<Set<string>> {
    const keys = await liveState.scan(PRESENCE_KEY_PREFIX)
    const refs = new Set<string>()
    for (const key of keys) {
      const raw = await liveState.get(key)
      if (!raw) continue
      try {
        const lease = JSON.parse(raw) as { principalRef?: unknown; expiresAt?: unknown }
        if (
          typeof lease.principalRef === 'string' &&
          typeof lease.expiresAt === 'number' &&
          lease.expiresAt > nowMs
        ) {
          refs.add(lease.principalRef)
        }
      } catch {
        // malformed lease: treated as absent, the presence sweep deletes it
      }
    }
    return refs
  }

  async function guestSessionLive(guestId: string): Promise<boolean> {
    return (await liveState.get(liveKeys.guestSession(guestId))) !== null
  }

  /** Eligibility of one principal at `nowMs` (never throws for missing rows). */
  async function principalEligible(ref: string, nowMs: number): Promise<boolean> {
    const userId = memberUserId(ref)
    if (userId) {
      const result = await matchmakingRepository.checkMemberEligible(
        prisma,
        userId,
        new Date(nowMs),
      )
      return result.eligible
    }
    const guestId = guestIdOf(ref)
    if (guestId) {
      if (!(await guestSessionLive(guestId))) return false
      if (options.guestEligible) {
        try {
          return await options.guestEligible(guestId)
        } catch {
          return false
        }
      }
      return true
    }
    return false
  }

  // -------------------------------------------------------- recent partners

  async function readRecent(ref: string): Promise<string[]> {
    if (!memberUserId(ref)) return []
    return parseRefList(await liveState.get(liveKeys.recentPartners(ref)))
  }

  async function readHistory(ref: string): Promise<HistoryRecord[]> {
    if (!memberUserId(ref)) return []
    return parseHistory(await liveState.get(liveKeys.matchHistory(ref)))
  }

  async function rememberRoom(room: RoomRecord): Promise<void> {
    for (const member of room.members) {
      const ref = member.principalRef
      // Guests never get durable identity records: only members keep the
      // short-lived repeat-avoidance list and minimal match history.
      if (!memberUserId(ref)) continue
      const partners = room.members
        .filter((other) => other.principalRef !== ref)
        .map((other) => other.principalRef)
      const recent = await readRecent(ref)
      const merged = [...partners, ...recent.filter((p) => !partners.includes(p))].slice(
        0,
        MATCH_RECENT_HISTORY_LIMIT * Math.max(1, ROOM_CAPACITY[room.roomType] - 1),
      )
      await liveState.set(
        liveKeys.recentPartners(ref),
        JSON.stringify(merged),
        LIVE_TTL_SECONDS.recentPartners,
      )
      const history = await readHistory(ref)
      const record: HistoryRecord = {
        roomId: room.roomId,
        roomType: room.roomType,
        // Partners are stored as their public ref; guest partners only as the
        // anonymous marker "guest" so no guest identity is ever persisted.
        partners: room.members
          .filter((other) => other.principalRef !== ref)
          .map((other) => (other.view.kind === 'member' ? other.view.publicRef : 'guest')),
        matchedAt: room.createdAt,
      }
      const trimmed = [record, ...history].slice(0, MATCH_HISTORY_LIMIT)
      await liveState.set(
        liveKeys.matchHistory(ref),
        JSON.stringify(trimmed),
        LIVE_TTL_SECONDS.matchHistory,
      )
    }
  }

  /**
   * Writes the short-lived recent-room reporting reference for each listed
   * principal (Phase 15, P15.02). Called when a room closes or a member leaves
   * it, so a report about that room can still be filed afterwards even though
   * the live room record and its chat buffer are gone. Only the room id and
   * member identities are kept — never a transcript.
   */
  async function rememberRecentRoom(
    room: RoomRecord,
    refs: readonly string[],
    nowMs: number,
  ): Promise<void> {
    const record: RecentRoomRecord = {
      roomId: room.roomId,
      roomType: room.roomType,
      closedAt: new Date(nowMs).toISOString(),
      members: room.members.map((member) => ({
        principalRef: member.principalRef,
        view: member.view,
      })),
    }
    const payload = JSON.stringify(record)
    for (const ref of refs) {
      await liveState.set(liveKeys.recentRoom(ref), payload, LIVE_TTL_SECONDS.recentRoom)
    }
  }

  // ------------------------------------------------------------- snapshots

  async function snapshotLocked(
    principal: MatchPrincipal,
    nowMs: number,
  ): Promise<MatchmakingSnapshot> {
    const ref = principalRefOf(principal)
    const entry = await readEntry(ref)
    if (!entry || entry.expiresAt <= nowMs) {
      if (entry) await liveState.del(liveKeys.queueEntry(ref))
      return idleSnapshot(nowMs)
    }
    if (entry.state === 'queued') {
      return {
        state: 'queued',
        queue: { roomType: entry.roomType, joinedAt: entry.joinedAt, expiresAt: entry.expiresAt },
        reservation: null,
        room: null,
        self: null,
        serverTime: nowMs,
      }
    }
    if (entry.state === 'reserved') {
      const reservation = entry.reservationId ? await readReservation(entry.reservationId) : null
      if (
        !reservation ||
        reservation.expiresAt <= nowMs ||
        !reservation.members.includes(ref) ||
        entry.reservationId !== reservation.id
      ) {
        await liveState.del(liveKeys.queueEntry(ref))
        return idleSnapshot(nowMs)
      }
      return {
        state: 'reserved',
        queue: null,
        reservation: { roomType: reservation.roomType, expiresAt: reservation.expiresAt },
        room: null,
        self: null,
        serverTime: nowMs,
      }
    }
    const room = entry.roomId ? await readRoom(entry.roomId) : null
    const self = room?.members.find((member) => member.principalRef === ref)?.view ?? null
    if (!room || room.expiresAt <= nowMs || !self) {
      await liveState.del(liveKeys.queueEntry(ref))
      return idleSnapshot(nowMs)
    }
    return {
      state: 'in_room',
      queue: null,
      reservation: null,
      room: toPublicRoom(room),
      self,
      serverTime: nowMs,
    }
  }

  // -------------------------------------------------------- release / leave

  /**
   * Releases one reservation: the canceled principal (if any) becomes idle,
   * every other held principal returns to its original queue position with
   * its original joinedAt, or becomes idle (counted as abandoned) when its
   * queue ticket has already expired. Caller holds the lock.
   */
  async function releaseReservationLocked(
    reservationId: string,
    nowMs: number,
    canceledRef?: string,
  ): Promise<void> {
    const reservation = await readReservation(reservationId)
    await liveState.del(liveKeys.reservation(reservationId))
    if (!reservation) return
    for (const ref of reservation.members) {
      const entry = await readEntry(ref)
      if (!entry || entry.state !== 'reserved' || entry.reservationId !== reservationId) continue
      // A friend-room seat (Phase 16) is never recycled into the public queue:
      // releasing it simply frees the member to do something else.
      if (entry.private) {
        await liveState.del(liveKeys.queueEntry(ref))
        continue
      }
      if (ref === canceledRef || entry.queueExpiresAt <= nowMs) {
        await liveState.del(liveKeys.queueEntry(ref))
        await recordAbandoned(entry, nowMs)
        continue
      }
      const requeued: EntryRecord = {
        principalRef: entry.principalRef,
        kind: entry.kind,
        roomType: entry.roomType,
        state: 'queued',
        joinedAt: entry.joinedAt,
        queueExpiresAt: entry.queueExpiresAt,
        expiresAt: entry.queueExpiresAt,
        ...(entry.nickname ? { nickname: entry.nickname } : {}),
      }
      await writeEntry(requeued, nowMs)
      await enqueueSorted(requeued.roomType, ref, requeued.joinedAt)
    }
  }

  /**
   * Removes a principal from its room; dissolves the room when < 2 remain.
   *
   * Returns the room it dissolved (with the peers who were still in it) or
   * `null` when the room survives with the remaining members (Squad). The
   * Phase 14 leave-policy handler uses this to tell peers `room:ended` and
   * the chat buffer is deleted with the room keys.
   */
  async function leaveRoomLocked(
    ref: string,
    nowMs: number,
  ): Promise<{ roomId: string; peers: RoomMember[] } | null> {
    const entry = await readEntry(ref)
    const roomId = entry?.roomId
    if (!entry || entry.state !== 'in_room' || !roomId) {
      if (entry) await liveState.del(liveKeys.queueEntry(ref))
      return null
    }
    const room = await readRoom(roomId)
    await liveState.del(liveKeys.queueEntry(ref))
    if (!room) return null
    // Phase 15 (P15.02): the departing member keeps a 15-minute reporting
    // reference to this room, whether it survives (Squad) or closes (Duo).
    await rememberRecentRoom(room, [ref], nowMs)
    const remaining = room.members.filter((member) => member.principalRef !== ref)
    if (remaining.length >= 2) {
      const updated: RoomRecord = { ...room, members: remaining }
      await liveState.set(
        liveKeys.room(roomId),
        JSON.stringify(updated),
        ttlUntil(updated.expiresAt, nowMs),
      )
      await liveState.set(
        liveKeys.roomMembers(roomId),
        JSON.stringify(remaining.map((member) => member.principalRef)),
        ttlUntil(updated.expiresAt, nowMs),
      )
      return null
    }
    // Duo with one person left (or a Squad reduced to one): close the room.
    await liveState.del(
      liveKeys.room(roomId),
      liveKeys.roomMembers(roomId),
      liveKeys.roomChat(roomId),
      liveKeys.roomAbsent(roomId),
    )
    for (const member of remaining) {
      const other = await readEntry(member.principalRef)
      if (other && other.roomId === roomId)
        await liveState.del(liveKeys.queueEntry(member.principalRef))
    }
    return { roomId, peers: remaining.map((member) => member.view) }
  }

  // ------------------------------------------------------- reservation/commit

  /** Holds seats for a selected participant set. Caller holds the lock. */
  async function reserveLocked(
    roomType: RoomType,
    anchorRef: string,
    partnerRefs: readonly string[],
    nowMs: number,
  ): Promise<string> {
    const id = randomUUID()
    const members = [anchorRef, ...partnerRefs]
    const expiresAt = nowMs + reservationTtlMs
    const reservation: ReservationRecord = {
      id,
      roomType,
      anchorRef,
      members,
      createdAt: nowMs,
      expiresAt,
    }
    await liveState.set(
      liveKeys.reservation(id),
      JSON.stringify(reservation),
      Math.max(1, Math.ceil(reservationTtlMs / 1000)),
    )
    const list = (await readQueueList(roomType)).filter((ref) => !members.includes(ref))
    await writeQueueList(roomType, list)
    for (const ref of members) {
      const entry = await readEntry(ref)
      if (!entry || entry.state !== 'queued') continue
      const reserved: EntryRecord = { ...entry, state: 'reserved', reservationId: id, expiresAt }
      await writeEntry(reserved, nowMs)
    }
    return id
  }

  function guestNickname(ref: string, entries: ReadonlyMap<string, EntryRecord>): string {
    return entries.get(ref)?.nickname ?? 'Guest'
  }

  /**
   * Commit phase: rechecks everything under the lock and either creates the
   * room or releases the reservation. Returns true when a room was created.
   */
  async function commitReservationLocked(
    reservationId: string,
    nowMs: number,
    opts: { requirePresence?: boolean } = {},
  ): Promise<boolean> {
    const reservation = await readReservation(reservationId)
    if (!reservation) return false
    const fail = async (): Promise<false> => {
      await releaseReservationLocked(reservationId, nowMs)
      return false
    }
    if (reservation.expiresAt <= nowMs) return fail()
    const capacity = ROOM_CAPACITY[reservation.roomType]
    if (reservation.members.length !== capacity) return fail()
    if (new Set(reservation.members).size !== capacity) return fail()

    // 1) Every participant must still hold the reservation.
    const entries = new Map<string, EntryRecord>()
    for (const ref of reservation.members) {
      const entry = await readEntry(ref)
      if (
        !entry ||
        entry.state !== 'reserved' ||
        entry.reservationId !== reservationId ||
        entry.expiresAt <= nowMs
      ) {
        return fail()
      }
      entries.set(ref, entry)
    }

    // 2) Presence: every participant still needs an unexpired presence lease.
    //    Friend rooms (Phase 16) skip this: every invited friend explicitly
    //    accepted, so the room forms even when someone stepped offline and
    //    waits for them (the room TTL and reconnect grace still apply).
    if (opts.requirePresence !== false) {
      const online = await livePresenceRefs(nowMs)
      for (const ref of reservation.members) {
        if (!online.has(ref)) return fail()
      }
    }

    // 3) Sanctions / eligibility and 4) blocks for every pair, from durable state.
    const memberIds = reservation.members
      .map((ref) => memberUserId(ref))
      .filter((id): id is string => id !== null)
    const rows = await matchmakingRepository.loadMatchProfiles(prisma, memberIds, new Date(nowMs))
    for (const ref of reservation.members) {
      const userId = memberUserId(ref)
      if (userId) {
        const row = rows.get(userId)
        if (!row || row.status !== 'ACTIVE' || !row.discoverable || row.sanctioned) return fail()
      } else {
        const guestId = guestIdOf(ref)
        if (!guestId || !(await guestSessionLive(guestId))) return fail()
      }
    }
    const blocked = await matchmakingRepository.listBlockedPairs(prisma, memberIds)
    if (blocked.size > 0) return fail()

    // 4b) Age-group separation (P22.02): re-checked at commit so a queue that
    //     was formed earlier or a friend-room invitation that crossed a
    //     birthday can never seat a minor with an adult unless approved.
    if (!ageGroupMixingApproved) {
      const groups = new Set<string>()
      for (const ref of reservation.members) {
        const userId = memberUserId(ref)
        const row = userId ? rows.get(userId) : undefined
        // A missing member row fails closed into the minor pool (it fails
        // eligibility above anyway); guests sit in the adult pool.
        groups.add(userId ? (row?.ageGroup ?? 'minor') : GUEST_AGE_GROUP)
        if (groups.size > 1) return fail()
      }
    }

    // 5) Create the room and move every entry to in_room atomically (under lock).
    const roomId = randomUUID()
    const createdAt = new Date(nowMs).toISOString()
    const expiresAt = nowMs + ROOM_TTL_MS
    const views: Array<{ principalRef: string; view: RoomMember }> = reservation.members.map(
      (ref) => {
        const userId = memberUserId(ref)
        if (userId) {
          const row = rows.get(userId)!
          return {
            principalRef: ref,
            view: {
              kind: 'member',
              publicRef: row.publicRef,
              nickname: row.nickname,
              avatarKey: row.avatarKey,
              tag: row.tag,
              university: row.universityShort,
              gender: row.gender,
              department: row.departmentName,
              showPresence: row.showPresence,
            },
          }
        }
        return {
          principalRef: ref,
          view: {
            kind: 'guest',
            guestId: guestIdOf(ref)!,
            nickname: guestNickname(ref, entries),
          },
        }
      },
    )
    const room: RoomRecord = {
      roomId,
      roomType: reservation.roomType,
      createdAt,
      expiresAt,
      members: views,
    }
    await liveState.set(liveKeys.room(roomId), JSON.stringify(room), LIVE_TTL_SECONDS.room)
    await liveState.set(
      liveKeys.roomMembers(roomId),
      JSON.stringify(views.map((member) => member.principalRef)),
      LIVE_TTL_SECONDS.room,
    )
    await liveState.del(liveKeys.reservation(reservationId))
    for (const ref of reservation.members) {
      const entry = entries.get(ref)!
      const inRoom: EntryRecord = {
        principalRef: entry.principalRef,
        kind: entry.kind,
        roomType: entry.roomType,
        state: 'in_room',
        joinedAt: entry.joinedAt,
        queueExpiresAt: entry.queueExpiresAt,
        expiresAt,
        roomId,
      }
      await writeEntry(inRoom, nowMs)
    }
    await rememberRoom(room)

    // 6) Telemetry + notifications (after the state is committed).
    const publicRoom = toPublicRoom(room)
    for (const member of views) {
      const entry = entries.get(member.principalRef)!
      await recordMatched(entry, nowMs)
      const event: MatchFoundEvent = {
        roomId,
        roomType: reservation.roomType,
        matchedAt: createdAt,
        members: publicRoom.members,
        self: member.view,
      }
      try {
        options.emitMatch(member.principalRef, event)
      } catch (error) {
        logger.warn('match:found delivery failed', {
          error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
        })
      }
    }
    return true
  }

  // ------------------------------------------------------------ the matcher

  interface QueueContext {
    readonly profiles: Map<string, MatchProfileInput | null>
    readonly blocked: Set<string>
    readonly recent: Map<string, Set<string>>
    readonly rng: Rng
  }

  async function isRecentPair(a: string, b: string, ctx: QueueContext): Promise<boolean> {
    for (const [ref, other] of [
      [a, b],
      [b, a],
    ] as const) {
      let set = ctx.recent.get(ref)
      if (!set) {
        set = new Set(await readRecent(ref))
        ctx.recent.set(ref, set)
      }
      if (set.has(other)) return true
    }
    return false
  }

  function pairBlocked(a: string, b: string, ctx: QueueContext): boolean {
    const ua = memberUserId(a)
    const ub = memberUserId(b)
    if (!ua || !ub) return false
    return ctx.blocked.has(matchmakingRepository.memberPairKey(ua, ub))
  }

  /**
   * Chooses `capacity - 1` partners for the anchor among `pool` (P12.03/P12.04):
   *  - candidates with no comparable field (score null) are always eligible
   *    and sampled at random;
   *  - candidates with a comparable score below MATCH_GOOD_SIMILARITY become
   *    eligible once the anchor has waited `widenAfterSeconds`;
   *  - non-recent partners are preferred while any remain; recent repeats are
   *    used only to fill remaining seats;
   *  - candidates are ranked by similarity (greedy: mean similarity to the
   *    already selected members) and ties are sampled uniformly with the RNG;
   *  - a blocked pair is never selected (every pair, Squad included).
   */
  async function selectPartners(
    roomType: RoomType,
    anchorRef: string,
    pool: readonly string[],
    anchorJoinedAt: number,
    nowMs: number,
    ctx: QueueContext,
  ): Promise<string[] | null> {
    const capacity = ROOM_CAPACITY[roomType]
    const needed = capacity - 1
    if (pool.length < needed) return null
    const widened = nowMs - anchorJoinedAt >= widenAfterSeconds * 1000
    const index = buildSimilarityIndex(ctx.profiles)
    const isEligibleScore = (score: number | null): boolean =>
      score === null || widened || score >= MATCH_GOOD_SIMILARITY

    const selected: string[] = [anchorRef]
    // Age-group separation (P22.02): while mixing is not approved, only
    // candidates from the anchor's own pool (minor / adult) are considered.
    const groupOf = (ref: string): string => ctx.profiles.get(ref)?.ageGroup ?? 'minor'
    const anchorGroup = groupOf(anchorRef)
    const remaining = pool.filter(
      (ref) =>
        ref !== anchorRef &&
        !pairBlocked(anchorRef, ref, ctx) &&
        (ageGroupMixingApproved || groupOf(ref) === anchorGroup),
    )

    while (selected.length < capacity) {
      const scored: Array<{ ref: string; score: number }> = []
      const unscored: string[] = []
      for (const ref of remaining) {
        if (selected.some((member) => pairBlocked(member, ref, ctx))) continue
        const score = index.meanTo(ref, selected)
        if (!isEligibleScore(score)) continue
        if (score === null) unscored.push(ref)
        else scored.push({ ref, score })
      }
      if (scored.length === 0 && unscored.length === 0) return null
      let candidates: string[] = [...scored.map((item) => item.ref), ...unscored]
      // Avoid recent repeats while alternatives exist.
      const nonRecent: string[] = []
      for (const ref of candidates) {
        if (!(await isRecentPair(anchorRef, ref, ctx))) nonRecent.push(ref)
      }
      if (nonRecent.length > 0) candidates = nonRecent

      let tier: string[]
      const scoredCandidates = scored.filter((item) => candidates.includes(item.ref))
      if (scoredCandidates.length > 0) {
        const best = Math.max(...scoredCandidates.map((item) => item.score))
        tier = scoredCandidates.filter((item) => item.score === best).map((item) => item.ref)
      } else {
        // Only unscored (missing inputs) candidates: sample fairly.
        tier = candidates
      }
      const chosen = sampleOne(shuffled(tier, ctx.rng), ctx.rng)
      if (chosen === undefined) return null
      selected.push(chosen)
      remaining.splice(remaining.indexOf(chosen), 1)
    }
    return selected.slice(1)
  }

  /** One bounded matching pass over a single room-type queue. Caller holds the lock. */
  async function matchRoomTypeLocked(
    roomType: RoomType,
    nowMs: number,
    online: ReadonlySet<string>,
  ): Promise<string[]> {
    const capacity = ROOM_CAPACITY[roomType]
    // Clean the list and drop expired / absent / ineligible entries.
    const rawList = await readQueueList(roomType)
    const entries: EntryRecord[] = []
    const dropped = new Set<string>()
    for (const ref of rawList) {
      const entry = await readEntry(ref)
      if (!entry || entry.state !== 'queued' || entry.roomType !== roomType) {
        dropped.add(ref)
        continue
      }
      if (entry.expiresAt <= nowMs) {
        await liveState.del(liveKeys.queueEntry(ref))
        await recordAbandoned(entry, nowMs)
        dropped.add(ref)
        continue
      }
      if (!online.has(ref)) {
        // Stale socket: no lease left for this principal.
        await liveState.del(liveKeys.queueEntry(ref))
        await recordAbandoned(entry, nowMs)
        dropped.add(ref)
        continue
      }
      entries.push(entry)
    }
    if (dropped.size > 0) {
      await writeQueueList(
        roomType,
        rawList.filter((ref) => !dropped.has(ref)),
      )
    }
    if (entries.length < capacity) return []

    // Profiles, blocks and eligibility for everyone waiting in this queue.
    const memberIds = entries
      .map((entry) => memberUserId(entry.principalRef))
      .filter((id): id is string => id !== null)
    const rows = await matchmakingRepository.loadMatchProfiles(prisma, memberIds, new Date(nowMs))
    const blocked = await matchmakingRepository.listBlockedPairs(prisma, memberIds)
    const profiles = new Map<string, MatchProfileInput | null>()
    const eligibleEntries: EntryRecord[] = []
    let pruned = false
    for (const entry of entries) {
      const userId = memberUserId(entry.principalRef)
      if (userId) {
        const row: MatchProfileRow | undefined = rows.get(userId)
        const eligible = !!row && row.status === 'ACTIVE' && row.discoverable && !row.sanctioned
        if (!eligible) {
          await liveState.del(liveKeys.queueEntry(entry.principalRef))
          await removeFromQueueList(roomType, entry.principalRef)
          await recordAbandoned(entry, nowMs)
          pruned = true
          continue
        }
        profiles.set(entry.principalRef, {
          interests: row.interests,
          hobbies: row.hobbies,
          ageGroup: row.ageGroup,
        })
      } else {
        const guestId = guestIdOf(entry.principalRef)
        if (!guestId || !(await guestSessionLive(guestId))) {
          await liveState.del(liveKeys.queueEntry(entry.principalRef))
          await removeFromQueueList(roomType, entry.principalRef)
          await recordAbandoned(entry, nowMs)
          pruned = true
          continue
        }
        // Guests have no comparable interests (score null, sampled fairly)
        // and sit in the adult pool (see GUEST_AGE_GROUP).
        profiles.set(entry.principalRef, {
          interests: [],
          hobbies: [],
          ageGroup: GUEST_AGE_GROUP,
        })
      }
      eligibleEntries.push(entry)
    }
    void pruned
    if (eligibleEntries.length < capacity) return []

    const ctx: QueueContext = { profiles, blocked, recent: new Map(), rng }
    const reservations: string[] = []
    let queue = [...eligibleEntries].sort((a, b) => a.joinedAt - b.joinedAt)
    let attempts = 0
    let index = 0
    while (attempts < MATCH_ATTEMPTS_PER_CYCLE && queue.length >= capacity) {
      if (index >= queue.length) index = 0
      const anchor = queue[index]!
      attempts += 1
      const pool = queue
        .filter((entry) => entry.principalRef !== anchor.principalRef)
        .slice(0, MATCH_SCAN_LIMIT)
        .map((entry) => entry.principalRef)
      const partners = await selectPartners(
        roomType,
        anchor.principalRef,
        pool,
        anchor.joinedAt,
        nowMs,
        ctx,
      )
      if (!partners) {
        index += 1
        continue
      }
      const reservationId = await reserveLocked(roomType, anchor.principalRef, partners, nowMs)
      reservations.push(reservationId)
      const chosen = new Set([anchor.principalRef, ...partners])
      queue = queue.filter((entry) => !chosen.has(entry.principalRef))
      index = 0
    }
    return reservations
  }

  // ------------------------------------------------------- sweep / recovery

  /** Releases expired or malformed reservations. Caller holds the lock. */
  async function sweepReservationsLocked(nowMs: number): Promise<void> {
    const keys = await liveState.scan(RESERVATION_KEY_PREFIX)
    for (const key of keys) {
      const raw = await liveState.get(key)
      if (raw === null) continue
      const reservation = parseReservation(raw)
      if (!reservation) {
        // Malformed reservation key: entries pointing at it are repaired by entry recovery.
        if ((await liveState.get(key)) === raw) await liveState.del(key)
        continue
      }
      if (reservation.expiresAt <= nowMs) {
        await releaseReservationLocked(reservation.id, nowMs)
      }
    }
  }

  /**
   * Crash / disconnect recovery over every per-principal entry. Caller holds
   * the lock.
   *  - queued: removed when expired or no presence lease remains; otherwise
   *    ensured to be present in its room-type queue list;
   *  - reserved: released when the reservation is gone, expired, or the
   *    principal no longer has presence;
   *  - in_room: entry dropped when its room is gone or expired (rooms survive
   *    a disconnect for reconnection until their TTL).
   */
  async function recoverEntriesLocked(nowMs: number, online: ReadonlySet<string>): Promise<void> {
    const keys = await liveState.scan(QUEUE_ENTRY_KEY_PREFIX)
    if (keys.length === 0) return
    // Snapshot of every queue list so recovery only writes on change.
    const lists = new Map<RoomType, string[]>()
    for (const roomType of ROOM_TYPES) lists.set(roomType, await readQueueList(roomType))
    const listsDirty = new Set<RoomType>()
    for (const key of keys) {
      const raw = await liveState.get(key)
      if (raw === null) continue
      const entry = parseEntry(raw)
      if (!entry) {
        if ((await liveState.get(key)) === raw) await liveState.del(key)
        continue
      }
      const ref = entry.principalRef
      if (entry.state === 'queued') {
        const list = lists.get(entry.roomType)!
        if (entry.expiresAt <= nowMs || !online.has(ref)) {
          await liveState.del(liveKeys.queueEntry(ref))
          const next = list.filter((item) => item !== ref)
          lists.set(entry.roomType, next)
          listsDirty.add(entry.roomType)
          await recordAbandoned(entry, nowMs)
          continue
        }
        if (!list.includes(ref)) {
          // Crash between writing the entry and the list: re-insert by joinedAt.
          const next = [...list]
          let index = next.length
          for (let i = 0; i < next.length; i += 1) {
            const other = await readEntry(next[i]!)
            if (other && other.joinedAt > entry.joinedAt) {
              index = i
              break
            }
          }
          next.splice(index, 0, ref)
          lists.set(entry.roomType, next)
          listsDirty.add(entry.roomType)
        }
        continue
      }
      if (entry.state === 'reserved') {
        const reservation = entry.reservationId ? await readReservation(entry.reservationId) : null
        const holdsSeat =
          !!reservation &&
          reservation.expiresAt > nowMs &&
          entry.reservationId === reservation.id &&
          reservation.members.includes(ref)
        if (!holdsSeat) {
          // Orphaned reservation pointer: requeue (or go idle when expired).
          if (entry.reservationId) await liveState.del(liveKeys.reservation(entry.reservationId))
          if (entry.private) {
            // A friend-room seat never returns to the public queue (Phase 16).
            await liveState.del(liveKeys.queueEntry(ref))
          } else if (entry.queueExpiresAt > nowMs && online.has(ref)) {
            const requeued: EntryRecord = {
              principalRef: entry.principalRef,
              kind: entry.kind,
              roomType: entry.roomType,
              state: 'queued',
              joinedAt: entry.joinedAt,
              queueExpiresAt: entry.queueExpiresAt,
              expiresAt: entry.queueExpiresAt,
              ...(entry.nickname ? { nickname: entry.nickname } : {}),
            }
            await writeEntry(requeued, nowMs)
            const list = (lists.get(requeued.roomType) ?? []).filter((item) => item !== ref)
            list.push(ref)
            lists.set(requeued.roomType, list)
            listsDirty.add(requeued.roomType)
          } else {
            await liveState.del(liveKeys.queueEntry(ref))
            await recordAbandoned(entry, nowMs)
          }
        }
        continue
      }
      // in_room: keep while the room exists; drop the dangling entry otherwise.
      const room = entry.roomId ? await readRoom(entry.roomId) : null
      if (!room || room.expiresAt <= nowMs || !room.members.some((m) => m.principalRef === ref)) {
        await liveState.del(liveKeys.queueEntry(ref))
      }
    }
    for (const roomType of listsDirty) {
      const list = lists.get(roomType) ?? []
      // Drop refs whose entry vanished so the list never keeps ghosts.
      const live: string[] = []
      for (const ref of list) {
        const entry = await readEntry(ref)
        if (entry && entry.state === 'queued' && entry.roomType === roomType) live.push(ref)
      }
      await writeQueueList(roomType, live)
    }
  }

  const roomIdByKey = (key: string): string | null => {
    if (!key.startsWith(ROOM_KEY_PREFIX)) return null
    const rest = key.slice(ROOM_KEY_PREFIX.length)
    if (rest.length === 0 || rest.includes(':')) return null
    try {
      return decodeURIComponent(rest)
    } catch {
      return null
    }
  }

  /**
   * Reconnect timeout (Phase 14, P14.05). Caller holds the lock.
   *
   * A disconnected member keeps their seat during the presence grace and for
   * `reconnectGraceMs` after their last lease expired, so a refresh or a short
   * network drop resumes the SAME room and the SAME chat buffer. Past that
   * grace the room ends with reason `timeout`: every member's entry is
   * cleared, the room keys and chat buffer are deleted, and `onRoomEnded`
   * tells the socket layer to notify the peers and offer a fresh search.
   * Nobody is silently replaced by a new player.
   */
  async function expireDisconnectedRoomsLocked(
    nowMs: number,
    online: ReadonlySet<string>,
  ): Promise<void> {
    const graceMs = options.reconnectGraceMs ?? 60_000
    const keys = await liveState.scan(ROOM_KEY_PREFIX)
    for (const key of keys) {
      const roomId = roomIdByKey(key)
      if (!roomId) continue
      const room = await readRoom(roomId)
      if (!room) continue
      let absent: Record<string, number> = {}
      const rawAbsent = await liveState.get(liveKeys.roomAbsent(roomId))
      if (rawAbsent) {
        try {
          const parsed = JSON.parse(rawAbsent) as Record<string, unknown>
          for (const [ref, since] of Object.entries(parsed)) {
            if (typeof since === 'number' && Number.isFinite(since)) absent[ref] = since
          }
        } catch {
          absent = {}
        }
      }
      let changed = false
      let timedOut = false
      const next: Record<string, number> = { ...absent }
      const memberRefs = new Set(room.members.map((member) => member.principalRef))
      for (const ref of Object.keys(next)) {
        if (!memberRefs.has(ref)) {
          delete next[ref]
          changed = true
        }
      }
      for (const member of room.members) {
        const ref = member.principalRef
        if (online.has(ref)) {
          if (ref in next) {
            delete next[ref]
            changed = true
          }
          continue
        }
        const since = next[ref]
        if (since === undefined) {
          next[ref] = nowMs
          changed = true
        } else if (nowMs - since >= graceMs) {
          timedOut = true
        }
      }
      if (timedOut) {
        // Phase 15 (P15.02): members of a timed-out room keep the short-lived
        // recent-room reporting reference (identity only, never the transcript).
        await rememberRecentRoom(
          room,
          room.members.map((member) => member.principalRef),
          nowMs,
        )
        for (const member of room.members) {
          const entry = await readEntry(member.principalRef)
          if (entry && entry.roomId === roomId) {
            await liveState.del(liveKeys.queueEntry(member.principalRef))
          }
        }
        await liveState.del(
          liveKeys.room(roomId),
          liveKeys.roomMembers(roomId),
          liveKeys.roomChat(roomId),
          liveKeys.roomAbsent(roomId),
        )
        try {
          options.onRoomEnded?.({
            roomId,
            reason: 'timeout',
            peers: room.members.map((member) => member.view),
          })
        } catch (error) {
          logger.warn('room timeout notice failed', {
            error:
              error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
          })
        }
        continue
      }
      if (changed) {
        if (Object.keys(next).length === 0) await liveState.del(liveKeys.roomAbsent(roomId))
        else
          await liveState.set(
            liveKeys.roomAbsent(roomId),
            JSON.stringify(next),
            LIVE_TTL_SECONDS.roomAbsent,
          )
      }
    }
  }

  /**
   * Game-forfeit hook (Phase 14, P14.05; consumed by the Phase 17 games).
   * A forfeit ends the room exactly like a confirmed departure, so the other
   * players are told the room closed and can search again instead of sitting
   * in a dead room; nobody is silently replaced. Match history was already
   * recorded once when the room committed (`rememberRoom`), so a forfeit never
   * duplicates it.
   */
  const forfeitRoom = leaveRoom

  // ----------------------------------------------------------- public API

  async function join(principal: MatchPrincipal, roomType: RoomType): Promise<JoinOutcome> {
    return withLock(async () => {
      const nowMs = now().getTime()
      const ref = principalRefOf(principal)
      const existing = await readEntry(ref)
      if (existing && existing.expiresAt > nowMs) {
        if (existing.state === 'queued' && existing.roomType === roomType) {
          return { ok: true as const, snapshot: await snapshotLocked(principal, nowMs) }
        }
        return { ok: false as const, code: 'QUEUE_CONFLICT' as const }
      }
      if (existing) await liveState.del(liveKeys.queueEntry(ref))
      if (!(await principalEligible(ref, nowMs))) {
        return { ok: false as const, code: 'INELIGIBLE' as const }
      }
      const entry: EntryRecord = {
        principalRef: ref,
        kind: principal.kind,
        roomType,
        state: 'queued',
        joinedAt: nowMs,
        queueExpiresAt: nowMs + QUEUE_TTL_MS,
        expiresAt: nowMs + QUEUE_TTL_MS,
        ...(principal.kind === 'guest' ? { nickname: principal.nickname } : {}),
      }
      await writeEntry(entry, nowMs)
      // Fast path: the new entry is the newest, so it goes to the end.
      const list = (await readQueueList(roomType)).filter((item) => item !== ref)
      list.push(ref)
      await writeQueueList(roomType, list)
      await analytics('matchmaking_joined', roomType, 1)
      // Phase 16: joining the public queue gives up any pending friend-room
      // invitation this member sent or had already accepted.
      if (options.onPublicJoin) {
        try {
          await options.onPublicJoin(principal)
        } catch (error) {
          logger.warn('public join hook failed', {
            error:
              error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
          })
        }
      }
      return { ok: true as const, snapshot: await snapshotLocked(principal, nowMs) }
    })
  }

  /**
   * Friend-room commit (Phase 16, P16.04/P16.05). Forms a private room for an
   * exact set of consenting members (2 for Duo, 4 for Squad) under the same
   * matchmaking lock and with the same durable eligibility, block and penalty
   * rules as the public queue:
   *  - nobody may hold any unexpired queue entry, reservation or room;
   *  - every member must be active, discoverable, not sanctioned, not
   *    penalized, and no pair among them may be blocked either way;
   *  - seats are reserved as `private` entries and committed atomically, so a
   *    partially-formed room can never exist. Nobody is ever added who did
   *    not accept (the caller only passes members whose seats were accepted).
   * The public matcher never sees these members: their entries are never in a
   * queue list, so public and private membership can never overlap.
   */
  async function createPrivateRoom(
    roomType: RoomType,
    principals: readonly MatchPrincipal[],
  ): Promise<PrivateRoomOutcome> {
    const capacity = ROOM_CAPACITY[roomType]
    if (principals.length !== capacity || new Set(principals.map(principalRefOf)).size !== capacity)
      return { ok: false, code: 'INELIGIBLE' }
    if (principals.some((principal) => principal.kind !== 'member'))
      return { ok: false, code: 'INELIGIBLE' }
    const memberIds = principals.map((principal) =>
      principal.kind === 'member' ? principal.userId : '',
    )
    const refs = principals.map(principalRefOf)

    const outcome = await withLock<PrivateRoomOutcome>(async () => {
      const nowMs = now().getTime()

      // 1) Everyone must be free: no unexpired queue entry, reservation or room.
      for (const ref of refs) {
        const entry = await readEntry(ref)
        if (!entry) continue
        if (entry.expiresAt > nowMs) return { ok: false, code: 'QUEUE_CONFLICT' }
        // Stale leftovers are cleared the same way a fresh public join would.
        if (entry.state === 'queued') await removeFromQueueList(entry.roomType, ref)
        await liveState.del(liveKeys.queueEntry(ref))
      }

      // 2) Same durable eligibility as public matchmaking + moderation penalty.
      const rows = await matchmakingRepository.loadMatchProfiles(prisma, memberIds, new Date(nowMs))
      for (const userId of memberIds) {
        const row = rows.get(userId)
        if (!row || row.status !== 'ACTIVE' || !row.discoverable || row.sanctioned)
          return { ok: false, code: 'INELIGIBLE' }
        if (options.memberPenalized) {
          try {
            if (await options.memberPenalized(userId)) return { ok: false, code: 'INELIGIBLE' }
          } catch {
            // Fail closed: an unavailable moderation store never admits a room.
            return { ok: false, code: 'INELIGIBLE' }
          }
        }
      }

      // 2b) Age-group separation (P22.02): a friend room never mixes minors
      //     and adults unless the owner has approved mixing.
      if (!ageGroupMixingApproved) {
        const groups = new Set(memberIds.map((id) => rows.get(id)?.ageGroup ?? 'minor'))
        if (groups.size > 1) return { ok: false, code: 'INELIGIBLE' }
      }

      // 3) No block between any pair (either direction).
      const blocked = await matchmakingRepository.listBlockedPairs(prisma, memberIds)
      if (blocked.size > 0) return { ok: false, code: 'INELIGIBLE' }

      // 4) Reserve every seat atomically as a private entry (never in a queue list).
      const id = randomUUID()
      const expiresAt = nowMs + reservationTtlMs
      const reservation: ReservationRecord = {
        id,
        roomType,
        anchorRef: refs[0]!,
        members: refs,
        createdAt: nowMs,
        expiresAt,
      }
      await liveState.set(
        liveKeys.reservation(id),
        JSON.stringify(reservation),
        Math.max(1, Math.ceil(reservationTtlMs / 1000)),
      )
      for (const ref of refs) {
        const reserved: EntryRecord = {
          principalRef: ref,
          kind: 'member',
          roomType,
          state: 'reserved',
          joinedAt: nowMs,
          queueExpiresAt: expiresAt,
          expiresAt,
          reservationId: id,
          private: true,
        }
        await writeEntry(reserved, nowMs)
      }

      // 5) Commit: creates the room, emits `match:found` to every member room.
      const committed = await commitReservationLocked(id, nowMs, { requirePresence: false })
      if (!committed) return { ok: false, code: 'ROOM_UNAVAILABLE' }
      const settled = await readEntry(refs[0]!)
      const room = settled?.roomId ? await readRoom(settled.roomId) : null
      if (!room) return { ok: false, code: 'ROOM_UNAVAILABLE' }
      return { ok: true, room: toPublicRoom(room) }
    })
    return outcome
  }

  async function cancel(principal: MatchPrincipal): Promise<MatchmakingSnapshot> {
    return withLock(async () => {
      const nowMs = now().getTime()
      const ref = principalRefOf(principal)
      const entry = await readEntry(ref)
      if (!entry) return idleSnapshot(nowMs)
      if (entry.state === 'queued') {
        await removeFromQueueList(entry.roomType, ref)
        await liveState.del(liveKeys.queueEntry(ref))
        if (entry.expiresAt > nowMs) await recordAbandoned(entry, nowMs)
        return idleSnapshot(nowMs)
      }
      if (entry.state === 'reserved') {
        if (entry.reservationId) {
          await releaseReservationLocked(entry.reservationId, nowMs, ref)
        } else {
          await liveState.del(liveKeys.queueEntry(ref))
        }
        return idleSnapshot(nowMs)
      }
      await leaveRoomLocked(ref, nowMs)
      return idleSnapshot(nowMs)
    })
  }

  async function snapshot(principal: MatchPrincipal): Promise<MatchmakingSnapshot> {
    return withLock(() => snapshotLocked(principal, now().getTime()))
  }

  /**
   * Evicts a principal whose session/guest identity was revoked or who was
   * penalized: leaves any queue, releases seats it was holding, and leaves any
   * room (dissolving it when fewer than two members remain). Never throws.
   * Reports the dissolved room (if any) so the caller can tell the peers.
   */
  async function release(principalRef: string): Promise<LeftRoomResult> {
    return withLock(async () => {
      const nowMs = now().getTime()
      const entry = await readEntry(principalRef)
      if (!entry) return { roomId: null, dissolved: null }
      if (entry.state === 'queued') {
        await removeFromQueueList(entry.roomType, principalRef)
        await liveState.del(liveKeys.queueEntry(principalRef))
        return { roomId: null, dissolved: null }
      }
      if (entry.state === 'reserved') {
        if (entry.reservationId)
          await releaseReservationLocked(entry.reservationId, nowMs, principalRef)
        else await liveState.del(liveKeys.queueEntry(principalRef))
        return { roomId: null, dissolved: null }
      }
      const dissolved = await leaveRoomLocked(principalRef, nowMs)
      return { roomId: dissolved?.roomId ?? entry.roomId ?? null, dissolved }
    })
  }

  /**
   * Explicit room leave (Phase 14, P14.05 leave policy): a confirmed departure
   * ENDS the room for everyone instead of leaving the remaining people in a
   * half-empty room. Every member's entry is cleared, the room keys and the
   * temporary chat buffer are deleted, and the remaining members are returned
   * so the transport can tell them `room:ended` and offer a fresh search.
   * Nobody is silently replaced. Calling it when the caller is not in a room
   * is an honest no-op (`roomId: null, dissolved: null`).
   */
  async function leaveRoom(principal: MatchPrincipal): Promise<LeftRoomResult> {
    return withLock(async () => {
      const nowMs = now().getTime()
      const ref = principalRefOf(principal)
      const entry = await readEntry(ref)
      const roomId = entry?.roomId ?? null
      if (!entry || entry.state !== 'in_room' || !roomId) {
        if (entry && entry.state === 'queued') {
          await removeFromQueueList(entry.roomType, ref)
          await liveState.del(liveKeys.queueEntry(ref))
        } else if (entry && entry.state === 'reserved') {
          if (entry.reservationId) await releaseReservationLocked(entry.reservationId, nowMs, ref)
          else await liveState.del(liveKeys.queueEntry(ref))
        } else if (entry) {
          await liveState.del(liveKeys.queueEntry(ref))
        }
        return { roomId, dissolved: null }
      }
      const room = await readRoom(roomId)
      await liveState.del(liveKeys.queueEntry(ref))
      if (!room) return { roomId, dissolved: null }
      // Phase 15 (P15.02): every member keeps a 15-minute reporting reference
      // to this room after it closes (identity only, never the transcript).
      await rememberRecentRoom(
        room,
        room.members.map((member) => member.principalRef),
        nowMs,
      )
      const remaining = room.members.filter((member) => member.principalRef !== ref)
      // End the room for everyone: clear every remaining member's live entry,
      // then the room metadata, membership and chat buffer in one step.
      for (const member of remaining) {
        const other = await readEntry(member.principalRef)
        if (other && other.roomId === roomId) {
          await liveState.del(liveKeys.queueEntry(member.principalRef))
        }
      }
      await liveState.del(
        liveKeys.room(roomId),
        liveKeys.roomMembers(roomId),
        liveKeys.roomChat(roomId),
        liveKeys.roomAbsent(roomId),
      )
      return { roomId, dissolved: { roomId, peers: remaining.map((member) => member.view) } }
    })
  }

  async function commitReservation(reservationId: string): Promise<boolean> {
    return withLock(() => commitReservationLocked(reservationId, now().getTime()))
  }

  /**
   * One worker cycle: sweep expired reservations, repair entries after a crash
   * or disconnect, then run one bounded matching pass per room type and commit
   * every fresh reservation. Commits take the lock on their own so a cancel
   * or a competing worker can win the race cleanly.
   */
  async function runCycle(): Promise<{ matched: number; released: number }> {
    const pending: string[] = []
    await withLock(async () => {
      const nowMs = now().getTime()
      const online = await livePresenceRefs(nowMs)
      await sweepReservationsLocked(nowMs)
      await expireDisconnectedRoomsLocked(nowMs, online)
      await recoverEntriesLocked(nowMs, online)
      for (const roomType of ROOM_TYPES) {
        const ids = await matchRoomTypeLocked(roomType, nowMs, online)
        pending.push(...ids)
      }
    })
    if (pending.length > 0 && options.afterReserve) {
      await options.afterReserve([...pending])
    }
    let matched = 0
    for (const id of pending) {
      try {
        if (await commitReservation(id)) matched += 1
      } catch (error) {
        logger.warn('match commit failed', {
          error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
        })
      }
    }
    // `released` counts reservations that did not commit (race, expiry,
    // presence loss, sanction, block) and were handed back cleanly.
    return { matched, released: pending.length - matched }
  }

  function start(): void {
    if (timer) return
    timer = setInterval(() => {
      if (running) return
      running = true
      void runCycle()
        .catch((error: unknown) => {
          logger.warn('matchmaking cycle failed', {
            error:
              error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
          })
        })
        .finally(() => {
          running = false
        })
    }, tickMs)
    timer.unref()
  }

  async function stop(): Promise<void> {
    if (timer) clearInterval(timer)
    timer = null
  }

  return {
    tickMs,
    widenAfterSeconds,
    reservationTtlSeconds: reservationTtlMs / 1000,
    start,
    stop,
    join,
    cancel,
    snapshot,
    release,
    leaveRoom,
    forfeitRoom,
    commitReservation,
    createPrivateRoom,
    runCycle,
    livePresenceRefs,
    /** Test/diagnostics helper: the stored history of a member principal ref. */
    historyOf: readHistory,
  }
}

export type MatchmakingService = ReturnType<typeof createMatchmakingService>
