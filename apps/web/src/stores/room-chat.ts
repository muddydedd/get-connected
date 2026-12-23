'use client'

import { create } from 'zustand'
import {
  ROOM_TYPING_TTL_MS,
  normalizeDraft,
  roomEndedEventSchema,
  roomMessageEventSchema,
  roomResumeSchema,
  type RoomEndedEvent,
  type RoomMember,
  type RoomMessageEvent,
  type RoomResume,
  type RoomSnapshot,
  type SocketErrorCode,
} from '@getconnected/contracts'
import {
  emitRoomLeave,
  emitRoomResume,
  emitRoomSend,
  isRealtimeConnected,
  newClientMessageId,
  onRoomEndedNotice,
  onRoomMessageCreated,
  useConnectionStore,
} from '@/stores/connection'
import { useMatchmakingStore } from '@/stores/matchmaking'

/**
 * Room chat store (Phase 14, P14.03/P14.04).
 *
 * Mirrors only what the server delivered for the room this tab has open:
 *
 *  - `sync(roomId)` sends `room:resume`; the ack carries the room, the caller's
 *    own member view, the missed slice of the bounded buffer (`seq > afterSeq`),
 *    the room's `lastSeq` and the nicknames currently typing. It is the
 *    recovery path after a reload AND after every reconnect, so a reconnect
 *    gap is filled from the buffer instead of being guessed.
 *  - `applyMessage` ingests `message:created` in server sequence order. It is
 *    idempotent by `messageId` (a retry ack and the broadcast reconcile into
 *    one bubble) and refuses messages for another room.
 *  - `send` shows the draft immediately as `pending`, then `sent` (with its
 *    server sequence number) or `failed` with the refusal code. The text of a
 *    failed message never left this tab; `retry` re-sends the same client
 *    message id so the server replays its first decision instead of counting
 *    a second strike.
 *  - `ended` is set by `room:ended` (leave, penalty, block, reconnect timeout)
 *    or by the caller's own `leave`; afterwards nothing more is sent.
 *  - `unread` counts incoming messages that arrived while the reader was not
 *    following the bottom of the stream; `markRead()` clears it.
 */

export type RoomMessageStatus = 'sent' | 'pending' | 'failed'

export interface RoomChatMessage {
  /** Stable key: the message id (server `messageId` === `clientMessageId`). */
  readonly clientKey: string
  readonly messageId: string
  /** Server sequence number; null while pending or failed. */
  readonly seq: number | null
  readonly sender: RoomMember
  readonly body: string
  readonly sentAt: string | null
  readonly status: RoomMessageStatus
  readonly mine: boolean
  /** Refusal code of a failed send (`MESSAGE_BLOCKED`, `UNAVAILABLE`, ...). */
  readonly errorCode?: SocketErrorCode | 'UNAVAILABLE'
}

export type RoomChatErrorCode = SocketErrorCode | 'UNAVAILABLE'

export interface RoomChatState {
  roomId: string | null
  room: RoomSnapshot | null
  self: RoomMember | null
  messages: readonly RoomChatMessage[]
  lastSeq: number
  syncing: boolean
  /** Last fatal error of `sync` / `send` / `leave` (cleared by the next success). */
  error: RoomChatErrorCode | null
  ended: RoomEndedEvent | null
  /** Sound preference (the "mute" toggle). Persisted per browser. */
  soundOn: boolean
  /** True while the reader is at the bottom with the tab visible. */
  following: boolean
  unread: number
  /** Recovery: fetches the room and the messages after the last seen sequence. */
  sync: (roomId: string, options?: { afterSeq?: number }) => Promise<RoomChatErrorCode | null>
  /** Applies a validated `room:resume` acknowledgement. */
  applyResume: (payload: unknown) => boolean
  /** Applies a validated `message:created` event; false when ignored/malformed. */
  applyMessage: (payload: unknown) => boolean
  /** Applies a validated `room:ended` notice for the open room. */
  applyEnded: (payload: unknown) => boolean
  /** Sends a draft (pending -> sent/failed); empty drafts are ignored. */
  send: (draft: string) => Promise<boolean>
  /** Re-sends a failed message with the same client message id. */
  retry: (messageId: string) => Promise<boolean>
  /** Drops a failed message from the local stream (nothing was delivered). */
  discard: (messageId: string) => void
  /** Ends the room for everyone (`room:leave`, default leave policy). */
  leave: () => Promise<boolean>
  /** Leaves the open room's client state (page unmount / navigation). */
  close: () => void
  /** Clears every value (revocation, sign-out, tests). */
  reset: () => void
  setFollowing: (following: boolean) => void
  markRead: () => void
  setSoundOn: (on: boolean) => void
}

const SOUND_KEY = 'gc:room:sound'
let sendAttemptCounter = 0

function readSoundPreference(): boolean {
  if (typeof window === 'undefined') return true
  try {
    return window.localStorage.getItem(SOUND_KEY) !== 'off'
  } catch {
    return true
  }
}

