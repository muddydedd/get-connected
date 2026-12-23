/**
 * Phase 12 acceptance suite: room selection and interest-first matchmaking
 * (P12.01-P12.05) over the real socket transport.
 *
 * Runs against a real PostgreSQL server in a throw-away database created by
 * helpers/test-db.ts. The built apps/api/dist/server.js is started as a child
 * process on a free loopback port with a fast matchmaking tick (120 ms), a
 * long widening delay (8 s, so short tests never widen) and a short presence
 * lease (4 s) + grace (1 s) so stale-socket expiry can be observed in real
 * time. REDIS_URL is empty, so the in-process live state carries the queues;
 * the deterministic race, crash and fairness matrix lives in
 * apps/api/src/matchmaking/service.test.ts and scoring.test.ts.
 *
 * The development database is never touched.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { io as ioClient, type Socket } from 'socket.io-client'
import { createPrismaClient, type PrismaClient } from '@getconnected/db'
import {
  MATCH_ANALYTICS_METRICS,
  matchFoundEventSchema,
  matchmakingSnapshotSchema,
  parseServerEnv,
  registerResponseSchema,
  type MatchFoundEvent,
  type MatchmakingSnapshot,
  type RegisterResponse,
  type RoomType,
  type SessionRevokedReason,
} from '@getconnected/contracts'
import { createIsolatedDatabase, repoRoot, type IsolatedDatabase } from './helpers/test-db.js'
import { withVerificationTicket } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

const WEB_ORIGIN = 'http://localhost:8080'
const LEASE_SECONDS = 4
const GRACE_SECONDS = 1
const TICK_MS = 120
const WIDEN_SECONDS = 8

interface Profile {
  interests: string[]
  hobbies: string[]
}

/** Gaming/Music/Anime + #Gardening: every pair of these members scores 1.0. */
const SIMILAR: Profile = { interests: ['gaming', 'music', 'anime'], hobbies: ['#Gardening'] }
/** Business/Finance/History + #Chess: scores 0.0 against SIMILAR (below the 0.5 bar). */
const DIFFERENT: Profile = { interests: ['business', 'finance', 'history'], hobbies: ['#Chess'] }

let database: IsolatedDatabase
let prisma: PrismaClient
let apiProcess: ChildProcess | undefined
let baseUrl = ''

interface ApiResult<T = Record<string, unknown>> {
  status: number
  text: string
  body: T
  cookies: string[]
}

interface AckOk<T> {
  ok: true
  requestId: string
  data: T
}

interface AckErr {
  ok: false
  error: { code: string; message: string; requestId: string; retryable: boolean }
}

type Ack<T> = AckOk<T> | AckErr

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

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
    child.kill()
  })
}

function cookiePair(cookies: string[], name: string): string | undefined {
  for (const raw of cookies) {
    const first = raw.split(';')[0] ?? ''
    if (first.startsWith(`${name}=`)) return first
  }
  return undefined
}

