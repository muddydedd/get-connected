/**
 * Phase 15 acceptance suite: reporting, selected evidence, blocking, footer
 * feedback and the owner-only review queues (P15.01-P15.04).
 *
 * Runs against the built `apps/api/dist/server.js` in a child process on a
 * free loopback port, backed by a throw-away PostgreSQL database created by
 * helpers/test-db.ts. Members and guests are matched into real Duo rooms by
 * the real matchmaking worker, exchange messages through `room:send`, and then
 * file reports over HTTP exactly like the Report window does:
 *
 *  - only messages the reporter could see, sent by the reported person, can be
 *    attached as evidence; nothing else is copied into the evidence rows;
 *  - a wrong-room message, a message from the reporter, or an expired buffer
 *    is refused, while a recent-room reference still allows a report without
 *    evidence after a disconnect or room close;
 *  - the reporter and target are bound from the session/browser and the room,
 *    never from the body; guests are stored only as opaque references;
 *  - duplicate submissions replay the first receipt or return
 *    DUPLICATE_SUBMISSION; blocking works on its own even when a report fails;
 *  - feedback accepts anonymous visitors, guests and members with 1-5 stars,
 *    is stored privately and is never published;
 *  - reports, evidence and feedback are readable only through the owner-only
 *    review routes, with enforced forward-only transitions.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { io as ioClient, type Socket } from 'socket.io-client'
import { createPrismaClient, totpCode, type PrismaClient } from '@getconnected/db'
import {
  feedbackReceiptSchema,
  guestBlockResponseSchema,
  matchFoundEventSchema,
  matchmakingSnapshotSchema,
  ownerFeedbackListSchema,
  ownerFeedbackResponseSchema,
  ownerReportListSchema,
  ownerReportResponseSchema,
  parseServerEnv,
  registerResponseSchema,
  reportReceiptSchema,
  roomEndedEventSchema,
  roomMessageEventSchema,
  roomSendResultSchema,
  type MatchFoundEvent,
  type MatchmakingSnapshot,
  type OwnerFeedbackList,
  type OwnerReportList,
  type RegisterResponse,
  type ReportReceipt,
  type RoomEndedEvent,
  type RoomMember,
  type RoomMessageEvent,
  type RoomSendResult,
  type RoomType,
} from '@getconnected/contracts'
import { provisionOwnerFixture } from './helpers/owner.js'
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
const RECONNECT_GRACE_SECONDS = 2

/** Gaming/Music/Anime + #Gardening: every pair of these members scores 1.0 and any guest matches them. */
const SIMILAR = { interests: ['gaming', 'music', 'anime'], hobbies: ['#Gardening'] }
const NO_ACK_CODE = 'NO_ACK'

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

const NO_ACK: AckErr = {
  ok: false,
  error: { code: NO_ACK_CODE, message: 'no acknowledgement', requestId: '', retryable: false },
}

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

async function waitFor<T>(
  label: string,
  check: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  timeoutMs = 8000,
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
    await sleep(60)
  }
  throw new Error(`Timed out waiting for ${label}${last ? `: ${String(last)}` : ''}`)
}

const unique = (): string => Math.random().toString(36).slice(2, 7).toUpperCase()

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

interface Member {
  id: string
  publicRef: string
  nickname: string
  handle: string
  password: string
  cookie: string
}

async function createMember(nickname: string): Promise<Member> {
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
        interests: SIMILAR.interests,
        hobbies: SIMILAR.hobbies,
        recoveryAnswer: 'Biryani',
        acceptedTerms: true,
      },
      baseEnv.APP_SECRET,
    ),
  })
  expect(registered.status, registered.text).toBe(201)
  const parsed = registerResponseSchema.parse(registered.body)
  const login = await api('POST', '/api/auth/login', {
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
    nickname: parsed.account.nickname,
    handle: parsed.account.handle,
    password,
    cookie: sessionCookie,
  }
}

interface Guest {
  readonly nickname: string
  readonly cookieHeader: string
  readonly browserCookie: string
}

async function createGuest(nickname: string): Promise<Guest> {
  const created = await api('POST', '/api/auth/guest', { body: { nickname } })
  expect(created.status, created.text).toBe(200)
  const guestCookie = cookiePair(created.cookies, 'gc_guest') ?? ''
  const browserCookie = cookiePair(created.cookies, 'gc_browser') ?? ''
  expect(guestCookie, 'guest cookie').not.toBe('')
  expect(browserCookie, 'browser cookie').not.toBe('')
  return {
    nickname,
    cookieHeader: [guestCookie, browserCookie].filter(Boolean).join('; '),
    browserCookie,
  }
}

// ---------------------------------------------------------------------------
// Sockets (mirrors tests/integration/chat.test.ts)
// ---------------------------------------------------------------------------

interface MatchWaiter {
  resolve: (event: MatchFoundEvent) => void
  timer: NodeJS.Timeout
}

interface Tracker {
  created: RoomMessageEvent[]
  ended: RoomEndedEvent[]
  raw: string[]
  matches: MatchFoundEvent[]
  waiters: MatchWaiter[]
}

const trackers = new WeakMap<Socket, Tracker>()
const openSockets: Socket[] = []

function track(socket: Socket): Tracker {
  const tracker: Tracker = { created: [], ended: [], raw: [], matches: [], waiters: [] }
  trackers.set(socket, tracker)
  socket.on('message:created', (payload: RoomMessageEvent) => {
    tracker.raw.push(JSON.stringify(payload))
    const parsed = roomMessageEventSchema.safeParse(payload)
    if (parsed.success) tracker.created.push(parsed.data)
  })
  socket.on('room:ended', (payload: RoomEndedEvent) => {
    tracker.raw.push(JSON.stringify(payload))
    const parsed = roomEndedEventSchema.safeParse(payload)
    if (parsed.success) tracker.ended.push(parsed.data)
  })
  socket.on('match:found', (payload: MatchFoundEvent) => {
    const parsed = matchFoundEventSchema.safeParse(payload)
    if (!parsed.success) return
    const waiter = tracker.waiters.shift()
    if (waiter) {
      clearTimeout(waiter.timer)
      waiter.resolve(parsed.data)
    } else {
      tracker.matches.push(parsed.data)
    }
  })
  return tracker
}

