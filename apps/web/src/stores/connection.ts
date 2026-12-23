'use client'

import { create } from 'zustand'
import {
  SOCKET_LIMITS,
  presenceFriendsEventSchema,
  presenceSiteEventSchema,
  presenceSnapshotSchema,
  sessionRevokedEventSchema,
  typingUpdateEventSchema,
  type ChatMessageEvent,
  type ChatSendPayload,
  type ChatSendResult,
  type DmConversationEvent,
  type DmMessageEvent,
  type DmReadPayload,
  type DmReadResult,
  type DmSendPayload,
  type DmSendResult,
  type DmTypingAck,
  type DmTypingPayload,
  type GameActionBody,
  type GameActionPayload,
  type GameCommand,
  type GameCommandPayload,
  type GameSyncPayload,
  type GameTimeControl,
  type GameType,
  type GameView,
  type InviteUpdateEvent,
  type MatchFoundEvent,
  type NotificationChangedEvent,
  type NotificationView,
  type MatchmakingSnapshot,
  type ModerationState,
  type RoomEndedEvent,
  type RoomLeaveResult,
  type RoomMessageEvent,
  type RoomResume,
  type RoomResumePayload,
  type RoomSendPayload,
  type RoomSendResult,
  type RoomType,
  type SessionRevokedEvent,
  type SocketAck,
  type SocketErrorCode,
  type PresenceSnapshot,
  type TypingAck,
} from '@getconnected/contracts'
import { createAppSocket, type AppSocket } from '@/lib/socket-api'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { useModerationStore } from '@/stores/moderation'
import { usePresenceStore } from '@/stores/presence'
import { useSessionStore } from '@/stores/session'

/**
 * Realtime connection provider (Phase 11, P11.04; UI11).
 *
 * Owns the single Socket.IO connection for this tab:
 *
 *   - status: `idle` (not started / fixture page) -> `connecting` -> `connected`;
 *     a dropped transport moves to `reconnecting` while Socket.IO backs off,
 *     and to `unavailable` after `SOCKET_LIMITS.attemptsBeforeUnavailable`
 *     consecutive failures (that is the state screen 50 renders);
 *   - `online` mirrors the server's aggregate `presence:site` into the
 *     presence store (the footer count). Zero is a real value; `null` means
 *     no count is known yet, so no placeholder number is ever rendered;
 *   - `friends` holds only the scoped friend statuses the server sent this
 *     member (never a site-wide list);
 *   - `typing` holds per-conversation typing notices until `expiresAt`.
 *
 * Subscription hygiene: there is at most one socket, at most one heartbeat
 * interval and one set of window listeners; `start()` is idempotent, every
 * socket is replaced only after its listeners are removed, and callbacks from
 * a replaced socket are ignored.
 *
 * Session revocation (`session:revoked`): the socket is closed without
 * reconnecting on the stale credential, member-only state is cleared, the
 * session store refreshes from the server, and a fresh socket opens as
 * whatever principal remains (anonymous). A revoked, penalized or blocked
 * session therefore cannot regain access through reconnect.
 */

export type ConnectionStatus =
  'idle' | 'connecting' | 'connected' | 'reconnecting' | 'unavailable' | 'revoked'

export interface TypingEntry {
  readonly typers: readonly string[]
  readonly expiresAt: number
}

export interface ConnectionState {
  status: ConnectionStatus
  /** Last server-reported aggregate site count; null until a real count arrives. */
  online: number | null
  /** Server timestamp of the last aggregate event or snapshot. */
  siteAt: string | null
  /** True while last-known data is shown without a live channel. */
  stale: boolean
  /** Consecutive failed attempts since the last successful connection (capped). */
  failures: number
  /** True while a manual "Reconnect" attempt is in flight. */
  attempting: boolean
  /** Own live state from the latest snapshot; null for guests and anonymous visitors. */
  selfOnline: boolean | null
  /** Scoped friend statuses for the signed-in member (publicRef -> online). */
  friends: Readonly<Record<string, boolean>>
  friendsAt: string | null
  /** Active typing notices per conversation reference. */
  typing: Readonly<Record<string, TypingEntry>>
  /** Starts the provider once; repeated calls never open a second socket. */
  start: () => void
  /** Stops the provider and clears every realtime value (tests / unmount). */
  stop: () => void
  /** Forces an immediate fresh connection attempt (screen 50 "Reconnect"). */
  reconnectNow: () => void
  /** Requests a fresh aggregate + scoped snapshot (recovery hook). */
  requestSync: () => void
  /** Applies a validated `presence:site` event; returns false if malformed. */
  applySite: (payload: unknown) => boolean
  /** Applies a validated `presence:friends` event; returns false if malformed. */
  applyFriends: (payload: unknown) => boolean
  /** Applies a validated `presence:sync` acknowledgement; returns false if malformed. */
  applySnapshot: (payload: unknown) => boolean
  /** Applies a validated `typing:update` event; returns false if malformed. */
  applyTyping: (payload: unknown) => boolean
  /** Drops a typing notice only if it is still the one that expired. */
  expireTyping: (conversationRef: string, expiresAt: number) => void
  /** Handles a server revocation notice: closes, clears and re-authenticates. */
  markRevoked: (reason: SessionRevokedEvent['reason']) => void
}