async function api<T = Record<string, unknown>>(
  method: string,
  path: string,
  options: { cookie?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {}
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  if (options.cookie) headers.cookie = options.cookie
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

const unique = (): string => Math.random().toString(36).slice(2, 8).toUpperCase()

interface Member {
  publicRef: string
  handle: string
  password: string
  cookie: string
  userId: string
}

async function createMember(nickname: string, profile: Profile = SIMILAR): Promise<Member> {
  const password = `MuddyPass1${unique()}`
  const registered = await api<RegisterResponse>('POST', '/api/auth/register', {
    body: withVerificationTicket(
      {
        nickname: nickname.slice(0, 20),
        password,
        gender: 'MALE',
        dateOfBirth: '2003-08-14',
        universitySlug: 'north-south-university',
        major: { kind: 'catalog', slug: 'cse' },
        interests: profile.interests,
        hobbies: profile.hobbies,
        recoveryAnswer: 'Biryani',
        acceptedTerms: true,
      },
      baseEnv.APP_SECRET,
    ),
  })
  expect(registered.status, registered.text).toBe(201)
  const parsed = registerResponseSchema.parse(registered.body)
  const row = await prisma.user.findUniqueOrThrow({
    where: { publicRef: parsed.account.publicRef },
  })
  const login = await api('POST', '/api/auth/login', {
    body: { handle: parsed.account.handle, password, rememberMe: false },
  })
  expect(login.status, login.text).toBe(200)
  const sessionCookie = cookiePair(login.cookies, 'gc_session') ?? ''
  return {
    publicRef: parsed.account.publicRef,
    handle: parsed.account.handle,
    password,
    cookie: `gc_session=${sessionCookie.slice('gc_session='.length)}`,
    userId: row.id,
  }
}

async function createGuest(nickname = 'NightOwl'): Promise<string> {
  const created = await api('POST', '/api/auth/guest', { body: { nickname } })
  expect(created.status, created.text).toBe(200)
  return cookiePair(created.cookies, 'gc_guest') ?? ''
}

// ---------------------------------------------------------------------------
// Socket helpers
// ---------------------------------------------------------------------------

const NO_ACK: AckErr = {
  ok: false,
  error: { code: 'NO_ACK', message: 'no acknowledgement', requestId: '', retryable: false },
}

interface MatchTracker {
  events: MatchFoundEvent[]
  waiters: Array<{ resolve: (event: MatchFoundEvent) => void; timer: NodeJS.Timeout }>
}

const matchTrackers = new WeakMap<Socket, MatchTracker>()

function trackerOf(socket: Socket): MatchTracker {
  const tracker = matchTrackers.get(socket)
  if (!tracker) throw new Error('socket is not tracking match:found')
  return tracker
}

/** Buffers every `match:found` event received on this socket. */
function trackMatches(socket: Socket): void {
  const tracker: MatchTracker = { events: [], waiters: [] }
  matchTrackers.set(socket, tracker)
  socket.on('match:found', (payload: MatchFoundEvent) => {
    const waiter = tracker.waiters.shift()
    if (waiter) {
      clearTimeout(waiter.timer)
      waiter.resolve(payload)
    } else {
      tracker.events.push(payload)
    }
  })
}

/** Awaits the next unconsumed `match:found` event (or a timeout). */
function nextMatch(socket: Socket, timeoutMs = 8000): Promise<MatchFoundEvent> {
  const tracker = trackerOf(socket)
  const buffered = tracker.events.shift()
  if (buffered) return Promise.resolve(buffered)
  return new Promise<MatchFoundEvent>((resolveMatch, rejectMatch) => {
    const waiter = {
      resolve: resolveMatch,
      timer: setTimeout(() => {
        const index = tracker.waiters.indexOf(waiter)
        if (index >= 0) tracker.waiters.splice(index, 1)
        rejectMatch(new Error('timed out waiting for match:found'))
      }, timeoutMs),
    }
    tracker.waiters.push(waiter)
  })
}

function connectSocket(cookie: string | undefined): Promise<Socket> {
  return new Promise((resolveConnect, reject) => {
    const extraHeaders: Record<string, string> = {}
    if (cookie) extraHeaders.cookie = cookie
    const socket = ioClient(baseUrl, {
      path: '/socket.io',
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      timeout: 4000,
      extraHeaders,
    })
    trackMatches(socket)
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error('socket connect timeout'))
    }, 6000)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolveConnect(socket)
    })
    socket.once('connect_error', (error) => {
      clearTimeout(timer)
      socket.close()
      reject(new Error(`connect_error: ${error.message}`))
    })
  })
}

function emitAck<T>(socket: Socket, event: string, payload: unknown): Promise<Ack<T>> {
  return new Promise((resolveAck) => {
    const timer = setTimeout(() => resolveAck(NO_ACK), 5000)
    ;(socket as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit(
      event,
      payload,
      (response: unknown) => {
        clearTimeout(timer)
        resolveAck(response as Ack<T>)
      },
    )
  })
}

let requestCounter = 0
function nextRequestId(prefix: string): string {
  requestCounter += 1
  return `req-${prefix}-${String(requestCounter).padStart(6, '0')}`
}

async function join(socket: Socket, roomType: RoomType): Promise<Ack<MatchmakingSnapshot>> {
  return emitAck<MatchmakingSnapshot>(socket, 'queue:join', {
    requestId: nextRequestId('join'),
    roomType,
  })
}

async function cancel(socket: Socket): Promise<Ack<MatchmakingSnapshot>> {
  return emitAck<MatchmakingSnapshot>(socket, 'queue:cancel', {
    requestId: nextRequestId('cancel'),
  })
}

async function snapshot(socket: Socket): Promise<Ack<MatchmakingSnapshot>> {
  return emitAck<MatchmakingSnapshot>(socket, 'room:snapshot', {
    requestId: nextRequestId('snap'),
  })
}

/** Asserts a snapshot ack succeeded, validates it against the shared schema. */
function okSnapshot(ack: Ack<MatchmakingSnapshot>): MatchmakingSnapshot {
  expect(ack.ok, JSON.stringify(ack)).toBe(true)
  if (!ack.ok) throw new Error('expected an ok snapshot acknowledgement')
  return matchmakingSnapshotSchema.parse(ack.data)
}

function okMatch(event: MatchFoundEvent): MatchFoundEvent {
  return matchFoundEventSchema.parse(event)
}

async function waitFor<T>(
  label: string,
  check: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  timeoutMs = 9000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let last: unknown
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value !== null && value !== undefined && value !== false) return value as T
    } catch (error) {
      last = error
    }
    await sleep(100)
  }
  throw new Error(`Timed out waiting for ${label}${last ? `: ${String(last)}` : ''}`)
}

function nextRevoked(socket: Socket): Promise<SessionRevokedReason> {
  return new Promise((resolveRevoked) => {
    socket.once('session:revoked', (payload: { reason: SessionRevokedReason }) => {
      resolveRevoked(payload.reason)
    })
  })
}

