import { z } from 'zod'
import type { SocketDenied, SocketPrincipal } from './auth.js'
import type { AdminSubscribePayload, AdminSubscribeResult, AdminUpdateEvent } from './admin.js'
import type {
  MatchFoundEvent,
  MatchmakingSnapshot,
  QueueCancelPayload,
  QueueJoinPayload,
  RoomSnapshotPayload,
} from './matchmaking.js'
import type {
  ChatMessageEvent,
  ChatSendPayload,
  ChatSendResult,
  ModerationState,
  ModerationSyncPayload,
  ModerationWarning,
} from './moderation.js'
import type {
  RoomEndedEvent,
  RoomLeavePayload,
  RoomLeaveResult,
  RoomMessageEvent,
  RoomResume,
  RoomResumePayload,
  RoomSendPayload,
  RoomSendResult,
  TypingAck,
  TypingEventPayload,
} from './chat.js'
import type {
  DmConversationEvent,
  DmMessageEvent,
  DmReadPayload,
  DmReadResult,
  DmSendPayload,
  DmSendResult,
  DmTypingAck,
  DmTypingPayload,
  InviteUpdateEvent,
  NotificationChangedEvent,
  NotificationView,
} from './messaging.js'
import type { GameActionPayload, GameCommandPayload, GameSyncPayload, GameView } from './games.js'

/**
 * Typed Socket.IO events shared by apps/api and apps/web (Phase 01 transport
 * skeleton; Phase 07 role guard; Phase 11 presence, envelopes and limits).
 *
 * Every account/presence event added in Phase 11 carries an optional
 * `requestId` (echoed in the acknowledgement) and an optional `idempotencyKey`
 * (a repeated key on the same socket returns the first acknowledgement without
 * re-running the handler). Handlers answer through a safe envelope:
 *
 *   { ok: true,  requestId, data }
 *   { ok: false, error: { code, message, requestId, retryable } }
 *
 * Payload schemas are strict: unknown fields (for example a client-supplied
 * `senderId`, `userId` or `publicRef`) fail validation and never reach a
 * handler. Errors use the fixed SocketErrorCode allowlist, never raw messages.
 */

// ---------------------------------------------------------------------------
// Acknowledgement envelope
// ---------------------------------------------------------------------------

export const SOCKET_ERROR_CODES = [
  'UNAUTHORIZED',
  'SIGNUP_REQUIRED',
  'VALIDATION_ERROR',
  'PAYLOAD_TOO_LARGE',
  'RATE_LIMITED',
  'IDEMPOTENCY_CONFLICT',
  'UNKNOWN_EVENT',
  'SESSION_REVOKED',
  'UNAVAILABLE',
  'INTERNAL_ERROR',
  /** Already queued, reserved or in a room (Phase 12, P12.02). */
  'QUEUE_CONFLICT',
  /** Account not in the eligible pool (sanction, non-discoverable, ended guest). */
  'INELIGIBLE',
  /** The moderation gate blocked the message; a private warning was emitted (Phase 13). */
  'MESSAGE_BLOCKED',
  /** Chatting, matchmaking and game entry are paused until the penalty deadline. */
  'PENALTY_ACTIVE',
  /** Too many messages in a short burst; spam throttling is not a violation. */
  'SPAM_THROTTLED',
  /** Moderation storage is unavailable; messages fail closed until it recovers. */
  'MODERATION_UNAVAILABLE',
  /** The caller is not in the requested room (or the room no longer exists). */
  'ROOM_UNAVAILABLE',
  /** The caller cannot message this member (not friends, removed or blocked) (Phase 16). */
  'CONVERSATION_UNAVAILABLE',
  /** No ready game adapter for that game in this room (wrong room size or not shipped yet) (Phase 17). */
  'GAME_UNAVAILABLE',
  /** The game is not in a state that allows this command or intention (stale, replayed, wrong turn) (Phase 17). */
  'GAME_CONFLICT',
  /** The game adapter refused the intention as illegal; the turn is unchanged (Phase 17). */
  'ILLEGAL_ACTION',
] as const
export type SocketErrorCode = (typeof SOCKET_ERROR_CODES)[number]

