import { describe, expect, it } from 'vitest'
import {
  ROOM_CHAT_BUFFER_MAX_MESSAGES,
  ROOM_EMOJI,
  ROOM_END_REASONS,
  ROOM_MESSAGE_MAX_LENGTH,
  ROOM_TYPING_THROTTLE_MS,
  ROOM_TYPING_TTL_MS,
  normalizeDraft,
  roomEndedEventSchema,
  roomLeavePayloadSchema,
  roomLeaveResultSchema,
  roomMessageEventSchema,
  roomResumePayloadSchema,
  roomResumeSchema,
  roomSendPayloadSchema,
  roomSendResultSchema,
  senderLabel,
  typingAckSchema,
  typingEventPayloadSchema,
} from './chat.js'

const ROOM = '5b0e4c1a-2f4d-4c8e-9a51-0f6d7c8b9a10'
const MSG = 'msg-0001-abcd'

const MEMBER_SENDER = {
  kind: 'member' as const,
  publicRef: 'GC-7K2M-9QX4',
  nickname: 'Nadia',
  avatarKey: 'av-02',
}

describe('Phase 14 room chat contracts', () => {
  it('pins the bounded buffer, typing window and emoji list', () => {
    expect(ROOM_CHAT_BUFFER_MAX_MESSAGES).toBe(50)
    expect(ROOM_TYPING_TTL_MS).toBe(5000)
    expect(ROOM_TYPING_THROTTLE_MS).toBeLessThan(ROOM_TYPING_TTL_MS)
    expect(ROOM_MESSAGE_MAX_LENGTH).toBe(500)
    expect(ROOM_EMOJI.length).toBeGreaterThanOrEqual(12)
    expect(new Set(ROOM_EMOJI).size).toBe(ROOM_EMOJI.length)
    expect(ROOM_END_REASONS).toContain('left')
  })

  it('accepts a strict room:send payload and rejects spoofed or blank bodies', () => {
    const ok = roomSendPayloadSchema.safeParse({
      roomId: ROOM,
      clientMessageId: MSG,
      body: 'Just finished Haikyu!!',
      idempotencyKey: 'idem-key-0001',
      requestId: 'req-key-0001',
    })
    expect(ok.success).toBe(true)
    expect(
      roomSendPayloadSchema.safeParse({ roomId: ROOM, clientMessageId: MSG, body: '   ' }).success,
    ).toBe(false)
    expect(
      roomSendPayloadSchema.safeParse({ roomId: ROOM, clientMessageId: MSG, body: '' }).success,
    ).toBe(false)
    expect(
      roomSendPayloadSchema.safeParse({
        roomId: ROOM,
        clientMessageId: MSG,
        body: 'x'.repeat(ROOM_MESSAGE_MAX_LENGTH + 1),
      }).success,
    ).toBe(false)
    expect(
      roomSendPayloadSchema.safeParse({
        roomId: ROOM,
        clientMessageId: MSG,
        body: 'hi',
        senderId: 'u1',
      }).success,
    ).toBe(false)
    expect(
      roomSendPayloadSchema.safeParse({ roomId: ROOM, clientMessageId: 'bad id', body: 'hi' })
        .success,
    ).toBe(false)
    expect(
      roomSendPayloadSchema.safeParse({ roomId: '', clientMessageId: MSG, body: 'hi' }).success,
    ).toBe(false)
  })

  it('validates resume, leave and typing payloads strictly', () => {
    expect(roomResumePayloadSchema.safeParse({ roomId: ROOM }).success).toBe(true)
    expect(roomResumePayloadSchema.safeParse({ roomId: ROOM, afterSeq: 0 }).success).toBe(true)
    expect(roomResumePayloadSchema.safeParse({ roomId: ROOM, afterSeq: -1 }).success).toBe(false)
    expect(roomResumePayloadSchema.safeParse({ roomId: ROOM, afterSeq: 1.5 }).success).toBe(false)
    expect(
      roomResumePayloadSchema.safeParse({ roomId: ROOM, afterSeq: 3, take: 100 }).success,
    ).toBe(false)
    expect(roomLeavePayloadSchema.safeParse({ roomId: ROOM }).success).toBe(true)
    expect(roomLeavePayloadSchema.safeParse({ roomId: ROOM, reason: 'x' }).success).toBe(false)
    expect(typingEventPayloadSchema.safeParse({ roomId: ROOM }).success).toBe(true)
    expect(typingEventPayloadSchema.safeParse({ roomId: ROOM, nickname: 'Nadia' }).success).toBe(
      false,
    )
    expect(typingAckSchema.safeParse({ roomId: ROOM }).success).toBe(true)
    expect(roomLeaveResultSchema.safeParse({ roomId: ROOM, ended: true }).success).toBe(true)
    expect(roomLeaveResultSchema.safeParse({ roomId: ROOM, ended: 'yes' }).success).toBe(false)
  })

  it('validates a delivered message with an increasing positive sequence number', () => {
    const message = {
      roomId: ROOM,
      seq: 1,
      messageId: MSG,
      sender: MEMBER_SENDER,
      body: 'Hey! Anyone here into anime?',
      sentAt: '2026-12-21T10:00:00.000Z',
    }
    expect(roomMessageEventSchema.safeParse(message).success).toBe(true)
    expect(roomMessageEventSchema.safeParse({ ...message, seq: 0 }).success).toBe(false)
    expect(roomMessageEventSchema.safeParse({ ...message, seq: 1.25 }).success).toBe(false)
    expect(roomMessageEventSchema.safeParse({ ...message, body: '' }).success).toBe(false)
    expect(roomMessageEventSchema.safeParse({ ...message, extra: true }).success).toBe(false)
    // A guest sender is the guest view only: nickname and ephemeral guest id.
    expect(
      roomMessageEventSchema.safeParse({
        ...message,
        sender: { kind: 'guest', guestId: 'g-12345678', nickname: 'Rafi' },
      }).success,
    ).toBe(true)
    expect(
      roomSendResultSchema.safeParse({
        roomId: ROOM,
        messageId: MSG,
        seq: 2,
        sentAt: message.sentAt,
      }).success,
    ).toBe(true)
    expect(
      roomSendResultSchema.safeParse({
        roomId: ROOM,
        messageId: MSG,
        seq: 0,
        sentAt: message.sentAt,
      }).success,
    ).toBe(false)
  })

  it('validates resume data and the room-ended notice', () => {
    const resume = {
      room: {
        roomId: ROOM,
        roomType: 'duo' as const,
        createdAt: '2026-12-21T09:59:00.000Z',
        members: [
          MEMBER_SENDER,
          { kind: 'guest' as const, guestId: 'g-12345678', nickname: 'Rafi' },
        ],
      },
      self: MEMBER_SENDER,
      messages: [],
      lastSeq: 0,
      typing: [],
      serverTime: 1_800_000_000_000,
    }
    expect(roomResumeSchema.safeParse(resume).success).toBe(true)
    expect(roomResumeSchema.safeParse({ ...resume, lastSeq: -1 }).success).toBe(false)
    expect(
      roomResumeSchema.safeParse({
        ...resume,
        typing: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
      }).success,
    ).toBe(false)
    expect(
      roomEndedEventSchema.safeParse({
        roomId: ROOM,
        reason: 'left',
        at: '2026-12-21T10:05:00.000Z',
        by: MEMBER_SENDER,
      }).success,
    ).toBe(true)
    expect(
      roomEndedEventSchema.safeParse({
        roomId: ROOM,
        reason: 'timeout',
        at: '2026-12-21T10:05:00.000Z',
        by: null,
      }).success,
    ).toBe(true)
    expect(
      roomEndedEventSchema.safeParse({ roomId: ROOM, reason: 'bored', at: 'x', by: null }).success,
    ).toBe(false)
  })

  it('formats sender labels and normalizes drafts without touching inner text', () => {
    expect(senderLabel({ kind: 'member', nickname: 'Nadia', tag: 'Y82A' })).toBe('Nadia#Y82A')
    expect(senderLabel({ kind: 'member', nickname: 'Nadia' })).toBe('Nadia')
    expect(senderLabel({ kind: 'guest', nickname: 'Rafi', tag: 'ZZZZ' })).toBe('Rafi')
    expect(normalizeDraft('  hello  there \r\nfriend  ')).toBe('hello  there \nfriend')
    expect(normalizeDraft('   ')).toBe('')
  })
})
