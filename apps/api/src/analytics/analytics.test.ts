import { describe, expect, it, vi } from 'vitest'
import { PRESENCE_KEY_PREFIX, liveKeys } from '@getconnected/contracts'
import type { PrismaClient } from '@getconnected/db'
import { MemoryLiveState } from '../live-state.js'
import { createLogger } from '../logger.js'
import { foldSmallGroups, readLiveSnapshot } from './service.js'
import { createMetricsTracker } from './tracker.js'

/**
 * Phase 21 unit tests for the analytics building blocks that need no
 * database: the in-process message-rate ring and hourly activity dedupe
 * (tracker), the live-state snapshot reader and small-group folding.
 * Controlled clocks everywhere.
 */

const HOUR = 60 * 60 * 1000
const BASE_MS = Date.UTC(2026, 11, 21, 12, 0, 0) // 18:00 Asia/Dhaka

interface Write {
  model: string
  data: unknown
  skipDuplicates?: boolean
}

function stubPrisma(behaviour?: { failMessages?: boolean }) {
  const writes: Write[] = []
  const prisma = {
    metricMessage: {
      createMany: vi.fn(async (args: { data: unknown[]; skipDuplicates?: boolean }) => {
        writes.push({
          model: 'metricMessage',
          data: args.data,
          skipDuplicates: args.skipDuplicates,
        })
        if (behaviour?.failMessages) throw new Error('database is down')
        return { count: 1 }
      }),
    },
    matchWaitSample: {
      create: vi.fn(async (args: { data: unknown }) => {
        writes.push({ model: 'matchWaitSample', data: args.data })
        return {}
      }),
    },
    memberActivityDay: {
      createMany: vi.fn(async (args: { data: unknown[]; skipDuplicates?: boolean }) => {
        writes.push({
          model: 'memberActivityDay',
          data: args.data,
          skipDuplicates: args.skipDuplicates,
        })
        return { count: 1 }
      }),
    },
    memberActivityHour: {
      createMany: vi.fn(async (args: { data: unknown[]; skipDuplicates?: boolean }) => {
        writes.push({
          model: 'memberActivityHour',
          data: args.data,
          skipDuplicates: args.skipDuplicates,
        })
        return { count: 1 }
      }),
    },
  }
  return { prisma: prisma as unknown as PrismaClient, writes }
}

function silentLogger() {
  const logger = createLogger('silent')
  return { logger, warn: vi.spyOn(logger, 'warn') }
}

describe('metrics tracker: rolling accepted-message rate', () => {
  it('counts a message in the 1 s and 60 s windows and decays to zero by clock alone', async () => {
    let nowMs = BASE_MS
    const { prisma } = stubPrisma()
    const { logger } = silentLogger()
    const tracker = createMetricsTracker({ prisma, logger, now: () => new Date(nowMs) })
    expect(tracker.rate()).toEqual({ perSecond: 0, perMinute: 0 })

    tracker.recordMessage({ channel: 'room_squad', subjectId: 'room-1', messageId: 'm-1' })
    tracker.recordMessage({ channel: 'room_squad', subjectId: 'room-1', messageId: 'm-2' })
    // One Squad message counts once however many members receive it: the
    // tracker is called once per accepted message by the room delivery.
    expect(tracker.rate()).toEqual({ perSecond: 2, perMinute: 2 })

    nowMs += 999
    expect(tracker.rate()).toEqual({ perSecond: 2, perMinute: 2 })
    nowMs += 1 // exactly 1000 ms later: outside the 1 s window (strict >)
    expect(tracker.rate()).toEqual({ perSecond: 0, perMinute: 2 })
    nowMs += 59_000 // exactly 60 s later: outside the minute window
    expect(tracker.rate()).toEqual({ perSecond: 0, perMinute: 0 })
    await tracker.flush()
  })

  it('writes one durable row per accepted message without a body', async () => {
    const { prisma, writes } = stubPrisma()
    const { logger } = silentLogger()
    const tracker = createMetricsTracker({ prisma, logger, now: () => new Date(BASE_MS) })
    tracker.recordMessage({ channel: 'dm', subjectId: 'conv-9', messageId: 'c-77' })
    tracker.recordWaitSample({ roomType: 'duo', outcome: 'matched', waitMs: 2500 })
    expect(tracker.pendingCount()).toBe(2)
    await tracker.flush()
    expect(tracker.pendingCount()).toBe(0)

    const message = writes.find((write) => write.model === 'metricMessage')
    expect(message?.skipDuplicates).toBe(true)
    const rows = message?.data as Array<Record<string, unknown>>
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      channel: 'dm',
      subjectId: 'conv-9',
      messageId: 'c-77',
      hour: 18,
      acceptedAt: new Date(BASE_MS),
    })
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual([
      'acceptedAt',
      'channel',
      'day',
      'hour',
      'messageId',
      'subjectId',
    ])
    const wait = writes.find((write) => write.model === 'matchWaitSample')
    expect(wait?.data).toMatchObject({
      roomType: 'duo',
      outcome: 'matched',
      waitMs: 2500,
      hour: 18,
    })
  })

  it('keeps counting when the durable write fails and logs a warning', async () => {
    const { prisma } = stubPrisma({ failMessages: true })
    const { logger, warn } = silentLogger()
    const tracker = createMetricsTracker({ prisma, logger, now: () => new Date(BASE_MS) })
    tracker.recordMessage({ channel: 'room_duo', subjectId: 'r', messageId: 'm' })
    await expect(tracker.flush()).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toBe('metrics write failed')
    // The in-memory rate is unaffected by a failed background write.
    expect(tracker.rate()).toEqual({ perSecond: 1, perMinute: 1 })
  })
})

