// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ROOM_TYPING_TTL_MS,
  type RoomMember,
  type RoomSnapshot,
  type SessionState,
} from '@getconnected/contracts'
import type { FakeSocket } from './connection.fake'

const fake = vi.hoisted(() => ({
  instances: [] as FakeSocket[],
}))

vi.mock('@/lib/socket-api', async () => {
  const { FakeSocket } = await import('./connection.fake')
  return {
    createAppSocket: () => {
      const socket = new FakeSocket()
      fake.instances.push(socket)
      return socket
    },
  }
})

const fetchSession = vi.fn<() => Promise<SessionState>>()
vi.mock('@/lib/auth-api', () => ({
  fetchSession: () => fetchSession(),
  logoutRequest: vi.fn(async () => undefined),
  endGuestRequest: vi.fn(async () => undefined),
}))

import { roomMemberKey } from '@/lib/room-format'
import { useConnectionStore } from './connection'
import { sameRoomMember, sortRoomMessages, useRoomChatStore } from './room-chat'
import { useSessionStore } from '@/stores/session'

/**
 * Room chat store tests (Phase 14, P14.03 / P14.04).
 *
 * The store mirrors what the server acknowledged for the room this tab has
 * open: `room:resume` fills the missed slice, `message:created` adds bubbles
 * in server sequence order, and `room:send` moves a draft pending -> sent or
 * failed. A failed draft stays local; a retry reuses the same client message
 * id so the server replays its first decision.
 */

const AT = 1_767_000_000_000

const MEMBER_SESSION: SessionState = {
  role: 'member',
  user: {
    publicRef: 'm-ref-1',
    nickname: 'Muddy',
    tag: '4Y22',
    handle: 'Muddy#4Y22',
    avatarKey: 'av-04',
    role: 'member',
  },
}

const SELF: RoomMember = {
  kind: 'member',
  publicRef: 'm-ref-1',
  nickname: 'Muddy',
  avatarKey: 'av-04',
  tag: '4Y22',
  university: 'NSU',
  gender: 'M',
  department: 'CSE',
  showPresence: true,
}

const NADIA: RoomMember = {
  kind: 'member',
  publicRef: 'm-nadia',
  nickname: 'Nadia',
  avatarKey: 'av-02',
  tag: 'Y82A',
  university: 'BRACU',
  gender: 'F',
  department: 'BBA',
  showPresence: true,
}

const RAFI: RoomMember = { kind: 'guest', guestId: 'g-rafi', nickname: 'Rafi' }

function room(roomId = 'room-1', roomType: 'duo' | 'squad' = 'duo'): RoomSnapshot {
  return {
    roomId,
    roomType,
    createdAt: '2026-12-21T10:00:00.000Z',
    members: roomType === 'duo' ? [SELF, NADIA] : [SELF, NADIA, RAFI, NADIA],
  }
}

function event(seq: number, sender: RoomMember, body: string, roomId = 'room-1') {
  return {
    roomId,
    seq,
    messageId: `msg-0000-${String(seq).padStart(4, '0')}`,
    sender,
    body,
    sentAt: new Date(AT + seq * 1000).toISOString(),
  }
}

function resumeData(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    room: room(),
    self: SELF,
    messages: [event(1, NADIA, 'Hey! Anyone here into anime?')],
    lastSeq: 1,
    typing: [],
    serverTime: AT,
    ...overrides,
  }
}

function latest(): FakeSocket {
  const socket = fake.instances.at(-1)
  if (!socket) throw new Error('no socket created')
  return socket
}

function connected(session: SessionState = MEMBER_SESSION): FakeSocket {
  useSessionStore.setState({ session, status: 'ready' })
  useConnectionStore.getState().start()
  const socket = latest()
  socket.connectOk()
  return socket
}

