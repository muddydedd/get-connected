import { describe, expect, it } from 'vitest'
import { PUBLIC_SOCKET_EVENTS } from './auth.js'
import { CLIENT_SOCKET_EVENTS } from './events.js'
import {
  ACCOUNT_ONLY_SOCKET_EVENTS,
  dmConversationEventSchema,
  dmConversationResponseSchema,
  dmConversationSummarySchema,
  dmMessageEventSchema,
  dmMessageSchema,
  dmReadPayloadSchema,
  dmReadResultSchema,
  dmSendPayloadSchema,
  dmSendResultSchema,
  dmTypingAckSchema,
  dmTypingPayloadSchema,
  inviteCreateRequestSchema,
  inviteResponseSchema,
  inviteRoomLabel,
  inviteStatusSchema,
  invitesOverviewSchema,
  notificationActionText,
  notificationChangedEventSchema,
  notificationDataSchema,
  notificationReadResponseSchema,
  notificationTarget,
  notificationViewSchema,
  notificationsListResponseSchema,
  roomInviteViewSchema,
} from './messaging.js'

const CONV = '00000000-0000-4000-8000-000000000181'
const MSG = '00000000-0000-4000-8000-000000000191'
const USER_A = '00000000-0000-4000-8000-000000000161'
const USER_B = '00000000-0000-4000-8000-000000000162'
const USER_C = '00000000-0000-4000-8000-000000000163'
const INVITE = '00000000-0000-4000-8000-0000000001c2'
const NOW = '2026-12-21T10:00:00.000Z'

const message = {
  ref: MSG,
  conversationRef: CONV,
  kind: 'TEXT' as const,
  body: 'Hey! Are you going to the coding meetup?',
  senderRef: USER_A,
  clientMessageId: null,
  mine: false,
  sentAt: NOW,
}

const participant = {
  publicRef: USER_A,
  nickname: 'Nadia',
  tag: 'Y82A',
  avatarKey: 'av-02',
  universityShortName: 'BRACU',
  gender: 'FEMALE' as const,
  online: true,
}

const conversation = {
  ref: CONV,
  other: participant,
  lastMessage: { body: 'See you there!', sentAt: NOW, mine: false, kind: 'TEXT' as const },
  unreadCount: 0,
  canSend: true,
  updatedAt: NOW,
}

const notification = {
  ref: '00000000-0000-4000-8000-0000000001b4',
  type: 'MESSAGE' as const,
  actor: { publicRef: USER_A, nickname: 'Nadia', tag: 'Y82A', avatarKey: 'av-02' },
  actionText: 'sent you a message',
  title: 'New message',
  body: null,
  createdAt: NOW,
  readAt: null,
  expiresAt: null,
  target: 'CONVERSATION' as const,
  data: { conversationRef: CONV, messageRef: MSG },
}

const invite = {
  ref: INVITE,
  roomType: 'duo' as const,
  intent: 'ROOM' as const,
  gameType: null,
  status: 'PENDING' as const,
  inviter: { publicRef: USER_B, nickname: 'Rafi', tag: 'R81X', avatarKey: 'av-03' },
  seats: [
    {
      member: { publicRef: USER_A, nickname: 'Nadia', tag: 'Y82A', avatarKey: 'av-02' },
      status: 'PENDING' as const,
      respondedAt: null,
      mine: true,
    },
  ],
  myRole: 'invitee' as const,
  mySeatStatus: 'PENDING' as const,
  waitingCount: 1,
  canRespond: true,
  canCancel: false,
  expiresAt: '2026-12-21T10:01:00.000Z',
  createdAt: NOW,
  resolvedAt: null,
  roomId: null,
  conversationRef: CONV,
}

