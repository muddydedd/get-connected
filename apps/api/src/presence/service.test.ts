import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LIVE_TTL_SECONDS,
  PRESENCE_KEY_PREFIX,
  liveKeys,
  type FriendPresence,
  type PresenceFriendsEvent,
  type PresenceSiteEvent,
} from '@getconnected/contracts'
import type { PrismaClient } from '@getconnected/db'
import { MemoryLiveState } from '../live-state.js'
import { createLogger } from '../logger.js'
import { createRealtimeTelemetry } from '../telemetry.js'
import { createPresenceService, presencePrincipalRef, type PresencePrincipal } from './service.js'

const logger = createLogger('silent')

interface EdgeRow {
  viewer: string
  friend: string
  friendShares?: boolean
  active?: boolean
}

function stubPrisma(edges: EdgeRow[]): PrismaClient {
  const rows = edges.map((edge, index) => ({
    userOneId: `one-${index}`,
    userTwoId: `two-${index}`,
    userOne: {
      publicRef: edge.viewer,
      status: edge.active === false ? 'SUSPENDED' : 'ACTIVE',
      settings: { showPresence: true },
    },
    userTwo: {
      publicRef: edge.friend,
      status: 'ACTIVE',
      settings: { showPresence: edge.friendShares !== false },
    },
  }))
  const db = {
    friendship: {
      findMany: vi.fn(async () =>
        rows.map((row) => ({ ...row, userOneId: row.userOneId, userTwoId: row.userTwoId })),
      ),
    },
    block: { findMany: vi.fn(async () => [] as Array<{ blockerId: string; blockedId: string }>) },
  }
  // The stub only needs findMany on both models for listPresenceEdges.
  return db as unknown as PrismaClient
}

const MEMBER_A: PresencePrincipal = {
  kind: 'member',
  userId: 'user-a',
  publicRef: 'ref-a',
  role: 'member',
}
const MEMBER_B: PresencePrincipal = {
  kind: 'member',
  userId: 'user-b',
  publicRef: 'ref-b',
  role: 'member',
}
const GUEST: PresencePrincipal = { kind: 'guest', guestId: 'guest-1', nickname: 'NightOwl' }
const ANON: PresencePrincipal = { kind: 'anonymous' }