/** Kills the raw transport without a Socket.IO DISCONNECT packet (abrupt loss). */
function abruptLoss(socket: Socket): void {
  const engine = (
    socket.io as unknown as {
      engine?: { transport?: { ws?: { close: () => void }; close?: () => void }; close: () => void }
    }
  ).engine
  try {
    if (engine?.transport?.ws) engine.transport.ws.close()
    else engine?.close()
  } catch {
    socket.close()
  }
}

// ---------------------------------------------------------------------------
// Analytics helpers (durable aggregate counters)
// ---------------------------------------------------------------------------

type AnalyticsSnapshot = Record<string, number>

async function readAnalytics(): Promise<AnalyticsSnapshot> {
  const rows = await prisma.analyticsBucket.findMany({
    where: { metric: { in: [...MATCH_ANALYTICS_METRICS] } },
  })
  const out: AnalyticsSnapshot = {}
  for (const row of rows) {
    const key = `${row.metric}|${row.dimension}`
    out[key] = (out[key] ?? 0) + Number(row.value)
  }
  return out
}

function metricOf(snap: AnalyticsSnapshot, metric: string, dimension: RoomType): number {
  return snap[`${metric}|${dimension}`] ?? 0
}

/** Positive change of one metric between two snapshots. */
function delta(before: AnalyticsSnapshot, after: AnalyticsSnapshot, key: string): number {
  const [metric = '', dimension = ''] = key.split('|')
  return (
    metricOf(after, metric, dimension as RoomType) - metricOf(before, metric, dimension as RoomType)
  )
}

async function startApi(): Promise<void> {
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
      PRESENCE_LEASE_SECONDS: String(LEASE_SECONDS),
      PRESENCE_GRACE_SECONDS: String(GRACE_SECONDS),
      MATCH_TICK_MS: String(TICK_MS),
      MATCH_WIDEN_AFTER_SECONDS: String(WIDEN_SECONDS),
    },
    stdio: 'pipe',
  })
  baseUrl = `http://127.0.0.1:${apiPort}`
  const live = await waitForHttp(`${baseUrl}/api/health/live`)
  if (live.status !== 200) throw new Error(`API did not start (HTTP ${live.status})`)
}

beforeAll(async () => {
  database = await createIsolatedDatabase()
  prisma = createPrismaClient({ connectionString: database.url, maxConnections: 8 })
  const migrate = database.migrate()
  if (migrate.status !== 0) throw new Error(`migrate deploy failed:\n${migrate.output}`)
  const seed = database.seedCli()
  if (seed.status !== 0) throw new Error(`seed failed:\n${seed.output}`)
  await startApi()
}, 180_000)

afterAll(async () => {
  await stopChild(apiProcess)
  await prisma.$disconnect().catch(() => undefined)
  await database.drop().catch(() => undefined)
})

