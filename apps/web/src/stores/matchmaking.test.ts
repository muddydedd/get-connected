// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MatchmakingSnapshot, SessionState } from '@getconnected/contracts'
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

import { useConnectionStore, onMatchFound } from './connection'
import { useMatchmakingStore } from './matchmaking'
import { useSessionStore } from '@/stores/session'

/**
 * Matchmaking store tests (Phase 12, P12.02 / P12.05).
 *
 * The store is a thin mirror of the server's answers over the one socket:
 * these tests pin that it only ever shows what `queue:join`, `queue:cancel`,
 * `room:snapshot` or `match:found` reported, that a refusal triggers a fresh
 * snapshot instead of a guessed state, and that malformed pushes are ignored.
 */

const MEMBER: SessionState = {
  role: 'member',
  user: {
    publicRef: '8f6c2a6e-2f0d-4a4e-9a0b-1b3c7d9e0f12',
    nickname: 'Muddy',
    tag: '4Y22',
    handle: 'Muddy#4Y22',
    avatarKey: 'av-04',
    role: 'member',
  },
}
const ANONYMOUS: SessionState = { role: 'anonymous' }

const AT = 1_767_000_000_000

function latest(): FakeSocket {
  const socket = fake.instances.at(-1)
  if (!socket) throw new Error('no socket created')
  return socket
}

function queued(): MatchmakingSnapshot {
  return {
    state: 'queued',
    queue: { roomType: 'duo', joinedAt: AT - 8000, expiresAt: AT + 592_000 },
    reservation: null,
    room: null,
    self: null,
    serverTime: AT,
  }
}

function idle(): MatchmakingSnapshot {
  return { state: 'idle', queue: null, reservation: null, room: null, self: null, serverTime: AT }
}

const SELF = {
  kind: 'member' as const,
  publicRef: 'p-ref-1',
  nickname: 'Muddy',
  avatarKey: 'av-04',
}
const OTHER = { kind: 'guest' as const, guestId: 'g-1', nickname: 'NightOwl' }

function foundEvent() {
  return {
    roomId: 'room-1',
    roomType: 'duo' as const,
    matchedAt: '2026-12-21T10:00:08.000Z',
    members: [SELF, OTHER],
    self: SELF,
  }
}

function connected(): FakeSocket {
  useSessionStore.setState({ session: MEMBER, status: 'ready' })
  useConnectionStore.getState().start()
  const socket = latest()
  socket.connectOk()
  return socket
}

beforeEach(() => {
  useConnectionStore.getState().stop()
  fake.instances.length = 0
  useMatchmakingStore.getState().reset()
  useSessionStore.setState({ session: ANONYMOUS, status: 'ready' })
  fetchSession.mockReset()
  fetchSession.mockResolvedValue(ANONYMOUS)
  delete window.__GC_QA__
})

afterEach(() => {
  useConnectionStore.getState().stop()
})

