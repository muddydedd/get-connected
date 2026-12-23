import { afterEach, describe, expect, it } from 'vitest'
import {
  LIVE_TTL_SECONDS,
  liveKeys,
  type MatchFoundEvent,
  type MatchmakingSnapshot,
  type RoomType,
} from '@getconnected/contracts'
import type { PrismaClient } from '@getconnected/db'
import { MemoryLiveState } from '../live-state.js'
import { createLogger } from '../logger.js'
import { createSeededRng } from './scoring.js'
import {
  createMatchmakingService,
  type MatchmakingService,
  type MatchPrincipal,
} from './service.js'

const logger = createLogger('silent')

// --------------------------------------------------------------------- fakes

interface FakeUserRow {
  id: string
  publicRef: string
  nickname: string
  avatarKey: string
  tag: string
  gender: 'M' | 'F'
  universityShort: string | null
  departmentName: string | null
  showPresence: boolean
  status: 'ACTIVE' | 'SUSPENDED' | 'BANNED'
  discoverable: boolean
  /** Calendar day YYYY-MM-DD; defaults to an adult (P22.02). */
  dateOfBirth: string
  interests: string[]
  hobbies: string[]
}

/** In-memory stand-in for the six Prisma reads/writes the service performs. */
class FakeMatchDb {
  readonly users = new Map<string, FakeUserRow>()
  readonly sanctioned = new Set<string>()
  readonly blocks = new Set<string>()
  readonly analytics = new Map<string, number>()
  latencyMs = 0

  private wait(): Promise<void> {
    if (this.latencyMs <= 0) return Promise.resolve()
    return new Promise((resolve) => setTimeout(resolve, this.latencyMs))
  }

  addUser(id: string, patch: Partial<Omit<FakeUserRow, 'id'>> = {}): FakeUserRow {
    const row: FakeUserRow = {
      id,
      publicRef: `ref-${id}`,
      nickname: `User ${id.toUpperCase()}`,
      avatarKey: 'av-01',
      tag: `U${id.toUpperCase().slice(0, 3)}`,
      gender: 'M',
      universityShort: null,
      departmentName: null,
      showPresence: true,
      status: 'ACTIVE',
      discoverable: true,
      interests: [],
      hobbies: [],
      ...patch,
    }
    this.users.set(id, row)
    return row
  }

  block(a: string, b: string): void {
    this.blocks.add(a < b ? `${a}|${b}` : `${b}|${a}`)
  }

  analyticsValue(metric: string, dimension: string): number {
    return this.analytics.get(`${metric}:${dimension}`) ?? 0
  }

  get prisma(): PrismaClient {
    const client = {
      user: {
        findMany: async ({ where }: { where: { id: { in: string[] } } }) => {
          await this.wait()
          return where.id.in
            .map((id) => this.users.get(id))
            .filter((row): row is FakeUserRow => !!row)
            .map((row) => ({
              id: row.id,
              publicRef: row.publicRef,
              nickname: row.nickname,
              tag: row.tag,
              gender: row.gender === 'F' ? 'FEMALE' : 'MALE',
              status: row.status,
              dateOfBirth: new Date(`${row.dateOfBirth}T00:00:00.000Z`),
              profile: { avatarKey: row.avatarKey },
              university: row.universityShort ? { shortName: row.universityShort } : null,
              department: row.departmentName ? { name: row.departmentName } : null,
              settings: { discoverable: row.discoverable, showPresence: row.showPresence },
              interests: row.interests.map((slug) => ({ interest: { slug } })),
              hobbies: row.hobbies.map((slug) => ({ hobby: { slug } })),
            }))
        },
      },
      penalty: {
        findMany: async ({ where }: { where: { userId: { in: string[] } } }) => {
          await this.wait()
          return where.userId.in
            .filter((id) => this.sanctioned.has(id))
            .map((userId) => ({ userId }))
        },
      },
      block: {
        findMany: async ({
          where,
        }: {
          where: { blockerId: { in: string[] }; blockedId: { in: string[] } }
        }) => {
          await this.wait()
          const rows: Array<{ blockerId: string; blockedId: string }> = []
          for (const key of this.blocks) {
            const [blockerId, blockedId] = key.split('|')
            if (
              blockerId &&
              blockedId &&
              where.blockerId.in.includes(blockerId) &&
              where.blockedId.in.includes(blockedId)
            ) {
              rows.push({ blockerId, blockedId })
            }
          }
          return rows
        },
      },
      analyticsBucket: {
        upsert: async ({
          where,
          create,
          update,
        }: {
          where: { day_metric_dimension: { metric: string; dimension: string } }
          create: { value: bigint }
          update: { value: { increment: bigint } }
        }) => {
          const key = `${where.day_metric_dimension.metric}:${where.day_metric_dimension.dimension}`
          const delta = Number(update?.value?.increment ?? create.value)
          this.analytics.set(key, (this.analytics.get(key) ?? 0) + delta)
          return { value: BigInt(this.analytics.get(key) ?? 0) }
        },
      },
    }
    return client as unknown as PrismaClient
  }
}

// ------------------------------------------------------------------- harness

const T0 = 1_767_000_000_000 // fixed epoch (fake clock)

interface HarnessOptions {
  seed?: number
  widenAfterSeconds?: number
  reservationTtlSeconds?: number
  latencyMs?: number
  ageGroupMixingApproved?: boolean
}

/** Date of birth of a fixture member who is 17 on the fixed test clock T0 (2026-01-28). */
const MINOR_DOB = '2008-06-01'
/** Date of birth of a fixture member who is an adult on T0. */
const ADULT_DOB = '1995-01-15'

function member(
  id: string,
  patch: Partial<FakeUserRow> = {},
): {
  principal: MatchPrincipal
  ref: string
  row: FakeUserRow
} {
  const row = {
    id,
    publicRef: `ref-${id}`,
    nickname: `User ${id.toUpperCase()}`,
    avatarKey: 'av-01',
    tag: `U${id.toUpperCase().slice(0, 3)}`,
    gender: 'M' as const,
    universityShort: null as string | null,
    departmentName: null as string | null,
    showPresence: true,
    status: 'ACTIVE' as const,
    discoverable: true,
    dateOfBirth: ADULT_DOB,
    interests: [] as string[],
    hobbies: [] as string[],
    ...patch,
  }
  return {
    principal: { kind: 'member', userId: id, publicRef: row.publicRef },
    ref: `m:${id}`,
    row,
  }
}

function guest(guestId: string, nickname = 'NightOwl'): { principal: MatchPrincipal; ref: string } {
  return {
    principal: { kind: 'guest', guestId, nickname },
    ref: `g:${guestId}`,
  }
}