describe('metrics tracker: member activity dedupe', () => {
  it('writes at most one activity row per member per Dhaka hour and day', async () => {
    let nowMs = BASE_MS
    const { prisma, writes } = stubPrisma()
    const { logger } = silentLogger()
    const tracker = createMetricsTracker({ prisma, logger, now: () => new Date(nowMs) })

    // Two tabs / reconnects of the same member in the same hour: one write.
    tracker.memberActive('user-a')
    tracker.memberActive('user-a')
    tracker.memberActive('user-a')
    // Another member in the same hour: one more write.
    tracker.memberActive('user-b')

    // Same member, next Dhaka hour: new hourly row.
    nowMs += HOUR
    tracker.memberActive('user-a')
    tracker.memberActive('user-a')
    await tracker.flush()
    const days = writes.filter((write) => write.model === 'memberActivityDay')
    expect(days).toHaveLength(3)
    const hours = writes.filter((write) => write.model === 'memberActivityHour')
    expect(hours.map((write) => (write.data as Array<{ hour: number }>)[0]?.hour)).toEqual([
      18, 18, 19,
    ])
    expect(days.every((write) => write.skipDuplicates === true)).toBe(true)
  })

  it('crosses the Dhaka day boundary at 18:00 UTC and resets its memo', async () => {
    // 23:59 Dhaka on 21 Dec is 17:59 UTC.
    let nowMs = Date.UTC(2026, 11, 21, 17, 59, 0)
    const { prisma, writes } = stubPrisma()
    const { logger } = silentLogger()
    const tracker = createMetricsTracker({ prisma, logger, now: () => new Date(nowMs) })
    tracker.memberActive('user-a')
    tracker.memberActive('user-a')
    nowMs += 60_000 // 00:00 Dhaka on 22 Dec
    tracker.memberActive('user-a')
    tracker.memberActive('user-a')
    await tracker.flush()
    const dayRows = writes
      .filter((write) => write.model === 'memberActivityDay')
      .map((write) => (write.data as Array<{ day: Date }>)[0]?.day.toISOString().slice(0, 10))
    expect(dayRows).toEqual(['2026-12-21', '2026-12-22'])
    const hourRows = writes
      .filter((write) => write.model === 'memberActivityHour')
      .map((write) => {
        const row = (write.data as Array<{ hour: number }>)[0]
        return row?.hour
      })
    expect(hourRows).toEqual([23, 0])
  })

  it('ignores an empty member id', async () => {
    const { prisma, writes } = stubPrisma()
    const { logger } = silentLogger()
    const tracker = createMetricsTracker({ prisma, logger, now: () => new Date(BASE_MS) })
    tracker.memberActive('')
    expect(writes).toHaveLength(0)
    await tracker.flush()
  })
})