function fixtureActive(): boolean {
  return readVisualQaFixture() !== null
}

function principalKey(): string {
  const session = useSessionStore.getState().session
  if (session.role === 'member') return `member:${session.user.publicRef}`
  if (session.role === 'guest') return `guest:${session.guest.nickname}`
  return 'anonymous'
}

let socket: AppSocket | null = null
let openedKey: string | null = null
let started = false
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let sessionUnsubscribe: (() => void) | null = null
let windowListenersAttached = false
const typingTimers = new Map<string, ReturnType<typeof setTimeout>>()
let requestCounter = 0

function nextRequestId(kind: string): string {
  requestCounter = (requestCounter + 1) % 1_000_000
  return `web-${kind}-${Date.now().toString(36)}-${requestCounter.toString(36)}`
}

function stopHeartbeat(): void {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }
}

function clearTypingTimers(): void {
  for (const timer of typingTimers.values()) clearTimeout(timer)
  typingTimers.clear()
}

// ------------------------------------------------------------- matchmaking
//
// The matchmaking store talks to the server through the same single socket.
// These helpers keep the socket itself private to this module: an ack always
// resolves (a missing ack within 8 s counts as UNAVAILABLE), and `match:found`
// notices are relayed to subscribers. Nothing here invents a state: every
// answer comes from a server acknowledgement or event.

/** Result of one matchmaking request over the socket. */
export type MatchmakingAckResult =
  | { readonly ok: true; readonly snapshot: MatchmakingSnapshot }
  | { readonly ok: false; readonly code: SocketErrorCode | 'UNAVAILABLE' }

type MatchFoundListener = (event: MatchFoundEvent) => void
const matchFoundListeners = new Set<MatchFoundListener>()

/** Relays `match:found` events of the current socket; returns an unsubscribe. */
export function onMatchFound(listener: MatchFoundListener): () => void {
  matchFoundListeners.add(listener)
  return () => {
    matchFoundListeners.delete(listener)
  }
}

const MATCHMAKING_ACK_TIMEOUT_MS = 8000

function matchmakingUnavailable(): Promise<MatchmakingAckResult> {
  return Promise.resolve({ ok: false as const, code: 'UNAVAILABLE' as const })
}

function toMatchmakingResult(
  ack: SocketAck<MatchmakingSnapshot> | undefined,
): MatchmakingAckResult {
  if (ack?.ok) return { ok: true, snapshot: ack.data }
  return { ok: false, code: ack?.error.code ?? 'UNAVAILABLE' }
}

/** Emits `queue:join` with a fresh request id and idempotency key. */
export function emitQueueJoin(roomType: RoomType): Promise<MatchmakingAckResult> {
  const current = socket
  if (!current || !current.connected) return matchmakingUnavailable()
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: MatchmakingAckResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(
      () => finish({ ok: false, code: 'UNAVAILABLE' }),
      MATCHMAKING_ACK_TIMEOUT_MS,
    )
    current.emit(
      'queue:join',
      { roomType, requestId: nextRequestId('join'), idempotencyKey: nextRequestId('joinkey') },
      (ack) => finish(toMatchmakingResult(ack)),
    )
  })
}

/** Emits `queue:cancel`: leaves the queue, a pending reservation or the room. */
export function emitQueueCancel(): Promise<MatchmakingAckResult> {
  const current = socket
  if (!current || !current.connected) return matchmakingUnavailable()
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: MatchmakingAckResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(
      () => finish({ ok: false, code: 'UNAVAILABLE' }),
      MATCHMAKING_ACK_TIMEOUT_MS,
    )
    current.emit(
      'queue:cancel',
      { requestId: nextRequestId('cancel'), idempotencyKey: nextRequestId('cancelkey') },
      (ack) => finish(toMatchmakingResult(ack)),
    )
  })
}

