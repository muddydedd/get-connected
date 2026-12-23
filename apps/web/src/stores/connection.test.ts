// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionState } from '@getconnected/contracts'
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

import { usePresenceStore } from '@/stores/presence'
import { useSessionStore } from '@/stores/session'
import { useConnectionStore } from './connection'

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
const GUEST: SessionState = {
  role: 'guest',
  guest: { nickname: 'NightOwl', expiresAt: '2026-12-21T12:00:00.000Z' },
}
const ANONYMOUS: SessionState = { role: 'anonymous' }

const AT = '2026-12-21T10:00:00.000Z'

function latest() {
  const socket = fake.instances.at(-1)
  if (!socket) throw new Error('no socket created')
  return socket
}

function reset() {
  useConnectionStore.getState().stop()
  fake.instances.length = 0
  useSessionStore.setState({ session: ANONYMOUS, status: 'ready' })
  usePresenceStore.setState({ online: null })
  fetchSession.mockReset()
  fetchSession.mockResolvedValue(ANONYMOUS)
  delete window.__GC_QA__
}

beforeEach(() => {
  vi.useRealTimers()
  reset()
})

afterEach(() => {
  useConnectionStore.getState().stop()
  vi.useRealTimers()
  reset()
})

describe('connection store: lifecycle and subscription hygiene (P11.04)', () => {
  it('opens exactly one socket, wires one listener per event and never duplicates on repeated start', () => {
    const store = useConnectionStore.getState()
    store.start()
    store.start()
    store.start()

    expect(fake.instances).toHaveLength(1)
    const socket = latest()
    expect(socket.connectCalls).toBe(1)
    expect(useConnectionStore.getState().status).toBe('connecting')
    for (const event of [
      'connect',
      'disconnect',
      'connect_error',
      'presence:site',
      'presence:friends',
      'typing:update',
      'session:revoked',
    ]) {
      expect(socket.listenerCount(event), event).toBe(1)
    }
  })

  it('recovers on connect: connected, fresh snapshot requested, aggregate mirrored to the footer store', () => {
    useConnectionStore.getState().start()
    const socket = latest()
    socket.connectOk()

    expect(useConnectionStore.getState()).toMatchObject({
      status: 'connected',
      stale: false,
      failures: 0,
    })
    const sync = socket.last('presence:sync')
    expect(sync).toBeDefined()
    expect((sync?.payload as { requestId: string }).requestId).toMatch(/^[A-Za-z0-9._:-]{8,64}$/)

    sync?.ack?.({
      ok: true,
      requestId: (sync.payload as { requestId: string }).requestId,
      data: {
        online: 4,
        at: AT,
        self: { online: true },
        friends: [
          { publicRef: 'ref-b', online: true },
          { publicRef: 'ref-c', online: false },
        ],
      },
    })

    const state = useConnectionStore.getState()
    expect(state.online).toBe(4)
    expect(state.selfOnline).toBe(true)
    expect(state.friends).toEqual({ 'ref-b': true, 'ref-c': false })
    expect(state.friendsAt).toBe(AT)
    expect(usePresenceStore.getState().online).toBe(4)
  })

  it('applies presence:site including a real zero and ignores malformed payloads', () => {
    useConnectionStore.getState().start()
    const socket = latest()
    socket.connectOk()

    socket.server('presence:site', { online: 0, at: AT })
    expect(useConnectionStore.getState().online).toBe(0)
    expect(usePresenceStore.getState().online).toBe(0)

    socket.server('presence:site', { online: -3, at: AT })
    socket.server('presence:site', { online: 7, at: AT, list: ['Muddy'] })
    socket.server('presence:site', null)
    expect(useConnectionStore.getState().online).toBe(0)
    expect(usePresenceStore.getState().online).toBe(0)
    expect(useConnectionStore.getState().applySite({ online: 'many' })).toBe(false)
  })

  it('replaces the scoped friend map from presence:friends and rejects invented fields', () => {
    useConnectionStore.getState().start()
    const socket = latest()
    socket.connectOk()
    socket.server('presence:friends', {
      friends: [{ publicRef: 'ref-b', online: true }],
      at: AT,
    })
    expect(useConnectionStore.getState().friends).toEqual({ 'ref-b': true })

    socket.server('presence:friends', {
      friends: [
        { publicRef: 'ref-b', online: false },
        { publicRef: 'ref-d', online: true },
      ],
      at: AT,
    })
    expect(useConnectionStore.getState().friends).toEqual({ 'ref-b': false, 'ref-d': true })

    // A payload carrying anything beyond publicRef + online is dropped entirely.
    socket.server('presence:friends', {
      friends: [{ publicRef: 'ref-b', online: true, nickname: 'Muddy' }],
      at: AT,
    })
    expect(useConnectionStore.getState().friends).toEqual({ 'ref-b': false, 'ref-d': true })
    expect(useConnectionStore.getState().applyFriends({ friends: [], at: AT, online: 3 })).toBe(
      false,
    )
  })
})

