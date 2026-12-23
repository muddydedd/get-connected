import { z } from 'zod'
import { LIVE_TTL_SECONDS, ROOM_TYPES, type RoomType } from './live-keys.js'
import { roomTypeSchema } from './matchmaking.js'
import { CHAT_MESSAGE_MAX_LENGTH, CHAT_MESSAGE_MIN_LENGTH } from './moderation.js'

// Same shapes as the Phase 11 socket envelopes; declared locally so this
// module never imports `events.ts` (which imports these schemas back).
const socketRequestIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'requestId must be 8-64 URL-safe characters')
const socketIdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'idempotencyKey must be 8-64 URL-safe characters')

/**
 * Private messages, notifications and friend rooms (Phase 16, P16.01-P16.05).
 *
 * Shared by the API, the socket layer, the database repositories and the web
 * client. The rules encoded here:
 *  - DMs are durable member conversations (PostgreSQL); guests and routine
 *    stranger chat never appear in these shapes.
 *  - Every notification carries scoped references only - never a message
 *    preview, token or email.
 *  - Friend-room invitations are for exactly 2 (Duo) or 4 (Squad) members:
 *    the inviter plus 1 or 3 consenting friends. The same shape carries
 *    `intent: 'GAME'` invitations for Phase 17 (`gameType` LUDO/CHESS).
 */

export const DM_MESSAGE_MIN_LENGTH = CHAT_MESSAGE_MIN_LENGTH
export const DM_MESSAGE_MAX_LENGTH = CHAT_MESSAGE_MAX_LENGTH

/** Typing indicator lifetime / client renewal throttle for direct messages. */
export const DM_TYPING_TTL_MS = 5000
export const DM_TYPING_THROTTLE_MS = 1500

/** Longest last-message preview kept in an inbox row. */
export const MESSAGE_PREVIEW_MAX = 140
/** Largest inbox page returned by GET /api/conversations. */
export const CONVERSATION_LIST_LIMIT = 200

/** Friend-room invitation lifetime (seconds) - shared with liveKeys.invitation. */
export const INVITE_TTL_SECONDS = LIVE_TTL_SECONDS.invitation

export const INVITE_INTENTS = ['ROOM', 'GAME'] as const
export type InviteIntent = (typeof INVITE_INTENTS)[number]
export const inviteIntentSchema = z.enum(INVITE_INTENTS)

export const GAME_TYPES = ['LUDO', 'CHESS'] as const
export type GameType = (typeof GAME_TYPES)[number]
export const gameTypeSchema = z.enum(GAME_TYPES)
export const GAME_LABELS: Readonly<Record<GameType, string>> = {
  LUDO: 'Ludo',
  CHESS: 'Chess',
}

export const INVITE_STATUSES = ['PENDING', 'COMPLETED', 'DECLINED', 'CANCELLED', 'EXPIRED'] as const
export type InviteStatus = (typeof INVITE_STATUSES)[number]
export const inviteStatusSchema = z.enum(INVITE_STATUSES)

export const INVITE_SEAT_STATUSES = ['PENDING', 'ACCEPTED', 'DECLINED'] as const
export type InviteSeatStatus = (typeof INVITE_SEAT_STATUSES)[number]
export const inviteSeatStatusSchema = z.enum(INVITE_SEAT_STATUSES)

/**
 * Friends that must accept for a room of each type to form. Duo = inviter + 1
 * friend (2 consenting members); Squad = inviter + 3 friends (4 consenting).
 */
export const INVITE_SEATS_FOR_ROOM: Readonly<Record<RoomType, 1 | 3>> = {
  duo: 1,
  squad: 3,
}

export const NOTIFICATION_TABS = ['all', 'unread'] as const
export type NotificationTab = (typeof NOTIFICATION_TABS)[number]

export const NOTIFICATION_TYPES = [
  'FRIEND_REQUEST',
  'FRIEND_ACCEPTED',
  'MESSAGE',
  'ROOM_INVITE',
  'GAME_INVITE',
  'MODERATION',
  'REPORT_UPDATE',
  'SYSTEM',
] as const
export type NotificationType = (typeof NOTIFICATION_TYPES)[number]

export const NOTIFICATION_TARGETS = [
  'FRIEND_REQUEST',
  'FRIEND_ACCEPTED',
  'CONVERSATION',
  'INVITE',
  'NONE',
] as const
export type NotificationTarget = (typeof NOTIFICATION_TARGETS)[number]

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------

