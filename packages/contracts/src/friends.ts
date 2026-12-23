import { z } from 'zod'
import { genderSchema } from './appearance.js'
import { fullHandleSchema } from './identity.js'
import { memberSummarySchema, presenceStateSchema } from './dto.js'
import { profileRelationshipSchema } from './profile-settings.js'

/**
 * Friends, requests and blocking contracts (Phase 10: P10.01-P10.04).
 *
 * Shared by the API and the web client. Every projection below is built from
 * public fields only (opaque public ref, nickname, tag, avatar, university
 * abbreviation, gender letter, shared presence and a shared-interest count).
 * The blocker's identity is never part of any payload: blocked lists belong
 * to the blocker alone and a blocked target cannot tell that a block exists.
 */

/** Maximum rows returned per section of the friends overview (counts match the rows). */
export const FRIENDS_LIST_LIMIT = 500

/** Maximum temporary block references a guest browser may keep in live state. */
export const GUEST_BLOCK_LIMIT = 50

/** One generic answer for every unsuccessful handle lookup or request send. */
export const FRIEND_LOOKUP_NOT_FOUND = 'No member found with that account ID.'

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/**
 * Exact full-handle lookup / friend-request input: `Nickname#TAG`, including
 * the `#` and the four-character tag. Partial nicknames are rejected by the
 * schema and are never searched (no account enumeration).
 */
/**
 * Handle text as people type it: the nickname is matched case-insensitively
 * and a lowercase tag is accepted, then normalized to its canonical uppercase
 * form before the strict `Nickname#TAG` check (`fullHandleSchema`) runs.
 */
export const friendHandleSchema = z
  .string()
  .trim()
  .transform((value) => {
    const separator = value.lastIndexOf('#')
    if (separator < 0) return value
    return `${value.slice(0, separator)}#${value.slice(separator + 1).toUpperCase()}`
  })
  .pipe(fullHandleSchema)

export const friendHandleRequestSchema = z.object({ handle: friendHandleSchema }).strict()
export type FriendHandleRequest = z.infer<typeof friendHandleRequestSchema>

/** Block input: the opaque public ref of the member to block (or their full handle). */
export const blockCreateRequestSchema = z.object({ ref: z.string().trim().min(1).max(64) }).strict()
export type BlockCreateRequest = z.infer<typeof blockCreateRequestSchema>

// ---------------------------------------------------------------------------
// Row projections
// ---------------------------------------------------------------------------

/** A member as shown in the friends views: summary + public meta + presence. */
export const friendMemberSchema = memberSummarySchema
  .extend({
    gender: genderSchema,
    universityShortName: z.string().min(1).max(16).nullable(),
    /** Shared presence; null when the member switched presence sharing off. */
    presence: presenceStateSchema.nullable(),
  })
  .strict()
export type FriendMember = z.infer<typeof friendMemberSchema>

export const friendConnectionSchema = friendMemberSchema
  .extend({ friendsSince: z.string().datetime() })
  .strict()
export type FriendConnection = z.infer<typeof friendConnectionSchema>

/**
 * Incoming pending request. `sharedInterests` is the number of interests the
 * two members share, or null when the sender switched `shareCommonInterests`
 * off (or has none on file). `requestId` is the internal handle used only to
 * accept or decline; it is never another member's identifier.
 */
export const incomingFriendRequestSchema = friendMemberSchema
  .extend({
    requestId: z.string().uuid(),
    sharedInterests: z.number().int().min(0).nullable(),
    createdAt: z.string().datetime(),
  })
  .strict()
export type IncomingFriendRequest = z.infer<typeof incomingFriendRequestSchema>

/** Outgoing pending request shown under Requests with a Cancel action. */
export const outgoingFriendRequestSchema = friendMemberSchema
  .extend({
    requestId: z.string().uuid(),
    createdAt: z.string().datetime(),
  })
  .strict()
export type OutgoingFriendRequest = z.infer<typeof outgoingFriendRequestSchema>

/** One entry of the private blocked-users list (only the blocker ever receives it). */
export const blockedMemberSchema = memberSummarySchema
  .extend({ blockedAt: z.string().datetime() })
  .strict()
export type BlockedMember = z.infer<typeof blockedMemberSchema>

export const friendCountsSchema = z
  .object({
    friends: z.number().int().min(0),
    incoming: z.number().int().min(0),
    outgoing: z.number().int().min(0),
    blocked: z.number().int().min(0),
  })
  .strict()
export type FriendCounts = z.infer<typeof friendCountsSchema>

/**
 * GET /api/friends - everything the three tabs need for the signed-in member.
 * `blocked` is the caller's own block list, never blocks issued by others.
 */