describe('direct message contracts', () => {
  it('accepts a stored DM and rejects blank, oversized or extended payloads', () => {
    expect(dmMessageSchema.parse(message)).toEqual(message)
    expect(dmMessageSchema.safeParse({ ...message, body: '' }).success).toBe(false)
    expect(dmMessageSchema.safeParse({ ...message, body: 'x'.repeat(501) }).success).toBe(false)
    expect(dmMessageSchema.safeParse({ ...message, body: 'x'.repeat(500) }).success).toBe(true)
    expect(dmMessageSchema.safeParse({ ...message, extra: true }).success).toBe(false)
    expect(dmMessageSchema.safeParse({ ...message, kind: 'SYSTEM', senderRef: null }).success).toBe(
      true,
    )
    expect(dmMessageSchema.safeParse({ ...message, sentAt: 'yesterday' }).success).toBe(false)
  })

  it('dm:send requires a retry-safe clientMessageId and a non-blank body', () => {
    const payload = {
      conversationRef: CONV,
      clientMessageId: 'cm-0000000001',
      body: 'Sounds good. Around 4?',
    }
    expect(dmSendPayloadSchema.parse(payload)).toEqual(payload)
    expect(
      dmSendPayloadSchema.safeParse({
        ...payload,
        requestId: 'req-00000001',
        idempotencyKey: 'idem-00000001',
      }).success,
    ).toBe(true)
    expect(dmSendPayloadSchema.safeParse({ ...payload, clientMessageId: 'short' }).success).toBe(
      false,
    )
    expect(
      dmSendPayloadSchema.safeParse({ ...payload, clientMessageId: 'bad id with spaces' }).success,
    ).toBe(false)
    expect(dmSendPayloadSchema.safeParse({ ...payload, body: ' \n ' }).success).toBe(false)
    expect(
      dmSendPayloadSchema.safeParse({ ...payload, conversationRef: 'not-a-uuid' }).success,
    ).toBe(false)
    expect(dmSendPayloadSchema.safeParse({ ...payload, preview: 'leak' }).success).toBe(false)
  })

  it('dm:read and dm:typing carry only scoped identifiers', () => {
    expect(dmReadPayloadSchema.parse({ conversationRef: CONV })).toEqual({ conversationRef: CONV })
    expect(
      dmReadPayloadSchema.parse({ conversationRef: CONV, lastReadMessageRef: MSG })
        .lastReadMessageRef,
    ).toBe(MSG)
    expect(dmReadPayloadSchema.safeParse({ conversationRef: CONV, other: USER_A }).success).toBe(
      false,
    )
    expect(dmTypingPayloadSchema.parse({ conversationRef: CONV, typing: true }).typing).toBe(true)
    expect(dmTypingPayloadSchema.safeParse({ conversationRef: CONV, typing: 'yes' }).success).toBe(
      false,
    )
    expect(dmTypingAckSchema.parse({ conversationRef: CONV }).conversationRef).toBe(CONV)
  })

  it('send results and server pushes reuse the DM shapes', () => {
    const mine = { ...message, mine: true, clientMessageId: 'cm-0000000001' }
    expect(dmSendResultSchema.parse({ conversationRef: CONV, message: mine }).message.mine).toBe(
      true,
    )
    expect(dmMessageEventSchema.parse({ conversationRef: CONV, message }).message.ref).toBe(MSG)
    expect(
      dmMessageEventSchema.safeParse({ conversationRef: CONV, message, preview: 'x' }).success,
    ).toBe(false)
    const rows = dmConversationResponseSchema.parse({ conversation })
    expect(rows.conversation.canSend).toBe(true)
    expect(dmConversationEventSchema.parse({ conversation }).conversation.ref).toBe(CONV)
  })

  it('a conversation stays readable after removal: canSend false with a null last message is valid', () => {
    expect(dmConversationSummarySchema.parse({ ...conversation, canSend: false }).canSend).toBe(
      false,
    )
    expect(
      dmConversationSummarySchema.parse({ ...conversation, lastMessage: null }).lastMessage,
    ).toBeNull()
    expect(
      dmConversationSummarySchema.safeParse({ ...conversation, other: { ...participant } }).success,
    ).toBe(true)
    expect(
      dmConversationSummarySchema.safeParse({
        ...conversation,
        other: { publicRef: USER_A, nickname: 'Nadia', tag: 'Y82A', avatarKey: 'av-02' },
      }).success,
    ).toBe(false)
    expect(dmConversationSummarySchema.safeParse({ ...conversation, canSend: 'yes' }).success).toBe(
      false,
    )
  })

  it('read results and typing acks are strict', () => {
    expect(
      dmReadResultSchema.parse({ conversationRef: CONV, readAt: NOW, unreadCount: 0 }).unreadCount,
    ).toBe(0)
    expect(
      dmReadResultSchema.safeParse({ conversationRef: CONV, readAt: NOW, unreadCount: -1 }).success,
    ).toBe(false)
    expect(dmReadResultSchema.safeParse({ conversationRef: CONV, readAt: NOW }).success).toBe(false)
  })
})

