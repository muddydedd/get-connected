import { randomUUID } from 'node:crypto'
import type { Server as HttpServer } from 'node:http'
import { createAdapter } from '@socket.io/redis-adapter'
import { Redis } from 'ioredis'
import { Server } from 'socket.io'
import {
  ADMIN_COOKIE,
  API_PREFIX,
  PUBLIC_SOCKET_EVENTS,
  SOCKET_ERROR_MESSAGES,
  SOCKET_LIMITS,
  SOCKET_PATH,
  ROOM_TYPING_TTL_MS,
  DM_TYPING_TTL_MS,
  adminSubscribePayloadSchema,
  chatSendPayloadSchema,
  dmReadPayloadSchema,
  dmSendPayloadSchema,
  dmTypingPayloadSchema,
  gameActionPayloadSchema,
  gameCommandPayloadSchema,
  gameSyncPayloadSchema,
  moderationSyncPayloadSchema,
  presenceHeartbeatPayloadSchema,
  presenceSyncPayloadSchema,
  queueCancelPayloadSchema,
  queueJoinPayloadSchema,
  roomLeavePayloadSchema,
  roomResumePayloadSchema,
  roomSendPayloadSchema,
  roomSnapshotPayloadSchema,
  socketRequestIdSchema,
  typingEventPayloadSchema,
  type AdminSubscribePayload,
  type AdminSubscribeResult,
  type ChatMessageEvent,
  type ChatSendPayload,
  type ChatSendResult,
  type ClientToServerEvents,
  type DmReadPayload,
  type DmReadResult,
  type DmSendPayload,
  type DmSendResult,
  type DmTypingAck,
  type DmTypingPayload,
  type GameActionPayload,
  type GameCommandPayload,
  type GameSyncPayload,
  type GameView,
  type InterServerEvents,
  type MatchmakingSnapshot,
  type ModerationSyncPayload,
  type ModerationWarning,
  type PresenceHeartbeatData,
  type PresenceHeartbeatPayload,
  type PresenceSnapshot,
  type PresenceSyncPayload,
  type QueueCancelPayload,
  type QueueJoinPayload,
  type RoomEndedEvent,
  type RoomLeavePayload,
  type RoomLeaveResult,
  type RoomMember,
  type RoomMessageEvent,
  type RoomResume,
  type RoomResumePayload,
  type RoomSendPayload,
  type RoomSendResult,
  type RoomSnapshot,
  type RoomSnapshotPayload,
  type TypingAck,
  type TypingEventPayload,
  type TypingUpdateEvent,
  type ServerEnv,
  type ServerToClientEvents,
  type SessionRevokedReason,
  type SocketAck,
  type SocketData,
  type SocketDenied,
  type SocketErrorCode,
  type SocketPrincipal,
} from '@getconnected/contracts'
import { messagingRepository, type PrismaClient } from '@getconnected/db'
import { parseCookies } from './auth/cookies.js'
import type { AdminService } from './admin/service.js'
import { createMetricsTracker, type MetricsTracker } from './analytics/tracker.js'
import type { AuthService, Principal } from './auth/service.js'
import type { GameAdapterRegistry } from './games/adapter.js'
import { createDefaultGameAdapterRegistry } from './games/registry.js'
import {
  createGameService,
  viewRefOfMember,
  type GameMutationResult,
  type GameService,
  type GameViewSet,
} from './games/service.js'
import { createRoomChatService } from './chat/room-chat.js'
import { createInviteService, type InviteService } from './invites/service.js'
import { createMessagingService, type MessagingService } from './messaging/service.js'
import {
  emitToMember,
  registerMemberEmitter,
  registerPrivateRoomHost,
} from './realtime/member-bridge.js'
import { onBlockCreated } from './realtime/room-separation.js'
import type { LiveState } from './live-state.js'
import type { Logger } from './logger.js'
import {
  createMatchmakingService,
  principalRefOf,
  type MatchPrincipal,
  type MatchmakingService,
} from './matchmaking/service.js'
import {
  createModerationService,
  toModerationStatePayload,
  toWarningPayload,
  type ModerationPrincipal,
  type ModerationService,
  type ModerationStateRecord,
} from './moderation/service.js'
import {
  createPresenceService,
  type PresencePrincipal,
  type PresenceService,
} from './presence/service.js'
import { createRealtimeTelemetry, type RealtimeTelemetry } from './telemetry.js'

export type ApiSocketServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>

export interface SocketServerDependencies {
  env: ServerEnv
  logger: Logger
  auth: AuthService
  prisma: PrismaClient
  liveState: LiveState
  now?: () => Date
  telemetry?: RealtimeTelemetry
  presence?: PresenceService
  /** Shared matchmaking service (server.ts may hand in one; tests may override). */
  matchmaking?: MatchmakingService
  /** Shared moderation service (server.ts may hand in one; tests may override). */
  moderation?: ModerationService
  /** Shared messaging service (Phase 16; server.ts hands in the HTTP one). */
  messaging?: MessagingService
  /** Shared invite service (Phase 16; server.ts hands in the HTTP one). */
  invites?: InviteService
  /** Shared multiplayer game runtime (Phase 17; tests may override). */
  games?: GameService
  /** Server-side game adapters (Phase 17; defaults from env: test adapter only outside production). */
  gameAdapters?: GameAdapterRegistry
  /** Phase 20 owner administration service (validates the admin session for console sockets). */
  admin?: AdminService
  /** Phase 21 metrics tracker shared with the HTTP app (defaults to a process-local one). */
  metrics?: MetricsTracker
}

interface ConnectionMeta {
  readonly cookieHeader: string
  readonly sessionId?: string
  /**
   * Opaque browser reference for guest/anonymous moderation enforcement
   * (Phase 13, P13.05): derived from the handshake `gc_browser` cookie. A
   * socket that did not present a valid cookie has NO browser key (`null`),
   * so guest chat fails closed (`MODERATION_UNAVAILABLE`) instead of being
   * allowed under a throw-away key. (A browser that clears its cookie can
   * still present a fresh one to HTTP and receive a new key - enforcement is
   * never claimed to be foolproof against deliberate cookie clearing.)
   */
  readonly browserRef: string | null
  /** Phase 20: admin session id once this socket subscribed to console hints. */
  adminSessionId?: string | undefined
}

/** Server-owned room holding sockets that proved a live owner admin session. */
export const ADMIN_ROOM = 'admin:console'

/** Server-owned room holding the sockets of one member (never client-joinable). */
export function memberRoom(publicRef: string): string {
  return `member:${publicRef}`
}

/** Server-owned room holding the sockets of one ephemeral guest identity. */
export function guestRoom(guestId: string): string {
  return `guest:${guestId}`
}

/** Seat ref of a matchmaking principal: member public ref, or ephemeral guest id. */
function viewRefOfPrincipal(principal: MatchPrincipal): string {
  return principal.kind === 'member' ? principal.publicRef : principal.guestId
}

function asMatchPrincipal(summary: SocketPrincipal): MatchPrincipal | null {
  if (summary.kind === 'member') {
    return { kind: 'member', userId: summary.userId, publicRef: summary.publicRef }
  }
  if (summary.kind === 'guest') {
    return { kind: 'guest', guestId: summary.guestId, nickname: summary.nickname }
  }
  return null
}

function toSummary(principal: Principal): SocketPrincipal {
  if (principal.kind === 'member') {
    return {
      kind: 'member',
      userId: principal.userId,
      publicRef: principal.user.publicRef,
      role: principal.user.role,
    }
  }
  if (principal.kind === 'guest') {
    return { kind: 'guest', guestId: principal.guestId, nickname: principal.nickname }
  }
  return { kind: 'anonymous' }
}

function asPresencePrincipal(summary: SocketPrincipal): PresencePrincipal {
  if (summary.kind === 'member') {
    return {
      kind: 'member',
      userId: summary.userId,
      publicRef: summary.publicRef,
      role: summary.role,
    }
  }
  if (summary.kind === 'guest') {
    return { kind: 'guest', guestId: summary.guestId, nickname: summary.nickname }
  }
  return { kind: 'anonymous' }
}

function allowedOrigins(env: ServerEnv): Set<string> {
  const origins = new Set<string>()
  const add = (value: string | undefined) => {
    if (!value) return
    try {
      origins.add(new URL(value.trim()).origin)
    } catch {
      // ignore malformed entries: they never widen the allowlist
    }
  }
  add(env.WEB_ORIGIN)
  for (const part of (env.SOCKET_ALLOWED_ORIGINS ?? '').split(',')) add(part)
  return origins
}

function originAllowed(origin: string | undefined, allowed: ReadonlySet<string>): boolean {
  // Browser clients always send Origin. Non-browser clients (tests, internal
  // tools) send none and cannot be tricked by a foreign page.
  if (!origin) return true
  try {
    return allowed.has(new URL(origin).origin)
  } catch {
    return false
  }
}

function safeAckError(
  code: SocketErrorCode,
  requestId: string,
  retryable = false,
): SocketAck<never> {
  return {
    ok: false,
    error: { code, message: SOCKET_ERROR_MESSAGES[code], requestId, retryable },
  }
}

function retryableCode(code: SocketErrorCode): boolean {
  return code === 'RATE_LIMITED' || code === 'UNAVAILABLE' || code === 'INTERNAL_ERROR'
}

function ackError(code: SocketErrorCode, requestId: string): SocketAck<never> {
  return safeAckError(code, requestId, retryableCode(code))
}

function extractRequestId(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const candidate = (raw as { requestId?: unknown }).requestId
  const parsed = socketRequestIdSchema.safeParse(candidate)
  return parsed.success ? parsed.data : undefined
}

function sendAck<T>(
  ack: ((response: SocketAck<T>) => void) | undefined,
  response: SocketAck<T>,
): void {
  if (!ack) return
  try {
    ack(response)
  } catch {
    // a broken client callback must never affect the server
  }
}