function writeSoundPreference(on: boolean): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(SOUND_KEY, on ? 'on' : 'off')
  } catch {
    // Storage unavailable (private mode): the preference stays in memory.
  }
}

/** Same person on the server: members by publicRef, guests by guestId. */
export function sameRoomMember(
  a: RoomMember | null | undefined,
  b: RoomMember | null | undefined,
): boolean {
  if (!a || !b || a.kind !== b.kind) return false
  if (a.kind === 'member' && b.kind === 'member') return a.publicRef === b.publicRef
  if (a.kind === 'guest' && b.kind === 'guest') return a.guestId === b.guestId
  return false
}

/** Delivered messages in server sequence order, pending/failed after them. */
export function sortRoomMessages(messages: readonly RoomChatMessage[]): RoomChatMessage[] {
  return [...messages].sort((a, b) => {
    if (a.seq !== null && b.seq !== null) return a.seq - b.seq
    if (a.seq !== null) return -1
    if (b.seq !== null) return 1
    return 0
  })
}

function upsertDelivered(
  messages: readonly RoomChatMessage[],
  event: RoomMessageEvent,
  mine: boolean,
): RoomChatMessage[] {
  const existing = messages.find((message) => message.messageId === event.messageId)
  const delivered: RoomChatMessage = {
    clientKey: event.messageId,
    messageId: event.messageId,
    seq: event.seq,
    sender: event.sender,
    body: event.body,
    sentAt: event.sentAt,
    status: 'sent',
    mine: mine || (existing?.mine ?? false),
  }
  const next = existing
    ? messages.map((message) => (message.messageId === event.messageId ? delivered : message))
    : [...messages, delivered]
  return sortRoomMessages(next)
}

/** Pushes the server's typing snapshot into the shared connection store. */
function applyTypingSnapshot(roomId: string, typers: readonly string[], expiresAt: number): void {
  useConnectionStore.getState().applyTyping({
    conversationRef: roomId,
    typers: typers.slice(0, 4),
    expiresAt,
  })
}

const INITIAL = {
  roomId: null as string | null,
  room: null as RoomSnapshot | null,
  self: null as RoomMember | null,
  messages: [] as readonly RoomChatMessage[],
  lastSeq: 0,
  syncing: false,
  error: null as RoomChatErrorCode | null,
  ended: null as RoomEndedEvent | null,
  following: true,
  unread: 0,
}

export const useRoomChatStore = create<RoomChatState>((set, get) => ({
  ...INITIAL,
  soundOn: readSoundPreference(),

  sync: async (roomId, options) => {
    const current = get()
    const afterSeq = options?.afterSeq ?? (current.roomId === roomId ? current.lastSeq : 0)
    set({ syncing: true })
    const result = await emitRoomResume({ roomId, afterSeq })
    // A different room was opened while this request was in flight: drop it.
    if (get().roomId !== null && get().roomId !== roomId) {
      set({ syncing: false })
      return null
    }
    if (!result.ok) {
      set({ syncing: false, error: result.code })
      return result.code
    }
    get().applyResume(result.data)
    set({ syncing: false, error: null })
    return null
  },

  applyResume: (payload) => {
    const parsed = roomResumeSchema.safeParse(payload)
    if (!parsed.success) return false
    const data: RoomResume = parsed.data
    const roomId = data.room.roomId
    const current = get()
    // Only the messages that belong to the open room are merged. Local unsent
    // or failed drafts of this room stay where they are (after the delivered).
    let messages: RoomChatMessage[] = current.roomId === roomId ? [...current.messages] : []
    for (const incoming of data.messages) {
      const mine = sameRoomMember(data.self, incoming.sender)
      messages = upsertDelivered(messages, incoming, mine)
    }
    const lastSeq = Math.max(
      current.roomId === roomId ? current.lastSeq : 0,
      data.lastSeq,
      ...messages.map((message) => message.seq ?? 0),
    )
    set({
      roomId,
      room: data.room,
      self: data.self,
      messages,
      lastSeq,
      ended: current.roomId === roomId ? current.ended : null,
      error: null,
    })
    applyTypingSnapshot(roomId, data.typing, data.serverTime + ROOM_TYPING_TTL_MS)
    return true
  },

  applyMessage: (payload) => {
    const parsed = roomMessageEventSchema.safeParse(payload)
    if (!parsed.success) return false
    const event = parsed.data
    const current = get()
    if (current.roomId !== event.roomId || current.ended) return false
    const mine = sameRoomMember(current.self, event.sender)
    const known = current.messages.some((message) => message.messageId === event.messageId)
    const messages = upsertDelivered(current.messages, event, mine)
    const lastSeq = Math.max(current.lastSeq, event.seq)
    const unread = !mine && !known && !current.following ? current.unread + 1 : current.unread
    set({ messages, lastSeq, unread })
    return true
  },

  applyEnded: (payload) => {
    const parsed = roomEndedEventSchema.safeParse(payload)
    if (!parsed.success) return false
    const event = parsed.data
    const current = get()
    if (current.roomId !== event.roomId || current.ended) return false
    set({ ended: event, unread: 0, following: true })
    // Anything still pending can never be delivered: mark it failed honestly.
    set({
      messages: current.messages.map((message) =>
        message.status === 'pending'
          ? { ...message, status: 'failed', errorCode: 'ROOM_UNAVAILABLE' }
          : message,
      ),
    })
    return true
  },

  send: async (draft) => {
    const current = get()
    const { roomId, self, ended } = current
    const body = normalizeDraft(draft)
    if (!roomId || !self || ended || body.length === 0) return false
    const messageId = newClientMessageId()
    const pendingMessage: RoomChatMessage = {
      clientKey: messageId,
      messageId,
      seq: null,
      sender: self,
      body,
      sentAt: null,
      status: 'pending',
      mine: true,
    }
    set({ messages: sortRoomMessages([...current.messages, pendingMessage]) })
    return deliver(get, set, roomId, pendingMessage)
  },

  retry: async (messageId) => {
    const current = get()
    const { roomId, ended } = current
    const failed = current.messages.find((message) => message.messageId === messageId)
    if (!roomId || ended || !failed || failed.status !== 'failed') return false
    const pendingMessage: RoomChatMessage = {
      ...failed,
      status: 'pending',
      errorCode: undefined,
    }
    set({
      messages: current.messages.map((message) =>
        message.messageId === messageId ? pendingMessage : message,
      ),
    })
    return deliver(get, set, roomId, pendingMessage)
  },

  discard: (messageId) => {
    const current = get()
    const target = current.messages.find((message) => message.messageId === messageId)
    if (!target || target.status !== 'failed') return
    set({ messages: current.messages.filter((message) => message.messageId !== messageId) })
  },

  leave: async () => {
    const { roomId, self } = get()
    if (!roomId) return false
    const result = await emitRoomLeave(roomId)
    if (!result.ok) {
      set({ error: result.code })
      return false
    }
    get().applyEnded({
      roomId,
      reason: 'left',
      at: new Date().toISOString(),
      by: self,
    })
    return true
  },

  close: () => {
    set({ ...INITIAL, error: null })
  },

  reset: () => {
    set({ ...INITIAL })
  },

  setFollowing: (following) => {
    if (get().following === following) return
    set(following ? { following, unread: 0 } : { following })
  },

  markRead: () => {
    if (get().unread !== 0) set({ unread: 0 })
  },

  setSoundOn: (on) => {
    writeSoundPreference(on)
    set({ soundOn: on })
  },
}))