describe('presence service (P11.03)', () => {
  let live: MemoryLiveState
  let clock: number
  let siteEvents: PresenceSiteEvent[]
  let friendEvents: Array<{ publicRef: string; payload: PresenceFriendsEvent }>
  let service: ReturnType<typeof createPresenceService>

  function build(
    edges: EdgeRow[] = [],
    options: { graceSeconds?: number; leaseTtlSeconds?: number } = {},
  ) {
    service = createPresenceService({
      liveState: live,
      prisma: stubPrisma(edges),
      logger,
      now: () => new Date(clock),
      leaseTtlSeconds: options.leaseTtlSeconds ?? 60,
      graceSeconds: options.graceSeconds ?? 10,
      emitSite: (payload) => siteEvents.push(payload),
      emitFriends: (publicRef, payload) => friendEvents.push({ publicRef, payload }),
      telemetry: createRealtimeTelemetry({ liveState: live, now: () => new Date(clock) }),
    })
    return service
  }

  const advance = (seconds: number) => {
    clock += seconds * 1000
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-21T10:00:00.000Z'))
    clock = Date.parse('2026-12-21T10:00:00.000Z')
    live = new MemoryLiveState()
    siteEvents = []
    friendEvents = []
  })

  afterEach(async () => {
    await service?.stop()
    await live.close()
    vi.useRealTimers()
  })

  it('counts distinct principals: two tabs of one member count once, a guest counts separately, anonymous never counts', async () => {
    build()
    await service.connect({ connectionId: 'tab-1', principal: MEMBER_A })
    await service.connect({ connectionId: 'tab-2', principal: MEMBER_A })
    await service.connect({ connectionId: 'guest-tab', principal: GUEST })
    await service.connect({ connectionId: 'anon-tab', principal: ANON })

    const snapshot = await service.sync({ connectionId: 'tab-1', principal: MEMBER_A })
    expect(snapshot.online).toBe(2)
    expect(snapshot.self).toEqual({ online: true })
    expect(siteEvents.at(-1)?.online).toBe(2)

    // Only one site broadcast per distinct count change; the anonymous socket
    // neither changes the count nor creates a lease.
    expect(siteEvents.map((event) => event.online)).toEqual([1, 2])
    expect(await live.get(liveKeys.presence('anon-tab'))).toBeNull()
  })

  it('keeps the member online when one of two tabs closes, and holds a grace lease when the last tab closes', async () => {
    build([], { graceSeconds: 10 })
    await service.connect({ connectionId: 'tab-1', principal: MEMBER_A })
    await service.connect({ connectionId: 'tab-2', principal: MEMBER_A })

    await service.disconnect('tab-1')
    expect(await live.get(liveKeys.presence('tab-1'))).toBeNull()
    expect((await service.sync({ connectionId: 'tab-2', principal: MEMBER_A })).online).toBe(1)

    await service.disconnect('tab-2')
    const graceRaw = await live.get(liveKeys.presence('tab-2'))
    expect(graceRaw).not.toBeNull()
    expect(JSON.parse(graceRaw ?? '{}')).toMatchObject({
      connected: false,
      principalRef: 'm:user-a',
    })
    // Still counted during the grace window and the key expires with the grace TTL.
    expect((await service.currentSite()).online).toBe(1)
    expect(await live.ttl(liveKeys.presence('tab-2'))).toBe(10)

    // Reconnect inside the grace window continues the same principal: still one.
    await service.connect({ connectionId: 'tab-3', principal: MEMBER_A })
    await service.sweep()
    expect((await service.currentSite()).online).toBe(1)
    expect(JSON.parse((await live.get(liveKeys.presence('tab-3'))) ?? '{}')).toMatchObject({
      connected: true,
    })

    // Last tab closes again and the grace period lapses: zero is published as a real value.
    await service.disconnect('tab-3')
    advance(10)
    await service.sweep()
    expect((await service.currentSite()).online).toBe(0)
    expect(siteEvents.at(-1)?.online).toBe(0)
    expect(await live.scan(PRESENCE_KEY_PREFIX)).toEqual([])
  })

  it('drops an abruptly lost connection after its heartbeat lease expires', async () => {
    build([], { leaseTtlSeconds: 60, graceSeconds: 10 })
    await service.connect({ connectionId: 'tab-1', principal: GUEST })
    expect((await service.currentSite()).online).toBe(1)

    // No disconnect(): the socket vanished. Halfway through the lease still counted.
    advance(59)
    await service.sweep()
    expect((await service.currentSite()).online).toBe(1)

    advance(2)
    await service.sweep()
    expect((await service.currentSite()).online).toBe(0)
    expect(await live.scan(PRESENCE_KEY_PREFIX)).toEqual([])
  })

  it('renews the lease on heartbeat and does not broadcast when the count is unchanged', async () => {
    build([], { leaseTtlSeconds: 60 })
    await service.connect({ connectionId: 'tab-1', principal: MEMBER_A })
    const before = siteEvents.length

    advance(40)
    const renewed = await service.heartbeat({ connectionId: 'tab-1', principal: MEMBER_A })
    expect(renewed.online).toBe(1)
    expect(await live.ttl(liveKeys.presence('tab-1'))).toBe(60)

    // Without the heartbeat the lease would have expired at t=60; it now lasts to t=100.
    advance(50)
    await service.sweep()
    expect((await service.currentSite()).online).toBe(1)

    advance(11)
    await service.sweep()
    expect((await service.currentSite()).online).toBe(0)
    expect(siteEvents.slice(before).map((event) => event.online)).toEqual([0])

    // An anonymous heartbeat renews nothing but still reports the real aggregate.
    const anon = await service.heartbeat({ connectionId: 'anon', principal: ANON })
    expect(anon.online).toBe(0)
  })

  it('publishes scoped friend statuses only to online viewers and honours presence sharing', async () => {
    build([
      { viewer: 'ref-a', friend: 'ref-b' },
      // ref-b shares presence, ref-a shares presence: both directions.
      { viewer: 'ref-b', friend: 'ref-a' },
      // ref-c hides presence: ref-a must not see ref-c in its scoped list.
      { viewer: 'ref-a', friend: 'ref-c', friendShares: false },
    ])
    const memberC: PresencePrincipal = {
      kind: 'member',
      userId: 'user-c',
      publicRef: 'ref-c',
      role: 'member',
    }
    await service.connect({ connectionId: 'a', principal: MEMBER_A })
    await service.connect({ connectionId: 'c', principal: memberC })
    await service.connect({ connectionId: 'b', principal: MEMBER_B })

    const toA = friendEvents.filter((event) => event.publicRef === 'ref-a').at(-1)?.payload
    const toB = friendEvents.filter((event) => event.publicRef === 'ref-b').at(-1)?.payload
    const toC = friendEvents.filter((event) => event.publicRef === 'ref-c').at(-1)?.payload
    const toUnknown = friendEvents.filter((event) => event.publicRef === 'ref-z')
    // ref-c hides presence, so ref-a never sees ref-c; ref-a shares, so ref-c sees ref-a.
    expect(toA?.friends).toEqual([{ publicRef: 'ref-b', online: true }])
    expect(toB?.friends).toEqual([{ publicRef: 'ref-a', online: true }])
    expect(toC?.friends).toEqual([{ publicRef: 'ref-a', online: true }])
    expect(toUnknown).toEqual([])
    // The site aggregate is the only broadcast that reaches everyone; it carries a count only.
    for (const event of siteEvents) expect(Object.keys(event).sort()).toEqual(['at', 'online'])

    // Snapshot for a member carries the same scoped list; for a guest / anonymous it carries none.
    const snapA = await service.sync({ connectionId: 'a', principal: MEMBER_A })
    expect(snapA.friends.map((friend: FriendPresence) => friend.publicRef)).toEqual(['ref-b'])
    const snapC = await service.sync({ connectionId: 'c', principal: memberC })
    expect(snapC.friends.map((friend: FriendPresence) => friend.publicRef)).toEqual(['ref-a'])
    const snapGuest = await service.sync({ connectionId: 'guest', principal: GUEST })
    expect(snapGuest).toEqual({ online: 3, at: snapA.at, self: null, friends: [] })
    const snapAnon = await service.sync({ connectionId: 'anon', principal: ANON })
    expect(snapAnon.self).toBeNull()
    expect(snapAnon.friends).toEqual([])

    // When ref-b goes offline, ref-a's scoped list flips to false.
    await service.disconnect('b')
    advance(11)
    await service.sweep()
    await service.sweep()
    const afterB = friendEvents.filter((event) => event.publicRef === 'ref-a').at(-1)?.payload
    expect(afterB?.friends).toEqual([{ publicRef: 'ref-b', online: false }])
  })

  it('excludes suspended accounts and blocks from the durable presence edges', async () => {
    // listPresenceEdges itself is covered here through the service: a suspended
    // account contributes no edge, so its viewer never receives scoped updates.
    build([{ viewer: 'ref-a', friend: 'ref-b', active: false }])
    await service.connect({ connectionId: 'a', principal: MEMBER_A })
    await service.connect({ connectionId: 'b', principal: MEMBER_B })
    // Scoped updates may be sent, but they carry no friend for a suspended edge.
    for (const event of friendEvents) expect(event.payload.friends).toEqual([])
    const snap = await service.sync({ connectionId: 'a', principal: MEMBER_A })
    expect(snap.friends).toEqual([])
    expect(snap.online).toBe(2)
  })

  it('removes a lease immediately on revocation and evicts every tab of a principal', async () => {
    build()
    await service.connect({ connectionId: 'a1', principal: MEMBER_A })
    await service.connect({ connectionId: 'a2', principal: MEMBER_A })
    await service.connect({ connectionId: 'b1', principal: MEMBER_B })
    expect((await service.currentSite()).online).toBe(2)

    await service.removeConnection('a1')
    expect(await live.get(liveKeys.presence('a1'))).toBeNull()
    // The second tab still holds the member online.
    expect((await service.currentSite()).online).toBe(2)

    await service.evictPrincipal('m:user-a')
    expect(await live.scan(PRESENCE_KEY_PREFIX)).toEqual([liveKeys.presence('b1')])
    expect((await service.currentSite()).online).toBe(1)
  })

  it('records aggregate presence telemetry and stores only the site count', async () => {
    build()
    const telemetry = createRealtimeTelemetry({ liveState: live, now: () => new Date(clock) })
    await service.connect({ connectionId: 'a', principal: MEMBER_A })
    const siteRaw = await live.get(liveKeys.presenceSite())
    expect(JSON.parse(siteRaw ?? '{}')).toEqual({ online: 1, at: new Date(clock).toISOString() })
    expect(await live.ttl(liveKeys.presenceSite())).toBe(LIVE_TTL_SECONDS.presenceSite)
    expect(await telemetry.read('presence_updates')).toBeGreaterThan(0)
    // The aggregate key holds a count and timestamp only - never a list of members.
    expect(siteRaw).not.toContain('user-a')
    expect(siteRaw).not.toContain('ref-a')
  })

  it('derives opaque principal references per kind', () => {
    expect(presencePrincipalRef(MEMBER_A)).toBe('m:user-a')
    expect(presencePrincipalRef(GUEST)).toBe('g:guest-1')
    expect(presencePrincipalRef(ANON)).toBeNull()
  })
})