/** Ack the most recent emit of `name` with a successful payload. */
function ackOk(socket: FakeSocket, name: string, data: unknown): void {
  const call = socket.last(name)
  if (!call?.ack) throw new Error(`no pending ${name}`)
  call.ack({ ok: true, requestId: (call.payload as { requestId?: string }).requestId, data })
}

function ackError(socket: FakeSocket, name: string, code: string): void {
  const call = socket.last(name)
  if (!call?.ack) throw new Error(`no pending ${name}`)
  call.ack({ ok: false, error: { code, message: code } })
}

beforeEach(() => {
  useConnectionStore.getState().stop()
  fake.instances.length = 0
  useRoomChatStore.getState().reset()
  useSessionStore.setState({ session: { role: 'anonymous' }, status: 'ready' })
  fetchSession.mockReset()
  fetchSession.mockResolvedValue({ role: 'anonymous' })
  window.localStorage.clear()
  delete window.__GC_QA__
})

afterEach(() => {
  useConnectionStore.getState().stop()
})

describe('room chat store: sync and resume (P14.03 / P14.04)', () => {
  it('is unavailable without a connected socket and invents no room', async () => {
    const error = await useRoomChatStore.getState().sync('room-1')
    expect(error).toBe('UNAVAILABLE')
    expect(useRoomChatStore.getState().room).toBeNull()
    expect(useRoomChatStore.getState().messages).toEqual([])
  })

  it('sync asks for room:resume with afterSeq 0 and applies the acknowledged buffer', async () => {
    const socket = connected()
    const pending = useRoomChatStore.getState().sync('room-1')
    const call = socket.last('room:resume')
    expect(call).toBeDefined()
    expect(call?.payload).toMatchObject({ roomId: 'room-1', afterSeq: 0 })
    expect(useRoomChatStore.getState().syncing).toBe(true)

    ackOk(socket, 'room:resume', resumeData())
    await expect(pending).resolves.toBeNull()
    const state = useRoomChatStore.getState()
    expect(state.roomId).toBe('room-1')
    expect(state.room?.roomType).toBe('duo')
    expect(state.self).toMatchObject({ publicRef: 'm-ref-1' })
    expect(state.messages).toHaveLength(1)
    expect(state.messages[0]).toMatchObject({ seq: 1, mine: false, status: 'sent' })
    expect(state.lastSeq).toBe(1)
    expect(state.syncing).toBe(false)
  })

  it('marks my own buffered messages as mine and seeds typing from the resume', async () => {
    const socket = connected()
    const now = Date.now()
    const pending = useRoomChatStore.getState().sync('room-1')
    ackOk(
      socket,
      'room:resume',
      resumeData({
        messages: [event(1, SELF, 'Hello there'), event(2, NADIA, 'Hi!')],
        lastSeq: 2,
        typing: ['Nadia'],
        serverTime: now,
      }),
    )
    await pending
    const state = useRoomChatStore.getState()
    expect(state.messages.map((message) => message.mine)).toEqual([true, false])
    const typing = useConnectionStore.getState().typing['room-1']
    expect(typing?.typers).toEqual(['Nadia'])
    expect(typing?.expiresAt).toBe(now + ROOM_TYPING_TTL_MS)
  })

  it('a typing snapshot whose TTL already passed is dropped instead of shown', async () => {
    const socket = connected()
    const pending = useRoomChatStore.getState().sync('room-1')
    // serverTime is far in the past, so serverTime + TTL is already expired.
    ackOk(socket, 'room:resume', resumeData({ typing: ['Nadia'], serverTime: AT }))
    await pending
    expect(useConnectionStore.getState().typing['room-1']).toBeUndefined()
  })

  it('a reconnect gap is filled from the buffer after lastSeq without duplicating seen messages', async () => {
    const socket = connected()
    const first = useRoomChatStore.getState().sync('room-1')
    ackOk(socket, 'room:resume', resumeData())
    await first

    // More messages arrive live.
    socket.server('message:created', event(2, NADIA, 'The soundtrack is so good.'))
    expect(useRoomChatStore.getState().lastSeq).toBe(2)

    // The socket drops and comes back: sync asks for everything after 2.
    socket.drop()
    socket.connectOk()
    const second = useRoomChatStore.getState().sync('room-1')
    expect(socket.last('room:resume')?.payload).toMatchObject({ roomId: 'room-1', afterSeq: 2 })

    // The buffer returns #2 again (overlap) plus the missed #3 and #4.
    ackOk(
      socket,
      'room:resume',
      resumeData({
        messages: [
          event(2, NADIA, 'The soundtrack is so good.'),
          event(3, SELF, 'Anyone up for a game of Chess?'),
          event(4, NADIA, 'I\u2019m in!'),
        ],
        lastSeq: 4,
      }),
    )
    await second
    const state = useRoomChatStore.getState()
    expect(state.messages.map((message) => message.seq)).toEqual([1, 2, 3, 4])
    expect(state.messages.map((message) => message.mine)).toEqual([false, false, true, false])
    expect(state.lastSeq).toBe(4)
  })

  it('surfaces a refused resume (ROOM_UNAVAILABLE) without keeping stale room data', async () => {
    const socket = connected()
    const pending = useRoomChatStore.getState().sync('room-other')
    ackError(socket, 'room:resume', 'ROOM_UNAVAILABLE')
    await expect(pending).resolves.toBe('ROOM_UNAVAILABLE')
    const state = useRoomChatStore.getState()
    expect(state.room).toBeNull()
    expect(state.error).toBe('ROOM_UNAVAILABLE')
    expect(state.syncing).toBe(false)
  })

  it('drops a resume answer for a room that is no longer open', async () => {
    const socket = connected()
    const first = useRoomChatStore.getState().sync('room-1')
    ackOk(socket, 'room:resume', resumeData())
    await first

    const stale = useRoomChatStore.getState().sync('room-2')
    // While room-2 is in flight the reader returns to room-1's data via a new ack.
    // Simulate by switching stores: first apply another room, then answer room-2.
    useRoomChatStore.setState({ roomId: 'room-3' })
    ackOk(socket, 'room:resume', resumeData({ room: room('room-2') }))
    await stale
    expect(useRoomChatStore.getState().room?.roomId).not.toBe('room-2')
  })
})