/** Emits `room:snapshot`: the recovery path that reports the caller's real state. */
export function emitRoomSnapshot(): Promise<MatchmakingAckResult> {
  const current = socket
  if (!current || !current.connected) return matchmakingUnavailable()
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: MatchmakingAckResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(
      () => finish({ ok: false, code: 'UNAVAILABLE' }),
      MATCHMAKING_ACK_TIMEOUT_MS,
    )
    current.emit('room:snapshot', { requestId: nextRequestId('snap') }, (ack) => {
      finish(toMatchmakingResult(ack))
    })
  })
}

// --------------------------------------------------------------- moderation
//
// Phase 13: the moderation store is fed by `moderation:state` and
// `moderation:warning` events on the same single socket. `moderation:sync`
// asks the server for the caller's authoritative state after a refresh, on
// reconnect or when a countdown reaches zero.

export type ModerationSyncResult =
  | { readonly ok: true; readonly state: ModerationState }
  | { readonly ok: false; readonly code: SocketErrorCode | 'UNAVAILABLE' }

type ChatMessageListener = (event: ChatMessageEvent) => void
const chatMessageListeners = new Set<ChatMessageListener>()

/** Relays `chat:message` events of the current socket; returns an unsubscribe. */
export function onChatMessage(listener: ChatMessageListener): () => void {
  chatMessageListeners.add(listener)
  return () => {
    chatMessageListeners.delete(listener)
  }
}

/** Emits `moderation:sync` and applies the acknowledged state. */
export function emitModerationSync(): Promise<ModerationSyncResult> {
  const current = socket
  if (!current || !current.connected) {
    useModerationStore.getState().markUnavailable()
    return Promise.resolve({ ok: false as const, code: 'UNAVAILABLE' as const })
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: ModerationSyncResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(
      () => finish({ ok: false, code: 'UNAVAILABLE' }),
      MATCHMAKING_ACK_TIMEOUT_MS,
    )
    current.emit('moderation:sync', { requestId: nextRequestId('mod') }, (ack) => {
      if (socket !== current) {
        finish({ ok: false, code: 'UNAVAILABLE' })
        return
      }
      if (ack?.ok) {
        useModerationStore.getState().applyState(ack.data)
        finish({ ok: true, state: ack.data })
        return
      }
      finish({ ok: false, code: ack?.error.code ?? 'UNAVAILABLE' })
    })
  })
}

export type ChatSendAckResult =
  | { readonly ok: true; readonly data: ChatSendResult }
  | { readonly ok: false; readonly code: SocketErrorCode | 'UNAVAILABLE' }

/** Emits `chat:send`; every send is moderated before it can reach a peer. */
export function emitChatSend(payload: ChatSendPayload): Promise<ChatSendAckResult> {
  const current = socket
  if (!current || !current.connected) {
    return Promise.resolve({ ok: false as const, code: 'UNAVAILABLE' as const })
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: ChatSendAckResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(
      () => finish({ ok: false, code: 'UNAVAILABLE' }),
      MATCHMAKING_ACK_TIMEOUT_MS,
    )
    current.emit('chat:send', payload, (ack) => {
      if (ack?.ok) finish({ ok: true, data: ack.data })
      else finish({ ok: false, code: ack?.error.code ?? 'UNAVAILABLE' })
    })
  })
}

// ----------------------------------------------------------------- room chat
//
// Phase 14: the room stream talks to the server through the same single
// socket. Every request resolves through an acknowledgement (8 s timeout =>
// UNAVAILABLE); `message:created` and `room:ended` are relayed to subscribers
// after schema validation in the room-chat store.

export type RoomAck<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly code: SocketErrorCode | 'UNAVAILABLE' }

type RoomMessageListener = (event: RoomMessageEvent) => void
type RoomEndedListener = (event: RoomEndedEvent) => void
const roomMessageListeners = new Set<RoomMessageListener>()
const roomEndedListeners = new Set<RoomEndedListener>()

/** Relays `message:created` events of the current socket; returns an unsubscribe. */
export function onRoomMessageCreated(listener: RoomMessageListener): () => void {
  roomMessageListeners.add(listener)
  return () => {
    roomMessageListeners.delete(listener)
  }
}

/** Relays `room:ended` notices of the current socket; returns an unsubscribe. */
export function onRoomEndedNotice(listener: RoomEndedListener): () => void {
  roomEndedListeners.add(listener)
  return () => {
    roomEndedListeners.delete(listener)
  }
}

/** True while the single realtime socket is connected (used to gate sends). */
export function isRealtimeConnected(): boolean {
  return socket !== null && socket.connected
}

/** Unique enough client-side message ids (8-64 URL-safe characters). */
export function newClientMessageId(): string {
  requestCounter = (requestCounter + 1) % 1_000_000
  return `m-${Date.now().toString(36)}-${requestCounter.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`
}