const uuidSchema = z.string().uuid()
const isoDateTimeSchema = z.string().datetime()
const nicknameSchema = z.string().min(1).max(20)
const tagSchema = z.string().regex(/^[A-Z0-9]{4}$/, 'tag must be 4 uppercase letters or digits')
const avatarKeySchema = z.string().min(1).max(32)
const unreadCountSchema = z.number().int().min(0).max(1_000_000)

/** The public identity shown next to a notification or an invite. */
export const memberBadgeSchema = z
  .object({
    publicRef: uuidSchema,
    nickname: nicknameSchema,
    tag: tagSchema,
    avatarKey: avatarKeySchema,
  })
  .strict()
export type MemberBadge = z.infer<typeof memberBadgeSchema>

// ---------------------------------------------------------------------------
// Direct messages: HTTP shapes
// ---------------------------------------------------------------------------

/** The other participant of a DIRECT conversation, with a presence snapshot. */
export const dmParticipantSchema = z
  .object({
    publicRef: uuidSchema,
    nickname: nicknameSchema,
    tag: tagSchema,
    avatarKey: avatarKeySchema,
    universityShortName: z.string().min(1).max(16).nullable(),
    gender: z.enum(['MALE', 'FEMALE']),
    /** Snapshot at read time; honours the member's presence-sharing setting. */
    online: z.boolean(),
  })
  .strict()
export type DmParticipant = z.infer<typeof dmParticipantSchema>

/** One stored DM. `mine` is relative to the caller of the request. */
export const dmMessageSchema = z
  .object({
    ref: uuidSchema,
    conversationRef: uuidSchema,
    kind: z.enum(['TEXT', 'SYSTEM']),
    body: z.string().min(1).max(DM_MESSAGE_MAX_LENGTH),
    senderRef: uuidSchema.nullable(),
    clientMessageId: z.string().min(1).max(64).nullable(),
    mine: z.boolean(),
    sentAt: isoDateTimeSchema,
  })
  .strict()
export type DmMessage = z.infer<typeof dmMessageSchema>

/** Inbox row preview (truncated copy of the newest message). */
export const dmLastMessageSchema = z
  .object({
    body: z.string().min(1).max(MESSAGE_PREVIEW_MAX),
    sentAt: isoDateTimeSchema,
    mine: z.boolean(),
    kind: z.enum(['TEXT', 'SYSTEM']),
  })
  .strict()
export type DmLastMessage = z.infer<typeof dmLastMessageSchema>

/**
 * Inbox row / conversation header. `canSend` is true only while the two
 * members are accepted friends and neither has blocked the other; after a
 * removal or a block the history stays readable for both (neutral copy on
 * the client) and sending is refused by the server.
 */
export const dmConversationSummarySchema = z
  .object({
    ref: uuidSchema,
    other: dmParticipantSchema,
    lastMessage: dmLastMessageSchema.nullable(),
    unreadCount: unreadCountSchema,
    canSend: z.boolean(),
    updatedAt: isoDateTimeSchema,
  })
  .strict()
export type DmConversationSummary = z.infer<typeof dmConversationSummarySchema>

/** GET /api/conversations */
export const dmConversationsResponseSchema = z
  .object({
    conversations: z.array(dmConversationSummarySchema).max(CONVERSATION_LIST_LIMIT),
    unreadTotal: unreadCountSchema,
  })
  .strict()
export type DmConversationsResponse = z.infer<typeof dmConversationsResponseSchema>

/**
 * POST /api/conversations - open (or reuse) the DIRECT conversation with one
 * accepted, unblocked friend. Nothing is created for anybody else.
 */
export const dmStartRequestSchema = z.object({ memberRef: uuidSchema }).strict()
export type DmStartRequest = z.infer<typeof dmStartRequestSchema>

export const dmConversationResponseSchema = z
  .object({ conversation: dmConversationSummarySchema })
  .strict()
export type DmConversationResponse = z.infer<typeof dmConversationResponseSchema>

/** GET /api/conversations/:ref/messages?limit=&cursor= (newest first). */
export const dmMessagesResponseSchema = z
  .object({
    conversation: dmConversationSummarySchema,
    items: z.array(dmMessageSchema),
    nextCursor: z.string().min(1).max(512).nullable(),
  })
  .strict()