/** Fixed, safe client-facing messages. Internal details are never echoed. */
export const SOCKET_ERROR_MESSAGES: Readonly<Record<SocketErrorCode, string>> = {
  UNAUTHORIZED: 'Sign in to continue.',
  SIGNUP_REQUIRED: 'Create an account to use this feature.',
  VALIDATION_ERROR: 'That request could not be processed.',
  PAYLOAD_TOO_LARGE: 'That request is too large.',
  RATE_LIMITED: 'Too many requests. Slow down and try again shortly.',
  IDEMPOTENCY_CONFLICT: 'That request key was already used for a different action.',
  UNKNOWN_EVENT: 'That action is not available.',
  SESSION_REVOKED: 'Your session has ended. Sign in again to continue.',
  UNAVAILABLE: 'The service is temporarily unavailable. Try again shortly.',
  INTERNAL_ERROR: 'Something went wrong. Try again shortly.',
  QUEUE_CONFLICT: 'You are already queued or in a room.',
  INELIGIBLE: 'Your account is not eligible for matching right now.',
  MESSAGE_BLOCKED: 'Your message was blocked by the room rules.',
  PENALTY_ACTIVE: 'Chatting and matchmaking are paused until your timer ends.',
  SPAM_THROTTLED: 'Too many messages at once. Slow down and try again in a moment.',
  MODERATION_UNAVAILABLE: 'Messages are paused right now. Try again shortly.',
  ROOM_UNAVAILABLE: 'You are not in that room any more.',
  CONVERSATION_UNAVAILABLE: 'You can no longer message this member.',
  GAME_UNAVAILABLE: 'That game cannot start in this room right now.',
  GAME_CONFLICT: 'The game changed. Check the latest state and try again.',
  ILLEGAL_ACTION: 'That move is not allowed.',
}

export interface SocketAckError {
  readonly code: SocketErrorCode
  readonly message: string
  readonly requestId: string
  readonly retryable: boolean
}

export type SocketAck<T> =
  | { readonly ok: true; readonly requestId: string; readonly data: T }
  | { readonly ok: false; readonly error: SocketAckError }

// ---------------------------------------------------------------------------
// Transport skeleton (Phase 01; shape kept stable for existing clients)
// ---------------------------------------------------------------------------

export interface PingPayload {
  sentAt: number
}

export interface PongPayload {
  sentAt: number
  receivedAt: number
}

// ---------------------------------------------------------------------------
// Client envelopes and presence payloads (Phase 11)
// ---------------------------------------------------------------------------

/** Correlation IDs are short opaque ASCII tokens, never content. */
export const socketRequestIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'requestId must be 8-64 URL-safe characters')

export const socketIdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'idempotencyKey must be 8-64 URL-safe characters')

const envelopeFields = {
  requestId: socketRequestIdSchema.optional(),
  idempotencyKey: socketIdempotencyKeySchema.optional(),
}

/** `presence:heartbeat` renews the caller's per-socket lease. Strict. */
export const presenceHeartbeatPayloadSchema = z
  .object({
    ...envelopeFields,
    /** Client clock, informational only; the server clock owns the lease. */
    clientAt: z.number().int().nonnegative().max(4_102_444_800_000).optional(),
  })
  .strict()
export type PresenceHeartbeatPayload = z.infer<typeof presenceHeartbeatPayloadSchema>

/** `presence:sync` requests a fresh aggregate + scoped snapshot. Strict. */
export const presenceSyncPayloadSchema = z.object(envelopeFields).strict()
export type PresenceSyncPayload = z.infer<typeof presenceSyncPayloadSchema>

export const presenceHeartbeatDataSchema = z
  .object({
    renewedAt: z.number().int().nonnegative(),
    leaseTtlSeconds: z.number().int().positive(),
    /** Aggregate site count at the time of renewal (never a member list). */
    online: z.number().int().nonnegative(),
  })
  .strict()
export type PresenceHeartbeatData = z.infer<typeof presenceHeartbeatDataSchema>

export const friendPresenceSchema = z
  .object({
    publicRef: z.string().min(1).max(64),
    online: z.boolean(),
  })
  .strict()
export type FriendPresence = z.infer<typeof friendPresenceSchema>