describe('real joining, matching and leaving (P12.01-P12.05)', () => {
  it('matches two distinct interested members into one Duo room and keeps one entry per principal', async () => {
    const before = await readAnalytics()
    const memberA = await createMember('MatchA')
    const memberB = await createMember('MatchB')
    const memberC = await createMember('MatchC')
    const sockA = await connectSocket(memberA.cookie)
    const sockB = await connectSocket(memberB.cookie)
    const sockC = await connectSocket(memberC.cookie)
    try {
      // Anonymous sockets can never queue or read a snapshot.
      const anon = await connectSocket(undefined)
      const anonJoin = await join(anon, 'duo')
      expect(anonJoin).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } })
      const anonSnap = await snapshot(anon)
      expect(anonSnap).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } })
      anon.disconnect()

      // A joins Duo: queued, no fake participant, a real server-clock ticket.
      const aJoined = okSnapshot(await join(sockA, 'duo'))
      expect(aJoined.state).toBe('queued')
      expect(aJoined.queue?.roomType).toBe('duo')
      expect(aJoined.queue?.joinedAt).toBeLessThanOrEqual(aJoined.serverTime)
      expect(aJoined.queue?.expiresAt).toBeGreaterThan(aJoined.serverTime)
      expect(aJoined.room).toBeNull()
      expect(aJoined.self).toBeNull()

      // One entry per principal: re-joining the same queue is idempotent...
      const aAgain = okSnapshot(await join(sockA, 'duo'))
      expect(aAgain.queue?.joinedAt).toBe(aJoined.queue?.joinedAt)
      // ...and a simultaneous second queue is refused.
      const aSquad = await join(sockA, 'squad')
      expect(aSquad).toMatchObject({ ok: false, error: { code: 'QUEUE_CONFLICT' } })

      // Register the wait before the second participant joins; the worker
      // pairs them on its next 120 ms tick and notifies both.
      const matchA = nextMatch(sockA)
      const matchB = nextMatch(sockB)
      expect(okSnapshot(await join(sockB, 'duo')).state).toBe('queued')
      const [foundA, foundB] = await Promise.all([matchA, matchB]).then((events) =>
        events.map(okMatch),
      )

      // Duo = exactly two distinct participants in the same room.
      expect(foundA.roomId).toBe(foundB.roomId)
      expect(foundA.roomType).toBe('duo')
      expect(foundA.members).toHaveLength(2)
      expect(foundA.self).toMatchObject({ kind: 'member', publicRef: memberA.publicRef })
      expect(foundB.self).toMatchObject({ kind: 'member', publicRef: memberB.publicRef })
      const memberRefs = foundA.members.map((m) => (m.kind === 'member' ? m.publicRef : m.guestId))
      expect([...memberRefs].sort()).toEqual([memberA.publicRef, memberB.publicRef].sort())
      for (const self of [foundA.self, foundB.self]) {
        expect(foundA.members).toContainEqual(self)
        // Safe views only: never an internal user id, handle or e-mail. Phase 14
        // compact labels (tag, university shorthand, gender, department and
        // presence-sharing flag) are public profile facts, nothing more.
        expect(Object.keys(self).sort()).toEqual([
          'avatarKey',
          'department',
          'gender',
          'kind',
          'nickname',
          'publicRef',
          'showPresence',
          'tag',
          'university',
        ])
      }
      expect(JSON.stringify([foundA, foundB])).not.toContain(memberA.userId)
      expect(JSON.stringify([foundA, foundB])).not.toContain(memberB.userId)

      // Snapshot agrees with the event, and an occupied principal cannot queue again.
      const snapA = okSnapshot(await snapshot(sockA))
      expect(snapA.state).toBe('in_room')
      expect(snapA.room?.roomId).toBe(foundA.roomId)
      expect(snapA.room?.roomType).toBe('duo')
      expect(snapA.self).toEqual(foundA.self)
      expect(await join(sockA, 'duo')).toMatchObject({
        ok: false,
        error: { code: 'QUEUE_CONFLICT' },
      })
      expect(await join(sockA, 'squad')).toMatchObject({
        ok: false,
        error: { code: 'QUEUE_CONFLICT' },
      })

      // A third member joining Duo waits honestly: the room is full and no
      // second room is invented for them.
      expect(okSnapshot(await join(sockC, 'duo')).state).toBe('queued')
      await sleep(TICK_MS * 4)
      expect(trackerOf(sockC).events).toHaveLength(0)
      expect(okSnapshot(await snapshot(sockC)).state).toBe('queued')

      // Cancelling from the room leaves it; a Duo left with one person dissolves.
      expect(okSnapshot(await cancel(sockA)).state).toBe('idle')
      expect(okSnapshot(await snapshot(sockB)).state).toBe('idle')
      expect((await join(sockB, 'duo')).ok).toBe(true)
      // C is still waiting in the same Duo queue and can now be matched with B.
      const [nextB, nextC] = await Promise.all([
        nextMatch(sockB).then(okMatch),
        nextMatch(sockC).then(okMatch),
      ])
      expect(nextB.roomId).toBe(nextC.roomId)
      expect(nextB.roomId).not.toBe(foundA.roomId)
      expect(
        [nextB.self, nextC.self].map((s) => (s.kind === 'member' ? s.publicRef : s.guestId)).sort(),
      ).toEqual([memberB.publicRef, memberC.publicRef].sort())

      // Both leave: the room dissolves and the queue is empty.
      await cancel(sockB)
      await cancel(sockC)
      expect(okSnapshot(await snapshot(sockB)).state).toBe('idle')
      expect(okSnapshot(await snapshot(sockC)).state).toBe('idle')

      // Analytics: 4 real joins and 4 matched participants (A+B, then B+C);
      // leaving a committed room is not counted as abandonment.
      const after = await readAnalytics()
      expect(delta(before, after, 'matchmaking_joined|duo')).toBe(4)
      expect(delta(before, after, 'matchmaking_matched|duo')).toBe(4)
      expect(delta(before, after, 'matchmaking_wait_samples|duo')).toBe(4)
      expect(delta(before, after, 'matchmaking_wait_ms|duo')).toBeGreaterThanOrEqual(0)
      expect(delta(before, after, 'matchmaking_abandoned|duo')).toBe(0)
      expect(delta(before, after, 'matchmaking_abandoned_samples|duo')).toBe(0)
      expect(delta(before, after, 'matchmaking_joined|squad')).toBe(0)
      expect(delta(before, after, 'matchmaking_matched|squad')).toBe(0)
    } finally {
      sockA.disconnect()
      sockB.disconnect()
      sockC.disconnect()
    }
  }, 60_000)

  it('fills a Squad with four distinct most-similar participants and keeps a dissimilar member waiting until the pool widens', async () => {
    const before = await readAnalytics()
    const members = await Promise.all([
      createMember('SquadOne'),
      createMember('SquadTwo'),
      createMember('SquadThree'),
    ])
    const odd = await createMember('SquadOdd', DIFFERENT)
    const fifth = await createMember('SquadFive')
    const sockets = await Promise.all(
      [...members, odd, fifth].map((member) => connectSocket(member.cookie)),
    )
    const [s1, s2, s3, sOdd, s5] = sockets as [Socket, Socket, Socket, Socket, Socket]
    try {
      // Three similar members are not enough for a Squad.
      for (const socket of [s1, s2, s3])
        expect(okSnapshot(await join(socket, 'squad')).state).toBe('queued')
      await sleep(TICK_MS * 4)
      for (const socket of [s1, s2, s3]) expect(trackerOf(socket).events).toHaveLength(0)

      // A dissimilar member joins: still only three comparable candidates
      // (score 0.0 < 0.5 and the anchor has not waited 8 s), so nobody matches.
      expect(okSnapshot(await join(sOdd, 'squad')).state).toBe('queued')
      await sleep(TICK_MS * 5)
      for (const socket of [s1, s2, s3, sOdd]) expect(trackerOf(socket).events).toHaveLength(0)

      // A fourth similar member joins: the anchor (longest waiting, s1) is
      // paired with the three higher-similarity candidates, never with odd.
      const wanted = [s1, s2, s3, s5].map((socket) => nextMatch(socket, 8000))
      expect(okSnapshot(await join(s5, 'squad')).state).toBe('queued')
      const events = await Promise.all(wanted.map((p) => p.then(okMatch)))
      const roomIds = new Set(events.map((event) => event.roomId))
      expect(roomIds.size).toBe(1)
      const roomId = events[0]?.roomId
      for (const event of events) {
        expect(event.roomType).toBe('squad')
        expect(event.members).toHaveLength(4)
        expect(event.members).toContainEqual(event.self)
      }
      const refs = events.map((event) =>
        event.self.kind === 'member' ? event.self.publicRef : event.self.guestId,
      )
      expect(new Set(refs).size).toBe(4)
      expect(refs).toContain(members[0].publicRef)
      expect(refs).not.toContain(odd.publicRef)
      expect(refs.sort()).toEqual(
        [members[0].publicRef, members[1].publicRef, members[2].publicRef, fifth.publicRef].sort(),
      )

      // The odd member is still honestly queued and got no match event.
      await sleep(TICK_MS * 4)
      expect(trackerOf(sOdd).events).toHaveLength(0)
      expect(okSnapshot(await snapshot(sOdd)).state).toBe('queued')

      // Squad stays alive while two or more remain, and dissolves below two.
      expect(okSnapshot(await cancel(s1)).state).toBe('idle')
      const afterOne = okSnapshot(await snapshot(s2))
      expect(afterOne.state).toBe('in_room')
      expect(afterOne.room?.roomId).toBe(roomId)
      expect(afterOne.room?.members).toHaveLength(3)

      await cancel(s2)
      const afterTwo = okSnapshot(await snapshot(s3))
      expect(afterTwo.state).toBe('in_room')
      expect(afterTwo.room?.members).toHaveLength(2)

      await cancel(s3)
      expect(okSnapshot(await snapshot(s5)).state).toBe('idle')
      expect(okSnapshot(await cancel(sOdd)).state).toBe('idle')

      const after = await readAnalytics()
      expect(delta(before, after, 'matchmaking_joined|squad')).toBe(5)
      expect(delta(before, after, 'matchmaking_matched|squad')).toBe(4)
      expect(delta(before, after, 'matchmaking_wait_samples|squad')).toBe(4)
      expect(delta(before, after, 'matchmaking_wait_ms|squad')).toBeGreaterThanOrEqual(0)
      expect(delta(before, after, 'matchmaking_abandoned|squad')).toBe(1)
      expect(delta(before, after, 'matchmaking_abandoned_samples|squad')).toBe(1)
      expect(delta(before, after, 'matchmaking_joined|duo')).toBe(0)
    } finally {
      for (const socket of sockets) socket.disconnect()
    }
  }, 60_000)

  it('never puts blocked members in the same room and pairs the blocker with the next eligible participant', async () => {
    const before = await readAnalytics()
    const blocker = await createMember('BlockA')
    const blocked = await createMember('BlockB')
    const other = await createMember('BlockC')
    const block = await api('POST', '/api/blocks', {
      cookie: blocker.cookie,
      body: { ref: blocked.publicRef },
    })
    expect(block.status, block.text).toBe(200)

    const sockA = await connectSocket(blocker.cookie)
    const sockB = await connectSocket(blocked.cookie)
    const sockC = await connectSocket(other.cookie)
    try {
      expect(okSnapshot(await join(sockA, 'duo')).state).toBe('queued')
      expect(okSnapshot(await join(sockB, 'duo')).state).toBe('queued')
      await sleep(TICK_MS * 5)
      // The blocked pair is never matched, even though both are waiting.
      expect(trackerOf(sockA).events).toHaveLength(0)
      expect(trackerOf(sockB).events).toHaveLength(0)
      expect(okSnapshot(await snapshot(sockA)).state).toBe('queued')
      expect(okSnapshot(await snapshot(sockB)).state).toBe('queued')

      // A third member arrives: the anchor (blocker, longest waiting) is paired
      // with the new eligible participant; the blocked member keeps waiting.
      const matchA = nextMatch(sockA)
      const matchC = nextMatch(sockC)
      expect(okSnapshot(await join(sockC, 'duo')).state).toBe('queued')
      const [foundA, foundC] = await Promise.all([matchA, matchC]).then((events) =>
        events.map(okMatch),
      )
      expect(foundA.roomId).toBe(foundC.roomId)
      expect(foundA.members).toHaveLength(2)
      const refs = [foundA.self, foundC.self].map((s) =>
        s.kind === 'member' ? s.publicRef : s.guestId,
      )
      expect(refs.sort()).toEqual([blocker.publicRef, other.publicRef].sort())
      await sleep(TICK_MS * 4)
      expect(trackerOf(sockB).events).toHaveLength(0)
      expect(okSnapshot(await snapshot(sockB)).state).toBe('queued')

      await cancel(sockA)
      expect(okSnapshot(await snapshot(sockC)).state).toBe('idle')
      expect(okSnapshot(await cancel(sockB)).state).toBe('idle')

      const after = await readAnalytics()
      expect(delta(before, after, 'matchmaking_joined|duo')).toBe(3)
      expect(delta(before, after, 'matchmaking_matched|duo')).toBe(2)
      expect(delta(before, after, 'matchmaking_abandoned|duo')).toBe(1)
    } finally {
      sockA.disconnect()
      sockB.disconnect()
      sockC.disconnect()
    }
  }, 60_000)

  it('matches a guest with a member without persisting a durable guest identity', async () => {
    const before = await readAnalytics()
    const member = await createMember('GuestPair')
    const guestCookie = await createGuest('GuestPal')
    const sockMember = await connectSocket(member.cookie)
    const sockGuest = await connectSocket(guestCookie)
    try {
      const matchMember = nextMatch(sockMember)
      const matchGuest = nextMatch(sockGuest)
      expect(okSnapshot(await join(sockMember, 'duo')).state).toBe('queued')
      expect(okSnapshot(await join(sockGuest, 'duo')).state).toBe('queued')
      const [forMember, forGuest] = await Promise.all([matchMember, matchGuest]).then((events) =>
        events.map(okMatch),
      )
      expect(forMember.roomId).toBe(forGuest.roomId)
      expect(forMember.roomType).toBe('duo')
      expect(forMember.members).toHaveLength(2)
      expect(forMember.self).toMatchObject({ kind: 'member', publicRef: member.publicRef })
      expect(forGuest.self).toMatchObject({ kind: 'guest', nickname: 'GuestPal' })

      // A guest view carries only its ephemeral guest id and nickname.
      const guestView = forMember.members.find((entry) => entry.kind === 'guest')
      expect(guestView).toBeDefined()
      if (guestView && guestView.kind === 'guest') {
        expect(Object.keys(guestView).sort()).toEqual(['guestId', 'kind', 'nickname'])
        expect(guestView).toEqual(forGuest.self)
        expect(guestView.guestId.length).toBeGreaterThan(0)
      }
      // No cookie or member handle leaks through the room view.
      expect(JSON.stringify([forMember, forGuest])).not.toContain('gc_session')
      expect(JSON.stringify([forMember, forGuest])).not.toContain(member.handle)

      // Both leave; the room dissolves.
      await cancel(sockMember)
      expect(okSnapshot(await snapshot(sockGuest)).state).toBe('idle')
      expect(okSnapshot(await snapshot(sockMember)).state).toBe('idle')

      // Leaving a room after a real match is not counted as abandonment.
      const after = await readAnalytics()
      expect(delta(before, after, 'matchmaking_joined|duo')).toBe(2)
      expect(delta(before, after, 'matchmaking_matched|duo')).toBe(2)
      expect(delta(before, after, 'matchmaking_abandoned|duo')).toBe(0)
    } finally {
      sockMember.disconnect()
      sockGuest.disconnect()
    }
  }, 60_000)
})