function emitRoomRequest<T>(
  event: 'room:send' | 'room:resume' | 'room:leave',
  payload: unknown,
): Promise<RoomAck<T>> {
  const current = socket
  if (!current || !current.connected) {
    return Promise.resolve({ ok: false as const, code: 'UNAVAILABLE' as const })
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: RoomAck<T>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(
      () => finish({ ok: false, code: 'UNAVAILABLE' }),
      MATCHMAKING_ACK_TIMEOUT_MS,
    )
    // One untyped emit bridge: each event keeps its typed public wrapper below.
    const done = (ack: SocketAck<unknown> | undefined) => {
      if (socket !== current) {
        finish({ ok: false, code: 'UNAVAILABLE' })
        return
      }
      if (ack?.ok) finish({ ok: true, data: ack.data as T })
      else finish({ ok: false, code: ack?.error.code ?? 'UNAVAILABLE' })
    }
    const send = current.emit.bind(current) as unknown as (
      name: string,
      body: unknown,
      ack: (ack: SocketAck<unknown>) => void,
    ) => void
    send(event, payload, done)
  })
}

/** Emits `room:send`: moderation first, then a server sequence number. */
export function emitRoomSend(payload: RoomSendPayload): Promise<RoomAck<RoomSendResult>> {
  return emitRoomRequest<RoomSendResult>('room:send', payload)
}

/** Emits `room:resume`: the room plus the messages after `afterSeq` (members only). */
export function emitRoomResume(
  payload: Omit<RoomResumePayload, 'requestId'>,
): Promise<RoomAck<RoomResume>> {
  return emitRoomRequest<RoomResume>('room:resume', {
    ...payload,
    requestId: nextRequestId('resume'),
  })
}

/** Emits `room:leave`: ends the room for everyone (default leave policy). */
export function emitRoomLeave(roomId: string): Promise<RoomAck<RoomLeaveResult>> {
  return emitRoomRequest<RoomLeaveResult>('room:leave', {
    roomId,
    requestId: nextRequestId('leave'),
    idempotencyKey: nextRequestId('leavekey'),
  })
}

// ---------------------------------------------------- private messages (Phase 16)
//
// Direct messages, scoped notifications and friend-room invitations share the
// same socket. Emitters resolve through an acknowledgement (8 s timeout =>
// UNAVAILABLE); server pushes are relayed to subscribers after the socket
// layer has already authorised the recipient.

export type DmSendAckResult =
  | { readonly ok: true; readonly data: DmSendResult }
  | { readonly ok: false; readonly code: SocketErrorCode | 'UNAVAILABLE' }

export type DmReadAckResult =
  | { readonly ok: true; readonly data: DmReadResult }
  | { readonly ok: false; readonly code: SocketErrorCode | 'UNAVAILABLE' }

type DmMessageListener = (event: DmMessageEvent) => void
type DmConversationListener = (event: DmConversationEvent) => void
type NotificationNewListener = (notification: NotificationView) => void
type NotificationChangedListener = (event: NotificationChangedEvent) => void
type InviteUpdateListener = (invite: InviteUpdateEvent) => void
const dmMessageListeners = new Set<DmMessageListener>()
const dmConversationListeners = new Set<DmConversationListener>()
const notificationNewListeners = new Set<NotificationNewListener>()
const notificationChangedListeners = new Set<NotificationChangedListener>()
const inviteUpdateListeners = new Set<InviteUpdateListener>()

function relay<T>(listeners: Set<(value: T) => void>, value: T): void {
  for (const listener of listeners) {
    try {
      listener(value)
    } catch {
      // A subscriber error never breaks the socket.
    }
  }
}

/** Relays `dm:message` events (the caller's own rooms only); returns an unsubscribe. */
export function onDmMessage(listener: DmMessageListener): () => void {
  dmMessageListeners.add(listener)
  return () => {
    dmMessageListeners.delete(listener)
  }
}

/** Relays personalized inbox row updates (`dm:conversation`). */
export function onDmConversation(listener: DmConversationListener): () => void {
  dmConversationListeners.add(listener)
  return () => {
    dmConversationListeners.delete(listener)
  }
}

/** Relays `notification:new` (one scoped notification for this member). */
export function onNotificationNew(listener: NotificationNewListener): () => void {
  notificationNewListeners.add(listener)
  return () => {
    notificationNewListeners.delete(listener)
  }
}

/** Relays `notification:changed` (authoritative unread count for this member). */
export function onNotificationChanged(listener: NotificationChangedListener): () => void {
  notificationChangedListeners.add(listener)
  return () => {
    notificationChangedListeners.delete(listener)
  }
}

