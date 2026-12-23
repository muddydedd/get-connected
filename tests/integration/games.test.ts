/**
 * Phase 17 acceptance suite: shared multiplayer runtime (P17.01-P17.05).
 *
 * Runs against a throw-away PostgreSQL database and the built API in a child
 * process with the deterministic test adapter enabled (GAMES_TEST_ADAPTER=true,
 * NODE_ENV=test). It exercises the real socket layer, matchmaking snapshots,
 * per-room game lock, live state and PostgreSQL settlement:
 *
 *  - the public Games catalogue reports readiness from the registered adapters;
 *  - invitations need unanimous consent, can be declined, cancelled, raced or
 *    allowed to lapse, and only one game can be open per room;
 *  - clients submit intentions only: forged seats, forged outcomes, stale
 *    versions, out-of-turn moves and replayed actions are refused;
 *  - a reconnect resumes the live game exactly where it stopped;
 *  - a finished game settles once (game_results + match_history) and profile
 *    stats count it once; a rematch needs fresh unanimous consent and settles
 *    under a new game key;
 *  - resignation forfeits once; leaving, penalties and room exits abort without
 *    a result; guest seats settle with no durable identity;
 *  - Squad rooms can play Ludo with four seats but never Chess.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { io as ioClient, type Socket } from 'socket.io-client'
import { accountRepository, createPrismaClient, type PrismaClient } from '@getconnected/db'
import {
  gameViewSchema,
  gamesOverviewSchema,
  inviteResponseSchema,
  matchFoundEventSchema,
  parseServerEnv,
  registerResponseSchema,
  sendFriendRequestResponseSchema,
  type GameView,
  type MatchFoundEvent,
  type RegisterResponse,
  type RoomMember,
  type RoomType,
} from '@getconnected/contracts'
import { createIsolatedDatabase, repoRoot, type IsolatedDatabase } from './helpers/test-db.js'
import { withVerificationTicket } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

const WEB_ORIGIN = 'http://localhost:8080'
/** Invitation lifetime for this suite (seconds); shortened to exercise expiry. */
const INVITE_TTL_SECONDS = 3
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

let database: IsolatedDatabase
let prisma: PrismaClient
let apiProcess: ChildProcess | undefined
let baseUrl = ''
const openSockets: Socket[] = []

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
  error: { code: 'NO_ACK', message: 'no acknowledgement', requestId: '', retryable: false },
}

const VALIDATION_ERROR = 'VALIDATION_ERROR'
const ROOM_UNAVAILABLE = 'ROOM_UNAVAILABLE'
const GAME_CONFLICT = 'GAME_CONFLICT'
const ILLEGAL_ACTION = 'ILLEGAL_ACTION'
const GAME_UNAVAILABLE = 'GAME_UNAVAILABLE'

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
  tag: string
  handle: string
  nickname: string
  password: string
  cookie: string
  userId: string
}

async function createMember(nickname: string): Promise<Member> {
  const password = `MuddyPass1${unique()}`
  const registered = await api<RegisterResponse>('POST', '/api/auth/register', {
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
  const row = await prisma.user.findUniqueOrThrow({
    where: { publicRef: parsed.account.publicRef },
  })
  const login = await api('POST', '/api/auth/login', {
    body: { handle: parsed.account.handle, password, rememberMe: false },
  })
  expect(login.status, login.text).toBe(200)
  return {
    publicRef: parsed.account.publicRef,
    tag: parsed.account.tag,
    handle: parsed.account.handle,
    nickname,
    password,
    cookie: cookiePair(login.cookies, 'gc_session') ?? '',
    userId: row.id,
  }
}

async function befriend(a: Member, b: Member): Promise<void> {
  const sent = await api('POST', '/api/friends/requests', {
    cookie: a.cookie,
    body: { handle: b.handle },
  })
  expect(sent.status, sent.text).toBe(200)
  const parsed = sendFriendRequestResponseSchema.parse(sent.body)
  if (parsed.outcome === 'ACCEPTED') return
  const outgoing = parsed.overview.outgoing.find((row) => row.publicRef === b.publicRef)
  expect(outgoing, 'sender sees the outgoing request').toBeTruthy()
  const accepted = await api('POST', `/api/friends/requests/${outgoing!.requestId}/accept`, {
    cookie: b.cookie,
  })
  expect(accepted.status, accepted.text).toBe(200)
}

/** Forms a private Duo or Squad room through real friend invitations. */
async function formRoom(inviter: Member, invitees: Member[], roomType: RoomType): Promise<string> {
  const created = await api('POST', '/api/invites', {
    cookie: inviter.cookie,
    body: { inviteeRefs: invitees.map((member) => member.publicRef), roomType, intent: 'ROOM' },
  })
  expect(created.status, created.text).toBe(200)
  const ref = inviteResponseSchema.parse(created.body).invite.ref
  let roomId: string | null = null
  for (const invitee of invitees) {
    const accepted = await api('POST', `/api/invites/${ref}/accept`, { cookie: invitee.cookie })
    expect(accepted.status, accepted.text).toBe(200)
    const view = inviteResponseSchema.parse(accepted.body).invite
    if (view.roomId) roomId = view.roomId
  }
  expect(roomId, 'the last accept completes the room').toBeTruthy()
  return roomId!
}

// ---------------------------------------------------------------------------
// Socket helpers
// ---------------------------------------------------------------------------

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
    let timer = setTimeout(() => {
      socket.close()
      reject(new Error('socket connect timeout'))
    }, 6000)
    socket.once('connect_error', (error) => {
      clearTimeout(timer)
      socket.close()
      reject(new Error(`connect_error: ${error.message}`))
    })
    socket.once('connect', () => {
      clearTimeout(timer)
      timer = setTimeout(() => resolveConnect(socket), 2500)
      socket.once('presence:site', () => {
        clearTimeout(timer)
        setTimeout(() => resolveConnect(socket), 60)
      })
    })
  })
}

