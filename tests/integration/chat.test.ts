/**
 * Phase 14 acceptance suite: Duo and Squad real-time chat (P14.01-P14.05) over
 * the real socket transport.
 *
 * Two and four independent socket clients (members and guests) are matched by
 * the real matchmaking worker into real rooms, then exchange messages through
 * `room:send`, recover gaps with `room:resume`, type with `typing:start/stop`
 * and end rooms with `room:leave`, moderation penalties, reconnect timeouts
 * and blocks. Runs against the built `apps/api/dist/server.js` in a child
 * process on a free loopback port, backed by a throw-away PostgreSQL database
 * created by helpers/test-db.ts.
 *
 * Timing knobs of the child process: a fast matchmaking tick (120 ms), a long
 * widening delay (8 s), a short presence lease (4 s) + grace (1 s) and a short
 * reconnect grace (2 s) so a reconnect timeout can be observed in real time.
 * REDIS_URL is empty, so the in-process live state carries rooms, the bounded
 * chat buffer and typing markers. The development database is never touched.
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
  ROOM_TYPING_TTL_MS,
  friendActionResponseSchema,
  matchFoundEventSchema,
  matchmakingSnapshotSchema,
  moderationStateSchema,
  moderationWarningSchema,
  parseServerEnv,
  registerResponseSchema,
  roomEndedEventSchema,
  roomLeaveResultSchema,
  roomMessageEventSchema,
  roomResumeSchema,
  roomSendResultSchema,
  typingAckSchema,
  typingUpdateEventSchema,
  type FriendActionResponse,
  type MatchFoundEvent,
  type MatchmakingSnapshot,
  type ModerationState,
  type ModerationWarning,
  type RegisterResponse,
  type RoomEndedEvent,
  type RoomLeaveResult,
  type RoomMember,
  type RoomMessageEvent,
  type RoomResume,
  type RoomSendResult,
  type RoomType,
  type TypingAck,
  type TypingUpdateEvent,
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
const RECONNECT_GRACE_SECONDS = 2

/** Gaming/Music/Anime + #Gardening: every pair of these members scores 1.0 and any guest matches them. */
const SIMILAR = { interests: ['gaming', 'music', 'anime'], hobbies: ['#Gardening'] }
const ABUSE = 'fuck you' // abusive_language (moderation rule 1)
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

const unique = (): string => Math.random().toString(36).slice(2, 7).toUpperCase()

interface Member {
  publicRef: string
  nickname: string
  handle: string
  tag: string
  password: string
  cookie: string
}