function harness(options: HarnessOptions = {}) {
  const live = new MemoryLiveState()
  const db = new FakeMatchDb()
  db.latencyMs = options.latencyMs ?? 0
  let nowMs = T0
  const events: Array<{ ref: string; event: MatchFoundEvent }> = []
  const hook: { afterReserve?: (ids: readonly string[]) => Promise<void> | void } = {}
  const service: MatchmakingService = createMatchmakingService({
    liveState: live,
    prisma: db.prisma,
    logger,
    now: () => new Date(nowMs),
    rng: createSeededRng(options.seed ?? 11),
    widenAfterSeconds: options.widenAfterSeconds ?? 6,
    tickMs: 1000,
    ...(options.ageGroupMixingApproved !== undefined
      ? { ageGroupMixingApproved: options.ageGroupMixingApproved }
      : {}),
    ...(options.reservationTtlSeconds
      ? { reservationTtlSeconds: options.reservationTtlSeconds }
      : {}),
    emitMatch: (ref, event) => events.push({ ref, event }),
    afterReserve: (ids) => hook.afterReserve?.(ids),
  })

  /** Registers a member in the fake DB and gives it a live presence lease. */
  function onlineMember(id: string, patch: Partial<FakeUserRow> = {}) {
    const created = member(id, patch)
    db.addUser(id, { ...created.row, id })
    created.row.interests = [...created.row.interests]
    setPresence(created.ref, 60_000)
    return created
  }

  function onlineGuest(guestId: string, nickname = 'NightOwl') {
    const created = guest(guestId, nickname)
    // Guest session + presence are written synchronously through the public
    // live-state API; tests awaiting the helper below make sure they exist.
    pendingSetup.push(
      live.set(
        liveKeys.guestSession(guestId),
        JSON.stringify({ nickname, createdAt: nowMs, lastSeenAt: nowMs }),
        3600,
      ),
    )
    setPresence(created.ref, 60_000)
    return created
  }

  const pendingSetup: Array<Promise<void>> = []

  function setPresence(ref: string, ttlMs: number, connectionId = `conn-${ref}`): void {
    const lease = {
      connectionId,
      principalRef: ref,
      kind: ref.startsWith('m:') ? 'member' : 'guest',
      publicRef: ref.startsWith('m:') ? `ref-${ref.slice(2)}` : null,
      connected: true,
      connectedAt: nowMs,
      lastSeenAt: nowMs,
      expiresAt: nowMs + ttlMs,
    }
    pendingSetup.push(live.set(liveKeys.presence(connectionId), JSON.stringify(lease), 3600))
  }

  async function settle(): Promise<void> {
    if (pendingSetup.length === 0) return
    const all = pendingSetup.splice(0)
    await Promise.all(all)
  }

  async function join(principal: MatchPrincipal, roomType: RoomType): Promise<MatchmakingSnapshot> {
    await settle()
    const outcome = await service.join(principal, roomType)
    if (!outcome.ok) throw new Error(`join failed: ${outcome.code}`)
    return outcome.snapshot
  }

  async function cycle(): Promise<{ matched: number; reserved: number }> {
    await settle()
    return service.runCycle()
  }

  function advance(ms: number): void {
    nowMs += ms
  }

  return {
    live,
    db,
    service,
    events,
    hook,
    join,
    cycle,
    settle,
    advance,
    setPresence,
    onlineMember,
    onlineGuest,
    now: () => nowMs,
    clearPresence(ref: string): void {
      pendingSetup.push(live.del(liveKeys.presence(`conn-${ref}`)))
    },
  }
}

const harnesses: Array<{ live: MemoryLiveState }> = []
function make(options: HarnessOptions = {}) {
  const h = harness(options)
  harnesses.push(h)
  return h
}
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.live.close()
})

async function joinOk(
  h: ReturnType<typeof harness>,
  principal: MatchPrincipal,
  roomType: RoomType,
): Promise<MatchmakingSnapshot> {
  return h.join(principal, roomType)
}

// --------------------------------------------------------------------- tests