/** Relays `invite:update` (personalized friend-room invitation view). */
export function onInviteUpdate(listener: InviteUpdateListener): () => void {
  inviteUpdateListeners.add(listener)
  return () => {
    inviteUpdateListeners.delete(listener)
  }
}

/** Result of a `game:*` acknowledgement: the caller's fresh GameView or a refusal code. */
export type GameAckResult =
  | { readonly ok: true; readonly data: GameView }
  | { readonly ok: false; readonly code: SocketErrorCode | 'UNAVAILABLE' }

type GameUpdateListener = (view: GameView) => void
const gameUpdateListeners = new Set<GameUpdateListener>()

/** Relays `game:update` (the caller's room game view, personalized for them). */
export function onGameUpdate(listener: GameUpdateListener): () => void {
  gameUpdateListeners.add(listener)
  return () => {
    gameUpdateListeners.delete(listener)
  }
}

/**
 * Emits `game:sync`: asks for the room's current game view (idle when none).
 * The ack carries the same view the server would have pushed.
 */
export function emitGameSync(roomId: string): Promise<GameAckResult> {
  const payload: GameSyncPayload = { requestId: nextRequestId('gamesync'), roomId }
  return emitDmAck<GameView>('game:sync', payload)
}

/**
 * Emits `game:command`: INVITE / ACCEPT / DECLINE / CANCEL / REMATCH / RESIGN.
 * `idempotencyKey` lets a retried click replay the first decision.
 */
export function emitGameCommand(input: {
  roomId: string
  command: GameCommand
  gameType?: GameType
  /** Chess time control proposed with INVITE or REMATCH; `null` is untimed. */
  timeControl?: GameTimeControl | null
  idempotencyKey?: string
}): Promise<GameAckResult> {
  const payload: GameCommandPayload = {
    requestId: nextRequestId('gamecmd'),
    idempotencyKey: input.idempotencyKey ?? nextRequestId('gamekey'),
    roomId: input.roomId,
    command: input.command,
    ...(input.gameType ? { gameType: input.gameType } : {}),
    ...(input.timeControl !== undefined ? { timeControl: input.timeControl } : {}),
  }
  return emitDmAck<GameView>('game:command', payload)
}

/**
 * Emits `game:action`: one intention for the caller's own seat. There is no
 * seat field on purpose - the server always uses the authenticated caller's
 * seat and refuses stale versions, replayed action ids and illegal moves.
 */
export function emitGameAction(input: {
  roomId: string
  gameId: string
  version: number
  actionId: string
  action: GameActionBody
}): Promise<GameAckResult> {
  const payload: GameActionPayload = {
    requestId: nextRequestId('gameact'),
    idempotencyKey: input.actionId,
    roomId: input.roomId,
    gameId: input.gameId,
    version: input.version,
    actionId: input.actionId,
    action: input.action,
  }
  return emitDmAck<GameView>('game:action', payload)
}

function emitDmAck<T>(
  event: 'dm:send' | 'dm:read' | 'game:sync' | 'game:command' | 'game:action',
  payload: unknown,
): Promise<{ ok: true; data: T } | { ok: false; code: SocketErrorCode | 'UNAVAILABLE' }> {
  const current = socket
  if (!current || !current.connected) {
    return Promise.resolve({ ok: false as const, code: 'UNAVAILABLE' as const })
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = (
      result: { ok: true; data: T } | { ok: false; code: SocketErrorCode | 'UNAVAILABLE' },
    ) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(
      () => finish({ ok: false, code: 'UNAVAILABLE' }),
      MATCHMAKING_ACK_TIMEOUT_MS,
    )
    const send = current.emit.bind(current) as unknown as (
      name: string,
      body: unknown,
      ack: (ack: SocketAck<unknown>) => void,
    ) => void
    send(event, payload, (ack) => {
      if (socket !== current) {
        finish({ ok: false, code: 'UNAVAILABLE' })
        return
      }
      if (ack?.ok) finish({ ok: true, data: ack.data as T })
      else finish({ ok: false, code: ack?.error.code ?? 'UNAVAILABLE' })
    })
  })
}

/** Emits `dm:send`: authorised for accepted friends, moderated, then stored once. */
export function emitDmSend(input: {
  conversationRef: string
  clientMessageId: string
  body: string
  idempotencyKey?: string
}): Promise<DmSendAckResult> {
  const payload: DmSendPayload = {
    requestId: nextRequestId('dm'),
    idempotencyKey: input.idempotencyKey ?? nextRequestId('dmkey'),
    conversationRef: input.conversationRef,
    clientMessageId: input.clientMessageId,
    body: input.body,
  }
  return emitDmAck<DmSendResult>('dm:send', payload)
}