/**
 * Sends (or re-sends) one message and folds the acknowledgement back into the
 * stream. A retry keeps the same client message id, so the server replays the
 * first decision (same sequence number, no second lifeline, no second
 * delivery) and the broadcast + ack reconcile into a single bubble.
 */
async function deliver(
  get: () => RoomChatState,
  set: (partial: Partial<RoomChatState>) => void,
  roomId: string,
  message: RoomChatMessage,
): Promise<boolean> {
  // Each attempt gets a fresh idempotency key (an in-flight retry within the
  // same millisecond must not collide); the clientMessageId stays the same so
  // the server replays the first decision for this message.
  sendAttemptCounter += 1
  const attempt = `${Date.now().toString(36)}-${sendAttemptCounter.toString(36)}`
  const result = await emitRoomSend({
    roomId,
    clientMessageId: message.messageId,
    body: message.body,
    idempotencyKey: `send-${message.messageId}-${attempt}`,
  })
  const current = get()
  if (current.roomId !== roomId) return false
  if (result.ok) {
    const existing = current.messages.find((item) => item.messageId === message.messageId)
    const mine = existing?.mine ?? true
    const resolved = upsertDelivered(
      current.messages,
      {
        roomId,
        seq: result.data.seq,
        messageId: result.data.messageId,
        sender: existing?.sender ?? message.sender,
        body: existing?.body ?? message.body,
        sentAt: result.data.sentAt,
      },
      mine,
    )
    set({ messages: resolved, lastSeq: Math.max(current.lastSeq, result.data.seq), error: null })
    return true
  }
  set({
    messages: current.messages.map((item) =>
      item.messageId === message.messageId
        ? { ...item, status: 'failed', errorCode: result.code }
        : item,
    ),
  })
  return false
}

// `message:created` pushed by the server while the socket is open.
onRoomMessageCreated((event) => {
  useRoomChatStore.getState().applyMessage(event)
})

// `room:ended`: the room is over for everyone (leave, penalty, block,
// timeout). The matchmaking view is re-synced so it stops claiming a room.
onRoomEndedNotice((event) => {
  useRoomChatStore.getState().applyEnded(event)
  if (useMatchmakingStore.getState().snapshot?.state === 'in_room') {
    void useMatchmakingStore.getState().sync()
  }
})

// A revoked session closes the socket: no room state may survive it.
useConnectionStore.subscribe((state, previous) => {
  if (state.status === 'revoked' && previous.status !== 'revoked') {
    useRoomChatStore.getState().reset()
  }
})

export { isRealtimeConnected }