function trackerOf(socket: Socket): Tracker {
  const tracker = trackers.get(socket)
  if (!tracker) throw new Error('socket is not tracked')
  return tracker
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
    openSockets.push(socket)
    track(socket)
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
    const timer = setTimeout(() => resolveAck(NO_ACK), 6000)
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

function nextMatch(socket: Socket, timeoutMs = 12_000): Promise<MatchFoundEvent> {
  const tracker = trackerOf(socket)
  const buffered = tracker.matches.shift()
  if (buffered) return Promise.resolve(buffered)
  return new Promise<MatchFoundEvent>((resolveMatch, rejectMatch) => {
    const waiter: MatchWaiter = {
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

let requestCounter = 0
function nextRequestId(prefix: string): string {
  requestCounter += 1
  return `req-${prefix}-${String(requestCounter).padStart(6, '0')}`
}

let messageCounter = 0
/** A unique, contract-valid client message id (`[A-Za-z0-9._:+-]{8,64}`). */
function nextMessageId(prefix = 'msg'): string {
  messageCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${String(messageCounter).padStart(4, '0')}`
}

let submissionCounter = 0
function nextSubmissionId(prefix = 'sub'): string {
  submissionCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${String(submissionCounter).padStart(4, '0')}`
}

async function matchDuo(a: Socket, b: Socket): Promise<string> {
  const pendingA = nextMatch(a, 15_000)
  const pendingB = nextMatch(b, 15_000)
  const joinAck = await emitAck<MatchmakingSnapshot>(a, 'queue:join', {
    requestId: nextRequestId('join'),
    roomType: 'duo' satisfies RoomType,
  })
  expect(joinAck.ok, JSON.stringify(joinAck)).toBe(true)
  if (joinAck.ok) matchmakingSnapshotSchema.parse(joinAck.data)
  const joinAckB = await emitAck<MatchmakingSnapshot>(b, 'queue:join', {
    requestId: nextRequestId('join'),
    roomType: 'duo' satisfies RoomType,
  })
  expect(joinAckB.ok, JSON.stringify(joinAckB)).toBe(true)
  const [foundA, foundB] = await Promise.all([pendingA, pendingB])
  expect(foundA.roomId).toBe(foundB.roomId)
  return foundA.roomId
}

async function sendText(socket: Socket, roomId: string, text: string): Promise<string> {
  const id = nextMessageId()
  const ack = await emitAck<RoomSendResult>(socket, 'room:send', {
    requestId: nextRequestId('send'),
    idempotencyKey: nextRequestId('sendkey'),
    roomId,
    clientMessageId: id,
    body: text,
  })
  expect(ack.ok, `room:send: ${JSON.stringify(ack)}`).toBe(true)
  if (!ack.ok) throw new Error('expected an ok send acknowledgement')
  roomSendResultSchema.parse(ack.data)
  return ack.data.messageId
}

async function roomLeave(socket: Socket, roomId: string): Promise<void> {
  const ack = await emitAck<{ roomId: string; ended: boolean }>(socket, 'room:leave', {
    requestId: nextRequestId('leave'),
    idempotencyKey: nextRequestId('leavekey'),
    roomId,
  })
  expect(ack.ok, `room:leave: ${JSON.stringify(ack)}`).toBe(true)
}

async function roomSnapshot(socket: Socket): Promise<MatchmakingSnapshot> {
  const ack = await emitAck<MatchmakingSnapshot>(socket, 'room:snapshot', {
    requestId: nextRequestId('snap'),
  })
  expect(ack.ok, JSON.stringify(ack)).toBe(true)
  if (!ack.ok) throw new Error('expected an ok snapshot acknowledgement')
  return matchmakingSnapshotSchema.parse(ack.data)
}

/** Kills the raw transport without a Socket.IO DISCONNECT packet (abrupt loss). */
function abruptLoss(socket: Socket): void {
  const engine = (
    socket.io as unknown as {
      engine?: { transport?: { ws?: { close: () => void } }; close?: () => void }
    }
  ).engine
  try {
    if (engine?.transport?.ws) engine.transport.ws.close()
    else engine?.close()
  } catch {
    socket.close()
  }
}

function selfOf(snapshot: MatchmakingSnapshot): RoomMember {
  if (!snapshot.self) throw new Error('snapshot has no self view')
  return snapshot.self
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
      ROOM_RECONNECT_GRACE_SECONDS: String(RECONNECT_GRACE_SECONDS),
    },
    stdio: 'ignore',
  })
  baseUrl = `http://127.0.0.1:${apiPort}`
  const live = await waitForHttp(`${baseUrl}/api/health/live`)
  if (live.status !== 200) throw new Error(`API did not start (HTTP ${live.status})`)
}

// ---------------------------------------------------------------------------
// Report / feedback helpers
// ---------------------------------------------------------------------------

function reportBody(overrides: Record<string, unknown> = {}) {
  return {
    submissionId: nextSubmissionId('report'),
    roomId: '',
    target: { kind: 'member', ref: '' },
    category: 'HARASSMENT',
    reason: 'They kept sending personal insults after I asked them to stop.',
    evidence: [],
    block: false,
    ...overrides,
  }
}

async function submitReport(
  cookie: string,
  body: Record<string, unknown>,
): Promise<
  ApiResult<ReportReceipt & { error?: { code: string; details?: Record<string, unknown> } }>
> {
  return api('POST', '/api/reports', { cookie, body })
}

function feedbackBody(overrides: Record<string, unknown> = {}) {
  return {
    submissionId: nextSubmissionId('fb'),
    nickname: 'Muddy',
    rating: 4,
    category: 'MATCHMAKING',
    body: 'I\u2019d love to see more suggested hobbies.',
    ...overrides,
  }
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
  for (const socket of openSockets) {
    try {
      socket.close()
    } catch {
      // already closed
    }
  }
  await stopChild(apiProcess)
  await prisma.$disconnect().catch(() => undefined)
  await database.drop().catch(() => undefined)
})

// ---------------------------------------------------------------------------
// 1. Member reports
// ---------------------------------------------------------------------------

describe('member reports with selected evidence', () => {
  it('files a report bound to the authenticated reporter and room participant, storing only the selected messages', async () => {
    const target = await createMember('Rafi')
    const reporter = await createMember('Tara')
    const outsider = await createMember('Outsider')
    const targetSocket = await connectSocket(target.cookie)
    const reporterSocket = await connectSocket(reporter.cookie)
    await connectSocket(outsider.cookie)
    const roomId = await matchDuo(targetSocket, reporterSocket)

    const selectedId = await sendText(targetSocket, roomId, 'You are so boring, leave.')
    const unselectedId = await sendText(targetSocket, roomId, 'The soundtrack is so good.')
    const ownId = await sendText(reporterSocket, roomId, 'Just finished Haikyu, it was great.')

    // A different room with its own buffered message (for the wrong-room check).
    const otherMember = await createMember('OtherHost')
    const otherGuest = await createGuest('OtherGuest')
    const otherMemberSocket = await connectSocket(otherMember.cookie)
    const otherGuestSocket = await connectSocket(otherGuest.cookieHeader)
    const otherRoomId = await matchDuo(otherMemberSocket, otherGuestSocket)
    const otherRoomMessageId = await sendText(
      otherMemberSocket,
      otherRoomId,
      'Hello from the other room.',
    )
    expect(otherRoomId).not.toBe(roomId)

    // --- Validation: a nonblank reason is required.
    const blankReason = await submitReport(
      reporter.cookie,
      reportBody({
        roomId,
        target: { kind: 'member', ref: target.publicRef },
        reason: '',
        evidence: [],
      }),
    )
    expect(blankReason.status).toBe(400)
    expect(blankReason.body.error?.code).toBe('VALIDATION_ERROR')
    const blankOnly = await submitReport(
      reporter.cookie,
      reportBody({
        roomId,
        target: { kind: 'member', ref: target.publicRef },
        reason: '   \n  ',
      }),
    )
    expect(blankOnly.status).toBe(400)
    expect(blankOnly.body.error?.code).toBe('VALIDATION_ERROR')

    // --- Evidence must belong to this interaction and to the reported person.
    const ownAsEvidence = await submitReport(
      reporter.cookie,
      reportBody({
        roomId,
        target: { kind: 'member', ref: target.publicRef },
        evidence: [{ messageId: ownId }],
      }),
    )
    expect(ownAsEvidence.status).toBe(400)
    expect(ownAsEvidence.body.error?.code).toBe('EVIDENCE_INVALID')

    const wrongRoom = await submitReport(
      reporter.cookie,
      reportBody({
        roomId,
        target: { kind: 'member', ref: target.publicRef },
        evidence: [{ messageId: otherRoomMessageId }],
      }),
    )
    expect(wrongRoom.status).toBe(400)
    expect(wrongRoom.body.error?.code).toBe('EVIDENCE_INVALID')

    // --- Target isolation: someone outside the room cannot report from it.
    const outsiderAttempt = await submitReport(
      outsider.cookie,
      reportBody({
        roomId,
        target: { kind: 'member', ref: target.publicRef },
        evidence: [],
      }),
    )
    expect(outsiderAttempt.status).toBe(403)
    expect(outsiderAttempt.body.error?.code).toBe('FORBIDDEN')

    // --- A room member cannot name someone who was never in that room.
    const absentTarget = await submitReport(
      reporter.cookie,
      reportBody({
        roomId,
        target: { kind: 'member', ref: outsider.publicRef },
        evidence: [],
      }),
    )
    expect(absentTarget.status).toBe(403)
    expect(absentTarget.body.error?.code).toBe('FORBIDDEN')

    // --- Self-reporting is refused.
    const selfTarget = await submitReport(
      reporter.cookie,
      reportBody({ roomId, target: { kind: 'member', ref: reporter.publicRef } }),
    )
    expect(selfTarget.status).toBe(403)

    // --- The real report: one selected message out of two from the target.
    const submissionId = nextSubmissionId('report')
    const created = await submitReport(
      reporter.cookie,
      reportBody({
        submissionId,
        roomId,
        target: { kind: 'member', ref: target.publicRef },
        category: 'HARASSMENT',
        reason: '  They kept sending personal insults after I asked them to stop.  ',
        evidence: [{ messageId: selectedId }],
      }),
    )
    expect(created.status, created.text).toBe(201)
    const receipt = reportReceiptSchema.parse(created.body)
    expect(receipt.status).toBe('PENDING')
    expect(receipt.category).toBe('HARASSMENT')
    expect(receipt.evidenceCount).toBe(1)
    expect(receipt.duplicate).toBe(false)
    expect(receipt.blocked).toBe(false)
    expect(receipt.publicRef).toMatch(/^[0-9a-f-]{36}$/i)

    // Durable record: both sides bound from the session and the live room.
    const row = await prisma.report.findUniqueOrThrow({
      where: { publicRef: receipt.publicRef },
      include: { evidence: true },
    })
    expect(row.reporterUserId).toBe(reporter.id)
    expect(row.reporterGuestRef).toBeNull()
    expect(row.targetType).toBe('MEMBER')
    expect(row.targetUserId).toBe(target.id)
    expect(row.targetRef).toBe(target.publicRef)
    expect(row.category).toBe('HARASSMENT')
    expect(row.description).toBe('They kept sending personal insults after I asked them to stop.')
    expect(row.status).toBe('PENDING')
    expect(row.roomRef).toBe(roomId)
    expect(row.dedupeKey).toContain(submissionId)
    expect(row.evidence).toHaveLength(1)
    expect(row.evidence[0]?.kind).toBe('MESSAGE_REF')
    expect(row.evidence[0]?.content).toBe('You are so boring, leave.')
    expect(row.evidence[0]?.sourceRef).toBe(`msg:${selectedId}`)
    // The unselected message and the reporter's own message were not copied.
    const allEvidence = await prisma.evidence.findMany({ where: { reportId: row.id } })
    expect(JSON.stringify(allEvidence)).not.toContain('The soundtrack is so good.')
    expect(JSON.stringify(allEvidence)).not.toContain(unselectedId)
    expect(JSON.stringify(allEvidence)).not.toContain('Just finished Haikyu, it was great.')

    // --- Duplicate submission: the same submission id replays the first receipt.
    const replay = await submitReport(
      reporter.cookie,
      reportBody({
        submissionId,
        roomId,
        target: { kind: 'member', ref: target.publicRef },
        evidence: [{ messageId: selectedId }],
      }),
    )
    expect(replay.status, replay.text).toBe(200)
    const replayed = reportReceiptSchema.parse(replay.body)
    expect(replayed.publicRef).toBe(receipt.publicRef)
    expect(replayed.duplicate).toBe(true)
    expect(replayed.evidenceCount).toBe(1)

    // --- Duplicate submission: a fresh submission id for the same target in the
    // same short window is refused without storing a second report.
    const duplicate = await submitReport(
      reporter.cookie,
      reportBody({ roomId, target: { kind: 'member', ref: target.publicRef }, evidence: [] }),
    )
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.error?.code).toBe('DUPLICATE_SUBMISSION')
    expect(
      await prisma.report.count({
        where: { reporterUserId: reporter.id, targetUserId: target.id },
      }),
    ).toBe(1)

    // --- Target isolation and privacy: the reported member learns nothing from
    // any socket payload, and the report belongs to the owner review queue only.
    expect(JSON.stringify(trackerOf(targetSocket).raw)).not.toContain(receipt.publicRef)
    expect(JSON.stringify(trackerOf(targetSocket).raw)).not.toContain('personal insults')
    expect(JSON.stringify(trackerOf(reporterSocket).raw)).not.toContain(receipt.publicRef)

    // Phase 20: the owner queues only accept a live dedicated admin session, so
    // member and guest cookies are refused as unauthenticated (never 200/403).
    const reportedReads = await api('GET', '/api/owner/reports', { cookie: target.cookie })
    expect(reportedReads.status).toBe(401)
    expect((reportedReads.body as { error?: { code?: string } }).error?.code).toBe('UNAUTHORIZED')
    const reporterReads = await api('GET', '/api/owner/reports', { cookie: reporter.cookie })
    expect(reporterReads.status).toBe(401)
    const guestReads = await api('GET', '/api/owner/reports', {
      cookie: `gc_guest=${'x'.repeat(24)}; ${otherGuest.cookieHeader}`,
    })
    expect(guestReads.status).toBe(401)
    // No public list of reports exists at all.
    const publicList = await api('GET', '/api/reports', { cookie: reporter.cookie })
    expect(publicList.status).toBe(404)
    // Anonymous visitors cannot report.
    const anonymous = await api('POST', '/api/reports', { body: reportBody({ roomId }) })
    expect(anonymous.status).toBe(403)
    expect((anonymous.body as { error?: { code?: string } }).error?.code).toBe('FORBIDDEN')

    // --- Blocking is independent of a failed report: a validation failure
    // stored nothing, and the block itself still succeeds through its own route.
    expect(await prisma.report.count({ where: { reporterUserId: outsider.id } })).toBe(0)
    const blockByOutsider = await api('POST', '/api/blocks', {
      cookie: outsider.cookie,
      body: { ref: target.publicRef },
    })
    expect(blockByOutsider.status, blockByOutsider.text).toBe(200)
    expect(
      await prisma.block.count({ where: { blockerId: outsider.id, blockedId: target.id } }),
    ).toBe(1)

    await roomLeave(reporterSocket, roomId)
    await roomLeave(otherMemberSocket, otherRoomId)
  }, 60_000)
})