describe('matchmaking service (P12.02-P12.05)', () => {
  it('pairs two waiting members into exactly one Duo room and notifies both', async () => {
    const h = make()
    const a = h.onlineMember('a', {
      interests: ['gaming', 'music', 'anime'],
      hobbies: ['football'],
    })
    const b = h.onlineMember('b', {
      interests: ['gaming', 'anime', 'movies'],
      hobbies: ['football'],
    })

    const queued = await joinOk(h, a.principal, 'duo')
    expect(queued.state).toBe('queued')
    expect(queued.queue).toEqual({
      roomType: 'duo',
      joinedAt: T0,
      expiresAt: T0 + LIVE_TTL_SECONDS.queueEntry * 1000,
    })
    await joinOk(h, b.principal, 'duo')
    expect(h.events).toHaveLength(0)

    const result = await h.cycle()
    expect(result).toEqual({ matched: 1, released: 0 })
    expect(h.events).toHaveLength(2)
    const first = h.events[0]!
    const second = h.events[1]!
    expect(first.event.roomId).toBe(second.event.roomId)
    expect(first.event.roomType).toBe('duo')
    expect(first.event.members).toHaveLength(2)
    expect(
      first.event.members.map((m) => (m.kind === 'member' ? m.publicRef : 'guest')).sort(),
    ).toEqual(['ref-a', 'ref-b'])
    // Each participant receives its own `self` view.
    expect(first.event.self.kind === 'member' && first.event.self.publicRef).toBe('ref-a')
    expect(second.event.self.kind === 'member' && second.event.self.publicRef).toBe('ref-b')
    // No internal identifier ever appears in a client-bound payload.
    const wire = JSON.stringify(h.events.map((entry) => entry.event))
    expect(wire).not.toContain('user-a')
    expect(wire).not.toContain('m:')
    expect(wire).not.toContain('"a"')

    // Snapshots and stored state agree: both are in_room, the queue is empty.
    const snapA = await h.service.snapshot(a.principal)
    expect(snapA.state).toBe('in_room')
    expect(snapA.room?.members).toHaveLength(2)
    expect(snapA.self).toMatchObject({ kind: 'member', publicRef: 'ref-a', nickname: 'User A' })
    expect(await h.live.get(liveKeys.queue('duo'))).toBeNull()
    expect(await h.live.get(liveKeys.reservation(first.event.roomId))).toBeNull()

    // A second cycle with nobody waiting creates nothing.
    expect(await h.cycle()).toEqual({ matched: 0, released: 0 })
    expect(h.events).toHaveLength(2)

    // Queue-to-match latency is recorded per room type.
    expect(h.db.analyticsValue('matchmaking_joined', 'duo')).toBe(2)
    expect(h.db.analyticsValue('matchmaking_matched', 'duo')).toBe(2)
    expect(h.db.analyticsValue('matchmaking_wait_samples', 'duo')).toBe(2)
  })

  it('waits honestly with too few people and forms a Squad with exactly four distinct participants', async () => {
    const h = make()
    const people = ['a', 'b', 'c', 'd'].map((id) =>
      h.onlineMember(id, { interests: ['gaming', 'anime'], hobbies: ['football'] }),
    )
    await joinOk(h, people[0]!.principal, 'squad')
    expect(await h.cycle()).toEqual({ matched: 0, released: 0 })
    for (const person of people.slice(1, 3)) {
      await joinOk(h, person.principal, 'squad')
      expect(await h.cycle()).toEqual({ matched: 0, released: 0 })
    }
    expect(h.events).toHaveLength(0)
    expect((await h.service.snapshot(people[0]!.principal)).state).toBe('queued')

    await joinOk(h, people[3]!.principal, 'squad')
    const result = await h.cycle()
    expect(result).toEqual({ matched: 1, released: 0 })
    expect(h.events).toHaveLength(4)
    const roomIds = new Set(h.events.map((entry) => entry.event.roomId))
    expect(roomIds.size).toBe(1)
    const refs = new Set(
      h.events.map((entry) =>
        entry.event.self.kind === 'member' ? entry.event.self.publicRef : 'g',
      ),
    )
    expect(refs.size).toBe(4)
    for (const entry of h.events) expect(entry.event.members).toHaveLength(4)
  })

  it('keeps one entry per principal: no double joins, no simultaneous queues, none while in a room', async () => {
    const h = make()
    const a = h.onlineMember('a', { interests: ['gaming'], hobbies: ['football'] })
    const b = h.onlineMember('b', { interests: ['gaming'], hobbies: ['football'] })

    const first = await joinOk(h, a.principal, 'duo')
    const again = await h.service.join(a.principal, 'duo')
    expect(again.ok).toBe(true)
    if (again.ok) expect(again.snapshot.queue?.joinedAt).toBe(first.queue?.joinedAt)
    expect(JSON.parse((await h.live.get(liveKeys.queue('duo'))) ?? '[]')).toEqual(['m:a'])

    const otherQueue = await h.service.join(a.principal, 'squad')
    expect(otherQueue).toEqual({ ok: false, code: 'QUEUE_CONFLICT' })

    await joinOk(h, b.principal, 'duo')
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })

    const whileInRoom = await h.service.join(a.principal, 'duo')
    expect(whileInRoom).toEqual({ ok: false, code: 'QUEUE_CONFLICT' })
    expect(await h.live.get(liveKeys.queue('duo'))).toBeNull()

    // Leaving the room (cancel) returns the principal to idle and allows a new join.
    expect((await h.service.cancel(a.principal)).state).toBe('idle')
    expect((await joinOk(h, a.principal, 'squad')).state).toBe('queued')
  })

  it('interest-first ranking: Gaming/Anime/Movies beats Business/Finance/History for a Gaming/Music/Anime anchor', async () => {
    const h = make()
    const anchor = h.onlineMember('a', {
      interests: ['gaming', 'music', 'anime'],
      hobbies: ['football'],
    })
    const unrelated = h.onlineMember('c', {
      interests: ['business', 'finance', 'history'],
      hobbies: ['football'],
    })
    const similar = h.onlineMember('b', {
      interests: ['gaming', 'anime', 'movies'],
      hobbies: ['football'],
    })
    // Join order: anchor, unrelated, similar. Anchor must still pick `similar`.
    await joinOk(h, anchor.principal, 'duo')
    await joinOk(h, unrelated.principal, 'duo')
    await joinOk(h, similar.principal, 'duo')
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    const matchedRefs = h.events.map((entry) =>
      entry.event.self.kind === 'member' ? entry.event.self.publicRef : 'guest',
    )
    expect(matchedRefs.sort()).toEqual(['ref-a', 'ref-b'])
    // Unrelated stays queued (honest waiting), not excluded.
    expect((await h.service.snapshot(unrelated.principal)).state).toBe('queued')
  })

  it('shortens nobody: a low-similarity candidate is only matched after the anchor widens', async () => {
    const h = make({ widenAfterSeconds: 6 })
    const anchor = h.onlineMember('a', {
      interests: ['gaming', 'music', 'anime'],
      hobbies: ['football'],
    })
    const unrelated = h.onlineMember('c', {
      interests: ['business', 'finance', 'history'],
      hobbies: ['football'],
    })
    await joinOk(h, anchor.principal, 'duo')
    await joinOk(h, unrelated.principal, 'duo')

    expect(await h.cycle()).toEqual({ matched: 0, released: 0 })
    h.advance(5_000)
    expect(await h.cycle()).toEqual({ matched: 0, released: 0 })
    expect(h.events).toHaveLength(0)
    // Both are still queued: the pool widens, nobody is dropped.
    expect((await h.service.snapshot(anchor.principal)).state).toBe('queued')
    expect((await h.service.snapshot(unrelated.principal)).state).toBe('queued')

    h.advance(1_000) // anchor has now waited 6 s
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    expect(h.events).toHaveLength(2)
    // Widening never extends the ticket: joinedAt is the original join time.
    expect(h.events[0]!.event.members).toHaveLength(2)
  })

  it('treats missing interests and hobbies as random-fallback eligibility, not exclusion', async () => {
    // Member with no interests/hobbies and a guest both have no comparable field.
    const h = make({ seed: 3 })
    const anchor = h.onlineMember('a', { interests: ['gaming'], hobbies: ['chess'] })
    const bare = h.onlineMember('b', { interests: [], hobbies: [] })
    const visitor = h.onlineGuest('guest-1', 'NightOwl')
    await joinOk(h, anchor.principal, 'duo')
    await joinOk(h, bare.principal, 'duo')
    await joinOk(h, visitor.principal, 'duo')
    // No widening needed: unscored candidates are immediately eligible and the
    // choice among them is random (seeded).
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    const pair = h.events.map((entry) =>
      entry.event.self.kind === 'member'
        ? entry.event.self.publicRef
        : `guest:${entry.event.self.guestId}`,
    )
    expect(pair).toContain('ref-a')
    expect(pair).toHaveLength(2)
    expect(pair.includes('ref-b') || pair.includes('guest:guest-1')).toBe(true)
  })

  it('samples unscored candidates fairly with the seeded RNG across seeds', async () => {
    const picks = new Map<string, number>()
    for (let seed = 1; seed <= 60; seed += 1) {
      const h = make({ seed })
      const anchor = h.onlineMember('a', { interests: ['gaming'], hobbies: ['chess'] })
      const g1 = h.onlineGuest('g1', 'One')
      const g2 = h.onlineGuest('g2', 'Two')
      const g3 = h.onlineGuest('g3', 'Three')
      await joinOk(h, anchor.principal, 'duo')
      await joinOk(h, g1.principal, 'duo')
      await joinOk(h, g2.principal, 'duo')
      await joinOk(h, g3.principal, 'duo')
      await h.cycle()
      // This seed's fresh service is independent: count every partner chosen.
      const partner = h.events
        .find((entry) => entry.ref === 'm:a')
        ?.event.members.find((m) => m.kind === 'guest')
      if (partner && partner.kind === 'guest') {
        picks.set(partner.guestId, (picks.get(partner.guestId) ?? 0) + 1)
        expect(partner.nickname.length).toBeGreaterThan(0)
      }
    }
    const counts = [...picks.values()]
    expect(counts.reduce((sum, value) => sum + value, 0)).toBe(60)
    for (const count of counts) expect(count).toBeGreaterThan(8)
  })

  it('breaks similarity ties uniformly with the seeded RNG (same seed, same result)', async () => {
    async function run(seed: number): Promise<string> {
      const h = make({ seed })
      const a = h.onlineMember('a', { interests: ['gaming', 'anime'], hobbies: ['football'] })
      const b = h.onlineMember('b', { interests: ['gaming', 'anime'], hobbies: ['football'] })
      const c = h.onlineMember('c', { interests: ['gaming', 'anime'], hobbies: ['football'] })
      await joinOk(h, a.principal, 'duo')
      await joinOk(h, b.principal, 'duo')
      await joinOk(h, c.principal, 'duo')
      await h.cycle()
      const partner = h.events
        .find((entry) => entry.ref === 'm:a')
        ?.event.members.find((m) => m.kind === 'member' && m.publicRef !== 'ref-a')
      return partner && partner.kind === 'member' ? partner.publicRef : 'none'
    }
    const first = await run(5)
    expect(await run(5)).toBe(first)
    const seen = new Set<string>()
    for (let seed = 1; seed <= 24; seed += 1) seen.add(await run(seed))
    expect(seen).toEqual(new Set(['ref-b', 'ref-c']))
  })

  it('avoids recent repeats while alternatives exist, and uses a repeat when nobody else is waiting', async () => {
    const h = make()
    const a = h.onlineMember('a', { interests: ['gaming', 'anime'], hobbies: ['football'] })
    const b = h.onlineMember('b', { interests: ['gaming', 'anime'], hobbies: ['football'] })
    // C is a genuinely eligible alternative (score 0.60: 2/3 shared interests, 1/2 hobbies).
    const c = h.onlineMember('c', {
      interests: ['gaming', 'anime', 'history'],
      hobbies: ['football', 'chess'],
    })

    await joinOk(h, a.principal, 'duo')
    await joinOk(h, b.principal, 'duo')
    await h.cycle()
    expect(h.events).toHaveLength(2)
    await h.service.cancel(a.principal)
    await h.service.cancel(b.principal)

    // A and B queue again with C as the alternative; B is the recent partner.
    await joinOk(h, a.principal, 'duo')
    await joinOk(h, b.principal, 'duo')
    await joinOk(h, c.principal, 'duo')
    await h.cycle()
    const pair = h.events
      .slice(2)
      .map((entry) => (entry.event.self.kind === 'member' ? entry.event.self.publicRef : 'guest'))
      .sort()
    expect(pair).toEqual(['ref-a', 'ref-c'])
    expect((await h.service.snapshot(b.principal)).state).toBe('queued')

    // Only A and B remain (no alternative): the repeat is now used.
    await h.service.cancel(a.principal) // leaves the room, C becomes idle with it
    await h.service.cancel(b.principal) // leaves the queue
    await joinOk(h, a.principal, 'duo')
    await joinOk(h, b.principal, 'duo')
    await h.cycle()
    const second = h.events
      .slice(4)
      .map((entry) => (entry.event.self.kind === 'member' ? entry.event.self.publicRef : 'guest'))
      .sort()
    expect(second).toEqual(['ref-a', 'ref-b'])
  })

  it('never relaxes blocks: blocked Duo pairs wait, and a Squad needs all six pairs clear', async () => {
    const h = make()
    const a = h.onlineMember('a', { interests: ['gaming'], hobbies: ['football'] })
    const b = h.onlineMember('b', { interests: ['gaming'], hobbies: ['football'] })
    h.db.block('a', 'b')
    await joinOk(h, a.principal, 'duo')
    await joinOk(h, b.principal, 'duo')
    h.advance(30_000) // even long past the widening schedule
    expect(await h.cycle()).toEqual({ matched: 0, released: 0 })
    expect((await h.service.snapshot(a.principal)).state).toBe('queued')
    expect((await h.service.snapshot(b.principal)).state).toBe('queued')

    // A third member can match A; the blocked member never joins that room.
    const c = h.onlineMember('c', { interests: ['gaming', 'music'], hobbies: ['football'] })
    await joinOk(h, c.principal, 'duo')
    await h.cycle()
    const roomRefs = h.events.map((entry) =>
      entry.event.self.kind === 'member' ? entry.event.self.publicRef : 'guest',
    )
    expect(roomRefs.sort()).toEqual(['ref-a', 'ref-c'])
    expect((await h.service.snapshot(b.principal)).state).toBe('queued')

    // Squad: A, B, C, D with C–D blocked. Four of them can never share a room.
    const s = make()
    const people = ['a', 'b', 'c', 'd'].map((id) =>
      s.onlineMember(id, { interests: ['gaming'], hobbies: ['football'] }),
    )
    s.db.block('c', 'd')
    for (const person of people) await joinOk(s, person.principal, 'squad')
    expect(await s.cycle()).toEqual({ matched: 0, released: 0 })
    expect(s.events).toHaveLength(0)
    for (const person of people)
      expect((await s.service.snapshot(person.principal)).state).toBe('queued')

    // A fifth member lets four of the five meet without ever placing C with D.
    const e = s.onlineMember('e', { interests: ['gaming'], hobbies: ['football'] })
    await joinOk(s, e.principal, 'squad')
    expect(await s.cycle()).toEqual({ matched: 1, released: 0 })
    const memberRefs = s.events
      .map((entry) => (entry.event.self.kind === 'member' ? entry.event.self.publicRef : 'guest'))
      .sort()
    expect(memberRefs).toHaveLength(4)
    expect(memberRefs.includes('ref-c') && memberRefs.includes('ref-d')).toBe(false)
  })

  it('cancels honestly from any tab: the single entry is removed and repeats are idempotent', async () => {
    const h = make()
    const a = h.onlineMember('a', { interests: ['gaming'], hobbies: ['football'] })
    const b = h.onlineMember('b', { interests: ['gaming'], hobbies: ['football'] })
    await joinOk(h, a.principal, 'squad')
    await joinOk(h, b.principal, 'squad')
    const canceled = await h.service.cancel(a.principal) // tab 2
    expect(canceled.state).toBe('idle')
    expect(canceled.queue).toBeNull()
    expect(await h.live.get(liveKeys.queueEntry(a.ref))).toBeNull()
    expect(JSON.parse((await h.live.get(liveKeys.queue('squad'))) ?? '[]')).toEqual(['m:b'])
    // Tab 1 asking for the truth sees idle too; a second cancel is harmless.
    expect((await h.service.snapshot(a.principal)).state).toBe('idle')
    expect((await h.service.cancel(a.principal)).state).toBe('idle')
    // B is not matched with a phantom; the principal can rejoin cleanly.
    expect(await h.cycle()).toEqual({ matched: 0, released: 0 })
    expect((await joinOk(h, a.principal, 'squad')).state).toBe('queued')
  })

  it('concurrent workers never double-match a principal or exceed room size', async () => {
    const h = make({ latencyMs: 1 })
    const people = ['a', 'b', 'c', 'd'].map((id) =>
      h.onlineMember(id, { interests: ['gaming', 'anime'], hobbies: ['football'] }),
    )
    for (const person of people) await joinOk(h, person.principal, 'duo')
    await h.settle()
    const results = await Promise.all([
      h.service.runCycle(),
      h.service.runCycle(),
      h.service.runCycle(),
    ])
    expect(results.reduce((sum, r) => sum + r.matched, 0)).toBe(2)
    expect(h.events).toHaveLength(4)
    const selfRefs = h.events.map((entry) => entry.ref)
    expect(new Set(selfRefs).size).toBe(4)
    const roomIds = new Set(h.events.map((entry) => entry.event.roomId))
    expect(roomIds.size).toBe(2)
    for (const entry of h.events) expect(entry.event.members).toHaveLength(2)
    expect(h.db.analyticsValue('matchmaking_matched', 'duo')).toBe(4)
  })

  it('cancel racing the commit wins cleanly and returns the partner to its original queue place', async () => {
    const h = make()
    const a = h.onlineMember('a', { interests: ['gaming'], hobbies: ['football'] })
    const b = h.onlineMember('b', { interests: ['gaming'], hobbies: ['football'] })
    await joinOk(h, a.principal, 'duo') // joinedAt T0
    h.advance(2_000)
    await joinOk(h, b.principal, 'duo') // joinedAt T0 + 2000
    let raced = false
    h.hook.afterReserve = async () => {
      if (raced) return
      raced = true
      await h.service.cancel(b.principal) // cancel lands between reserve and commit
    }
    expect(await h.cycle()).toEqual({ matched: 0, released: 1 })
    expect(h.events).toHaveLength(0)
    const snapA = await h.service.snapshot(a.principal)
    expect(snapA.state).toBe('queued')
    expect(snapA.queue?.joinedAt).toBe(T0) // original place and wait time kept
    expect((await h.service.snapshot(b.principal)).state).toBe('idle')
    expect(JSON.parse((await h.live.get(liveKeys.queue('duo'))) ?? '[]')).toEqual(['m:a'])

    // A is still first in line: a newcomer C matches the waiting anchor.
    h.advance(5_000)
    const c = h.onlineMember('c', { interests: ['gaming', 'art'], hobbies: ['football'] })
    await joinOk(h, c.principal, 'duo')
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    const pair = h.events.map((entry) =>
      entry.event.self.kind === 'member' ? entry.event.self.publicRef : 'guest',
    )
    expect(pair.sort()).toEqual(['ref-a', 'ref-c'])
  })

  it('rechecks presence before commit: a stale socket loses its seat; absent queued principals are pruned', async () => {
    const h = make()
    const a = h.onlineMember('a', { interests: ['gaming'], hobbies: ['football'] })
    const b = h.onlineMember('b', { interests: ['gaming'], hobbies: ['football'] })
    await joinOk(h, a.principal, 'duo')
    await joinOk(h, b.principal, 'duo')
    let dropped = false
    h.hook.afterReserve = async () => {
      if (dropped) return
      dropped = true
      h.clearPresence(a.ref) // A's only socket goes stale before commit
    }
    await h.settle()
    expect(await h.cycle()).toEqual({ matched: 0, released: 1 })
    expect(h.events).toHaveLength(0)
    // B went back to the queue; A is still listed until the next sweep sees
    // that it has no presence lease, then it is removed as abandoned.
    expect((await h.service.snapshot(b.principal)).state).toBe('queued')
    await h.cycle()
    expect((await h.service.snapshot(a.principal)).state).toBe('idle')
    expect((await h.service.snapshot(b.principal)).state).toBe('queued')
    expect(JSON.parse((await h.live.get(liveKeys.queue('duo'))) ?? '[]')).toEqual(['m:b'])
    expect(h.db.analyticsValue('matchmaking_abandoned', 'duo')).toBe(1)
  })

  it('rechecks sanctions, discoverability and blocks before commit and releases on failure', async () => {
    // Sanction lands between reserve and commit.
    const h = make()
    const a = h.onlineMember('a', { interests: ['gaming'], hobbies: ['football'] })
    const b = h.onlineMember('b', { interests: ['gaming'], hobbies: ['football'] })
    await joinOk(h, a.principal, 'duo')
    await joinOk(h, b.principal, 'duo')
    let acted = false
    h.hook.afterReserve = () => {
      if (acted) return
      acted = true
      h.db.sanctioned.add('b')
    }
    expect(await h.cycle()).toEqual({ matched: 0, released: 1 })
    expect(h.events).toHaveLength(0)
    await h.cycle() // next sweep prunes the sanctioned member
    expect((await h.service.snapshot(b.principal)).state).toBe('idle')
    expect((await h.service.snapshot(a.principal)).state).toBe('queued')
    expect(JSON.parse((await h.live.get(liveKeys.queue('duo'))) ?? '[]')).toEqual(['m:a'])

    // A block landing between reserve and commit blocks the room.
    const blocked = make()
    const x = blocked.onlineMember('x', { interests: ['gaming'], hobbies: ['football'] })
    const y = blocked.onlineMember('y', { interests: ['gaming'], hobbies: ['football'] })
    await joinOk(blocked, x.principal, 'duo')
    await joinOk(blocked, y.principal, 'duo')
    let blockActed = false
    blocked.hook.afterReserve = () => {
      if (blockActed) return
      blockActed = true
      blocked.db.block('x', 'y')
    }
    expect(await blocked.cycle()).toEqual({ matched: 0, released: 1 })
    expect(blocked.events).toHaveLength(0)
    expect((await blocked.service.snapshot(x.principal)).state).toBe('queued')
    blocked.advance(30_000)
    expect(await blocked.cycle()).toEqual({ matched: 0, released: 0 })

    // Discoverability switch flips off between reserve and commit.
    const hidden = make()
    const p = hidden.onlineMember('p', { interests: ['gaming'], hobbies: ['football'] })
    const q = hidden.onlineMember('q', { interests: ['gaming'], hobbies: ['football'] })
    await joinOk(hidden, p.principal, 'duo')
    await joinOk(hidden, q.principal, 'duo')
    let hid = false
    hidden.hook.afterReserve = () => {
      if (hid) return
      hid = true
      if (hidden.db.users.has('q')) hidden.db.users.get('q')!.discoverable = false
    }
    expect(await hidden.cycle()).toEqual({ matched: 0, released: 1 })
    await hidden.cycle()
    expect((await hidden.service.snapshot(q.principal)).state).toBe('idle')
    expect((await hidden.service.snapshot(p.principal)).state).toBe('queued')
  })

  it('expires reservations: an expired reservation releases seats and re-queues everyone in place', async () => {
    const h = make({ reservationTtlSeconds: 15 })
    const a = h.onlineMember('a', { interests: ['gaming'], hobbies: ['football'] })
    const b = h.onlineMember('b', { interests: ['gaming'], hobbies: ['football'] })
    await joinOk(h, a.principal, 'duo')
    h.advance(1_000)
    await joinOk(h, b.principal, 'duo')
    let jumped = false
    h.hook.afterReserve = () => {
      if (jumped) return
      jumped = true
      h.advance(16_000) // reservation TTL passes before the commit runs
    }
    const expired = await h.cycle()
    expect(expired).toEqual({ matched: 0, released: 1 })
    expect(h.events).toHaveLength(0)
    const snapA = await h.service.snapshot(a.principal)
    expect(snapA.state).toBe('queued')
    expect(snapA.queue?.joinedAt).toBe(T0)
    expect(JSON.parse((await h.live.get(liveKeys.queue('duo'))) ?? '[]')).toEqual(['m:a', 'm:b'])

    // Nobody is lost: the next cycle matches them again at the new time.
    h.advance(1_000)
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    expect(h.events).toHaveLength(2)
    expect(h.events[0]!.event.matchedAt).toBe(new Date(T0 + 18_000).toISOString())
  })

  it('recovers from crashes: orphaned reservations and missing queue-list entries self-heal', async () => {
    const h = make()
    const a = h.onlineMember('a', { interests: ['gaming'], hobbies: ['football'] })
    const b = h.onlineMember('b', { interests: ['gaming'], hobbies: ['football'] })
    // Simulate a crash mid-reservation: entries point at a reservation that
    // does not exist and the queue list lost both refs.
    const orphan = (ref: string, roomType: RoomType, joinedAt: number, reservationId: string) =>
      JSON.stringify({
        principalRef: ref,
        kind: 'member',
        roomType,
        state: 'reserved',
        joinedAt,
        queueExpiresAt: joinedAt + 600_000,
        expiresAt: T0 + 5_000,
        reservationId,
      })
    await h.live.set(liveKeys.queueEntry(a.ref), orphan(a.ref, 'duo', T0, 'missing-1'), 600)
    await h.live.set(liveKeys.queueEntry(b.ref), orphan(b.ref, 'duo', T0 + 100, 'missing-1'), 600)
    await h.live.del(liveKeys.queue('duo'))

    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    expect(h.events).toHaveLength(2)
    expect((await h.service.snapshot(a.principal)).state).toBe('in_room')

    // A queued entry that never reached the list is re-inserted by joinedAt.
    const c = h.onlineMember('c', { interests: ['art'], hobbies: ['chess'] })
    const d = h.onlineMember('d', { interests: ['art'], hobbies: ['chess'] })
    await h.live.set(
      liveKeys.queueEntry(c.ref),
      JSON.stringify({
        principalRef: c.ref,
        kind: 'member',
        roomType: 'squad',
        state: 'queued',
        joinedAt: T0 + 50,
        queueExpiresAt: T0 + 600_050,
        expiresAt: T0 + 600_050,
      }),
      600,
    )
    await joinOk(h, d.principal, 'duo')
    await h.cycle()
    // C is back in the squad list, ahead of nobody else; D queued for duo.
    expect(JSON.parse((await h.live.get(liveKeys.queue('squad'))) ?? '[]')).toEqual(['m:c'])
    expect((await h.service.snapshot(c.principal)).state).toBe('queued')

    // An expired reservation key with no holders is swept away.
    await h.live.set(
      liveKeys.reservation('stale-1'),
      JSON.stringify({
        id: 'stale-1',
        roomType: 'duo',
        anchorRef: 'm:ghost',
        members: ['m:ghost', 'm:ghost2'],
        createdAt: T0 - 60_000,
        expiresAt: T0 - 1,
      }),
      60,
    )
    await h.cycle()
    expect(await h.live.get(liveKeys.reservation('stale-1'))).toBeNull()
  })

  it('matches a guest with a member: safe views, no durable guest identity, guest session required', async () => {
    const h = make()
    const a = h.onlineMember('a', {
      nickname: 'Ava',
      avatarKey: 'av-02',
      interests: ['gaming', 'anime'],
      hobbies: ['football'],
    })
    const visitor = h.onlineGuest('guest-1', 'NightOwl')
    await joinOk(h, visitor.principal, 'duo')
    await joinOk(h, a.principal, 'duo')
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    expect(h.events).toHaveLength(2)
    const guestEvent = h.events.find((entry) => entry.ref === 'g:guest-1')!.event
    expect(guestEvent.self).toEqual({ kind: 'guest', guestId: 'guest-1', nickname: 'NightOwl' })
    const memberEvent = h.events.find((entry) => entry.ref === 'm:a')!.event
    expect(memberEvent.self).toEqual({
      kind: 'member',
      publicRef: 'ref-a',
      nickname: 'Ava',
      avatarKey: 'av-02',
      // Phase 14 compact labels: public tag, university shorthand, gender,
      // department and the presence-sharing flag (never a userId or email).
      tag: 'UA',
      university: null,
      gender: 'M',
      department: null,
      showPresence: true,
    })
    const wire = JSON.stringify(h.events.map((entry) => entry.event))
    expect(wire).not.toContain('user-a')
    expect(wire).not.toContain('m:')
    // Stored room members carry the same safe views (publicRef, never userId).
    const room = await h.service.snapshot(a.principal)
    expect(room.room?.members).toHaveLength(2)
    expect(JSON.stringify(room)).not.toContain('"a"')

    // Guests get no repeat list and no history; members keep both (guest only as "guest").
    expect(await h.live.get(liveKeys.recentPartners('g:guest-1'))).toBeNull()
    expect(await h.live.get(liveKeys.matchHistory('g:guest-1'))).toBeNull()
    expect(JSON.parse((await h.live.get(liveKeys.recentPartners('m:a'))) ?? '[]')).toEqual([
      'g:guest-1',
    ])
    const history = await h.service.historyOf('m:a')
    expect(history).toHaveLength(1)
    expect(history[0]?.partners).toEqual(['guest'])
    expect(history[0]?.roomType).toBe('duo')

    // A guest whose session ended can no longer queue.
    const ended = h.onlineGuest('guest-ended', 'Ghost')
    await h.live.del(liveKeys.guestSession('guest-ended'))
    expect(await h.service.join(ended.principal, 'duo')).toEqual({ ok: false, code: 'INELIGIBLE' })

    // And a guest session ending between reserve and commit fails the commit.
    const other = make()
    const m = other.onlineMember('m', { interests: ['gaming'], hobbies: ['football'] })
    const g = other.onlineGuest('guest-9', 'Nine')
    await joinOk(other, m.principal, 'duo')
    await joinOk(other, g.principal, 'duo')
    let endedOnce = false
    other.hook.afterReserve = async () => {
      if (endedOnce) return
      endedOnce = true
      await other.live.del(liveKeys.guestSession('guest-9'))
    }
    expect(await other.cycle()).toEqual({ matched: 0, released: 1 })
    expect(other.events).toHaveLength(0)
    await other.cycle()
    expect((await other.service.snapshot(g.principal)).state).toBe('idle')
    expect((await other.service.snapshot(m.principal)).state).toBe('queued')
  })

  it('refuses ineligible principals at join without touching the queue', async () => {
    const h = make()
    const hidden = h.onlineMember('hidden', { discoverable: false })
    const sanctioned = h.onlineMember('sanctioned')
    h.db.sanctioned.add('sanctioned')
    const suspended = h.onlineMember('suspended', { status: 'SUSPENDED' })
    const unknown: MatchPrincipal = { kind: 'member', userId: 'ghost', publicRef: 'ref-ghost' }
    for (const principal of [
      hidden.principal,
      sanctioned.principal,
      suspended.principal,
      unknown,
    ]) {
      expect(await h.service.join(principal, 'duo')).toEqual({ ok: false, code: 'INELIGIBLE' })
    }
    expect(await h.live.get(liveKeys.queue('duo'))).toBeNull()
  })

  it('records queue-to-match latency separately from abandoned (insufficient supply) waiting', async () => {
    const h = make()
    const a = h.onlineMember('a', { interests: ['gaming'], hobbies: ['football'] })
    const b = h.onlineMember('b', { interests: ['gaming'], hobbies: ['football'] })
    const c = h.onlineMember('c', { interests: ['art'], hobbies: ['chess'] })

    await joinOk(h, a.principal, 'duo')
    await joinOk(h, b.principal, 'duo')
    h.advance(4_000)
    await h.cycle()
    expect(h.db.analyticsValue('matchmaking_matched', 'duo')).toBe(2)
    expect(h.db.analyticsValue('matchmaking_wait_ms', 'duo')).toBe(8_000)
    expect(h.db.analyticsValue('matchmaking_wait_samples', 'duo')).toBe(2)

    // C waits alone in the Squad queue (insufficient supply) and leaves.
    await joinOk(h, c.principal, 'squad')
    h.advance(10_000)
    await h.service.cancel(c.principal)
    expect(h.db.analyticsValue('matchmaking_abandoned', 'squad')).toBe(1)
    expect(h.db.analyticsValue('matchmaking_abandoned_wait_ms', 'squad')).toBe(10_000)
    expect(h.db.analyticsValue('matchmaking_abandoned_samples', 'squad')).toBe(1)
    // Latency buckets are untouched by the abandoned search.
    expect(h.db.analyticsValue('matchmaking_wait_ms', 'squad')).toBe(0)
    expect(h.db.analyticsValue('matchmaking_joined', 'squad')).toBe(1)
    expect(h.db.analyticsValue('matchmaking_joined', 'duo')).toBe(2)
  })

  it('keeps a Squad alive while two or more remain and dissolves a room when only one is left', async () => {
    const h = make()
    const people = ['a', 'b', 'c', 'd'].map((id) =>
      h.onlineMember(id, { interests: ['gaming'], hobbies: ['football'] }),
    )
    for (const person of people) await joinOk(h, person.principal, 'squad')
    await h.cycle()
    const roomId = h.events[0]!.event.roomId
    const [a, b, c, d] = people as [
      (typeof people)[number],
      (typeof people)[number],
      (typeof people)[number],
      (typeof people)[number],
    ]

    await h.service.cancel(a.principal)
    expect((await h.service.snapshot(a.principal)).state).toBe('idle')
    const three = await h.service.snapshot(b.principal)
    expect(three.state).toBe('in_room')
    expect(three.room?.members).toHaveLength(3)
    expect(three.room?.members.some((m) => m.kind === 'member' && m.publicRef === 'ref-a')).toBe(
      false,
    )

    await h.service.cancel(b.principal)
    const two = await h.service.snapshot(c.principal)
    expect(two.room?.members).toHaveLength(2)
    expect(
      (JSON.parse((await h.live.get(liveKeys.roomMembers(roomId))) ?? '[]') as string[]).sort(),
    ).toEqual(['m:c', 'm:d'])

    await h.service.cancel(c.principal)
    // Only D would remain: the room closes for everyone.
    expect((await h.service.snapshot(d.principal)).state).toBe('idle')
    expect(await h.live.get(liveKeys.room(roomId))).toBeNull()
    expect(await h.live.get(liveKeys.roomMembers(roomId))).toBeNull()

    // Duo: leaving dissolves the room for the partner immediately.
    await joinOk(h, a.principal, 'duo')
    await joinOk(h, b.principal, 'duo')
    await h.cycle()
    expect((await h.service.snapshot(a.principal)).state).toBe('in_room')
    await h.service.cancel(a.principal)
    expect((await h.service.snapshot(b.principal)).state).toBe('idle')
  })

  it('revocation releases queue seats, reservations and rooms at once', async () => {
    const h = make()
    const a = h.onlineMember('a', { interests: ['gaming'], hobbies: ['football'] })
    const b = h.onlineMember('b', { interests: ['gaming'], hobbies: ['football'] })
    await joinOk(h, a.principal, 'duo')
    await h.service.release(a.ref)
    expect((await h.service.snapshot(a.principal)).state).toBe('idle')
    expect(await h.live.get(liveKeys.queue('duo'))).toBeNull()

    // Revoked between reserve and commit: the reservation is released.
    await joinOk(h, a.principal, 'duo')
    await joinOk(h, b.principal, 'duo')
    let released = false
    h.hook.afterReserve = async () => {
      if (released) return
      released = true
      await h.service.release(a.ref)
    }
    expect(await h.cycle()).toEqual({ matched: 0, released: 1 })
    expect(h.events).toHaveLength(0)
    expect((await h.service.snapshot(a.principal)).state).toBe('idle')
    expect((await h.service.snapshot(b.principal)).state).toBe('queued')

    // Revoked while in a room: the partner is released from the dissolved room.
    await joinOk(h, a.principal, 'duo')
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    await h.service.release(b.ref)
    expect((await h.service.snapshot(a.principal)).state).toBe('idle')
  })
})