export const friendsOverviewSchema = z
  .object({
    friends: z.array(friendConnectionSchema),
    incoming: z.array(incomingFriendRequestSchema),
    outgoing: z.array(outgoingFriendRequestSchema),
    blocked: z.array(blockedMemberSchema),
    counts: friendCountsSchema,
  })
  .strict()
export type FriendsOverview = z.infer<typeof friendsOverviewSchema>

/** POST /api/friends/lookup - privacy-filtered preview of an exact full handle. */
export const friendLookupResponseSchema = z
  .object({
    member: friendMemberSchema,
    relationship: profileRelationshipSchema,
    sharedInterests: z.number().int().min(0).nullable(),
  })
  .strict()
export type FriendLookupResponse = z.infer<typeof friendLookupResponseSchema>

/**
 * Outcome of sending a request:
 *  - PENDING  the request is waiting for the other member;
 *  - ACCEPTED the other member had already asked (crossed invitations), so
 *             the pair became friends immediately - one deterministic result
 *             for two people who both want the connection.
 */
export const FRIEND_REQUEST_OUTCOMES = ['PENDING', 'ACCEPTED'] as const
export const friendRequestOutcomeSchema = z.enum(FRIEND_REQUEST_OUTCOMES)
export type FriendRequestOutcome = z.infer<typeof friendRequestOutcomeSchema>

export const sendFriendRequestResponseSchema = z
  .object({ outcome: friendRequestOutcomeSchema, overview: friendsOverviewSchema })
  .strict()
export type SendFriendRequestResponse = z.infer<typeof sendFriendRequestResponseSchema>

/** Mutations that answer with the refreshed overview. */
export const FRIEND_ACTIONS = [
  'ACCEPTED',
  'DECLINED',
  'CANCELLED',
  'REMOVED',
  'BLOCKED',
  'UNBLOCKED',
] as const
export const friendActionSchema = z.enum(FRIEND_ACTIONS)
export type FriendAction = z.infer<typeof friendActionSchema>

export const friendActionResponseSchema = z
  .object({ action: friendActionSchema, overview: friendsOverviewSchema })
  .strict()
export type FriendActionResponse = z.infer<typeof friendActionResponseSchema>

// ---------------------------------------------------------------------------
// Interaction policy (P10.03): the single rule later sockets, rooms, games and
// direct messages reuse before two principals may interact.
// ---------------------------------------------------------------------------

export const INTERACTION_DENIALS = ['SELF', 'BLOCKED', 'GUEST_BLOCKED', 'ACCOUNT_INACTIVE'] as const
export const interactionDenialSchema = z.enum(INTERACTION_DENIALS)
export type InteractionDenial = z.infer<typeof interactionDenialSchema>

export interface InteractionDecision {
  readonly allowed: boolean
  readonly reason: InteractionDenial | null
}

export const interactionDecisionSchema = z
  .object({ allowed: z.boolean(), reason: interactionDenialSchema.nullable() })
  .strict()
  .refine((value) => value.allowed === (value.reason === null), {
    message: 'A denied interaction needs a reason and an allowed one has none',
  })

export function interactionAllowed(): InteractionDecision {
  return { allowed: true, reason: null }
}

export function interactionDenied(reason: InteractionDenial): InteractionDecision {
  return { allowed: false, reason }
}

/** Human-readable neutral copy for a denied interaction (never names the blocker). */
export const INTERACTION_DENIAL_MESSAGES: Readonly<Record<InteractionDenial, string>> = {
  SELF: 'You cannot interact with yourself.',
  BLOCKED: 'This interaction is not available.',
  GUEST_BLOCKED: 'This interaction is not available.',
  ACCOUNT_INACTIVE: 'This interaction is not available.',
}

// ---------------------------------------------------------------------------
// Pure helpers shared by the API and the web client
// ---------------------------------------------------------------------------

/** `Nadia` + `Y82A` -> `Nadia#Y82A` */
export function formatFriendHandle(nickname: string, tag: string): string {
  return `${nickname}#${tag}`
}

/**
 * The second line of a friends row: `BRACU  -  F` (double spaces around the
 * middle dot, exactly like references 16/17). Unknown parts are skipped.
 */
export function friendMetaLine(
  member: Pick<FriendMember, 'universityShortName' | 'gender'>,
  sharedInterests?: number | null,
): string {
  const parts: Array<string | null> = [
    member.universityShortName,
    member.gender === 'FEMALE' ? 'F' : 'M',
    typeof sharedInterests === 'number' && sharedInterests > 0
      ? `${sharedInterests} shared interests`
      : null,
  ]
  return parts.filter((part): part is string => Boolean(part)).join('  \u00b7  ')
}

/** True when the overview has nothing in any of the three tabs. */
export function isFriendsOverviewEmpty(overview: FriendsOverview): boolean {
  return (
    overview.friends.length === 0 &&
    overview.incoming.length === 0 &&
    overview.outgoing.length === 0 &&
    overview.blocked.length === 0
  )
}