describe('insufficient supply, cancellation and shared principal state (P12.02, P12.05)', () => {
  it('keeps one person waiting honestly, then records abandonment separately from match latency', async () => {
    const before = await readAnalytics()
    const solo = await createMember('SoloWait')
    const socket = await connectSocket(solo.cookie)
    try {
      const joined = okSnapshot(await join(socket, 'duo'))
      expect(joined.state).toBe('queued')
      const joinedAt = joined.queue?.joinedAt ?? 0

      // Several worker ticks pass with nobody else waiting: no fake room, no
      // fake event, the same ticket stays active.
      await sleep(900)
      expect(trackerOf(socket).events).toHaveLength(0)
      const waiting = okSnapshot(await snapshot(socket))
      expect(waiting.state).toBe('queued')
      expect(waiting.queue?.joinedAt).toBe(joinedAt)
      expect(waiting.room).toBeNull()

      // Immediate cancellation: idle at once, idempotent on repeat.
      const canceled = okSnapshot(await cancel(socket))
      expect(canceled.state).toBe('idle')
      expect(canceled.queue).toBeNull()
      expect(okSnapshot(await cancel(socket)).state).toBe('idle')
      expect(okSnapshot(await snapshot(socket)).state).toBe('idle')

      // Wait latency is only recorded for matched participants; this wait was
      // insufficient supply and is counted as abandoned with its own duration.
      const after = await readAnalytics()
      expect(delta(before, after, 'matchmaking_joined|duo')).toBe(1)
      expect(delta(before, after, 'matchmaking_matched|duo')).toBe(0)
      expect(delta(before, after, 'matchmaking_wait_samples|duo')).toBe(0)
      expect(delta(before, after, 'matchmaking_abandoned|duo')).toBe(1)
      expect(delta(before, after, 'matchmaking_abandoned_samples|duo')).toBe(1)
      expect(delta(before, after, 'matchmaking_abandoned_wait_ms|duo')).toBeGreaterThanOrEqual(700)
      expect(delta(before, after, 'matchmaking_matched|squad')).toBe(0)
    } finally {
      socket.disconnect()
    }
  }, 40_000)

  it('shares one queue entry across tabs: another tab cancels the search and cannot open a second queue', async () => {
    const before = await readAnalytics()
    const member = await createMember('TwoTabs')
    const tab1 = await connectSocket(member.cookie)
    const tab2 = await connectSocket(member.cookie)
    try {
      const joined = okSnapshot(await join(tab1, 'duo'))
      expect(joined.state).toBe('queued')

      // The second tab sees the same ticket from the recovery snapshot.
      const seen = okSnapshot(await snapshot(tab2))
      expect(seen.state).toBe('queued')
      expect(seen.queue).toEqual(joined.queue)

      // Same-type join from the other tab is idempotent, another type conflicts.
      const again = okSnapshot(await join(tab2, 'duo'))
      expect(again.queue?.joinedAt).toBe(joined.queue?.joinedAt)
      expect(await join(tab2, 'squad')).toMatchObject({
        ok: false,
        error: { code: 'QUEUE_CONFLICT' },
      })

      // Leaving the queue from tab 2 clears the single entry for tab 1 too.
      expect(okSnapshot(await cancel(tab2)).state).toBe('idle')
      expect(okSnapshot(await snapshot(tab1)).state).toBe('idle')
      expect(okSnapshot(await cancel(tab1)).state).toBe('idle')

      const after = await readAnalytics()
      expect(delta(before, after, 'matchmaking_joined|duo')).toBe(1)
      expect(delta(before, after, 'matchmaking_abandoned|duo')).toBe(1)
      expect(delta(before, after, 'matchmaking_matched|duo')).toBe(0)
    } finally {
      tab1.disconnect()
      tab2.disconnect()
    }
  }, 40_000)

  it('rejects malformed payloads and refuses unknown principals without leaking details', async () => {
    const member = await createMember('Validate')
    const socket = await connectSocket(member.cookie)
    try {
      const badType = await emitAck(socket, 'queue:join', {
        requestId: 'req-badtype-001',
        roomType: 'trio',
      })
      expect(badType).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
      const spoofed = await emitAck(socket, 'queue:join', {
        requestId: 'req-spoof-0001',
        roomType: 'duo',
        publicRef: 'someone-else',
      })
      expect(spoofed).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
      const badCancel = await emitAck(socket, 'queue:cancel', { requestId: 'x' })
      expect(badCancel).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
      expect(okSnapshot(await snapshot(socket)).state).toBe('idle')
    } finally {
      socket.disconnect()
    }
  }, 30_000)
})