export type DmMessagesResponse = z.infer<typeof dmMessagesResponseSchema>

// ---------------------------------------------------------------------------
// Direct messages: socket shapes
// ---------------------------------------------------------------------------

const envelopeFields = {
  requestId: socketRequestIdSchema.optional(),
  idempotencyKey: socketIdempotencyKeySchema.optional(),
}

const dmBodySchema = z
  .string()
  .min(DM_MESSAGE_MIN_LENGTH)
  .max(DM_MESSAGE_MAX_LENGTH)
  .refine((value) => value.trim().length > 0, 'Message must not be blank')

/**
 * `dm:send` posts one message to a DIRECT conversation the caller belongs to.
 * `clientMessageId` makes retries idempotent per (conversation, sender): the
 * retry returns the stored message and never delivers it twice.
 */
export const dmSendPayloadSchema = z
  .object({
    ...envelopeFields,
    conversationRef: uuidSchema,
    clientMessageId: z.string().regex(/^[A-Za-z0-9._:+-]{8,64}$/),
    body: dmBodySchema,
  })
  .strict()
export type DmSendPayload = z.infer<typeof dmSendPayloadSchema>

export const dmSendResultSchema = z
  .object({
    conversationRef: uuidSchema,
    message: dmMessageSchema,
  })
  .strict()
export type DmSendResult = z.infer<typeof dmSendResultSchema>

/** `dm:read` advances the caller's read cursor to now (or a named message). */
export const dmReadPayloadSchema = z
  .object({
    ...envelopeFields,
    conversationRef: uuidSchema,
    lastReadMessageRef: uuidSchema.optional(),
  })
  .strict()
export type DmReadPayload = z.infer<typeof dmReadPayloadSchema>

export const dmReadResultSchema = z
  .object({
    conversationRef: uuidSchema,
    readAt: isoDateTimeSchema,
    unreadCount: unreadCountSchema,
  })
  .strict()
export type DmReadResult = z.infer<typeof dmReadResultSchema>

/** `dm:typing` starts or stops the caller's typing indicator in a DM. */
export const dmTypingPayloadSchema = z
  .object({
    ...envelopeFields,
    conversationRef: uuidSchema,
    typing: z.boolean(),
  })
  .strict()
export type DmTypingPayload = z.infer<typeof dmTypingPayloadSchema>

export const dmTypingAckSchema = z.object({ conversationRef: uuidSchema }).strict()
export type DmTypingAck = z.infer<typeof dmTypingAckSchema>

/** Server push: one delivered DM, personalized (`mine`) for its recipient. */
export const dmMessageEventSchema = z
  .object({
    conversationRef: uuidSchema,
    message: dmMessageSchema,
  })
  .strict()
export type DmMessageEvent = z.infer<typeof dmMessageEventSchema>

/** Server push: the caller's inbox row changed (new message, read, access). */
export const dmConversationEventSchema = z
  .object({ conversation: dmConversationSummarySchema })
  .strict()
export type DmConversationEvent = z.infer<typeof dmConversationEventSchema>

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

/**
 * Scoped references carried by a notification. Deliberately excludes message
 * bodies and any secret: a notification says that something happened and
 * where to decide it, never what was written.
 */
export const notificationDataSchema = z.object({
  actorRef: uuidSchema.optional(),
  requestId: uuidSchema.optional(),
  friendRef: uuidSchema.optional(),
  conversationRef: uuidSchema.optional(),
  messageRef: uuidSchema.optional(),
  inviteRef: uuidSchema.optional(),
  roomType: roomTypeSchema.optional(),
  gameType: gameTypeSchema.optional(),
  /** Set on the inviter's copy of a decision notice (\"accepted/declined your invitation\"). */
  inviteStatus: z.enum(['ACCEPTED', 'DECLINED']).optional(),
})
export type NotificationData = z.infer<typeof notificationDataSchema>

export const notificationViewSchema = z
  .object({
    ref: uuidSchema,
    type: z.enum(NOTIFICATION_TYPES),
    actor: memberBadgeSchema.nullable(),
    /** Action phrase shown after the actor name ("sent you a friend request"). */
    actionText: z.string().min(1).max(160),
    /** Stored title (used for actor-less notices such as moderation updates). */
    title: z.string().min(1).max(120),
    body: z.string().min(1).max(500).nullable(),
    createdAt: isoDateTimeSchema,
    readAt: isoDateTimeSchema.nullable(),
    expiresAt: isoDateTimeSchema.nullable(),
    /** What opening the row does: a route, an invite decision, or nothing. */
    target: z.enum(NOTIFICATION_TARGETS),
    data: notificationDataSchema,
  })
  .strict()