describe('connection store: backoff, stale state and the unavailable boundary (P11.04, UI11)', () => {
  it('marks the service unavailable only after the configured consecutive failures', () => {
    useConnectionStore.getState().start()
    const socket = latest()
    const attempts = 3

    for (let i = 1; i < attempts; i += 1) {
      socket.connectFail()
      expect(useConnectionStore.getState()).toMatchObject({
        status: 'reconnecting',
        stale: true,
        failures: i,
      })
    }
    socket.connectFail()
    expect(useConnectionStore.getState()).toMatchObject({
      status: 'unavailable',
      stale: true,
      failures: attempts,
    })
    // Further background failures keep the cap and never invent a different state.
    socket.connectFail()
    expect(useConnectionStore.getState().failures).toBe(attempts)
    expect(useConnectionStore.getState().status).toBe('unavailable')
  })

  it('keeps the last real count during a drop, flags it stale and refreshes with a new snapshot on recovery', () => {
    useConnectionStore.getState().start()
    const socket = latest()
    socket.connectOk()
    socket.server('presence:site', { online: 12, at: AT })

    socket.drop('transport close')
    expect(useConnectionStore.getState()).toMatchObject({
      status: 'reconnecting',
      stale: true,
      online: 12,
    })
    // The stale last-known count is still a real value, never a placeholder.
    expect(usePresenceStore.getState().online).toBe(12)

    socket.connectOk()
    expect(useConnectionStore.getState()).toMatchObject({
      status: 'connected',
      stale: false,
      failures: 0,
    })
    const sync = socket.last('presence:sync')
    sync?.ack?.({
      ok: true,
      requestId: 'req-sync-recover',
      data: { online: 2, at: AT, self: null, friends: [] },
    })
    expect(useConnectionStore.getState().online).toBe(2)
    expect(usePresenceStore.getState().online).toBe(2)
  })

  it('Reconnect performs an immediate fresh attempt, shows the busy state, and keeps unavailable until it succeeds', () => {
    useConnectionStore.getState().start()
    const first = latest()
    for (let i = 0; i < 3; i += 1) first.connectFail()
    expect(useConnectionStore.getState().status).toBe('unavailable')

    useConnectionStore.getState().reconnectNow()
    expect(first.removedListeners).toBe(true)
    expect(first.disconnectCalls).toBe(1)
    const second = latest()
    expect(second).not.toBe(first)
    expect(second.connectCalls).toBe(1)
    expect(useConnectionStore.getState()).toMatchObject({
      status: 'unavailable',
      attempting: true,
    })

    // A failed manual attempt clears the spinner but stays on screen 50.
    second.connectFail()
    expect(useConnectionStore.getState()).toMatchObject({
      status: 'unavailable',
      attempting: false,
    })

    // The next manual attempt succeeds: the provider recovers.
    useConnectionStore.getState().reconnectNow()
    const third = latest()
    expect(useConnectionStore.getState().attempting).toBe(true)
    third.connectOk()
    expect(useConnectionStore.getState()).toMatchObject({
      status: 'connected',
      attempting: false,
      failures: 0,
      stale: false,
    })
  })

  it('ignores events from a replaced socket', () => {
    useConnectionStore.getState().start()
    const first = latest()
    first.connectOk()
    first.drop('transport close')
    useConnectionStore.getState().reconnectNow()
    const second = latest()
    second.connectOk()
    // A late frame on the replaced socket must not touch the current state.
    first.server('presence:site', { online: 99, at: AT })
    expect(useConnectionStore.getState().online).toBeNull()
    expect(useConnectionStore.getState().status).toBe('connected')
  })

  it('stops cleanly: socket closed, timers and listeners removed, values reset to unknown', () => {
    vi.useFakeTimers()
    useConnectionStore.getState().start()
    const socket = latest()
    socket.connectOk()
    socket.server('presence:site', { online: 5, at: AT })
    socket.server('typing:update', {
      conversationRef: 'conv-1',
      typers: ['Rafi'],
      expiresAt: Date.now() + 5000,
    })

    useConnectionStore.getState().stop()
    expect(socket.removedListeners).toBe(true)
    expect(socket.disconnectCalls).toBe(1)
    expect(useConnectionStore.getState()).toMatchObject({
      status: 'idle',
      online: null,
      stale: false,
      selfOnline: null,
      friends: {},
      typing: {},
    })
    expect(usePresenceStore.getState().online).toBeNull()

    // The heartbeat interval is gone: nothing is emitted after the stop.
    const before = socket.emitted.length
    vi.advanceTimersByTime(120_000)
    expect(socket.emitted.length).toBe(before)
    // A stopped store can be started again with a fresh socket.
    useConnectionStore.getState().start()
    expect(fake.instances).toHaveLength(2)
  })
})