/** Aggregate site presence, broadcast to every connected socket. */
export const presenceSiteEventSchema = z
  .object({
    online: z.number().int().nonnegative(),
    at: z.string().min(1).max(40),
  })
  .strict()
export type PresenceSiteEvent = z.infer<typeof presenceSiteEventSchema>

/**
 * Scoped friend statuses. Only emitted to the server-owned room of one member
 * and only for accepted, unblocked friends who share their presence.
 */
export const presenceFriendsEventSchema = z
  .object({
    friends: z.array(friendPresenceSchema).max(500),
    at: z.string().min(1).max(40),
  })
  .strict()
export type PresenceFriendsEvent = z.infer<typeof presenceFriendsEventSchema>

/** Acknowledgement data of `presence:sync` (snapshot recovery). */
export const presenceSnapshotSchema = z
  .object({
    online: z.number().int().nonnegative(),
    at: z.string().min(1).max(40),
    /** The caller's own live state; null for anonymous visitors and guests. */
    self: z.object({ online: z.boolean() }).strict().nullable(),
    /** Scoped friend statuses for members; [] for anonymous visitors and guests. */
    friends: z.array(friendPresenceSchema).max(500),
  })
  .strict()
export type PresenceSnapshot = z.infer<typeof presenceSnapshotSchema>

/** Server-initiated notice before a revoked socket is disconnected. */
export const SESSION_REVOKED_REASONS = [
  'logout',
  'password_reset',
  'suspended',
  // Phase 20: an owner-issued permanent or timed ban ends live sockets.
  'banned',
  // Phase 22: a member deleted their own account (or an owner deleted it).
  'deleted',
  'session_expired',
  'guest_ended',
] as const
export type SessionRevokedReason = (typeof SESSION_REVOKED_REASONS)[number]

export const sessionRevokedEventSchema = z
  .object({
    reason: z.enum(SESSION_REVOKED_REASONS),
    at: z.string().min(1).max(40),
  })
  .strict()
export type SessionRevokedEvent = z.infer<typeof sessionRevokedEventSchema>

const nicknameSchema = z.string().min(1).max(20)

/**
 * Typing indicator update. Emitted by chat phases (16/17) once a conversation
 * is authorized; Phase 11 supplies the typed channel, the expiry bound and the
 * client indicator that renders it. Nicknames only - never user ids.
 */
export const typingUpdateEventSchema = z
  .object({
    conversationRef: z.string().min(1).max(64),
    typers: z.array(nicknameSchema).max(4),
    expiresAt: z.number().int().nonnegative(),
  })
  .strict()
export type TypingUpdateEvent = z.infer<typeof typingUpdateEventSchema>

// ---------------------------------------------------------------------------
// Event maps
// ---------------------------------------------------------------------------

export interface ServerToClientEvents {
  'transport:ping': (payload: PongPayload) => void
  /** Sent when a guest or anonymous socket tries an account-only event. */
  'guard:denied': (payload: SocketDenied) => void
  /** Aggregate site presence ("N online"); never a list of members. */
  'presence:site': (payload: PresenceSiteEvent) => void
  /** Scoped friend statuses for the recipient member only. */
  'presence:friends': (payload: PresenceFriendsEvent) => void
  /** Sent immediately before a revoked or expired socket is disconnected. */
  'session:revoked': (payload: SessionRevokedEvent) => void
  /** Typing indicator for an authorized conversation (chat phases). */
  'typing:update': (payload: TypingUpdateEvent) => void
  /** Sent to every member of a freshly committed room (Phase 12, P12.02). */
  'match:found': (payload: MatchFoundEvent) => void
  /** Private warning to the offender's own sockets after a blocked message (Phase 13). */
  'moderation:warning': (payload: ModerationWarning) => void
  /** The caller's own moderation state (lifelines, penalty deadline). Phase 13. */
  'moderation:state': (payload: ModerationState) => void
  /** Delivered stranger-chat message, emitted only after the moderation gate (Phase 13). */
  'chat:message': (payload: ChatMessageEvent) => void
  /** Ordered room message (server sequence number), only after the moderation gate (Phase 14). */
  'message:created': (payload: RoomMessageEvent) => void
  /** Sent to the remaining members when a room ends: leave, penalty, block or timeout (Phase 14). */
  'room:ended': (payload: RoomEndedEvent) => void
  /** Delivered direct message, only for the two participants of an authorized DM (Phase 16). */
  'dm:message': (payload: DmMessageEvent) => void
  /** The recipient's own inbox row changed: new message, read or access change (Phase 16). */
  'dm:conversation': (payload: DmConversationEvent) => void
  /** A new scoped notification for the recipient's own sockets only (Phase 16). */
  'notification:new': (payload: NotificationView) => void
  /** The recipient's unread notification count changed on some device (Phase 16). */
  'notification:changed': (payload: NotificationChangedEvent) => void
  /** A friend-room invitation the caller takes part in changed (Phase 16). */
  'invite:update': (payload: InviteUpdateEvent) => void
  /** The game state of a room the caller is in changed (invite, start, action, result) (Phase 17). */
  'game:update': (payload: GameView) => void
  /** Content-free hint to an authorized owner console socket: re-fetch your own queues (Phase 20). */
  'admin:update': (payload: AdminUpdateEvent) => void
}