/**
 * Socket.IO transport (Phase 01 skeleton, Phase 07 role guard, Phase 11
 * authenticated realtime infrastructure: P11.01-P11.04).
 *
 * Layers, in order:
 *  1. Origin allowlist + payload cap at the Engine.IO handshake/upgrade.
 *  2. Session resolution from the same HttpOnly cookies as HTTP; the principal
 *     always comes from the server session, never from client payloads.
 *  3. Packet gate: per-socket flood windows, then the Phase 07 role guard
 *     (guests/anonymous may only send PUBLIC_SOCKET_EVENTS).
 *  4. Strict Zod validation, request IDs, idempotency keys and safe ack
 *     envelopes for `presence:heartbeat` and `presence:sync`.
 *  5. Revalidation of the session on every presence action and on a timer;
 *     logout, password reset, suspension, expiry and ended guest identities
 *     terminate matching sockets immediately with `session:revoked`.
 *  6. Presence leases, aggregate site count and scoped friend statuses are
 *     published by the presence service; no client may join a room.
 */
export function attachSocketServer(
  httpServer: HttpServer,
  deps: SocketServerDependencies,
): ApiSocketServer {
  const { env, logger, auth, prisma, liveState } = deps
  const now = deps.now ?? (() => new Date())
  const telemetry =
    deps.telemetry ?? createRealtimeTelemetry({ liveState, now, onError: () => undefined })
  // Phase 21: accepted messages, match waits and member activity feed the
  // owner statistics. Writes run in the background and never block delivery.
  const metrics = deps.metrics ?? createMetricsTracker({ prisma, logger, now })
  const allowed = allowedOrigins(env)

  const io: ApiSocketServer = new Server(httpServer, {
    path: SOCKET_PATH,
    serveClient: false,
    // Engine-level payload cap: oversized frames close the connection.
    maxHttpBufferSize: SOCKET_LIMITS.maxPayloadBytes,
    connectTimeout: SOCKET_LIMITS.connectTimeoutMs,
    cors: { origin: [...allowed], credentials: true },
    allowRequest: (req, callback) => {
      if (originAllowed(req.headers.origin, allowed)) {
        callback(null, true)
        return
      }
      void telemetry.record('socket_rejected_origin')
      callback('ORIGIN_REJECTED', false)
    },
  })

  // Multi-process fanout: Socket.IO's Redis adapter relays room/namespace
  // broadcasts through Redis pub/sub. Transport affinity is still required
  // (sticky sessions or websocket-only) so the polling handshake and its
  // follow-up requests reach the same API process - see docs/CONTRACTS.md.
  if (env.REDIS_URL) {
    const pub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: false })
    const sub = pub.duplicate()
    pub.on('error', () => logger.warn('redis adapter connection error', { client: 'pub' }))
    sub.on('error', () => logger.warn('redis adapter connection error', { client: 'sub' }))
    io.adapter(createAdapter(pub, sub))
    const closeAdapter = () => {
      try {
        pub.disconnect()
        sub.disconnect()
      } catch {
        // already closed
      }
    }
    if (typeof io.engine.on === 'function') io.engine.on('close', closeAdapter)
    logger.info('socket redis adapter attached')
  }

  const presence: PresenceService =
    deps.presence ??
    createPresenceService({
      liveState,
      prisma,
      logger,
      now,
      leaseTtlSeconds: env.PRESENCE_LEASE_SECONDS,
      graceSeconds: env.PRESENCE_GRACE_SECONDS,
      emitSite: (payload) => {
        io.emit('presence:site', payload)
      },
      emitFriends: (publicRef, payload) => {
        io.to(memberRoom(publicRef)).emit('presence:friends', payload)
      },
      telemetry,
      // Phase 21: member presence (connect + heartbeat) marks the member
      // active; the tracker dedupes to one row per member per Dhaka hour.
      onMemberActive: ({ userId, at }) => metrics.memberActive(userId, at),
    })

  // Moderation (Phase 13): one server-side gate for every chat surface. The
  // matchmaking worker also consults it so penalized guests cannot be matched.
  const moderation: ModerationService =
    deps.moderation ??
    createModerationService({
      liveState,
      prisma,
      logger,
      now,
      penaltySeconds: env.MODERATION_PENALTY_SECONDS,
    })

  // Room chat (Phase 14): bounded, TTL-bound ring buffer per room for
  // current-member reconnection only (never a permanent stranger transcript).
  const roomChatService = createRoomChatService({ liveState, logger })

  interface TypingEntry {
    readonly ref: string
    readonly view: RoomMember
    readonly expiresAt: number
  }
  /** Ephemeral typing state per room: principalRef -> entry (never persisted). */
  const typingByRoom = new Map<string, Map<string, TypingEntry>>()
  const typingTimers = new Map<string, ReturnType<typeof setTimeout>>()

  function sameView(a: RoomMember, b: RoomMember): boolean {
    if (a.kind === 'member' && b.kind === 'member') return a.publicRef === b.publicRef
    if (a.kind === 'guest' && b.kind === 'guest') return a.guestId === b.guestId
    return false
  }

  function memberTarget(member: RoomMember): string {
    return member.kind === 'member' ? memberRoom(member.publicRef) : guestRoom(member.guestId)
  }

  /** Nicknames of peers currently typing in `roomId`, never the excluded view. */
  function activeTypers(roomId: string, exclude: RoomMember | null): string[] {
    const room = typingByRoom.get(roomId)
    if (!room) return []
    const nowMs = now().getTime()
    const names: string[] = []
    for (const [ref, entry] of room) {
      if (entry.expiresAt <= nowMs) {
        room.delete(ref)
        continue
      }
      if (exclude && sameView(entry.view, exclude)) continue
      if (!names.includes(entry.view.nickname)) names.push(entry.view.nickname)
    }
    if (room.size === 0) typingByRoom.delete(roomId)
    return names.slice(0, 8)
  }

  /** Sends each peer of `room` the typers it should see (itself excluded). */
  function emitTyping(room: RoomSnapshot, expiresAt: number): void {
    for (const member of room.members) {
      const payload: TypingUpdateEvent = {
        conversationRef: room.roomId,
        typers: activeTypers(room.roomId, member),
        expiresAt,
      }
      io.to(memberTarget(member)).emit('typing:update', payload)
    }
  }

  /** Marks one member typing (TTL-bounded) or stopped; returns the expiry. */
  function setTyping(room: RoomSnapshot, self: RoomMember, ref: string, typing: boolean): number {
    const nowMs = now().getTime()
    const timerKey = `${room.roomId}|${ref}`
    const existingTimer = typingTimers.get(timerKey)
    if (existingTimer) {
      clearTimeout(existingTimer)
      typingTimers.delete(timerKey)
    }
    const map = typingByRoom.get(room.roomId)
    if (!typing) {
      map?.delete(ref)
      if (map && map.size === 0) typingByRoom.delete(room.roomId)
      return nowMs
    }
    const target = map ?? new Map<string, TypingEntry>()
    if (!map) typingByRoom.set(room.roomId, target)
    const expiresAt = nowMs + ROOM_TYPING_TTL_MS
    target.set(ref, { ref, view: self, expiresAt })
    // Server-side expiry: even if the typist vanishes mid-word, peers get an
    // empty `typing:update` when the TTL passes instead of a stuck indicator.
    const timer = setTimeout(() => {
      typingTimers.delete(timerKey)
      const current = typingByRoom.get(room.roomId)
      const entry = current?.get(ref)
      if (current && entry && entry.expiresAt <= now().getTime()) {
        current.delete(ref)
        if (current.size === 0) typingByRoom.delete(room.roomId)
        emitTyping(room, now().getTime())
      }
    }, ROOM_TYPING_TTL_MS + 25)
    timer.unref?.()
    typingTimers.set(timerKey, timer)
    return expiresAt
  }

  /**
   * Drops every typing marker of one principal in a room (sent message, leave,
   * penalty). Returns whether there was a marker to drop so the caller can
   * announce the cleared state to peers.
   */
  function clearTypingFor(roomId: string, ref: string): boolean {
    const timerKey = `${roomId}|${ref}`
    const timer = typingTimers.get(timerKey)
    if (timer) {
      clearTimeout(timer)
      typingTimers.delete(timerKey)
    }
    const map = typingByRoom.get(roomId)
    const removed = map?.delete(ref) ?? false
    if (map && map.size === 0) typingByRoom.delete(roomId)
    return removed
  }

  /** Clears one principal's typing marker and, if it existed, tells the room. */
  function clearTypingAndNotify(room: RoomSnapshot, ref: string): void {
    if (clearTypingFor(room.roomId, ref)) emitTyping(room, now().getTime())
  }

  function clearTypingRoom(roomId: string): void {
    const map = typingByRoom.get(roomId)
    if (map) {
      for (const ref of map.keys()) {
        const timer = typingTimers.get(`${roomId}|${ref}`)
        if (timer) clearTimeout(timer)
        typingTimers.delete(`${roomId}|${ref}`)
      }
      typingByRoom.delete(roomId)
    }
  }

  /**
   * Appends an allowed message to the room buffer, assigns its sequence number
   * and delivers it to every CURRENT member's own server rooms (`message:created`
   * plus the Phase 13 `chat:message` event with the same allowed text).
   */
  async function deliverRoomMessage(
    room: RoomSnapshot,
    self: RoomMember,
    messageId: string,
    body: string,
    sentAt: string,
  ): Promise<RoomMessageEvent> {
    const stored = await roomChatService.append(room.roomId, {
      roomId: room.roomId,
      messageId,
      sender: self,
      body,
      sentAt,
    })
    // Phase 21: ONE accepted message for the owner counters, no matter how
    // many members or tabs receive the fan-out below. Rejected and replayed
    // messages never reach this function; the durable row is additionally
    // unique per (channel, room, message id).
    metrics.recordMessage({
      channel: room.roomType === 'squad' ? 'room_squad' : 'room_duo',
      subjectId: room.roomId,
      messageId,
    })
    const legacy: ChatMessageEvent = {
      roomId: room.roomId,
      messageId,
      sender: self,
      body,
      sentAt,
    }
    for (const member of room.members) {
      const target = memberTarget(member)
      io.to(target).emit('message:created', stored)
      io.to(target).emit('chat:message', legacy)
    }
    return stored
  }

  /** Tells the peers still in a dissolved room that it ended (Phase 14). */
  function emitRoomEnded(
    dissolved: { roomId: string; peers: RoomMember[] },
    reason: RoomEndedEvent['reason'],
    by: RoomMember | null,
  ): void {
    if (dissolved.peers.length === 0) return
    clearTypingRoom(dissolved.roomId)
    const event: RoomEndedEvent = {
      roomId: dissolved.roomId,
      reason,
      at: now().toISOString(),
      by,
    }
    for (const peer of dissolved.peers) io.to(memberTarget(peer)).emit('room:ended', event)
  }

  // Matchmaking (Phase 12): queue/reservation/room state lives in live state;
  // `match:found` goes only to the server-owned rooms of its participants.
  // Phase 16: direct messages, scoped notifications and friend-room invites.
  const messaging: MessagingService =
    deps.messaging ??
    createMessagingService({
      prisma,
      logger,
      now,
      onMessageAccepted: (input) =>
        metrics.recordMessage({
          channel: 'dm',
          subjectId: input.conversationId,
          messageId: input.messageId,
        }),
    })
  const invites: InviteService =
    deps.invites ?? createInviteService({ prisma, logger, now, messaging })

  // Phase 17: shared multiplayer game runtime. One authoritative record per
  // room; clients submit intentions only; server-initiated changes (invitation
  // expiry) are pushed to each seat's own sockets through `publish`.
  const gameAdapters = deps.gameAdapters ?? createDefaultGameAdapterRegistry(env)
  const games: GameService =
    deps.games ??
    createGameService({
      liveState,
      prisma,
      logger,
      now,
      adapters: gameAdapters,
      ...(env.GAME_INVITE_TTL_SECONDS !== undefined
        ? { inviteTtlSeconds: env.GAME_INVITE_TTL_SECONDS }
        : {}),
      publish: (views) => emitGameViews(views),
    })

  function logGameWarn(action: string, error: unknown): void {
    logger.warn(`game ${action} failed`, {
      error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
    })
  }

  /** Emits one personalized view to each recipient's own server rooms. */
  function emitGameViews(
    views: GameViewSet,
    recipients: readonly RoomMember[] = views.recipients,
  ): void {
    for (const member of recipients) {
      const target = memberTarget(member)
      io.to(target).emit('game:update', views.forMember(viewRefOfMember(member)))
    }
  }

  /**
   * Aborts the room's open/active game (no result, never settled) and tells the
   * remaining peers. Failures are logged and never block a room exit.
   */
  async function abortGameForRoom(
    roomId: string,
    reason: string,
    recipients: readonly RoomMember[],
  ): Promise<void> {
    try {
      const result = await games.abortRoom(roomId, reason)
      if (result.changed && result.views) emitGameViews(result.views, recipients)
    } catch (error) {
      logGameWarn('abort', error)
    }
  }

  // Bridge: HTTP routes/services push scoped events to a member's own sockets.
  registerMemberEmitter((memberPublicRef, event, payload) => {
    ;(io.to(memberRoom(memberPublicRef)).emit as (ev: string, ...args: unknown[]) => boolean)(
      event,
      payload,
    )
  })

  const matchmaking: MatchmakingService =
    deps.matchmaking ??
    createMatchmakingService({
      liveState,
      prisma,
      logger,
      now,
      widenAfterSeconds: env.MATCH_WIDEN_AFTER_SECONDS,
      tickMs: env.MATCH_TICK_MS,
      // Phase 22 (P22.02): minor and adult matching pools stay apart until
      // the owner explicitly approves mixing.
      ageGroupMixingApproved: env.AGE_GROUP_MIXING_APPROVED === 'true',
      reconnectGraceMs: env.ROOM_RECONNECT_GRACE_SECONDS * 1000,
      // Phase 16: friend rooms obey the same moderation penalty as the queue.
      memberPenalized: async (userId) => moderation.isPenalized({ kind: 'member', userId }),
      // Phase 16: joining the public queue gives up pending friend-room
      // invitations this member sent or had already accepted.
      onPublicJoin: async (principal) => {
        if (principal.kind === 'member') await invites.cancelForBusyMember(principal.userId)
      },
      // Reconnect timeout (P14.05): peers get `room:ended` with reason
      // `timeout`; typing markers are dropped; the buffer is already deleted.
      onRoomEnded: (event) => {
        emitRoomEnded(event, event.reason, null)
        void abortGameForRoom(event.roomId, event.reason, event.peers)
      },
      // Phase 21: one wait sample per finished queue (matched or abandoned).
      onWaitSample: (sample) => metrics.recordWaitSample(sample),
      emitMatch: (_principalRef, event) => {
        if (event.self.kind === 'member') {
          io.to(memberRoom(event.self.publicRef)).emit('match:found', event)
        } else {
          io.to(guestRoom(event.self.guestId)).emit('match:found', event)
        }
      },
      guestEligible: async (guestId) => {
        const browserRef = await auth.guestBrowserRef(guestId)
        // No browser key means the guest can never be moderated: fail closed.
        if (!browserRef) return false
        // isPenalized fails closed: an unavailable store blocks matching.
        return !(await moderation.isPenalized({ kind: 'browser', browserRef }))
      },
    })

  /**
   * Block separation (Phase 14, P14.05). `POST /api/blocks` announces the
   * committed block; when the two members are in the same live room it ends
   * immediately for everyone (`room:ended` with reason `blocked`), both
   * entries are cleared and the temporary chat buffer is deleted. Different
   * rooms are left alone: blocking someone elsewhere never ends your room.
   */
  async function separateAfterBlock(event: {
    blocker: { userId: string; publicRef: string }
    blocked: { userId: string; publicRef: string }
  }): Promise<void> {
    const blocker: MatchPrincipal = {
      kind: 'member',
      userId: event.blocker.userId,
      publicRef: event.blocker.publicRef,
    }
    const blocked: MatchPrincipal = {
      kind: 'member',
      userId: event.blocked.userId,
      publicRef: event.blocked.publicRef,
    }
    const [snapA, snapB] = await Promise.all([
      matchmaking.snapshot(blocker),
      matchmaking.snapshot(blocked),
    ])
    const room = snapA.room
    if (snapA.state !== 'in_room' || !room || snapB.room?.roomId !== room.roomId) return
    // Privacy (P10/P14.02): only the blocker is told that their own block ended
    // the room. Everyone else gets the neutral notice (`by: null`), so a block
    // is never revealed to the person who was blocked.
    const blockerSelf = snapA.self
    const blockerRef =
      blockerSelf !== null && blockerSelf.kind === 'member' ? blockerSelf.publicRef : null
    const own = room.members.filter(
      (member) => member.kind === 'member' && member.publicRef === blockerRef,
    )
    const others = room.members.filter(
      (member) => !(member.kind === 'member' && member.publicRef === blockerRef),
    )
    emitRoomEnded({ roomId: room.roomId, peers: [...own] }, 'blocked', blockerSelf)
    emitRoomEnded({ roomId: room.roomId, peers: [...others] }, 'blocked', null)
    await abortGameForRoom(room.roomId, 'blocked', room.members)
    await matchmaking.release(principalRefOf(blocker))
    await matchmaking.release(principalRefOf(blocked))
  }

  const unsubscribeBlockSeparation = onBlockCreated((event) => {
    void separateAfterBlock(event).catch((error: unknown) => {
      logger.warn('block separation failed', {
        error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
      })
    })
  })

  // Phase 16: friend-room invitations form their room through the matchmaking
  // service that owns live state, so private rooms obey exactly the same
  // eligibility, block, penalty, capacity and "no other queue/room" rules.
  registerPrivateRoomHost(async (roomType, members) => {
    const outcome = await matchmaking.createPrivateRoom(
      roomType,
      members.map((member) => ({
        kind: 'member' as const,
        userId: member.userId,
        publicRef: member.publicRef,
      })),
    )
    return outcome.ok
      ? { ok: true, roomId: outcome.room.roomId }
      : { ok: false, code: outcome.code }
  })

  const connectionMeta = new Map<string, ConnectionMeta>()
  const revalidateMs = Math.max(
    500,
    Math.min(30_000, Math.floor((presence.leaseTtlSeconds * 1000) / 2)),
  )

  // ---------------------------------------------------------------- handshake

  io.use((socket, next) => {
    const origin = socket.handshake.headers.origin
    if (!originAllowed(origin, allowed)) {
      void telemetry.record('socket_rejected_origin')
      next(new Error('ORIGIN_REJECTED'))
      return
    }
    const cookieHeader = socket.handshake.headers.cookie ?? ''
    const handshakeCookies = parseCookies(cookieHeader)
    // gc_browser -> stable HMAC browser ref. `browser()` mints a fresh token
    // when no valid cookie was presented, but a socket cannot set cookies, so
    // an absent/invalid cookie means NO key (null) rather than a throw-away
    // one that would let a cleared browser bypass guest enforcement.
    const resolvedBrowser = auth.browser(handshakeCookies)
    const browserRef = resolvedBrowser.cookie === null ? resolvedBrowser.browserRef : null
    auth
      .resolve(handshakeCookies, { rotate: false })
      .then(async ({ principal }) => {
        const summary = toSummary(principal)
        socket.data.principal = summary
        // Phase 20: a console socket may also carry the separate gc_admin
        // cookie. Its admin session id is remembered so console hints can be
        // revoked/purged when the owner signs out or the owner changes.
        let adminSessionId: string | undefined
        if (deps.admin && handshakeCookies[ADMIN_COOKIE]) {
          try {
            const resolvedAdmin = await deps.admin.resolveFromHeader(cookieHeader)
            if (resolvedAdmin) adminSessionId = resolvedAdmin.sessionId
          } catch {
            adminSessionId = undefined
          }
        }
        connectionMeta.set(socket.id, {
          cookieHeader,
          browserRef,
          ...(principal.kind === 'member' ? { sessionId: principal.sessionId } : {}),
          ...(adminSessionId ? { adminSessionId } : {}),
        })
        next()
      })
      .catch(() => next(new Error('SESSION_UNRESOLVED')))
  })

  io.on('connection', (socket) => {
    const principal: SocketPrincipal = socket.data.principal ?? { kind: 'anonymous' }
    logger.debug('socket connected', { socketId: socket.id, role: principal.kind })

    // Per-socket flood windows. Reconnecting resets the window, which is fine:
    // the handshake already re-authenticates the caller.
    const windows = new Map<string, number[]>()
    const windowMs = SOCKET_LIMITS.windowSeconds * 1000
    function take(bucket: string, limit: number): boolean {
      const nowMs = Date.now()
      const cutoff = nowMs - windowMs
      const recent = (windows.get(bucket) ?? []).filter((stamp) => stamp > cutoff)
      if (recent.length >= limit) {
        windows.set(bucket, recent)
        return false
      }
      recent.push(nowMs)
      windows.set(bucket, recent)
      return true
    }

    // 1) Flood gate (runs before the role guard so a flood from any role is cut).
    socket.use((packet, next) => {
      const event = String(packet[0] ?? '')
      const last = packet[packet.length - 1]
      const ack =
        typeof last === 'function' ? (last as (response: SocketAck<never>) => void) : undefined
      let allowedEvent = take('all', SOCKET_LIMITS.eventsPerWindow)
      if (allowedEvent && event === 'presence:heartbeat') {
        allowedEvent = take('presence:heartbeat', SOCKET_LIMITS.heartbeatsPerWindow)
      }
      if (allowedEvent && event === 'presence:sync') {
        allowedEvent = take('presence:sync', SOCKET_LIMITS.syncsPerWindow)
      }
      if (event === 'queue:join' || event === 'queue:cancel' || event === 'room:snapshot') {
        allowedEvent = allowedEvent && take('queue', SOCKET_LIMITS.queueEventsPerWindow)
      }
      if (event === 'chat:send' || event === 'room:send') {
        allowedEvent = allowedEvent && take('chat', SOCKET_LIMITS.chatEventsPerWindow)
      }
      if (event === 'moderation:sync') {
        allowedEvent = allowedEvent && take('moderation', SOCKET_LIMITS.moderationEventsPerWindow)
      }
      if (event === 'room:resume' || event === 'room:leave') {
        allowedEvent = allowedEvent && take('room', SOCKET_LIMITS.roomEventsPerWindow)
      }
      if (event === 'typing:start' || event === 'typing:stop') {
        allowedEvent = allowedEvent && take('typing', SOCKET_LIMITS.typingEventsPerWindow)
      }
      // Phase 16: direct messages share the chat budget; read receipts and
      // DM typing reuse the room / typing budgets.
      if (event === 'dm:send') {
        allowedEvent = allowedEvent && take('chat', SOCKET_LIMITS.chatEventsPerWindow)
      }
      if (event === 'dm:read') {
        allowedEvent = allowedEvent && take('room', SOCKET_LIMITS.roomEventsPerWindow)
      }
      if (event === 'dm:typing') {
        allowedEvent = allowedEvent && take('typing', SOCKET_LIMITS.typingEventsPerWindow)
      }
      // Phase 17: game commands, player intentions and syncs share one budget.
      if (event === 'game:command' || event === 'game:action' || event === 'game:sync') {
        allowedEvent = allowedEvent && take('game', SOCKET_LIMITS.gameEventsPerWindow)
      }
      // Phase 20: owner-console hint subscriptions are low-frequency.
      if (event === 'admin:subscribe') {
        allowedEvent = allowedEvent && take('admin', 12)
      }
      if (allowedEvent) {
        next()
        return
      }
      void telemetry.record('socket_rate_limited')
      const requestId = extractRequestId(packet[1]) ?? randomUUID()
      sendAck(ack, ackError('RATE_LIMITED', requestId))
      next(new Error('RATE_LIMITED'))
    })

    // 2) Phase 07 role gate: the principal is read live from socket.data so a
    //    revalidated identity is always the one that is checked.
    socket.use((packet, next) => {
      const event = String(packet[0] ?? '')
      const current = socket.data.principal ?? { kind: 'anonymous' }
      // Phase 20: dmin:subscribe passes for any member principal; the
      // handler itself demands a live gc_admin session (never a member role).
      if (
        PUBLIC_SOCKET_EVENTS.includes(event) ||
        current.kind === 'member' ||
        event === 'admin:subscribe'
      ) {
        next()
        return
      }
      const denial: SocketDenied =
        current.kind === 'guest'
          ? {
              error: {
                code: 'SIGNUP_REQUIRED',
                message: 'Create an account to use this feature.',
              },
            }
          : { error: { code: 'UNAUTHORIZED', message: 'Sign in to continue.' } }
      void telemetry.record('socket_rejected_guard')
      socket.emit('guard:denied', denial)
      next(new Error(denial.error.code))
    })

    // ------------------------------------------------------- shared helpers

    function currentPrincipal(): PresencePrincipal {
      return asPresencePrincipal(socket.data.principal ?? { kind: 'anonymous' })
    }

    function currentMeta(): ConnectionMeta | undefined {
      return connectionMeta.get(socket.id)
    }

    async function terminate(reason: SessionRevokedReason): Promise<void> {
      if (socket.disconnected) return
      const notice = { reason, at: now().toISOString() }
      try {
        socket.emit('session:revoked', notice)
      } catch {
        // socket is already going away
      }
      await telemetry.record('socket_revoked')
      try {
        await presence.removeConnection(socket.id)
      } catch {
        // lease cleanup is best-effort; the lease still expires by TTL
      }
      socket.disconnect(true)
    }

    /**
     * Re-resolves the handshake cookies against the server session. Returns
     * false (after terminating the socket) when the credential no longer maps
     * to the same active principal: expired/revoked session, suspended
     * account, ended guest identity or a switched account.
     */
    async function revalidate(reasonOnFail: SessionRevokedReason): Promise<boolean> {
      const current = socket.data.principal ?? { kind: 'anonymous' }
      if (current.kind === 'anonymous') return true
      const meta = currentMeta()
      if (!meta) return true
      let next: SocketPrincipal
      try {
        const resolved = await auth.resolve(parseCookies(meta.cookieHeader), { rotate: false })
        next = toSummary(resolved.principal)
      } catch {
        // Transient resolution failure (database hiccup): keep the socket and
        // try again on the next action or timer tick; nothing is granted here.
        return true
      }
      if (next.kind !== current.kind) {
        await terminate(reasonOnFail)
        return false
      }
      if (next.kind === 'member' && current.kind === 'member') {
        if (next.userId !== current.userId) {
          await terminate(reasonOnFail)
          return false
        }
        if (next.publicRef !== current.publicRef || next.role !== current.role) {
          socket.data.principal = next
          try {
            await socket.leave(memberRoom(current.publicRef))
            await socket.join(memberRoom(next.publicRef))
          } catch {
            // room move is best-effort; the next tick retries while the role differs
          }
          try {
            await presence.connect({
              connectionId: socket.id,
              principal: asPresencePrincipal(next),
            })
          } catch {
            // presence registration is best-effort; the lease is renewed on heartbeat
          }
        }
        return true
      }
      if (next.kind === 'guest' && current.kind === 'guest' && next.guestId !== current.guestId) {
        await terminate(reasonOnFail)
        return false
      }
      return true
    }

    /**
     * Phase 20: keeps the server-owned admin room honest. When the admin
     * session behind this socket was revoked, expired or demoted, the socket
     * silently leaves the room and stops receiving dmin:update hints.
     */
    async function revalidateAdmin(): Promise<boolean> {
      const meta = currentMeta()
      const adminSvc = deps.admin
      if (!meta || !meta.adminSessionId || !adminSvc) return true
      let next: { sessionId: string } | null
      try {
        next = await adminSvc.resolveFromHeader(meta.cookieHeader)
      } catch {
        return true
      }
      if (!next || next.sessionId !== meta.adminSessionId) {
        meta.adminSessionId = undefined
        try {
          await socket.leave(ADMIN_ROOM)
        } catch {
          // already gone
        }
        return false
      }
      return true
    }

    // Idempotency: remember the first acknowledgement of a key per socket.
    const idempotent = new Map<
      string,
      { fingerprint: string; expiresAt: number; response: SocketAck<unknown> }
    >()

    async function runIdempotent<T>(
      event: string,
      key: string | undefined,
      fingerprintSource: unknown,
      produce: () => Promise<SocketAck<T>>,
      requestId: string,
    ): Promise<SocketAck<T>> {
      if (!key) return produce()
      const nowMs = Date.now()
      for (const [storedKey, entry] of idempotent) {
        if (entry.expiresAt <= nowMs) idempotent.delete(storedKey)
      }
      const fingerprint = `${event}:${JSON.stringify(fingerprintSource)}`
      const existing = idempotent.get(key)
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          return ackError('IDEMPOTENCY_CONFLICT', requestId)
        }
        // Replay keeps the original result but echoes the caller's current
        // request id so the retry can be correlated with this acknowledgement.
        const cached = existing.response as SocketAck<T>
        if (cached.ok) return { ...cached, requestId }
        return { ...cached, error: { ...cached.error, requestId } }
      }
      const response = await produce()
      if (idempotent.size >= SOCKET_LIMITS.idempotencyEntries) {
        const oldest = idempotent.keys().next().value
        if (oldest !== undefined) idempotent.delete(oldest)
      }
      idempotent.set(key, {
        fingerprint,
        expiresAt: Date.now() + SOCKET_LIMITS.idempotencyTtlMs,
        response: response as SocketAck<unknown>,
      })
      return response
    }

    // ------------------------------------------------------------- handlers

    socket.on('transport:ping', (payload, ack) => {
      const pong = {
        sentAt: typeof payload?.sentAt === 'number' ? payload.sentAt : 0,
        receivedAt: now().getTime(),
      }
      if (typeof ack === 'function') ack(pong)
      else socket.emit('transport:ping', pong)
    })

    socket.on('presence:heartbeat', (payload: PresenceHeartbeatPayload, ack) => {
      const parsed = presenceHeartbeatPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void runIdempotent<PresenceHeartbeatData>(
        'presence:heartbeat',
        body.idempotencyKey,
        body.clientAt ?? null,
        async () => {
          const current = socket.data.principal ?? { kind: 'anonymous' }
          if (current.kind !== 'anonymous') {
            const stillValid = await revalidate(
              current.kind === 'member' ? 'session_expired' : 'guest_ended',
            )
            if (!stillValid) return ackError('SESSION_REVOKED', requestId)
          }
          try {
            const renewed = await presence.heartbeat({
              connectionId: socket.id,
              principal: currentPrincipal(),
            })
            await telemetry.record('socket_heartbeat')
            return {
              ok: true as const,
              requestId,
              data: {
                renewedAt: renewed.renewedAt,
                leaseTtlSeconds: presence.leaseTtlSeconds,
                online: renewed.online,
              },
            }
          } catch (error) {
            logger.warn('presence heartbeat failed', {
              error:
                error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
            })
            return ackError('UNAVAILABLE', requestId)
          }
        },
        requestId,
      ).then((response) => sendAck(ack, response))
    })

    socket.on('presence:sync', (payload: PresenceSyncPayload, ack) => {
      const parsed = presenceSyncPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void runIdempotent<PresenceSnapshot>(
        'presence:sync',
        body.idempotencyKey,
        null,
        async () => {
          const current = socket.data.principal ?? { kind: 'anonymous' }
          if (current.kind !== 'anonymous') {
            const stillValid = await revalidate(
              current.kind === 'member' ? 'session_expired' : 'guest_ended',
            )
            if (!stillValid) return ackError('SESSION_REVOKED', requestId)
          }
          try {
            const snapshot = await presence.sync({
              connectionId: socket.id,
              principal: currentPrincipal(),
            })
            return { ok: true as const, requestId, data: snapshot }
          } catch (error) {
            logger.warn('presence sync failed', {
              error:
                error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
            })
            return ackError('UNAVAILABLE', requestId)
          }
        },
        requestId,
      ).then((response) => sendAck(ack, response))
    })

    // --------------------------------------------------------- matchmaking

    /**
     * Shared prologue for matchmaking events: the principal always comes from
     * the server session, is revalidated first, and must be a member or a live
     * guest identity.
     */
    async function resolveMatchCaller(
      requestId: string,
    ): Promise<{ principal: MatchPrincipal } | { error: SocketAck<never> }> {
      const current = socket.data.principal ?? { kind: 'anonymous' }
      if (current.kind === 'anonymous') return { error: ackError('UNAUTHORIZED', requestId) }
      const stillValid = await revalidate(
        current.kind === 'member' ? 'session_expired' : 'guest_ended',
      )
      if (!stillValid) return { error: ackError('SESSION_REVOKED', requestId) }
      const principal = asMatchPrincipal(socket.data.principal ?? current)
      if (!principal) return { error: ackError('UNAUTHORIZED', requestId) }
      return { principal }
    }

    function warnMatchmaking(action: string, error: unknown): void {
      logger.warn(`matchmaking ${action} failed`, {
        error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
      })
    }

    socket.on('queue:join', (payload: QueueJoinPayload, ack) => {
      const parsed = queueJoinPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void runIdempotent<MatchmakingSnapshot>(
        'queue:join',
        body.idempotencyKey,
        { roomType: body.roomType },
        async () => {
          const caller = await resolveMatchCaller(requestId)
          if ('error' in caller) return caller.error
          try {
            // Ensure this socket holds a fresh presence lease before queueing
            // so the commit recheck sees the principal as present.
            // Phase 13 (P13.04): a penalized principal cannot queue or enter a
            // game until the server deadline has passed.
            if (await moderation.isPenalized(moderationPrincipalNow())) {
              return ackError('PENALTY_ACTIVE', requestId)
            }
            await presence.heartbeat({
              connectionId: socket.id,
              principal: asPresencePrincipal(socket.data.principal ?? { kind: 'anonymous' }),
            })
            const outcome = await matchmaking.join(caller.principal, body.roomType)
            if (!outcome.ok) return ackError(outcome.code, requestId)
            return { ok: true as const, requestId, data: outcome.snapshot }
          } catch (error) {
            warnMatchmaking('join', error)
            return ackError('UNAVAILABLE', requestId)
          }
        },
        requestId,
      ).then((response) => sendAck(ack, response))
    })

    socket.on('queue:cancel', (payload: QueueCancelPayload, ack) => {
      const parsed = queueCancelPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void runIdempotent<MatchmakingSnapshot>(
        'queue:cancel',
        body.idempotencyKey,
        null,
        async () => {
          const caller = await resolveMatchCaller(requestId)
          if ('error' in caller) return caller.error
          try {
            const snapshot = await matchmaking.cancel(caller.principal)
            return { ok: true as const, requestId, data: snapshot }
          } catch (error) {
            warnMatchmaking('cancel', error)
            return ackError('UNAVAILABLE', requestId)
          }
        },
        requestId,
      ).then((response) => sendAck(ack, response))
    })

    socket.on('room:snapshot', (payload: RoomSnapshotPayload, ack) => {
      const parsed = roomSnapshotPayloadSchema.safeParse(payload ?? {})
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const requestId = parsed.data.requestId ?? randomUUID()
      void (async () => {
        const caller = await resolveMatchCaller(requestId)
        if ('error' in caller) {
          sendAck(ack, caller.error)
          return
        }
        try {
          const snapshot = await matchmaking.snapshot(caller.principal)
          sendAck(ack, { ok: true as const, requestId, data: snapshot })
        } catch (error) {
          warnMatchmaking('snapshot', error)
          sendAck(ack, ackError('UNAVAILABLE', requestId))
        }
      })()
    })

    // ------------------------------------------------------- moderation

    /** Moderation principal of this socket's current, revalidated caller. */
    function moderationPrincipalNow(): ModerationPrincipal {
      const current = socket.data.principal ?? { kind: 'anonymous' }
      if (current.kind === 'member') return { kind: 'member', userId: current.userId }
      return { kind: 'browser', browserRef: connectionMeta.get(socket.id)?.browserRef ?? null }
    }

    /** Sends the caller's own moderation state to every tab of the caller. */
    function emitStateToCaller(state: ModerationStateRecord): void {
      const payload = toModerationStatePayload(state, moderation.penaltySeconds)
      const current = socket.data.principal ?? { kind: 'anonymous' }
      if (current.kind === 'member')
        io.to(memberRoom(current.publicRef)).emit('moderation:state', payload)
      else if (current.kind === 'guest')
        io.to(guestRoom(current.guestId)).emit('moderation:state', payload)
      else socket.emit('moderation:state', payload)
    }

    /** Private warning: only the offender's own server rooms receive it. */
    function emitWarningToCaller(payload: ModerationWarning): void {
      const current = socket.data.principal ?? { kind: 'anonymous' }
      if (current.kind === 'member') {
        io.to(memberRoom(current.publicRef)).emit('moderation:warning', payload)
      } else if (current.kind === 'guest') {
        io.to(guestRoom(current.guestId)).emit('moderation:warning', payload)
      } else {
        socket.emit('moderation:warning', payload)
      }
    }

    /**
     * Evicts a penalized principal from queue/room exactly once and tells the
     * peers still in a dissolved room that it ended because of the penalty
     * (Phase 14, P14.05: a penalty separates affected users immediately).
     */
    async function evictAfterPenalty(principal: MatchPrincipal): Promise<void> {
      try {
        // Matchmaking's principal key, not moderation's: members are
        // `m:<userId>` in both, but a guest is `g:<guestId>` for matchmaking
        // and `b:<browserRef>` for moderation. Using the moderation key here
        // would silently skip every penalized guest's eviction.
        // `release` already deletes the chat buffer when it dissolves a room.
        const before = await matchmaking.snapshot(principal)
        const left = await matchmaking.release(principalRefOf(principal))
        if (left.dissolved) emitRoomEnded(left.dissolved, 'penalty', null)
        if (before.state === 'in_room' && before.room && left.roomId === before.room.roomId) {
          const selfRef =
            before.self && before.self.kind === 'member'
              ? before.self.publicRef
              : before.self?.kind === 'guest'
                ? before.self.guestId
                : null
          const remaining = left.dissolved
            ? left.dissolved.peers
            : before.room.members.filter((member) => viewRefOfMember(member) !== selfRef)
          await abortGameForRoom(before.room.roomId, 'penalty', remaining)
        }
      } catch (error) {
        warnMatchmaking('release after penalty', error)
      }
    }

    socket.on('chat:send', (payload: ChatSendPayload, ack) => {
      const parsed = chatSendPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void runIdempotent<ChatSendResult>(
        'chat:send',
        body.idempotencyKey,
        { roomId: body.roomId, clientMessageId: body.clientMessageId },
        async () => {
          const caller = await resolveMatchCaller(requestId)
          if ('error' in caller) return caller.error
          try {
            const snapshot = await matchmaking.snapshot(caller.principal)
            const room = snapshot.room
            const self = snapshot.self
            if (snapshot.state !== 'in_room' || !room || !self || room.roomId !== body.roomId) {
              return ackError('ROOM_UNAVAILABLE', requestId)
            }
            const principal = moderationPrincipalNow()
            const outcome = await moderation.moderateAndAuthorize({
              principal,
              messageId: body.clientMessageId,
              text: body.body,
              surface: 'room',
              channelRef: room.roomId,
            })
            if (outcome.kind === 'unavailable') {
              return ackError('MODERATION_UNAVAILABLE', requestId)
            }
            if (outcome.kind === 'spam_throttled') {
              return ackError('SPAM_THROTTLED', requestId)
            }
            if (outcome.kind === 'blocked') {
              emitWarningToCaller(
                toWarningPayload({
                  messageId: body.clientMessageId,
                  ruleCode: outcome.ruleCode,
                  lifelinesRemaining: outcome.lifelinesRemaining,
                  finalWarning: outcome.finalWarning,
                  penaltySeconds: moderation.penaltySeconds,
                  at: outcome.at,
                }),
              )
              emitStateToCaller(outcome.state)
              return ackError('MESSAGE_BLOCKED', requestId)
            }
            if (outcome.kind === 'penalty_active') {
              emitStateToCaller(outcome.state)
              return ackError('PENALTY_ACTIVE', requestId)
            }
            if (outcome.kind === 'penalty_applied') {
              // Tell every tab of the offender first, then evict exactly once:
              // a replayed (duplicate) message id never releases twice.
              emitStateToCaller(outcome.state)
              if (!outcome.replayed) {
                clearTypingFor(room.roomId, principalRefOf(caller.principal))
                await evictAfterPenalty(caller.principal)
              }
              return ackError('PENALTY_ACTIVE', requestId)
            }
            // Allowed: deliver the ORIGINAL text to every current room member,
            // with a server sequence number in the room's bounded buffer.
            if (!outcome.replayed) {
              await deliverRoomMessage(
                room,
                self,
                body.clientMessageId,
                outcome.text,
                outcome.sentAt,
              )
            }
            return {
              ok: true as const,
              requestId,
              data: {
                roomId: room.roomId,
                messageId: body.clientMessageId,
                sentAt: outcome.sentAt,
              },
            }
          } catch (error) {
            warnMatchmaking('chat send', error)
            return ackError('UNAVAILABLE', requestId)
          }
        },
        requestId,
      ).then((response) => sendAck(ack, response))
    })

    socket.on('moderation:sync', (payload: ModerationSyncPayload, ack) => {
      const parsed = moderationSyncPayloadSchema.safeParse(payload ?? {})
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const requestId = parsed.data.requestId ?? randomUUID()
      void (async () => {
        const current = socket.data.principal ?? { kind: 'anonymous' }
        if (current.kind !== 'anonymous') {
          const stillValid = await revalidate(
            current.kind === 'member' ? 'session_expired' : 'guest_ended',
          )
          if (!stillValid) {
            sendAck(ack, ackError('SESSION_REVOKED', requestId))
            return
          }
        }
        const state = await moderation.getState(moderationPrincipalNow())
        if (!state) {
          sendAck(ack, ackError('MODERATION_UNAVAILABLE', requestId))
          return
        }
        sendAck(ack, {
          ok: true as const,
          requestId,
          data: toModerationStatePayload(state, moderation.penaltySeconds),
        })
      })()
    })

    // ----------------------------------------------------------- room chat (Phase 14)

    /**
     * Membership prologue for every room-chat handler: the caller comes from
     * the server session, is revalidated, and must CURRENTLY be in exactly the
     * room named by the payload (checked against the matchmaking snapshot, not
     * trusted from the client). Room ids are random UUIDs and a caller who is
     * not a member learns nothing about whether the room exists.
     */
    async function resolveRoomMembership(
      requestId: string,
      roomId: string,
    ): Promise<
      | { principal: MatchPrincipal; room: RoomSnapshot; self: RoomMember }
      | { error: SocketAck<never> }
    > {
      const caller = await resolveMatchCaller(requestId)
      if ('error' in caller) return caller
      const snapshot = await matchmaking.snapshot(caller.principal)
      const room = snapshot.room
      const self = snapshot.self
      if (snapshot.state !== 'in_room' || !room || !self || room.roomId !== roomId) {
        return { error: ackError('ROOM_UNAVAILABLE', requestId) }
      }
      return { principal: caller.principal, room, self }
    }

    socket.on('room:send', (payload: RoomSendPayload, ack) => {
      const parsed = roomSendPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void runIdempotent<RoomSendResult>(
        'room:send',
        body.idempotencyKey,
        { roomId: body.roomId, clientMessageId: body.clientMessageId },
        async () => {
          const caller = await resolveRoomMembership(requestId, body.roomId)
          if ('error' in caller) return caller.error
          const room = caller.room
          const self = caller.self
          try {
            // Moderation first: the SAME gate as Phase 13 (`moderateAndAuthorize`)
            // decides before anything is buffered, sequenced or broadcast. The
            // draft is trimmed; inner spacing, emoji and scripts are untouched.
            const outcome = await moderation.moderateAndAuthorize({
              principal: moderationPrincipalNow(),
              messageId: body.clientMessageId,
              text: body.body.trim(),
              surface: 'room',
              channelRef: room.roomId,
            })
            if (outcome.kind === 'unavailable') return ackError('MODERATION_UNAVAILABLE', requestId)
            if (outcome.kind === 'spam_throttled') return ackError('SPAM_THROTTLED', requestId)
            if (outcome.kind === 'blocked') {
              emitWarningToCaller(
                toWarningPayload({
                  messageId: body.clientMessageId,
                  ruleCode: outcome.ruleCode,
                  lifelinesRemaining: outcome.lifelinesRemaining,
                  finalWarning: outcome.finalWarning,
                  penaltySeconds: moderation.penaltySeconds,
                  at: outcome.at,
                }),
              )
              emitStateToCaller(outcome.state)
              return ackError('MESSAGE_BLOCKED', requestId)
            }
            if (outcome.kind === 'penalty_active') {
              emitStateToCaller(outcome.state)
              return ackError('PENALTY_ACTIVE', requestId)
            }
            if (outcome.kind === 'penalty_applied') {
              emitStateToCaller(outcome.state)
              if (!outcome.replayed) {
                clearTypingFor(room.roomId, principalRefOf(caller.principal))
                await evictAfterPenalty(caller.principal)
              }
              return ackError('PENALTY_ACTIVE', requestId)
            }
            // Allowed. A retry of an allowed message id returns the buffered
            // message (same sequence number and sentAt) and delivers nothing
            // a second time.
            if (outcome.replayed) {
              const buffered = await roomChatService.find(room.roomId, body.clientMessageId)
              if (buffered) {
                return {
                  ok: true as const,
                  requestId,
                  data: {
                    roomId: room.roomId,
                    messageId: buffered.messageId,
                    seq: buffered.seq,
                    sentAt: buffered.sentAt,
                  },
                }
              }
              // The original was already delivered and has since aged out of
              // the bounded buffer: acknowledge without delivering again.
              const lastSeq = await roomChatService.lastSeq(room.roomId)
              return {
                ok: true as const,
                requestId,
                data: {
                  roomId: room.roomId,
                  messageId: body.clientMessageId,
                  seq: Math.max(1, lastSeq),
                  sentAt: outcome.sentAt,
                },
              }
            }
            const stored = await deliverRoomMessage(
              room,
              self,
              body.clientMessageId,
              outcome.text,
              outcome.sentAt,
            )
            // A sent message ends the sender's typing indicator for the peers
            // right away (not only when the server TTL lapses).
            clearTypingAndNotify(room, principalRefOf(caller.principal))
            return {
              ok: true as const,
              requestId,
              data: {
                roomId: room.roomId,
                messageId: stored.messageId,
                seq: stored.seq,
                sentAt: stored.sentAt,
              },
            }
          } catch (error) {
            warnMatchmaking('room send', error)
            return ackError('UNAVAILABLE', requestId)
          }
        },
        requestId,
      ).then((response) => sendAck(ack, response))
    })

    socket.on('room:resume', (payload: RoomResumePayload, ack) => {
      const parsed = roomResumePayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void (async () => {
        const caller = await resolveRoomMembership(requestId, body.roomId)
        if ('error' in caller) {
          sendAck(ack, caller.error)
          return
        }
        try {
          // Only the missed slice (seq > afterSeq) of the bounded buffer is
          // returned, and only because the caller is a current member now.
          const { messages, lastSeq } = await roomChatService.resume(
            caller.room.roomId,
            body.afterSeq ?? 0,
          )
          const data: RoomResume = {
            room: caller.room,
            self: caller.self,
            messages,
            lastSeq,
            typing: activeTypers(caller.room.roomId, caller.self),
            serverTime: now().getTime(),
          }
          sendAck(ack, { ok: true as const, requestId, data })
        } catch (error) {
          warnMatchmaking('room resume', error)
          sendAck(ack, ackError('UNAVAILABLE', requestId))
        }
      })()
    })

    socket.on('room:leave', (payload: RoomLeavePayload, ack) => {
      const parsed = roomLeavePayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void runIdempotent<RoomLeaveResult>(
        'room:leave',
        body.idempotencyKey,
        { roomId: body.roomId },
        async () => {
          const caller = await resolveMatchCaller(requestId)
          if ('error' in caller) return caller.error
          try {
            const ref = principalRefOf(caller.principal)
            const snapshot = await matchmaking.snapshot(caller.principal)
            const self =
              snapshot.state === 'in_room' && snapshot.room?.roomId === body.roomId
                ? snapshot.self
                : null
            if (!self) {
              // Not in that room (already gone, penalized or never there): an
              // honest idempotent answer, nothing else to end.
              return { ok: true as const, requestId, data: { roomId: body.roomId, ended: true } }
            }
            clearTypingFor(body.roomId, ref)
            // Default leave policy (P14.05): a confirmed departure ENDS the
            // room for everyone; peers are told and offered a fresh search,
            // nobody is silently replaced. The buffer is deleted with the room.
            const left = await matchmaking.leaveRoom(caller.principal)
            if (left.dissolved) emitRoomEnded(left.dissolved, 'left', self)
            await roomChatService.clear(body.roomId)
            // A voluntary leave aborts any open or active game without a result.
            const remaining = left.dissolved
              ? left.dissolved.peers
              : (snapshot.room?.members ?? []).filter(
                  (member) => viewRefOfMember(member) !== viewRefOfMember(self),
                )
            await abortGameForRoom(body.roomId, 'left', remaining)
            return { ok: true as const, requestId, data: { roomId: body.roomId, ended: true } }
          } catch (error) {
            warnMatchmaking('room leave', error)
            return ackError('UNAVAILABLE', requestId)
          }
        },
        requestId,
      ).then((response) => sendAck(ack, response))
    })

    function handleTyping(typing: boolean) {
      return (payload: TypingEventPayload, ack?: (ack: SocketAck<TypingAck>) => void): void => {
        const parsed = typingEventPayloadSchema.safeParse(payload)
        if (!parsed.success) {
          void telemetry.record('socket_invalid_payload')
          sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
          return
        }
        const body = parsed.data
        const requestId = body.requestId ?? randomUUID()
        void (async () => {
          const caller = await resolveRoomMembership(requestId, body.roomId)
          if ('error' in caller) {
            sendAck(ack, caller.error)
            return
          }
          const ref = principalRefOf(caller.principal)
          const expiresAt = setTyping(caller.room, caller.self, ref, typing)
          emitTyping(caller.room, expiresAt)
          sendAck(ack, { ok: true as const, requestId, data: { roomId: caller.room.roomId } })
        })()
      }
    }

    socket.on('typing:start', handleTyping(true))
    socket.on('typing:stop', handleTyping(false))

    // ------------------------------------------------- direct messages (Phase 16)

    /**
     * Prologue for every DM event: the caller comes from the server session,
     * is revalidated, and must be a member. Guests and visitors never reach a
     * persistent conversation (`SIGNUP_REQUIRED` / `UNAUTHORIZED`); the role
     * gate already denies them before this runs.
     */
    async function resolveDmCaller(
      requestId: string,
    ): Promise<
      | { caller: { userId: string; publicRef: string }; self: MatchPrincipal }
      | { error: SocketAck<never> }
    > {
      const current = socket.data.principal ?? { kind: 'anonymous' }
      if (current.kind === 'anonymous') return { error: ackError('UNAUTHORIZED', requestId) }
      const stillValid = await revalidate(
        current.kind === 'member' ? 'session_expired' : 'guest_ended',
      )
      if (!stillValid) return { error: ackError('SESSION_REVOKED', requestId) }
      const live = socket.data.principal ?? current
      if (live.kind !== 'member') return { error: ackError('SIGNUP_REQUIRED', requestId) }
      return {
        caller: { userId: live.userId, publicRef: live.publicRef },
        self: { kind: 'member', userId: live.userId, publicRef: live.publicRef },
      }
    }

    socket.on('dm:send', (payload: DmSendPayload, ack) => {
      const parsed = dmSendPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void runIdempotent<DmSendResult>(
        'dm:send',
        body.idempotencyKey,
        {
          conversationRef: body.conversationRef,
          clientMessageId: body.clientMessageId,
          body: body.body,
        },
        async () => {
          const resolved = await resolveDmCaller(requestId)
          if ('error' in resolved) return resolved.error
          const { caller, self } = resolved
          try {
            // Authorization first: only accepted, unblocked friends can send.
            // A non-participant and a blocked/removed pair get the same answer.
            const access = await messagingRepository.conversationAccess(prisma, {
              conversationRef: body.conversationRef,
              userId: caller.userId,
            })
            if (!access || !access.canSend) {
              return ackError('CONVERSATION_UNAVAILABLE', requestId)
            }
            // Shared moderation gate (Phase 13): same rules, lifelines and
            // penalties as room chat; rejected text is never stored or sent.
            const outcome = await moderation.moderateAndAuthorize({
              principal: { kind: 'member', userId: caller.userId },
              messageId: `${body.conversationRef}:${body.clientMessageId}`,
              text: body.body.trim(),
              surface: 'dm',
              channelRef: body.conversationRef,
            })
            if (outcome.kind === 'unavailable') return ackError('MODERATION_UNAVAILABLE', requestId)
            if (outcome.kind === 'spam_throttled') return ackError('SPAM_THROTTLED', requestId)
            if (outcome.kind === 'blocked') {
              emitWarningToCaller(
                toWarningPayload({
                  messageId: body.clientMessageId,
                  ruleCode: outcome.ruleCode,
                  lifelinesRemaining: outcome.lifelinesRemaining,
                  finalWarning: outcome.finalWarning,
                  penaltySeconds: moderation.penaltySeconds,
                  at: outcome.at,
                }),
              )
              emitStateToCaller(outcome.state)
              return ackError('MESSAGE_BLOCKED', requestId)
            }
            if (outcome.kind === 'penalty_active') {
              emitStateToCaller(outcome.state)
              return ackError('PENALTY_ACTIVE', requestId)
            }
            if (outcome.kind === 'penalty_applied') {
              emitStateToCaller(outcome.state)
              if (!outcome.replayed) await evictAfterPenalty(self)
              return ackError('PENALTY_ACTIVE', requestId)
            }
            // Allowed: persist once per (conversation, sender, clientMessageId)
            // and push to both participants' own sockets only.
            const delivered = await messaging.deliverDirectMessage({
              sender: caller,
              conversationRef: body.conversationRef,
              body: outcome.text,
              clientMessageId: body.clientMessageId,
            })
            if (!delivered.ok) return ackError('CONVERSATION_UNAVAILABLE', requestId)
            return {
              ok: true as const,
              requestId,
              data: {
                conversationRef: delivered.conversationRef,
                message: delivered.message,
              },
            }
          } catch (error) {
            logger.warn('dm send failed', {
              error:
                error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
            })
            return ackError('UNAVAILABLE', requestId)
          }
        },
        requestId,
      ).then((response) => sendAck(ack, response))
    })

    socket.on('dm:read', (payload: DmReadPayload, ack) => {
      const parsed = dmReadPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void runIdempotent<DmReadResult>(
        'dm:read',
        body.idempotencyKey,
        {
          conversationRef: body.conversationRef,
          lastReadMessageRef: body.lastReadMessageRef ?? null,
        },
        async () => {
          const resolved = await resolveDmCaller(requestId)
          if ('error' in resolved) return resolved.error
          try {
            const result = await messaging.markConversationRead({
              caller: resolved.caller,
              conversationRef: body.conversationRef,
              ...(body.lastReadMessageRef ? { lastReadMessageRef: body.lastReadMessageRef } : {}),
            })
            if (!result) return ackError('CONVERSATION_UNAVAILABLE', requestId)
            return {
              ok: true as const,
              requestId,
              data: {
                conversationRef: body.conversationRef,
                readAt: result.readAt,
                unreadCount: result.unreadCount,
              },
            }
          } catch (error) {
            logger.warn('dm read failed', {
              error:
                error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
            })
            return ackError('UNAVAILABLE', requestId)
          }
        },
        requestId,
      ).then((response) => sendAck(ack, response))
    })

    socket.on('dm:typing', (payload: DmTypingPayload, ack) => {
      const parsed = dmTypingPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void (async () => {
        const resolved = await resolveDmCaller(requestId)
        if ('error' in resolved) {
          sendAck(ack, resolved.error)
          return
        }
        try {
          const access = await messagingRepository.conversationAccess(prisma, {
            conversationRef: body.conversationRef,
            userId: resolved.caller.userId,
          })
          if (!access || !access.canSend) {
            sendAck(ack, ackError('CONVERSATION_UNAVAILABLE', requestId))
            return
          }
          let typers: string[] = []
          if (body.typing) {
            const me = await prisma.user.findUnique({
              where: { id: resolved.caller.userId },
              select: { nickname: true },
            })
            if (me) typers = [me.nickname]
          }
          // Only the other participant sees the indicator, never the typer.
          emitToMember(access.otherPublicRef, 'typing:update', {
            conversationRef: access.conversationRef,
            typers,
            expiresAt: now().getTime() + (body.typing ? DM_TYPING_TTL_MS : 0),
          })
          sendAck(ack, {
            ok: true as const,
            requestId,
            data: { conversationRef: access.conversationRef } satisfies DmTypingAck,
          })
        } catch (error) {
          logger.warn('dm typing failed', {
            error:
              error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
          })
          sendAck(ack, ackError('UNAVAILABLE', requestId))
        }
      })()
    })

    // --------------------------------------------------- room games (Phase 17)

    /**
     * Prologue for every game event: the caller's room membership comes from
     * the matchmaking snapshot (never the payload), and a penalized principal
     * cannot take part until the server deadline has passed.
     */
    async function resolveGameCaller(
      requestId: string,
      roomId: string,
    ): Promise<{ ref: string; room: RoomSnapshot } | { error: SocketAck<never> }> {
      const membership = await resolveRoomMembership(requestId, roomId)
      if ('error' in membership) return membership
      try {
        if (await moderation.isPenalized(moderationPrincipalNow())) {
          return { error: ackError('PENALTY_ACTIVE', requestId) }
        }
      } catch {
        return { error: ackError('MODERATION_UNAVAILABLE', requestId) }
      }
      return { ref: viewRefOfPrincipal(membership.principal), room: membership.room }
    }

    /** Shared acknowledgement for commands/actions: pushes changes, then acks. */
    function gameAck(
      requestId: string,
      result: GameMutationResult,
      callerRef: string,
    ): SocketAck<GameView> {
      if (result.changed && result.views) emitGameViews(result.views)
      if (result.ok) {
        return { ok: true as const, requestId, data: result.views.forMember(callerRef) }
      }
      return ackError(result.code, requestId)
    }

    socket.on('game:sync', (payload: GameSyncPayload, ack) => {
      const parsed = gameSyncPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void (async () => {
        try {
          const caller = await resolveGameCaller(requestId, body.roomId)
          if ('error' in caller) {
            sendAck(ack, caller.error)
            return
          }
          const view = await games.sync(caller.room, caller.ref)
          sendAck(ack, { ok: true as const, requestId, data: view })
        } catch (error) {
          logGameWarn('sync', error)
          sendAck(ack, ackError('UNAVAILABLE', requestId))
        }
      })()
    })

    socket.on('game:command', (payload: GameCommandPayload, ack) => {
      const parsed = gameCommandPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void runIdempotent<GameView>(
        'game:command',
        body.idempotencyKey,
        {
          roomId: body.roomId,
          command: body.command,
          gameType: body.gameType ?? null,
          timeControl: body.timeControl ?? null,
          timeControlGiven: body.timeControl !== undefined,
        },
        async () => {
          try {
            const caller = await resolveGameCaller(requestId, body.roomId)
            if ('error' in caller) return caller.error
            const result = await games.command(
              caller.room,
              caller.ref,
              body.command,
              body.gameType,
              body.timeControl,
            )
            return gameAck(requestId, result, caller.ref)
          } catch (error) {
            logGameWarn('command', error)
            return ackError('UNAVAILABLE', requestId)
          }
        },
        requestId,
      ).then((response) => sendAck(ack, response))
    })

    socket.on('game:action', (payload: GameActionPayload, ack) => {
      const parsed = gameActionPayloadSchema.safeParse(payload)
      if (!parsed.success) {
        void telemetry.record('socket_invalid_payload')
        sendAck(ack, ackError('VALIDATION_ERROR', extractRequestId(payload) ?? randomUUID()))
        return
      }
      const body = parsed.data
      const requestId = body.requestId ?? randomUUID()
      void runIdempotent<GameView>(
        'game:action',
        body.idempotencyKey,
        {
          roomId: body.roomId,
          gameId: body.gameId,
          version: body.version,
          actionId: body.actionId,
          action: body.action,
        },
        async () => {
          try {
            const caller = await resolveGameCaller(requestId, body.roomId)
            if ('error' in caller) return caller.error
            const result = await games.action(caller.room, caller.ref, {
              gameId: body.gameId,
              version: body.version,
              actionId: body.actionId,
              action: body.action,
            })
            return gameAck(requestId, result, caller.ref)
          } catch (error) {
            logGameWarn('action', error)
            return ackError('UNAVAILABLE', requestId)
          }
        },
        requestId,
      ).then((response) => sendAck(ack, response))
    })

    // ------------------------------------------------ Phase 20 admin hints

    socket.on(
      'admin:subscribe',
      (
        payload: AdminSubscribePayload,
        ack?: (response: SocketAck<AdminSubscribeResult>) => void,
      ) => {
        const requestId = extractRequestId(payload) ?? randomUUID()
        const parsed = adminSubscribePayloadSchema.safeParse(payload)
        if (!parsed.success) {
          sendAck(ack, ackError('VALIDATION_ERROR', requestId))
          return
        }
        const adminSvc = deps.admin
        const meta = currentMeta()
        if (!adminSvc || !meta) {
          sendAck(ack, ackError('UNAVAILABLE', requestId))
          return
        }
        void (async () => {
          let resolvedAdmin: { sessionId: string } | null
          try {
            resolvedAdmin = await adminSvc.resolveFromHeader(meta.cookieHeader)
          } catch {
            sendAck(ack, ackError('UNAVAILABLE', requestId))
            return
          }
          if (!resolvedAdmin) {
            void telemetry.record('socket_rejected_guard')
            sendAck(ack, ackError('UNAUTHORIZED', requestId))
            return
          }
          meta.adminSessionId = resolvedAdmin.sessionId
          try {
            await socket.join(ADMIN_ROOM)
          } catch {
            sendAck(ack, ackError('UNAVAILABLE', requestId))
            return
          }
          sendAck(ack, {
            ok: true as const,
            requestId,
            data: { subscribed: true as const, at: now().toISOString() },
          })
        })()
      },
    )

    // ----------------------------------------------------- connect / expiry

    const revalidateTimer = setInterval(() => {
      void revalidateAdmin().catch(() => undefined)
      const current = socket.data.principal ?? { kind: 'anonymous' }
      if (current.kind === 'anonymous' || socket.disconnected) return
      void revalidate(current.kind === 'member' ? 'session_expired' : 'guest_ended').catch(
        () => undefined,
      )
    }, revalidateMs)
    revalidateTimer.unref?.()

    socket.on('disconnect', (reason) => {
      clearInterval(revalidateTimer)
      windows.clear()
      idempotent.clear()
      connectionMeta.delete(socket.id)
      logger.debug('socket disconnected', { socketId: socket.id, reason })
      void telemetry.record('socket_disconnect')
      // Clean disconnect: grace lease for the last tab, immediate removal for
      // extra tabs; a revoked socket's lease was already deleted by terminate().
      void presence.disconnect(socket.id).catch(() => undefined)
    })

    void (async () => {
      await telemetry.record('socket_connect')
      if (socket.disconnected) return
      try {
        if (principal.kind === 'member') {
          // Join the server-owned room BEFORE registering presence so the
          // scoped friend update triggered by our own connect reaches us.
          await socket.join(memberRoom(principal.publicRef))
          if (socket.disconnected) return
          await presence.connect({ connectionId: socket.id, principal: currentPrincipal() })
        } else if (principal.kind === 'guest') {
          // Guests get a server-owned room keyed by their ephemeral guest id
          // so `match:found` can reach every tab without a durable identity.
          await socket.join(guestRoom(principal.guestId))
          if (socket.disconnected) return
          await presence.connect({ connectionId: socket.id, principal: currentPrincipal() })
        }
        if (socket.disconnected) return
        // Every new socket gets the current aggregate once (zero included);
        // this is a real server count, never a placeholder.
        socket.emit('presence:site', await presence.currentSite())
      } catch (error) {
        logger.warn('presence registration failed', {
          error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
        })
      }
      // Phase 13: every new socket also learns its own moderation state, so a
      // refreshed tab lands on the penalty countdown with a server deadline.
      try {
        if (socket.disconnected) return
        const state = await moderation.getState(moderationPrincipalNow())
        if (state && !socket.disconnected) {
          socket.emit(
            'moderation:state',
            toModerationStatePayload(state, moderation.penaltySeconds),
          )
        }
      } catch {
        // state is re-requested through `moderation:sync`; nothing is granted here
      }
    })()
  })

  // Auth-driven revocations (logout, password reset, ended guest identity).
  const unsubscribeRevoked = auth.onRevoked((event) => {
    void (async () => {
      // A revoked principal leaves any queue, seat reservation or room first -
      // before its presence lease is removed or its sockets disconnect. Done in
      // the other order, the matchmaking worker could see a queued entry whose
      // lease just vanished and count a stale-socket abandonment for someone
      // who actually logged out.
      const revokedRef = event.kind === 'guest' ? `g:${event.guestId}` : `m:${event.userId}`
      try {
        const revocationPrincipal: MatchPrincipal =
          event.kind === 'guest'
            ? { kind: 'guest', guestId: event.guestId, nickname: 'Guest' }
            : { kind: 'member', userId: event.userId, publicRef: '' }
        const before = await matchmaking.snapshot(revocationPrincipal)
        const left = await matchmaking.release(revokedRef)
        if (before.state === 'in_room' && before.room && left.roomId === before.room.roomId) {
          const selfRef =
            before.self && before.self.kind === 'member'
              ? before.self.publicRef
              : before.self?.kind === 'guest'
                ? before.self.guestId
                : null
          const remaining = left.dissolved
            ? left.dissolved.peers
            : before.room.members.filter((member) => viewRefOfMember(member) !== selfRef)
          await abortGameForRoom(before.room.roomId, 'left', remaining)
        }
      } catch (error) {
        logger.warn('matchmaking release on revocation failed', {
          error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
        })
      }
      for (const socket of [...io.sockets.sockets.values()]) {
        const principal = socket.data.principal
        const meta = connectionMeta.get(socket.id)
        if (!principal || !meta) continue
        let match: boolean
        let reason: SessionRevokedReason
        if (event.kind === 'session') {
          match = principal.kind === 'member' && meta.sessionId === event.sessionId
          reason = 'logout'
        } else if (event.kind === 'user') {
          match = principal.kind === 'member' && principal.userId === event.userId
          reason =
            event.reason === 'suspended'
              ? 'suspended'
              : event.reason === 'banned'
                ? 'banned'
                : event.reason === 'deleted'
                  ? 'deleted'
                  : 'password_reset'
        } else {
          match = principal.kind === 'guest' && principal.guestId === event.guestId
          reason = 'guest_ended'
        }
        if (!match) continue
        if (socket.disconnected) continue
        const notice = { reason, at: now().toISOString() }
        try {
          socket.emit('session:revoked', notice)
        } catch {
          // already gone
        }
        await telemetry.record('socket_revoked')
        try {
          await presence.removeConnection(socket.id)
        } catch {
          // fall through to disconnect; TTL still bounds the lease
        }
        socket.disconnect(true)
      }
    })()
  })

  // Phase 20: content-free console hints. Only sockets in the server-owned
  // admin room receive them. uth updates (login/logout/reauth/owner change)
  // first purge sockets whose admin session is no longer valid.
  async function purgeAdminSockets(): Promise<void> {
    const adminSvc = deps.admin
    if (!adminSvc) return
    for (const socket of [...io.sockets.sockets.values()]) {
      const meta = connectionMeta.get(socket.id)
      if (!meta?.adminSessionId) continue
      let next: { sessionId: string } | null
      try {
        next = await adminSvc.resolveFromHeader(meta.cookieHeader)
      } catch {
        continue
      }
      if (!next || next.sessionId !== meta.adminSessionId) {
        meta.adminSessionId = undefined
        try {
          await socket.leave(ADMIN_ROOM)
        } catch {
          // already gone
        }
      }
    }
  }

  const unsubscribeAdminUpdate = deps.admin
    ? deps.admin.onAdminUpdate((kind, at) => {
        io.to(ADMIN_ROOM).emit('admin:update', { kind, at })
        if (kind === 'auth') void purgeAdminSockets().catch(() => undefined)
      })
    : () => undefined

  io.engine.once?.('close', () => {
    unsubscribeAdminUpdate()
    unsubscribeRevoked()
    unsubscribeBlockSeparation()
    registerMemberEmitter(null)
    registerPrivateRoomHost(null)
    games.stop()
    void matchmaking.stop().catch(() => undefined)
    void presence.stop().catch(() => undefined)
  })

  presence.start()
  matchmaking.start()

  logger.debug('socket transport attached', { path: `${API_PREFIX}/../${SOCKET_PATH}` })
  return io
}
