import { z } from 'zod'
import { roomMemberSchema, roomSnapshotSchema } from './matchmaking.js'
import { CHAT_MESSAGE_MAX_LENGTH, CHAT_MESSAGE_MIN_LENGTH } from './moderation.js'

// Same shapes as the Phase 11 socket envelopes; declared locally so this
// module never imports `events.ts` (which imports these schemas back).
const socketRequestIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'requestId must be 8-64 URL-safe characters')
const socketIdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'idempotencyKey must be 8-64 URL-safe characters')
const messageIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:+-]{8,64}$/, 'messageId must be 8-64 URL-safe characters')

/**
 * Live room chat contract (Phase 14, P14.01-P14.05).
 *
 * One vocabulary for the Duo/Squad room stream:
 *  - `room:send` posts one message (moderation first, then a server sequence
 *    number and timestamp) and is acknowledged with `RoomSendResult`;
 *  - `message:created` is the ordered event every current room member gets;
 *  - `room:resume` returns the bounded reconnect buffer (only what the caller
 *    missed, `seq > afterSeq`) for a caller who is still a current member;
 *  - `typing:start` / `typing:stop` drive the `typing:update` indicator;
 *  - `room:leave` ends the room for everyone and `room:ended` tells the peers.
 *
 * The buffer is live state only (`liveKeys.roomChat`), capped and TTL-bound:
 * there is no permanent stranger transcript.
 */

export const ROOM_MESSAGE_MIN_LENGTH = CHAT_MESSAGE_MIN_LENGTH
export const ROOM_MESSAGE_MAX_LENGTH = CHAT_MESSAGE_MAX_LENGTH

/** Newest N messages kept per room for current-member reconnection. */
export const ROOM_CHAT_BUFFER_MAX_MESSAGES = 50

/** How long a peer's "X is typing…" indicator stays valid without renewal. */
export const ROOM_TYPING_TTL_MS = 5000
/** Clients re-send `typing:start` at most this often while the draft changes. */
export const ROOM_TYPING_THROTTLE_MS = 1500

/** Emoji offered by the composer picker (plain Unicode, rendered as text). */
export const ROOM_EMOJI = [
  '\u{1F600}',
  '\u{1F602}',
  '\u{1F60A}',
  '\u{1F60D}',
  '\u{1F60E}',
  '\u{1F914}',
  '\u{1F605}',
  '\u{1F622}',
  '\u{1F621}',
  '\u{1F44D}',
  '\u{1F44F}',
  '\u{1F64F}',
  '\u{1F525}',
  '\u{1F4AF}',
  '\u{1F389}',
  '\u2764\uFE0F',
  '\u{1F3B5}',
  '\u{1F3AE}',
  '\u265F\uFE0F',
  '\u{1F3B2}',
] as const

// ---------------------------------------------------------------------------
// Client -> server payloads (strict)
// ---------------------------------------------------------------------------

const envelopeFields = {
  requestId: socketRequestIdSchema.optional(),
  idempotencyKey: socketIdempotencyKeySchema.optional(),
}

const bodySchema = z
  .string()
  .min(ROOM_MESSAGE_MIN_LENGTH)
  .max(ROOM_MESSAGE_MAX_LENGTH)
  .refine((value) => value.trim().length > 0, 'Message must not be blank')

/**
 * `room:send` posts one message to the room the caller is currently in.
 * `clientMessageId` is the principal's message id: retries replay the first
 * decision (same sequence number, no second delivery, no second lifeline).
 */
export const roomSendPayloadSchema = z
  .object({
    ...envelopeFields,
    roomId: z.string().min(1).max(64),
    clientMessageId: messageIdSchema,
    body: bodySchema,
  })
  .strict()
export type RoomSendPayload = z.infer<typeof roomSendPayloadSchema>

/** `room:resume` asks for the room plus the messages after `afterSeq`. */
export const roomResumePayloadSchema = z
  .object({
    ...envelopeFields,
    roomId: z.string().min(1).max(64),
    afterSeq: z.number().int().nonnegative().max(1_000_000_000).optional(),
  })
  .strict()
export type RoomResumePayload = z.infer<typeof roomResumePayloadSchema>

/** `room:leave` ends the room for every member (documented leave policy). */
export const roomLeavePayloadSchema = z
  .object({
    ...envelopeFields,
    roomId: z.string().min(1).max(64),
  })
  .strict()