function emitAck<T>(socket: Socket, event: string, payload: unknown): Promise<Ack<T>> {
  return new Promise((resolveAck) => {
    const timer = setTimeout(() => resolveAck(NO_ACK), 8000)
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

interface Parse<T> {
  parse(value: unknown): T
}

interface Watch {
  socket: Socket
  events: Array<{ event: string; payload: unknown }>
}

const WATCHED_EVENTS = ['game:update', 'match:found', 'room:ended'] as const

function watch(socket: Socket): Watch {
  const w: Watch = { socket, events: [] }
  for (const name of WATCHED_EVENTS) {
    socket.on(name, (payload: unknown) => {
      w.events.push({ event: name, payload })
    })
  }
  return w
}

function nextEvent(w: Watch, name: string): { event: string; payload: unknown } | undefined {
  const index = w.events.findIndex((entry) => entry.event === name)
  if (index < 0) return undefined
  return w.events.splice(index, 1)[0]
}

async function waitForEvent<T>(
  w: Watch,
  event: string,
  schema: Parse<T>,
  predicate: (value: T) => boolean = () => true,
  timeoutMs = 12_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const entry = nextEvent(w, event)
    if (entry) {
      let parsed: T | null
      try {
        parsed = schema.parse(entry.payload)
      } catch {
        parsed = null
      }
      if (parsed !== null && predicate(parsed)) return parsed
      continue
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${event}`)
    }
    await sleep(25)
  }
}

let sequence = 0
function token(prefix: string): string {
  sequence += 1
  return `${prefix}-${sequence}-${Date.now().toString(36)}`
}

// ---------------------------------------------------------------------------
// Game helpers
// ---------------------------------------------------------------------------

async function command(
  socket: Socket,
  body: Record<string, unknown> & { roomId: string; command: string },
): Promise<Ack<GameView>> {
  const ack = await emitAck<GameView>(socket, 'game:command', {
    requestId: token('req'),
    idempotencyKey: token('cmd'),
    ...body,
  })
  if (ack.ok) gameViewSchema.parse(ack.data)
  return ack
}

async function commandOk(
  socket: Socket,
  body: Record<string, unknown> & { roomId: string; command: string },
): Promise<GameView> {
  const ack = await command(socket, body)
  expect(ack.ok, `game:command refused: ${JSON.stringify(ack)}`).toBe(true)
  if (!ack.ok) throw new Error('expected an ok game:command acknowledgement')
  return ack.data
}

async function act(
  socket: Socket,
  roomId: string,
  view: GameView,
  action: Record<string, unknown>,
  overrides: {
    actionId?: string
    version?: number
    gameId?: string
    extra?: Record<string, unknown>
  } = {},
): Promise<Ack<GameView>> {
  const ack = await emitAck<GameView>(socket, 'game:action', {
    requestId: token('req'),
    roomId,
    gameId: overrides.gameId ?? view.gameId,
    version: overrides.version ?? view.version,
    actionId: overrides.actionId ?? token('act'),
    action,
    ...(overrides.extra ?? {}),
  })
  if (ack.ok) gameViewSchema.parse(ack.data)
  return ack
}

async function actOk(
  socket: Socket,
  roomId: string,
  view: GameView,
  action: Record<string, unknown>,
  overrides: { actionId?: string; version?: number; gameId?: string } = {},
): Promise<GameView> {
  const ack = await act(socket, roomId, view, action, overrides)
  expect(ack.ok, `game:action refused: ${JSON.stringify(ack)}`).toBe(true)
  if (!ack.ok) throw new Error('expected an ok game:action acknowledgement')
  return ack.data
}

async function sync(socket: Socket, roomId: string): Promise<GameView> {
  const ack = await emitAck<GameView>(socket, 'game:sync', { requestId: token('req'), roomId })
  expect(ack.ok, `game:sync refused: ${JSON.stringify(ack)}`).toBe(true)
  if (!ack.ok) throw new Error('expected an ok game:sync acknowledgement')
  return gameViewSchema.parse(ack.data)
}

interface RaceState {
  progress: number[]
  turnSeat: number | null
  winnerSeat: number | null
  target: number
}

function raceOf(view: GameView): RaceState {
  const snapshot = view.snapshot as Partial<RaceState> | null
  if (!snapshot || !Array.isArray(snapshot.progress)) throw new Error('missing race snapshot')
  return {
    progress: [...snapshot.progress],
    turnSeat: typeof snapshot.turnSeat === 'number' ? snapshot.turnSeat : null,
    winnerSeat: typeof snapshot.winnerSeat === 'number' ? snapshot.winnerSeat : null,
    target: snapshot.target ?? 9,
  }
}

function seatOf(view: GameView, publicRef: string): number {
  const found = view.seats.find(
    (seat) => seat.member.kind === 'member' && seat.member.publicRef === publicRef,
  )
  if (!found) throw new Error(`no seat for ${publicRef}`)
  return found.seat
}

const nextMatch = (w: Watch): Promise<MatchFoundEvent> =>
  waitForEvent(w, 'match:found', matchFoundEventSchema)

async function queueJoin(socket: Socket, roomType: RoomType): Promise<void> {
  const ack = await emitAck<{ state: string }>(socket, 'queue:join', {
    requestId: token('join'),
    roomType,
  })
  expect(ack.ok, `queue:join refused: ${JSON.stringify(ack)}`).toBe(true)
}

function memberOfSeat(view: GameView, seat: number): RoomMember {
  const found = view.seats.find((entry) => entry.seat === seat)
  if (!found) throw new Error(`no seat ${seat}`)
  return found.member
}

/** Plays the deterministic race until `winnerSeat` reaches the target. */
async function playToFinish(
  roomId: string,
  initial: GameView,
  socketsBySeat: (seat: number) => Socket,
): Promise<GameView> {
  let view = initial
  for (let step = 0; step < 64; step += 1) {
    if (view.phase === 'finished') return view
    const race = raceOf(view)
    const turn = race.turnSeat
    if (turn === null) throw new Error('active game without a turn')
    const gap = race.target - (race.progress[turn] ?? 0)
    const amount = Math.min(3, Math.max(1, gap))
    view = await actOk(socketsBySeat(turn), roomId, view, { type: 'MOVE', amount })
  }
  throw new Error('game did not finish')
}

const ABUSE = 'fuck you'
const THREAT = 'I will kill you tonight'
const SEXUAL = 'send nudes'
const HARASSMENT = 'nobody likes you'
const BANGLISH_THREAT = 'toke mere felbo'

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
      PRESENCE_LEASE_SECONDS: '30',
      PRESENCE_GRACE_SECONDS: '30',
      MATCH_TICK_MS: '150',
      GAMES_TEST_ADAPTER: 'true',
      GAME_INVITE_TTL_SECONDS: String(INVITE_TTL_SECONDS),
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
  if (prisma) await prisma.$disconnect()
  if (database) await database.drop()
})

// ---------------------------------------------------------------------------
// P17.03: public Games catalogue
// ---------------------------------------------------------------------------

describe('public Games catalogue (P17.03)', () => {
  it('lists both board games with the room sizes each seats and live adapter readiness', async () => {
    const result = await api('GET', '/api/games')
    expect(result.status, result.text).toBe(200)
    const overview = gamesOverviewSchema.parse(result.body)
    expect(overview.games.map((game) => game.gameType)).toEqual(['LUDO', 'CHESS'])
    const ludo = overview.games.find((game) => game.gameType === 'LUDO')!
    const chess = overview.games.find((game) => game.gameType === 'CHESS')!
    expect(ludo).toMatchObject({
      label: 'Ludo',
      roomTypes: ['duo', 'squad'],
      players: { min: 2, max: 4 },
      ready: true,
    })
    // Chess is Duo only: its player range and room sizes never include Squad.
    expect(chess).toMatchObject({
      label: 'Chess',
      roomTypes: ['duo'],
      players: { min: 2, max: 2 },
      ready: true,
    })
    expect(overview.serverTime).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// P17.01/P17.02: invitation consent, intentions, versions, replay, reconnect
// ---------------------------------------------------------------------------

describe('shared game lifecycle (P17.01, P17.02)', () => {
  it('starts only when everyone accepts; personalized views, forced turns, replays and reconnects behave', async () => {
    const a = await createMember('GameAarav')
    const b = await createMember('GameBashar')
    const outsider = await createMember('GameOutsider')
    await befriend(a, b)
    const roomId = await formRoom(a, [b], 'duo')
    const sockA = await connectSocket(a.cookie)
    const sockB = await connectSocket(b.cookie)
    const sockOutsider = await connectSocket(outsider.cookie)
    const wA = watch(sockA)
    const wB = watch(sockB)

    // Nobody outside the room can sync, invite or act in it.
    const outsiderSync = await emitAck<GameView>(sockOutsider, 'game:sync', {
      requestId: token('req'),
      roomId,
    })
    expect(outsiderSync).toMatchObject({ ok: false, error: { code: ROOM_UNAVAILABLE } })
    expect(
      await command(sockOutsider, { roomId, command: 'INVITE', gameType: 'LUDO' }),
    ).toMatchObject({
      ok: false,
      error: { code: ROOM_UNAVAILABLE },
    })

    // --- invite: one member opens a START invitation; only the others' consent starts it ---
    const inviting = await commandOk(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' })
    expect(inviting.phase).toBe('inviting')
    expect(inviting.gameType).toBe('LUDO')
    expect(inviting.gameId).toBeNull()
    expect(inviting.invite).toMatchObject({
      kind: 'START',
      gameType: 'LUDO',
      accepted: [a.publicRef],
    })
    expect(inviting.invite?.by).toMatchObject({ kind: 'member', publicRef: a.publicRef })
    expect(inviting.invite!.expiresAt).toBeGreaterThan(inviting.serverTime)
    expect(inviting.selfSeat).toBe(seatOf(inviting, a.publicRef))

    const pushedToB = await waitForEvent(
      wA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'inviting',
    )
    const pushedInvitee = await waitForEvent(
      wB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'inviting',
    )
    expect(pushedInvitee.invite?.by).toMatchObject({ publicRef: a.publicRef })
    expect(pushedInvitee.invite?.accepted).toEqual([a.publicRef])
    expect(pushedToB.phase).toBe('inviting')
    // The inviter only accepted on their own behalf; the invitee has not.
    expect(pushedInvitee.invite?.accepted).not.toContain(b.publicRef)

    const syncedByB = await sync(sockB, roomId)
    expect(syncedByB.phase).toBe('inviting')

    // A repeated identical invitation is idempotent.
    const repeated = await commandOk(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' })
    expect(repeated.gameId).toBeNull()
    expect(repeated.invite?.accepted).toEqual([a.publicRef])

    // A second member racing to invite while an invitation is open loses.
    expect(await command(sockB, { roomId, command: 'INVITE', gameType: 'CHESS' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })

    // --- accept: the last consent starts the game on a fresh server board ---
    const started = await commandOk(sockB, { roomId, command: 'ACCEPT' })
    expect(started.phase).toBe('active')
    expect(started.gameId).toBeTruthy()
    expect(started.invite).toBeNull()
    expect(started.outcome).toBeNull()
    expect(started.version).toBeGreaterThan(inviting.version)
    expect(raceOf(started)).toEqual({ progress: [0, 0], turnSeat: 0, winnerSeat: null, target: 9 })
    // The accepting seat just moved: its own view has no legal actions now.
    expect(started.selfSeat).toBe(seatOf(started, b.publicRef))
    expect(started.legalActions).toEqual([])

    const activeForA = await waitForEvent(
      wA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'active' && v.gameId === started.gameId,
    )
    const activeForB = await waitForEvent(
      wB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'active' && v.gameId === started.gameId,
    )
    expect(activeForA.selfSeat).toBe(seatOf(activeForA, a.publicRef))
    expect(activeForA.legalActions.map((entry) => entry.amount).sort()).toEqual([1, 2, 3])
    expect(activeForB.legalActions).toEqual([])
    expect(raceOf(activeForA)).toEqual(raceOf(activeForB))

    const gameId = started.gameId!
    const version0 = started.version
    const seatA = seatOf(started, a.publicRef)
    const sockOfSeat = (seat: number): Socket => (seat === seatA ? sockA : sockB)
    const firstMover = sockOfSeat(raceOf(started).turnSeat!)
    const other = raceOf(started).turnSeat === seatA ? sockB : sockA

    // --- intentions only: forged seats and results are refused before the adapter ---
    const forgedSeat = await emitAck<GameView>(sockA, 'game:action', {
      requestId: token('req'),
      roomId,
      gameId,
      version: version0,
      actionId: token('act'),
      action: { type: 'MOVE', amount: 3 },
      seat: 1,
    })
    expect(forgedSeat).toMatchObject({ ok: false, error: { code: VALIDATION_ERROR } })
    expect(
      await act(sockA, roomId, started, { type: 'MOVE', amount: 3, outcome: 'WIN' }),
    ).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })
    expect(await act(sockA, roomId, started, { type: 'MOVE', amount: 9 })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })

    // Out-of-turn attempts (whoever is not on turn) leave the turn untouched.
    expect(await act(other, roomId, started, { type: 'MOVE', amount: 1 })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })

    // --- an accepted intention bumps the version exactly once and pushes to all ---
    wA.events.length = 0
    wB.events.length = 0
    const actionId = token('act')
    const afterFirst = await actOk(
      firstMover,
      roomId,
      started,
      { type: 'MOVE', amount: 3 },
      { actionId },
    )
    expect(afterFirst.version).toBe(version0 + 1)
    expect(afterFirst.gameId).toBe(gameId)
    expect(raceOf(afterFirst)).toMatchObject({ progress: [3, 0], turnSeat: 1 })
    // Each seat receives its own personalized push exactly once for this action,
    // and the old turn-holder no longer has legal actions in the pushed view.
    const pushForA = await waitForEvent(
      wA,
      'game:update',
      gameViewSchema,
      (v) => v.version === version0 + 1,
    )
    const pushForB = await waitForEvent(
      wB,
      'game:update',
      gameViewSchema,
      (v) => v.version === version0 + 1,
    )
    await sleep(100)
    const repeatedPushForA = wA.events.filter((entry) => {
      if (entry.event !== 'game:update') return false
      const parsed = gameViewSchema.parse(entry.payload)
      return parsed.phase === 'active' && parsed.version === version0 + 1
    })
    expect(repeatedPushForA).toHaveLength(0)
    expect(pushForA.selfSeat).toBe(seatOf(pushForA, a.publicRef))
    expect(pushForB.selfSeat).toBe(seatOf(pushForB, b.publicRef))
    const nowOnTurn = raceOf(pushForA).turnSeat!
    expect(nowOnTurn).not.toBe(raceOf(started).turnSeat)
    for (const pushed of [pushForA, pushForB]) {
      expect(pushed.legalActions.length > 0).toBe(pushed.selfSeat === nowOnTurn)
    }

    // --- replay of an applied action, even with a forged current version, is refused ---
    const replayAck = await act(
      firstMover,
      roomId,
      afterFirst,
      { type: 'MOVE', amount: 3 },
      { actionId },
    )
    expect(replayAck).toMatchObject({ ok: false, error: { code: GAME_CONFLICT } })

    // --- stale versions are refused ---
    expect(
      await act(other, roomId, afterFirst, { type: 'MOVE', amount: 1 }, { version: version0 }),
    ).toMatchObject({ ok: false, error: { code: GAME_CONFLICT } })
    // --- a foreign game id is refused ---
    expect(
      await act(
        other,
        roomId,
        afterFirst,
        { type: 'MOVE', amount: 1 },
        { gameId: token('foreigngame') },
      ),
    ).toMatchObject({ ok: false, error: { code: GAME_CONFLICT } })

    // --- one active game per room: no second invite, no rematch while playing ---
    expect(await command(sockA, { roomId, command: 'INVITE', gameType: 'CHESS' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(await command(sockA, { roomId, command: 'REMATCH' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })

    // --- duplicate submission: first wins, the second sees a stale version ---
    const bFirst = await actOk(other, roomId, afterFirst, { type: 'MOVE', amount: 1 })
    expect(bFirst.version).toBe(version0 + 2)
    expect(raceOf(bFirst)).toMatchObject({ progress: [3, 1], turnSeat: 0 })
    expect(await act(other, roomId, afterFirst, { type: 'MOVE', amount: 1 })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    const stillThere = await sync(sockA, roomId)
    expect(stillThere.version).toBe(version0 + 2)
    expect(raceOf(stillThere)).toMatchObject({ progress: [3, 1], turnSeat: 0 })

    // --- reconnect: the same principal resumes the live game mid-turn ---
    sockB.close()
    const sockB2 = await connectSocket(b.cookie)
    const resumed = await sync(sockB2, roomId)
    expect(resumed.phase).toBe('active')
    expect(resumed.gameId).toBe(gameId)
    expect(resumed.version).toBe(version0 + 2)
    expect(raceOf(resumed)).toMatchObject({ progress: [3, 1], turnSeat: 0 })
    expect(resumed.selfSeat).toBe(seatOf(resumed, b.publicRef))
    expect(resumed.legalActions).toEqual([])

    // The player who stayed connected sees the same live state, with the turn
    // back on the seat that started the game.
    expect(await sync(sockA, roomId)).toMatchObject({ version: version0 + 2, phase: 'active' })
    expect(raceOf(resumed).turnSeat).toBe(raceOf(started).turnSeat)
  }, 60_000)

  it('handles racing invitations, decline, cancel and expiry', async () => {
    const a = await createMember('RaceAarav')
    const b = await createMember('RaceBashar')
    await befriend(a, b)
    const roomId = await formRoom(a, [b], 'duo')
    const sockA = await connectSocket(a.cookie)
    const sockB = await connectSocket(b.cookie)
    const wA = watch(sockA)
    const wB = watch(sockB)

    // --- racing invitations: the per-room lock lets exactly one win ---
    const [ackA, ackB] = await Promise.all([
      command(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' }),
      command(sockB, { roomId, command: 'INVITE', gameType: 'CHESS' }),
    ])
    expect([ackA.ok, ackB.ok].sort()).toEqual([false, true])
    const winner = ackA.ok
      ? { ack: ackA, sock: sockA, member: a }
      : { ack: ackB, sock: sockB, member: b }
    const loser = ackA.ok
      ? { ack: ackB, sock: sockB, member: b }
      : { ack: ackA, sock: sockA, member: a }
    expect(loser.ack).toMatchObject({ ok: false, error: { code: GAME_CONFLICT } })
    if (!winner.ack.ok) throw new Error('expected one winner')
    const openInvite = winner.ack.data
    expect(openInvite.phase).toBe('inviting')
    expect(openInvite.invite?.by).toMatchObject({ publicRef: winner.member.publicRef })

    // --- decline: the invited player declines; the room returns to idle and says who declined ---
    const declined = await commandOk(loser.sock, { roomId, command: 'DECLINE' })
    expect(declined.phase).toBe('idle')
    expect(declined.invite).toBeNull()
    expect(declined.gameId).toBeNull()
    expect(declined.declinedBy).toMatchObject({ publicRef: loser.member.publicRef })
    const declinePush = await waitForEvent(
      wA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'idle' && v.declinedBy !== null,
    )
    const declinePushB = await waitForEvent(
      wB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'idle' && v.declinedBy !== null,
    )
    expect(declinePush.declinedBy).toMatchObject({ publicRef: loser.member.publicRef })
    expect(declinePushB.declinedBy).toMatchObject({ publicRef: loser.member.publicRef })
    // Nothing to decline or accept once idle.
    expect(await command(loser.sock, { roomId, command: 'DECLINE' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(await command(loser.sock, { roomId, command: 'ACCEPT' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })

    // --- cancel: the inviter withdraws; only the inviter may cancel ---
    const second = await commandOk(winner.sock, { roomId, command: 'INVITE', gameType: 'CHESS' })
    expect(second.phase).toBe('inviting')
    expect(second.declinedBy).toBeNull()
    expect(await command(loser.sock, { roomId, command: 'CANCEL' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    const cancelled = await commandOk(winner.sock, { roomId, command: 'CANCEL' })
    expect(cancelled.phase).toBe('idle')
    expect(cancelled.invite).toBeNull()
    expect(cancelled.declinedBy).toBeNull()
    void openInvite

    // --- expiry: an unanswered invitation lapses on its own and can no longer be accepted ---
    const third = await commandOk(winner.sock, { roomId, command: 'INVITE', gameType: 'LUDO' })
    expect(third.phase).toBe('inviting')
    const lapseMs = Math.max(0, third.invite!.expiresAt - third.serverTime)
    expect(lapseMs).toBeLessThanOrEqual(INVITE_TTL_SECONDS * 1000 + 50)
    // Drain stale events, then wait for the server-pushed lapse.
    wA.events.length = 0
    wB.events.length = 0
    const lapsedForA = await waitForEvent(
      wA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'idle',
      8000,
    )
    const lapsedForB = await waitForEvent(
      wB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'idle',
      8000,
    )
    expect(lapsedForA.invite).toBeNull()
    expect(lapsedForB.phase).toBe('idle')
    expect(await sync(sockA, roomId)).toMatchObject({ phase: 'idle', invite: null })
    expect(await command(loser.sock, { roomId, command: 'ACCEPT' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    // After the lapse a fresh invitation can be opened normally.
    const fresh = await commandOk(loser.sock, { roomId, command: 'INVITE', gameType: 'LUDO' })
    expect(fresh.phase).toBe('inviting')
    await commandOk(loser.sock, { roomId, command: 'CANCEL' })
  }, 60_000)
})

// ---------------------------------------------------------------------------
// P17.01/P17.02: settlement, stats, rematch consent, resignation
// ---------------------------------------------------------------------------

describe('settlement and rematch (P17.01, P17.02)', () => {
  it('settles a finished game once, counts stats once, and requires fresh unanimous consent to rematch', async () => {
    const a = await createMember('SettleAarav')
    const b = await createMember('SettleBashar')
    await befriend(a, b)
    const roomId = await formRoom(a, [b], 'duo')
    const sockA = await connectSocket(a.cookie)
    const sockB = await connectSocket(b.cookie)
    const wA = watch(sockA)
    const wB = watch(sockB)

    await commandOk(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' })
    const active = await commandOk(sockB, { roomId, command: 'ACCEPT' })
    expect(active.phase).toBe('active')
    const gameId = active.gameId!
    const seatA = seatOf(active, a.publicRef)
    const seatB = seatOf(active, b.publicRef)
    expect(seatA).not.toBe(seatB)
    const sockOfSeat = (seat: number): Socket => (seat === seatA ? sockA : sockB)
    const first = raceOf(active).turnSeat!

    // Play until a winner emerges: three +3 moves for the starting seat.
    let view = active
    const checkpoints: GameView[] = []
    for (let step = 0; step < 8 && view.phase === 'active'; step += 1) {
      const race = raceOf(view)
      const turn = race.turnSeat!
      const gap = race.target - (race.progress[turn] ?? 0)
      const actionId = token('act')
      view = await actOk(
        sockOfSeat(turn),
        roomId,
        view,
        {
          type: 'MOVE',
          amount: Math.min(3, Math.max(1, gap)),
        },
        { actionId },
      )
      checkpoints.push(view)
      if (step === 0) {
        // Replaying the very first applied action once the game is over must
        // still be refused; remember its id for later.
        ;(checkpoints as Array<GameView & { firstActionId?: string }>)[0]!.firstActionId = actionId
      }
    }
    expect(view.phase).toBe('finished')
    const winnerSeat = raceOf(view).winnerSeat
    expect(winnerSeat).not.toBeNull()
    const loserSeat = winnerSeat === seatA ? seatB : seatA
    expect(view.outcome).toMatchObject({
      status: 'FINISHED',
      reason: 'reached_target',
      winners: [winnerSeat],
      settled: true,
    })
    expect(view.outcome?.standings).toEqual([
      { seat: winnerSeat, outcome: 'WIN', rank: 1 },
      { seat: loserSeat, outcome: 'LOSS', rank: 2 },
    ])
    expect(memberOfSeat(view, winnerSeat!)).toMatchObject({
      kind: 'member',
      publicRef: winnerSeat === seatA ? a.publicRef : b.publicRef,
    })
    expect(view.gameId).toBe(gameId)
    expect(view.legalActions).toEqual([])
    const finishedPush = await waitForEvent(
      wB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === gameId,
    )
    expect(finishedPush.outcome?.winners).toEqual([winnerSeat])

    // --- the result is durable and settled exactly once ---
    const resultRows = await prisma.gameResult.findMany({ where: { gameKey: gameId } })
    expect(resultRows).toHaveLength(1)
    expect(resultRows[0]).toMatchObject({ gameType: 'LUDO', playerCount: 2, conversationRef: null })
    const participants = await prisma.gameParticipant.findMany({
      where: { gameResultId: resultRows[0]!.id },
      orderBy: { seat: 'asc' },
    })
    expect(participants).toHaveLength(2)
    expect(participants.find((row) => row.seat === winnerSeat)).toMatchObject({
      outcome: 'WIN',
      rank: 1,
    })
    expect(participants.find((row) => row.seat === loserSeat)).toMatchObject({
      outcome: 'LOSS',
      rank: 2,
    })
    const memberIdOfSeat = (seat: number): string => (seat === seatA ? a.userId : b.userId)
    expect(participants.find((row) => row.seat === winnerSeat)?.userId).toBe(
      memberIdOfSeat(winnerSeat!),
    )
    expect(participants.find((row) => row.seat === loserSeat)?.userId).toBe(
      memberIdOfSeat(loserSeat),
    )
    const historyRows = await prisma.matchHistory.findMany({
      where: { gameResultId: resultRows[0]!.id },
      orderBy: { outcome: 'asc' },
    })
    expect(historyRows).toHaveLength(2)
    expect(historyRows.find((row) => row.userId === memberIdOfSeat(winnerSeat!))?.outcome).toBe(
      'WIN',
    )
    expect(historyRows.find((row) => row.userId === memberIdOfSeat(loserSeat))?.outcome).toBe(
      'LOSS',
    )

    // Stats count the settled game once for each member.
    const winnerRef = winnerSeat === seatA ? a.publicRef : b.publicRef
    const loserRef = winnerSeat === seatA ? b.publicRef : a.publicRef
    const winnerDetails = await accountRepository.getPublicDetails(
      prisma,
      winnerRef,
      { viewerUserId: a.userId },
      new Date(),
    )
    const loserDetails = await accountRepository.getPublicDetails(
      prisma,
      loserRef,
      { viewerUserId: a.userId },
      new Date(),
    )
    expect(winnerDetails).toMatchObject({ gamesPlayed: 1, wins: 1 })
    expect(loserDetails).toMatchObject({ gamesPlayed: 1, wins: 0 })

    // --- late or replayed intentions after the finish change nothing and settle nothing new ---
    const replayId = (checkpoints[0] as GameView & { firstActionId?: string }).firstActionId!
    expect(
      await act(
        sockOfSeat(first),
        roomId,
        active,
        { type: 'MOVE', amount: 3 },
        { actionId: replayId },
      ),
    ).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(await act(sockOfSeat(first), roomId, view, { type: 'MOVE', amount: 1 })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    // A started game cannot be re-invited directly: a rematch is the only path.
    expect(await command(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)

    // --- rematch: one player's request is not enough; a decline returns to the result ---
    wA.events.length = 0
    wB.events.length = 0
    const rematchVote = await commandOk(sockA, { roomId, command: 'REMATCH' })
    expect(rematchVote.phase).toBe('inviting')
    expect(rematchVote.invite).toMatchObject({
      kind: 'REMATCH',
      gameType: 'LUDO',
      accepted: [a.publicRef],
    })
    expect(rematchVote.gameId).toBe(gameId)
    expect(rematchVote.outcome?.winners).toEqual([winnerSeat])
    const voteSeen = await waitForEvent(
      wB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'inviting' && v.invite?.kind === 'REMATCH',
    )
    expect(voteSeen.invite?.accepted).toEqual([a.publicRef])
    // A single request does not restart anything and settles nothing new.
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)
    expect(
      await prisma.matchHistory.count({ where: { userId: { in: [a.userId, b.userId] } } }),
    ).toBe(2)
    // The other player declines: the finished result is kept and says who declined.
    wA.events.length = 0
    const rematchDeclined = await commandOk(sockB, { roomId, command: 'DECLINE' })
    expect(rematchDeclined.phase).toBe('finished')
    expect(rematchDeclined.invite).toBeNull()
    expect(rematchDeclined.gameId).toBe(gameId)
    expect(rematchDeclined.outcome?.winners).toEqual([winnerSeat])
    expect(rematchDeclined.declinedBy).toMatchObject({ publicRef: b.publicRef })
    const declineSeen = await waitForEvent(
      wA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.declinedBy !== null,
    )
    expect(declineSeen.outcome?.winners).toEqual([winnerSeat])
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)
    expect(
      await prisma.matchHistory.count({ where: { userId: { in: [a.userId, b.userId] } } }),
    ).toBe(2)

    // --- fresh consent from everyone: a brand-new game starts under a new key ---
    wA.events.length = 0
    wB.events.length = 0
    const secondVote = await commandOk(sockA, { roomId, command: 'REMATCH' })
    expect(secondVote.phase).toBe('inviting')
    expect(secondVote.declinedBy).toBeNull()
    const restarted = await commandOk(sockB, { roomId, command: 'ACCEPT' })
    expect(restarted.phase).toBe('active')
    expect(restarted.gameId).toBeTruthy()
    expect(restarted.gameId).not.toBe(gameId)
    expect(restarted.invite).toBeNull()
    expect(restarted.outcome).toBeNull()
    expect(raceOf(restarted)).toEqual({
      progress: [0, 0],
      turnSeat: 0,
      winnerSeat: null,
      target: 9,
    })
    // The earlier settlement is untouched by the restart.
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)
    expect(
      await prisma.matchHistory.count({ where: { userId: { in: [a.userId, b.userId] } } }),
    ).toBe(2)
  }, 60_000)

  it('rematch needs fresh consent from every player: decline keeps the result, unanimous accept starts a new game key', async () => {
    const a = await createMember('RematchAarav')
    const b = await createMember('RematchBashar')
    await befriend(a, b)
    const roomId = await formRoom(a, [b], 'duo')
    const sockA = await connectSocket(a.cookie)
    const sockB = await connectSocket(b.cookie)
    const wA = watch(sockA)
    const wB = watch(sockB)

    // First game: A resigns immediately so B wins and it settles once.
    await commandOk(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' })
    const active = await commandOk(sockB, { roomId, command: 'ACCEPT' })
    const firstGameId = active.gameId!
    const seatA = seatOf(active, a.publicRef)
    const seatB = seatOf(active, b.publicRef)
    const forfeited = await commandOk(sockA, { roomId, command: 'RESIGN' })
    expect(forfeited.phase).toBe('finished')
    expect(forfeited.outcome).toMatchObject({
      status: 'FORFEIT',
      reason: 'resign',
      winners: [seatB],
      settled: true,
    })
    expect(forfeited.outcome?.standings).toContainEqual({ seat: seatA, outcome: 'LOSS', rank: 2 })
    expect(forfeited.outcome?.standings).toContainEqual({ seat: seatB, outcome: 'WIN', rank: null })
    // Resigning twice or acting after the forfeit is refused.
    expect(await command(sockA, { roomId, command: 'RESIGN' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    const settledFirst = await prisma.gameResult.findMany({ where: { gameKey: firstGameId } })
    expect(settledFirst).toHaveLength(1)
    const firstHistory = await prisma.matchHistory.findMany({
      where: { gameResultId: settledFirst[0]!.id },
    })
    expect(firstHistory).toHaveLength(2)
    expect(await prisma.matchHistory.count({ where: { userId: a.userId, outcome: 'LOSS' } })).toBe(
      1,
    )
    expect(await prisma.matchHistory.count({ where: { userId: b.userId, outcome: 'WIN' } })).toBe(1)

    // --- A asks for a rematch; B declines -> back to the previous result ---
    wA.events.length = 0
    wB.events.length = 0
    const vote = await commandOk(sockA, { roomId, command: 'REMATCH' })
    expect(vote.phase).toBe('inviting')
    expect(vote.invite).toMatchObject({
      kind: 'REMATCH',
      gameType: 'LUDO',
      accepted: [a.publicRef],
    })
    expect(vote.gameId).toBe(firstGameId)
    expect(vote.outcome?.winners).toEqual([seatB])
    const voteSeenByB = await waitForEvent(
      wB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'inviting' && v.invite?.kind === 'REMATCH',
    )
    expect(voteSeenByB.invite?.accepted).toEqual([a.publicRef])
    // While the rematch vote is open nobody can play and no second invite opens.
    expect(await command(sockA, { roomId, command: 'INVITE', gameType: 'CHESS' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    const declined = await commandOk(sockB, { roomId, command: 'DECLINE' })
    expect(declined.phase).toBe('finished')
    expect(declined.invite).toBeNull()
    expect(declined.gameId).toBe(firstGameId)
    expect(declined.outcome?.winners).toEqual([seatB])
    expect(declined.declinedBy).toMatchObject({ publicRef: b.publicRef })
    const declinePush = await waitForEvent(
      wA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.declinedBy !== null,
    )
    expect(declinePush.outcome?.winners).toEqual([seatB])
    expect(declinePush.declinedBy).toMatchObject({ publicRef: b.publicRef })
    // A declined rematch settles nothing again.
    expect(await prisma.gameResult.count({ where: { gameKey: firstGameId } })).toBe(1)
    expect(await prisma.matchHistory.count({ where: { userId: a.userId } })).toBe(1)
    expect(await prisma.matchHistory.count({ where: { userId: b.userId } })).toBe(1)

    // --- A asks again and B accepts: a brand-new game starts, the old result stays ---
    wA.events.length = 0
    wB.events.length = 0
    const secondVote = await commandOk(sockA, { roomId, command: 'REMATCH' })
    expect(secondVote.phase).toBe('inviting')
    expect(secondVote.declinedBy).toBeNull()
    const restarted = await commandOk(sockB, { roomId, command: 'ACCEPT' })
    expect(restarted.phase).toBe('active')
    expect(restarted.gameId).toBeTruthy()
    expect(restarted.gameId).not.toBe(firstGameId)
    expect(restarted.invite).toBeNull()
    expect(restarted.outcome).toBeNull()
    expect(restarted.version).toBeGreaterThan(secondVote.version)
    expect(raceOf(restarted)).toEqual({
      progress: [0, 0],
      turnSeat: 0,
      winnerSeat: null,
      target: 9,
    })
    const restartPush = await waitForEvent(
      wA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'active' && v.gameId === restarted.gameId,
    )
    expect(restartPush.outcome).toBeNull()
    // The old settlement is untouched: still one result and one history row each.
    expect(await prisma.gameResult.count({ where: { gameKey: firstGameId } })).toBe(1)
    expect(await prisma.matchHistory.count({ where: { userId: a.userId } })).toBe(1)
    expect(await prisma.matchHistory.count({ where: { userId: b.userId } })).toBe(1)

    // The rematch settles under its own game key once it finishes.
    const secondGameId = restarted.gameId!
    const sockOfSeat = (seat: number): Socket => (seat === seatA ? sockA : sockB)
    const finished = await playToFinish(roomId, restarted, sockOfSeat)
    expect(finished.phase).toBe('finished')
    expect(await prisma.gameResult.count({ where: { gameKey: secondGameId } })).toBe(1)
    expect(await prisma.gameResult.count({ where: { gameKey: firstGameId } })).toBe(1)
    expect(await prisma.matchHistory.count({ where: { userId: a.userId } })).toBe(2)
    expect(await prisma.matchHistory.count({ where: { userId: b.userId } })).toBe(2)
    void wB
  }, 60_000)
})

// ---------------------------------------------------------------------------
// P17.02: guests, Squad rules, leaving, penalties
// ---------------------------------------------------------------------------

describe('guests, Squad rules and aborts (P17.02, P17.03)', () => {
  it('seats a guest without a durable identity and settles the guest seat anonymously', async () => {
    const member = await createMember('GuestHost')
    const created = await api('POST', '/api/auth/guest', { body: { nickname: 'GuestPal' } })
    expect(created.status, created.text).toBe(200)
    const guestCookie = cookiePair(created.cookies, 'gc_guest') ?? ''
    expect(guestCookie).not.toBe('')
    const sockMember = await connectSocket(member.cookie)
    const sockGuest = await connectSocket(guestCookie)
    const wMember = watch(sockMember)
    const wGuest = watch(sockGuest)

    const matchMember = nextMatch(wMember)
    const matchGuest = nextMatch(wGuest)
    await queueJoin(sockMember, 'duo')
    await queueJoin(sockGuest, 'duo')
    const [foundMember, foundGuest] = await Promise.all([matchMember, matchGuest])
    expect(foundMember.roomId).toBe(foundGuest.roomId)
    const roomId = foundMember.roomId

    await commandOk(sockMember, { roomId, command: 'INVITE', gameType: 'LUDO' })
    const active = await commandOk(sockGuest, { roomId, command: 'ACCEPT' })
    expect(active.phase).toBe('active')
    const guestSeat = active.seats.find((seat) => seat.member.kind === 'guest')?.seat
    const memberSeat = active.seats.find((seat) => seat.member.kind === 'member')?.seat
    expect(guestSeat).toBeDefined()
    expect(memberSeat).toBeDefined()
    expect(active.selfSeat).toBe(guestSeat)
    expect(active.seats.find((seat) => seat.member.kind === 'guest')?.member).toEqual(
      foundGuest.self,
    )
    // The guest view never exposes a member's account id, handle or cookie.
    expect(JSON.stringify(active)).not.toContain(member.handle)
    expect(JSON.stringify(active)).not.toContain('gc_session')

    // An out-of-turn guest intention is refused as an illegal action, not a crash.
    const turn0 = raceOf(active).turnSeat!
    const offTurnSock = turn0 === guestSeat ? sockMember : sockGuest
    expect(await act(offTurnSock, roomId, active, { type: 'MOVE', amount: 1 })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })

    // Let the member win: whichever seat is on turn takes just enough to finish.
    let view = active
    const targetHolder = new Map<number, Socket>([
      [memberSeat!, sockMember],
      [guestSeat!, sockGuest],
    ])
    for (let step = 0; step < 32 && view.phase === 'active'; step += 1) {
      const race = raceOf(view)
      const turn = race.turnSeat!
      const gap = race.target - (race.progress[turn] ?? 0)
      // Seat 0 (whoever it is) plays 3, the other seat plays 1 so seat 0 wins.
      const amount = turn === 0 ? Math.min(3, Math.max(1, gap)) : 1
      view = await actOk(targetHolder.get(turn)!, roomId, view, { type: 'MOVE', amount })
    }
    expect(view.phase).toBe('finished')
    const winnerSeat = raceOf(view).winnerSeat
    expect(winnerSeat).toBe(0)
    const gameId = active.gameId!

    // Settlement: the member seat is linked once; the guest seat has no user row.
    const result = await prisma.gameResult.findUnique({
      where: { gameType_gameKey: { gameType: 'LUDO', gameKey: gameId } },
    })
    expect(result).not.toBeNull()
    const participants = await prisma.gameParticipant.findMany({
      where: { gameResultId: result!.id },
      orderBy: { seat: 'asc' },
    })
    expect(participants).toHaveLength(2)
    const guestRow = participants.find((row) => row.seat === guestSeat)
    const memberRow = participants.find((row) => row.seat === memberSeat)
    expect(guestRow?.userId).toBeNull()
    expect(memberRow?.userId).toBe(member.userId)
    expect(guestRow?.outcome).toBe(winnerSeat === guestSeat ? 'WIN' : 'LOSS')
    expect(memberRow?.outcome).toBe(winnerSeat === memberSeat ? 'WIN' : 'LOSS')
    // Only the member seat contributes a match history row and profile stat.
    const history = await prisma.matchHistory.findMany({ where: { gameResultId: result!.id } })
    expect(history).toHaveLength(1)
    expect(history[0]?.userId).toBe(member.userId)
    const details = await accountRepository.getPublicDetails(
      prisma,
      member.publicRef,
      { viewerUserId: member.userId },
      new Date(),
    )
    expect(details?.gamesPlayed).toBe(1)
    expect(details?.wins).toBe(winnerSeat === memberSeat ? 1 : 0)
  }, 60_000)

  it('seats four players in Squad Ludo, refuses Squad Chess server-side, and aborts on a voluntary leave', async () => {
    const a = await createMember('SquadAarav')
    const b = await createMember('SquadBashar')
    const c = await createMember('SquadChobi')
    const d = await createMember('SquadDolon')
    await befriend(a, b)
    await befriend(a, c)
    await befriend(a, d)
    const roomId = await formRoom(a, [b, c, d], 'squad')
    const sockA = await connectSocket(a.cookie)
    const sockB = await connectSocket(b.cookie)
    const sockC = await connectSocket(c.cookie)
    const sockD = await connectSocket(d.cookie)
    const wA = watch(sockA)
    const wC = watch(sockC)
    const wD = watch(sockD)

    // Chess can never start in a Squad room, from any member, at any point.
    expect(await command(sockA, { roomId, command: 'INVITE', gameType: 'CHESS' })).toMatchObject({
      ok: false,
      error: { code: GAME_UNAVAILABLE },
    })
    expect(await command(sockC, { roomId, command: 'INVITE', gameType: 'CHESS' })).toMatchObject({
      ok: false,
      error: { code: GAME_UNAVAILABLE },
    })
    expect(await sync(sockA, roomId)).toMatchObject({ phase: 'idle', gameType: null })

    // Ludo seats all four: one acceptance is not enough until every seat agrees.
    const inviting = await commandOk(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' })
    expect(inviting.phase).toBe('inviting')
    expect(inviting.seats).toHaveLength(4)
    // The inviter accepting again is a harmless no-op.
    expect((await commandOk(sockA, { roomId, command: 'ACCEPT' })).phase).toBe('inviting')
    const two = await commandOk(sockB, { roomId, command: 'ACCEPT' })
    expect(two.phase).toBe('inviting')
    expect(two.invite?.accepted).toHaveLength(2)
    const three = await commandOk(sockC, { roomId, command: 'ACCEPT' })
    expect(three.phase).toBe('inviting')
    expect(three.invite?.accepted).toHaveLength(3)
    const started = await commandOk(sockD, { roomId, command: 'ACCEPT' })
    expect(started.phase).toBe('active')
    expect(started.seats).toHaveLength(4)
    expect(started.selfSeat).toBe(seatOf(started, d.publicRef))
    expect(raceOf(started)).toEqual({
      progress: [0, 0, 0, 0],
      turnSeat: 0,
      winnerSeat: null,
      target: 9,
    })
    const gameId = started.gameId!

    // Only the seat on turn has legal moves, and only its own socket can play it.
    const bySeat = new Map<number, Socket>([
      [seatOf(started, a.publicRef), sockA],
      [seatOf(started, b.publicRef), sockB],
      [seatOf(started, c.publicRef), sockC],
      [seatOf(started, d.publicRef), sockD],
    ])
    const turnSeat = raceOf(started).turnSeat!
    expect(started.selfSeat).toBe(seatOf(started, d.publicRef))
    const notOnTurnSeat = (turnSeat + 1) % 4
    expect(
      await act(bySeat.get(notOnTurnSeat)!, roomId, started, { type: 'MOVE', amount: 1 }),
    ).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })
    const moved = await actOk(bySeat.get(turnSeat)!, roomId, started, { type: 'MOVE', amount: 3 })
    expect(raceOf(moved)).toMatchObject({ progress: [3, 0, 0, 0], turnSeat: 1 })

    // --- voluntary leave: the game aborts without a result and the room ends for everyone ---
    const left = await emitAck<{ roomId: string; ended: boolean }>(sockB, 'room:leave', {
      requestId: token('req'),
      roomId,
    })
    expect(left.ok, `room:leave refused: ${JSON.stringify(left)}`).toBe(true)
    const abortedForA = await waitForEvent(
      wA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'aborted' && v.abortReason === 'left',
    )
    expect(abortedForA.gameId).toBe(gameId)
    expect(abortedForA.outcome).toBeNull()
    expect(abortedForA.legalActions).toEqual([])
    const abortedForC = await waitForEvent(
      wC,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'aborted' && v.abortReason === 'left',
    )
    expect(abortedForC.outcome).toBeNull()
    const abortedForD = await waitForEvent(
      wD,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'aborted' && v.abortReason === 'left',
    )
    expect(abortedForD.phase).toBe('aborted')

    // An aborted game is never settled.
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(0)
    expect(
      await prisma.matchHistory.count({
        where: { userId: { in: [a.userId, b.userId, c.userId, d.userId] } },
      }),
    ).toBe(0)

    // A confirmed departure ends the room for everyone (leave policy), so the
    // remaining peers cannot sync or keep playing in it.
    const afterAbort = await emitAck<GameView>(sockA, 'game:sync', {
      requestId: token('req'),
      roomId,
    })
    expect(afterAbort).toMatchObject({ ok: false, error: { code: ROOM_UNAVAILABLE } })
    expect(await act(sockA, roomId, moved, { type: 'MOVE', amount: 1 })).toMatchObject({
      ok: false,
      error: { code: ROOM_UNAVAILABLE },
    })
    // Even a stale game record can never be resumed: no live state survives.
    const late = await command(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' })
    expect(late).toMatchObject({ ok: false, error: { code: ROOM_UNAVAILABLE } })
  }, 60_000)

  it('aborts the game without a result when a penalized player is evicted from the room', async () => {
    const a = await createMember('PenaltyAarav')
    const b = await createMember('PenaltyBashar')
    await befriend(a, b)
    const roomId = await formRoom(a, [b], 'duo')
    const sockA = await connectSocket(a.cookie)
    const sockB = await connectSocket(b.cookie)
    const wA = watch(sockA)

    await commandOk(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' })
    const active = await commandOk(sockB, { roomId, command: 'ACCEPT' })
    const gameId = active.gameId!

    // B breaks chat rules five times: warnings, then the penalty evicts B.
    const violations = [ABUSE, THREAT, SEXUAL, HARASSMENT, BANGLISH_THREAT]
    const acks: Array<Ack<unknown>> = []
    for (const [index, body] of violations.entries()) {
      const ack = await emitAck<unknown>(sockB, 'chat:send', {
        requestId: token('req'),
        roomId,
        clientMessageId: token(`violation${index}`),
        body,
      })
      acks.push(ack)
    }
    for (const ack of acks.slice(0, 4)) {
      expect(ack).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
    }
    expect(acks[4]).toMatchObject({ ok: false, error: { code: 'PENALTY_ACTIVE' } })

    // A is a peer of a penalized player: the game aborts with reason `penalty`.
    const aborted = await waitForEvent(
      wA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'aborted' && v.abortReason === 'penalty',
    )
    expect(aborted.gameId).toBe(gameId)
    expect(aborted.outcome).toBeNull()
    // A penalty is not a finish: nothing is settled for this game.
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(0)
    expect(
      await prisma.matchHistory.count({ where: { userId: { in: [a.userId, b.userId] } } }),
    ).toBe(0)
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Payload hygiene
// ---------------------------------------------------------------------------

describe('game channel authentication (P17.01)', () => {
  it('refuses anonymous sockets and never trusts a seat claimed by a non-participant', async () => {
    const anonymous = await connectSocket(undefined)
    const syncAck = await emitAck<GameView>(anonymous, 'game:sync', {
      requestId: token('req'),
      roomId: '00000000-0000-4000-8000-000000000000',
    })
    expect(syncAck.ok).toBe(false)
    const commandAck = await command(anonymous, {
      roomId: '00000000-0000-4000-8000-000000000000',
      command: 'INVITE',
      gameType: 'LUDO',
    })
    expect(commandAck.ok).toBe(false)
  })

  it('rejects malformed game payloads with a typed validation error', async () => {
    const member = await createMember('PayloadTester')
    const sock = await connectSocket(member.cookie)
    const badCommand = await emitAck<GameView>(sock, 'game:command', {
      requestId: token('req'),
      roomId: token('room'),
      command: 'INVITE',
    })
    expect(badCommand).toMatchObject({ ok: false, error: { code: VALIDATION_ERROR } })
    const bogusAction = await emitAck<GameView>(sock, 'game:action', {
      requestId: token('req'),
      roomId: token('room'),
      gameId: token('game'),
      version: 1,
      actionId: token('act'),
      action: { type: 'not-upper', amount: 2 },
    })
    expect(bogusAction).toMatchObject({ ok: false, error: { code: VALIDATION_ERROR } })
  })
})