async function createMember(
  nickname: string,
  options: {
    gender?: 'MALE' | 'FEMALE'
    profile?: { interests: string[]; hobbies: string[] }
  } = {},
): Promise<Member> {
  const password = `MuddyPass1${unique()}`
  const profile = options.profile ?? SIMILAR
  const registered = await api<RegisterResponse>('POST', '/api/auth/register', {
    body: withVerificationTicket(
      {
        nickname: nickname.slice(0, 20),
        password,
        gender: options.gender ?? 'MALE',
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
  const login = await api('POST', '/api/auth/login', {
    body: { handle: parsed.account.handle, password, rememberMe: false },
  })
  expect(login.status, login.text).toBe(200)
  const sessionCookie = cookiePair(login.cookies, 'gc_session') ?? ''
  expect(sessionCookie).not.toBe('')
  return {
    publicRef: parsed.account.publicRef,
    nickname: parsed.account.nickname,
    handle: parsed.account.handle,
    tag: parsed.account.handle.split('#')[1] ?? '',
    password,
    cookie: sessionCookie,
  }
}

interface Guest {
  readonly nickname: string
  readonly cookieHeader: string
}

async function createGuest(nickname: string): Promise<Guest> {
  const created = await api('POST', '/api/auth/guest', { body: { nickname } })
  expect(created.status, created.text).toBe(200)
  const guestCookie = cookiePair(created.cookies, 'gc_guest') ?? ''
  const browserCookie = cookiePair(created.cookies, 'gc_browser') ?? ''
  expect(guestCookie, 'guest cookie').not.toBe('')
  return { nickname, cookieHeader: [guestCookie, browserCookie].filter(Boolean).join('; ') }
}

// ---------------------------------------------------------------------------
// Socket helpers
// ---------------------------------------------------------------------------

interface MatchWaiter {
  resolve: (event: MatchFoundEvent) => void
  timer: NodeJS.Timeout
}

interface Tracker {
  created: RoomMessageEvent[]
  ended: RoomEndedEvent[]
  typing: TypingUpdateEvent[]
  warnings: ModerationWarning[]
  states: ModerationState[]
  /** Raw JSON of message/ended/warning events (privacy assertions). */
  raw: string[]
  matches: MatchFoundEvent[]
  waiters: MatchWaiter[]
  socket: Socket
}

const trackers = new WeakMap<Socket, Tracker>()
const openSockets: Socket[] = []

function trackerOf(socket: Socket): Tracker {
  const tracker = trackers.get(socket)
  if (!tracker) throw new Error('socket is not tracked')
  return tracker
}

function track(socket: Socket): Tracker {
  const tracker: Tracker = {
    created: [],
    ended: [],
    typing: [],
    warnings: [],
    states: [],
    raw: [],
    matches: [],
    waiters: [],
    socket,
  }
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
  socket.on('typing:update', (payload: TypingUpdateEvent) => {
    const parsed = typingUpdateEventSchema.safeParse(payload)
    if (parsed.success) tracker.typing.push(parsed.data)
  })
  socket.on('moderation:warning', (payload: ModerationWarning) => {
    tracker.raw.push(JSON.stringify(payload))
    const parsed = moderationWarningSchema.safeParse(payload)
    if (parsed.success) tracker.warnings.push(parsed.data)
  })
  socket.on('moderation:state', (payload: ModerationState) => {
    const parsed = moderationStateSchema.safeParse(payload)
    if (parsed.success) tracker.states.push(parsed.data)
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

async function join(socket: Socket, roomType: RoomType): Promise<Ack<MatchmakingSnapshot>> {
  const ack = await emitAck<MatchmakingSnapshot>(socket, 'queue:join', {
    requestId: nextRequestId('join'),
    roomType,
  })
  if (ack.ok) matchmakingSnapshotSchema.parse(ack.data)
  return ack
}

async function cancel(socket: Socket): Promise<Ack<MatchmakingSnapshot>> {
  return emitAck<MatchmakingSnapshot>(socket, 'queue:cancel', {
    requestId: nextRequestId('cancel'),
  })
}

async function snapshot(socket: Socket): Promise<MatchmakingSnapshot> {
  const ack = await emitAck<MatchmakingSnapshot>(socket, 'room:snapshot', {
    requestId: nextRequestId('snap'),
  })
  expect(ack.ok, JSON.stringify(ack)).toBe(true)
  if (!ack.ok) throw new Error('expected an ok snapshot acknowledgement')
  return matchmakingSnapshotSchema.parse(ack.data)
}

async function send(
  socket: Socket,
  roomId: string,
  clientMessageId: string,
  body: string,
): Promise<Ack<RoomSendResult>> {
  const ack = await emitAck<RoomSendResult>(socket, 'room:send', {
    requestId: nextRequestId('send'),
    idempotencyKey: nextRequestId('sendkey'),
    roomId,
    clientMessageId,
    body,
  })
  if (ack.ok) {
    expect(ack.data.roomId).toBe(roomId)
    expect(ack.data.messageId).toBe(clientMessageId)
    roomSendResultSchema.parse(ack.data)
  }
  return ack
}

async function resume(socket: Socket, roomId: string, afterSeq?: number): Promise<Ack<RoomResume>> {
  const ack = await emitAck<RoomResume>(socket, 'room:resume', {
    requestId: nextRequestId('resume'),
    roomId,
    ...(afterSeq !== undefined ? { afterSeq } : {}),
  })
  if (ack.ok) roomResumeSchema.parse(ack.data)
  return ack
}

function okResume(ack: Ack<RoomResume>): RoomResume {
  expect(ack.ok, JSON.stringify(ack)).toBe(true)
  if (!ack.ok) throw new Error('expected an ok resume acknowledgement')
  return ack.data
}

function okSend(ack: Ack<RoomSendResult>): RoomSendResult {
  expect(ack.ok, JSON.stringify(ack)).toBe(true)
  if (!ack.ok) throw new Error('expected an ok send acknowledgement')
  return ack.data
}

async function leave(socket: Socket, roomId: string): Promise<Ack<RoomLeaveResult>> {
  const ack = await emitAck<RoomLeaveResult>(socket, 'room:leave', {
    requestId: nextRequestId('leave'),
    idempotencyKey: nextRequestId('leavekey'),
    roomId,
  })
  if (ack.ok) roomLeaveResultSchema.parse(ack.data)
  return ack
}

async function typeEvent(
  socket: Socket,
  event: 'typing:start' | 'typing:stop',
  roomId: string,
): Promise<Ack<TypingAck>> {
  const ack = await emitAck<TypingAck>(socket, event, {
    requestId: nextRequestId(event === 'typing:start' ? 'typestart' : 'typestop'),
    roomId,
  })
  if (ack.ok) typingAckSchema.parse(ack.data)
  return ack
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

/** Joins every caller into `roomType` and waits for each one's `match:found`. */
async function matchAll(
  participants: ReadonlyArray<{ socket: Socket; label: string }>,
  roomType: RoomType,
): Promise<{ roomId: string; found: Map<string, MatchFoundEvent> }> {
  const pending = participants.map(({ socket, label }) => ({
    label,
    match: nextMatch(socket, 15_000),
  }))
  for (const { socket, label } of participants) {
    const ack = await join(socket, roomType)
    expect(ack.ok, `${label} queue:join: ${JSON.stringify(ack)}`).toBe(true)
  }
  const found = new Map<string, MatchFoundEvent>()
  for (const entry of pending) found.set(entry.label, await entry.match)
  const first = found.get(participants[0]?.label ?? '') ?? null
  if (!first) throw new Error('no match found')
  for (const event of found.values()) {
    expect(event.roomId).toBe(first.roomId)
    expect(event.roomType).toBe(roomType)
  }
  return { roomId: first.roomId, found }
}

/** Keys of a member view, sorted (to assert guests expose nothing extra). */
function keysOf(member: RoomMember): string[] {
  return Object.keys(member).sort()
}

function guestIdOf(member: RoomMember): string {
  if (member.kind !== 'guest') throw new Error('not a guest view')
  return member.guestId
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
// 1. Two members: real messages, labels, sequence numbers, idempotent retries
// ---------------------------------------------------------------------------

describe('Duo with two independent member clients', () => {
  it('exchanges real messages both ways with server sequence numbers, room labels and idempotent retries', async () => {
    const alex = await createMember(`Alex${unique()}`, { gender: 'MALE' })
    const nadia = await createMember(`Nadia${unique()}`, { gender: 'FEMALE' })
    const sockA = await connectSocket(alex.cookie)
    const sockB = await connectSocket(nadia.cookie)
    const tA = trackerOf(sockA)
    const tB = trackerOf(sockB)

    const { roomId, found } = await matchAll(
      [
        { socket: sockA, label: 'alex' },
        { socket: sockB, label: 'nadia' },
      ],
      'duo',
    )
    const eventA = found.get('alex')!
    const eventB = found.get('nadia')!

    // The server-filled member labels: nickname#TAG, university shorthand,
    // gender shorthand, department and presence-sharing flag (P14.02).
    // Each event's `self` is the recipient's own view; the peer's labels are
    // read from that recipient's `members` list.
    expect(eventA.self).toMatchObject({ kind: 'member', publicRef: alex.publicRef, gender: 'M' })
    const alexAsSeenByNadia = eventB.members.find(
      (member) => member.kind === 'member' && member.publicRef === alex.publicRef,
    )!
    const nadiaAsSeenByAlex = eventA.members.find(
      (member) => member.kind === 'member' && member.publicRef === nadia.publicRef,
    )!
    expect(alexAsSeenByNadia).toMatchObject({
      kind: 'member',
      publicRef: alex.publicRef,
      nickname: alex.nickname,
      tag: alex.tag,
      gender: 'M',
      showPresence: true,
    })
    expect(nadiaAsSeenByAlex).toMatchObject({
      kind: 'member',
      publicRef: nadia.publicRef,
      nickname: nadia.nickname,
      tag: nadia.tag,
      gender: 'F',
      showPresence: true,
    })
    if (nadiaAsSeenByAlex.kind === 'member') {
      expect(nadiaAsSeenByAlex.tag).toMatch(/^[A-Z0-9]{4}$/)
      expect(nadiaAsSeenByAlex.university).toBeTruthy()
      expect(nadiaAsSeenByAlex.department).toBeTruthy()
    }

    // A fresh room has an empty buffer and no typers.
    const initial = okResume(await resume(sockA, roomId, 0))
    expect(initial.messages).toEqual([])
    expect(initial.lastSeq).toBe(0)
    expect(initial.typing).toEqual([])
    expect(initial.self).toMatchObject({ kind: 'member', publicRef: alex.publicRef, tag: alex.tag })

    // Message 1: Alex -> both.
    const id1 = nextMessageId('alex')
    const ack1 = okSend(await send(sockA, roomId, id1, 'Hello from Alex'))
    expect(ack1.seq).toBe(1)
    const createdForB = await waitFor('B receives message 1', () =>
      tB.created.find((item) => item.messageId === id1),
    )
    expect(createdForB).toMatchObject({
      roomId,
      seq: 1,
      messageId: id1,
      body: 'Hello from Alex',
      sentAt: ack1.sentAt,
      sender: { kind: 'member', publicRef: alex.publicRef, nickname: alex.nickname, tag: alex.tag },
    })
    // The sender receives its own message too, with the same sequence number.
    await waitFor('A receives own message 1', () =>
      tA.created.find((item) => item.messageId === id1 && item.seq === 1),
    )

    // Idempotent retry with a NEW idempotency key but the SAME clientMessageId:
    // the server replays its first decision, assigns no new sequence number and
    // delivers nothing a second time.
    const retry = await send(sockA, roomId, id1, 'Hello from Alex')
    const replay = okSend(retry)
    expect(replay.seq).toBe(ack1.seq)
    expect(replay.sentAt).toBe(ack1.sentAt)
    await sleep(350)
    expect(tB.created.filter((item) => item.messageId === id1)).toHaveLength(1)
    expect(tB.created).toHaveLength(1)
    expect(tA.created.filter((item) => item.messageId === id1)).toHaveLength(1)

    // Message 2: Nadia -> both, including a non-BMP emoji kept intact.
    const id2 = nextMessageId('nadia')
    const body2 = 'Hi Alex \u{1F44B}'
    const ack2 = okSend(await send(sockB, roomId, id2, body2))
    expect(ack2.seq).toBe(2)
    const eventForA = await waitFor('A receives message 2', () =>
      tA.created.find((item) => item.messageId === id2),
    )
    expect(eventForA).toMatchObject({
      roomId,
      seq: 2,
      body: body2,
      sender: {
        kind: 'member',
        publicRef: nadia.publicRef,
        nickname: nadia.nickname,
        tag: nadia.tag,
        gender: 'F',
      },
    })

    // Resume returns the two messages oldest first for both members.
    const forA = okResume(await resume(sockA, roomId, 0))
    expect(forA.messages.map((m) => [m.seq, m.messageId])).toEqual([
      [1, id1],
      [2, id2],
    ])
    expect(forA.lastSeq).toBe(2)
    const afterTwo = okResume(await resume(sockB, roomId, 2))
    expect(afterTwo.messages).toEqual([])
    expect(afterTwo.lastSeq).toBe(2)

    // Malformed payloads are refused before anything is buffered or sent.
    const blank = await send(sockA, roomId, nextMessageId('bad'), '   ')
    expect(blank).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
    const extra = await emitAck(sockA, 'room:send', {
      requestId: nextRequestId('send'),
      roomId,
      clientMessageId: nextMessageId('bad'),
      body: 'hi',
      extra: true,
    })
    expect(extra).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
    const tooLong = await send(sockA, roomId, nextMessageId('bad'), 'x'.repeat(501))
    expect(tooLong).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
    await sleep(250)
    expect(tB.created).toHaveLength(2)
    expect(okResume(await resume(sockB, roomId, 0)).lastSeq).toBe(2)

    sockA.close()
    sockB.close()
  })
})

// ---------------------------------------------------------------------------
// 2. Ordering under concurrency + reconnect gap from the bounded buffer
// ---------------------------------------------------------------------------

describe('ordering and reconnection buffer', () => {
  it('keeps strictly increasing order under concurrent sends and fills a reconnect gap with room:resume', async () => {
    const carol = await createMember(`Carol${unique()}`)
    const dev = await createMember(`Dev${unique()}`)
    const sockC = await connectSocket(carol.cookie)
    let sockD = await connectSocket(dev.cookie)
    const tC = trackerOf(sockC)

    const { roomId } = await matchAll(
      [
        { socket: sockC, label: 'carol' },
        { socket: sockD, label: 'dev' },
      ],
      'duo',
    )

    // Message 1 is seen by Dev; then Dev's transport dies abruptly.
    const idOne = nextMessageId('carol')
    const idTwo = nextMessageId('carol')
    const idThree = nextMessageId('carol')
    expect(okSend(await send(sockC, roomId, idOne, 'one')).seq).toBe(1)
    await waitFor('Dev receives one', () => trackerOf(sockD).created.find((m) => m.seq === 1))
    abruptLoss(sockD)

    // Carol keeps talking while Dev is away: messages 2 and 3 land in the buffer.
    expect(okSend(await send(sockC, roomId, idTwo, 'two')).seq).toBe(2)
    expect(okSend(await send(sockC, roomId, idThree, 'three')).seq).toBe(3)
    const knownBySeq = new Map<number, { id: string; body: string }>([
      [1, { id: idOne, body: 'one' }],
      [2, { id: idTwo, body: 'two' }],
      [3, { id: idThree, body: 'three' }],
    ])

    // Dev reconnects on a NEW socket (same session) and resumes after seq 1.
    sockD = await connectSocket(dev.cookie)
    const gap = okResume(await resume(sockD, roomId, 1))
    expect(gap.messages.map((m) => [m.seq, m.body])).toEqual([
      [2, 'two'],
      [3, 'three'],
    ])
    expect(gap.lastSeq).toBe(3)
    expect(gap.self).toMatchObject({ kind: 'member', publicRef: dev.publicRef })
    expect(gap.room.roomId).toBe(roomId)
    expect(gap.room.members).toHaveLength(2)
    // Resuming from 0 returns the whole bounded buffer, oldest first.
    const whole = okResume(await resume(sockD, roomId, 0))
    expect(whole.messages.map((m) => m.seq)).toEqual([1, 2, 3])

    // Six concurrent sends (three per member): the per-room lock hands out
    // 4..9 exactly once, and both members observe the same strictly increasing order.
    const sentBodies = new Map<string, string>()
    const requests: Array<Promise<Ack<RoomSendResult>>> = []
    for (let round = 0; round < 3; round += 1) {
      const idC = nextMessageId('carol')
      const idD = nextMessageId('dev')
      sentBodies.set(idC, `carol-${round}`)
      sentBodies.set(idD, `dev-${round}`)
      requests.push(send(sockC, roomId, idC, `carol-${round}`))
      requests.push(send(sockD, roomId, idD, `dev-${round}`))
    }
    const acks = await Promise.all(requests)
    const seqById = new Map<string, number>()
    for (const ack of acks) {
      const data = okSend(ack)
      expect(seqById.has(data.messageId)).toBe(false)
      seqById.set(data.messageId, data.seq)
    }
    expect([...seqById.values()].sort((a, b) => a - b)).toEqual([4, 5, 6, 7, 8, 9])

    // Carol saw every message on the wire (1..9). Dev's reconnected socket
    // receives the six concurrent ones live (4..9); 1..3 came from room:resume.
    const tD = trackerOf(sockD)
    await waitFor(
      'both members receive the six concurrent messages',
      () => tC.created.length >= 9 && tD.created.length >= 6,
    )
    await sleep(200)
    expect(tC.created.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(tD.created.map((m) => m.seq)).toEqual([4, 5, 6, 7, 8, 9])
    // Carol saw 1..3 live before the burst; Dev's reconnected socket saw 4..9
    // live (1..3 reached Dev through room:resume above).
    for (const message of tC.created.slice(0, 3)) {
      expect(knownBySeq.get(message.seq)).toEqual({ id: message.messageId, body: message.body })
    }
    for (const message of [...tC.created.slice(3), ...tD.created]) {
      expect(seqById.get(message.messageId)).toBe(message.seq)
      expect(message.body).toBe(sentBodies.get(message.messageId))
    }
    // The buffered buffer agrees with what was delivered.
    const final = okResume(await resume(sockC, roomId, 3))
    expect(final.messages.map((m) => m.seq)).toEqual([4, 5, 6, 7, 8, 9])
    expect(final.lastSeq).toBe(9)

    sockC.close()
    sockD.close()
  })
})

// ---------------------------------------------------------------------------
// 3. Guest labels, typing start/stop, server expiry and send-clears-typing
// ---------------------------------------------------------------------------

describe('guest labels and typing indicators', () => {
  it('shows guests as nickname + Guest only, and expires typing after the server TTL', async () => {
    const host = await createMember(`Host${unique()}`, { gender: 'FEMALE' })
    const guest = await createGuest(`Guest${unique()}`)
    const sockH = await connectSocket(host.cookie)
    const sockG = await connectSocket(guest.cookieHeader)
    const tH = trackerOf(sockH)
    const tG = trackerOf(sockG)

    const { roomId, found } = await matchAll(
      [
        { socket: sockH, label: 'host' },
        { socket: sockG, label: 'guest' },
      ],
      'duo',
    )
    const eventG = found.get('guest')!
    const eventH = found.get('host')!

    // The guest view exposes exactly guestId, kind and nickname: no tag, no
    // university, no gender, no department, no presence flag (P14.02) - both
    // to the guest itself and to the member sharing the room.
    expect(keysOf(eventG.self)).toEqual(['guestId', 'kind', 'nickname'])
    expect(eventH.self).toMatchObject({ kind: 'member', publicRef: host.publicRef })
    const guestSeenByHost = eventH.members.find((member) => member.kind === 'guest')
    if (!guestSeenByHost) throw new Error('host view has no guest member')
    expect(keysOf(guestSeenByHost)).toEqual(['guestId', 'kind', 'nickname'])
    expect(guestIdOf(guestSeenByHost)).toBe(guestIdOf(eventG.self))
    // The member view still carries the room labels for the guest to see.
    const hostSeenByGuest = eventG.members.find((m) => m.kind === 'member')!
    expect(keysOf(hostSeenByGuest)).toEqual(
      [
        'avatarKey',
        'department',
        'gender',
        'kind',
        'nickname',
        'publicRef',
        'showPresence',
        'tag',
        'university',
      ].sort(),
    )
    expect(hostSeenByGuest).toMatchObject({ kind: 'member', gender: 'F', showPresence: true })

    // Guest -> member: the member receives the guest sender with only safe fields.
    const guestMsg = nextMessageId('guest')
    expect(okSend(await send(sockG, roomId, guestMsg, 'Hi from a guest')).seq).toBe(1)
    const guestCreated = await waitFor('host receives guest message', () =>
      tH.created.find((m) => m.messageId === guestMsg),
    )
    expect(guestCreated.sender).toEqual(guestSeenByHost)
    expect(keysOf(guestCreated.sender)).toEqual(['guestId', 'kind', 'nickname'])

    // Member -> guest: the guest receives the member sender with tag/university/gender.
    const hostMsg = nextMessageId('host')
    expect(okSend(await send(sockH, roomId, hostMsg, 'Welcome to the room')).seq).toBe(2)
    const hostCreated = await waitFor('guest receives host message', () =>
      tG.created.find((m) => m.messageId === hostMsg),
    )
    expect(hostCreated.sender).toMatchObject({
      kind: 'member',
      publicRef: host.publicRef,
      nickname: host.nickname,
      tag: host.tag,
      gender: 'F',
    })

    // Typing: the guest starts typing -> the host sees exactly the guest's nickname.
    const before = Date.now()
    const started = await typeEvent(sockG, 'typing:start', roomId)
    expect(started.ok).toBe(true)
    const seenByHost = await waitFor('host sees guest typing', () => {
      const last = tH.typing.at(-1)
      return last && last.typers.length > 0 ? last : undefined
    })
    expect(seenByHost.conversationRef).toBe(roomId)
    expect(seenByHost.typers).toEqual([guestSeenByHost.nickname])
    expect(seenByHost.expiresAt).toBeGreaterThan(before + ROOM_TYPING_TTL_MS - 1500)
    expect(seenByHost.expiresAt).toBeLessThanOrEqual(Date.now() + ROOM_TYPING_TTL_MS + 50)
    // A typist never sees itself: the guest's own view has an empty typer list.
    expect(tG.typing.at(-1)?.typers).toEqual([])
    // Resume while typing reports the active typer to the host and not to the guest.
    expect(okResume(await resume(sockH, roomId, 2)).typing).toEqual([guestSeenByHost.nickname])
    expect(okResume(await resume(sockG, roomId, 2)).typing).toEqual([])

    // typing:stop -> the host's indicator clears immediately.
    expect((await typeEvent(sockG, 'typing:stop', roomId)).ok).toBe(true)
    await waitFor('host sees typing stopped', () => tH.typing.at(-1)?.typers.length === 0)
    expect(okResume(await resume(sockH, roomId, 2)).typing).toEqual([])

    // Sending a message clears the sender's typing marker for peers.
    expect((await typeEvent(sockG, 'typing:start', roomId)).ok).toBe(true)
    await waitFor('host sees typing again', () => tH.typing.at(-1)?.typers.length === 1)
    const clearedId = nextMessageId('guest')
    expect(okSend(await send(sockG, roomId, clearedId, 'Done typing')).seq).toBe(3)
    await waitFor('host sees typing cleared by the sent message', () => {
      const last = tH.typing.at(-1)
      return last && last.typers.length === 0 && tH.created.some((m) => m.messageId === clearedId)
    })

    // Server-side expiry: the guest starts typing, never stops, and the host
    // still gets an empty update after ROOM_TYPING_TTL_MS (~5 s).
    const emptyUpdatesBefore = tH.typing.filter((u) => u.typers.length === 0).length
    expect((await typeEvent(sockG, 'typing:start', roomId)).ok).toBe(true)
    await waitFor('host sees final typing start', () => tH.typing.at(-1)?.typers.length === 1)
    const afterExpiry = await waitFor(
      'host sees typing expire',
      () => {
        const empties = tH.typing.filter((u) => u.typers.length === 0).length
        return empties > emptyUpdatesBefore ? tH.typing.at(-1) : undefined
      },
      ROOM_TYPING_TTL_MS + 4000,
    )
    expect(afterExpiry.typers).toEqual([])
    expect(okResume(await resume(sockH, roomId, 3)).typing).toEqual([])

    sockH.close()
    sockG.close()
  })
})

// ---------------------------------------------------------------------------
// 4. Moderation before broadcast: blocked text, fifth violation ends the Duo
// ---------------------------------------------------------------------------

describe('moderation inside rooms', () => {
  it('never broadcasts or buffers blocked text, and the fifth violation ends the Duo with room:ended penalty', async () => {
    const sender = await createMember(`Ifty${unique()}`)
    const partner = await createMember(`Mira${unique()}`, { gender: 'FEMALE' })
    const sockS = await connectSocket(sender.cookie)
    const sockP = await connectSocket(partner.cookie)
    const tS = trackerOf(sockS)
    const tP = trackerOf(sockP)

    const { roomId } = await matchAll(
      [
        { socket: sockS, label: 'sender' },
        { socket: sockP, label: 'partner' },
      ],
      'duo',
    )

    // Allowed text goes through and is buffered.
    const cleanId = nextMessageId('clean')
    expect(okSend(await send(sockS, roomId, cleanId, 'Good evening')).seq).toBe(1)
    await waitFor('partner receives clean message', () =>
      tP.created.find((m) => m.messageId === cleanId),
    )

    // Violation 1: blocked. Only the sender learns about it (warning + state).
    const abuse1 = nextMessageId('abuse')
    const blocked1 = await send(sockS, roomId, abuse1, ABUSE)
    expect(blocked1).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
    const warning = await waitFor('sender gets a private warning', () =>
      tS.warnings.find((w) => w.messageId === abuse1),
    )
    expect(warning).toMatchObject({
      messageId: abuse1,
      ruleCode: 'abusive_language',
      lifelinesRemaining: 3,
      finalWarning: false,
    })
    await waitFor('sender gets the moderation state', () =>
      tS.states.find((s) => s.lifelinesRemaining === 3),
    )

    // Nothing about the rejected text reaches the partner, the buffer or the logs.
    await sleep(350)
    expect(tP.created).toHaveLength(1)
    expect(tP.warnings).toHaveLength(0)
    expect(tP.raw.some((raw) => raw.toLowerCase().includes('fuck'))).toBe(false)
    const partnerBuffer = okResume(await resume(sockP, roomId, 0))
    expect(partnerBuffer.messages.map((m) => m.body)).toEqual(['Good evening'])
    expect(partnerBuffer.lastSeq).toBe(1)
    // The sender's own buffer does not contain the rejected draft either.
    expect(okResume(await resume(sockS, roomId, 0)).messages.map((m) => m.body)).toEqual([
      'Good evening',
    ])
    // Retrying the same blocked message id replays the same refusal and uses no
    // extra lifeline: every warning for that id still reports 3 left.
    const replayBlocked = await send(sockS, roomId, abuse1, ABUSE)
    expect(replayBlocked).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
    await sleep(250)
    const warningsForAbuse1 = tS.warnings.filter((w) => w.messageId === abuse1)
    expect(warningsForAbuse1.length).toBeGreaterThanOrEqual(1)
    expect(warningsForAbuse1.every((w) => w.lifelinesRemaining === 3)).toBe(true)
    expect(
      tS.states.filter((state) => state.lifelinesRemaining === 3).length,
    ).toBeGreaterThanOrEqual(1)
    // The replay never consumes another lifeline: no state below 3 ever arrives
    // before the second, distinct violation.
    expect(tS.states.every((state) => state.lifelinesRemaining >= 3)).toBe(true)
    expect(okResume(await resume(sockS, roomId, 0)).lastSeq).toBe(1)

    // Violations 2, 3 and 4: blocked, lifelines fall to 2, 1, 0 (finalWarning on the 4th).
    for (const expectedRemaining of [2, 1, 0]) {
      const id = nextMessageId('abuse')
      const ack = await send(sockS, roomId, id, ABUSE)
      expect(ack).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
      const w = await waitFor(`warning with ${expectedRemaining} lifelines`, () =>
        tS.warnings.find(
          (item) => item.messageId === id && item.lifelinesRemaining === expectedRemaining,
        ),
      )
      expect(w.finalWarning).toBe(expectedRemaining === 0)
    }
    expect(okResume(await resume(sockS, roomId, 0)).lastSeq).toBe(1)

    // Violation 5: the penalty applies, the sender is evicted and the Duo ends
    // for the partner with reason `penalty` and nobody to blame.
    const abuse5 = nextMessageId('abuse')
    const penalty = await send(sockS, roomId, abuse5, ABUSE)
    expect(penalty).toMatchObject({ ok: false, error: { code: 'PENALTY_ACTIVE' } })
    const ended = await waitFor('partner receives room:ended penalty', () =>
      tP.ended.find((event) => event.roomId === roomId),
    )
    expect(ended).toMatchObject({ roomId, reason: 'penalty', by: null })
    expect(Number.isNaN(Date.parse(ended.at))).toBe(false)
    await waitFor('sender state is penalized', () =>
      tS.states.find((state) => state.status === 'penalized'),
    )

    // Room teardown: both snapshots are idle and the buffer is gone for everyone.
    await waitFor('partner snapshot is idle', async () => {
      const snap = await snapshot(sockP)
      return snap.state === 'idle' ? snap : undefined
    })
    expect((await snapshot(sockS)).state).toBe('idle')
    expect(await resume(sockP, roomId, 0)).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })
    expect(await resume(sockS, roomId, 0)).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })
    expect(await send(sockP, roomId, nextMessageId('late'), 'anyone there?')).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })
    expect(await leave(sockP, roomId)).toMatchObject({ ok: true, data: { roomId, ended: true } })
    // The penalized member cannot queue again while the penalty runs.
    const requeue = await join(sockS, 'duo')
    expect(requeue).toMatchObject({ ok: false, error: { code: 'PENALTY_ACTIVE' } })

    // A replayed penalty message id never evicts or notifies a second time:
    // membership is verified first, and the evicted sender is no longer a
    // member of the dissolved room, so the replay is refused as unavailable.
    const replayPenalty = await send(sockS, roomId, abuse5, ABUSE)
    expect(replayPenalty).toMatchObject({ ok: false, error: { code: 'ROOM_UNAVAILABLE' } })
    await sleep(400)
    expect(tP.ended.filter((event) => event.roomId === roomId)).toHaveLength(1)
    expect((await snapshot(sockS)).state).toBe('idle')

    // The partner was not penalized: a fresh search is possible right away.
    const partnerRequeue = await join(sockP, 'duo')
    expect(partnerRequeue.ok, JSON.stringify(partnerRequeue)).toBe(true)
    await cancel(sockP)

    sockS.close()
    sockP.close()
  })
})

// ---------------------------------------------------------------------------
// 5. Authorization: only current members can touch a room
// ---------------------------------------------------------------------------

describe('room authorization', () => {
  it('refuses non-members, wrong room ids, anonymous sockets and malformed payloads without leaking anything', async () => {
    const jay = await createMember(`Jay${unique()}`)
    const kim = await createMember(`Kim${unique()}`)
    const outsider = await createMember(`Out${unique()}`)
    const sockJ = await connectSocket(jay.cookie)
    const sockK = await connectSocket(kim.cookie)
    const sockL = await connectSocket(outsider.cookie)
    const anon = await connectSocket(undefined)
    const tJ = trackerOf(sockJ)
    const tK = trackerOf(sockK)
    const tL = trackerOf(sockL)

    const { roomId } = await matchAll(
      [
        { socket: sockJ, label: 'jay' },
        { socket: sockK, label: 'kim' },
      ],
      'duo',
    )
    const secretId = nextMessageId('jay')
    expect(okSend(await send(sockJ, roomId, secretId, 'private line')).seq).toBe(1)
    await waitFor('kim receives private line', () =>
      tK.created.find((m) => m.messageId === secretId),
    )

    // The outsider is not in the room: resume, send and typing all refuse with
    // the same ROOM_UNAVAILABLE a made-up room id would get.
    expect(await resume(sockL, roomId, 0)).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })
    expect(await send(sockL, roomId, nextMessageId('out'), 'let me in')).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })
    expect(await typeEvent(sockL, 'typing:start', roomId)).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })
    const madeUp = '00000000-0000-4000-8000-000000000000'
    expect(await resume(sockL, madeUp, 0)).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })
    // A member who IS in a room, but names another room, is refused too.
    expect(await resume(sockJ, madeUp, 0)).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })
    expect(await send(sockJ, madeUp, nextMessageId('jay'), 'wrong room')).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })

    // An outsider's room:leave is an honest idempotent no-op: it never ends
    // somebody else's room.
    expect(await leave(sockL, roomId)).toMatchObject({ ok: true, data: { roomId, ended: true } })
    await sleep(350)
    expect(tJ.ended).toHaveLength(0)
    expect(tK.ended).toHaveLength(0)
    const stillThere = okResume(await resume(sockK, roomId, 0))
    expect(stillThere.messages.map((m) => m.body)).toEqual(['private line'])
    expect((await snapshot(sockJ)).state).toBe('in_room')
    // The outsider received nothing about the room it tried to reach.
    expect(tL.created).toHaveLength(0)
    expect(tL.ended).toHaveLength(0)
    expect(tL.typing).toHaveLength(0)
    // No typing leak: the refused typing:start never reached the real members.
    expect(tJ.typing).toHaveLength(0)
    expect(tK.typing).toHaveLength(0)

    // Anonymous sockets are refused with UNAUTHORIZED.
    expect(await resume(anon, roomId, 0)).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHORIZED' },
    })
    expect(await send(anon, roomId, nextMessageId('anon'), 'hello?')).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHORIZED' },
    })
    expect(await typeEvent(anon, 'typing:start', roomId)).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHORIZED' },
    })

    // Malformed payloads are VALIDATION_ERROR before any membership lookup.
    expect(
      await emitAck(sockJ, 'room:resume', {
        requestId: nextRequestId('resume'),
        roomId,
        afterSeq: -1,
      }),
    ).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR' },
    })
    expect(await emitAck(sockJ, 'room:leave', { roomId: 42 })).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR' },
    })
    expect(await emitAck(sockJ, 'typing:start', { roomId: '' })).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR' },
    })

    sockJ.close()
    sockK.close()
    sockL.close()
    anon.close()
  })
})