export type RoomLeavePayload = z.infer<typeof roomLeavePayloadSchema>

/** `typing:start` and `typing:stop` name only the room. */
export const typingEventPayloadSchema = z
  .object({
    ...envelopeFields,
    roomId: z.string().min(1).max(64),
  })
  .strict()
export type TypingEventPayload = z.infer<typeof typingEventPayloadSchema>

// ---------------------------------------------------------------------------
// Server -> client payloads
// ---------------------------------------------------------------------------

/** One delivered room message with its server sequence number. */
export const roomMessageEventSchema = z
  .object({
    roomId: z.string().min(1).max(64),
    seq: z.number().int().positive(),
    messageId: messageIdSchema,
    sender: roomMemberSchema,
    body: z.string().min(ROOM_MESSAGE_MIN_LENGTH).max(ROOM_MESSAGE_MAX_LENGTH),
    sentAt: z.string().min(1).max(40),
  })
  .strict()
export type RoomMessageEvent = z.infer<typeof roomMessageEventSchema>

/** Acknowledgement data of `room:send`. */
export const roomSendResultSchema = z
  .object({
    roomId: z.string().min(1).max(64),
    messageId: messageIdSchema,
    seq: z.number().int().positive(),
    sentAt: z.string().min(1).max(40),
  })
  .strict()
export type RoomSendResult = z.infer<typeof roomSendResultSchema>

/** Why a room closed. `left` is the default explicit-leave policy. */
export const ROOM_END_REASONS = ['left', 'penalty', 'blocked', 'timeout', 'closed'] as const
export type RoomEndReason = (typeof ROOM_END_REASONS)[number]
export const roomEndReasonSchema = z.enum(ROOM_END_REASONS)

/** Server-initiated notice to the remaining members when a room ends. */
export const roomEndedEventSchema = z
  .object({
    roomId: z.string().min(1).max(64),
    reason: roomEndReasonSchema,
    at: z.string().min(1).max(40),
    /** Who caused it, when a person did (never filled for timeouts). */
    by: roomMemberSchema.nullable(),
  })
  .strict()
export type RoomEndedEvent = z.infer<typeof roomEndedEventSchema>

/** Acknowledgement data of `room:leave`. */
export const roomLeaveResultSchema = z
  .object({
    roomId: z.string().min(1).max(64),
    ended: z.boolean(),
  })
  .strict()
export type RoomLeaveResult = z.infer<typeof roomLeaveResultSchema>

/** Acknowledgement data of `room:resume`: the missed slice of the buffer. */
export const roomResumeSchema = z
  .object({
    room: roomSnapshotSchema,
    self: roomMemberSchema,
    messages: z.array(roomMessageEventSchema).max(ROOM_CHAT_BUFFER_MAX_MESSAGES),
    /** Highest sequence number the room has assigned (0 before the first message). */
    lastSeq: z.number().int().nonnegative(),
    /** Nicknames currently typing (never including the caller). */
    typing: z.array(z.string().min(1).max(20)).max(8),
    serverTime: z.number().int().nonnegative(),
  })
  .strict()
export type RoomResume = z.infer<typeof roomResumeSchema>

/** Acknowledgement data of `typing:start` / `typing:stop` (no payload). */
export const typingAckSchema = z.object({ roomId: z.string().min(1).max(64) }).strict()
export type TypingAck = z.infer<typeof typingAckSchema>

/**
 * Render-side helpers shared by the web UI and its tests.
 * Nickname display: members show `Nadia#Y82A`, guests only their nickname.
 */
export function senderLabel(sender: {
  readonly kind: 'member' | 'guest'
  readonly nickname: string
  readonly tag?: string
}): string {
  if (sender.kind === 'member' && sender.tag) return `${sender.nickname}#${sender.tag}`
  return sender.nickname
}

/**
 * Trims a draft for sending the way the composer and the server agree on:
 * leading/trailing whitespace is removed, inner spacing and emoji are kept.
 * The server classifies and stores the trimmed text, never a re-encoded copy
 * beyond NFC normalization it applies only to its detection copy.
 */
export function normalizeDraft(draft: string): string {
  return draft.replace(/\r\n?/g, '\n').trim()
}
