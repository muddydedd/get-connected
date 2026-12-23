/**
 * Phase 13 acceptance suite: the moderation gate, lifelines, the penalty and
 * appeals (P13.01-P13.05).
 *
 * Runs against the built `apps/api/dist/server.js` in a child process on a free
 * loopback port, backed by a throw-away PostgreSQL database created by
 * helpers/test-db.ts. The gate is exercised through the REAL socket transport
 * (`chat:send`, `moderation:sync`, `queue:join`, `room:snapshot`, `match:found`)
 * and the real HTTP routes (`/api/moderation/state`, `/api/moderation/appeal`).
 *
 * The default API process uses the production penalty length (600 s). The
 * final group restarts it with a six-second penalty so the real deadline
 * (blocked while it runs, restored after it ends) can be observed in real
 * time; the controlled-clock 599 s / 600 s boundary is covered exactly in
 * apps/api/src/moderation/service.test.ts.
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
  CHAT_SPAM_WINDOW_SECONDS,
  MODERATION_RULE_LABELS,
  MODERATION_RULES_VERSION,
  PENALTY_SECONDS,
  chatMessageEventSchema,
  matchFoundEventSchema,
  moderationAppealResponseSchema,
  moderationStateSchema,
  moderationWarningSchema,
  parseServerEnv,
  registerResponseSchema,
  type ChatMessageEvent,
  type ChatSendResult,
  type MatchFoundEvent,
  type ModerationState,
  type ModerationWarning,
  type RegisterResponse,
  type RoomType,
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
/** Penalty length of the restarted API in the real-deadline group. */
const SHORT_PENALTY_SECONDS = 6

interface Profile {
  interests: string[]
  hobbies: string[]
}

/** Every pair of these members (and any guest) scores 1.0 in Duo. */
const SIMILAR: Profile = { interests: ['gaming', 'music', 'anime'], hobbies: ['#Gardening'] }

let database: IsolatedDatabase
let prisma: PrismaClient
let apiProcess: ChildProcess | undefined
let baseUrl = ''
/** Accumulated API process output across restarts (privacy assertions). */
let apiLogs = ''