describe('notification contracts', () => {
  it('notification data carries references and never a message preview', () => {
    const parsed = notificationDataSchema.parse({
      ...notification.data,
      body: 'private words',
      preview: 'private words',
    })
    expect('body' in parsed).toBe(false)
    expect('preview' in parsed).toBe(false)
    expect(parsed).toEqual({ conversationRef: CONV, messageRef: MSG })
    expect(notificationDataSchema.safeParse({ roomType: 'trio' }).success).toBe(false)
    expect(notificationDataSchema.safeParse({ inviteStatus: 'CANCELLED' }).success).toBe(false)
  })

  it('a notification view and list are strict', () => {
    expect(notificationViewSchema.parse(notification)).toEqual(notification)
    expect(notificationViewSchema.safeParse({ ...notification, body: 'hello' }).success).toBe(true)
    expect(
      notificationViewSchema.safeParse({ ...notification, body: 'x'.repeat(501) }).success,
    ).toBe(false)
    expect(notificationViewSchema.safeParse({ ...notification, extra: true }).success).toBe(false)
    expect(notificationViewSchema.safeParse({ ...notification, target: 'ROOM' }).success).toBe(
      false,
    )
    expect(notificationViewSchema.safeParse({ ...notification, actor: null }).success).toBe(true)
    expect(notificationViewSchema.safeParse({ ...notification, readAt: NOW }).success).toBe(true)
    expect(
      notificationsListResponseSchema.parse({
        items: [notification],
        nextCursor: null,
        unreadCount: 1,
      }).items,
    ).toHaveLength(1)
    expect(
      notificationReadResponseSchema.parse({
        notification: { ...notification, readAt: NOW },
        unreadCount: 0,
      }).unreadCount,
    ).toBe(0)
    expect(notificationChangedEventSchema.parse({ unreadCount: 3 }).unreadCount).toBe(3)
    expect(notificationChangedEventSchema.safeParse({ unreadCount: 3, ref: CONV }).success).toBe(
      false,
    )
  })

  it('notificationActionText and notificationTarget map every type', () => {
    const text = (type: Parameters<typeof notificationActionText>[0]['type'], data = {}) =>
      notificationActionText({ type, title: 'Stored title', data })
    expect(text('FRIEND_REQUEST')).toBe('sent you a friend request')
    expect(text('FRIEND_ACCEPTED')).toBe('accepted your request')
    expect(text('MESSAGE')).toBe('sent you a message')
    expect(text('ROOM_INVITE', { roomType: 'duo' })).toBe('invited you to a Duo room')
    expect(text('ROOM_INVITE', { roomType: 'squad' })).toBe('invited you to a Squad room')
    expect(text('ROOM_INVITE', { inviteStatus: 'ACCEPTED' })).toBe(
      'accepted your Duo room invitation',
    )
    expect(text('ROOM_INVITE', { roomType: 'squad', inviteStatus: 'DECLINED' })).toBe(
      'declined your Squad room invitation',
    )
    expect(text('GAME_INVITE', { gameType: 'LUDO' })).toBe('invited you to play Ludo')
    expect(text('GAME_INVITE', { inviteStatus: 'ACCEPTED' })).toBe('accepted your Ludo invitation')
    expect(text('GAME_INVITE', { gameType: 'CHESS', inviteStatus: 'DECLINED' })).toBe(
      'declined your Chess invitation',
    )
    expect(text('REPORT_UPDATE')).toBe('updated your report')
    expect(text('MODERATION')).toBe('sent you a moderation notice')
    expect(text('SYSTEM')).toBe('Stored title')

    expect(notificationTarget('FRIEND_REQUEST', {})).toBe('FRIEND_REQUEST')
    expect(notificationTarget('FRIEND_ACCEPTED', {})).toBe('FRIEND_ACCEPTED')
    expect(notificationTarget('MESSAGE', { conversationRef: CONV })).toBe('CONVERSATION')
    expect(notificationTarget('MESSAGE', {})).toBe('NONE')
    expect(notificationTarget('ROOM_INVITE', { inviteRef: INVITE })).toBe('INVITE')
    expect(notificationTarget('GAME_INVITE', {})).toBe('NONE')
    expect(notificationTarget('REPORT_UPDATE', {})).toBe('NONE')
    expect(notificationTarget('SYSTEM', {})).toBe('NONE')
  })
})