// ---------------------------------------------------------------------------
// 2. Guest reports, guest blocks, expired evidence and recent-room references
// ---------------------------------------------------------------------------

describe('guest reports, browser blocks and evidence lifetime', () => {
  it('stores guest reports only under opaque references, blocks the member on the browser and refuses expired evidence after a timeout', async () => {
    const member = await createMember('Host')
    const guest = await createGuest('Ghosty')
    const memberSocket = await connectSocket(member.cookie)
    const guestSocket = await connectSocket(guest.cookieHeader)
    const roomId = await matchDuo(memberSocket, guestSocket)
    const guestView = selfOf(await roomSnapshot(guestSocket))
    expect(guestView.kind).toBe('guest')
    const guestId = guestView.kind === 'guest' ? guestView.guestId : ''

    const messageId = await sendText(memberSocket, roomId, 'You are so boring, leave.')

    // The guest leaves the room while the buffer is still alive: the recent
    // room reference keeps the report path open.
    const membersBefore = await prisma.user.count()
    const submissionId = nextSubmissionId('report')
    const created = await submitReport(
      guest.cookieHeader,
      reportBody({
        submissionId,
        roomId,
        target: { kind: 'member', ref: member.publicRef },
        category: 'INAPPROPRIATE_BEHAVIOR',
        reason: 'Kept insulting me in the room.',
        evidence: [{ messageId }],
        block: true,
      }),
    )
    expect(created.status, created.text).toBe(201)
    const receipt = reportReceiptSchema.parse(created.body)
    expect(receipt.category).toBe('INAPPROPRIATE_BEHAVIOR')
    expect(receipt.evidenceCount).toBe(1)
    expect(receipt.blocked).toBe(true)

    const row = await prisma.report.findUniqueOrThrow({
      where: { publicRef: receipt.publicRef },
      include: { evidence: true },
    })
    expect(row.reporterUserId).toBeNull()
    // Privacy-preserving guest reference: an opaque browser HMAC, never the
    // guest id, nickname or anything a peer could see.
    expect(row.reporterGuestRef).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
    expect(row.reporterGuestRef).not.toBe(guestId)
    expect(row.reporterGuestRef).not.toContain('Ghosty')
    expect(row.targetType).toBe('MEMBER')
    expect(row.targetUserId).toBe(member.id)
    expect(row.evidence[0]?.content).toBe('You are so boring, leave.')
    expect(row.evidence[0]?.sourceRef).toBe(`msg:${messageId}`)

    // No permanent guest account was created.
    expect(await prisma.user.count()).toBe(membersBefore)
    expect(await prisma.user.count({ where: { nickname: 'Ghosty' } })).toBe(0)

    // Guest browser block: the same browser reference is recorded idempotently
    // through the guest-block route; members and anonymous callers are refused.
    const blockedAgain = await api('POST', '/api/safety/guest-block', {
      cookie: guest.cookieHeader,
      body: { ref: member.publicRef },
    })
    expect(blockedAgain.status, blockedAgain.text).toBe(200)
    expect(guestBlockResponseSchema.parse(blockedAgain.body).blocked).toBe(true)
    const memberBlockRoute = await api('POST', '/api/safety/guest-block', {
      cookie: member.cookie,
      body: { ref: guestId },
    })
    expect(memberBlockRoute.status).toBe(403)
    const anonymousBlock = await api('POST', '/api/safety/guest-block', {
      body: { ref: member.publicRef },
    })
    expect(anonymousBlock.status).toBe(403)

    // Guest-to-guest report: the target is kept only as the opaque guest id and
    // no persistent block exists for a guest target.
    const hostA = await createGuest('GuestOne')
    const hostB = await createGuest('GuestTwo')
    const socketA = await connectSocket(hostA.cookieHeader)
    const socketB = await connectSocket(hostB.cookieHeader)
    const guestRoom = await matchDuo(socketA, socketB)
    const selfA = selfOf(await roomSnapshot(socketA))
    const selfB = selfOf(await roomSnapshot(socketB))
    if (selfB.kind !== 'guest' || selfA.kind !== 'guest') throw new Error('expected guests')
    const guestMessage = await sendText(socketB, guestRoom, 'Spam spam spam.')
    const guestOnGuest = await submitReport(
      hostA.cookieHeader,
      reportBody({
        roomId: guestRoom,
        target: { kind: 'guest', ref: selfB.guestId },
        category: 'SPAM',
        reason: 'Posting the same advert over and over.',
        evidence: [{ messageId: guestMessage }],
        block: true,
      }),
    )
    expect(guestOnGuest.status, guestOnGuest.text).toBe(201)
    const guestOnGuestReceipt = reportReceiptSchema.parse(guestOnGuest.body)
    expect(guestOnGuestReceipt.blocked).toBe(false)
    const guestRow = await prisma.report.findUniqueOrThrow({
      where: { publicRef: guestOnGuestReceipt.publicRef },
    })
    expect(guestRow.targetType).toBe('GUEST')
    expect(guestRow.targetUserId).toBeNull()
    expect(guestRow.targetGuestRef).toBe(selfB.guestId)
    expect(guestRow.reporterGuestRef).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
    expect(guestRow.reporterGuestRef).not.toBe(selfA.guestId)
    await roomLeave(socketA, guestRoom)
    // The first guest leaves the still-open room normally.
    await roomLeave(guestSocket, roomId)

    // --- Expired evidence: a second host disconnects abruptly from a fresh
    // room, the reconnect grace passes, the room ends with reason `timeout`
    // and its chat buffer is gone.
    const memberTwo = await createMember('HostTwo')
    const guestTwo = await createGuest('GhostTwo')
    const memberTwoSocket = await connectSocket(memberTwo.cookie)
    const guestTwoSocket = await connectSocket(guestTwo.cookieHeader)
    const roomTwoId = await matchDuo(memberTwoSocket, guestTwoSocket)
    expect(roomTwoId).not.toBe(roomId)
    const messageTwoId = await sendText(memberTwoSocket, roomTwoId, 'You are so boring, leave.')

    abruptLoss(memberTwoSocket)
    const ended = await waitFor(
      'room:ended timeout for the second guest',
      () => trackerOf(guestTwoSocket).ended.find((event) => event.reason === 'timeout') ?? null,
      12_000,
    )
    expect(ended.roomId).toBe(roomTwoId)

    // Evidence can no longer be attached: the temporary buffer is deleted.
    const withExpiredEvidence = await submitReport(
      guestTwo.cookieHeader,
      reportBody({
        roomId: roomTwoId,
        target: { kind: 'member', ref: memberTwo.publicRef },
        evidence: [{ messageId: messageTwoId }],
      }),
    )
    expect(withExpiredEvidence.status, withExpiredEvidence.text).toBe(410)
    expect(withExpiredEvidence.body.error?.code).toBe('EVIDENCE_EXPIRED')

    // The same guest can still report the member without evidence through the
    // recent-room reference (the failed attempt did not burn the pair guard).
    const withoutEvidence = await submitReport(
      guestTwo.cookieHeader,
      reportBody({
        roomId: roomTwoId,
        target: { kind: 'member', ref: memberTwo.publicRef },
        category: 'ABUSIVE_LANGUAGE',
        reason: 'Kept insulting me in the room.',
        evidence: [],
      }),
    )
    expect(withoutEvidence.status, withoutEvidence.text).toBe(201)
    const second = reportReceiptSchema.parse(withoutEvidence.body)
    expect(second.evidenceCount).toBe(0)
    expect(second.category).toBe('ABUSIVE_LANGUAGE')
    const stored = await prisma.report.findUniqueOrThrow({
      where: { publicRef: second.publicRef },
    })
    expect(stored.roomRef).toBe(roomTwoId)

    // Once the recent-room reference is the only source, a made-up room id is
    // refused (nothing to report from).
    const unknownRoom = await submitReport(
      guestTwo.cookieHeader,
      reportBody({
        roomId: '00000000-0000-4000-8000-000000000000',
        target: { kind: 'member', ref: memberTwo.publicRef },
      }),
    )
    expect([403, 404]).toContain(unknownRoom.status)
  }, 60_000)
})

