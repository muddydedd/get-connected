import { z } from 'zod'
import { ROOM_TYPES, type RoomType } from './live-keys.js'

// Same shapes as the Phase 11 socket envelopes; declared locally so this
// module never imports `events.ts` (which imports these schemas back).
const socketRequestIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'requestId must be 8-64 URL-safe characters')
const socketIdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'idempotencyKey must be 8-64 URL-safe characters')

/**
 * Room selection and matchmaking contract (Phase 12, P12.01-P12.05).
 *
 * Shared by the API socket handlers, the matchmaking service and the web
 * client. Every payload is strict: the server derives the principal from the
 * session, never from the payload, and answers through the `SocketAck`
 * envelope defined in `events.ts`.
 */

export const roomTypeSchema = z.enum(ROOM_TYPES)

/** Exact participant counts: Duo is two people total, Squad is four total. */
export const ROOM_CAPACITY: Readonly<Record<RoomType, 2 | 4>> = {
  duo: 2,
  squad: 4,
}

/** Features each room type includes (P12.01). */
export const ROOM_GAME_ACCESS: Readonly<Record<RoomType, readonly ('chat' | 'chess' | 'ludo')[]>> =
  {
    duo: ['chat', 'chess', 'ludo'],
    squad: ['chat', 'ludo'],
  }

/**
 * Matchmaking state machine (P12.02): idle -> queued -> reserved -> in_room -> idle.
 * Explicit cancel, reservation timeout, disconnect and recovery paths move a
 * principal back towards idle (see apps/api/src/matchmaking/service.ts).
 */
export const MATCH_STATES = ['idle', 'queued', 'reserved', 'in_room'] as const
export type MatchState = (typeof MATCH_STATES)[number]
export const matchStateSchema = z.enum(MATCH_STATES)

/** Similarity weights (P12.03): 0.60 J(interests) + 0.40 J(hobbies). */
export const MATCH_WEIGHT_INTERESTS = 0.6
export const MATCH_WEIGHT_HOBBIES = 0.4

/**
 * A comparable candidate at or above this Jaccard-weighted similarity is
 * preferred immediately; lower-scoring candidates become eligible once the
 * anchor has waited MATCH_WIDEN_AFTER_SECONDS. Candidates with no comparable
 * field are always eligible (random fallback, never excluded).
 */
export const MATCH_GOOD_SIMILARITY = 0.5

/** Bounded candidate scan per anchor and per matching cycle (P12.05). */
export const MATCH_SCAN_LIMIT = 16
export const MATCH_ATTEMPTS_PER_CYCLE = 8

/** How many recent rooms per member are kept to avoid immediate repeats. */
export const MATCH_RECENT_HISTORY_LIMIT = 5
/** How many recent rooms per member are kept as minimal member history. */
export const MATCH_HISTORY_LIMIT = 10

/** Safest maximum number of queue members kept in one room snapshot. */
export const MAX_ROOM_MEMBERS = 4

// ---------------------------------------------------------------------------
// Client -> server payloads (strict)
// ---------------------------------------------------------------------------

const envelopeFields = {
  requestId: socketRequestIdSchema.optional(),
  idempotencyKey: socketIdempotencyKeySchema.optional(),
}

/** `queue:join` asks to wait for a Duo or Squad room. */
export const queueJoinPayloadSchema = z
  .object({
    ...envelopeFields,
    roomType: roomTypeSchema,
  })
  .strict()
export type QueueJoinPayload = z.infer<typeof queueJoinPayloadSchema>

/** `queue:cancel` leaves the queue, a pending reservation or an open room. */
export const queueCancelPayloadSchema = z.object(envelopeFields).strict()
export type QueueCancelPayload = z.infer<typeof queueCancelPayloadSchema>

/** `room:snapshot` is the recovery path: it reports the caller's real state. */
export const roomSnapshotPayloadSchema = z
  .object({ requestId: socketRequestIdSchema.optional() })
  .strict()
export type RoomSnapshotPayload = z.infer<typeof roomSnapshotPayloadSchema>

// ---------------------------------------------------------------------------
// Server -> client payloads
// ---------------------------------------------------------------------------