describe('friend-room invitation contracts', () => {
  it('enforces exactly one friend for Duo and three for Squad, with no duplicates', () => {
    expect(
      inviteCreateRequestSchema.safeParse({ inviteeRefs: [USER_A], roomType: 'duo' }).success,
    ).toBe(true)
    expect(inviteCreateRequestSchema.safeParse({ inviteeRefs: [], roomType: 'duo' }).success).toBe(
      false,
    )
    expect(
      inviteCreateRequestSchema.safeParse({ inviteeRefs: [USER_A, USER_B], roomType: 'duo' })
        .success,
    ).toBe(false)
    expect(
      inviteCreateRequestSchema.safeParse({
        inviteeRefs: [USER_A, USER_B, USER_C],
        roomType: 'squad',
      }).success,
    ).toBe(true)
    expect(
      inviteCreateRequestSchema.safeParse({ inviteeRefs: [USER_A, USER_B], roomType: 'squad' })
        .success,
    ).toBe(false)
    expect(
      inviteCreateRequestSchema.safeParse({ inviteeRefs: [USER_A, USER_A], roomType: 'duo' })
        .success,
    ).toBe(false)
    expect(
      inviteCreateRequestSchema.safeParse({
        inviteeRefs: [USER_A, USER_B, USER_A, USER_C],
        roomType: 'squad',
      }).success,
    ).toBe(false)
    expect(
      inviteCreateRequestSchema.safeParse({ inviteeRefs: [USER_A], roomType: 'duo', targetId: 'x' })
        .success,
    ).toBe(false)
  })

  it('game invitations reuse the same request and must name a compatible game', () => {
    const ludo = {
      inviteeRefs: [USER_A, USER_B, USER_C],
      roomType: 'squad',
      intent: 'GAME',
      gameType: 'LUDO',
    }
    const chess = { inviteeRefs: [USER_A], roomType: 'duo', intent: 'GAME', gameType: 'CHESS' }
    expect(inviteCreateRequestSchema.safeParse(ludo).success).toBe(true)
    expect(inviteCreateRequestSchema.safeParse(chess).success).toBe(true)
    expect(inviteCreateRequestSchema.safeParse({ ...ludo, gameType: null }).success).toBe(false)
    expect(
      inviteCreateRequestSchema.safeParse({
        ...chess,
        roomType: 'squad',
        inviteeRefs: [USER_A, USER_B, USER_C],
      }).success,
    ).toBe(false)
    expect(
      inviteCreateRequestSchema.safeParse({
        inviteeRefs: [USER_A],
        roomType: 'duo',
        gameType: 'LUDO',
      }).success,
    ).toBe(false)
    expect(
      inviteCreateRequestSchema.safeParse({
        inviteeRefs: [USER_A],
        roomType: 'duo',
        intent: 'ROOM',
        gameType: null,
      }).success,
    ).toBe(true)
    expect(inviteCreateRequestSchema.safeParse({ ...chess, gameType: 'SNAKES' }).success).toBe(
      false,
    )
  })

  it('invite views are personalized, bounded and strict', () => {
    expect(roomInviteViewSchema.parse(invite)).toEqual(invite)
    expect(
      roomInviteViewSchema.safeParse({
        ...invite,
        status: 'COMPLETED',
        roomId: 'room-1',
        canRespond: false,
      }).success,
    ).toBe(true)
    expect(roomInviteViewSchema.safeParse({ ...invite, status: 'MAYBE' }).success).toBe(false)
    expect(roomInviteViewSchema.safeParse({ ...invite, seats: [] }).success).toBe(false)
    expect(roomInviteViewSchema.safeParse({ ...invite, myRole: 'spectator' }).success).toBe(false)
    expect(roomInviteViewSchema.safeParse({ ...invite, waitingCount: 4 }).success).toBe(false)
    expect(roomInviteViewSchema.safeParse({ ...invite, extra: true }).success).toBe(false)
    expect(inviteResponseSchema.parse({ invite }).invite.ref).toBe(INVITE)
    expect(invitesOverviewSchema.parse({ incoming: [invite], outgoing: [] }).incoming).toHaveLength(
      1,
    )
    expect(inviteStatusSchema.safeParse('EXPIRED').success).toBe(true)
    expect(inviteStatusSchema.safeParse('PENDING').success).toBe(true)
  })

  it('labels room invitations and keeps DM events account-only', () => {
    expect(inviteRoomLabel('duo')).toBe('Duo room')
    expect(inviteRoomLabel('squad')).toBe('Squad room')
    for (const event of ACCOUNT_ONLY_SOCKET_EVENTS) {
      expect(CLIENT_SOCKET_EVENTS).toContain(event)
      expect(PUBLIC_SOCKET_EVENTS).not.toContain(event)
    }
    expect(ACCOUNT_ONLY_SOCKET_EVENTS).toEqual(['dm:send', 'dm:read', 'dm:typing'])
    // Server pushes for private state are never public events either.
    for (const push of [
      'dm:message',
      'dm:conversation',
      'notification:new',
      'notification:changed',
      'invite:update',
    ]) {
      expect(PUBLIC_SOCKET_EVENTS).not.toContain(push)
    }
  })
})