export type NotificationView = z.infer<typeof notificationViewSchema>

/** GET /api/notifications?tab=all|unread&limit=&cursor= (newest first). */
export const notificationsListResponseSchema = z
  .object({
    items: z.array(notificationViewSchema).max(100),
    nextCursor: z.string().min(1).max(512).nullable(),
    unreadCount: unreadCountSchema,
  })
  .strict()
export type NotificationsListResponse = z.infer<typeof notificationsListResponseSchema>

export const notificationsUnreadResponseSchema = z
  .object({ unreadCount: unreadCountSchema })
  .strict()
export type NotificationsUnreadResponse = z.infer<typeof notificationsUnreadResponseSchema>

export const notificationReadResponseSchema = z
  .object({ notification: notificationViewSchema, unreadCount: unreadCountSchema })
  .strict()
export type NotificationReadResponse = z.infer<typeof notificationReadResponseSchema>

export const notificationsReadAllResponseSchema = z
  .object({ updated: z.number().int().min(0), unreadCount: unreadCountSchema })
  .strict()
export type NotificationsReadAllResponse = z.infer<typeof notificationsReadAllResponseSchema>

/** Server push: a new notification for the recipient's own sockets only. */
export const notificationNewEventSchema = notificationViewSchema

/** Server push: the recipient's unread count changed (any device). */
export const notificationChangedEventSchema = z.object({ unreadCount: unreadCountSchema }).strict()
export type NotificationChangedEvent = z.infer<typeof notificationChangedEventSchema>

// ---------------------------------------------------------------------------
// Friend-room invitations
// ---------------------------------------------------------------------------

/**
 * POST /api/invites - invite friends to a private Duo (1 friend) or Squad
 * (3 friends) room. `intent: 'GAME'` uses the same private-room path for the
 * Phase 17 game invitations and then requires `gameType`.
 */
export const inviteCreateRequestSchema = z
  .object({
    inviteeRefs: z.array(uuidSchema).min(1).max(3),
    roomType: roomTypeSchema,
    intent: inviteIntentSchema.optional(),
    gameType: gameTypeSchema.nullable().optional(),
    conversationRef: uuidSchema.nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const needed = INVITE_SEATS_FOR_ROOM[value.roomType]
    if (value.inviteeRefs.length !== needed) {
      ctx.addIssue({
        code: 'custom',
        path: ['inviteeRefs'],
        message:
          value.roomType === 'duo'
            ? 'A Duo invite needs exactly one friend.'
            : 'A Squad invite needs exactly three friends.',
      })
    }
    if (new Set(value.inviteeRefs).size !== value.inviteeRefs.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['inviteeRefs'],
        message: 'Each friend can only be invited once.',
      })
    }
    const intent = value.intent ?? 'ROOM'
    if (intent === 'GAME') {
      if (!value.gameType) {
        ctx.addIssue({
          code: 'custom',
          path: ['gameType'],
          message: 'Choose a game for a game invitation.',
        })
      }
      if (value.gameType === 'CHESS' && value.roomType !== 'duo') {
        ctx.addIssue({
          code: 'custom',
          path: ['gameType'],
          message: 'Chess is played in a Duo room.',
        })
      }
    } else if (value.gameType) {
      ctx.addIssue({
        code: 'custom',
        path: ['gameType'],
        message: 'Room invitations do not name a game.',
      })
    }
  })
export type InviteCreateRequest = z.infer<typeof inviteCreateRequestSchema>

/** One invited friend and their decision. */
export const inviteSeatSchema = z
  .object({
    member: memberBadgeSchema,
    status: inviteSeatStatusSchema,
    respondedAt: isoDateTimeSchema.nullable(),
    mine: z.boolean(),
  })
  .strict()
export type InviteSeat = z.infer<typeof inviteSeatSchema>