/** Emits `dm:read`: advances the caller's read cursor in one conversation. */
export function emitDmRead(
  conversationRef: string,
  lastReadMessageRef?: string,
): Promise<DmReadAckResult> {
  const payload: DmReadPayload = {
    requestId: nextRequestId('dmread'),
    conversationRef,
    ...(lastReadMessageRef ? { lastReadMessageRef } : {}),
  }
  return emitDmAck<DmReadResult>('dm:read', payload)
}

/** Emits `dm:typing` (fire and forget; the other participant alone sees it). */
export function emitDmTyping(conversationRef: string, typing: boolean): void {
  const current = socket
  if (!current || !current.connected) return
  const payload: DmTypingPayload = {
    requestId: nextRequestId(typing ? 'dmtype' : 'dmstop'),
    conversationRef,
    typing,
  }
  current.emit('dm:typing', payload, (_ack: SocketAck<DmTypingAck>) => {
    void _ack
  })
}

/** Emits `typing:start` or `typing:stop` (fire and forget; the ack is ignored). */
export function emitTyping(roomId: string, typing: boolean): void {
  const current = socket
  if (!current || !current.connected) return
  const payload = { roomId, requestId: nextRequestId(typing ? 'typestart' : 'typestop') }
  current.emit(typing ? 'typing:start' : 'typing:stop', payload, (_ack: SocketAck<TypingAck>) => {
    void _ack
  })
}

function emitSync(): void {
  const current = socket
  if (!current || !current.connected) return
  const requestId = nextRequestId('sync')
  current.emit('presence:sync', { requestId }, (ack: SocketAck<PresenceSnapshot>) => {
    if (socket !== current) return
    // A refused snapshot is not applied; SESSION_REVOKED is followed by the
    // server's session:revoked notice and disconnect, so nothing is forced here.
    if (ack?.ok) useConnectionStore.getState().applySnapshot(ack.data)
  })
}

function emitHeartbeat(): void {
  const current = socket
  if (!current || !current.connected) return
  const requestId = nextRequestId('beat')
  current.emit('presence:heartbeat', { requestId, clientAt: Date.now() }, (ack) => {
    if (socket !== current) return
    if (ack?.ok) {
      // The heartbeat acknowledgement also carries the aggregate; applying it
      // keeps the count fresh even if a broadcast was missed.
      useConnectionStore.setState({ online: ack.data.online })
      usePresenceStore.getState().setOnline(ack.data.online)
    }
  })
}

function startHeartbeat(): void {
  stopHeartbeat()
  heartbeatTimer = setInterval(emitHeartbeat, SOCKET_LIMITS.heartbeatIntervalMs)
}

