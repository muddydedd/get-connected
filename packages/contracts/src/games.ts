import { z } from 'zod'
import { ROOM_CAPACITY, ROOM_GAME_ACCESS, roomMemberSchema, roomTypeSchema } from './matchmaking.js'
import { gameTypeSchema, type GameType } from './messaging.js'

/**
 * Shared multiplayer game runtime contract (Phase 17, P17.01-P17.05).
 *
 * One lifecycle serves both board games while room chat keeps running:
 *
 *   idle -> inviting -> active -> finished | aborted
 *
 *  - `idle`: no game in the room;
 *  - `inviting`: one room member invited every other room member to play.
 *    Starting (or restarting by rematch) requires every required player to
 *    accept; a decline, cancel or the deadline returns to `idle` (or to
 *    `finished` for a rematch);
 *  - `active`: the server-side adapter owns the board state. Clients only send
 *    intentions (`game:action`); the adapter answers legalActions/applyAction
 *    and every accepted action bumps the state version;
 *  - `finished`: the adapter reported an outcome (or a player resigned or
 *    forfeited); the result is settled in PostgreSQL exactly once;
 *  - `aborted`: the game stopped without a result (room ended, penalty, ...).
 *
 * Only the room's current members take part. Duo seats 2 players, Squad seats
 * 4; Ludo plays in both, Chess only in Duo. Guests may play inside a room but
 * never receive a durable game identity: their settled seat has no user row.
 */

const socketRequestIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'requestId must be 8-64 URL-safe characters')
const socketIdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'idempotencyKey must be 8-64 URL-safe characters')
const actionIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'actionId must be 8-64 URL-safe characters')
const gameIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'gameId must be 8-64 URL-safe characters')

export const GAME_PHASES = ['idle', 'inviting', 'active', 'finished', 'aborted'] as const
export type GamePhase = (typeof GAME_PHASES)[number]
export const gamePhaseSchema = z.enum(GAME_PHASES)

export const GAME_COMMANDS = ['INVITE', 'ACCEPT', 'DECLINE', 'CANCEL', 'REMATCH', 'RESIGN'] as const
export type GameCommand = (typeof GAME_COMMANDS)[number]
export const gameCommandSchema = z.enum(GAME_COMMANDS)

export const GAME_INVITE_KINDS = ['START', 'REMATCH'] as const
export type GameInviteKind = (typeof GAME_INVITE_KINDS)[number]

/** How long an unanswered game invitation stays open (matches room invites). */
export const GAME_INVITE_TTL_SECONDS = 60
/** Upper bound for a live game record without activity. */
export const GAME_TTL_SECONDS = 2 * 60 * 60
/** Remembered action ids per game used to reject replays. */
export const GAME_APPLIED_ACTION_MEMORY = 64
/**
 * Upper bound of `legalActions` in one view. Chess lists one entry per legal
 * move (a promoting pawn contributes four under-promotion choices); the
 * largest composed positions stay well below this bound.
 */
export const GAME_LEGAL_ACTIONS_MAX = 256
/** Maximum keys / string length accepted inside one client action object. */
export const GAME_ACTION_MAX_KEYS = 8
export const GAME_ACTION_STRING_MAX_LENGTH = 64
export const GAME_ACTION_TYPE_MAX_LENGTH = 32

/**
 * Time control proposed by the inviter and agreed when the invitee accepts
 * (Phase 19, P19.03). `null` means untimed (no clocks). The server owns the
 * deadlines: these numbers are only the starting budget and per-move increment
 * in seconds. Games without clocks (Ludo) never carry a time control.
 */
export const GAME_TIME_CONTROL_MIN_SECONDS = 30
export const GAME_TIME_CONTROL_MAX_SECONDS = 7200
export const GAME_TIME_CONTROL_MAX_INCREMENT = 60
export const gameTimeControlSchema = z
  .object({
    initialSeconds: z
      .number()
      .int()
      .min(GAME_TIME_CONTROL_MIN_SECONDS)
      .max(GAME_TIME_CONTROL_MAX_SECONDS),
    incrementSeconds: z.number().int().min(0).max(GAME_TIME_CONTROL_MAX_INCREMENT),
  })
  .strict()
export type GameTimeControl = z.infer<typeof gameTimeControlSchema>

/**
 * Which room sizes each game seats. Ludo plays with 2 (Duo) or 4 (Squad);
 * Chess is Duo only and is rejected server-side in Squad rooms (P17.03/P19.05).
 */
export const GAME_ROOM_TYPES: Readonly<Record<GameType, readonly ('duo' | 'squad')[]>> = {
  LUDO: ['duo', 'squad'],
  CHESS: ['duo'],
}