describe('matchmaking store (P12.02)', () => {
  it('is unavailable without a connected socket and never invents a queue entry', async () => {
    const store = useMatchmakingStore.getState()
    await expect(store.sync()).resolves.toBe(false)
    expect(useMatchmakingStore.getState().snapshot).toBeNull()
    expect(useMatchmakingStore.getState().error).toBe('UNAVAILABLE')

    await expect(store.join('duo')).resolves.toBe(false)
    expect(useMatchmakingStore.getState().snapshot).toBeNull()
    expect(useMatchmakingStore.getState().pending).toBeNull()
  })

  it('join emits queue:join with a request id and idempotency key and shows the acknowledged queue state', async () => {
    const socket = connected()
    const pending = useMatchmakingStore.getState().join('squad')
    expect(useMatchmakingStore.getState()).toMatchObject({
      pending: 'join',
      pendingRoomType: 'squad',
    })

    const call = socket.last('queue:join')
    expect(call).toBeDefined()
    const payload = call?.payload as { roomType: string; requestId: string; idempotencyKey: string }
    expect(payload.roomType).toBe('squad')
    expect(payload.requestId).toMatch(/^[A-Za-z0-9._:-]{8,64}$/)
    expect(payload.idempotencyKey).toMatch(/^[A-Za-z0-9._:-]{8,64}$/)

    call?.ack?.({
      ok: true,
      requestId: payload.requestId,
      data: {
        ...queued(),
        queue: { roomType: 'squad', joinedAt: AT, expiresAt: AT + 600_000 },
      },
    })
    await expect(pending).resolves.toBe(true)
    const state = useMatchmakingStore.getState()
    expect(state.snapshot?.state).toBe('queued')
    expect(state.snapshot?.queue?.roomType).toBe('squad')
    expect(state.pending).toBeNull()
    expect(state.error).toBeNull()
  })

  it('a QUEUE_CONFLICT refusal surfaces the code and immediately asks the server for the real state', async () => {
    const socket = connected()
    const pending = useMatchmakingStore.getState().join('duo')
    const join = socket.last('queue:join')
    join?.ack?.({
      ok: false,
      error: { code: 'QUEUE_CONFLICT', message: 'conflict' },
    })
    await expect(pending).resolves.toBe(false)

    // The store asked room:snapshot instead of guessing.
    await vi.waitFor(() => expect(socket.last('room:snapshot')).toBeDefined())
    const snapshotCall = socket.last('room:snapshot')
    snapshotCall?.ack?.({
      ok: true,
      requestId: (snapshotCall.payload as { requestId: string }).requestId,
      data: queued(),
    })
    await vi.waitFor(() => expect(useMatchmakingStore.getState().snapshot?.state).toBe('queued'))
    expect(useMatchmakingStore.getState().error).toBeNull()
  })

  it('cancel emits queue:cancel and an idle acknowledgement dismisses the search at once', async () => {
    const socket = connected()
    useMatchmakingStore.setState({ snapshot: queued(), syncAt: Date.now() })
    const pending = useMatchmakingStore.getState().cancel()
    const call = socket.last('queue:cancel')
    expect(call).toBeDefined()
    const payload = call?.payload as { requestId: string; idempotencyKey: string }
    call?.ack?.({ ok: true, requestId: payload.requestId, data: idle() })
    await expect(pending).resolves.toBe(true)
    expect(useMatchmakingStore.getState().snapshot?.state).toBe('idle')
    expect(useMatchmakingStore.getState().pending).toBeNull()
  })

  it('a match:found push moves the store into in_room with the room snapshot and refuses malformed payloads', async () => {
    const socket = connected()
    useMatchmakingStore.setState({ snapshot: queued(), syncAt: Date.now() })

    socket.server('match:found', { roomId: 'x' })
    expect(useMatchmakingStore.getState().snapshot?.state).toBe('queued')

    socket.server('match:found', foundEvent())
    const state = useMatchmakingStore.getState()
    expect(state.snapshot?.state).toBe('in_room')
    expect(state.snapshot?.room?.roomId).toBe('room-1')
    expect(state.snapshot?.room?.members).toHaveLength(2)
    expect(state.snapshot?.self).toEqual(SELF)
    expect(state.snapshot?.queue).toBeNull()
  })

  it('onMatchFound relays events to subscribers and its unsubscribe stops delivery', () => {
    const socket = connected()
    const seen: unknown[] = []
    const unsubscribe = onMatchFound((event) => seen.push(event))
    socket.server('match:found', foundEvent())
    expect(seen).toHaveLength(1)
    unsubscribe()
    socket.server('match:found', foundEvent())
    expect(seen).toHaveLength(1)
    expect(useMatchmakingStore.getState().snapshot?.state).toBe('in_room')
  })

  it('session:revoked clears the mirrored queue/room state', async () => {
    const socket = connected()
    useMatchmakingStore.setState({ snapshot: queued(), syncAt: Date.now() })
    socket.server('session:revoked', { reason: 'session_expired', at: new Date(AT).toISOString() })
    await vi.waitFor(() => expect(useMatchmakingStore.getState().snapshot).toBeNull())
    expect(useMatchmakingStore.getState().pending).toBeNull()
  })
})