describe('live snapshot reader', () => {
  async function seededState(nowMs: number) {
    const state = new MemoryLiveState()
    const lease = (id: string, principalRef: string, kind: 'member' | 'guest', ttlMs: number) =>
      state.set(
        `${PRESENCE_KEY_PREFIX}${id}`,
        JSON.stringify({ principalRef, kind, expiresAt: nowMs + ttlMs }),
      )
    // Two tabs of one member count once; a second member once; two guests once each.
    await lease('c1', 'member:u1', 'member', 30_000)
    await lease('c2', 'member:u1', 'member', 30_000)
    await lease('c3', 'member:u2', 'member', 30_000)
    await lease('c4', 'guest:g1', 'guest', 30_000)
    await lease('c5', 'guest:g2', 'guest', 30_000)
    await lease('c6', 'guest:g2', 'guest', 30_000)
    // Expired lease: ignored.
    await lease('c7', 'member:u3', 'member', -1)
    // Anonymous leases are never counted.
    await state.set(
      `${PRESENCE_KEY_PREFIX}c8`,
      JSON.stringify({ principalRef: 'anon:x', kind: 'anonymous', expiresAt: nowMs + 1000 }),
    )

    // Rooms: a Duo with members, a Squad with members, an empty room, an
    // expired room, plus the member/chat sub-keys of a room (not rooms).
    const room = (id: string, roomType: 'duo' | 'squad', members: number, ttlMs: number) =>
      state.set(
        liveKeys.room(id),
        JSON.stringify({
          roomType,
          members: Array.from({ length: members }, (_, index) => `m${index}`),
          expiresAt: nowMs + ttlMs,
        }),
      )
    await room('duo-1', 'duo', 2, 60_000)
    await room('duo-2', 'duo', 2, 60_000)
    await room('squad-1', 'squad', 4, 60_000)
    await room('empty', 'duo', 0, 60_000)
    await room('old', 'squad', 3, -5)
    await state.set(liveKeys.roomMembers('duo-1'), JSON.stringify({ m0: 1 }))
    await state.set(liveKeys.roomChat('duo-1'), JSON.stringify({ nextSeq: 2, messages: [] }))

    // Queue: three queued principals (two Duo, one Squad) with different
    // joinedAt; a reserved entry, an expired entry and a duplicate state of
    // the same principal are ignored.
    const entry = (principalRef: string, body: Record<string, unknown>) =>
      state.set(liveKeys.queueEntry(principalRef), JSON.stringify(body))
    await entry('member:u1', {
      principalRef: 'member:u1',
      roomType: 'duo',
      state: 'queued',
      joinedAt: nowMs - 10_000,
      expiresAt: nowMs + 60_000,
    })
    await entry('member:u2', {
      principalRef: 'member:u2',
      roomType: 'duo',
      state: 'queued',
      joinedAt: nowMs - 4_000,
      expiresAt: nowMs + 60_000,
    })
    await entry('member:u4', {
      principalRef: 'member:u4',
      roomType: 'squad',
      state: 'queued',
      joinedAt: nowMs - 2_000,
      expiresAt: nowMs + 60_000,
    })
    await entry('member:reserved', {
      principalRef: 'member:reserved',
      roomType: 'duo',
      state: 'reserved',
      joinedAt: nowMs - 50_000,
      expiresAt: nowMs + 60_000,
    })
    await entry('member:gone', {
      principalRef: 'member:gone',
      roomType: 'duo',
      state: 'queued',
      joinedAt: nowMs - 50_000,
      expiresAt: nowMs - 1,
    })
    await state.set('gc:queue:duo', JSON.stringify(['member:u1', 'member:u2']))

    // Games: two active, one waiting, one without a game id, one expired.
    const game = (roomId: string, body: Record<string, unknown>) =>
      state.set(liveKeys.game(`room:${roomId}`), JSON.stringify(body))
    await game('r1', {
      phase: 'active',
      gameId: 'g-1',
      gameType: 'LUDO',
      expiresAt: nowMs + 60_000,
    })
    await game('r2', { phase: 'active', gameId: 'g-2', gameType: 'CHESS' })
    await game('r3', { phase: 'waiting', gameId: 'g-3' })
    await game('r4', { phase: 'active', gameId: '' })
    await game('r5', { phase: 'active', gameId: 'g-5', expiresAt: nowMs - 1 })
    return state
  }

  it('counts distinct presence, live rooms, queued users and active games', async () => {
    const nowMs = BASE_MS
    const state = await seededState(nowMs)
    const snapshot = await readLiveSnapshot(state, nowMs)
    expect(snapshot.onlineMembers).toBe(2)
    expect(snapshot.onlineGuests).toBe(2)
    expect(snapshot.activeRooms).toEqual({ duo: 2, squad: 1, total: 3 })
    expect(snapshot.gamesInProgress).toBe(2)
    expect(snapshot.waiting).toEqual({
      total: 3,
      duo: 2,
      squad: 1,
      averageWaitMs: Math.round((10_000 + 4_000 + 2_000) / 3),
      oldestWaitMs: 10_000,
    })
    await state.close()
  })

  it('separates the live queue age from finished match waits and reads zero on an empty store', async () => {
    const nowMs = BASE_MS
    const state = await seededState(nowMs)
    // 30 seconds later the same queued users have simply waited longer: the
    // live queue age moves with the clock (it is not a match wait sample).
    const later = await readLiveSnapshot(state, nowMs + 30_000)
    expect(later.waiting.averageWaitMs).toBe(Math.round((40_000 + 34_000 + 32_000) / 3))
    expect(later.waiting.oldestWaitMs).toBe(40_000)
    await state.close()

    const empty = new MemoryLiveState()
    const blank = await readLiveSnapshot(empty, nowMs)
    expect(blank).toEqual({
      onlineMembers: 0,
      onlineGuests: 0,
      activeRooms: { duo: 0, squad: 0, total: 0 },
      waiting: { total: 0, duo: 0, squad: 0, averageWaitMs: null, oldestWaitMs: null },
      gamesInProgress: 0,
    })
    await empty.close()
  })

  it('ignores malformed leases and entries instead of failing', async () => {
    const nowMs = BASE_MS
    const state = new MemoryLiveState()
    await state.set(`${PRESENCE_KEY_PREFIX}bad`, 'not json')
    await state.set(
      `${PRESENCE_KEY_PREFIX}noexp`,
      JSON.stringify({ principalRef: 'member:x', kind: 'member' }),
    )
    await state.set(liveKeys.room('bad'), JSON.stringify({ roomType: 'duo', members: 'x' }))
    await state.set(
      liveKeys.queueEntry('bad'),
      JSON.stringify({
        state: 'queued',
        principalRef: 'member:q',
        joinedAt: 'soon',
        expiresAt: nowMs + 1,
      }),
    )
    await state.set(liveKeys.game('room:bad'), JSON.stringify({ phase: 'active' }))
    const snapshot = await readLiveSnapshot(state, nowMs)
    expect(snapshot.onlineMembers).toBe(0)
    expect(snapshot.activeRooms.total).toBe(0)
    expect(snapshot.waiting.total).toBe(0)
    expect(snapshot.gamesInProgress).toBe(0)
    await state.close()
  })
})