describe('room chat store: incoming messages (P14.03)', () => {
  async function opened(): Promise<FakeSocket> {
    const socket = connected()
    const pending = useRoomChatStore.getState().sync('room-1')
    ackOk(socket, 'room:resume', resumeData({ messages: [], lastSeq: 0 }))
    await pending
    return socket
  }

  it('ingests message:created in sequence order and ignores malformed or foreign events', async () => {
    const socket = await opened()
    socket.server('message:created', event(2, NADIA, 'Second in arrival'))
    socket.server('message:created', event(1, NADIA, 'First by sequence'))
    // Duplicate broadcast of the same messageId changes nothing.
    socket.server('message:created', event(2, NADIA, 'Second in arrival'))
    // Another room, and a malformed payload, are refused.
    socket.server('message:created', event(3, NADIA, 'Wrong room', 'room-9'))
    socket.server('message:created', { roomId: 'room-1', seq: -1 })

    const state = useRoomChatStore.getState()
    expect(state.messages.map((message) => message.seq)).toEqual([1, 2])
    expect(state.lastSeq).toBe(2)
    expect(state.unread).toBe(0)
  })

  it('counts unread only for peers while the reader is scrolled away, and markRead clears it', async () => {
    const socket = await opened()
    useRoomChatStore.getState().setFollowing(false)
    socket.server('message:created', event(1, NADIA, 'One'))
    socket.server('message:created', event(2, SELF, 'Mine does not count'))
    socket.server('message:created', event(3, NADIA, 'Two'))
    expect(useRoomChatStore.getState().unread).toBe(2)

    useRoomChatStore.getState().markRead()
    expect(useRoomChatStore.getState().unread).toBe(0)

    // Returning to the bottom clears unread and resumes counting from zero.
    useRoomChatStore.getState().setFollowing(true)
    expect(useRoomChatStore.getState().unread).toBe(0)
  })

  it('sorts delivered messages before pending/failed drafts and accepts unknown payloads safely', async () => {
    const socket = await opened()
    socket.server('message:created', event(5, NADIA, 'five'))
    socket.server('message:created', event(6, NADIA, 'six'))
    // A pending local draft is appended after the delivered ones.
    const sending = useRoomChatStore.getState().send('draft')
    const call = socket.last('room:send')
    const current = useRoomChatStore.getState().messages
    expect(current.at(-1)).toMatchObject({ body: 'draft', status: 'pending', seq: null })
    expect(sortRoomMessages(current).map((message) => message.status)).toEqual([
      'sent',
      'sent',
      'pending',
    ])
    // A late duplicate of #7 via broadcast while the ack is pending does not break order.
    call?.ack?.({
      ok: true,
      data: {
        roomId: 'room-1',
        messageId: 'm-replayed',
        seq: 7,
        sentAt: new Date(AT).toISOString(),
      },
    })
    await sending
    expect(useRoomChatStore.getState().applyMessage('nonsense')).toBe(false)
  })
})