describe('disconnects, revocation, stale sockets and recovery (P12.02, P12.05)', () => {
  it('drops an abruptly lost waiter once its presence lapses, and rejects the stale cookie once logged out', async () => {
    const before = await readAnalytics()
    const lost = await createMember('LostSock')
    const socket = await connectSocket(lost.cookie)
    expect(okSnapshot(await join(socket, 'duo')).state).toBe('queued')

    // The transport dies without a disconnect packet: the queue entry is kept
    // only while the presence lease is valid, then the worker prunes it.
    abruptLoss(socket)
    await waitFor(
      'abandoned count for the stale waiter',
      async () => {
        const now = await readAnalytics()
        return delta(before, now, 'matchmaking_abandoned|duo') >= 1 ? true : null
      },
      12_000,
    )
    const back = await connectSocket(lost.cookie)
    try {
      const snap = okSnapshot(await snapshot(back))
      expect(snap.state).toBe('idle')
      expect(snap.queue).toBeNull()
    } finally {
      back.disconnect()
    }

    // Logout releases the waiting seat immediately, so the next two members
    // are paired with each other - never with the logged-out principal.
    const loggedOut = await createMember('LogoutQ')
    const l2 = await createMember('LogoutTwo')
    const l3 = await createMember('LogoutThree')
    const sockOut = await connectSocket(loggedOut.cookie)
    expect(okSnapshot(await join(sockOut, 'duo')).state).toBe('queued')
    const revoked = nextRevoked(sockOut)
    const logout = await api('POST', '/api/auth/logout', { cookie: loggedOut.cookie })
    expect(logout.status).toBe(200)
    expect(await Promise.race([revoked, sleep(3000).then(() => 'timeout')])).toBe('logout')
    await sleep(400)

    const sock2 = await connectSocket(l2.cookie)
    const sock3 = await connectSocket(l3.cookie)
    try {
      const match2 = nextMatch(sock2)
      const match3 = nextMatch(sock3)
      expect(okSnapshot(await join(sock2, 'duo')).state).toBe('queued')
      expect(okSnapshot(await join(sock3, 'duo')).state).toBe('queued')
      const [found2, found3] = await Promise.all([match2, match3]).then((events) =>
        events.map(okMatch),
      )
      expect(found2.roomId).toBe(found3.roomId)
      expect(found2.members).toHaveLength(2)
      const refs = [found2.self, found3.self].map((s) =>
        s.kind === 'member' ? s.publicRef : s.guestId,
      )
      expect(refs.sort()).toEqual([l2.publicRef, l3.publicRef].sort())
      await cancel(sock2)
      expect(okSnapshot(await snapshot(sock3)).state).toBe('idle')

      const after = await readAnalytics()
      // stale waiter (+1 abandoned) and the logged-out member (+1 joined, no abandoned)
      expect(delta(before, after, 'matchmaking_joined|duo')).toBe(4)
      expect(delta(before, after, 'matchmaking_matched|duo')).toBe(2)
      expect(delta(before, after, 'matchmaking_abandoned|duo')).toBe(1)
    } finally {
      sock2.disconnect()
      sock3.disconnect()
    }
  }, 60_000)

  it('keeps a committed room across a presence lapse so the member can recover it after reconnecting', async () => {
    const first = await createMember('RoomBack')
    const second = await createMember('RoomStay')
    const sockFirst = await connectSocket(first.cookie)
    const sockSecond = await connectSocket(second.cookie)
    try {
      const wait1 = nextMatch(sockFirst)
      const wait2 = nextMatch(sockSecond)
      await join(sockFirst, 'duo')
      await join(sockSecond, 'duo')
      const [found1, found2] = await Promise.all([wait1, wait2]).then((events) =>
        events.map(okMatch),
      )
      expect(found1.roomId).toBe(found2.roomId)

      // The first member's socket disconnects and stays away past the grace
      // window and the full presence lease: the room itself survives.
      sockFirst.disconnect()
      await sleep(GRACE_SECONDS * 1000 + LEASE_SECONDS * 1000 + 600)

      const reconnected = await connectSocket(first.cookie)
      try {
        const restored = okSnapshot(await snapshot(reconnected))
        expect(restored.state).toBe('in_room')
        expect(restored.room?.roomId).toBe(found1.roomId)
        expect(restored.room?.roomType).toBe('duo')
        expect(restored.room?.members).toHaveLength(2)
        expect(restored.self).toEqual(found1.self)

        // Leaving the recovered room dissolves the Duo for the other member.
        expect(okSnapshot(await cancel(reconnected)).state).toBe('idle')
        expect(okSnapshot(await snapshot(sockSecond)).state).toBe('idle')
      } finally {
        reconnected.disconnect()
      }
    } finally {
      sockSecond.disconnect()
    }
  }, 60_000)

  it('recovers from a server restart with no stale queue entries and still matches new pairs', async () => {
    const beforeRestart = await createMember('RestartQ')
    const sockBefore = await connectSocket(beforeRestart.cookie)
    expect(okSnapshot(await join(sockBefore, 'duo')).state).toBe('queued')
    sockBefore.disconnect()

    // Restart the API process: the in-process live state starts empty.
    await stopChild(apiProcess)
    await startApi()

    const sockAfter = await connectSocket(beforeRestart.cookie)
    try {
      // No stale queue entry survives the restart (recovery snapshot is idle).
      await waitFor('idle after restart', async () => {
        const snap = okSnapshot(await snapshot(sockAfter))
        return snap.state === 'idle' ? true : null
      })
    } finally {
      sockAfter.disconnect()
    }

    // Fresh members still match after the restart (the worker restarts too).
    const before = await readAnalytics()
    const x = await createMember('FreshX')
    const y = await createMember('FreshY')
    const sockX = await connectSocket(x.cookie)
    const sockY = await connectSocket(y.cookie)
    try {
      const waitX = nextMatch(sockX)
      const waitY = nextMatch(sockY)
      await join(sockX, 'duo')
      await join(sockY, 'duo')
      const [foundX, foundY] = await Promise.all([waitX, waitY]).then((events) =>
        events.map(okMatch),
      )
      expect(foundX.roomId).toBe(foundY.roomId)
      expect(foundX.members).toHaveLength(2)
      await cancel(sockX)
      expect(okSnapshot(await snapshot(sockY)).state).toBe('idle')

      const after = await readAnalytics()
      expect(delta(before, after, 'matchmaking_joined|duo')).toBe(2)
      expect(delta(before, after, 'matchmaking_matched|duo')).toBe(2)
      expect(delta(before, after, 'matchmaking_wait_samples|duo')).toBe(2)
      expect(delta(before, after, 'matchmaking_abandoned|duo')).toBe(0)
    } finally {
      sockX.disconnect()
      sockY.disconnect()
    }
  }, 60_000)
})