describe('small-group suppression', () => {
  it('folds groups under the threshold into one suppressed Other row', () => {
    const rows = foldSmallGroups(
      [
        { label: 'Gaming', users: 640 },
        { label: 'Music', users: 530 },
        { label: 'Movies', users: 380 },
        { label: 'Anime', users: 310 },
        { label: 'Books', users: 40 },
        { label: 'Poetry', users: 4 },
      ],
      1000,
      { threshold: 5, limit: 4 },
    )
    expect(rows.map((row) => row.label)).toEqual(['Gaming', 'Music', 'Movies', 'Anime', 'Other'])
    expect(rows.map((row) => row.pct)).toEqual([64, 53, 38, 31, 4.4])
    expect(rows[4]).toEqual({ label: 'Other', users: 44, pct: 4.4, suppressed: true })
    expect(rows.slice(0, 4).every((row) => !row.suppressed)).toBe(true)
  })

  it('hides every named group when the whole base is below the threshold', () => {
    const rows = foldSmallGroups(
      [
        { label: 'Gaming', users: 2 },
        { label: 'Music', users: 1 },
      ],
      3,
    )
    expect(rows).toEqual([{ label: 'Other', users: 3, pct: 100, suppressed: true }])
  })

  it('returns no rows for an empty breakdown or zero base', () => {
    expect(foldSmallGroups([], 10)).toEqual([])
    expect(foldSmallGroups([{ label: 'Gaming', users: 3 }], 0)).toEqual([])
  })

  it('sorts groups by size with ties by label and keeps every group when within the limit', () => {
    const rows = foldSmallGroups(
      [
        { label: 'Beta', users: 20 },
        { label: 'Alpha', users: 20 },
        { label: 'NSU', users: 9 },
      ],
      49,
      { threshold: 5, limit: 4 },
    )
    expect(rows.map((row) => row.label)).toEqual(['Alpha', 'Beta', 'NSU'])
    expect(rows.every((row) => !row.suppressed)).toBe(true)
    expect(rows[2]).toEqual({ label: 'NSU', users: 9, pct: 18.4, suppressed: false })
  })

  it('folds groups beyond the visible limit into Other without flagging them as tiny', () => {
    const rows = foldSmallGroups(
      [
        { label: 'A', users: 50 },
        { label: 'B', users: 40 },
        { label: 'C', users: 30 },
        { label: 'D', users: 20 },
        { label: 'E', users: 10 },
      ],
      150,
      { threshold: 5, limit: 2 },
    )
    expect(rows.map((row) => row.label)).toEqual(['A', 'B', 'Other'])
    // Every folded group was large enough to publish; the row is only
    // flagged `suppressed` when it actually hides groups under the threshold.
    expect(rows[2]).toEqual({ label: 'Other', users: 60, pct: 40, suppressed: false })
  })

  it('flags Other as suppressed as soon as one folded group is under the threshold', () => {
    const rows = foldSmallGroups(
      [
        { label: 'A', users: 50 },
        { label: 'B', users: 40 },
        { label: 'C', users: 30 },
        { label: 'Tiny', users: 4 },
      ],
      150,
      { threshold: 5, limit: 2 },
    )
    expect(rows.map((row) => row.label)).toEqual(['A', 'B', 'Other'])
    expect(rows[2]).toEqual({ label: 'Other', users: 34, pct: 22.7, suppressed: true })
  })
})