/** Personalized view of an invitation for one of its participants. */
export const roomInviteViewSchema = z
  .object({
    ref: uuidSchema,
    roomType: roomTypeSchema,
    intent: inviteIntentSchema,
    gameType: gameTypeSchema.nullable(),
    status: inviteStatusSchema,
    inviter: memberBadgeSchema,
    seats: z.array(inviteSeatSchema).min(1).max(3),
    myRole: z.enum(['inviter', 'invitee']),
    mySeatStatus: inviteSeatStatusSchema.nullable(),
    /** Seats still waiting for an answer (0 once everyone accepted). */
    waitingCount: z.number().int().min(0).max(3),
    canRespond: z.boolean(),
    canCancel: z.boolean(),
    expiresAt: isoDateTimeSchema,
    createdAt: isoDateTimeSchema,
    resolvedAt: isoDateTimeSchema.nullable(),
    /** Live room id once the invitation completed; null otherwise. */
    roomId: z.string().min(1).max(64).nullable(),
    /** DIRECT conversation the invite was sent from, when any. */
    conversationRef: uuidSchema.nullable(),
  })
  .strict()
export type RoomInviteView = z.infer<typeof roomInviteViewSchema>

/** GET /api/invites - open invitations for the caller (incoming + outgoing). */
export const invitesOverviewSchema = z
  .object({
    incoming: z.array(roomInviteViewSchema).max(20),
    outgoing: z.array(roomInviteViewSchema).max(20),
  })
  .strict()
export type InvitesOverview = z.infer<typeof invitesOverviewSchema>

export const inviteResponseSchema = z.object({ invite: roomInviteViewSchema }).strict()
export type InviteResponse = z.infer<typeof inviteResponseSchema>

/** Server push `invite:update`: the recipient's personalized view. */
export const inviteUpdateEventSchema = roomInviteViewSchema
export type InviteUpdateEvent = RoomInviteView

/** Client events that are account-only (never in PUBLIC_SOCKET_EVENTS). */
export const ACCOUNT_ONLY_SOCKET_EVENTS: readonly string[] = ['dm:send', 'dm:read', 'dm:typing']

/** Copy shared by the notification list and its tests. */
export function inviteRoomLabel(roomType: RoomType): string {
  return roomType === 'duo' ? 'Duo room' : 'Squad room'
}

/** "Tisha sent you a friend request" - the action phrase after the actor name. */
export function notificationActionText(input: {
  readonly type: NotificationType
  readonly title: string
  readonly data: NotificationData
}): string {
  switch (input.type) {
    case 'FRIEND_REQUEST':
      return 'sent you a friend request'
    case 'FRIEND_ACCEPTED':
      return 'accepted your request'
    case 'MESSAGE':
      return 'sent you a message'
    case 'ROOM_INVITE':
      if (input.data.inviteStatus === 'ACCEPTED')
        return `accepted your ${inviteRoomLabel(input.data.roomType ?? 'duo')} invitation`
      if (input.data.inviteStatus === 'DECLINED')
        return `declined your ${inviteRoomLabel(input.data.roomType ?? 'duo')} invitation`
      return `invited you to a ${inviteRoomLabel(input.data.roomType ?? 'duo')}`
    case 'GAME_INVITE':
      if (input.data.inviteStatus === 'ACCEPTED')
        return `accepted your ${GAME_LABELS[input.data.gameType ?? 'LUDO']} invitation`
      if (input.data.inviteStatus === 'DECLINED')
        return `declined your ${GAME_LABELS[input.data.gameType ?? 'LUDO']} invitation`
      return `invited you to play ${GAME_LABELS[input.data.gameType ?? 'LUDO']}`
    case 'REPORT_UPDATE':
      return 'updated your report'
    case 'MODERATION':
      return 'sent you a moderation notice'
    case 'SYSTEM':
      return input.title
  }
}

/** Where opening a notification row leads (never a message preview). */
export function notificationTarget(
  type: NotificationType,
  data: NotificationData,
): NotificationTarget {
  switch (type) {
    case 'FRIEND_REQUEST':
      return 'FRIEND_REQUEST'
    case 'FRIEND_ACCEPTED':
      return 'FRIEND_ACCEPTED'
    case 'MESSAGE':
      return data.conversationRef ? 'CONVERSATION' : 'NONE'
    case 'ROOM_INVITE':
    case 'GAME_INVITE':
      return data.inviteRef ? 'INVITE' : 'NONE'
    default:
      return 'NONE'
  }
}

/** True when `value` is one of the supported room types. */
export function isRoomType(value: unknown): value is RoomType {
  return typeof value === 'string' && (ROOM_TYPES as readonly string[]).includes(value)
}