function wireSocket(s: AppSocket): void {
  const isCurrent = () => socket === s

  s.on('connect', () => {
    if (!isCurrent()) return
    useConnectionStore.setState({
      status: 'connected',
      stale: false,
      failures: 0,
      attempting: false,
    })
    startHeartbeat()
    // Snapshot recovery hook: the first message after every (re)connect.
    emitSync()
  })

  s.on('disconnect', (reason) => {
    if (!isCurrent()) return
    stopHeartbeat()
    // A client-initiated close (replacement or stop) is not a drop.
    if (reason === 'io client disconnect') return
    useConnectionStore.setState({ status: 'reconnecting', stale: true })
  })

  s.on('connect_error', () => {
    if (!isCurrent()) return
    stopHeartbeat()
    const failures = Math.min(
      useConnectionStore.getState().failures + 1,
      SOCKET_LIMITS.attemptsBeforeUnavailable,
    )
    useConnectionStore.setState({
      failures,
      attempting: false,
      stale: true,
      status: failures >= SOCKET_LIMITS.attemptsBeforeUnavailable ? 'unavailable' : 'reconnecting',
    })
  })

  s.on('presence:site', (payload) => {
    if (!isCurrent()) return
    useConnectionStore.getState().applySite(payload)
  })

  s.on('presence:friends', (payload) => {
    if (!isCurrent()) return
    useConnectionStore.getState().applyFriends(payload)
  })

  s.on('typing:update', (payload) => {
    if (!isCurrent()) return
    useConnectionStore.getState().applyTyping(payload)
  })

  s.on('dm:message', (payload) => {
    if (!isCurrent()) return
    relay(dmMessageListeners, payload)
  })

  s.on('dm:conversation', (payload) => {
    if (!isCurrent()) return
    relay(dmConversationListeners, payload)
  })

  s.on('notification:new', (payload) => {
    if (!isCurrent()) return
    relay(notificationNewListeners, payload)
  })

  s.on('notification:changed', (payload) => {
    if (!isCurrent()) return
    relay(notificationChangedListeners, payload)
  })

  s.on('invite:update', (payload) => {
    if (!isCurrent()) return
    relay(inviteUpdateListeners, payload)
  })

  s.on('game:update', (payload) => {
    if (!isCurrent()) return
    relay(gameUpdateListeners, payload)
  })

  s.on('match:found', (payload) => {
    if (!isCurrent()) return
    for (const listener of matchFoundListeners) {
      try {
        listener(payload)
      } catch {
        // A subscriber error never breaks the socket.
      }
    }
  })

  s.on('moderation:state', (payload) => {
    if (!isCurrent()) return
    useModerationStore.getState().applyState(payload)
  })

  s.on('moderation:warning', (payload) => {
    if (!isCurrent()) return
    useModerationStore.getState().applyWarning(payload)
  })

  s.on('chat:message', (payload) => {
    if (!isCurrent()) return
    for (const listener of chatMessageListeners) {
      try {
        listener(payload)
      } catch {
        // A subscriber error never breaks the socket.
      }
    }
  })

  s.on('message:created', (payload) => {
    if (!isCurrent()) return
    for (const listener of roomMessageListeners) {
      try {
        listener(payload)
      } catch {
        // A subscriber error never breaks the socket.
      }
    }
  })

  s.on('room:ended', (payload) => {
    if (!isCurrent()) return
    for (const listener of roomEndedListeners) {
      try {
        listener(payload)
      } catch {
        // A subscriber error never breaks the socket.
      }
    }
  })

  s.on('session:revoked', (payload) => {
    if (!isCurrent()) return
    const parsed = sessionRevokedEventSchema.safeParse(payload)
    useConnectionStore
      .getState()
      .markRevoked(parsed.success ? parsed.data.reason : 'session_expired')
  })
}

function closeSocket(): void {
  stopHeartbeat()
  const previous = socket
  socket = null
  openedKey = null
  if (previous) {
    // Listeners go first: closing must not feed back into the state machine.
    previous.removeAllListeners()
    previous.disconnect()
  }
}

function openSocket(force: boolean): void {
  if (fixtureActive()) return
  const key = principalKey()
  if (socket && openedKey === key && !force) {
    if (!socket.connected) socket.connect()
    return
  }
  closeSocket()
  const next = createAppSocket()
  socket = next
  openedKey = key
  wireSocket(next)
  useConnectionStore.setState((state) => ({
    // A manual retry keeps the unavailable boundary on screen until the
    // attempt actually succeeds; other opens show the connecting state.
    status:
      force && state.status === 'unavailable'
        ? 'unavailable'
        : state.failures > 0
          ? 'reconnecting'
          : 'connecting',
  }))
  next.connect()
}

function manualReconnect(): void {
  if (!started || fixtureActive()) return
  useConnectionStore.setState({ attempting: true })
  openSocket(true)
}

function onOnline(): void {
  if (!started || fixtureActive()) return
  if (socket?.connected) emitSync()
  else manualReconnect()
}

function onVisibility(): void {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
  if (!started || fixtureActive()) return
  if (socket?.connected) emitSync()
  else if (socket) manualReconnect()
}

function attachWindowListeners(): void {
  if (windowListenersAttached || typeof window === 'undefined') return
  windowListenersAttached = true
  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onVisibility)
}

function detachWindowListeners(): void {
  if (!windowListenersAttached || typeof window === 'undefined') return
  windowListenersAttached = false
  window.removeEventListener('online', onOnline)
  document.removeEventListener('visibilitychange', onVisibility)
}

function onSessionChange(): void {
  if (!started || fixtureActive()) return
  // A sign-in, sign-out or guest change alters the principal the handshake
  // carries, so the socket must be re-opened with the new credential.
  if (!socket || principalKey() !== openedKey) openSocket(false)
}