// ---------------------------------------------------------------------------
// 3. Footer feedback
// ---------------------------------------------------------------------------

describe('private footer feedback', () => {
  it('accepts anonymous, guest and member feedback with every star boundary, privately and without publishing it', async () => {
    // Anonymous visitor: the first API call mints the opaque browser cookie.
    const probe = await api('GET', '/api/health/live')
    const browserCookie = cookiePair(probe.cookies, 'gc_browser') ?? ''
    expect(browserCookie).not.toBe('')
    const anonymousCookie = browserCookie

    const first = await api('POST', '/api/feedback', {
      cookie: anonymousCookie,
      body: feedbackBody({ rating: 4, nickname: 'Muddy', category: 'MATCHMAKING' }),
    })
    expect(first.status, first.text).toBe(201)
    const firstReceipt = feedbackReceiptSchema.parse(first.body)
    expect(firstReceipt.status).toBe('NEW')
    expect(firstReceipt.rating).toBe(4)
    expect(firstReceipt.category).toBe('MATCHMAKING')
    expect(firstReceipt.duplicate).toBe(false)

    const anonymousRow = await prisma.feedback.findUniqueOrThrow({
      where: { publicRef: firstReceipt.publicRef },
    })
    expect(anonymousRow.userId).toBeNull()
    expect(anonymousRow.guestRef).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
    expect(anonymousRow.nickname).toBe('Muddy')
    expect(anonymousRow.rating).toBe(4)
    expect(anonymousRow.category).toBe('MATCHMAKING')
    expect(anonymousRow.body).toBe('I\u2019d love to see more suggested hobbies.')
    expect(anonymousRow.status).toBe('NEW')

    // Every star boundary 1..5 from a member; nickname is optional.
    const member = await createMember('Reviewer')
    for (const rating of [1, 2, 3, 4, 5]) {
      const stars = await api('POST', '/api/feedback', {
        cookie: member.cookie,
        body: feedbackBody({
          rating,
          nickname: undefined,
          category: rating === 5 ? 'GAMES' : rating === 1 ? 'BUG_REPORT' : 'GENERAL_FEEDBACK',
          body: `Feedback with ${rating} star${rating === 1 ? '' : 's'}.`,
        }),
      })
      expect(stars.status, `rating ${rating}: ${stars.text}`).toBe(201)
      expect(feedbackReceiptSchema.parse(stars.body).rating).toBe(rating)
    }
    const memberRows = await prisma.feedback.findMany({ where: { userId: member.id } })
    expect(memberRows.map((row) => row.rating).sort()).toEqual([1, 2, 3, 4, 5])
    for (const row of memberRows) {
      expect(row.guestRef).toBeNull()
      expect(row.nickname).toBeNull()
    }

    // Guest feedback keeps the opaque browser reference, never the guest id.
    const guest = await createGuest('KindGuest')
    const guestFeedback = await api('POST', '/api/feedback', {
      cookie: guest.cookieHeader,
      body: feedbackBody({ rating: 3, category: 'SAFETY_MODERATION', nickname: 'KindGuest' }),
    })
    expect(guestFeedback.status, guestFeedback.text).toBe(201)
    const guestRow = await prisma.feedback.findUniqueOrThrow({
      where: { publicRef: feedbackReceiptSchema.parse(guestFeedback.body).publicRef },
    })
    expect(guestRow.userId).toBeNull()
    expect(guestRow.guestRef).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
    expect(guestRow.guestRef).not.toContain('KindGuest')
    expect(guestRow.nickname).toBe('KindGuest')

    // Star bounds, blank text and unknown categories are refused.
    for (const bad of [
      { rating: 0 },
      { rating: 6 },
      { rating: 3.5 },
      { rating: null },
      { rating: undefined },
      { body: '   ' },
      { category: 'PRIVACY' },
      { nickname: 'n'.repeat(41) },
      { userId: member.id },
    ]) {
      const attempt = await api('POST', '/api/feedback', {
        cookie: member.cookie,
        body: feedbackBody({ body: `Bad input case ${JSON.stringify(bad)}`, ...bad }),
      })
      expect(attempt.status, JSON.stringify(bad)).toBe(400)
    }

    // Duplicate submission replay: same submission id returns the first receipt.
    const submissionId = nextSubmissionId('fb')
    const original = await api('POST', '/api/feedback', {
      cookie: guest.cookieHeader,
      body: feedbackBody({
        submissionId,
        body: 'The room timer was easy to read.',
        rating: 5,
        category: 'UI_UX',
      }),
    })
    expect(original.status, original.text).toBe(201)
    const originalReceipt = feedbackReceiptSchema.parse(original.body)
    const replay = await api('POST', '/api/feedback', {
      cookie: guest.cookieHeader,
      body: feedbackBody({
        submissionId,
        body: 'The room timer was easy to read.',
        rating: 5,
        category: 'UI_UX',
      }),
    })
    expect(replay.status, replay.text).toBe(200)
    const replayedReceipt = feedbackReceiptSchema.parse(replay.body)
    expect(replayedReceipt.publicRef).toBe(originalReceipt.publicRef)
    expect(replayedReceipt.duplicate).toBe(true)

    // Spam protection: identical text from the same author with a new submission id.
    const sameAgain = await api('POST', '/api/feedback', {
      cookie: guest.cookieHeader,
      body: feedbackBody({
        body: 'The room timer was easy to read.',
        rating: 5,
        category: 'UI_UX',
      }),
    })
    expect(sameAgain.status).toBe(409)
    expect((sameAgain.body as { error?: { code?: string } }).error?.code).toBe(
      'DUPLICATE_SUBMISSION',
    )
    expect(
      await prisma.feedback.count({ where: { body: 'The room timer was easy to read.' } }),
    ).toBe(1)

    // Never published: no public read route exists and ordinary callers cannot
    // open the owner queue.
    for (const cookie of [anonymousCookie, guest.cookieHeader, member.cookie]) {
      const read = await api('GET', '/api/feedback', { cookie })
      expect(read.status).toBe(404)
      const queue = await api('GET', '/api/owner/feedback', { cookie })
      expect(queue.status).toBe(401)
    }

    // Rate limit: a fresh browser may send 5 notes per window, the 6th is 429.
    const limitedProbe = await api('GET', '/api/health/live')
    const limitedCookie = cookiePair(limitedProbe.cookies, 'gc_browser') ?? ''
    for (let index = 0; index < 5; index += 1) {
      const ok = await api('POST', '/api/feedback', {
        cookie: limitedCookie,
        body: feedbackBody({ body: `Note number ${index + 1} from the same browser.` }),
      })
      expect(ok.status, ok.text).toBe(201)
    }
    const limited = await api('POST', '/api/feedback', {
      cookie: limitedCookie,
      body: feedbackBody({ body: 'Note number 6 from the same browser.' }),
    })
    expect(limited.status).toBe(429)
    const limitedError = limited.body as {
      error?: { code?: string; details?: { retryAfterSeconds?: number } }
    }
    expect(limitedError.error?.code).toBe('RATE_LIMITED')
    expect(limitedError.error?.details?.retryAfterSeconds).toBeGreaterThan(0)

    // No permanent guest account exists for the anonymous/guest senders.
    expect(await prisma.user.count({ where: { nickname: 'KindGuest' } })).toBe(0)
  }, 60_000)
})