export interface ClientToServerEvents {
  'transport:ping': (payload: PingPayload, ack?: (pong: PongPayload) => void) => void
  'presence:heartbeat': (
    payload: PresenceHeartbeatPayload,
    ack?: (ack: SocketAck<PresenceHeartbeatData>) => void,
  ) => void
  'presence:sync': (
    payload: PresenceSyncPayload,
    ack?: (ack: SocketAck<PresenceSnapshot>) => void,
  ) => void
  /** Phase 12 matchmaking: join a Duo or Squad queue (one entry per principal). */
  'queue:join': (
    payload: QueueJoinPayload,
    ack?: (ack: SocketAck<MatchmakingSnapshot>) => void,
  ) => void
  /** Phase 12: leave the queue, a pending reservation or an open room. */
  'queue:cancel': (
    payload: QueueCancelPayload,
    ack?: (ack: SocketAck<MatchmakingSnapshot>) => void,
  ) => void
  /** Phase 12 recovery: report the caller's real queue / room state. */
  'room:snapshot': (
    payload: RoomSnapshotPayload,
    ack?: (ack: SocketAck<MatchmakingSnapshot>) => void,
  ) => void
  /** Phase 13: send a stranger-chat message through the moderation gate. */
  'chat:send': (payload: ChatSendPayload, ack?: (ack: SocketAck<ChatSendResult>) => void) => void
  /** Phase 13: ask for the caller's own moderation state (lifelines, penalty). */
  'moderation:sync': (
    payload: ModerationSyncPayload,
    ack?: (ack: SocketAck<ModerationState>) => void,
  ) => void
  /** Phase 14: send one message to the room the caller is in (moderation first). */
  'room:send': (payload: RoomSendPayload, ack?: (ack: SocketAck<RoomSendResult>) => void) => void
  /** Phase 14: recover the room and the messages after `afterSeq` (current members only). */
  'room:resume': (payload: RoomResumePayload, ack?: (ack: SocketAck<RoomResume>) => void) => void
  /** Phase 14: end the room for every member (default leave policy). */
  'room:leave': (payload: RoomLeavePayload, ack?: (ack: SocketAck<RoomLeaveResult>) => void) => void
  /** Phase 14: this caller started typing in the room. */
  'typing:start': (payload: TypingEventPayload, ack?: (ack: SocketAck<TypingAck>) => void) => void
  /** Phase 14: this caller stopped typing (sent message, cleared draft, left). */
  'typing:stop': (payload: TypingEventPayload, ack?: (ack: SocketAck<TypingAck>) => void) => void
  /** Phase 16: send one direct message to an accepted, unblocked friend (moderation first). */
  'dm:send': (payload: DmSendPayload, ack?: (ack: SocketAck<DmSendResult>) => void) => void
  /** Phase 16: advance the caller's read cursor in a direct conversation. */
  'dm:read': (payload: DmReadPayload, ack?: (ack: SocketAck<DmReadResult>) => void) => void
  /** Phase 16: start or stop the caller's typing indicator in a direct conversation. */
  'dm:typing': (payload: DmTypingPayload, ack?: (ack: SocketAck<DmTypingAck>) => void) => void
  /** Phase 17: shared game lifecycle command for the caller's current room. */
  'game:command': (payload: GameCommandPayload, ack?: (ack: SocketAck<GameView>) => void) => void
  /** Phase 17: one player intention for the caller's own seat (adapter validates). */
  'game:action': (payload: GameActionPayload, ack?: (ack: SocketAck<GameView>) => void) => void
  /** Phase 17: recover the caller's room game view (idle when none). */
  'game:sync': (payload: GameSyncPayload, ack?: (ack: SocketAck<GameView>) => void) => void
  /** Phase 20: subscribe this socket to content-free owner-console change hints (admin cookie required). */
  'admin:subscribe': (
    payload: AdminSubscribePayload,
    ack?: (ack: SocketAck<AdminSubscribeResult>) => void,
  ) => void
}