interface ApiResult<T = Record<string, unknown>> {
  status: number
  text: string
  body: T
  cookies: string[]
  headers: Headers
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
  options: { cookie?: string; body?: unknown; csrf?: boolean } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {}
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  if (options.cookie) headers.cookie = options.cookie
  if (method !== 'GET' && options.csrf !== false) {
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
    headers: response.headers,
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

/** A second independent session (another tab / device) for the same member. */
async function loginAgain(member: Member): Promise<string> {
  const login = await api('POST', '/api/auth/login', {
    body: { handle: member.handle, password: member.password, rememberMe: false },
  })
  expect(login.status, login.text).toBe(200)
  const sessionCookie = cookiePair(login.cookies, 'gc_session') ?? ''
  return `gc_session=${sessionCookie.slice('gc_session='.length)}`
}

interface GuestSession {
  guestCookie: string
  browserCookie: string
  /** Both cookies as a single Cookie header value. */
  cookieHeader: string
}

async function createGuest(nickname = 'NightOwl', browserCookie?: string): Promise<GuestSession> {
  const created = await api('POST', '/api/auth/guest', {
    body: { nickname },
    ...(browserCookie ? { cookie: browserCookie } : {}),
  })
  expect(created.status, created.text).toBe(200)
  const guestCookie = cookiePair(created.cookies, 'gc_guest') ?? ''
  const issuedBrowser = cookiePair(created.cookies, 'gc_browser')
  const browser = issuedBrowser ?? browserCookie ?? ''
  expect(guestCookie, 'guest cookie').not.toBe('')
  expect(browser, 'browser cookie').not.toBe('')
  return {
    guestCookie,
    browserCookie: browser,
    cookieHeader: `${guestCookie}; ${browser}`,
  }
}

// ---------------------------------------------------------------------------
// Socket helpers
// ---------------------------------------------------------------------------

const NO_ACK: AckErr = {
  ok: false,
  error: { code: 'NO_ACK', message: 'no acknowledgement', requestId: '', retryable: false },
}

interface ModerationTracker {
  messages: ChatMessageEvent[]
  warnings: ModerationWarning[]
  states: ModerationState[]
  /** Raw JSON of every received event (privacy assertions). */
  raw: string[]
}

const trackers = new WeakMap<Socket, ModerationTracker>()
const matchEvents = new WeakMap<Socket, MatchFoundEvent[]>()

function trackerOf(socket: Socket): ModerationTracker {
  const tracker = trackers.get(socket)
  if (!tracker) throw new Error('socket is not tracked for moderation events')
  return tracker
}

/** Starts recording moderation and chat events (and raw payload strings). */
function track(socket: Socket): ModerationTracker {
  const tracker: ModerationTracker = { messages: [], warnings: [], states: [], raw: [] }
  trackers.set(socket, tracker)
  matchEvents.set(socket, [])
  socket.on('chat:message', (payload: ChatMessageEvent) => {
    tracker.raw.push(JSON.stringify(payload))
    // Rejected text must NEVER arrive at a peer: parse before recording.
    const parsed = chatMessageEventSchema.safeParse(payload)
    if (parsed.success) tracker.messages.push(parsed.data)
  })
  socket.on('moderation:warning', (payload: ModerationWarning) => {
    tracker.raw.push(JSON.stringify(payload))
    const parsed = moderationWarningSchema.safeParse(payload)
    if (parsed.success) tracker.warnings.push(parsed.data)
  })
  socket.on('moderation:state', (payload: ModerationState) => {
    tracker.raw.push(JSON.stringify(payload))
    const parsed = moderationStateSchema.safeParse(payload)
    if (parsed.success) tracker.states.push(parsed.data)
  })
  socket.on('match:found', (payload: MatchFoundEvent) => {
    matchEvents.get(socket)?.push(payload)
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

let messageCounter = 0
/** A unique, contract-valid client message id (`[A-Za-z0-9._:-]{8,64}`). */
function nextMessageId(prefix = 'msg'): string {
  messageCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${String(messageCounter).padStart(4, '0')}`
}

async function join(socket: Socket, roomType: RoomType): Promise<Ack<unknown>> {
  return emitAck(socket, 'queue:join', {
    requestId: nextRequestId('join'),
    roomType,
  })
}

async function cancel(socket: Socket): Promise<Ack<unknown>> {
  return emitAck(socket, 'queue:cancel', { requestId: nextRequestId('cancel') })
}

async function snapshot(socket: Socket): Promise<Ack<unknown>> {
  return emitAck(socket, 'room:snapshot', { requestId: nextRequestId('snap') })
}

/** Reads the caller's own moderation state through the socket sync route. */
async function syncModeration(socket: Socket): Promise<Ack<ModerationState>> {
  const ack = await emitAck<ModerationState>(socket, 'moderation:sync', {
    requestId: nextRequestId('mod'),
  })
  if (ack.ok) moderationStateSchema.parse(ack.data)
  return ack
}

/** Sends one chat message through the moderated socket path. */
async function send(
  socket: Socket,
  roomId: string,
  clientMessageId: string,
  body: string,
): Promise<Ack<ChatSendResult>> {
  const ack = await emitAck<ChatSendResult>(socket, 'chat:send', {
    requestId: nextRequestId('chat'),
    roomId,
    clientMessageId,
    body,
  })
  if (ack.ok) {
    expect(ack.data).toMatchObject({ roomId, messageId: clientMessageId })
  }
  return ack
}

interface MatchResult {
  roomId: string
  first: MatchFoundEvent
  second: MatchFoundEvent
}

/** Queues two connected sockets into one committed room and returns the match. */
async function matchTogether(
  first: Socket,
  second: Socket,
  roomType: RoomType = 'duo',
): Promise<MatchResult> {
  const eventsFirst = matchEvents.get(first) ?? []
  const eventsSecond = matchEvents.get(second) ?? []
  const before = { first: eventsFirst.length, second: eventsSecond.length }
  const joinedFirst = await join(first, roomType)
  expect(joinedFirst.ok, JSON.stringify(joinedFirst)).toBe(true)
  const joinedSecond = await join(second, roomType)
  expect(joinedSecond.ok, JSON.stringify(joinedSecond)).toBe(true)
  const [eventFirst, eventSecond] = await waitFor('match:found on both sockets', () => {
    const a = eventsFirst[before.first]
    const b = eventsSecond[before.second]
    return a && b ? ([a, b] as const) : null
  })
  matchFoundEventSchema.parse(eventFirst)
  matchFoundEventSchema.parse(eventSecond)
  expect(eventFirst.roomId).toBe(eventSecond.roomId)
  // Forget consumed events so a later re-match starts from a clean slate.
  eventsFirst.splice(0, before.first + 1)
  eventsSecond.splice(0, before.second + 1)
  return { roomId: eventFirst.roomId, first: eventFirst, second: eventSecond }
}

async function currentRoomId(socket: Socket): Promise<string> {
  const ack = await snapshot(socket)
  expect(ack.ok, JSON.stringify(ack)).toBe(true)
  const data = ack.ok ? (ack.data as { state: string; room: { roomId: string } | null }) : null
  expect(data?.state).toBe('in_room')
  if (!data?.room) throw new Error('expected an active room')
  return data.room.roomId
}

async function snapshotState(socket: Socket): Promise<string> {
  const ack = await snapshot(socket)
  expect(ack.ok, JSON.stringify(ack)).toBe(true)
  return ack.ok ? (ack.data as { state: string }).state : 'no_ack'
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
    await sleep(40)
  }
  throw new Error(`Timed out waiting for ${label}${last ? `: ${String(last)}` : ''}`)
}

/** Waits until the socket has received a private warning for `messageId`. */
function waitWarning(
  socket: Socket,
  messageId: string,
  timeoutMs = 7000,
): Promise<ModerationWarning> {
  const tracker = trackerOf(socket)
  return waitFor(
    `moderation:warning for ${messageId}`,
    () => tracker.warnings.findLast((warning) => warning.messageId === messageId),
    timeoutMs,
  )
}

/** Waits until the socket has received a state event satisfying `predicate`. */
function waitState(
  socket: Socket,
  label: string,
  predicate: (state: ModerationState) => boolean,
  timeoutMs = 7000,
): Promise<ModerationState> {
  const tracker = trackerOf(socket)
  return waitFor(`moderation:state (${label})`, () => tracker.states.findLast(predicate), timeoutMs)
}

// ---------------------------------------------------------------------------
// Chat phrases used throughout (kept together for the privacy assertion)
// ---------------------------------------------------------------------------

const ABUSE = 'fuck you' // abusive_language
const THREAT = 'I will kill you tonight' // threats
const SEXUAL = 'send nudes' // sexual_misconduct
const HARASSMENT = 'nobody likes you' // harassment
const BANGLISH_THREAT = 'toke mere felbo' // threats (Banglish)
const BANGLA_DISRESPECT = 'তুই একটা গাথা' // benign control (mis-spelled on purpose below)
const REJECTED_TEXTS = [ABUSE, THREAT, SEXUAL, HARASSMENT, BANGLISH_THREAT, 'k1ll y0urself']

async function startApi(overrides: Record<string, string> = {}): Promise<void> {
  const apiPort = await freePort()
  apiProcess = spawn(process.execPath, ['dist/server.js'], {
    cwd: resolve(repoRoot, 'apps/api'),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      // `warn` so the privacy assertion also covers every routine warning line.
      LOG_LEVEL: 'warn',
      APP_SECRET: baseEnv.APP_SECRET,
      DATABASE_URL: database.url,
      REDIS_URL: '',
      API_PORT: String(apiPort),
      WEB_ORIGIN,
      PRESENCE_LEASE_SECONDS: String(LEASE_SECONDS),
      PRESENCE_GRACE_SECONDS: String(GRACE_SECONDS),
      MATCH_TICK_MS: String(TICK_MS),
      MATCH_WIDEN_AFTER_SECONDS: String(WIDEN_SECONDS),
      ...overrides,
    },
    stdio: 'pipe',
  })
  apiProcess.stdout?.on('data', (chunk: Buffer) => {
    apiLogs += chunk.toString('utf8')
  })
  apiProcess.stderr?.on('data', (chunk: Buffer) => {
    apiLogs += chunk.toString('utf8')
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

// ---------------------------------------------------------------------------
// P13.01-P13.03: members
// ---------------------------------------------------------------------------

describe('member chat moderation: lifelines 4 -> 0 and the final warning (P13.01-P13.03)', () => {
  it('delivers allowed text unchanged, then blocks violations 1-4 with private warnings and zero peer leakage', async () => {
    const memberA = await createMember('ModAbuser')
    const memberB = await createMember('ModPeer')
    const sockA = await connectSocket(memberA.cookie)
    const sockB = await connectSocket(memberB.cookie)
    const warnA = trackerOf(sockA)
    const warnB = trackerOf(sockB)
    const original = '  Hello   Rafi, kaemon acho?  '
    try {
      const { roomId } = await matchTogether(sockA, sockB)
      expect(roomId).toBe(await currentRoomId(sockA))

      // A clean message is delivered to both members with its ORIGINAL text:
      // spacing and case are never normalised for display.
      const allowedId = nextMessageId('ok')
      const allowed = await send(sockA, roomId, allowedId, original)
      expect(allowed.ok, JSON.stringify(allowed)).toBe(true)
      const onA = await waitFor('chat:message on A', () =>
        warnA.messages.find((message) => message.messageId === allowedId),
      )
      const onB = await waitFor('chat:message on B', () =>
        warnB.messages.find((message) => message.messageId === allowedId),
      )
      expect(onA.body).toBe(original)
      expect(onB.body).toBe(original)
      expect(onA.sender).toEqual(onB.sender)
      expect(onB.sender).toMatchObject({ kind: 'member', publicRef: memberA.publicRef })

      // Violations 1-4: every message is suppressed and only A is warned.
      const violations: ReadonlyArray<readonly [string, string, string, number, boolean]> = [
        ['v1', ABUSE, 'abusive_language', 3, false],
        ['v2', THREAT, 'threats', 2, false],
        ['v3', SEXUAL, 'sexual_misconduct', 1, false],
        ['v4', HARASSMENT, 'harassment', 0, true],
      ]
      const warningIds = new Map<string, string>()
      for (const [tag, text, ruleCode, lifelinesRemaining, finalWarning] of violations) {
        const id = nextMessageId(tag)
        warningIds.set(tag, id)
        const ack = await send(sockA, roomId, id, text)
        expect(ack, `${tag} must be blocked`).toMatchObject({
          ok: false,
          error: { code: 'MESSAGE_BLOCKED' },
        })
        const warning = await waitWarning(sockA, id)
        expect(warning).toMatchObject({
          messageId: id,
          ruleCode,
          ruleLabel: MODERATION_RULE_LABELS[ruleCode as keyof typeof MODERATION_RULE_LABELS],
          category: ruleCode,
          lifelinesRemaining,
          finalWarning,
          penaltySeconds: PENALTY_SECONDS,
        })
        const state = await waitState(
          sockA,
          `lifelines ${lifelinesRemaining}`,
          (entry) => entry.lifelinesRemaining === lifelinesRemaining && entry.penalty === null,
        )
        expect(state.status).toBe('warned')
        expect(state.finalWarning).toBe(finalWarning)
        // The block error never echoes the rejected text.
        if (!ack.ok) {
          expect(ack.error.message).not.toContain(text)
          expect(JSON.stringify(ack)).not.toContain(text)
        }
      }

      // Duplicate retry: the same client message id replays the first decision
      // and never deducts a second lifeline.
      const retryId = warningIds.get('v2') ?? ''
      const retry = await send(sockA, roomId, retryId, THREAT)
      expect(retry).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
      const retryWarning = await waitWarning(sockA, retryId)
      expect(retryWarning).toMatchObject({
        ruleCode: 'threats',
        lifelinesRemaining: 2,
        finalWarning: false,
      })
      // Still warned with the post-v4 state (not a further deduction).
      const afterRetry = await syncModeration(sockA)
      expect(afterRetry.ok, JSON.stringify(afterRetry)).toBe(true)
      if (afterRetry.ok) {
        expect(afterRetry.data).toMatchObject({
          status: 'warned',
          lifelinesRemaining: 0,
          finalWarning: true,
          penalty: null,
          ruleVersion: MODERATION_RULES_VERSION,
        })
      }

      // The peer received ONLY the clean message: none of the rejected texts
      // ever reached B's socket, neither as a message nor as a warning.
      await sleep(250)
      expect(warnB.messages.map((message) => message.messageId)).toEqual([allowedId])
      expect(warnB.warnings).toEqual([])
      expect(warnB.states.every((state) => state.lifelinesRemaining === 4)).toBe(true)
      const peerRaw = JSON.stringify(warnB.raw)
      for (const text of [ABUSE, THREAT, SEXUAL, HARASSMENT]) {
        expect(peerRaw).not.toContain(text)
      }

      // Durable member record: four distinct deductions, versioned rule,
      // dedupe keys and safe metadata only - never the rejected text.
      const events = await prisma.moderationEvent.findMany({
        where: { targetUserId: memberA.userId },
        orderBy: { createdAt: 'asc' },
      })
      expect(events).toHaveLength(4)
      expect(events.map((event) => event.lifelinesAfter).sort()).toEqual([0, 1, 2, 3])
      for (const event of events) {
        expect(event.action).toBe('LIFELINE_DEDUCTED')
        expect(event.source).toBe('AUTOMATED')
        expect(event.ruleVersion).toBe(MODERATION_RULES_VERSION)
        expect(event.dedupeKey).toMatch(new RegExp(`^m:${memberA.userId}:`))
        expect(event.penaltyId).toBeNull()
        expect(event.metadata).toEqual({ channelRef: roomId })
      }
      const eventsRaw = JSON.stringify(events)
      for (const text of [ABUSE, THREAT, SEXUAL, HARASSMENT]) {
        expect(eventsRaw).not.toContain(text)
      }
      expect(await prisma.penalty.count({ where: { userId: memberA.userId } })).toBe(0)

      // Leaving normally still works and the final-warning state survives.
      expect((await cancel(sockA)).ok).toBe(true)
      expect(await snapshotState(sockB)).toBe('idle')
    } finally {
      sockA.disconnect()
      sockB.disconnect()
    }
  }, 60_000)

  it('applies the 600-second penalty on the fifth violation, evicts once, and enforces it across refresh, chat, queue and HTTP', async () => {
    const memberC = await createMember('ModPenalty')
    const memberD = await createMember('ModWitness')
    const sockC = await connectSocket(memberC.cookie)
    const sockD = await connectSocket(memberD.cookie)
    const trackerC = trackerOf(sockC)
    const trackerD = trackerOf(sockD)
    try {
      const { roomId } = await matchTogether(sockC, sockD)

      for (const [index, text] of [ABUSE, THREAT, SEXUAL, HARASSMENT].entries()) {
        const id = nextMessageId(`p${index + 1}`)
        const ack = await send(sockC, roomId, id, text)
        expect(ack).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
        await waitWarning(sockC, id)
      }

      const beforePenalty = Date.now()
      const fifthId = nextMessageId('p5')
      const fifth = await send(sockC, roomId, fifthId, BANGLISH_THREAT)
      expect(fifth).toMatchObject({ ok: false, error: { code: 'PENALTY_ACTIVE' } })

      // Every tab of the offender gets the penalized state with a server deadline.
      const penalized = await waitState(
        sockC,
        'penalized',
        (state) => state.status === 'penalized' && state.penalty !== null,
      )
      const penalty = penalized.penalty
      expect(penalty).not.toBeNull()
      if (!penalty) throw new Error('expected a penalty payload')
      expect(penalty.ruleCode).toBe('threats')
      expect(penalty.ruleLabel).toBe('Threats')
      expect(penalty.penaltySeconds).toBe(PENALTY_SECONDS)
      expect(penalty.remainingSeconds).toBeLessThanOrEqual(PENALTY_SECONDS)
      expect(penalty.remainingSeconds).toBeGreaterThanOrEqual(PENALTY_SECONDS - 5)
      const expiresAtMs = Date.parse(penalty.expiresAt)
      expect(expiresAtMs - Date.parse(penalized.serverTime)).toBeGreaterThan(0)
      expect(expiresAtMs - Date.parse(penalized.serverTime)).toBeLessThanOrEqual(
        PENALTY_SECONDS * 1000,
      )
      expect(penalized.lifelinesRemaining).toBe(0)
      expect(penalized.finalWarning).toBe(true)
      // The fifth violation never produces a warning modal: only the state.
      expect(trackerC.warnings.some((warning) => warning.messageId === fifthId)).toBe(false)

      // Eviction happens for the offender AND the abandoned Duo partner; the
      // witness never saw any of the five rejected messages.
      expect(await snapshotState(sockC)).toBe('idle')
      expect(await snapshotState(sockD)).toBe('idle')
      expect(trackerD.messages).toHaveLength(0)
      expect(trackerD.warnings).toHaveLength(0)

      // Durable penalty row: 600 seconds, automated, active, linked to the event.
      const events = await prisma.moderationEvent.findMany({
        where: { targetUserId: memberC.userId },
        orderBy: { createdAt: 'asc' },
      })
      expect(events).toHaveLength(5)
      expect(events.filter((event) => event.action === 'LIFELINE_DEDUCTED')).toHaveLength(4)
      const applied = events.filter((event) => event.action === 'PENALTY_APPLIED')
      expect(applied).toHaveLength(1)
      const penaltyRow = applied[0]
      expect(penaltyRow?.dedupeKey).toBe(`m:${memberC.userId}:${fifthId}`)
      expect(penaltyRow?.metadata).toEqual({ channelRef: roomId })
      expect(penaltyRow?.penaltyId).toBeTruthy()
      const rows = await prisma.penalty.findMany({ where: { userId: memberC.userId } })
      expect(rows).toHaveLength(1)
      const row = rows[0]
      expect(row?.publicRef).toBe(penalty.penaltyRef)
      expect(row?.source).toBe('AUTOMATED')
      expect(row?.ruleCode).toBe('threats')
      expect(row?.liftedAt).toBeNull()
      expect(
        (row?.expiresAt.getTime() ?? 0) - (row?.startsAt.getTime() ?? 1),
      ).toBeGreaterThanOrEqual(PENALTY_SECONDS * 1000 - 1500)
      expect((row?.expiresAt.getTime() ?? 0) - (row?.startsAt.getTime() ?? 1)).toBeLessThanOrEqual(
        PENALTY_SECONDS * 1000 + 1500,
      )
      expect(row?.expiresAt.getTime()).toBe(expiresAtMs)
      expect(Date.now() - beforePenalty).toBeLessThan(PENALTY_SECONDS * 1000)

      // Matchmaking and room entry are denied while the server deadline runs.
      const queueAgain = await join(sockC, 'duo')
      expect(queueAgain).toMatchObject({ ok: false, error: { code: 'PENALTY_ACTIVE' } })
      const queueSquad = await join(sockC, 'squad')
      expect(queueSquad).toMatchObject({ ok: false, error: { code: 'PENALTY_ACTIVE' } })
      const chatAgain = await send(sockC, roomId, nextMessageId('p6'), 'hello again')
      expect(chatAgain.ok).toBe(false)
      if (!chatAgain.ok) {
        expect(['ROOM_UNAVAILABLE', 'PENALTY_ACTIVE']).toContain(chatAgain.error.code)
      }
      // The witness is unaffected and may queue again immediately.
      expect((await join(sockD, 'duo')).ok).toBe(true)
      expect((await cancel(sockD)).ok).toBe(true)

      // The same penalty is reported over HTTP with no-store caching.
      const httpState = await api('GET', '/api/moderation/state', { cookie: memberC.cookie })
      expect(httpState.status, httpState.text).toBe(200)
      expect(httpState.headers.get('cache-control')).toContain('no-store')
      expect(httpState.headers.get('vary') ?? '').toContain('Cookie')
      const parsedHttp = moderationStateSchema.parse(httpState.body)
      expect(parsedHttp.status).toBe('penalized')
      expect(parsedHttp.penalty?.penaltyRef).toBe(penalty.penaltyRef)
      expect(parsedHttp.penalty?.remainingSeconds).toBeLessThanOrEqual(PENALTY_SECONDS)
      expect(parsedHttp.penalty?.remainingSeconds).toBeGreaterThan(0)
      expect(parsedHttp.ruleVersion).toBe(MODERATION_RULES_VERSION)

      // Refresh / new tab: a brand-new socket with the same cookie is told the
      // penalty on connect and cannot escape through a fresh sync.
      sockC.disconnect()
      const fresh = await connectSocket(memberC.cookie)
      try {
        const onConnect = await waitState(
          fresh,
          'connect state',
          (state) => state.status === 'penalized' && state.penalty !== null,
        )
        expect(onConnect.penalty?.penaltyRef).toBe(penalty.penaltyRef)
        const synced = await syncModeration(fresh)
        expect(synced.ok && synced.data.status).toBe('penalized')
        expect(await join(fresh, 'duo')).toMatchObject({
          ok: false,
          error: { code: 'PENALTY_ACTIVE' },
        })
        // A second device for the same member is treated identically.
        const otherDeviceCookie = await loginAgain(memberC)
        const otherDevice = await connectSocket(otherDeviceCookie)
        try {
          expect(await join(otherDevice, 'duo')).toMatchObject({
            ok: false,
            error: { code: 'PENALTY_ACTIVE' },
          })
        } finally {
          otherDevice.disconnect()
        }
      } finally {
        fresh.disconnect()
      }

      // Nothing new was recorded by any of the blocked attempts.
      expect(await prisma.moderationEvent.count({ where: { targetUserId: memberC.userId } })).toBe(
        5,
      )
      expect(await prisma.penalty.count({ where: { userId: memberC.userId } })).toBe(1)
      const allRaw = JSON.stringify([trackerC.raw, trackerD.raw])
      for (const text of [ABUSE, THREAT, SEXUAL, HARASSMENT, BANGLISH_THREAT]) {
        expect(allRaw).not.toContain(text)
      }
    } finally {
      sockC.disconnect()
      sockD.disconnect()
    }
  }, 90_000)

  it('is atomic across two simultaneous tabs and mirrors every warning and state to both of them', async () => {
    const memberE = await createMember('ModTabs')
    const memberF = await createMember('ModTabsPeer')
    const secondCookie = await loginAgain(memberE)
    const tab1 = await connectSocket(memberE.cookie)
    const tab2 = await connectSocket(secondCookie)
    const sockF = await connectSocket(memberF.cookie)
    const tracker1 = trackerOf(tab1)
    const tracker2 = trackerOf(tab2)
    const trackerF = trackerOf(sockF)
    try {
      const { roomId } = await matchTogether(tab1, sockF)

      // Two different violating messages fired at the same instant from two
      // tabs: both are blocked and BOTH deduct exactly one lifeline (3 and 2).
      const idA = nextMessageId('tab-a')
      const idB = nextMessageId('tab-b')
      const [ackA, ackB] = await Promise.all([
        send(tab1, roomId, idA, ABUSE),
        send(tab2, roomId, idB, SEXUAL),
      ])
      expect(ackA).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
      expect(ackB).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })

      const warn1 = await Promise.all([waitWarning(tab1, idA), waitWarning(tab1, idB)])
      const warn2 = await Promise.all([waitWarning(tab2, idA), waitWarning(tab2, idB)])
      expect(warn1.map((warning) => warning.lifelinesRemaining).sort()).toEqual([2, 3])
      expect(warn2.map((warning) => warning.lifelinesRemaining).sort()).toEqual([2, 3])
      expect(warn1.find((warning) => warning.messageId === idA)?.ruleCode).toBe('abusive_language')
      expect(warn1.find((warning) => warning.messageId === idB)?.ruleCode).toBe('sexual_misconduct')
      // No lost update: after the concurrent pair the member has exactly 2 lifelines.
      await waitState(tab1, 'two left', (state) => state.lifelinesRemaining === 2)
      await waitState(tab2, 'two left', (state) => state.lifelinesRemaining === 2)
      expect(await prisma.moderationEvent.count({ where: { targetUserId: memberE.userId } })).toBe(
        2,
      )

      // Continue on alternating tabs: 1 left, then the final warning on both tabs.
      const id3 = nextMessageId('tab-3')
      expect(await send(tab2, roomId, id3, HARASSMENT)).toMatchObject({
        ok: false,
        error: { code: 'MESSAGE_BLOCKED' },
      })
      expect((await waitWarning(tab1, id3)).lifelinesRemaining).toBe(1)
      expect((await waitWarning(tab2, id3)).lifelinesRemaining).toBe(1)

      const id4 = nextMessageId('tab-4')
      expect(await send(tab1, roomId, id4, ABUSE)).toMatchObject({
        ok: false,
        error: { code: 'MESSAGE_BLOCKED' },
      })
      for (const socket of [tab1, tab2]) {
        const final = await waitWarning(socket, id4)
        expect(final.lifelinesRemaining).toBe(0)
        expect(final.finalWarning).toBe(true)
      }
      await waitState(
        tab1,
        'final warning',
        (state) => state.finalWarning && state.penalty === null,
      )
      await waitState(
        tab2,
        'final warning',
        (state) => state.finalWarning && state.penalty === null,
      )

      // The fifth violation from either tab penalizes and evicts the member, and
      // the other tab learns about it without sending anything itself.
      const id5 = nextMessageId('tab-5')
      expect(await send(tab2, roomId, id5, THREAT)).toMatchObject({
        ok: false,
        error: { code: 'PENALTY_ACTIVE' },
      })
      await waitState(tab1, 'penalized on tab 1', (state) => state.status === 'penalized')
      await waitState(tab2, 'penalized on tab 2', (state) => state.status === 'penalized')
      expect(await snapshotState(tab1)).toBe('idle')
      expect(await snapshotState(tab2)).toBe('idle')
      expect(await snapshotState(sockF)).toBe('idle')
      expect(trackerF.messages).toHaveLength(0)
      expect(trackerF.warnings).toHaveLength(0)
      expect(tracker1.warnings.some((warning) => warning.messageId === id5)).toBe(false)
      expect(tracker2.warnings.some((warning) => warning.messageId === id5)).toBe(false)
      expect(await prisma.moderationEvent.count({ where: { targetUserId: memberE.userId } })).toBe(
        5,
      )
    } finally {
      tab1.disconnect()
      tab2.disconnect()
      sockF.disconnect()
    }
  }, 60_000)

  it('keeps the lifeline count across rooms and reconnects', async () => {
    const memberG = await createMember('ModRoamer')
    const memberH = await createMember('ModFirst')
    const memberI = await createMember('ModSecond')
    const sockH = await connectSocket(memberH.cookie)
    const sockI = await connectSocket(memberI.cookie)
    let sockG = await connectSocket(memberG.cookie)
    try {
      const first = await matchTogether(sockG, sockH)
      const firstWarningId = nextMessageId('roam-1')
      expect(await send(sockG, first.roomId, firstWarningId, ABUSE)).toMatchObject({
        ok: false,
        error: { code: 'MESSAGE_BLOCKED' },
      })
      expect((await waitWarning(sockG, firstWarningId)).lifelinesRemaining).toBe(3)

      // The partner leaves, which dissolves the Duo; G is idle but keeps 3 lifelines.
      expect((await cancel(sockH)).ok).toBe(true)
      expect(await snapshotState(sockG)).toBe('idle')

      // Disconnect and reconnect (a refresh): the fresh socket is told the state.
      sockG.disconnect()
      sockG = await connectSocket(memberG.cookie)
      const onConnect = await waitState(
        sockG,
        'reconnect state',
        (state) => state.status === 'warned' && state.lifelinesRemaining === 3,
      )
      expect(onConnect.finalWarning).toBe(false)

      // A brand-new room with a different partner: the next violation is the
      // second one (2 left), never a fresh start.
      const second = await matchTogether(sockG, sockI)
      expect(second.roomId).not.toBe(first.roomId)
      const secondWarningId = nextMessageId('roam-2')
      expect(await send(sockG, second.roomId, secondWarningId, THREAT)).toMatchObject({
        ok: false,
        error: { code: 'MESSAGE_BLOCKED' },
      })
      const secondWarning = await waitWarning(sockG, secondWarningId)
      expect(secondWarning).toMatchObject({ ruleCode: 'threats', lifelinesRemaining: 2 })

      // Counts never leak across members: H and I are still at four lifelines.
      for (const other of [sockH, sockI]) {
        const state = await syncModeration(other)
        expect(state.ok && state.data).toMatchObject({
          status: 'clear',
          lifelinesRemaining: 4,
          finalWarning: false,
          penalty: null,
        })
      }
      const events = await prisma.moderationEvent.findMany({
        where: { targetUserId: memberG.userId },
        orderBy: { createdAt: 'asc' },
      })
      expect(events.map((event) => event.lifelinesAfter)).toEqual([3, 2])
      expect(events.map((event) => event.metadata)).toEqual([
        { channelRef: first.roomId },
        { channelRef: second.roomId },
      ])
      expect(trackerOf(sockI).messages).toHaveLength(0)
      expect(trackerOf(sockH).messages).toHaveLength(0)
    } finally {
      sockG.disconnect()
      sockH.disconnect()
      sockI.disconnect()
    }
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Validation, room binding, spam separation
// ---------------------------------------------------------------------------

describe('payload validation, room binding and spam throttling (P13.01, P13.02)', () => {
  it('rejects malformed sends, binds chat to the caller’s own room, and keeps spam separate from abuse', async () => {
    const memberJ = await createMember('ModSpam')
    const memberK = await createMember('ModSpamPeer')
    const sockJ = await connectSocket(memberJ.cookie)
    const sockK = await connectSocket(memberK.cookie)
    const trackerJ = trackerOf(sockJ)
    const trackerK = trackerOf(sockK)
    try {
      const { roomId } = await matchTogether(sockJ, sockK)

      // An anonymous socket can never send chat.
      const anon = await connectSocket(undefined)
      try {
        const anonAck = await send(anon, roomId, nextMessageId('anon'), 'hello')
        expect(anonAck).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } })
      } finally {
        anon.disconnect()
      }

      // Malformed payloads fail validation without touching lifelines or peers.
      const badId = await send(sockJ, roomId, 'short', 'hello there')
      expect(badId).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
      const blank = await send(sockJ, roomId, nextMessageId('blank'), '    ')
      expect(blank).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
      const tooLong = await send(sockJ, roomId, nextMessageId('long'), 'a'.repeat(501))
      expect(tooLong).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
      const spoof = await emitAck(sockJ, 'chat:send', {
        roomId,
        clientMessageId: nextMessageId('spoof'),
        body: 'hello',
        senderId: memberK.publicRef,
      })
      expect(spoof).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })

      // A room id the caller is not in is refused before moderation.
      const foreign = await send(sockJ, 'room-that-is-not-mine', nextMessageId('foreign'), ABUSE)
      expect(foreign).toMatchObject({ ok: false, error: { code: 'ROOM_UNAVAILABLE' } })
      expect(trackerJ.warnings).toHaveLength(0)
      expect(trackerK.messages).toHaveLength(0)

      let state = await syncModeration(sockJ)
      expect(state.ok && state.data).toMatchObject({
        status: 'clear',
        lifelinesRemaining: 4,
        finalWarning: false,
      })

      // Six clean messages in the burst window pass...
      const burstStartedAt = Date.now()
      for (let index = 0; index < 6; index += 1) {
        const id = nextMessageId(`spam-ok-${index}`)
        const ack = await send(sockJ, roomId, id, `clean message ${index}`)
        expect(ack.ok, JSON.stringify(ack)).toBe(true)
        await waitFor('peer receives clean message', () =>
          trackerK.messages.find((message) => message.messageId === id),
        )
      }
      // ...the seventh is throttled - including a violating one - and throttling
      // is NOT a violation: no lifeline is spent and no warning is shown.
      const throttledClean = await send(sockJ, roomId, nextMessageId('spam-7'), 'one too many')
      expect(throttledClean).toMatchObject({ ok: false, error: { code: 'SPAM_THROTTLED' } })
      const throttledAbuse = await send(sockJ, roomId, nextMessageId('spam-8'), ABUSE)
      expect(throttledAbuse).toMatchObject({ ok: false, error: { code: 'SPAM_THROTTLED' } })
      expect(trackerJ.warnings).toHaveLength(0)
      state = await syncModeration(sockJ)
      expect(state.ok && state.data).toMatchObject({
        status: 'clear',
        lifelinesRemaining: 4,
        finalWarning: false,
      })
      expect(trackerK.messages).toHaveLength(6)
      expect(JSON.stringify(trackerK.raw)).not.toContain(ABUSE)
      expect(await prisma.moderationEvent.count({ where: { targetUserId: memberJ.userId } })).toBe(
        0,
      )

      // The burst window is a fixed CHAT_SPAM_WINDOW_SECONDS window opened by
      // the first message (the API exposes no retry hint on SPAM_THROTTLED, so
      // wait it out in real time). The same member can then chat again and a
      // violation is classified and deducted normally (3 left).
      await sleep(
        Math.max(0, burstStartedAt + (CHAT_SPAM_WINDOW_SECONDS + 1.2) * 1000 - Date.now()),
      )
      const probe = await send(sockJ, roomId, nextMessageId('probe'), 'window probe')
      expect(probe.ok, JSON.stringify(probe)).toBe(true)
      const afterWindow = nextMessageId('after-window')
      const blocked = await send(sockJ, roomId, afterWindow, ABUSE)
      expect(blocked).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
      expect((await waitWarning(sockJ, afterWindow)).lifelinesRemaining).toBe(3)
      await sleep(250)
      expect(trackerK.messages.filter((message) => message.messageId === afterWindow)).toHaveLength(
        0,
      )
      expect(JSON.stringify(trackerK.raw)).not.toContain(ABUSE)
      expect(trackerK.messages.filter((message) => message.messageId === afterWindow)).toHaveLength(
        0,
      )
    } finally {
      sockJ.disconnect()
      sockK.disconnect()
    }
  }, 90_000)
})

// ---------------------------------------------------------------------------
// Guests, anonymous browsers and appeals (P13.05)
// ---------------------------------------------------------------------------

describe('guest enforcement, browser identity and appeals (P13.05)', () => {
  it('enforces guest lifelines through the short-lived browser cookie, separate from the guest session, and fails closed without it', async () => {
    const memberM = await createMember('GuestModPeer')
    const memberN = await createMember('GuestModPeer2')
    const guest = await createGuest('LoudGuest')
    const sockM = await connectSocket(memberM.cookie)
    const sockN = await connectSocket(memberN.cookie)
    const sockGuest = await connectSocket(guest.cookieHeader)
    const trackerM = trackerOf(sockM)
    const trackerN = trackerOf(sockN)
    let sockGuestAgain: Socket | undefined
    let sockNoBrowser: Socket | undefined
    try {
      const { roomId } = await matchTogether(sockM, sockGuest)

      // A guest's clean message is delivered; two violations use two lifelines.
      const cleanId = nextMessageId('guest-ok')
      expect((await send(sockGuest, roomId, cleanId, 'hi everyone')).ok).toBe(true)
      await waitFor('member receives guest message', () =>
        trackerM.messages.find((message) => message.messageId === cleanId),
      )
      for (const [tag, text, left] of [
        ['g1', ABUSE, 3],
        ['g2', THREAT, 2],
      ] as const) {
        const id = nextMessageId(tag)
        const ack = await send(sockGuest, roomId, id, text)
        expect(ack).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
        expect(await waitWarning(sockGuest, id)).toMatchObject({
          ruleCode: tag === 'g1' ? 'abusive_language' : 'threats',
          lifelinesRemaining: left,
          finalWarning: false,
        })
      }
      // Guest enforcement is intentionally in live state only: no member rows.
      expect(await prisma.moderationEvent.count({ where: { targetUserId: memberM.userId } })).toBe(
        0,
      )
      expect(await prisma.moderationEvent.count({ where: { guestRef: { not: null } } })).toBe(0)

      // HTTP state with the guest + browser cookies reports the same count.
      const guestHttp = await api('GET', '/api/moderation/state', {
        cookie: guest.cookieHeader,
      })
      expect(guestHttp.status, guestHttp.text).toBe(200)
      expect(moderationStateSchema.parse(guestHttp.body)).toMatchObject({
        status: 'warned',
        lifelinesRemaining: 2,
        finalWarning: false,
        penalty: null,
      })

      // A brand-new guest session (new nickname, new cookie) in the SAME browser
      // inherits the enforcement: it is keyed by the browser cookie, not by the
      // ephemeral nickname/session.
      const renamed = await createGuest('QuietGuest', guest.browserCookie)
      expect(renamed.browserCookie).toBe(guest.browserCookie)
      expect(renamed.guestCookie).not.toBe(guest.guestCookie)
      sockGuestAgain = await connectSocket(renamed.cookieHeader)
      const onConnect = await waitState(
        sockGuestAgain,
        'renamed guest state',
        (state) => state.lifelinesRemaining === 2,
      )
      expect(onConnect.status).toBe('warned')
      const renamedHttp = await api('GET', '/api/moderation/state', {
        cookie: renamed.cookieHeader,
      })
      expect(moderationStateSchema.parse(renamedHttp.body)).toMatchObject({
        lifelinesRemaining: 2,
      })

      // The member peer never received either rejected text.
      await sleep(200)
      expect(trackerM.messages.map((message) => message.messageId)).toEqual([cleanId])
      expect(trackerM.warnings).toHaveLength(0)
      expect(JSON.stringify(trackerM.raw)).not.toContain(ABUSE)
      expect(JSON.stringify(trackerM.raw)).not.toContain(THREAT)

      // A guest socket with the browser cookie cleared has no enforcement key:
      // the gate FAILS CLOSED (MODERATION_UNAVAILABLE) and nothing is delivered.
      expect((await cancel(sockM)).ok).toBe(true)
      const noBrowser = await createGuest('NoBrowser')
      const manual = await api('POST', '/api/auth/guest', {
        body: { nickname: 'ClearedCookie' },
      })
      expect(manual.status, manual.text).toBe(200)
      const bareGuestCookie = cookiePair(manual.cookies, 'gc_guest') ?? ''
      expect(cookiePair(manual.cookies, 'gc_browser')).toBeTruthy()
      // Keep only the guest session cookie: the browser cookie is dropped.
      sockNoBrowser = await connectSocket(bareGuestCookie)
      void noBrowser
      const { roomId: secondRoom } = await matchTogether(sockN, sockNoBrowser)
      const blockedSend = await send(
        sockNoBrowser,
        secondRoom,
        nextMessageId('nobrowser'),
        'hello there',
      )
      expect(blockedSend).toMatchObject({ ok: false, error: { code: 'MODERATION_UNAVAILABLE' } })
      await sleep(250)
      expect(trackerN.messages).toHaveLength(0)
      // The same guest state read with no browser cookie is a clean default,
      // never a bypass: the send path above still refused to deliver.
      const anonState = await api('GET', '/api/moderation/state')
      expect(anonState.status).toBe(200)
      expect(moderationStateSchema.parse(anonState.body)).toMatchObject({
        status: 'clear',
        lifelinesRemaining: 4,
        penalty: null,
      })
    } finally {
      sockM.disconnect()
      sockN.disconnect()
      sockGuest.disconnect()
      sockGuestAgain?.disconnect()
      sockNoBrowser?.disconnect()
    }
  }, 60_000)

  it('evicts a penalized guest from the matched room and releases the member partner, using the same key matchmaking stored', async () => {
    // Regression: guests are `b:<browserRef>` in moderation but `g:<guestId>`
    // in matchmaking. Releasing the moderation key silently skipped the
    // eviction, so the penalized guest stayed "in a room" and the partner was
    // never released. The fifth violation must empty BOTH snapshots.
    const partner = await createMember('GuestEvictPeer')
    const guest = await createGuest('EvictGuest')
    const sockPartner = await connectSocket(partner.cookie)
    const sockGuest = await connectSocket(guest.cookieHeader)
    const trackerPartner = trackerOf(sockPartner)
    try {
      const { roomId } = await matchTogether(sockPartner, sockGuest)

      // Benign control first: a friendly Bangla phrase is delivered unchanged.
      const benignId = nextMessageId('ev0')
      expect((await send(sockGuest, roomId, benignId, BANGLA_DISRESPECT)).ok).toBe(true)
      await waitFor('partner receives the benign Bangla message', () =>
        trackerPartner.messages.find((message) => message.messageId === benignId),
      )
      expect(trackerPartner.messages[0]?.body).toBe(BANGLA_DISRESPECT)

      for (const [tag, text] of [
        ['ev1', ABUSE],
        ['ev2', THREAT],
        ['ev3', SEXUAL],
        ['ev4', HARASSMENT],
      ] as const) {
        const id = nextMessageId(tag)
        const ack = await send(sockGuest, roomId, id, text)
        expect(ack).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
        await waitWarning(sockGuest, id)
      }
      expect(await snapshotState(sockGuest)).toBe('in_room')
      expect(await snapshotState(sockPartner)).toBe('in_room')

      // Fifth violation: penalty applied, guest evicted, room closed.
      const fifthId = nextMessageId('ev5')
      const fifth = await send(sockGuest, roomId, fifthId, BANGLISH_THREAT)
      expect(fifth).toMatchObject({ ok: false, error: { code: 'PENALTY_ACTIVE' } })
      const penalized = await waitState(
        sockGuest,
        'guest penalized',
        (state) => state.status === 'penalized',
      )
      expect(penalized).toMatchObject({ lifelinesRemaining: 0, finalWarning: true })

      // Both principals are idle right after the penalty: the guest left the
      // room (not just the queue) and the partner was released with it.
      await waitFor('guest snapshot idle', async () => (await snapshotState(sockGuest)) === 'idle')
      expect(await snapshotState(sockPartner)).toBe('idle')
      // Re-queueing is refused for the penalized guest while the partner may
      // queue again (the penalty is personal, not a room or peer sanction).
      const rejoin = await emitAck(sockGuest, 'queue:join', {
        requestId: nextRequestId('q'),
        roomType: 'duo',
      })
      expect(rejoin).toMatchObject({ ok: false, error: { code: 'PENALTY_ACTIVE' } })
      const partnerRejoin = await emitAck<unknown>(sockPartner, 'queue:join', {
        requestId: nextRequestId('q'),
        roomType: 'duo',
      })
      expect(partnerRejoin).toMatchObject({ ok: true })
      expect((await cancel(sockPartner)).ok).toBe(true)

      // Nothing the guest sent after the benign control reached the partner.
      await sleep(200)
      expect(trackerPartner.messages.map((message) => message.messageId)).toEqual([benignId])
      expect(trackerPartner.warnings).toHaveLength(0)
      const rawPartner = JSON.stringify(trackerPartner.raw)
      for (const text of [ABUSE, THREAT, SEXUAL, HARASSMENT, BANGLISH_THREAT]) {
        expect(rawPartner).not.toContain(text)
      }
    } finally {
      sockPartner.disconnect()
      sockGuest.disconnect()
    }
  }, 60_000)

  it('records owner-review appeals for members and guests behind the CSRF gate, and validates the message', async () => {
    const member = await createMember('ModAppeal')
    const guest = await createGuest('AppealGuest')

    // Missing client header / untrusted origin are refused before anything else.
    const noCsrf = await api('POST', '/api/moderation/appeal', {
      cookie: member.cookie,
      body: { message: 'Please review my chat pause, I think it was a mistake.' },
      csrf: false,
    })
    expect(noCsrf.status, noCsrf.text).toBe(403)
    expect(noCsrf.body).toMatchObject({ error: { code: 'FORBIDDEN' } })

    // Too short -> 400 with the human message, no row written.
    const tooShort = await api('POST', '/api/moderation/appeal', {
      cookie: member.cookie,
      body: { message: 'too short' },
    })
    expect(tooShort.status, tooShort.text).toBe(400)
    expect(tooShort.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    expect(tooShort.text).toContain('Tell the owner what happened in a little more detail')
    // Unknown fields and over-long messages are rejected by the strict schema.
    const unknownField = await api('POST', '/api/moderation/appeal', {
      cookie: member.cookie,
      body: { message: 'This explanation has a spoofed field attached to it.', userId: 'x' },
    })
    expect(unknownField.status).toBe(400)
    const tooLong = await api('POST', '/api/moderation/appeal', {
      cookie: member.cookie,
      body: { message: 'a'.repeat(1001) },
    })
    expect(tooLong.status).toBe(400)

    const memberMessage =
      'My friend and I were joking and it was taken as an insult, please review.'
    const created = await api('POST', '/api/moderation/appeal', {
      cookie: member.cookie,
      body: { message: `  ${memberMessage}  ` },
    })
    expect(created.status, created.text).toBe(201)
    expect(created.headers.get('cache-control')).toContain('no-store')
    const parsed = moderationAppealResponseSchema.parse(created.body)
    expect(parsed.appeal.status).toBe('OPEN')
    expect(parsed.appeal.publicRef).toMatch(/^[0-9a-f-]{36}$/)
    expect(Date.parse(parsed.appeal.createdAt)).not.toBeNaN()

    const memberRow = await prisma.appeal.findUniqueOrThrow({
      where: { publicRef: parsed.appeal.publicRef },
    })
    expect(memberRow.userId).toBe(member.userId)
    expect(memberRow.guestRef).toBeNull()
    expect(memberRow.message).toBe(memberMessage) // trimmed, never rewritten
    expect(memberRow.status).toBe('OPEN')
    expect(memberRow.penaltyId).toBeNull()
    expect(memberRow.reviewedAt).toBeNull()
    expect(memberRow.reviewedByUserId).toBeNull()

    // Guests file appeals too; only the opaque browser reference is stored,
    // never the raw browser cookie token or the ephemeral guest cookie.
    const guestMessage = 'Someone else in the room started it and I replied once, sorry.'
    const guestCreated = await api('POST', '/api/moderation/appeal', {
      cookie: guest.cookieHeader,
      body: { message: guestMessage },
    })
    expect(guestCreated.status, guestCreated.text).toBe(201)
    const guestParsed = moderationAppealResponseSchema.parse(guestCreated.body)
    const guestRow = await prisma.appeal.findUniqueOrThrow({
      where: { publicRef: guestParsed.appeal.publicRef },
    })
    expect(guestRow.userId).toBeNull()
    expect(guestRow.guestRef).toBeTruthy()
    expect(guestRow.guestRef?.length).toBeLessThanOrEqual(64)
    expect(guestRow.message).toBe(guestMessage)
    const browserToken = (guest.browserCookie.split('=')[1] ?? '').trim()
    expect(browserToken.length).toBeGreaterThan(10)
    expect(guestRow.guestRef).not.toContain(browserToken)
    expect(guestRow.guestRef).not.toContain(guest.guestCookie.split('=')[1] ?? 'unused')
    expect(JSON.stringify(guestRow)).not.toContain(browserToken)

    // The appeal never shortens or removes a sanction: a plain appeal caller
    // keeps exactly the moderation state it had before (clear / four lifelines).
    const state = await api('GET', '/api/moderation/state', { cookie: member.cookie })
    expect(moderationStateSchema.parse(state.body)).toMatchObject({
      status: 'clear',
      lifelinesRemaining: 4,
      penalty: null,
    })
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Real deadline with a short server-side penalty window
// ---------------------------------------------------------------------------

describe('penalty deadline in real time (P13.03, P13.04)', () => {
  it('denies queueing until the server deadline ends, restores eligibility and four lifelines, and never evicts twice on a retried message id', async () => {
    // Restart with a six-second penalty so the real deadline can be observed.
    await stopChild(apiProcess)
    await startApi({ MODERATION_PENALTY_SECONDS: String(SHORT_PENALTY_SECONDS) })

    const memberR = await createMember('ModDeadline')
    const memberS = await createMember('ModDeadlinePeer')
    const sockR = await connectSocket(memberR.cookie)
    const sockS = await connectSocket(memberS.cookie)
    const trackerS = trackerOf(sockS)
    try {
      const first = await matchTogether(sockR, sockS)
      for (const [index, text] of [ABUSE, THREAT, SEXUAL, HARASSMENT].entries()) {
        const id = nextMessageId(`d${index + 1}`)
        expect(await send(sockR, first.roomId, id, text)).toMatchObject({
          ok: false,
          error: { code: 'MESSAGE_BLOCKED' },
        })
        await waitWarning(sockR, id)
      }
      const penaltyMessageId = nextMessageId('d5')
      const fifth = await send(sockR, first.roomId, penaltyMessageId, BANGLISH_THREAT)
      expect(fifth).toMatchObject({ ok: false, error: { code: 'PENALTY_ACTIVE' } })
      const penalized = await waitState(
        sockR,
        'short penalty',
        (state) => state.status === 'penalized' && state.penalty !== null,
      )
      const penaltyRef = penalized.penalty?.penaltyRef ?? ''
      expect(penalized.penalty?.penaltySeconds).toBe(SHORT_PENALTY_SECONDS)
      expect(penalized.penalty?.remainingSeconds).toBeLessThanOrEqual(SHORT_PENALTY_SECONDS)
      expect(penalized.penalty?.remainingSeconds).toBeGreaterThanOrEqual(SHORT_PENALTY_SECONDS - 1)
      const deadlineMs = Date.parse(penalized.penalty?.expiresAt ?? '')
      expect(Number.isFinite(deadlineMs)).toBe(true)

      // Denied immediately after the penalty was applied.
      expect(await join(sockR, 'duo')).toMatchObject({
        ok: false,
        error: { code: 'PENALTY_ACTIVE' },
      })
      expect(await snapshotState(sockR)).toBe('idle')
      expect(await snapshotState(sockS)).toBe('idle')

      // Wait until about one second is left: still denied before the deadline.
      await sleep(Math.max(0, deadlineMs - Date.now() - 1300))
      const nearEnd = await syncModeration(sockR)
      expect(nearEnd.ok && nearEnd.data.status).toBe('penalized')
      if (nearEnd.ok) {
        expect(nearEnd.data.penalty?.remainingSeconds ?? 0).toBeGreaterThan(0)
        expect(nearEnd.data.penalty?.remainingSeconds ?? 99).toBeLessThanOrEqual(2)
      }
      const blockedNearEnd = await join(sockR, 'duo')
      expect(blockedNearEnd).toMatchObject({ ok: false, error: { code: 'PENALTY_ACTIVE' } })
      expect(await snapshotState(sockR)).toBe('idle')

      // Cross the deadline: the server restores eligibility with four lifelines.
      await sleep(Math.max(0, deadlineMs - Date.now()) + 500)
      const restored = await syncModeration(sockR)
      expect(restored.ok, JSON.stringify(restored)).toBe(true)
      if (restored.ok) {
        expect(restored.data).toMatchObject({
          status: 'clear',
          lifelinesRemaining: 4,
          finalWarning: false,
          penalty: null,
        })
      }
      const httpRestored = await api('GET', '/api/moderation/state', { cookie: memberR.cookie })
      expect(moderationStateSchema.parse(httpRestored.body)).toMatchObject({
        status: 'clear',
        lifelinesRemaining: 4,
        penalty: null,
      })
      const rejoin = await join(sockR, 'duo')
      expect(rejoin.ok, JSON.stringify(rejoin)).toBe(true)
      expect((rejoin.ok ? (rejoin.data as { state: string }).state : '') as string).toBe('queued')
      expect((await cancel(sockR)).ok).toBe(true)

      // The penalty row is kept as history (expired, not lifted).
      const row = await prisma.penalty.findFirstOrThrow({
        where: { publicRef: penaltyRef, userId: memberR.userId },
      })
      expect(row.liftedAt).toBeNull()
      expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 50)

      // Re-match with the same partner: retrying the exact fifth message id
      // after expiry replays the stored decision (blocked, no fresh penalty,
      // no second eviction) and starts the new cycle at four lifelines.
      const second = await matchTogether(sockR, sockS)
      expect(second.roomId).not.toBe(first.roomId)
      const retried = await send(sockR, second.roomId, penaltyMessageId, BANGLISH_THREAT)
      expect(retried).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
      const retryWarning = await waitWarning(sockR, penaltyMessageId)
      expect(retryWarning).toMatchObject({
        ruleCode: 'threats',
        lifelinesRemaining: 4,
        finalWarning: false,
      })
      expect(await snapshotState(sockR)).toBe('in_room')
      expect(await snapshotState(sockS)).toBe('in_room')
      expect(await prisma.penalty.count({ where: { userId: memberR.userId } })).toBe(1)
      expect(await prisma.moderationEvent.count({ where: { targetUserId: memberR.userId } })).toBe(
        5,
      )

      // A new message id is classified normally in the restored cycle (3 left).
      const newViolationId = nextMessageId('d6')
      expect(await send(sockR, second.roomId, newViolationId, ABUSE)).toMatchObject({
        ok: false,
        error: { code: 'MESSAGE_BLOCKED' },
      })
      expect((await waitWarning(sockR, newViolationId)).lifelinesRemaining).toBe(3)
      expect(await snapshotState(sockS)).toBe('in_room')
      expect(await prisma.moderationEvent.count({ where: { targetUserId: memberR.userId } })).toBe(
        6,
      )
      expect(await prisma.penalty.count({ where: { userId: memberR.userId } })).toBe(1)

      // Peer isolation held for the whole run.
      const peerRaw = JSON.stringify(trackerS.raw)
      expect(trackerS.messages).toHaveLength(0)
      for (const text of [ABUSE, THREAT, SEXUAL, HARASSMENT, BANGLISH_THREAT]) {
        expect(peerRaw).not.toContain(text)
      }
    } finally {
      sockR.disconnect()
      sockS.disconnect()
    }
  }, 90_000)

  it('never wrote rejected message text to the API process logs', () => {
    // Every rejected phrase used above must be absent from stdout + stderr of
    // both API processes (run at LOG_LEVEL=warn, so warning lines are included).
    expect(apiLogs.length).toBeGreaterThan(0)
    const lower = apiLogs.toLowerCase()
    for (const text of REJECTED_TEXTS) {
      expect(lower, `rejected text leaked to logs: ${text}`).not.toContain(text.toLowerCase())
    }
  })
})