/** True when `gameType` may start in `roomType` and the room allows it. */
export function gameAllowedInRoom(gameType: GameType, roomType: 'duo' | 'squad'): boolean {
  const key = gameType === 'LUDO' ? 'ludo' : 'chess'
  return GAME_ROOM_TYPES[gameType].includes(roomType) && ROOM_GAME_ACCESS[roomType].includes(key)
}

/** Exact number of seats a game fills in a room of `roomType`. */
export function gameSeatCount(roomType: 'duo' | 'squad'): 2 | 4 {
  return ROOM_CAPACITY[roomType]
}

// ---------------------------------------------------------------------------
// Client -> server payloads (strict)
// ---------------------------------------------------------------------------

const envelopeFields = {
  requestId: socketRequestIdSchema.optional(),
  idempotencyKey: socketIdempotencyKeySchema.optional(),
}

const roomIdSchema = z.string().min(1).max(64)

/**
 * `game:command` drives the shared lifecycle of the room the caller is in.
 * `gameType` is required for INVITE and optional for REMATCH (defaults to the
 * game that just finished); it is ignored by the decision commands.
 * `timeControl` (Phase 19) is only valid on INVITE and REMATCH: omitted means
 * the game's default (Blitz 5 min for Chess), `null` means untimed.
 */
export const gameCommandPayloadSchema = z
  .object({
    ...envelopeFields,
    roomId: roomIdSchema,
    command: gameCommandSchema,
    gameType: gameTypeSchema.optional(),
    timeControl: gameTimeControlSchema.nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.command === 'INVITE' && !value.gameType) {
      ctx.addIssue({
        code: 'custom',
        path: ['gameType'],
        message: 'Choose a game to invite the room to.',
      })
    }
    if (value.command !== 'INVITE' && value.command !== 'REMATCH' && value.gameType) {
      ctx.addIssue({
        code: 'custom',
        path: ['gameType'],
        message: 'This command does not name a game.',
      })
    }
    if (
      value.command !== 'INVITE' &&
      value.command !== 'REMATCH' &&
      value.timeControl !== undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['timeControl'],
        message: 'This command does not choose a time control.',
      })
    }
  })
export type GameCommandPayload = z.infer<typeof gameCommandPayloadSchema>

const scalarSchema = z.union([
  z.string().max(GAME_ACTION_STRING_MAX_LENGTH),
  z.number().finite(),
  z.boolean(),
  z.null(),
])

/**
 * One player intention. The action object is deliberately scalar-only and
 * small: adapters validate its exact shape server-side; the client can never
 * name a seat, a turn, a die or a result.
 */
export const gameActionBodySchema = z
  .record(z.string().min(1).max(24), scalarSchema)
  .refine(
    (value) => Object.keys(value).length >= 1 && Object.keys(value).length <= GAME_ACTION_MAX_KEYS,
    {
      message: 'An action carries 1-8 fields',
    },
  )
  .refine(
    (value) =>
      typeof value.type === 'string' &&
      /^[A-Z_]{3,32}$/.test(value.type) &&
      value.type.length <= GAME_ACTION_TYPE_MAX_LENGTH,
    { message: 'An action needs an uppercase type' },
  )
export type GameActionBody = z.infer<typeof gameActionBodySchema>

/** `game:action` submits one intention for the caller's own seat. */
export const gameActionPayloadSchema = z
  .object({
    ...envelopeFields,
    roomId: roomIdSchema,
    gameId: gameIdSchema,
    version: z.number().int().nonnegative().max(1_000_000_000),
    actionId: actionIdSchema,
    action: gameActionBodySchema,
  })
  .strict()
export type GameActionPayload = z.infer<typeof gameActionPayloadSchema>

/** `game:sync` asks for the room's current game view (idle when none). */
export const gameSyncPayloadSchema = z
  .object({
    requestId: socketRequestIdSchema.optional(),
    roomId: roomIdSchema,
  })
  .strict()
export type GameSyncPayload = z.infer<typeof gameSyncPayloadSchema>

// ---------------------------------------------------------------------------
// Server -> client views
// ---------------------------------------------------------------------------

export const gameSeatViewSchema = z
  .object({
    seat: z.number().int().min(0).max(3),
    member: roomMemberSchema,
  })
  .strict()
export type GameSeatView = z.infer<typeof gameSeatViewSchema>