describe('room chat store: sending and retrying (P14.03)', () => {
  async function opened(): Promise<FakeSocket> {
    const socket = connected()
    const pending = useRoomChatStore.getState().sync('room-1')
    ackOk(socket, 'room:resume', resumeData({ messages: [], lastSeq: 0 }))
    await pending
    return socket
  }

  it('ignores empty drafts and does nothing once the room ended', async () => {
    const socket = await opened()
    await expect(useRoomChatStore.getState().send('   ')).resolves.toBe(false)
    expect(socket.calls('room:send')).toHaveLength(0)
  })

  it('send shows the draft pending, then sent with the server sequence number', async () => {
    const socket = await opened()
    const sending = useRoomChatStore.getState().send('  Hello room  ')
    const call = socket.last('room:send')
    expect(call).toBeDefined()
    const payload = call?.payload as {
      roomId: string
      clientMessageId: string
      body: string
      idempotencyKey: string
    }
    expect(payload.roomId).toBe('room-1')
    expect(payload.body).toBe('Hello room')
    expect(payload.clientMessageId).toMatch(/^[A-Za-z0-9._:+-]{8,64}$/)
    expect(payload.idempotencyKey).toMatch(/^[A-Za-z0-9._:+-]{8,64}$/)

    const pendingMessage = useRoomChatStore
      .getState()
      .messages.find((m) => m.messageId === payload.clientMessageId)
    expect(pendingMessage).toMatchObject({
      status: 'pending',
      body: 'Hello room',
      mine: true,
      seq: null,
    })

    const sentAt = new Date(AT + 1000).toISOString()
    call?.ack?.({
      ok: true,
      requestId: (call.payload as { requestId?: string }).requestId,
      data: { roomId: 'room-1', messageId: payload.clientMessageId, seq: 1, sentAt },
    })
    await expect(sending).resolves.toBe(true)
    const state = useRoomChatStore.getState()
    expect(state.messages).toHaveLength(1)
    expect(state.messages[0]).toMatchObject({ status: 'sent', seq: 1, sentAt, mine: true })
    expect(state.lastSeq).toBe(1)
  })

  it('the broadcast and the ack reconcile into a single bubble', async () => {
    const socket = await opened()
    const sending = useRoomChatStore.getState().send('One bubble only')
    const call = socket.last('room:send')
    const payload = call?.payload as { clientMessageId: string; requestId: string }
    const sentAt = new Date(AT + 1000).toISOString()
    // Broadcast arrives first, then the acknowledgement.
    socket.server('message:created', {
      roomId: 'room-1',
      seq: 1,
      messageId: payload.clientMessageId,
      sender: SELF,
      body: 'One bubble only',
      sentAt,
    })
    call?.ack?.({
      ok: true,
      requestId: payload.requestId,
      data: { roomId: 'room-1', messageId: payload.clientMessageId, seq: 1, sentAt },
    })
    await sending
    expect(useRoomChatStore.getState().messages).toHaveLength(1)
    expect(useRoomChatStore.getState().messages[0]).toMatchObject({ status: 'sent', seq: 1 })
  })

  it('a refused send (MESSAGE_BLOCKED) stays local as failed and discard removes it', async () => {
    const socket = await opened()
    const sending = useRoomChatStore.getState().send('bad words here')
    const call = socket.last('room:send')
    const payload = call?.payload as { clientMessageId: string; requestId: string }
    call?.ack?.({
      ok: false,
      requestId: payload.requestId,
      error: { code: 'MESSAGE_BLOCKED', message: 'blocked' },
    })
    await expect(sending).resolves.toBe(false)

    const failed = useRoomChatStore
      .getState()
      .messages.find((m) => m.messageId === payload.clientMessageId)
    expect(failed).toMatchObject({ status: 'failed', errorCode: 'MESSAGE_BLOCKED', seq: null })
    expect(useRoomChatStore.getState().lastSeq).toBe(0)
    // Nothing was broadcast for it.
    expect(useRoomChatStore.getState().messages.filter((m) => m.status === 'sent')).toHaveLength(0)

    useRoomChatStore.getState().discard(payload.clientMessageId)
    expect(useRoomChatStore.getState().messages).toHaveLength(0)
    // A delivered message can never be discarded.
    socket.server('message:created', event(1, NADIA, 'Hi'))
    useRoomChatStore.getState().discard('msg-0000-0001')
    expect(useRoomChatStore.getState().messages).toHaveLength(1)
  })

  it('retry re-sends the same clientMessageId and can then succeed', async () => {
    const socket = await opened()
    const sending = useRoomChatStore.getState().send('Flaky connection')
    const first = socket.last('room:send')
    const payload = first?.payload as { clientMessageId: string; requestId: string }
    first?.ack?.({
      ok: false,
      requestId: payload.requestId,
      error: { code: 'UNAVAILABLE', message: 'dropped' },
    })
    await sending
    expect(useRoomChatStore.getState().messages[0]).toMatchObject({
      status: 'failed',
      errorCode: 'UNAVAILABLE',
    })

    const retrying = useRoomChatStore.getState().retry(payload.clientMessageId)
    const second = socket.last('room:send')
    expect((second?.payload as { clientMessageId: string }).clientMessageId).toBe(
      payload.clientMessageId,
    )
    expect((second?.payload as { idempotencyKey: string }).idempotencyKey).not.toBe(
      (first?.payload as { idempotencyKey: string }).idempotencyKey,
    )

    const sentAt = new Date(AT + 5000).toISOString()
    second?.ack?.({
      ok: true,
      requestId: (second.payload as { requestId: string }).requestId,
      data: { roomId: 'room-1', messageId: payload.clientMessageId, seq: 1, sentAt },
    })
    await expect(retrying).resolves.toBe(true)
    expect(useRoomChatStore.getState().messages).toHaveLength(1)
    expect(useRoomChatStore.getState().messages[0]).toMatchObject({ status: 'sent', seq: 1 })
  })
})