describe('connection store: heartbeat, typing and revocation (P11.01, P11.03, P11.04)', () => {
  it('sends one heartbeat per interval only while connected and applies the aggregate from its ack', () => {
    vi.useFakeTimers()
    useConnectionStore.getState().start()
    const socket = latest()
    socket.connectOk()

    vi.advanceTimersByTime(20_000)
    const beats = socket.calls('presence:heartbeat')
    expect(beats).toHaveLength(1)
    const beat = beats[0]
    expect((beat?.payload as { requestId: string }).requestId).toMatch(/^web-beat-/)

    beat?.ack?.({
      ok: true,
      requestId: 'whatever',
      data: { renewedAt: Date.now(), leaseTtlSeconds: 60, online: 3 },
    })
    expect(useConnectionStore.getState().online).toBe(3)
    expect(usePresenceStore.getState().online).toBe(3)

    // Not connected: the interval ticks but sends nothing.
    socket.drop('ping timeout')
    vi.advanceTimersByTime(60_000)
    expect(socket.calls('presence:heartbeat')).toHaveLength(1)
  })

  it('shows typing notices from typing:update until they expire or are cleared', () => {
    vi.useFakeTimers()
    useConnectionStore.getState().start()
    const socket = latest()
    socket.connectOk()

    socket.server('typing:update', {
      conversationRef: 'conv-1',
      typers: ['Rafi'],
      expiresAt: Date.now() + 4000,
    })
    expect(useConnectionStore.getState().typing['conv-1']?.typers).toEqual(['Rafi'])

    vi.advanceTimersByTime(3900)
    expect(useConnectionStore.getState().typing['conv-1']).toBeDefined()
    vi.advanceTimersByTime(400)
    expect(useConnectionStore.getState().typing['conv-1']).toBeUndefined()

    // An empty typers list clears immediately; a refreshed notice replaces the
    // old expiry, and a malformed payload never creates an entry.
    socket.server('typing:update', {
      conversationRef: 'conv-2',
      typers: ['Tisha', 'Rafi'],
      expiresAt: Date.now() + 5000,
    })
    socket.server('typing:update', {
      conversationRef: 'conv-2',
      typers: [],
      expiresAt: Date.now() + 5000,
    })
    expect(useConnectionStore.getState().typing['conv-2']).toBeUndefined()
    expect(useConnectionStore.getState().applyTyping({ conversationRef: 'c', typers: ['A'] })).toBe(
      false,
    )
    expect(
      useConnectionStore.getState().applyTyping({
        conversationRef: 'conv-3',
        typers: ['A', 'B', 'C', 'D', 'E'],
        expiresAt: Date.now() + 1000,
      }),
    ).toBe(false)
  })

  it('on session:revoked closes the stale socket, clears member state, refreshes the session and resumes as anonymous', async () => {
    useSessionStore.setState({ session: MEMBER, status: 'ready' })
    fetchSession.mockResolvedValue(ANONYMOUS)
    useConnectionStore.getState().start()
    const socket = latest()
    socket.connectOk()
    socket.server('presence:site', { online: 6, at: AT })
    socket.server('presence:friends', {
      friends: [{ publicRef: 'ref-b', online: true }],
      at: AT,
    })

    socket.server('session:revoked', { reason: 'logout', at: AT })

    // The revoked socket is torn down without reconnecting on the stale credential.
    expect(socket.removedListeners).toBe(true)
    expect(socket.disconnectCalls).toBe(1)
    expect(fetchSession).toHaveBeenCalledTimes(1)
    // The session store refresh resolved to anonymous and a fresh socket opened.
    await vi.waitFor(() => expect(fake.instances).toHaveLength(2))
    const next = latest()
    expect(next.connectCalls).toBe(1)
    expect(useSessionStore.getState().session).toEqual(ANONYMOUS)

    // While the fresh socket is connecting, no member-only value survives.
    const state = useConnectionStore.getState()
    expect(state.friends).toEqual({})
    expect(state.selfOnline).toBeNull()

    next.connectOk()
    expect(useConnectionStore.getState().status).toBe('connected')
    // The anonymous snapshot carries no scoped data and an aggregate zero is real.
    const sync = next.last('presence:sync')
    sync?.ack?.({
      ok: true,
      requestId: 'req-sync-anon',
      data: { online: 0, at: AT, self: null, friends: [] },
    })
    expect(useConnectionStore.getState()).toMatchObject({
      online: 0,
      selfOnline: null,
      friends: {},
    })
    expect(usePresenceStore.getState().online).toBe(0)
  })

  it('re-opens the socket when the session principal changes (sign-in, guest, sign-out) but not on unrelated updates', () => {
    useConnectionStore.getState().start()
    const first = latest()
    first.connectOk()

    useSessionStore.setState({ session: GUEST })
    expect(fake.instances).toHaveLength(2)
    const second = latest()
    expect(first.removedListeners).toBe(true)
    second.connectOk()

    useSessionStore.setState({ session: MEMBER })
    expect(fake.instances).toHaveLength(3)
    const third = latest()
    third.connectOk()

    // Re-setting the same principal is not a reason to reconnect.
    useSessionStore.setState({ session: { ...MEMBER }, status: 'ready' })
    expect(fake.instances).toHaveLength(3)
    // Neither is an unrelated store update.
    useSessionStore.setState({ status: 'loading' })
    expect(fake.instances).toHaveLength(3)
  })

  it('never opens a socket on a visual-QA fixture page', () => {
    window.__GC_QA__ = { onlineCount: 1284 }
    useConnectionStore.getState().start()
    expect(fake.instances).toHaveLength(0)
    expect(useConnectionStore.getState().status).toBe('idle')
    // reconnectNow is inert in fixture mode as well.
    useConnectionStore.getState().reconnectNow()
    expect(fake.instances).toHaveLength(0)
    expect(useConnectionStore.getState().attempting).toBe(false)
  })
})