export type InterServerEvents = Record<string, never>

export interface SocketData {
  requestId: string
  principal?: SocketPrincipal
}

export const SOCKET_PATH = '/socket.io'
export const API_PREFIX = '/api'

/** Client events Phase 11 knows how to answer (anything else is rejected). */
export const CLIENT_SOCKET_EVENTS: readonly string[] = [
  'transport:ping',
  'presence:heartbeat',
  'presence:sync',
  'queue:join',
  'queue:cancel',
  'room:snapshot',
  'chat:send',
  'moderation:sync',
  'room:send',
  'room:resume',
  'room:leave',
  'typing:start',
  'typing:stop',
  // Phase 16: account-only direct messages (never in PUBLIC_SOCKET_EVENTS).
  'dm:send',
  'dm:read',
  'dm:typing',
  // Phase 17: room game lifecycle for the caller's current room (members and guests).
  'game:command',
  'game:action',
  'game:sync',
  // Phase 20: owner-console live hints; the handler requires a valid admin session cookie.
  'admin:subscribe',
]

/**
 * Realtime limits (P11.02). Enforced by the API socket layer and mirrored by
 * the client provider (max payload, per-event flood windows, idempotency cache).
 */
export const SOCKET_LIMITS = {
  /** Engine-level max HTTP/WebSocket payload; larger frames close the socket. */
  maxPayloadBytes: 4096,
  /** Client events accepted per socket inside one rate-limit window. */
  eventsPerWindow: 120,
  /** Heartbeats accepted per socket inside one rate-limit window. */
  heartbeatsPerWindow: 30,
  /** Snapshot requests accepted per socket inside one rate-limit window. */
  syncsPerWindow: 12,
  /** Matchmaking actions (join/cancel/snapshot) accepted per socket per window. */
  queueEventsPerWindow: 60,
  /** Chat sends accepted per socket per window (spam throttling is separate). */
  chatEventsPerWindow: 30,
  /** Moderation state syncs accepted per socket per window. */
  moderationEventsPerWindow: 30,
  /** Room lifecycle events (resume, leave) accepted per socket per window. */
  roomEventsPerWindow: 30,
  /** Typing start/stop events accepted per socket per window. */
  typingEventsPerWindow: 60,
  /** Game lifecycle commands and player intentions accepted per socket per window. */
  gameEventsPerWindow: 120,
  /** Flood-control window (seconds). */
  windowSeconds: 60,
  /** Remembered idempotent responses per socket. */
  idempotencyEntries: 32,
  /** Lifetime of a remembered idempotent response (milliseconds). */
  idempotencyTtlMs: 60_000,
  /** Client heartbeat interval; the server advertises the exact lease TTL. */
  heartbeatIntervalMs: 20_000,
  /** Maximum friends returned in one scoped snapshot. */
  maxFriends: 500,
  /** Connection handshake timeout (milliseconds). */
  connectTimeoutMs: 10_000,
  /** Client reconnect backoff bounds (milliseconds). */
  reconnectDelayMinMs: 1_000,
  reconnectDelayMaxMs: 15_000,
  /** Consecutive failed attempts before the client marks the service unavailable. */
  attemptsBeforeUnavailable: 3,
} as const