// ---------------------------------------------------------------------------
// 6. Leave policy in a Squad of four: ends for all, buffer cleared, rematch is fresh
// ---------------------------------------------------------------------------

describe('Squad of four and the default leave policy', () => {
  it('ends a four-person Squad for everyone on a confirmed leave and matches the fresh search into an empty room', async () => {
    const nabil = await createMember(`Nabil${unique()}`)
    const nusrat = await createMember(`Nusrat${unique()}`, { gender: 'FEMALE' })
    const guestOne = await createGuest(`GHost${unique()}`)
    const guestTwo = await createGuest(`GByte${unique()}`)

    const sockN1 = await connectSocket(nabil.cookie)
    const sockN2 = await connectSocket(nusrat.cookie)
    const sockG1 = await connectSocket(guestOne.cookieHeader)
    const sockG2 = await connectSocket(guestTwo.cookieHeader)
    const sockets = [sockN1, sockN2, sockG1, sockG2]
    const trackers = sockets.map((socket) => trackerOf(socket))
    const [tN1, tN2, tG1, tG2] = trackers as [Tracker, Tracker, Tracker, Tracker]

    const { roomId, found } = await matchAll(
      [
        { socket: sockN1, label: 'nabil' },
        { socket: sockN2, label: 'nusrat' },
        { socket: sockG1, label: 'guest1' },
        { socket: sockG2, label: 'guest2' },
      ],
      'squad',
    )
    // Four members, each with their own self view; guests expose only three fields.
    for (const [label, event] of found) {
      expect(event.members, label).toHaveLength(4)
      if (event.self.kind === 'guest')
        expect(keysOf(event.self)).toEqual(['guestId', 'kind', 'nickname'])
      else expect(event.self).toMatchObject({ kind: 'member', showPresence: true })
    }
    const guest1Id = guestIdOf(found.get('guest1')!.self)
    const guest2Id = guestIdOf(found.get('guest2')!.self)

    // One real message from each of the four (two members, two guests).
    const ids = [nextMessageId('n1'), nextMessageId('n2'), nextMessageId('g1'), nextMessageId('g2')]
    const bodies = ['Squad roll call', 'Present!', 'Guest one here', 'Guest two here']
    const senders = [sockN1, sockN2, sockG1, sockG2]
    for (let i = 0; i < 4; i += 1) {
      const data = okSend(await send(senders[i]!, roomId, ids[i]!, bodies[i]!))
      expect(data.seq).toBe(i + 1)
    }
    await waitFor('everyone receives all four messages', () =>
      trackers.every((tracker) => tracker.created.length >= 4),
    )
    // Every client sees all four in the same sequence order.
    for (const tracker of trackers) {
      expect(tracker.created.slice(0, 4).map((m) => m.seq)).toEqual([1, 2, 3, 4])
      expect(tracker.created.slice(0, 4).map((m) => m.body)).toEqual(bodies)
    }
    // Guest senders carry the guest-only view; member senders carry their labels.
    const fromGuest = tN1.created.find((m) => m.messageId === ids[2])!
    expect(fromGuest.sender).toMatchObject({
      kind: 'guest',
      guestId: guest1Id,
      nickname: guestOne.nickname,
    })
    expect(keysOf(fromGuest.sender)).toEqual(['guestId', 'kind', 'nickname'])
    const fromMember = tG1.created.find((m) => m.messageId === ids[0])!
    expect(fromMember.sender).toMatchObject({
      kind: 'member',
      publicRef: nabil.publicRef,
      tag: nabil.tag,
      showPresence: true,
    })
    expect(keysOf(fromMember.sender)).toEqual(
      [
        'avatarKey',
        'department',
        'gender',
        'kind',
        'nickname',
        'publicRef',
        'showPresence',
        'tag',
        'university',
      ].sort(),
    )
    expect(guest2Id).toBeTruthy()
    expect(fromGuest.sender.kind === 'guest' ? fromGuest.sender.guestId : '').not.toBe(guest2Id)

    // Nabil leaves: the room ends for the other three right away.
    const left = await leave(sockN1, roomId)
    expect(left).toMatchObject({ ok: true, data: { roomId, ended: true } })
    for (const tracker of [tN2, tG1, tG2]) {
      const ended = await waitFor('remaining member receives room:ended left', () =>
        tracker.ended.find((event) => event.roomId === roomId),
      )
      expect(ended.reason).toBe('left')
      expect(ended.by).toMatchObject({
        kind: 'member',
        publicRef: nabil.publicRef,
        nickname: nabil.nickname,
        tag: nabil.tag,
      })
    }
    // The default leave policy notifies the peers, not the leaver, and records no
    // old room as still open for anyone: every snapshot is idle.
    expect(tN1.ended.filter((event) => event.roomId === roomId)).toHaveLength(0)
    for (const socket of sockets) {
      await waitFor('snapshot is idle after leave', async () => {
        const snap = await snapshot(socket)
        return snap.state === 'idle' ? snap : undefined
      })
    }

    // No transcript survives the room lifetime: for the two members and both
    // guests the old room id is gone from resume and send.
    for (const socket of sockets) {
      expect(await resume(socket, roomId, 0)).toMatchObject({
        ok: false,
        error: { code: 'ROOM_UNAVAILABLE' },
      })
      expect(await send(socket, roomId, nextMessageId('gone'), 'still there?')).toMatchObject({
        ok: false,
        error: { code: 'ROOM_UNAVAILABLE' },
      })
      expect(await typeEvent(socket, 'typing:start', roomId)).toMatchObject({
        ok: false,
        error: { code: 'ROOM_UNAVAILABLE' },
      })
    }

    // Fresh search: all four queue again and land in a NEW room with an empty buffer.
    const rematch = await matchAll(
      [
        { socket: sockN1, label: 'nabil' },
        { socket: sockN2, label: 'nusrat' },
        { socket: sockG1, label: 'guest1' },
        { socket: sockG2, label: 'guest2' },
      ],
      'squad',
    )
    expect(rematch.roomId).not.toBe(roomId)
    for (const socket of sockets) {
      const fresh = okResume(await resume(socket, rematch.roomId, 0))
      expect(fresh.messages).toEqual([])
      expect(fresh.lastSeq).toBe(0)
      expect(fresh.typing).toEqual([])
      expect(fresh.room.roomId).toBe(rematch.roomId)
      expect(fresh.room.members).toHaveLength(4)
    }
    // The old room id is still closed after the rematch.
    expect(await resume(sockN1, roomId, 0)).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })

    for (const socket of sockets) socket.close()
  })
})