/**
 * Safe room member view. Members expose only their opaque public ref, display
 * nickname and allowlisted avatar key. Guests expose only their ephemeral
 * random guest id (never a durable identity) and nickname.
 */
export const roomMemberSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('member'),
      publicRef: z.string().min(1).max(64),
      nickname: z.string().min(1).max(20),
      avatarKey: z.string().min(1).max(32),
      /**
       * Compact room labels (Phase 14, P14.02): public tag, university
       * shorthand, gender shorthand and department. Optional so older stored
       * fixtures stay valid; the server always fills them for members.
       */
      tag: z
        .string()
        .regex(/^[A-Z0-9]{4}$/)
        .optional(),
      university: z.string().min(1).max(16).nullable().optional(),
      gender: z.enum(['M', 'F']).nullable().optional(),
      department: z.string().min(1).max(120).nullable().optional(),
      /** Honours the member's presence-sharing setting; false hides online state from peers. */
      showPresence: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('guest'),
      guestId: z.string().min(1).max(128),
      nickname: z.string().min(1).max(20),
    })
    .strict(),
])
export type RoomMember = z.infer<typeof roomMemberSchema>

/** A live room as shown to its own members. */
export const roomSnapshotSchema = z
  .object({
    roomId: z.string().min(1).max(64),
    roomType: roomTypeSchema,
    createdAt: z.string().min(1).max(40),
    members: z.array(roomMemberSchema).min(2).max(MAX_ROOM_MEMBERS),
  })
  .strict()
export type RoomSnapshot = z.infer<typeof roomSnapshotSchema>

/** Queue ticket while `state === 'queued'`. Times are server-clock epoch ms. */
export const queueTicketSchema = z
  .object({
    roomType: roomTypeSchema,
    joinedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
  })
  .strict()
export type QueueTicket = z.infer<typeof queueTicketSchema>

/** Reservation ticket while `state === 'reserved'` (match committing). */
export const reservationTicketSchema = z
  .object({
    roomType: roomTypeSchema,
    expiresAt: z.number().int().nonnegative(),
  })
  .strict()
export type ReservationTicket = z.infer<typeof reservationTicketSchema>

/**
 * Acknowledgement data of `queue:join`, `queue:cancel` and `room:snapshot`,
 * and the input of the matchmaking client store.
 */
export const matchmakingSnapshotSchema = z
  .object({
    state: matchStateSchema,
    queue: queueTicketSchema.nullable(),
    reservation: reservationTicketSchema.nullable(),
    room: roomSnapshotSchema.nullable(),
    /** The caller's own entry inside `room.members`; null outside a room. */
    self: roomMemberSchema.nullable(),
    serverTime: z.number().int().nonnegative(),
  })
  .strict()
export type MatchmakingSnapshot = z.infer<typeof matchmakingSnapshotSchema>

/** Server-initiated event telling every member of a new room to enter it. */
export const matchFoundEventSchema = z
  .object({
    roomId: z.string().min(1).max(64),
    roomType: roomTypeSchema,
    matchedAt: z.string().min(1).max(40),
    members: z.array(roomMemberSchema).min(2).max(MAX_ROOM_MEMBERS),
    self: roomMemberSchema,
  })
  .strict()
export type MatchFoundEvent = z.infer<typeof matchFoundEventSchema>

/**
 * Durable aggregate metrics recorded in `analytics_buckets` (P12.05) so
 * queue-to-match latency is measured separately from insufficient supply.
 * Anonymous counters only: no principal, nickname or room identifier.
 */
export const MATCH_ANALYTICS_METRICS = [
  'matchmaking_joined',
  'matchmaking_matched',
  'matchmaking_wait_ms',
  'matchmaking_wait_samples',
  'matchmaking_abandoned',
  'matchmaking_abandoned_wait_ms',
  'matchmaking_abandoned_samples',
] as const
export type MatchAnalyticsMetric = (typeof MATCH_ANALYTICS_METRICS)[number]

/** Room type of a live room key path, or null for another key. */
export function isValidRoomType(value: unknown): value is RoomType {
  return value === 'duo' || value === 'squad'
}
