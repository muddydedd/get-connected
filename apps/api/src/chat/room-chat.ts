import {
  LIVE_TTL_SECONDS,
  ROOM_CHAT_BUFFER_MAX_MESSAGES,
  liveKeys,
  roomMessageEventSchema,
  type RoomMessageEvent,
} from '@getconnected/contracts'
import type { LiveState } from '../live-state.js'
import type { Logger } from '../logger.js'

/**
 * Bounded, short-lived room chat buffer (Phase 14, P14.03/P14.04).
 *
 * One JSON document per room at `liveKeys.roomChat(roomId)`:
 *
 *   { nextSeq: number, messages: RoomMessageEvent[] }
 *
 * - `nextSeq` starts at 1 and only ever grows, so sequence numbers are
 *   strictly increasing per room and never reused, even after the ring trims
 *   its oldest entries.
 * - At most ROOM_CHAT_BUFFER_MAX_MESSAGES (50) newest messages are kept.
 * - Every append refreshes the TTL (LIVE_TTL_SECONDS.roomChat = 30 min); the
 *   key is deleted when the room ends (`clear`), never written to SQL.
 * - Appends are serialised per room by `liveKeys.roomChatLock`, so two
 *   simultaneous sends from different members can never receive the same
 *   sequence number.
 * - Only current room members ever read it (`room:resume` checks membership
 *   through matchmaking first), so a newcomer can never be shown a previous
 *   person's chat.
 */

export interface RoomChatBuffer {
  nextSeq: number
  messages: RoomMessageEvent[]
}

export interface RoomChatService {
  /** Appends a message after the moderation gate and assigns its sequence. */
  append(roomId: string, message: Omit<RoomMessageEvent, 'seq'>): Promise<RoomMessageEvent>
  /** Finds a buffered message by client message id (idempotent retry replay). */
  find(roomId: string, messageId: string): Promise<RoomMessageEvent | null>
  /** Highest sequence number assigned so far (0 before the first message). */
  lastSeq(roomId: string): Promise<number>
  /** Messages with `seq > afterSeq`, oldest first, plus the room's lastSeq. */
  resume(
    roomId: string,
    afterSeq: number,
  ): Promise<{ messages: RoomMessageEvent[]; lastSeq: number }>
  /** Deletes the buffer (room ended, penalty, block, leave). */
  clear(roomId: string): Promise<void>
}

function parseBuffer(raw: string | null): RoomChatBuffer {
  if (!raw) return { nextSeq: 1, messages: [] }
  try {
    const value = JSON.parse(raw) as { nextSeq?: unknown; messages?: unknown }
    const nextSeq =
      typeof value.nextSeq === 'number' && Number.isInteger(value.nextSeq) && value.nextSeq >= 1
        ? value.nextSeq
        : 1
    const messages: RoomMessageEvent[] = []
    if (Array.isArray(value.messages)) {
      for (const item of value.messages) {
        const parsed = roomMessageEventSchema.safeParse(item)
        if (parsed.success) messages.push(parsed.data)
      }
    }
    return { nextSeq, messages }
  } catch {
    return { nextSeq: 1, messages: [] }
  }
}

export function createRoomChatService(options: {
  liveState: LiveState
  logger: Logger
}): RoomChatService {
  const { liveState, logger } = options

  async function read(roomId: string): Promise<RoomChatBuffer> {
    return parseBuffer(await liveState.get(liveKeys.roomChat(roomId)))
  }

  async function append(
    roomId: string,
    message: Omit<RoomMessageEvent, 'seq'>,
  ): Promise<RoomMessageEvent> {
    return liveState.withLock(
      liveKeys.roomChatLock(roomId),
      LIVE_TTL_SECONDS.roomChatLock,
      async () => {
        const buffer = await read(roomId)
        // Sequence numbers are per room and strictly increasing: max(nextSeq,
        // newest buffered + 1) repairs a buffer that was trimmed by hand.
        const newest = buffer.messages.at(-1)?.seq ?? 0
        const seq = Math.max(buffer.nextSeq, newest + 1)
        const stored: RoomMessageEvent = { ...message, seq }
        const messages = [...buffer.messages, stored].slice(-ROOM_CHAT_BUFFER_MAX_MESSAGES)
        const next: RoomChatBuffer = { nextSeq: seq + 1, messages }
        await liveState.set(
          liveKeys.roomChat(roomId),
          JSON.stringify(next),
          LIVE_TTL_SECONDS.roomChat,
        )
        logger.debug('room chat buffer appended', { roomId, seq, size: messages.length })
        return stored
      },
    )
  }

  async function find(roomId: string, messageId: string): Promise<RoomMessageEvent | null> {
    const buffer = await read(roomId)
    return buffer.messages.find((message) => message.messageId === messageId) ?? null
  }

  async function lastSeq(roomId: string): Promise<number> {
    const buffer = await read(roomId)
    return Math.max(buffer.nextSeq - 1, buffer.messages.at(-1)?.seq ?? 0)
  }

  async function resume(
    roomId: string,
    afterSeq: number,
  ): Promise<{ messages: RoomMessageEvent[]; lastSeq: number }> {
    const buffer = await read(roomId)
    return {
      messages: buffer.messages.filter((message) => message.seq > afterSeq),
      lastSeq: Math.max(buffer.nextSeq - 1, buffer.messages.at(-1)?.seq ?? 0),
    }
  }

  async function clear(roomId: string): Promise<void> {
    await liveState.del(liveKeys.roomChat(roomId))
  }

  return { append, find, lastSeq, resume, clear }
}