export const gameInviteViewSchema = z
  .object({
    by: roomMemberSchema,
    kind: z.enum(GAME_INVITE_KINDS),
    gameType: gameTypeSchema,
    /** Public refs (members) / guest ids (guests) of seats that accepted so far. */
    accepted: z.array(z.string().min(1).max(64)).max(4),
    createdAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
    /**
     * Proposed clock for the game this invitation would start (Phase 19):
     * `null` untimed, absent on invitations created before time controls.
     */
    timeControl: gameTimeControlSchema.nullable().optional(),
  })
  .strict()
export type GameInviteView = z.infer<typeof gameInviteViewSchema>

export const GAME_OUTCOME_STATUSES = ['FINISHED', 'ABORTED', 'FORFEIT'] as const
export type GameOutcomeStatus = (typeof GAME_OUTCOME_STATUSES)[number]

export const gameStandingSchema = z
  .object({
    seat: z.number().int().min(0).max(3),
    outcome: z.enum(['WIN', 'LOSS', 'DRAW']),
    rank: z.number().int().min(1).max(4).nullable(),
  })
  .strict()
export type GameStanding = z.infer<typeof gameStandingSchema>

export const gameOutcomeViewSchema = z
  .object({
    status: z.enum(GAME_OUTCOME_STATUSES),
    reason: z.string().min(1).max(32),
    endedAt: z.string().min(1).max(40),
    winners: z.array(z.number().int().min(0).max(3)).max(4),
    standings: z.array(gameStandingSchema).max(4),
    /** True once the result was written to PostgreSQL (or nothing was owed). */
    settled: z.boolean(),
  })
  .strict()
export type GameOutcomeView = z.infer<typeof gameOutcomeViewSchema>

/**
 * One room's game view, personalised for the receiving member: identical for
 * every seat except that nothing private (internal ids, refs of non-seats) is
 * ever included. `snapshot` is the adapter's own public board snapshot.
 */
export const gameViewSchema = z
  .object({
    roomId: roomIdSchema,
    roomType: roomTypeSchema,
    phase: gamePhaseSchema,
    gameType: gameTypeSchema.nullable(),
    seats: z.array(gameSeatViewSchema).max(4),
    gameId: gameIdSchema.nullable(),
    version: z.number().int().nonnegative(),
    invite: gameInviteViewSchema.nullable(),
    /** The adapter's public snapshot while active (or the final board). */
    snapshot: z.record(z.string(), z.unknown()).nullable(),
    outcome: gameOutcomeViewSchema.nullable(),
    /** Set when the latest invitation was declined, until the next invite. */
    declinedBy: roomMemberSchema.nullable(),
    /** Abort reason when phase is aborted (room ended, penalty, ...). */
    abortReason: z.string().min(1).max(32).nullable(),
    /** The receiving caller's own seat, or null when they hold no seat. */
    selfSeat: z.number().int().min(0).max(3).nullable(),
    /**
     * Intentions the caller's own seat may submit right now (empty when it is
     * not their turn). The server recomputes this for every recipient; a client
     * can never widen it.
     */
    legalActions: z.array(gameActionBodySchema).max(GAME_LEGAL_ACTIONS_MAX),
    serverTime: z.number().int().nonnegative(),
  })
  .strict()
export type GameView = z.infer<typeof gameViewSchema>

/** One catalogue entry of GET /api/games (the public Games hub). */
export const gameCatalogEntrySchema = z
  .object({
    gameType: gameTypeSchema,
    label: z.string().min(1).max(32),
    roomTypes: z.array(roomTypeSchema).min(1).max(2),
    players: z.object({ min: z.number().int().min(2), max: z.number().int().max(4) }).strict(),
    blurb: z.string().min(1).max(140),
    /** True only when a real server adapter is registered for this game. */
    ready: z.boolean(),
  })
  .strict()
export type GameCatalogEntry = z.infer<typeof gameCatalogEntrySchema>

export const gamesOverviewSchema = z
  .object({
    games: z.array(gameCatalogEntrySchema).max(4),
    serverTime: z.number().int().nonnegative(),
  })
  .strict()
export type GamesOverview = z.infer<typeof gamesOverviewSchema>

/** Static hub copy shared by GET /api/games and the /games view. */
export const GAME_BLURBS: Readonly<Record<GameType, string>> = {
  LUDO: 'Race four tokens home. Play one-on-one in a Duo room or with four friends in Squad.',
  CHESS: 'A classic two-player board in Duo rooms. Invite the friend you are chatting with.',
}

/** Room types shown in the hub for a game (only those the room type allows). */
export function gameRoomTypes(gameType: GameType): readonly ('duo' | 'squad')[] {
  return GAME_ROOM_TYPES[gameType].filter((roomType) => gameAllowedInRoom(gameType, roomType))
}