// ---------------------------------------------------------------------------
// 7. Reconnect timeout: an absent member ends the room instead of holding a seat
// ---------------------------------------------------------------------------

describe('reconnect timeout', () => {
  it('ends the room with reason timeout when a member never returns; no guest transcript survives', async () => {
    const peer = await createMember(`Peer${unique()}`)
    const guest = await createGuest(`Drift${unique()}`)
    const sockP = await connectSocket(peer.cookie)
    const sockG = await connectSocket(guest.cookieHeader)
    const tP = trackerOf(sockP)

    const { roomId } = await matchAll(
      [
        { socket: sockP, label: 'peer' },
        { socket: sockG, label: 'guest' },
      ],
      'duo',
    )
    const msgId = nextMessageId('peer')
    expect(okSend(await send(sockP, roomId, msgId, 'before the drop')).seq).toBe(1)
    await waitFor('guest receives message', () =>
      trackerOf(sockG).created.find((m) => m.messageId === msgId),
    )
    expect(okResume(await resume(sockG, roomId, 0)).messages).toHaveLength(1)

    // The guest vanishes without a goodbye and never comes back in time.
    abruptLoss(sockG)
    sockG.close()

    // Presence lease (4 s) + grace (1 s) + reconnect grace (2 s) + tick: the
    // room ends for the member with reason `timeout` and nobody to blame.
    const ended = await waitFor(
      'peer receives room:ended timeout',
      () => tP.ended.find((event) => event.roomId === roomId),
      25_000,
    )
    expect(ended.reason).toBe('timeout')
    expect(ended.by).toBeNull()

    // Room and buffer are gone: the member's snapshot is idle, resume fails and
    // nothing of the guest's conversation survives anywhere.
    const snap = await snapshot(sockP)
    expect(snap.state).toBe('idle')
    expect(await resume(sockP, roomId, 0)).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })
    // The guest returning on a new socket finds no room and no history either.
    const sockG2 = await connectSocket(guest.cookieHeader)
    expect((await snapshot(sockG2)).state).toBe('idle')
    expect(await resume(sockG2, roomId, 0)).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })
    // The member was never silently given a replacement partner: the old room
    // id stays closed, and a fresh search starts from the queue.
    expect((await snapshot(sockP)).room).toBeNull()
    const requeue = await join(sockP, 'duo')
    expect(requeue.ok, JSON.stringify(requeue)).toBe(true)
    if (requeue.ok) expect(requeue.data.state).toBe('queued')
    await cancel(sockP)

    sockP.close()
    sockG2.close()
  }, 45_000)
})