// ---------------------------------------------------------------------------
// 4. Owner-only review queues and transitions
// ---------------------------------------------------------------------------

describe('owner review queues', () => {
  it('lets only the owner read both intake sources and enforces forward-only transitions', async () => {
    // Phase 20: the owner is provisioned out of band by the CLI (password + a
    // fresh authenticator + recovery codes) and the legacy queues now require
    // the dedicated `gc_admin` session created by POST /api/admin/auth/login.
    const owner = await createMember('OwnerCheck')
    const enrolment = await provisionOwnerFixture({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      member: owner,
    })
    const ownerLogin = await api('POST', '/api/admin/auth/login', {
      body: {
        handle: owner.handle,
        password: owner.password,
        code: totpCode(enrolment.secret, Date.now()),
      },
    })
    expect(ownerLogin.status, ownerLogin.text).toBe(200)
    const adminCookie = cookiePair(ownerLogin.cookies, 'gc_admin') ?? ''
    expect(adminCookie).not.toBe('')
    // The member session of the owner account itself is not an admin session.
    const ownerMemberQueue = await api('GET', '/api/owner/reports', { cookie: owner.cookie })
    expect(ownerMemberQueue.status).toBe(401)

    const plainMember = await createMember('PlainMember')

    // Non-owners are refused on every owner route.
    for (const [method, path] of [
      ['GET', '/api/owner/reports'],
      ['GET', '/api/owner/feedback'],
      ['POST', '/api/owner/reports/00000000-0000-4000-8000-000000000000/transition'],
      ['POST', '/api/owner/feedback/00000000-0000-4000-8000-000000000000/transition'],
    ] as const) {
      const denied = await api(method, path, {
        cookie: plainMember.cookie,
        ...(method === 'POST' ? { body: { status: 'UNDER_REVIEW' } } : {}),
      })
      expect(denied.status, `${method} ${path}`).toBe(401)
      const anonymous = await api(method, path, {
        ...(method === 'POST' ? { body: { status: 'UNDER_REVIEW' } } : {}),
      })
      expect(anonymous.status, `anonymous ${method} ${path}`).toBe(401)
    }

    // Seed one report through the real flow: guest reports a member with evidence.
    const target = await createMember('QueueTarget')
    const guest = await createGuest('QueueGuest')
    const targetSocket = await connectSocket(target.cookie)
    const guestSocket = await connectSocket(guest.cookieHeader)
    const roomId = await matchDuo(targetSocket, guestSocket)
    const messageId = await sendText(targetSocket, roomId, 'Queue evidence line.')
    const created = await submitReport(
      guest.cookieHeader,
      reportBody({
        roomId,
        target: { kind: 'member', ref: target.publicRef },
        category: 'THREATS',
        reason: 'Threatened me in the room.',
        evidence: [{ messageId }],
      }),
    )
    expect(created.status, created.text).toBe(201)
    const reportRef = reportReceiptSchema.parse(created.body).publicRef
    await roomLeave(guestSocket, roomId)

    // Feedback through the real flow.
    const fb = await api('POST', '/api/feedback', {
      cookie: 'gc_browser=' + 'A'.repeat(32),
      body: feedbackBody({ body: 'Owner queue feedback check.', rating: 2, category: 'OTHER' }),
    })
    expect(fb.status, fb.text).toBe(201)
    const fbRef = feedbackReceiptSchema.parse(fb.body).publicRef

    // --- Owner report queue, filtered by status and category.
    const list = await api('GET', '/api/owner/reports?status=PENDING&category=THREATS', {
      cookie: adminCookie,
    })
    expect(list.status, list.text).toBe(200)
    const reports = ownerReportListSchema.parse(list.body) as OwnerReportList
    const summary = reports.items.find((item) => item.publicRef === reportRef)
    expect(summary).toBeTruthy()
    expect(summary?.status).toBe('PENDING')
    expect(summary?.category).toBe('THREATS')
    expect(summary?.reason).toBe('Threatened me in the room.')
    expect(summary?.targetKind).toBe('member')
    expect(summary?.targetRef).toBe(target.publicRef)
    expect(summary?.evidenceCount).toBe(1)
    expect(summary?.reporterKind).toBe('guest')
    expect(summary?.reporterRef).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
    expect(summary?.reporterRef).not.toContain('QueueGuest')

    const invalidFilter = await api('GET', '/api/owner/reports?status=NOPE', {
      cookie: adminCookie,
    })
    expect(invalidFilter.status).toBe(400)

    // --- Owner report detail includes the selected evidence only.
    const detail = await api('GET', `/api/owner/reports/${reportRef}`, { cookie: adminCookie })
    expect(detail.status, detail.text).toBe(200)
    const reportDetail = ownerReportResponseSchema.parse(detail.body).report
    expect(reportDetail.evidence).toHaveLength(1)
    expect(reportDetail.evidence[0]?.kind).toBe('MESSAGE_REF')
    expect(reportDetail.evidence[0]?.content).toBe('Queue evidence line.')
    expect(reportDetail.evidence[0]?.sourceRef).toBe(`msg:${messageId}`)
    expect(reportDetail.ownerNotes).toBeNull()

    const missingDetail = await api(
      'GET',
      '/api/owner/reports/00000000-0000-4000-8000-000000000000',
      {
        cookie: adminCookie,
      },
    )
    expect(missingDetail.status).toBe(404)
    const malformed = await api('GET', '/api/owner/reports/not-a-uuid', { cookie: adminCookie })
    expect(malformed.status).toBe(404)

    // --- Report transitions: PENDING cannot jump to RESOLVED.
    const jump = await api('POST', `/api/owner/reports/${reportRef}/transition`, {
      cookie: adminCookie,
      body: { status: 'RESOLVED' },
    })
    expect(jump.status).toBe(409)
    expect((jump.body as { error?: { code?: string } }).error?.code).toBe('CONFLICT')

    const underReview = await api('POST', `/api/owner/reports/${reportRef}/transition`, {
      cookie: adminCookie,
      body: { status: 'UNDER_REVIEW', ownerNotes: 'Looking into it.' },
    })
    expect(underReview.status, underReview.text).toBe(200)
    const underReviewReport = ownerReportResponseSchema.parse(underReview.body).report
    expect(underReviewReport.status).toBe('UNDER_REVIEW')
    expect(underReviewReport.ownerNotes).toBe('Looking into it.')
    expect(underReviewReport.reviewedAt).not.toBeNull()
    expect(underReviewReport.resolvedAt).toBeNull()

    const stillPending = await api('POST', `/api/owner/reports/${reportRef}/transition`, {
      cookie: adminCookie,
      body: { status: 'UNDER_REVIEW' },
    })
    expect(stillPending.status).toBe(409)

    const resolved = await api('POST', `/api/owner/reports/${reportRef}/transition`, {
      cookie: adminCookie,
      body: { status: 'RESOLVED' },
    })
    expect(resolved.status, resolved.text).toBe(200)
    const resolvedReport = ownerReportResponseSchema.parse(resolved.body).report
    expect(resolvedReport.status).toBe('RESOLVED')
    expect(resolvedReport.resolvedAt).not.toBeNull()

    const afterResolved = await api('POST', `/api/owner/reports/${reportRef}/transition`, {
      cookie: adminCookie,
      body: { status: 'DISMISSED' },
    })
    expect(afterResolved.status).toBe(409)

    const storedReport = await prisma.report.findUniqueOrThrow({ where: { publicRef: reportRef } })
    expect(storedReport.reviewedByUserId).toBe(owner.id)
    expect(storedReport.reviewedAt).not.toBeNull()
    expect(storedReport.resolvedAt).not.toBeNull()
    expect(storedReport.ownerNotes).toBe('Looking into it.')

    // --- Feedback queue and transitions.
    const fbList = await api('GET', '/api/owner/feedback?status=NEW&category=OTHER', {
      cookie: adminCookie,
    })
    expect(fbList.status, fbList.text).toBe(200)
    const feedbackList = ownerFeedbackListSchema.parse(fbList.body) as OwnerFeedbackList
    const fbItem = feedbackList.items.find((item) => item.publicRef === fbRef)
    expect(fbItem).toBeTruthy()
    expect(fbItem?.status).toBe('NEW')
    expect(fbItem?.rating).toBe(2)
    expect(fbItem?.nickname).toBe('Muddy')
    expect(fbItem?.body).toBe('Owner queue feedback check.')
    expect(fbItem?.authorKind).toBe('guest')

    const fbDetail = await api('GET', `/api/owner/feedback/${fbRef}`, { cookie: adminCookie })
    expect(fbDetail.status, fbDetail.text).toBe(200)
    const feedbackDetail = ownerFeedbackResponseSchema.parse(fbDetail.body).feedback
    expect(feedbackDetail.publicRef).toBe(fbRef)
    expect(feedbackDetail.authorRef).toMatch(/^[A-Za-z0-9_-]{16,64}$/)

    const reviewed = await api('POST', `/api/owner/feedback/${fbRef}/transition`, {
      cookie: adminCookie,
      body: { status: 'REVIEWED' },
    })
    expect(reviewed.status, reviewed.text).toBe(200)
    const reviewedFeedback = ownerFeedbackResponseSchema.parse(reviewed.body).feedback
    expect(reviewedFeedback.status).toBe('REVIEWED')
    expect(reviewedFeedback.reviewedAt).not.toBeNull()
    expect(reviewedFeedback.archivedAt).toBeNull()

    const reviewedAgain = await api('POST', `/api/owner/feedback/${fbRef}/transition`, {
      cookie: adminCookie,
      body: { status: 'REVIEWED' },
    })
    expect(reviewedAgain.status).toBe(409)

    const archived = await api('POST', `/api/owner/feedback/${fbRef}/transition`, {
      cookie: adminCookie,
      body: { status: 'ARCHIVED' },
    })
    expect(archived.status, archived.text).toBe(200)
    const archivedFeedback = ownerFeedbackResponseSchema.parse(archived.body).feedback
    expect(archivedFeedback.status).toBe('ARCHIVED')
    expect(archivedFeedback.archivedAt).not.toBeNull()

    const afterArchived = await api('POST', `/api/owner/feedback/${fbRef}/transition`, {
      cookie: adminCookie,
      body: { status: 'REVIEWED' },
    })
    expect(afterArchived.status).toBe(409)

    const storedFeedback = await prisma.feedback.findUniqueOrThrow({ where: { publicRef: fbRef } })
    expect(storedFeedback.reviewedByUserId).toBe(owner.id)
    expect(storedFeedback.archivedAt).not.toBeNull()

    // Feedback was never published: the answer of the public receipt carries no
    // other author's data and there is no public feedback list.
    const publicList = await api('GET', '/api/feedback', { cookie: plainMember.cookie })
    expect(publicList.status).toBe(404)
  }, 60_000)
})