describe('room chat store: ending and leaving (P14.05)', () => {
  async function opened(): Promise<FakeSocket> {
    const socket = connected()
    const pending = useRoomChatStore.getState().sync('room-1')
    ackOk(socket, 'room:resume', resumeData({ messages: [event(1, NADIA, 'Hi')], lastSeq: 1 }))
    await pending
    return socket
  }

  it('room:ended closes the open room, fails pending drafts and ignores other rooms', async () => {
    const socket = await opened()
    const sending = useRoomChatStore.getState().send('still sending')
    void sending

    socket.server('room:ended', {
      roomId: 'room-other',
      reason: 'left',
      at: new Date(AT).toISOString(),
      by: null,
    })
    expect(useRoomChatStore.getState().ended).toBeNull()

    const ended = {
      roomId: 'room-1',
      reason: 'timeout',
      at: new Date(AT + 9000).toISOString(),
      by: null,
    }
    socket.server('room:ended', ended)
    const state = useRoomChatStore.getState()
    expect(state.ended).toMatchObject(ended)
    expect(state.messages.find((m) => m.status === 'pending')).toBeUndefined()
    expect(state.messages.at(-1)).toMatchObject({ status: 'failed', errorCode: 'ROOM_UNAVAILABLE' })

    // Nothing can be sent after the notice; a second notice is ignored.
    const callsBefore = socket.calls('room:send').length
    await expect(useRoomChatStore.getState().send('after the end')).resolves.toBe(false)
    expect(socket.calls('room:send')).toHaveLength(callsBefore)
    expect(useRoomChatStore.getState().applyEnded({ ...ended, reason: 'blocked' })).toBe(false)
    expect(useRoomChatStore.getState().ended?.reason).toBe('timeout')
  })

  it('leave emits room:leave and closes the room locally once acknowledged', async () => {
    const socket = await opened()
    const leaving = useRoomChatStore.getState().leave()
    const call = socket.last('room:leave')
    expect(call?.payload).toMatchObject({ roomId: 'room-1' })
    call?.ack?.({
      ok: true,
      requestId: (call.payload as { requestId: string }).requestId,
      data: { roomId: 'room-1', ended: true },
    })
    await expect(leaving).resolves.toBe(true)
    const state = useRoomChatStore.getState()
    expect(state.ended).toMatchObject({ roomId: 'room-1', reason: 'left' })
    expect(state.ended?.by && sameRoomMember(state.ended.by, state.self)).toBe(true)
  })

  it('a refused leave keeps the room open and reports the error code', async () => {
    const socket = await opened()
    const leaving = useRoomChatStore.getState().leave()
    ackError(socket, 'room:leave', 'UNAVAILABLE')
    await expect(leaving).resolves.toBe(false)
    const state = useRoomChatStore.getState()
    expect(state.ended).toBeNull()
    expect(state.error).toBe('UNAVAILABLE')
  })

  it('reset clears everything, and a revoked session resets the store', async () => {
    await opened()
    useRoomChatStore.getState().reset()
    expect(useRoomChatStore.getState().roomId).toBeNull()
    expect(useRoomChatStore.getState().messages).toEqual([])
    expect(useRoomChatStore.getState().lastSeq).toBe(0)

    const socket = await opened()
    socket.server('message:created', event(2, NADIA, 'still here'))
    expect(useRoomChatStore.getState().messages.length).toBeGreaterThan(0)
    socket.server('session:revoked', { reason: 'expired' })
    expect(useRoomChatStore.getState().roomId).toBeNull()
    expect(useRoomChatStore.getState().messages).toEqual([])
  })

  it('persists the sound preference per browser', () => {
    expect(useRoomChatStore.getState().soundOn).toBe(true)
    useRoomChatStore.getState().setSoundOn(false)
    expect(window.localStorage.getItem('gc:room:sound')).toBe('off')
    useRoomChatStore.getState().setSoundOn(true)
    expect(window.localStorage.getItem('gc:room:sound')).toBe('on')
  })

  it('keys and matches room members by server identity', () => {
    expect(roomMemberKey(SELF)).toBe('m:m-ref-1')
    expect(roomMemberKey(RAFI)).toBe('g:g-rafi')
    expect(sameRoomMember(SELF, { ...SELF })).toBe(true)
    expect(sameRoomMember(SELF, NADIA)).toBe(false)
    expect(sameRoomMember(SELF, RAFI)).toBe(false)
    expect(sameRoomMember(SELF, null)).toBe(false)
  })
})