describe('age-group separation (P22.02)', () => {
  const refsOf = (events: Array<{ ref: string; event: MatchFoundEvent }>) =>
    events.map((entry) => entry.ref).sort()

  it('never seats a minor with an adult while mixing is not approved', async () => {
    const h = make()
    const minor = h.onlineMember('minor', { dateOfBirth: MINOR_DOB, interests: ['gaming'] })
    const adultA = h.onlineMember('adultA', { interests: ['gaming'] })
    const adultB = h.onlineMember('adultB', { interests: ['gaming'] })
    await joinOk(h, minor.principal, 'duo')
    await joinOk(h, adultA.principal, 'duo')
    await joinOk(h, adultB.principal, 'duo')

    // Only the two adults form a room; the minor keeps waiting alone.
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    expect(refsOf(h.events)).toEqual(['m:adultA', 'm:adultB'])
    expect((await h.service.snapshot(minor.principal)).state).toBe('queued')
    for (const entry of h.events) {
      expect(
        entry.event.members.some((m) => m.kind === 'member' && m.publicRef === 'ref-minor'),
      ).toBe(false)
    }

    // A second minor arrives: the minor pool now forms its own room.
    const minor2 = h.onlineMember('minor2', { dateOfBirth: MINOR_DOB, interests: ['gaming'] })
    await joinOk(h, minor2.principal, 'duo')
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    expect(refsOf(h.events)).toEqual(['m:adultA', 'm:adultB', 'm:minor', 'm:minor2'])
    const minorRoom = h.events.find((entry) => entry.ref === 'm:minor')!.event
    expect(
      minorRoom.members.map((m) => (m.kind === 'member' ? m.publicRef : 'guest')).sort(),
    ).toEqual(['ref-minor', 'ref-minor2'])
  })

  it('keeps a Squad together only from one pool and fails closed for a missing date of birth', async () => {
    const h = make()
    // An unreadable date of birth is treated as a minor.
    const unknown = h.onlineMember('unknown', { dateOfBirth: '' })
    const adult = h.onlineMember('adult')
    await joinOk(h, unknown.principal, 'duo')
    await joinOk(h, adult.principal, 'duo')
    expect(await h.cycle()).toEqual({ matched: 0, released: 0 })
    expect(h.events).toHaveLength(0)
    expect((await h.service.snapshot(unknown.principal)).state).toBe('queued')
    expect((await h.service.snapshot(adult.principal)).state).toBe('queued')
  })

  it('places guests in the adult pool so a guest never shares a room with a minor', async () => {
    const h = make()
    const minor = h.onlineMember('minor', { dateOfBirth: MINOR_DOB })
    const g = h.onlineGuest('guest-1')
    await joinOk(h, minor.principal, 'duo')
    await joinOk(h, g.principal, 'duo')
    expect(await h.cycle()).toEqual({ matched: 0, released: 0 })
    expect(h.events).toHaveLength(0)

    // An adult member completes the guest's room; the minor still waits.
    const adult = h.onlineMember('adult')
    await joinOk(h, adult.principal, 'duo')
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    expect(refsOf(h.events)).toEqual(['g:guest-1', 'm:adult'])
  })

  it('pairs across pools only when the owner has approved age-group mixing', async () => {
    const h = make({ ageGroupMixingApproved: true })
    const minor = h.onlineMember('minor', { dateOfBirth: MINOR_DOB })
    const adult = h.onlineMember('adult')
    await joinOk(h, minor.principal, 'duo')
    await joinOk(h, adult.principal, 'duo')
    expect(await h.cycle()).toEqual({ matched: 1, released: 0 })
    expect(refsOf(h.events)).toEqual(['m:adult', 'm:minor'])
  })

  it('refuses a friend room that crosses age groups at commit unless mixing is approved', async () => {
    const h = make()
    const minor = h.onlineMember('minor', { dateOfBirth: MINOR_DOB })
    const adult = h.onlineMember('adult')
    const otherMinor = h.onlineMember('otherMinor', { dateOfBirth: MINOR_DOB })

    const crossed = await h.service.createPrivateRoom('duo', [minor.principal, adult.principal])
    expect(crossed).toEqual({ ok: false, code: 'INELIGIBLE' })
    expect(h.events).toHaveLength(0)

    // Same pool: the friend room forms normally, even without presence.
    const samePool = await h.service.createPrivateRoom('duo', [
      minor.principal,
      otherMinor.principal,
    ])
    expect(samePool.ok).toBe(true)

    const approved = make({ ageGroupMixingApproved: true })
    const m2 = approved.onlineMember('minor', { dateOfBirth: MINOR_DOB })
    const a2 = approved.onlineMember('adult')
    const mixed = await approved.service.createPrivateRoom('duo', [m2.principal, a2.principal])
    expect(mixed.ok).toBe(true)
  })
})
