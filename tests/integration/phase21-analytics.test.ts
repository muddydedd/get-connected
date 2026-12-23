/**
 * Phase 21 acceptance suite: live statistics and analytics (P21.02-P21.05).
 *
 * Part A drives the built analytics tracker, metrics repository and analytics
 * service directly against a throw-away PostgreSQL database with a controlled
 * clock, so day boundaries, rolling windows, retention weeks, rollups and
 * small-group suppression can be checked against hand-computed values:
 *  - an accepted Squad message counts once for a four-member fan-out, a
 *    retry of the same message id is ignored by the durable unique key;
 *  - two tabs / reconnects of one member count once per Dhaka hour and day;
 *  - the rolling 1 s / 60 s rates decay to zero by clock alone;
 *  - 23:59 Dhaka (17:59 UTC) and 00:00 Dhaka (18:00 UTC) are different
 *    reporting days;
 *  - several active penalties on one member count once as a sanctioned user
 *    while every issued penalty is still counted;
 *  - retention cohorts and the 7/30-day windows follow the documented math;
 *  - one settled game counts once; aborted games never count;
 *  - rollups are absolute and idempotent, pruning respects the 90-day window;
 *  - groups smaller than 5 members are folded into a suppressed `Other`;
 *  - a missing tracker degrades the overview honestly (null, not zero).
 *
 * Part B starts the built API server on another isolated database and checks
 * the owner-only endpoints: anonymous, member and forged cookies are refused;
 * the owner reads real figures produced by real events (sign-ups, feedback and
 * a member socket presence); payloads validate against the contracts; bad
 * ranges return 400 with the documented copy and a > 92-day range is rejected.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { io as ioClient, type Socket } from 'socket.io-client'
import {
  createPrismaClient,
  metricsRepository,
  totpCode,
  type PrismaClient,
} from '@getconnected/db'
import {
  adminAnalyticsSchema,
  adminOverviewSchema,
  addDays,
  dhakaDayLabel,
  dhakaHour,
  dhakaWeekStart,
  parseServerEnv,
  registerResponseSchema,
  type AdminAnalytics,
  type AdminOverview,
  type AnalyticsQuery,
} from '@getconnected/contracts'
import { provisionOwnerFixture } from './helpers/owner.js'
import { createIsolatedDatabase, repoRoot, type IsolatedDatabase } from './helpers/test-db.js'
import { withVerificationTicket } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

const WEB_ORIGIN = 'http://localhost:8080'
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

type Body = Record<string, unknown>
const rec = (value: unknown): Body =>
  value !== null && typeof value === 'object' ? (value as Body) : {}

// ---------------------------------------------------------------------------
// Built analytics modules (apps/api/dist/analytics/*)
// ---------------------------------------------------------------------------

interface StubLogger {
  info(message: string, meta?: unknown): void
  warn(message: string, meta?: unknown): void
  error(message: string, meta?: unknown): void
  debug(message: string, meta?: unknown): void
}

interface TrackerLike {
  recordMessage(message: {
    channel: 'room_duo' | 'room_squad' | 'dm'
    subjectId: string
    messageId: string
  }): void
  recordWaitSample(sample: {
    roomType: 'duo' | 'squad'
    outcome: 'matched' | 'abandoned'
    waitMs: number
  }): void
  memberActive(userId: string, at?: Date): void
  rate(): { perSecond: number; perMinute: number }
  pendingCount(): number
  flush(): Promise<void>
}

interface LiveLike {
  set(key: string, value: string, ttlSeconds?: number): Promise<void>
  close(): Promise<void>
}

interface ServiceLike {
  overview(): Promise<AdminOverview>
  analytics(query: AnalyticsQuery): Promise<AdminAnalytics>
  refreshRollups(days: readonly string[]): Promise<Date>
}

interface ServiceOptionsLike {
  prisma: PrismaClient
  liveState: LiveLike
  logger: StubLogger
  now?: () => Date
  metrics?: { rate(): { perSecond: number; perMinute: number } }
}

interface AnalyticsDist {
  createMetricsTracker(options: {
    prisma: PrismaClient
    logger: StubLogger
    now?: () => Date
  }): TrackerLike
  createAnalyticsService(options: ServiceOptionsLike): ServiceLike
  MemoryLiveState: new () => LiveLike
}

let distModules: Promise<AnalyticsDist> | null = null

function loadAnalyticsDist(): Promise<AnalyticsDist> {
  distModules ??= Promise.all([
    import(pathToFileURL(resolve(repoRoot, 'apps/api/dist/analytics/tracker.js')).href),
    import(pathToFileURL(resolve(repoRoot, 'apps/api/dist/analytics/service.js')).href),
    import(pathToFileURL(resolve(repoRoot, 'apps/api/dist/live-state.js')).href),
  ]).then(([tracker, service, live]) => {
    const trackerModule = tracker as {
      createMetricsTracker: AnalyticsDist['createMetricsTracker']
    }
    const serviceModule = service as {
      createAnalyticsService: AnalyticsDist['createAnalyticsService']
    }
    const liveModule = live as { MemoryLiveState: AnalyticsDist['MemoryLiveState'] }
    return {
      createMetricsTracker: trackerModule.createMetricsTracker,
      createAnalyticsService: serviceModule.createAnalyticsService,
      MemoryLiveState: liveModule.MemoryLiveState,
    }
  })
  return distModules
}

// ===========================================================================
// Part A: tracker, repository and analytics service with a controlled clock
// ===========================================================================

const T0_MS = Date.parse('2026-12-21T12:00:00.000Z') // 18:00 Asia/Dhaka, 21 Dec 2026
const FINAL_MS = Date.parse('2026-12-21T12:30:00.000Z') // 18:30 Asia/Dhaka
const FINAL_ISO = '2026-12-21T12:30:00.000Z'
const TODAY_A = '2026-12-21'
const START_A = '2026-11-22' // 30-day preset window ending 21 Dec 2026
const RANGE_END_UTC = Date.parse('2026-12-21T18:00:00.000Z') // 00:00 Dhaka on 22 Dec

describe('analytics with a controlled clock (P21.02-P21.05)', () => {
  let database: IsolatedDatabase
  let prisma: PrismaClient
  let tracker: TrackerLike
  let live: LiveLike
  let service: ServiceLike
  let clock = T0_MS
  const warnings: Array<{ message: string; meta?: unknown }> = []
  const logger: StubLogger = {
    info: () => undefined,
    warn: (message, meta) => {
      warnings.push({ message, meta })
    },
    error: () => undefined,
    debug: () => undefined,
  }

  // Members: m1..m8 signed up on 21 Dec (today), r1..r4 on Monday 7 Dec.
  const m: Array<{ id: string; publicRef: string }> = []
  const r: Array<{ id: string; publicRef: string }> = []
  let report1 = ''
  let report2 = ''
  let report4 = ''
  let interest1Label = ''
  let hobby1Label = ''
  let uni1Short = ''

  const observedRates: Array<{ perSecond: number; perMinute: number }> = []
  const setClock = (ms: number) => {
    clock = ms
  }
  const atFinal = (iso = FINAL_ISO) => {
    clock = Date.parse(iso)
  }

  beforeAll(async () => {
    database = await createIsolatedDatabase()
    prisma = createPrismaClient({ connectionString: database.url, maxConnections: 8 })
    const migrate = database.migrate()
    if (migrate.status !== 0) throw new Error(`migrate deploy failed:\n${migrate.output}`)
    const seed = database.seedCli()
    if (seed.status !== 0) throw new Error(`seed failed:\n${seed.output}`)
    const dist = await loadAnalyticsDist()

    // ---- catalog rows used by the breakdowns
    const universities = await prisma.university.findMany({
      orderBy: { name: 'asc' },
      select: { id: true, shortName: true },
      take: 10,
    })
    const uni1 = universities[0]
    const uni2 = universities.find((row) => uni1 && row.shortName !== uni1.shortName)
    if (!uni1 || !uni2) throw new Error('catalog needs two universities with distinct short names')
    // Departments are created per university on demand; the seed only ships
    // the generic subject catalog, so the fixture creates its own rows.
    const dept1 = await prisma.department.create({
      data: {
        universityId: uni1.id,
        slug: 'phase21-cse',
        name: 'Computer Science and Engineering',
      },
      select: { id: true, name: true },
    })
    const dept2 = await prisma.department.create({
      data: {
        universityId: uni2.id,
        slug: 'phase21-eee',
        name: 'Electrical and Electronic Engineering',
      },
      select: { id: true, name: true },
    })
    const interestRows = await prisma.interest.findMany({
      orderBy: { label: 'asc' },
      select: { id: true, label: true },
      take: 20,
    })
    const distinctInterests: Array<{ id: string; label: string }> = []
    for (const row of interestRows) {
      if (!distinctInterests.some((picked) => picked.label === row.label)) {
        distinctInterests.push(row)
      }
    }
    const [interest1, interest2, interest3] = distinctInterests
    if (!interest1 || !interest2 || !interest3) throw new Error('catalog needs three interests')
    const hobby1 = await prisma.hobby.findFirstOrThrow({
      orderBy: { label: 'asc' },
      select: { id: true, label: true },
    })
    interest1Label = interest1.label
    hobby1Label = hobby1.label
    uni1Short = uni1.shortName

    // ---- members
    const makeMember = (
      tag: string,
      createdAt: string,
      extra: { universityId?: string; departmentId?: string } = {},
    ) =>
      prisma.user.create({
        data: {
          tag,
          nickname: `Member ${tag}`,
          nicknameLookup: `member ${tag}`.toLowerCase(),
          passwordHash: 'not-a-real-hash',
          gender: 'MALE',
          dateOfBirth: new Date('2003-01-01T00:00:00.000Z'),
          createdAt: new Date(createdAt),
          ...(extra.universityId ? { universityId: extra.universityId } : {}),
          ...(extra.departmentId ? { departmentId: extra.departmentId } : {}),
        },
        select: { id: true, publicRef: true },
      })
    for (let n = 1; n <= 8; n += 1) {
      m.push(
        await makeMember(`Q00${n}`, '2026-12-21T06:00:00.000Z', {
          universityId: n <= 5 ? uni1.id : uni2.id,
          departmentId: n <= 4 ? dept1.id : dept2.id,
        }),
      )
    }
    for (let n = 1; n <= 4; n += 1) {
      r.push(await makeMember(`R00${n}`, '2026-12-07T06:00:00.000Z'))
    }
    const m1 = m[0] as { id: string; publicRef: string }
    const m2 = m[1] as { id: string; publicRef: string }
    const m3 = m[2] as { id: string; publicRef: string }
    const m4 = m[3] as { id: string; publicRef: string }

    // Interests are multi-select. m1..m6 pick interest 1, m2..m4 pick interest 2,
    // m7 picks interest 3 only, m8 and the Dec 7 cohort pick nothing:
    // distinct members with any pick = 7.
    await prisma.userInterest.createMany({
      data: [
        ...[0, 1, 2, 3, 4, 5].map((index) => ({
          userId: (m[index] as { id: string }).id,
          interestId: interest1.id,
        })),
        ...[1, 2, 3].map((index) => ({
          userId: (m[index] as { id: string }).id,
          interestId: interest2.id,
        })),
        { userId: (m[6] as { id: string }).id, interestId: interest3.id },
      ],
    })
    // Hobbies: exactly 5 members (the threshold) pick the only hobby.
    await prisma.userHobby.createMany({
      data: [0, 1, 2, 3, 4].map((index) => ({
        userId: (m[index] as { id: string }).id,
        hobbyId: hobby1.id,
      })),
    })

    // ---- retention rows for the Monday 7 Dec cohort (today is 21 Dec)
    const r1 = r[0] as { id: string }
    const r2 = r[1] as { id: string }
    const r4 = r[3] as { id: string }
    await metricsRepository.recordMemberActivity(prisma, {
      userId: r1.id,
      at: new Date('2026-12-10T06:00:00.000Z'), // day 3: week 0
    })
    await metricsRepository.recordMemberActivity(prisma, {
      userId: r1.id,
      at: new Date('2026-12-15T06:00:00.000Z'), // day 8: week 1
    })
    await metricsRepository.recordMemberActivity(prisma, {
      userId: r2.id,
      at: new Date('2026-12-08T06:00:00.000Z'), // day 1: week 0 only
    })
    await metricsRepository.recordMemberActivity(prisma, {
      userId: r4.id,
      at: new Date('2026-12-07T06:00:00.000Z'), // signup day itself: no retention week
    })

    // ---- reports, penalties, feedback and games (source tables)
    const reportBase = {
      targetType: 'MEMBER' as const,
      description: 'Phase 21 fixture description',
    }
    const createdReport1 = await prisma.report.create({
      data: {
        ...reportBase,
        targetUserId: m1.id,
        targetRef: m1.publicRef,
        category: 'HARASSMENT',
        status: 'PENDING',
        createdAt: new Date('2026-12-21T07:00:00.000Z'),
      },
      select: { publicRef: true },
    })
    const createdReport2 = await prisma.report.create({
      data: {
        ...reportBase,
        targetUserId: m2.id,
        targetRef: m2.publicRef,
        category: 'SPAM',
        status: 'UNDER_REVIEW',
        createdAt: new Date('2026-12-21T08:00:00.000Z'),
        reviewedAt: new Date('2026-12-21T08:30:00.000Z'),
      },
      select: { publicRef: true },
    })
    await prisma.report.create({
      data: {
        ...reportBase,
        targetUserId: m3.id,
        targetRef: m3.publicRef,
        category: 'SPAM',
        status: 'RESOLVED',
        createdAt: new Date('2026-12-15T07:00:00.000Z'),
        reviewedAt: new Date('2026-12-15T08:00:00.000Z'),
        resolvedAt: new Date('2026-12-15T09:00:00.000Z'),
      },
    })
    const createdReport4 = await prisma.report.create({
      data: {
        ...reportBase,
        targetUserId: m4.id,
        targetRef: m4.publicRef,
        category: 'OTHER',
        status: 'DISMISSED',
        createdAt: new Date('2026-12-16T07:00:00.000Z'),
        reviewedAt: new Date('2026-12-16T08:00:00.000Z'),
        resolvedAt: new Date('2026-12-16T09:00:00.000Z'),
      },
      select: { publicRef: true },
    })
    report1 = createdReport1.publicRef
    report2 = createdReport2.publicRef
    report4 = createdReport4.publicRef

    // Penalties: two concurrent active sanctions for m1 (one still running,
    // one expired) plus a second, already expired one for the same member; a
    // permanent guest ban is active too; a lifted penalty is history only.
    await prisma.penalty.createMany({
      data: [
        {
          userId: m1.id,
          source: 'OWNER',
          ruleCode: 'OWNER_BAN_TIMED',
          reason: 'Phase 21 timed sanction',
          startsAt: new Date('2026-12-21T06:30:00.000Z'),
          expiresAt: new Date('2026-12-22T06:30:00.000Z'),
          createdAt: new Date('2026-12-21T06:30:00.000Z'),
        },
        {
          userId: m1.id,
          source: 'OWNER',
          ruleCode: 'OWNER_BAN_TIMED',
          reason: 'Phase 21 second sanction on the same member',
          startsAt: new Date('2026-12-21T09:00:00.000Z'),
          expiresAt: new Date('2026-12-21T10:00:00.000Z'),
          createdAt: new Date('2026-12-21T09:00:00.000Z'),
        },
        {
          guestRef: 'guest-ref-phase21',
          source: 'OWNER',
          ruleCode: 'OWNER_BAN_PERMANENT',
          reason: 'Phase 21 permanent guest ban',
          startsAt: new Date('2026-12-20T10:00:00.000Z'),
          expiresAt: new Date('2099-01-01T00:00:00.000Z'),
          createdAt: new Date('2026-12-20T10:00:00.000Z'),
        },
        {
          userId: m2.id,
          source: 'OWNER',
          ruleCode: 'OWNER_BAN_TIMED',
          reason: 'Phase 21 lifted sanction',
          startsAt: new Date('2026-12-16T06:00:00.000Z'),
          expiresAt: new Date('2026-12-16T08:00:00.000Z'),
          liftedAt: new Date('2026-12-16T07:00:00.000Z'),
          createdAt: new Date('2026-12-16T06:00:00.000Z'),
        },
      ],
    })

    await prisma.feedback.createMany({
      data: [
        {
          rating: 5,
          category: 'MATCHMAKING',
          body: 'Phase 21 feedback one',
          status: 'NEW',
          createdAt: new Date('2026-12-21T07:30:00.000Z'),
        },
        {
          rating: 3,
          category: 'GAMES',
          body: 'Phase 21 feedback two',
          status: 'REVIEWED',
          createdAt: new Date('2026-12-21T08:30:00.000Z'),
        },
        {
          category: 'MATCHMAKING',
          body: 'Phase 21 feedback three',
          status: 'ARCHIVED',
          createdAt: new Date('2026-12-14T08:00:00.000Z'),
          archivedAt: new Date('2026-12-15T08:00:00.000Z'),
        },
      ],
    })

    // One settled Chess game today (2 members), one settled four-seat Ludo
    // game on 15 Dec (two members and two guest seats), one aborted game with
    // no settlement rows.
    await prisma.gameResult.create({
      data: {
        gameType: 'CHESS',
        gameKey: 'phase21-chess-today',
        playerCount: 2,
        status: 'COMPLETED',
        startedAt: new Date('2026-12-21T12:00:00.000Z'),
        endedAt: new Date('2026-12-21T12:09:00.000Z'),
        settledAt: new Date('2026-12-21T12:10:00.000Z'),
        participants: {
          create: [
            { userId: m1.id, seat: 0, outcome: 'WIN', rank: 1 },
            { userId: m2.id, seat: 1, outcome: 'LOSS', rank: 2 },
          ],
        },
        matchHistory: {
          create: [
            {
              userId: m1.id,
              gameType: 'CHESS',
              outcome: 'WIN',
              playerCount: 2,
              playedAt: new Date('2026-12-21T12:10:00.000Z'),
            },
            {
              userId: m2.id,
              gameType: 'CHESS',
              outcome: 'LOSS',
              playerCount: 2,
              playedAt: new Date('2026-12-21T12:10:00.000Z'),
            },
          ],
        },
      },
    })
    await prisma.gameResult.create({
      data: {
        gameType: 'LUDO',
        gameKey: 'phase21-ludo-earlier',
        playerCount: 4,
        status: 'COMPLETED',
        endedAt: new Date('2026-12-15T12:00:00.000Z'),
        settledAt: new Date('2026-12-15T12:00:00.000Z'),
        participants: {
          create: [
            { userId: m3.id, seat: 0, outcome: 'WIN', rank: 1 },
            { userId: m4.id, seat: 1, outcome: 'LOSS', rank: 2 },
            { userId: null, seat: 2, outcome: 'LOSS', rank: 3 },
            { userId: null, seat: 3, outcome: 'LOSS', rank: 4 },
          ],
        },
        matchHistory: {
          create: [
            {
              userId: m3.id,
              gameType: 'LUDO',
              outcome: 'WIN',
              playerCount: 4,
              playedAt: new Date('2026-12-15T12:00:00.000Z'),
            },
            {
              userId: m4.id,
              gameType: 'LUDO',
              outcome: 'LOSS',
              playerCount: 4,
              playedAt: new Date('2026-12-15T12:00:00.000Z'),
            },
          ],
        },
      },
    })
    await prisma.gameResult.create({
      data: {
        gameType: 'CHESS',
        gameKey: 'phase21-chess-aborted',
        playerCount: 2,
        status: 'ABORTED',
        endedAt: new Date('2026-12-21T11:00:00.000Z'),
        settledAt: new Date('2026-12-21T11:00:00.000Z'),
      },
    })

    // Friendships (stored once, shown on both profiles).
    const pair = [m1.id, m2.id].sort()
    const pair2 = [m3.id, m4.id].sort()
    await prisma.friendship.createMany({
      data: [
        {
          userOneId: pair[0] as string,
          userTwoId: pair[1] as string,
          pairKey: `${pair[0]}:${pair[1]}`,
        },
        {
          userOneId: pair2[0] as string,
          userTwoId: pair2[1] as string,
          pairKey: `${pair2[0]}:${pair2[1]}`,
        },
      ],
    })

    // ---- live state for the overview (all timestamps relative to FINAL_MS)
    live = new dist.MemoryLiveState()
    const lease = (
      connectionId: string,
      principalRef: string,
      kind: 'member' | 'guest',
      ttlMs: number,
    ) =>
      live.set(
        `gc:presence:${connectionId}`,
        JSON.stringify({ principalRef, kind, expiresAt: FINAL_MS + ttlMs }),
      )
    await lease('c1', `member:${m1.id}`, 'member', 60_000)
    await lease('c2', `member:${m1.id}`, 'member', 60_000) // second tab of the same member
    await lease('c3', `member:${m2.id}`, 'member', 60_000)
    await lease('c4', 'guest:g1', 'guest', 60_000)
    await lease('c5', 'guest:g2', 'guest', 60_000)
    await lease('c6', 'guest:g2', 'guest', 60_000) // second tab of the same guest
    await lease('c7', `member:${m3.id}`, 'member', -1) // expired: ignored

    const room = (roomId: string, roomType: 'duo' | 'squad', members: string[], ttlMs: number) =>
      live.set(
        `gc:room:${roomId}`,
        JSON.stringify({ roomType, members, expiresAt: FINAL_MS + ttlMs }),
      )
    await room('room-a', 'duo', ['member:m1', 'guest:g1'], 120_000)
    await room('room-b', 'squad', ['member:m1', 'member:m2', 'guest:g1', 'guest:g2'], 120_000)
    await room('room-empty', 'duo', [], 120_000) // no members: not an active room
    await room('room-old', 'squad', ['member:m1', 'member:m2'], -5) // expired
    await live.set('gc:room:room-a:members', JSON.stringify({ m1: 1 })) // sub-key, not a room
    await live.set('gc:room:room-b:chat', JSON.stringify({ nextSeq: 3, messages: [] }))

    const entry = (principalRef: string, body: Record<string, unknown>) =>
      live.set(`gc:queue:entry:${encodeURIComponent(principalRef)}`, JSON.stringify(body))
    await entry('member:q1', {
      principalRef: 'member:q1',
      roomType: 'duo',
      state: 'queued',
      joinedAt: FINAL_MS - 6000,
      expiresAt: FINAL_MS + 60_000,
    })
    await entry('member:q2', {
      principalRef: 'member:q2',
      roomType: 'duo',
      state: 'queued',
      joinedAt: FINAL_MS - 4000,
      expiresAt: FINAL_MS + 60_000,
    })
    await entry('member:q3', {
      principalRef: 'member:q3',
      roomType: 'duo',
      state: 'queued',
      joinedAt: FINAL_MS - 2000,
      expiresAt: FINAL_MS + 60_000,
    })
    await entry('member:q4', {
      principalRef: 'member:q4',
      roomType: 'squad',
      state: 'queued',
      joinedAt: FINAL_MS - 1000,
      expiresAt: FINAL_MS + 60_000,
    })
    await entry('member:reserved', {
      principalRef: 'member:reserved',
      roomType: 'duo',
      state: 'reserved',
      joinedAt: FINAL_MS - 30_000,
      expiresAt: FINAL_MS + 60_000,
    })
    await entry('member:gone', {
      principalRef: 'member:gone',
      roomType: 'duo',
      state: 'queued',
      joinedAt: FINAL_MS - 30_000,
      expiresAt: FINAL_MS - 1,
    })

    const game = (roomId: string, body: Record<string, unknown>) =>
      live.set(`gc:game:${encodeURIComponent(`room:${roomId}`)}`, JSON.stringify(body))
    await game('room-a', {
      phase: 'active',
      gameId: 'game-1',
      gameType: 'CHESS',
      expiresAt: FINAL_MS + 60_000,
    })
    await game('room-b', {
      phase: 'active',
      gameId: 'game-2',
      gameType: 'LUDO',
      expiresAt: FINAL_MS + 60_000,
    })
    await game('room-c', { phase: 'waiting', gameId: 'game-3' }) // not active
    await game('room-d', { phase: 'active', gameId: '', gameType: 'CHESS' }) // no game id
    await game('room-e', {
      phase: 'active',
      gameId: 'game-5',
      gameType: 'CHESS',
      expiresAt: FINAL_MS - 1,
    }) // expired

    // ---- the tracker timeline (controlled clock)
    tracker = dist.createMetricsTracker({ prisma, logger, now: () => new Date(clock) })

    // 15 Dec, 10:00 Dhaka: one earlier matched Duo wait (range figures only).
    setClock(Date.parse('2026-12-15T04:00:00.000Z'))
    tracker.recordWaitSample({ roomType: 'duo', outcome: 'matched', waitMs: 1000 })
    await tracker.flush()

    // 21 Dec, 18:00:00 Dhaka. Accepted messages: two Duo, ONE Squad message
    // for a four-member fan-out, and one DM half a second later.
    setClock(T0_MS)
    tracker.recordMessage({ channel: 'room_duo', subjectId: 'room-duo-1', messageId: 'm-1' })
    tracker.recordMessage({ channel: 'room_duo', subjectId: 'room-duo-1', messageId: 'm-2' })
    tracker.recordMessage({ channel: 'room_squad', subjectId: 'room-squad-1', messageId: 'm-3' })
    setClock(T0_MS + 500)
    tracker.recordMessage({ channel: 'dm', subjectId: 'conv-1', messageId: 'm-4' })
    observedRates.push(tracker.rate())
    setClock(T0_MS + 1000) // the three messages at T0 leave the 1 s window
    observedRates.push(tracker.rate())
    setClock(T0_MS + 60_500) // the DM leaves the 60 s window too
    observedRates.push(tracker.rate())
    await tracker.flush()

    // A retry that reaches the repository a second time is ignored by the
    // durable unique key (channel, subject, message id).
    const replay = await metricsRepository.recordMetricMessage(prisma, {
      channel: 'room_squad',
      subjectId: 'room-squad-1',
      messageId: 'm-3',
      at: new Date(T0_MS),
    })
    expect(replay).toBe(false)

    // Wait samples for today: four matched (Duo 3 s, Duo 5 s, Squad 4 s,
    // Squad 9 s) and one abandoned Duo queue.
    setClock(T0_MS + 120_000)
    tracker.recordWaitSample({ roomType: 'duo', outcome: 'matched', waitMs: 3000 })
    tracker.recordWaitSample({ roomType: 'duo', outcome: 'matched', waitMs: 5000 })
    tracker.recordWaitSample({ roomType: 'squad', outcome: 'matched', waitMs: 4000 })
    tracker.recordWaitSample({ roomType: 'duo', outcome: 'abandoned', waitMs: 2000 })
    tracker.recordWaitSample({ roomType: 'squad', outcome: 'matched', waitMs: 9000 })

    // Presence activity. 18:30 Dhaka: two tabs and a reconnect of m1 in the
    // same hour, plus m2 once.
    setClock(Date.parse('2026-12-21T12:30:00.000Z'))
    tracker.memberActive(m1.id)
    tracker.memberActive(m1.id)
    tracker.memberActive(m1.id, new Date('2026-12-21T12:31:00.000Z'))
    tracker.memberActive(m2.id)
    // 19:00 Dhaka: m1 again, a new hour of the same day.
    setClock(Date.parse('2026-12-21T13:00:00.000Z'))
    tracker.memberActive(m1.id)
    // 23:59 Dhaka on 21 Dec is 17:59 UTC.
    setClock(Date.parse('2026-12-21T17:59:00.000Z'))
    tracker.memberActive(m3.id)
    // 00:00 Dhaka on 22 Dec is 18:00 UTC: a new reporting day. m3 again plus
    // m4 with two tabs.
    setClock(RANGE_END_UTC)
    tracker.memberActive(m3.id)
    tracker.memberActive(m4.id)
    tracker.memberActive(m4.id, new Date('2026-12-21T18:01:00.000Z'))
    await tracker.flush()

    service = dist.createAnalyticsService({
      prisma,
      liveState: live,
      logger,
      now: () => new Date(clock),
      metrics: { rate: () => tracker.rate() },
    })
    atFinal()
  }, 240_000)

  afterAll(async () => {
    if (live) await live.close().catch(() => undefined)
    if (prisma) await prisma.$disconnect().catch(() => undefined)
    if (database) await database.drop().catch(() => undefined)
  })

  it('decays the rolling message rate by clock alone and persists each accepted message once', async () => {
    expect(observedRates).toEqual([
      { perSecond: 4, perMinute: 4 }, // half a second after the burst
      { perSecond: 1, perMinute: 4 }, // one second after the first three: only the DM remains in 1 s
      { perSecond: 0, perMinute: 0 }, // 60 s after the DM: both windows are empty
    ])

    const stored = await prisma.metricMessage.findMany({ orderBy: { messageId: 'asc' } })
    expect(stored).toHaveLength(4)
    expect(
      stored.map((row) => ({
        messageId: row.messageId,
        channel: row.channel,
        day: row.day.toISOString().slice(0, 10),
        hour: row.hour,
        acceptedAt: row.acceptedAt.toISOString(),
      })),
    ).toEqual([
      {
        messageId: 'm-1',
        channel: 'room_duo',
        day: TODAY_A,
        hour: 18,
        acceptedAt: '2026-12-21T12:00:00.000Z',
      },
      {
        messageId: 'm-2',
        channel: 'room_duo',
        day: TODAY_A,
        hour: 18,
        acceptedAt: '2026-12-21T12:00:00.000Z',
      },
      {
        messageId: 'm-3',
        channel: 'room_squad',
        day: TODAY_A,
        hour: 18,
        acceptedAt: '2026-12-21T12:00:00.000Z',
      },
      {
        messageId: 'm-4',
        channel: 'dm',
        day: TODAY_A,
        hour: 18,
        acceptedAt: '2026-12-21T12:00:00.500Z',
      },
    ])
    // The Squad message was accepted once for four recipients: one row, not four.
    expect(await prisma.metricMessage.count({ where: { channel: 'room_squad' } })).toBe(1)
    // No message body or member reference is part of a metrics row.
    const columns = await prisma.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'metric_messages' ORDER BY ordinal_position",
    )
    expect(columns.map((column) => column.column_name)).toEqual([
      'id',
      'channel',
      'subject_id',
      'message_id',
      'day',
      'hour',
      'accepted_at',
    ])
    expect(warnings).toEqual([])
  })

  it('counts member activity once per Dhaka hour and day and crosses the day at 18:00 UTC', async () => {
    const days = await prisma.memberActivityDay.groupBy({
      by: ['day'],
      _count: { _all: true },
      orderBy: { day: 'asc' },
    })
    expect(
      days.map((row) => ({ day: row.day.toISOString().slice(0, 10), members: row._count._all })),
    ).toEqual([
      { day: '2026-12-07', members: 1 },
      { day: '2026-12-08', members: 1 },
      { day: '2026-12-10', members: 1 },
      { day: '2026-12-15', members: 1 },
      { day: TODAY_A, members: 3 }, // m1 (twice-tabbed), m2 and m3 at 23:59
      { day: '2026-12-22', members: 2 }, // m3 again and m4 (two tabs): the next Dhaka day
    ])

    const todayRows = await prisma.memberActivityHour.findMany({
      where: { day: new Date(`${TODAY_A}T00:00:00.000Z`) },
      orderBy: [{ hour: 'asc' }, { userId: 'asc' }],
    })
    const counts = new Map<number, number>()
    for (const row of todayRows) counts.set(row.hour, (counts.get(row.hour) ?? 0) + 1)
    expect(Object.fromEntries([...counts.entries()].sort((a, b) => a[0] - b[0]))).toEqual({
      18: 2,
      19: 1,
      23: 1,
    })
    const nextDay = await prisma.memberActivityHour.findMany({
      where: { day: new Date('2026-12-22T00:00:00.000Z') },
    })
    expect(nextDay.map((row) => row.hour)).toEqual([0, 0])
  })

  it('builds the owner live overview from the live state, source tables and tracker (P21.02)', async () => {
    atFinal()
    const overview = adminOverviewSchema.strict().parse(await service.overview())
    expect(overview.generatedAt).toBe(FINAL_ISO)
    expect(overview.day).toBe(TODAY_A)
    expect(overview.timezone).toBe('Asia/Dhaka')
    expect(overview.status).toBe('live')

    expect(overview.live).toMatchObject({
      activeUsers: 3, // m1, m2, m3 today; m4 only on the next Dhaka day
      onlineMembers: 2, // m1 (two tabs) and m2; the expired lease is ignored
      onlineGuests: 2, // g1 and g2 (two tabs); guests count as distinct anonymous sessions
      totalAccounts: 12,
      activeRooms: { duo: 1, squad: 1, total: 2 },
      waiting: { total: 4, duo: 3, squad: 1, averageWaitMs: 3250, oldestWaitMs: 6000 },
      messages: { perSecond: 0, perMinute: 0, today: 4 },
      reports: { receivedToday: 2, pending: 1, inReview: 1, open: 2, total: 4 },
      penalties: { active: 2, uniqueSanctioned: 2, permanentBans: 1, issuedToday: 2 },
      games: { inProgress: 2, settledToday: 1 },
      feedback: { total: 3, new: 1, today: 2 },
      matchmaking: {
        matchedToday: 4,
        abandonedToday: 1,
        completionRatePct: 80,
        averageWaitMs: 5250, // (3000 + 5000 + 4000 + 9000) / 4; the abandoned queue is not a wait
        p50WaitMs: 4500,
        p95WaitMs: 8400,
      },
    })
    expect(
      Object.fromEntries(
        overview.live.messages.byChannel.map((row) => [row.channel, row.messages]),
      ),
    ).toEqual({
      room_duo: 2,
      room_squad: 1,
      dm: 1,
    })

    expect(overview.activeUsersByHour).toHaveLength(24)
    expect(overview.activeUsersByHour[18]).toBe(2)
    expect(overview.activeUsersByHour[19]).toBe(1)
    expect(overview.activeUsersByHour[23]).toBe(1)
    expect(
      overview.activeUsersByHour.filter((value, hour) => ![18, 19, 23].includes(hour)),
    ).toEqual(new Array<number>(21).fill(0))

    // Latest reports: newest first, capped at three, aggregate fields only.
    expect(overview.latestReports.map((row) => row.publicRef)).toEqual([report2, report1, report4])
    const serialized = JSON.stringify(overview)
    // No credential material, message body or profile secret rides along.
    expect(serialized).not.toContain('not-a-real-hash')
    expect(serialized).not.toContain('passwordHash')
    expect(serialized).not.toContain('Phase 21 feedback')

    expect(overview.sources).toHaveLength(8)
    expect(
      overview.sources.every((source) => source.status === 'ok' && source.updatedAt === FINAL_ISO),
    ).toBe(true)
    expect(overview.sources.map((source) => source.key).sort()).toEqual([
      'activity',
      'feedback',
      'games',
      'live',
      'matchmaking',
      'messages',
      'penalties',
      'reports',
    ])
  })

  it('reports the live message rate as unavailable (null, not zero) when the tracker is absent', async () => {
    atFinal()
    const dist = await loadAnalyticsDist()
    const degraded = dist.createAnalyticsService({
      prisma,
      liveState: live,
      logger,
      now: () => new Date(clock),
    })
    const overview = adminOverviewSchema.strict().parse(await degraded.overview())
    expect(overview.status).toBe('degraded')
    expect(overview.live.messages.perSecond).toBeNull()
    expect(overview.live.messages.perMinute).toBeNull()
    // Durable today count is still known and honest.
    expect(overview.live.messages.today).toBe(4)
    const messagesSource = overview.sources.find((source) => source.key === 'messages')
    expect(messagesSource).toEqual({
      key: 'messages',
      label: 'Accepted messages',
      status: 'unavailable',
      updatedAt: null,
    })
    expect(overview.sources.filter((source) => source.status === 'ok')).toHaveLength(7)
  })

  it('computes the 30-day analytics from the same events (P21.04/P21.05)', async () => {
    atFinal()
    const data = adminAnalyticsSchema.strict().parse(await service.analytics({ preset: '30d' }))
    expect(data.generatedAt).toBe(FINAL_ISO)
    expect(data.rollupsUpdatedAt).toBe(FINAL_ISO)
    expect(data.range).toEqual({
      preset: '30d',
      from: START_A,
      to: TODAY_A,
      days: 30,
      timezone: 'Asia/Dhaka',
    })

    // Headline: average of daily actives over 30 days = round(7 / 30) = 0;
    // 12 sign-ups in range; matched wait average over five matched samples;
    // 7-day retention = 2 of 4 eligible members of the 7 Dec cohort.
    expect(data.headline).toEqual({
      dailyActive: 0,
      newMembers: 12,
      avgWaitMs: 4400,
      sevenDayRetentionPct: 50,
    })
    expect(data.totals).toEqual({
      wau: 4, // distinct actives 15-21 Dec: r1, m1, m2, m3
      mau: 6, // distinct actives 22 Nov-21 Dec: r4, r2, r1, m1, m2, m3
      messages: 4,
      matches: 5,
      gamesSettled: 2,
      reports: 4,
      penalties: 4,
      feedback: 3,
    })

    expect(data.daily).toHaveLength(30)
    expect(data.daily[0]?.day).toBe(START_A)
    expect(data.daily[29]?.day).toBe(TODAY_A)
    const point = (day: string) => data.daily.find((row) => row.day === day)
    expect(point('2026-11-22')).toEqual({
      day: '2026-11-22',
      activeUsers: 0,
      newMembers: 0,
      messages: 0,
      matches: 0,
      gamesSettled: 0,
      reports: 0,
      penalties: 0,
      feedback: 0,
    })
    expect(point('2026-12-07')).toEqual({
      day: '2026-12-07',
      activeUsers: 1,
      newMembers: 4,
      messages: 0,
      matches: 0,
      gamesSettled: 0,
      reports: 0,
      penalties: 0,
      feedback: 0,
    })
    expect(point('2026-12-14')).toEqual({
      day: '2026-12-14',
      activeUsers: 0,
      newMembers: 0,
      messages: 0,
      matches: 0,
      gamesSettled: 0,
      reports: 0,
      penalties: 0,
      feedback: 1,
    })
    expect(point('2026-12-15')).toEqual({
      day: '2026-12-15',
      activeUsers: 1,
      newMembers: 0,
      messages: 0,
      matches: 1,
      gamesSettled: 1,
      reports: 1,
      penalties: 0,
      feedback: 0,
    })
    expect(point('2026-12-16')).toMatchObject({ reports: 1, penalties: 1 })
    expect(point('2026-12-20')).toMatchObject({ reports: 0, penalties: 1 })
    expect(point(TODAY_A)).toEqual({
      day: TODAY_A,
      activeUsers: 3,
      newMembers: 8,
      messages: 4,
      matches: 4,
      gamesSettled: 1,
      reports: 2,
      penalties: 2,
      feedback: 2,
    })

    // Trailing 7-day distinct actives for each day of the range.
    expect(data.weeklyActive).toHaveLength(30)
    const weekly = (day: string) => data.weeklyActive.find((row) => row.day === day)?.value
    expect(weekly('2026-12-06')).toBe(0)
    expect(weekly('2026-12-07')).toBe(1)
    expect(weekly('2026-12-08')).toBe(2)
    expect(weekly('2026-12-10')).toBe(3)
    expect(weekly('2026-12-14')).toBe(2)
    expect(weekly('2026-12-17')).toBe(1)
    expect(weekly(TODAY_A)).toBe(4)
    expect(data.weeklyActive.at(-1)?.value).toBe(data.totals.wau)

    // Peak hours: distinct (hour, member) rows in the range.
    expect(data.peakHours).toHaveLength(24)
    const peak = (hour: number) => data.peakHours.find((row) => row.hour === hour)
    expect(peak(0)).toEqual({ hour: 0, label: '12 AM', activeUsers: 0 })
    expect(peak(12)).toEqual({ hour: 12, label: '12 PM', activeUsers: 3 })
    expect(peak(18)).toEqual({ hour: 18, label: '6 PM', activeUsers: 2 })
    expect(peak(19)).toEqual({ hour: 19, label: '7 PM', activeUsers: 1 })
    expect(peak(23)).toEqual({ hour: 23, label: '11 PM', activeUsers: 1 })
    expect(data.peakHours.reduce((sum, row) => sum + row.activeUsers, 0)).toBe(7)

    // Games: one settled Chess game (2 seats) and one settled Ludo game (4 seats).
    expect(data.games).toEqual([
      { gameType: 'CHESS', settled: 1, players: 2, sharePct: 50 },
      { gameType: 'LUDO', settled: 1, players: 4, sharePct: 50 },
    ])

    expect(data.reports).toEqual({
      total: 4,
      pending: 1,
      inReview: 1,
      resolved: 1,
      dismissed: 1,
      byCategory: [
        { label: 'Spam', count: 2 },
        { label: 'Harassment', count: 1 },
        { label: 'Other', count: 1 },
      ],
    })
    expect(data.penalties).toEqual({
      issued: 4,
      activeNow: 2, // one running timed ban for m1 + the permanent guest ban
      uniqueSanctioned: 3, // m1 twice, the guest and m2: three distinct principals in range
      permanentBans: 1,
      lifted: 1,
      byKind: [
        { label: 'Timed penalty', count: 3 },
        { label: 'Permanent ban', count: 1 },
      ],
    })
    expect(data.feedback).toEqual({
      total: 3,
      new: 1,
      reviewed: 1,
      archived: 1,
      averageRating: 4,
      ratingsCount: 2,
      byCategory: [
        { label: 'Matchmaking', count: 2 },
        { label: 'Games', count: 1 },
      ],
    })

    // Reconciliation: two stored friendships = four profile connections; four
    // source participants = four history rows; two wins on both sides.
    expect(data.reconciliation).toEqual({
      friendships: 2,
      profileConnections: 4,
      expectedProfileConnections: 4,
      profileGamesPlayed: 4,
      sourceGamesPlayed: 4,
      profileWins: 2,
      sourceWins: 2,
      mismatches: 0,
      ok: true,
    })
    expect(data.sources).toHaveLength(8)
    expect(data.sources.every((source) => source.status === 'ok')).toBe(true)
  })

  it('separates match waits from the live queue and reports percentiles per room type', async () => {
    atFinal()
    const data = await service.analytics({ preset: '30d' })
    expect(data.matchmaking).toEqual({
      matched: 5,
      abandoned: 1,
      completionRatePct: 83.3,
      averageWaitMs: 4400,
      p50WaitMs: 4000,
      p95WaitMs: 8200,
      byRoomType: [
        {
          roomType: 'duo',
          matched: 3,
          abandoned: 1,
          completionRatePct: 75,
          averageWaitMs: 3000,
          p50WaitMs: 3000,
          p95WaitMs: 4800,
          sharePct: 60,
        },
        {
          roomType: 'squad',
          matched: 2,
          abandoned: 0,
          completionRatePct: 100,
          averageWaitMs: 6500,
          p50WaitMs: 6500,
          p95WaitMs: 8750,
          sharePct: 40,
        },
      ],
      // Live queue age at 18:30 Dhaka: 6 s, 4 s, 2 s and 1 s of waiting so far.
      liveWaiting: { total: 4, averageWaitMs: 3250, oldestWaitMs: 6000 },
    })
  })

  it('computes cohort retention with immature weeks left null and excluded from the base', async () => {
    atFinal()
    const data = await service.analytics({ preset: '30d' })
    expect(data.retention.sevenDayPct).toBe(50)
    expect(data.retention.thirtyDayPct).toBeNull() // no sign-up is 30 days old yet
    expect(data.retention.cohorts).toEqual([
      {
        cohort: '2026-12-21', // Monday of the week containing 21 Dec 2026
        size: 8,
        weeks: [0, 1, 2, 3, 4].map((week) => ({ week, retained: 0, pct: null })),
      },
      {
        cohort: '2026-12-07',
        size: 4,
        weeks: [
          { week: 0, retained: 2, pct: 50 }, // r1 on day 3, r2 on day 1
          { week: 1, retained: 1, pct: 25 }, // r1 on day 8; r4's signup-day activity does not count
          { week: 2, retained: 0, pct: null }, // window ends 28 Dec: immature
          { week: 3, retained: 0, pct: null },
          { week: 4, retained: 0, pct: null },
        ],
      },
    ])

    // The "today" preset only looks at sign-ups created today: 8 members, no
    // window has elapsed yet, so retention is unavailable rather than zero.
    const today = await service.analytics({ preset: 'today' })
    expect(today.range).toEqual({
      preset: 'today',
      from: TODAY_A,
      to: TODAY_A,
      days: 1,
      timezone: 'Asia/Dhaka',
    })
    expect(today.headline).toEqual({
      dailyActive: 3,
      newMembers: 8,
      avgWaitMs: 5250,
      sevenDayRetentionPct: null,
    })
    expect(today.retention.thirtyDayPct).toBeNull()
    expect(today.retention.cohorts).toEqual([
      {
        cohort: '2026-12-21',
        size: 8,
        weeks: [0, 1, 2, 3, 4].map((week) => ({ week, retained: 0, pct: null })),
      },
    ])
    expect(today.daily).toEqual([
      {
        day: TODAY_A,
        activeUsers: 3,
        newMembers: 8,
        messages: 4,
        matches: 4,
        gamesSettled: 1,
        reports: 2,
        penalties: 2,
        feedback: 2,
      },
    ])
    expect(today.totals).toEqual({
      wau: 4,
      mau: 6,
      messages: 4,
      matches: 4,
      gamesSettled: 1,
      reports: 2,
      penalties: 2,
      feedback: 2,
    })
  })

  it('folds tiny profile groups into a suppressed Other row and uses the right base', async () => {
    atFinal()
    const data = await service.analytics({ preset: '30d' })
    expect(data.smallGroupThreshold).toBe(5)

    // Interests are multi-select: the base is the 7 distinct members with at
    // least one pick. Interest 1 has 6 picks (published); 3 + 1 picks are
    // folded into a suppressed Other of 4.
    expect(data.interests).toEqual([
      { label: interest1Label, users: 6, pct: 85.7, suppressed: false },
      { label: 'Other', users: 4, pct: 57.1, suppressed: true },
    ])
    // A group of exactly 5 members meets the threshold and is published.
    expect(data.hobbies).toEqual([{ label: hobby1Label, users: 5, pct: 100, suppressed: false }])
    // Universities: 5 of the 8 members are in the first, 3 in the second.
    // The second is below the threshold and folds into Other (3 of 8).
    expect(data.universities).toEqual([
      { label: uni1Short, users: 5, pct: 62.5, suppressed: false },
      { label: 'Other', users: 3, pct: 37.5, suppressed: true },
    ])
    // Departments: 4 + 4 across the 8 members: no group reaches 5, so the
    // whole base is folded and nothing identifies a department.
    expect(data.departments).toEqual([{ label: 'Other', users: 8, pct: 100, suppressed: true }])
  })

  it('writes absolute, idempotent daily rollups that match the computed analytics', async () => {
    atFinal()
    const first = await service.analytics({ preset: '7d' })
    const second = await service.analytics({ preset: '7d' })
    expect(second.daily).toEqual(first.daily)
    expect(second.totals).toEqual(first.totals)

    const rollupsFor = async (day: string) =>
      prisma.metricDailyRollup.findMany({
        where: { day: new Date(`${day}T00:00:00.000Z`) },
        orderBy: [{ metric: 'asc' }, { dimension: 'asc' }],
      })
    const todayRollups = await rollupsFor(TODAY_A)
    expect(todayRollups.every((row) => row.updatedAt.toISOString() === FINAL_ISO)).toBe(true)

    const value = (rows: typeof todayRollups, metric: string, dimension: string) =>
      rows.find((row) => row.metric === metric && row.dimension === dimension)?.value
    expect(value(todayRollups, 'active_users', 'all')).toBe(3n)
    expect(value(todayRollups, 'new_members', 'all')).toBe(8n)
    expect(value(todayRollups, 'messages', 'all')).toBe(4n)
    expect(value(todayRollups, 'messages', 'room_duo')).toBe(2n)
    expect(value(todayRollups, 'messages', 'room_squad')).toBe(1n)
    expect(value(todayRollups, 'messages', 'dm')).toBe(1n)
    expect(value(todayRollups, 'matches', 'all')).toBe(4n)
    expect(value(todayRollups, 'matches', 'duo')).toBe(2n)
    expect(value(todayRollups, 'matches', 'squad')).toBe(2n)
    expect(value(todayRollups, 'games_settled', 'all')).toBe(1n)
    expect(value(todayRollups, 'games_settled', 'CHESS')).toBe(1n)
    expect(value(todayRollups, 'games_settled', 'LUDO')).toBe(0n)
    expect(value(todayRollups, 'reports_created', 'all')).toBe(2n)
    expect(value(todayRollups, 'penalties_issued', 'all')).toBe(2n)
    expect(value(todayRollups, 'feedback_created', 'all')).toBe(2n)
    expect(value(todayRollups, 'wait_matched_avg_ms', 'all')).toBe(5250n)
    expect(value(todayRollups, 'wait_matched_p50_ms', 'all')).toBe(4500n)
    expect(value(todayRollups, 'wait_matched_p95_ms', 'all')).toBe(8400n)

    // Re-running the same day is absolute: the same rows keep the same values.
    const stamp = await service.refreshRollups([TODAY_A, TODAY_A])
    expect(stamp.toISOString()).toBe(FINAL_ISO)
    const again = await rollupsFor(TODAY_A)
    expect(again.map((row) => [row.metric, row.dimension, row.value])).toEqual(
      todayRollups.map((row) => [row.metric, row.dimension, row.value]),
    )

    // The rollup table stores one row per (day, metric, dimension) and no
    // member-level keys.
    const columns = await prisma.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'metric_daily_rollups' ORDER BY ordinal_position",
    )
    expect(columns.map((column) => column.column_name)).toEqual([
      'day',
      'metric',
      'dimension',
      'value',
      'updated_at',
    ])
  })

  it('prunes raw metric events older than the 90-day window and keeps rollups', async () => {
    // Exactly 90 days before 21 Dec 2026 12:00:00.200 UTC: the three messages
    // at 12:00:00.000 fall outside the window, the DM at 12:00:00.500 stays.
    // The cutoff falls on Dhaka day 21 Dec, so the activity rows of 7, 8, 10
    // and 15 Dec are removed and 21-22 Dec stay.
    const first = await metricsRepository.pruneMetricEvents(prisma, {
      now: new Date('2027-03-21T12:00:00.200Z'),
    })
    expect(first).toEqual({ messages: 3, waitSamples: 1, activityDays: 4, activityHours: 4 })
    expect(await prisma.metricMessage.findMany({ select: { messageId: true } })).toEqual([
      { messageId: 'm-4' },
    ])
    expect(await prisma.matchWaitSample.count()).toBe(5) // the five samples of 21 Dec
    expect(
      await prisma.memberActivityDay.groupBy({
        by: ['day'],
        _count: { _all: true },
        orderBy: { day: 'asc' },
      }),
    ).toEqual([
      { day: new Date(`${TODAY_A}T00:00:00.000Z`), _count: { _all: 3 } },
      { day: new Date('2026-12-22T00:00:00.000Z'), _count: { _all: 2 } },
    ])
    expect(await prisma.memberActivityHour.count()).toBe(6)
    // Rollups are aggregates, not raw events: they are kept.
    expect(
      await prisma.metricDailyRollup.count({
        where: { day: new Date(`${TODAY_A}T00:00:00.000Z`) },
      }),
    ).toBeGreaterThan(0)

    // Four days later nothing of 21 Dec is left inside the 90-day window,
    // while the daily rollups still describe that day.
    const firstRollups = await prisma.metricDailyRollup.findMany({
      where: { day: new Date(`${TODAY_A}T00:00:00.000Z`) },
      orderBy: [{ metric: 'asc' }, { dimension: 'asc' }],
    })
    const second = await metricsRepository.pruneMetricEvents(prisma, {
      now: new Date('2027-03-22T18:00:00.000Z'),
    })
    expect(second).toEqual({ messages: 1, waitSamples: 5, activityDays: 5, activityHours: 6 })
    expect(await prisma.metricMessage.count()).toBe(0)
    expect(await prisma.matchWaitSample.count()).toBe(0)
    expect(await prisma.memberActivityDay.count()).toBe(0)
    expect(await prisma.memberActivityHour.count()).toBe(0)
    expect(
      await prisma.metricDailyRollup.findMany({
        where: { day: new Date(`${TODAY_A}T00:00:00.000Z`) },
        orderBy: [{ metric: 'asc' }, { dimension: 'asc' }],
      }),
    ).toEqual(firstRollups)
  })
})

// ===========================================================================
// Part B: owner-only HTTP endpoints on the real API server
// ===========================================================================

interface ApiResult<T = Body> {
  status: number
  text: string
  body: T
  cookies: string[]
}

interface MemberB {
  id: string
  publicRef: string
  handle: string
  password: string
  cookie: string
}

describe('owner statistics endpoints on the built API (P21.02/P21.03/P21.05)', () => {
  let database: IsolatedDatabase
  let prisma: PrismaClient
  let apiProcess: ChildProcess | undefined
  let baseUrl = ''
  let adminCookie = ''
  let owner: MemberB
  let bystander: MemberB
  let reporter: MemberB
  const sockets: Socket[] = []
  let nextIp = 40

  const freshIp = (): string => {
    nextIp += 1
    return `198.51.100.${nextIp}`
  }

  async function freePort(): Promise<number> {
    const probe = createServer()
    await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done))
    const { port } = probe.address() as AddressInfo
    await new Promise<void>((done) => probe.close(() => done()))
    return port
  }

  async function waitForHttp(url: string, timeoutMs = 20_000): Promise<Response> {
    const deadline = Date.now() + timeoutMs
    let lastError: unknown
    while (Date.now() < deadline) {
      try {
        return await fetch(url, { signal: AbortSignal.timeout(1500) })
      } catch (error) {
        lastError = error
        await sleep(150)
      }
    }
    throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`)
  }

  function stopChild(child: ChildProcess | undefined): Promise<void> {
    return new Promise((done) => {
      if (!child || child.exitCode !== null) return done()
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        done()
      }, 5000)
      child.once('exit', () => {
        clearTimeout(timer)
        done()
      })
      child.kill('SIGTERM')
    })
  }

  function cookiePair(cookies: string[], name: string): string | undefined {
    for (const raw of cookies) {
      const first = raw.split(';')[0] ?? ''
      if (first.startsWith(`${name}=`)) return first
    }
    return undefined
  }

  async function apiB<T = Body>(
    method: string,
    path: string,
    options: { cookie?: string; body?: unknown; ip?: string } = {},
  ): Promise<ApiResult<T>> {
    const headers: Record<string, string> = {}
    if (options.body !== undefined) headers['content-type'] = 'application/json'
    if (options.cookie) headers.cookie = options.cookie
    if (options.ip) headers['x-forwarded-for'] = options.ip
    if (method !== 'GET') {
      headers.origin = WEB_ORIGIN
      headers['x-gc-client'] = 'web'
    }
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    })
    const text = await response.text()
    let body: unknown
    try {
      body = text.length > 0 ? JSON.parse(text) : null
    } catch {
      body = null
    }
    return {
      status: response.status,
      text,
      body: body as T,
      cookies: response.headers.getSetCookie(),
    }
  }

  const unique = (): string => Math.random().toString(36).slice(2, 7).toUpperCase()

  async function createMemberB(nickname: string): Promise<MemberB> {
    const password = `MuddyPass1${unique()}`
    const registered = await apiB('POST', '/api/auth/register', {
      body: withVerificationTicket(
        {
          nickname,
          password,
          gender: 'MALE',
          dateOfBirth: '2003-08-14',
          universitySlug: 'north-south-university',
          major: { kind: 'catalog', slug: 'cse' },
          interests: ['gaming', 'music', 'anime'],
          hobbies: ['#Gardening'],
          recoveryAnswer: 'Biryani',
          acceptedTerms: true,
        },
        baseEnv.APP_SECRET,
      ),
    })
    expect(registered.status, registered.text).toBe(201)
    const parsed = registerResponseSchema.parse(registered.body)
    const login = await apiB('POST', '/api/auth/login', {
      body: { handle: parsed.account.handle, password, rememberMe: false },
    })
    expect(login.status, login.text).toBe(200)
    const sessionCookie = cookiePair(login.cookies, 'gc_session') ?? ''
    expect(sessionCookie).not.toBe('')
    const row = await prisma.user.findUniqueOrThrow({
      where: { publicRef: parsed.account.publicRef },
      select: { id: true },
    })
    return {
      id: row.id,
      publicRef: parsed.account.publicRef,
      handle: parsed.account.handle,
      password,
      cookie: sessionCookie,
    }
  }

  function connectSocketB(cookie: string): Promise<Socket> {
    return new Promise((resolveConnect, reject) => {
      const socket = ioClient(baseUrl, {
        path: '/socket.io',
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
        timeout: 4000,
        extraHeaders: { cookie },
      })
      const timer = setTimeout(() => {
        socket.close()
        reject(new Error('socket connect timeout'))
      }, 6000)
      socket.once('connect', () => {
        clearTimeout(timer)
        sockets.push(socket)
        resolveConnect(socket)
      })
      socket.once('connect_error', (error) => {
        clearTimeout(timer)
        socket.close()
        reject(new Error(`connect_error: ${error.message}`))
      })
    })
  }

  async function ownerOverview(): Promise<AdminOverview> {
    const result = await apiB('GET', '/api/admin/overview', { cookie: adminCookie })
    expect(result.status, result.text).toBe(200)
    return adminOverviewSchema.strict().parse(result.body)
  }

  async function ownerAnalytics(query: string): Promise<AdminAnalytics> {
    const result = await apiB('GET', `/api/admin/analytics${query}`, { cookie: adminCookie })
    expect(result.status, result.text).toBe(200)
    return adminAnalyticsSchema.strict().parse(result.body)
  }

  beforeAll(async () => {
    database = await createIsolatedDatabase()
    prisma = createPrismaClient({ connectionString: database.url, maxConnections: 8 })
    const migrate = database.migrate()
    if (migrate.status !== 0) throw new Error(`migrate deploy failed:\n${migrate.output}`)
    const seed = database.seedCli()
    if (seed.status !== 0) throw new Error(`seed failed:\n${seed.output}`)

    const apiPort = await freePort()
    apiProcess = spawn(process.execPath, ['dist/server.js'], {
      cwd: resolve(repoRoot, 'apps/api'),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        LOG_LEVEL: 'error',
        APP_SECRET: baseEnv.APP_SECRET,
        DATABASE_URL: database.url,
        REDIS_URL: '',
        API_PORT: String(apiPort),
        WEB_ORIGIN,
      },
      stdio: 'ignore',
    })
    baseUrl = `http://127.0.0.1:${apiPort}`
    const liveCheck = await waitForHttp(`${baseUrl}/api/health/live`)
    if (liveCheck.status !== 200) throw new Error(`API did not start (HTTP ${liveCheck.status})`)
  }, 240_000)

  afterAll(async () => {
    for (const socket of sockets) {
      try {
        socket.close()
      } catch {
        // already closed
      }
    }
    await stopChild(apiProcess)
    if (prisma) await prisma.$disconnect().catch(() => undefined)
    if (database) await database.drop().catch(() => undefined)
  })

  it('refuses live statistics to anonymous visitors, member sessions and forged cookies', async () => {
    // Four accounts: StatsOwner becomes the OWNER account (not a member account
    // in the statistics); the other three stay MEMBER accounts.
    owner = await createMemberB('StatsOwner')
    bystander = await createMemberB('StatsBystander')
    reporter = await createMemberB('StatsReporter')
    await createMemberB('StatsNewcomer')

    for (const path of [
      '/api/admin/overview',
      '/api/admin/analytics',
      '/api/admin/analytics?preset=7d',
    ]) {
      const anonymous = await apiB('GET', path)
      expect(anonymous.status, `anonymous ${path}`).toBe(401)
      expect(anonymous.text).not.toContain('onlineMembers')
      const viaMember = await apiB('GET', path, { cookie: bystander.cookie })
      expect(viaMember.status, `member ${path}`).toBe(401)
      expect(viaMember.text).not.toContain('activeUsers')
      const forged = await apiB('GET', path, {
        cookie: `gc_admin=${(bystander.cookie.split('=')[1] ?? '').trim()}`,
      })
      expect(forged.status, `forged gc_admin ${path}`).toBe(401)
    }

    // The owner slot is only reachable through the out-of-band CLI; once
    // enrolled, the owner signs in at the dedicated admin login.
    const enrolment = await provisionOwnerFixture({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      member: owner,
    })
    const login = await apiB('POST', '/api/admin/auth/login', {
      body: {
        handle: owner.handle,
        password: owner.password,
        code: totpCode(enrolment.secret, Date.now()),
      },
      ip: freshIp(),
    })
    expect(login.status, login.text).toBe(200)
    adminCookie = cookiePair(login.cookies, 'gc_admin') ?? ''
    expect(adminCookie).not.toBe('')

    // A member session cookie alone still grants nothing even after the owner exists.
    const stillDenied = await apiB('GET', '/api/admin/overview', { cookie: reporter.cookie })
    expect(stillDenied.status).toBe(401)

    const overview = await ownerOverview()
    // Three member accounts (the owner is an OWNER account and not a member
    // account in the statistics). Nothing has happened yet: live reads zero and
    // unavailable measures read null.
    const today = dhakaDayLabel(new Date())
    expect(overview.day).toBe(today)
    expect(overview.timezone).toBe('Asia/Dhaka')
    expect(overview.status).toBe('live')
    expect(overview.live.totalAccounts).toBe(3)
    expect(overview.live.activeUsers).toBe(0)
    expect(overview.live.onlineMembers).toBe(0)
    expect(overview.live.onlineGuests).toBe(0)
    expect(overview.live.activeRooms).toEqual({ duo: 0, squad: 0, total: 0 })
    expect(overview.live.waiting).toEqual({
      total: 0,
      duo: 0,
      squad: 0,
      averageWaitMs: null,
      oldestWaitMs: null,
    })
    expect(overview.live.messages).toMatchObject({ perSecond: 0, perMinute: 0, today: 0 })
    expect(overview.live.reports).toEqual({
      receivedToday: 0,
      pending: 0,
      inReview: 0,
      open: 0,
      total: 0,
    })
    expect(overview.live.penalties).toEqual({
      active: 0,
      uniqueSanctioned: 0,
      permanentBans: 0,
      issuedToday: 0,
    })
    expect(overview.live.games).toEqual({ inProgress: 0, settledToday: 0 })
    expect(overview.live.feedback).toEqual({ total: 0, new: 0, today: 0 })
    expect(overview.live.matchmaking).toEqual({
      matchedToday: 0,
      abandonedToday: 0,
      completionRatePct: null,
      averageWaitMs: null,
      p50WaitMs: null,
      p95WaitMs: null,
    })
    expect(overview.activeUsersByHour).toEqual(new Array<number>(24).fill(0))
    expect(overview.latestReports).toEqual([])
    expect(overview.sources.every((source) => source.status === 'ok')).toBe(true)
  })

  it('reads real events: feedback, rejected and replayed submissions, and a member presence', async () => {
    // A browser cookie for the anonymous feedback form.
    const probe = await apiB('GET', '/api/health/live')
    const browserCookie = cookiePair(probe.cookies, 'gc_browser') ?? ''
    expect(browserCookie).not.toBe('')

    const submissionId = `fb-${unique()}`
    const feedback = await apiB('POST', '/api/feedback', {
      cookie: browserCookie,
      body: {
        submissionId,
        nickname: 'Muddy',
        rating: 4,
        category: 'MATCHMAKING',
        body: 'I\u2019d love to see more suggested hobbies.',
      },
    })
    expect(feedback.status, feedback.text).toBe(201)

    // Replayed submission: acknowledged as a duplicate, still one row.
    const replay = await apiB('POST', '/api/feedback', {
      cookie: browserCookie,
      body: {
        submissionId,
        nickname: 'Muddy',
        rating: 4,
        category: 'MATCHMAKING',
        body: 'I\u2019d love to see more suggested hobbies.',
      },
    })
    expect(replay.status, replay.text).toBe(200)
    expect(rec(replay.body)['duplicate']).toBe(true)

    // Rejected submission (rating outside 1..5): nothing is stored.
    const rejected = await apiB('POST', '/api/feedback', {
      cookie: browserCookie,
      body: {
        submissionId: `fb-${unique()}`,
        nickname: 'Muddy',
        rating: 9,
        category: 'MATCHMAKING',
        body: 'This rating is out of range.',
      },
    })
    expect(rejected.status, rejected.text).toBe(400)

    expect(await prisma.feedback.count()).toBe(1)

    // Real member presence: connecting the reporter's socket marks the member
    // active in today's Dhaka hour through the real presence -> tracker path.
    await connectSocketB(reporter.cookie)
    const today = dhakaDayLabel(new Date())

    // The day row and the hour row are two background writes; wait until both
    // are visible so the check below is not a race against the second insert.
    let overview = await ownerOverview()
    const deadline = Date.now() + 10_000
    while (
      (overview.live.activeUsers < 1 ||
        (overview.activeUsersByHour[dhakaHour(new Date())] ?? 0) < 1) &&
      Date.now() < deadline
    ) {
      await sleep(200)
      overview = await ownerOverview()
    }
    expect(overview.live.activeUsers).toBe(1)
    expect(overview.live.onlineMembers).toBe(1)
    expect(overview.live.onlineGuests).toBe(0)
    const currentHour = dhakaHour(new Date())
    expect(overview.activeUsersByHour[currentHour]).toBe(1)
    expect(overview.live.feedback).toEqual({ total: 1, new: 1, today: 1 })
    expect(overview.live.messages.today).toBe(0)
    expect(overview.live.reports.total).toBe(0)
    expect(overview.activeUsersByHour.reduce((sum, value) => sum + value, 0)).toBe(1)

    // Analytics (today): the same real counts, validated against the schema.
    const analytics = await ownerAnalytics('?preset=today')
    expect(analytics.range).toEqual({
      preset: 'today',
      from: today,
      to: today,
      days: 1,
      timezone: 'Asia/Dhaka',
    })
    expect(analytics.headline.newMembers).toBe(3)
    expect(analytics.headline.dailyActive).toBe(1)
    expect(analytics.headline.avgWaitMs).toBeNull() // no finished queue yet: unavailable, not zero
    expect(analytics.headline.sevenDayRetentionPct).toBeNull()
    expect(analytics.daily).toEqual([
      {
        day: today,
        activeUsers: 1,
        newMembers: 3,
        messages: 0,
        matches: 0,
        gamesSettled: 0,
        reports: 0,
        penalties: 0,
        feedback: 1,
      },
    ])
    expect(analytics.totals).toEqual({
      wau: 1,
      mau: 1,
      messages: 0,
      matches: 0,
      gamesSettled: 0,
      reports: 0,
      penalties: 0,
      feedback: 1,
    })
    expect(analytics.feedback).toEqual({
      total: 1,
      new: 1,
      reviewed: 0,
      archived: 0,
      averageRating: 4,
      ratingsCount: 1,
      byCategory: [{ label: 'Matchmaking', count: 1 }],
    })
    expect(analytics.matchmaking).toMatchObject({
      matched: 0,
      abandoned: 0,
      completionRatePct: null,
      averageWaitMs: null,
      p50WaitMs: null,
      p95WaitMs: null,
      liveWaiting: { total: 0, averageWaitMs: null, oldestWaitMs: null },
    })
    expect(analytics.games).toEqual([])
    expect(analytics.reports.byCategory).toEqual([])
    expect(analytics.penalties.byKind).toEqual([])
    // Three members is below the small-group threshold: every named profile
    // group (university, interests, hobbies) is folded into a suppressed Other.
    expect(analytics.smallGroupThreshold).toBe(5)
    expect(analytics.interests).toEqual([{ label: 'Other', users: 3, pct: 100, suppressed: true }])
    expect(analytics.hobbies).toEqual([{ label: 'Other', users: 3, pct: 100, suppressed: true }])
    expect(analytics.universities).toEqual([
      { label: 'Other', users: 3, pct: 100, suppressed: true },
    ])
    expect(analytics.departments).toEqual([
      { label: 'Other', users: 3, pct: 100, suppressed: true },
    ])
    expect(analytics.peakHours).toHaveLength(24)
    expect(analytics.peakHours[currentHour]?.activeUsers).toBe(1)
    expect(analytics.retention.cohorts).toEqual([
      {
        cohort: dhakaWeekStart(today),
        size: 3,
        weeks: [0, 1, 2, 3, 4].map((week) => ({ week, retained: 0, pct: null })),
      },
    ])
    expect(analytics.reconciliation).toMatchObject({
      friendships: 0,
      profileConnections: 0,
      profileGamesPlayed: 0,
      sourceGamesPlayed: 0,
      profileWins: 0,
      sourceWins: 0,
      mismatches: 0,
      ok: true,
    })
    expect(analytics.rollupsUpdatedAt).toBe(analytics.generatedAt)
    expect(analytics.sources.every((source) => source.status === 'ok')).toBe(true)

    // The response contains aggregate counts only: no handle, nickname or
    // feedback text is ever part of a metrics payload.
    const payload = JSON.stringify(analytics)
    expect(payload).not.toContain(owner.handle)
    expect(payload).not.toContain(reporter.handle)
    expect(payload).not.toContain('StatsReporter')
    expect(payload).not.toContain('Muddy')
    expect(payload).not.toContain('suggested hobbies')

    // Rollups for today exist and agree with the response.
    const todayDate = new Date(`${today}T00:00:00.000Z`)
    const rollups = await prisma.metricDailyRollup.findMany({ where: { day: todayDate } })
    const rollupValue = (metric: string, dimension: string) =>
      rollups.find((row) => row.metric === metric && row.dimension === dimension)?.value
    expect(rollupValue('active_users', 'all')).toBe(1n)
    expect(rollupValue('new_members', 'all')).toBe(3n)
    expect(rollupValue('feedback_created', 'all')).toBe(1n)
    expect(rollupValue('messages', 'all')).toBe(0n)
    expect(rollupValue('reports_created', 'all')).toBe(0n)
  })

  it('accepts presets and valid custom ranges and returns the documented 400s otherwise', async () => {
    const today = dhakaDayLabel(new Date())

    const week = await ownerAnalytics('?preset=7d')
    expect(week.range).toEqual({
      preset: '7d',
      from: addDays(today, -6),
      to: today,
      days: 7,
      timezone: 'Asia/Dhaka',
    })
    expect(week.daily).toHaveLength(7)
    expect(week.weeklyActive).toHaveLength(7)

    const ninety = await ownerAnalytics('?preset=90d')
    expect(ninety.range.days).toBe(90)
    expect(ninety.daily).toHaveLength(90)

    const custom = await ownerAnalytics(`?from=${addDays(today, -2)}&to=${today}`)
    expect(custom.range).toEqual({
      preset: 'custom',
      from: addDays(today, -2),
      to: today,
      days: 3,
      timezone: 'Asia/Dhaka',
    })
    expect(custom.daily).toHaveLength(3)

    const singleDay = await ownerAnalytics(`?from=${today}&to=${today}`)
    expect(singleDay.range.preset).toBe('custom')
    expect(singleDay.range.days).toBe(1)

    const cases: Array<{ query: string; message: string }> = [
      {
        query: `?from=${addDays(today, -3)}`,
        message: 'Choose both a start date and an end date.',
      },
      { query: `?to=${today}`, message: 'Choose both a start date and an end date.' },
      {
        query: `?from=${today}&to=${addDays(today, -1)}`,
        message: 'The start date must be on or before the end date.',
      },
      {
        query: `?from=${today}&to=${addDays(today, 1)}`,
        message: 'The end date cannot be in the future.',
      },
      {
        query: '?from=2026-02-30&to=2026-03-01',
        message: 'Dates must be real calendar days (YYYY-MM-DD).',
      },
      {
        query: `?from=${addDays(today, -92)}&to=${today}`,
        message: 'Choose a range of 92 days or fewer.',
      },
    ]
    for (const item of cases) {
      const result = await apiB('GET', `/api/admin/analytics${item.query}`, { cookie: adminCookie })
      expect(result.status, `${item.query}: ${result.text}`).toBe(400)
      const error = rec(rec(result.body)['error'])
      expect(error['code'], item.query).toBe('VALIDATION_ERROR')
      expect(error['message'], item.query).toBe(item.message)
      expect(result.text).not.toContain('dailyActive')
    }

    // Exactly 92 days is the longest accepted custom range.
    const longest = await ownerAnalytics(`?from=${addDays(today, -91)}&to=${today}`)
    expect(longest.range.days).toBe(92)

    // Unknown parameters and unknown presets are rejected by the strict schema.
    for (const query of ['?preset=year', '?preset=7d&extra=1', '?from=yesterday&to=today']) {
      const result = await apiB('GET', `/api/admin/analytics${query}`, { cookie: adminCookie })
      expect(result.status, `${query}: ${result.text}`).toBe(400)
    }

    // No route lets a caller change metrics.
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const result = await apiB(method, '/api/admin/overview', { cookie: adminCookie, body: {} })
      expect([404, 405], `${method} /api/admin/overview`).toContain(result.status)
    }
  })
})