// ---------------------------------------------------------------------------
// 8. Block separation: sharing a room ends at once, blocking elsewhere does not
// ---------------------------------------------------------------------------

describe('block separation', () => {
  it('ends the shared room for everyone when a member blocks a roommate, without revealing the blocker, and leaves other rooms alone', async () => {
    const riya = await createMember(`Riya${unique()}`, { gender: 'FEMALE' })
    const sami = await createMember(`Sami${unique()}`)
    const tania = await createMember(`Tania${unique()}`, { gender: 'FEMALE' })
    const sockR = await connectSocket(riya.cookie)
    const sockS = await connectSocket(sami.cookie)
    const sockT = await connectSocket(tania.cookie)
    const tR = trackerOf(sockR)
    const tS = trackerOf(sockS)

    const { roomId } = await matchAll(
      [
        { socket: sockR, label: 'riya' },
        { socket: sockS, label: 'sami' },
      ],
      'duo',
    )

    // Blocking someone OUTSIDE the room changes nothing for the room: Tania
    // blocks Riya, who is in a room with Sami; Riya and Sami keep chatting.
    const outsideBlock = await api<FriendActionResponse>('POST', '/api/blocks', {
      cookie: tania.cookie,
      body: { ref: riya.publicRef },
    })
    expect(outsideBlock.status, outsideBlock.text).toBe(200)
    expect(friendActionResponseSchema.parse(outsideBlock.body).action).toBe('BLOCKED')
    await sleep(500)
    expect(tR.ended).toHaveLength(0)
    expect(tS.ended).toHaveLength(0)
    const roomStillOpen = okSend(await send(sockR, roomId, nextMessageId('riya'), 'still here'))
    expect(roomStillOpen.seq).toBe(1)
    await waitFor('sami receives message after unrelated block', () =>
      tS.created.find((m) => m.seq === 1),
    )

    // Riya now blocks Sami, a member of her own room: the room ends for
    // everyone at once with reason `blocked`, and the buffer is deleted.
    const sharedBlock = await api<FriendActionResponse>('POST', '/api/blocks', {
      cookie: riya.cookie,
      body: { ref: sami.publicRef },
    })
    expect(sharedBlock.status, sharedBlock.text).toBe(200)
    expect(friendActionResponseSchema.parse(sharedBlock.body).action).toBe('BLOCKED')

    const riyaNotice = await waitFor('blocker gets room:ended blocked naming herself', () =>
      tR.ended.find((event) => event.roomId === roomId),
    )
    expect(riyaNotice.reason).toBe('blocked')
    expect(riyaNotice.by).toMatchObject({ kind: 'member', publicRef: riya.publicRef })

    const samiNotice = await waitFor('blocked member gets the neutral room:ended blocked', () =>
      tS.ended.find((event) => event.roomId === roomId),
    )
    expect(samiNotice.reason).toBe('blocked')
    // Privacy: the notice sent to the other side never names who blocked whom.
    expect(samiNotice.by).toBeNull()
    const samiRaw = tS.raw.filter((raw) => raw.includes('"reason":"blocked"'))
    expect(samiRaw).toHaveLength(1)
    expect(samiRaw[0]).not.toContain(riya.nickname)
    expect(samiRaw[0]).not.toContain(riya.tag)

    // Both are out of the room, and the transcript is gone for both.
    for (const socket of [sockR, sockS]) {
      await waitFor('snapshot is idle after block', async () => {
        const snap = await snapshot(socket)
        return snap.state === 'idle' ? snap : undefined
      })
      expect(await resume(socket, roomId, 0)).toMatchObject({
        ok: false,
        error: { code: 'ROOM_UNAVAILABLE' },
      })
    }
    expect(await send(sockS, roomId, nextMessageId('sami'), 'hello?')).toMatchObject({
      ok: false,
      error: { code: 'ROOM_UNAVAILABLE' },
    })

    sockR.close()
    sockS.close()
    sockT.close()
  })
})