export const useConnectionStore = create<ConnectionState>((set, get) => ({
  status: 'idle',
  online: null,
  siteAt: null,
  stale: false,
  failures: 0,
  attempting: false,
  selfOnline: null,
  friends: {},
  friendsAt: null,
  typing: {},

  start: () => {
    if (started) return
    started = true
    if (typeof window === 'undefined' || fixtureActive()) return
    sessionUnsubscribe = useSessionStore.subscribe(onSessionChange)
    attachWindowListeners()
    openSocket(false)
  },

  stop: () => {
    started = false
    closeSocket()
    stopHeartbeat()
    clearTypingTimers()
    sessionUnsubscribe?.()
    sessionUnsubscribe = null
    detachWindowListeners()
    set({
      status: 'idle',
      online: null,
      siteAt: null,
      stale: false,
      failures: 0,
      attempting: false,
      selfOnline: null,
      friends: {},
      friendsAt: null,
      typing: {},
    })
    usePresenceStore.getState().setOnline(null)
    useModerationStore.getState().reset()
  },

  reconnectNow: () => {
    if (fixtureActive()) {
      set({ attempting: false })
      return
    }
    if (!started) {
      // Screen 50 can be opened directly (/connection) before the provider
      // started: begin the provider and show the busy state on the button.
      get().start()
      if (socket) set({ attempting: true })
      return
    }
    manualReconnect()
  },

  requestSync: () => {
    emitSync()
  },

  applySite: (payload) => {
    const parsed = presenceSiteEventSchema.safeParse(payload)
    if (!parsed.success) return false
    set({ online: parsed.data.online, siteAt: parsed.data.at })
    usePresenceStore.getState().setOnline(parsed.data.online)
    return true
  },

  applyFriends: (payload) => {
    const parsed = presenceFriendsEventSchema.safeParse(payload)
    if (!parsed.success) return false
    const friends: Record<string, boolean> = {}
    for (const friend of parsed.data.friends) friends[friend.publicRef] = friend.online
    set({ friends, friendsAt: parsed.data.at })
    return true
  },

  applySnapshot: (payload) => {
    const parsed = presenceSnapshotSchema.safeParse(payload)
    if (!parsed.success) return false
    const snapshot = parsed.data
    const friends: Record<string, boolean> = {}
    for (const friend of snapshot.friends) friends[friend.publicRef] = friend.online
    set({
      online: snapshot.online,
      siteAt: snapshot.at,
      selfOnline: snapshot.self ? snapshot.self.online : null,
      friends,
      friendsAt: snapshot.at,
    })
    usePresenceStore.getState().setOnline(snapshot.online)
    return true
  },

  applyTyping: (payload) => {
    const parsed = typingUpdateEventSchema.safeParse(payload)
    if (!parsed.success) return false
    const { conversationRef, typers, expiresAt } = parsed.data
    const existing = typingTimers.get(conversationRef)
    if (existing) {
      clearTimeout(existing)
      typingTimers.delete(conversationRef)
    }
    const delay = expiresAt - Date.now()
    if (typers.length === 0 || delay <= 0) {
      const next = { ...get().typing }
      delete next[conversationRef]
      set({ typing: next })
      return true
    }
    set({ typing: { ...get().typing, [conversationRef]: { typers, expiresAt } } })
    const timer = setTimeout(
      () => {
        typingTimers.delete(conversationRef)
        useConnectionStore.getState().expireTyping(conversationRef, expiresAt)
      },
      Math.min(delay + 25, 2_147_000_000),
    )
    typingTimers.set(conversationRef, timer)
    return true
  },

  expireTyping: (conversationRef, expiresAt) => {
    const current = get().typing[conversationRef]
    if (!current || current.expiresAt !== expiresAt) return
    const next = { ...get().typing }
    delete next[conversationRef]
    set({ typing: next })
  },

  markRevoked: (reason) => {
    void reason
    closeSocket()
    clearTypingTimers()
    set({
      status: 'revoked',
      stale: true,
      attempting: false,
      failures: 0,
      online: null,
      siteAt: null,
      selfOnline: null,
      friends: {},
      friendsAt: null,
      typing: {},
    })
    usePresenceStore.getState().setOnline(null)
    // Re-read the cookie session from the server, then reconnect as whatever
    // principal is left (anonymous after a logout or reset). The stale cookie
    // is refused at the handshake even if this refresh cannot reach the API.
    void useSessionStore
      .getState()
      .refresh()
      .finally(() => {
        if (started && !fixtureActive() && !socket) openSocket(false)
      })
  },
}))

/**
 * Live online flag for a member's avatar dot. Falls back to the server-loaded
 * presence when the realtime channel has no entry for that member (guests and
 * anonymous visitors never receive scoped friend statuses).
 */
export function useLiveOnline(publicRef: string | null | undefined, fallback: boolean): boolean {
  const live = useConnectionStore((state) => (publicRef ? state.friends[publicRef] : undefined))
  return live ?? fallback
}

/** Live own online flag for the signed-in member's own avatar dot. */
export function useSelfOnline(fallback: boolean): boolean {
  const live = useConnectionStore((state) => state.selfOnline)
  return live ?? fallback
}
