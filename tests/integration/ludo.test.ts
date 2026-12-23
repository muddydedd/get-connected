/**
 * Phase 18 acceptance suite: real multiplayer Ludo for Duo and Squad (P18.01-P18.05).
 *
 * Runs against a throw-away PostgreSQL database and the built API in a child
 * process with the REAL Ludo (and, from Phase 19, real Chess) adapters
 * registered; no test-only adapter is enabled. Dice come from the server's cryptographic
 * generator, so every assertion below is about invariants the rules guarantee
 * whatever the roll, never about a chosen die:
 *
 *  - two and four seats start from the real invitation lifecycle with all
 *    tokens in base, only ROLL legal for the seat on turn;
 *  - out-of-turn rolls, a second roll while a six waits for its move, forged
 *    seats and unknown tokens are refused without losing the valid turn;
 *  - a Duo game played to the end ranks both seats, settles the result exactly
 *    once and restarts only after fresh unanimous rematch consent;
 *  - a Squad game cycles seats 0 -> 1 -> 2 -> 3 -> 0 (extra rolls keep the
 *    turn), and a departure aborts it with no result;
 *  - a pending roll survives reconnection: two fresh clients sync the exact
 *    same snapshot, die and legal moves as the live holder;
 *  - finished-game actions, replays and stale versions are refused.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL (the same as the
 * other integration suites).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { io as ioClient, type Socket } from 'socket.io-client'
import { createPrismaClient, type PrismaClient } from '@getconnected/db'
import {
  gameViewSchema,
  inviteResponseSchema,
  parseServerEnv,
  registerResponseSchema,
  sendFriendRequestResponseSchema,
  type GameView,
  type RegisterResponse,
  type RoomType,
} from '@getconnected/contracts'
import { createIsolatedDatabase, repoRoot, type IsolatedDatabase } from './helpers/test-db.js'
import { withVerificationTicket } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

const WEB_ORIGIN = 'http://localhost:8080'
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

const WATCHED_EVENTS = ['game:update', 'room:ended'] as const

function watch(socket: Socket): Watch {
  const w: Watch = { socket, events: [] }
  for (const name of WATCHED_EVENTS) {
    socket.on(name, (payload: unknown) => {
      w.events.push({ event: name, payload })
    })
  }
  return w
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
    const index = w.events.findIndex((entry) => entry.event === event)
    if (index >= 0) {
      const entry = w.events.splice(index, 1)[0]
      let parsed: T | null
      try {
        parsed = schema.parse(entry?.payload)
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
  overrides: { actionId?: string; version?: number; gameId?: string } = {},
): Promise<Ack<GameView>> {
  const ack = await emitAck<GameView>(socket, 'game:action', {
    requestId: token('req'),
    roomId,
    gameId: overrides.gameId ?? view.gameId,
    version: overrides.version ?? view.version,
    actionId: overrides.actionId ?? token('act'),
    action,
  })
  if (ack.ok) gameViewSchema.parse(ack.data)
  return ack
}

async function sync(socket: Socket, roomId: string): Promise<GameView> {
  const ack = await emitAck<GameView>(socket, 'game:sync', { requestId: token('req'), roomId })
  expect(ack.ok, `game:sync refused: ${JSON.stringify(ack)}`).toBe(true)
  if (!ack.ok) throw new Error('expected an ok game:sync acknowledgement')
  return gameViewSchema.parse(ack.data)
}

interface LudoSnap {
  variant: string
  seats: number
  colours: string[]
  tokens: number[][]
  turnSeat: number | null
  phase: string
  die: number | null
  sixStreak: number
  ranked: number[]
  moveCount: number
  rollCount: number
  lastAction: Record<string, unknown> | null
}

/** Reads the authoritative Ludo snapshot out of a GameView. */
function ludoOf(view: GameView): LudoSnap {
  const snapshot = view.snapshot as Partial<LudoSnap> | null
  if (
    !snapshot ||
    snapshot.variant !== 'ludo' ||
    !Array.isArray(snapshot.tokens) ||
    !Array.isArray(snapshot.colours)
  ) {
    throw new Error(`missing ludo snapshot: ${JSON.stringify(view.snapshot)}`)
  }
  return snapshot as LudoSnap
}

function seatOf(view: GameView, publicRef: string): number {
  const found = view.seats.find(
    (seat) => seat.member.kind === 'member' && seat.member.publicRef === publicRef,
  )
  if (!found) throw new Error(`no seat for ${publicRef}`)
  return found.seat
}

const hasRoll = (view: GameView): boolean =>
  view.legalActions.some((entry) => entry.type === 'ROLL')
const moveTokens = (view: GameView): number[] =>
  view.legalActions
    .filter((entry) => entry.type === 'MOVE')
    .map((entry) => Number(entry.token))
    .sort((a, b) => a - b)

/**
 * One live socket (and its event watcher) per seat. The API's flood gate allows
 * 120 game events per socket per minute, which a full Ludo game played at
 * scripted speed exceeds; when a socket is asked to slow down the swarm simply
 * rotates that seat onto a fresh connection (the same way a reconnecting client
 * gets a fresh window) and carries on with the same cookie and seat.
 */
interface SeatSwarm {
  socketOf(seat: number): Socket
  watchOf(seat: number): Watch
  clearEvents(): void
  rotate(seat: number): Promise<Socket>
}

function createSwarm(
  seatCookies: ReadonlyMap<number, string>,
  initial: ReadonlyMap<number, { socket: Socket; watch: Watch }> = new Map(),
): SeatSwarm {
  const sockets = new Map<number, Socket>()
  const watches = new Map<number, Watch>()
  const attach = (seat: number, socket: Socket, existing?: Watch): void => {
    sockets.set(seat, socket)
    watches.set(seat, existing ?? watch(socket))
  }
  for (const [seat, entry] of initial) attach(seat, entry.socket, entry.watch)
  return {
    socketOf(seat) {
      const socket = sockets.get(seat)
      if (!socket) throw new Error(`no socket for seat ${seat}`)
      return socket
    },
    watchOf(seat) {
      const w = watches.get(seat)
      if (!w) throw new Error(`no watcher for seat ${seat}`)
      return w
    },
    clearEvents() {
      for (const w of watches.values()) w.events.length = 0
    },
    async rotate(seat) {
      const cookie = seatCookies.get(seat)
      if (!cookie) throw new Error(`no cookie for seat ${seat}`)
      const previous = sockets.get(seat)
      const fresh = await connectSocket(cookie)
      attach(seat, fresh)
      try {
        previous?.close()
      } catch {
        // already closed
      }
      return fresh
    },
  }
}

const isRateLimited = (ack: Ack<unknown>): boolean => !ack.ok && ack.error.code === 'RATE_LIMITED'

async function swarmSync(swarm: SeatSwarm, seat: number, roomId: string): Promise<GameView> {
  let ack = await emitAck<GameView>(swarm.socketOf(seat), 'game:sync', {
    requestId: token('req'),
    roomId,
  })
  if (isRateLimited(ack)) {
    await swarm.rotate(seat)
    ack = await emitAck<GameView>(swarm.socketOf(seat), 'game:sync', {
      requestId: token('req'),
      roomId,
    })
  }
  expect(ack.ok, `game:sync refused: ${JSON.stringify(ack)}`).toBe(true)
  if (!ack.ok) throw new Error('expected an ok game:sync acknowledgement')
  return gameViewSchema.parse(ack.data)
}

async function swarmAct(
  swarm: SeatSwarm,
  seat: number,
  roomId: string,
  view: GameView,
  action: Record<string, unknown>,
  overrides: { actionId?: string; version?: number; gameId?: string } = {},
): Promise<Ack<GameView>> {
  let ack = await act(swarm.socketOf(seat), roomId, view, action, overrides)
  if (isRateLimited(ack)) {
    await swarm.rotate(seat)
    ack = await act(swarm.socketOf(seat), roomId, view, action, overrides)
  }
  if (ack.ok) gameViewSchema.parse(ack.data)
  return ack
}

async function swarmActOk(
  swarm: SeatSwarm,
  seat: number,
  roomId: string,
  view: GameView,
  action: Record<string, unknown>,
  overrides: { actionId?: string; version?: number; gameId?: string } = {},
): Promise<GameView> {
  const ack = await swarmAct(swarm, seat, roomId, view, action, overrides)
  expect(ack.ok, `game:action refused: ${JSON.stringify(ack)}`).toBe(true)
  if (!ack.ok) throw new Error('expected an ok game:action acknowledgement')
  return ack.data
}

/**
 * Sends any swarm socket event and rotates that seat onto a fresh connection
 * once if the API's per-socket flood window is full. Used for `game:command`
 * and `room:leave` after a long game, where the raw socket may be at the
 * 120-event limit even though the last action succeeded.
 */
async function swarmEmit<T>(
  swarm: SeatSwarm,
  seat: number,
  event: string,
  payload: unknown,
): Promise<Ack<T>> {
  let ack = await emitAck<T>(swarm.socketOf(seat), event, payload)
  if (isRateLimited(ack)) {
    await swarm.rotate(seat)
    ack = await emitAck<T>(swarm.socketOf(seat), event, payload)
  }
  return ack
}

async function swarmCommand(
  swarm: SeatSwarm,
  seat: number,
  body: Record<string, unknown> & { roomId: string; command: string },
): Promise<Ack<GameView>> {
  const ack = await swarmEmit<GameView>(swarm, seat, 'game:command', {
    requestId: token('req'),
    idempotencyKey: token('cmd'),
    ...body,
  })
  if (ack.ok) gameViewSchema.parse(ack.data)
  return ack
}

async function swarmCommandOk(
  swarm: SeatSwarm,
  seat: number,
  body: Record<string, unknown> & { roomId: string; command: string },
): Promise<GameView> {
  const ack = await swarmCommand(swarm, seat, body)
  expect(ack.ok, `game:command refused: ${JSON.stringify(ack)}`).toBe(true)
  if (!ack.ok) throw new Error('expected an ok game:command acknowledgement')
  return ack.data
}

/** The turn-holder's own view: syncs when `view` belongs to another socket. */
async function holderView(
  swarm: SeatSwarm,
  roomId: string,
  view: GameView,
  turnSeat: number,
): Promise<GameView> {
  if (view.selfSeat === turnSeat && view.legalActions.length > 0) return view
  return swarmSync(swarm, turnSeat, roomId)
}

interface PlayResult {
  view: GameView
  actions: number
}

/**
 * Plays a real Ludo game to its end with whatever the crypto die returns,
 * always moving the legal token closest to home to keep the random game short.
 * Every action is sent by the socket of the seat actually on turn.
 */
async function playLudoToFinish(
  swarm: SeatSwarm,
  roomId: string,
  initial: GameView,
  maxActions = 6000,
): Promise<PlayResult> {
  let view = initial
  let actions = 0
  while (view.phase === 'active' && actions < maxActions) {
    const snap = ludoOf(view)
    if (snap.turnSeat === null) throw new Error('active Ludo game without a turn seat')
    const seat = snap.turnSeat
    const mine = await holderView(swarm, roomId, view, seat)
    if (hasRoll(mine)) {
      view = await swarmActOk(swarm, seat, roomId, mine, { type: 'ROLL' })
    } else {
      const tokens = moveTokens(mine)
      if (tokens.length === 0) {
        throw new Error(`no legal action for seat ${seat}: ${JSON.stringify(mine.legalActions)}`)
      }
      const row = snap.tokens[seat] ?? []
      const pick = [...tokens].sort((a, b) => (row[b] ?? -1) - (row[a] ?? -1))[0]!
      view = await swarmActOk(swarm, seat, roomId, mine, { type: 'MOVE', token: pick })
    }
    actions += 1
  }
  return { view, actions }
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
      PRESENCE_LEASE_SECONDS: '30',
      PRESENCE_GRACE_SECONDS: '30',
      MATCH_TICK_MS: '150',
      GAME_INVITE_TTL_SECONDS: '30',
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
// Duo: full real-Ludo lifecycle with crypto dice
// ---------------------------------------------------------------------------

describe('real Ludo in a Duo room (P18.01-P18.05)', () => {
  it('serves the real rules, rejects bad intentions without losing the turn, survives reconnection and rematches', async () => {
    const a = await createMember('LudoAarav')
    const b = await createMember('LudoBashar')
    await befriend(a, b)
    const roomId = await formRoom(a, [b], 'duo')
    const sockA = await connectSocket(a.cookie)
    const sockB = await connectSocket(b.cookie)
    const watchA0 = watch(sockA)
    const watchB0 = watch(sockB)

    // --- invitation, consent, start ---
    const inviting = await commandOk(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' })
    expect(inviting.phase).toBe('inviting')
    expect(inviting.invite).toMatchObject({
      kind: 'START',
      gameType: 'LUDO',
      accepted: [a.publicRef],
    })
    const active = await commandOk(sockB, { roomId, command: 'ACCEPT' })
    expect(active.phase).toBe('active')
    expect(active.gameType).toBe('LUDO')
    const gameId = active.gameId!
    expect(gameId).toBeTruthy()

    // The real Ludo board: two seats, opposite colours red and blue, four tokens each in base.
    const start = ludoOf(active)
    expect(active.seats).toHaveLength(2)
    expect(start.variant).toBe('ludo')
    expect(start.seats).toBe(2)
    expect(start.colours).toEqual(['red', 'blue'])
    expect(start.tokens).toEqual([
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
    ])
    expect(start.phase).toBe('awaiting_roll')
    expect(start.turnSeat).toBe(0)
    expect(start.die).toBeNull()
    expect(start.sixStreak).toBe(0)
    expect(start.ranked).toEqual([])
    expect(start.moveCount).toBe(0)
    expect(start.rollCount).toBe(0)

    const seatA = seatOf(active, a.publicRef)
    const seatB = seatOf(active, b.publicRef)
    expect(new Set([seatA, seatB])).toEqual(new Set([0, 1]))
    // One live connection per seat; the swarm can rotate a seat to a fresh
    // socket when the API's per-socket flood window fills up.
    const swarm = createSwarm(
      new Map([
        [seatA, a.cookie],
        [seatB, b.cookie],
      ]),
      new Map([
        [seatA, { socket: sockA, watch: watchA0 }],
        [seatB, { socket: sockB, watch: watchB0 }],
      ]),
    )

    // Both players were pushed the active game; the starting seat (0) holds the only legal action.
    const pushA = await waitForEvent(
      swarm.watchOf(seatA),
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'active',
    )
    const pushB = await waitForEvent(
      swarm.watchOf(seatB),
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'active',
    )
    expect(pushA.gameId).toBe(gameId)
    expect(pushB.gameId).toBe(gameId)
    expect(pushA.selfSeat).toBe(seatA)
    expect(pushB.selfSeat).toBe(seatB)
    const holderAtStart = pushA.selfSeat === 0 ? pushA : pushB
    const waiterAtStart = pushA.selfSeat === 0 ? pushB : pushA
    expect(holderAtStart.legalActions).toEqual([{ type: 'ROLL' }])
    expect(waiterAtStart.legalActions).toEqual([])
    expect(ludoOf(pushA)).toEqual(ludoOf(pushB))

    // --- an out-of-turn roll is refused and changes nothing ---
    expect(await swarmAct(swarm, 1, roomId, holderAtStart, { type: 'ROLL' })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })
    expect(ludoOf(await swarmSync(swarm, 1, roomId))).toEqual(start)

    // --- forged seat and forged outcome fields never reach the adapter ---
    const forged = await emitAck<GameView>(swarm.socketOf(0), 'game:action', {
      requestId: token('req'),
      roomId,
      gameId,
      version: active.version,
      actionId: token('act'),
      action: { type: 'ROLL' },
      seat: 1,
    })
    expect(forged).toMatchObject({ ok: false, error: { code: VALIDATION_ERROR } })
    expect(
      await swarmAct(swarm, 0, roomId, holderAtStart, { type: 'ROLL', outcome: 'WIN' }),
    ).toMatchObject({ ok: false, error: { code: ILLEGAL_ACTION } })

    // --- roll (whoever holds the turn) until the crypto die shows a six ---
    let view = await swarmSync(swarm, 0, roomId)
    let rolledSix = false
    for (let attempt = 0; attempt < 200 && !rolledSix; attempt += 1) {
      const snap = ludoOf(view)
      const turn = snap.turnSeat!
      const mine = await holderView(swarm, roomId, view, turn)
      expect(mine.legalActions).toEqual([{ type: 'ROLL' }])
      const rolled = await swarmActOk(swarm, turn, roomId, mine, { type: 'ROLL' })
      const next = ludoOf(rolled)
      if (next.die === 6 && next.phase === 'awaiting_move') {
        rolledSix = true
        expect(next.sixStreak).toBe(1)
        expect(rolled.selfSeat).toBe(turn)
        // A six with every token in base offers exactly the four base entries.
        expect(moveTokens(rolled)).toEqual([0, 1, 2, 3])
        expect(rolled.legalActions.every((entry) => entry.type === 'MOVE')).toBe(true)
        expect(ludoOf(rolled).tokens).toEqual(start.tokens)
        view = rolled
      } else {
        // 1-5 with every token in base: no legal move, the turn passes at once.
        // The die is echoed on lastAction; the snapshot die is cleared once no move is pending.
        expect(next.lastAction).toMatchObject({ type: 'ROLL', seat: turn, endedTurn: true })
        expect([1, 2, 3, 4, 5]).toContain(next.lastAction?.die)
        expect(next.die).toBeNull()
        expect(next.phase).toBe('awaiting_roll')
        expect(next.turnSeat).toBe((turn + 1) % 2)
        // The view returned to the roller has no legal actions now.
        expect(rolled.legalActions).toEqual([])
        view = rolled
      }
    }
    expect(rolledSix, 'the crypto die eventually rolls a six').toBe(true)

    // --- the pending roll is a real awaiting_move state for the holder only ---
    const awaiting = ludoOf(view)
    const holder = awaiting.turnSeat!
    const waiter = (holder + 1) % 2
    expect(await swarmSync(swarm, holder, roomId)).toMatchObject({
      version: view.version,
      legalActions: [
        { type: 'MOVE', token: 0 },
        { type: 'MOVE', token: 1 },
        { type: 'MOVE', token: 2 },
        { type: 'MOVE', token: 3 },
      ],
    })
    expect((await swarmSync(swarm, waiter, roomId)).legalActions).toEqual([])

    // --- invalid tokens and rolling twice are refused, and the valid turn stays ---
    const validVersion = view.version
    expect(await swarmAct(swarm, holder, roomId, view, { type: 'MOVE', token: 9 })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })
    expect(await swarmAct(swarm, holder, roomId, view, { type: 'MOVE', token: -1 })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })
    expect(await swarmAct(swarm, holder, roomId, view, { type: 'MOVE' })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })
    expect(await swarmAct(swarm, holder, roomId, view, { type: 'ROLL' })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })
    expect(await swarmAct(swarm, waiter, roomId, view, { type: 'MOVE', token: 0 })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })
    const stillPending = await swarmSync(swarm, holder, roomId)
    expect(stillPending.version).toBe(validVersion)
    expect(stillPending.gameId).toBe(gameId)
    expect(ludoOf(stillPending)).toEqual(awaiting)
    expect(moveTokens(stillPending)).toEqual([0, 1, 2, 3])

    // --- reconnection: two fresh clients sync the exact same pending roll ---
    const freshHolder = await connectSocket(holder === seatA ? a.cookie : b.cookie)
    const freshWaiter = await connectSocket(waiter === seatA ? a.cookie : b.cookie)
    const holderSync = await sync(freshHolder, roomId)
    const waiterSync = await sync(freshWaiter, roomId)
    expect(holderSync.selfSeat).toBe(holder)
    expect(waiterSync.selfSeat).toBe(waiter)
    expect(holderSync.gameId).toBe(gameId)
    expect(holderSync.version).toBe(stillPending.version)
    expect(holderSync.phase).toBe('active')
    // Same public state on both clients, and the die/pending moves are intact.
    expect(ludoOf(holderSync)).toEqual(ludoOf(waiterSync))
    expect(ludoOf(holderSync)).toEqual(awaiting)
    expect(ludoOf(holderSync).die).toBe(6)
    expect(ludoOf(holderSync).phase).toBe('awaiting_move')
    expect(ludoOf(holderSync).sixStreak).toBe(1)
    expect(holderSync.legalActions).toEqual(stillPending.legalActions)
    expect(waiterSync.legalActions).toEqual([])
    // Reconnecting did not duplicate anything or move the turn.
    expect((await swarmSync(swarm, holder, roomId)).version).toBe(stillPending.version)
    freshHolder.close()
    freshWaiter.close()

    // --- one accepted move bumps the version once and pushes to both seats ---
    swarm.watchOf(seatA).events.length = 0
    swarm.watchOf(seatB).events.length = 0
    const moveActionId = token('act')
    const afterMove = await swarmActOk(
      swarm,
      holder,
      roomId,
      stillPending,
      { type: 'MOVE', token: 0 },
      { actionId: moveActionId },
    )
    const moved = ludoOf(afterMove)
    expect(afterMove.version).toBe(stillPending.version + 1)
    expect(afterMove.gameType).toBe('LUDO')
    expect(moved.moveCount).toBe(1)
    expect(moved.tokens[holder]?.[0]).toBe(0)
    expect(moved.lastAction).toMatchObject({
      type: 'MOVE',
      seat: holder,
      token: 0,
      from: -1,
      to: 0,
      extraRoll: true,
    })
    // A six grants an extra roll: still the same seat, back in awaiting_roll with streak 1.
    expect(moved.phase).toBe('awaiting_roll')
    expect(moved.turnSeat).toBe(holder)
    expect(moved.die).toBeNull()
    expect(moved.sixStreak).toBe(1)
    expect(afterMove.legalActions).toEqual([{ type: 'ROLL' }])
    const pushedMoveA = await waitForEvent(
      swarm.watchOf(seatA),
      'game:update',
      gameViewSchema,
      (v) => v.version === afterMove.version,
    )
    const pushedMoveB = await waitForEvent(
      swarm.watchOf(seatB),
      'game:update',
      gameViewSchema,
      (v) => v.version === afterMove.version,
    )
    expect(ludoOf(pushedMoveA)).toEqual(moved)
    expect(ludoOf(pushedMoveB)).toEqual(moved)
    expect(
      pushedMoveA.selfSeat === holder ? pushedMoveA.legalActions : pushedMoveB.legalActions,
    ).toEqual([{ type: 'ROLL' }])

    // --- replay of the applied move and a stale version are refused ---
    expect(
      await swarmAct(
        swarm,
        holder,
        roomId,
        afterMove,
        { type: 'MOVE', token: 0 },
        { actionId: moveActionId },
      ),
    ).toMatchObject({ ok: false, error: { code: GAME_CONFLICT } })
    expect(
      await swarmAct(
        swarm,
        holder,
        roomId,
        afterMove,
        { type: 'ROLL' },
        { version: stillPending.version },
      ),
    ).toMatchObject({ ok: false, error: { code: GAME_CONFLICT } })
    expect((await swarmSync(swarm, holder, roomId)).version).toBe(afterMove.version)

    // --- play the rest of the Duo game with the real crypto die until it is ranked ---
    const played = await playLudoToFinish(swarm, roomId, afterMove)
    expect(played.view.phase, `finished after ${played.actions} further actions`).toBe('finished')
    expect(played.actions).toBeGreaterThan(0)
    const finished = played.view
    const finalSnap = ludoOf(finished)
    expect(finalSnap.seats).toBe(2)
    expect(finalSnap.phase).toBe('finished')
    expect(finalSnap.turnSeat).toBeNull()
    expect(finished.legalActions).toEqual([])
    expect(finished.outcome).not.toBeNull()
    const outcome = finished.outcome!
    expect(outcome.status).toBe('FINISHED')
    expect(outcome.reason).toBe('all_ranked')
    expect(outcome.settled).toBe(true)
    expect(outcome.standings).toHaveLength(2)
    expect(outcome.standings.map((entry) => entry.rank).sort()).toEqual([1, 2])
    const winnerEntry = outcome.standings.find((entry) => entry.rank === 1)!
    const runnerEntry = outcome.standings.find((entry) => entry.rank === 2)!
    const winnerSeat = winnerEntry.seat
    expect(winnerEntry.outcome).toBe('WIN')
    expect(runnerEntry.outcome).toBe('LOSS')
    expect(outcome.winners).toEqual([winnerSeat])
    // The winner brought all four tokens home and is the only seat listed as ranked.
    expect(finalSnap.tokens[winnerSeat]).toEqual([56, 56, 56, 56])
    expect(finalSnap.ranked).toContain(winnerSeat)
    // The other seat's tokens are all somewhere real: base, track, lane or home.
    for (const position of finalSnap.tokens[runnerEntry.seat] ?? []) {
      expect(Number.isInteger(position)).toBe(true)
      expect(position === -1 || (position >= 0 && position <= 56)).toBe(true)
    }

    // The result reached both players as a finished game:true push and syncs identically.
    const finishedPushA = await waitForEvent(
      swarm.watchOf(seatA),
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === gameId,
    )
    const finishedPushB = await waitForEvent(
      swarm.watchOf(seatB),
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === gameId,
    )
    expect(finishedPushA.outcome).toEqual(outcome)
    expect(finishedPushB.outcome).toEqual(outcome)
    expect(ludoOf(finishedPushA)).toEqual(finalSnap)
    expect(ludoOf(finishedPushB)).toEqual(finalSnap)
    const finishSyncA = await swarmSync(swarm, seatA, roomId)
    const finishSyncB = await swarmSync(swarm, seatB, roomId)
    expect(ludoOf(finishSyncA)).toEqual(finalSnap)
    expect(ludoOf(finishSyncB)).toEqual(finalSnap)
    expect(finishSyncA.outcome).toEqual(outcome)
    expect(finishSyncB.outcome).toEqual(outcome)

    // Settlement happened exactly once for the real game key.
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)
    expect(
      await prisma.matchHistory.count({ where: { userId: { in: [a.userId, b.userId] } } }),
    ).toBe(2)

    // --- no actions on a finished game: neither moves nor a plain re-invite ---
    expect(await swarmAct(swarm, winnerSeat, roomId, finished, { type: 'ROLL' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(
      await swarmCommand(swarm, seatA, { roomId, command: 'INVITE', gameType: 'LUDO' }),
    ).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)

    // --- rematch: one request is not enough; a decline keeps the result ---
    swarm.watchOf(seatA).events.length = 0
    swarm.watchOf(seatB).events.length = 0
    const rematchVote = await swarmCommandOk(swarm, seatA, { roomId, command: 'REMATCH' })
    expect(rematchVote.phase).toBe('inviting')
    expect(rematchVote.invite).toMatchObject({
      kind: 'REMATCH',
      gameType: 'LUDO',
      accepted: [a.publicRef],
    })
    expect(rematchVote.gameId).toBe(gameId)
    expect(rematchVote.outcome?.winners).toEqual([winnerSeat])
    const voteSeen = await waitForEvent(
      swarm.watchOf(seatB),
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'inviting' && v.invite?.kind === 'REMATCH',
    )
    expect(voteSeen.invite?.accepted).toEqual([a.publicRef])
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)

    swarm.watchOf(seatA).events.length = 0
    const declined = await swarmCommandOk(swarm, seatB, { roomId, command: 'DECLINE' })
    expect(declined.phase).toBe('finished')
    expect(declined.invite).toBeNull()
    expect(declined.gameId).toBe(gameId)
    expect(declined.declinedBy).toMatchObject({ publicRef: b.publicRef })
    const declineSeen = await waitForEvent(
      swarm.watchOf(seatA),
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.declinedBy !== null,
    )
    expect(declineSeen.outcome?.winners).toEqual([winnerSeat])
    expect(ludoOf(declineSeen)).toEqual(finalSnap)

    // --- fresh unanimous consent starts a brand-new real Ludo game under a new key ---
    swarm.watchOf(seatA).events.length = 0
    swarm.watchOf(seatB).events.length = 0
    const secondVote = await swarmCommandOk(swarm, seatA, { roomId, command: 'REMATCH' })
    expect(secondVote.phase).toBe('inviting')
    expect(secondVote.declinedBy).toBeNull()
    const restarted = await swarmCommandOk(swarm, seatB, { roomId, command: 'ACCEPT' })
    expect(restarted.phase).toBe('active')
    expect(restarted.gameType).toBe('LUDO')
    expect(restarted.gameId).toBeTruthy()
    expect(restarted.gameId).not.toBe(gameId)
    expect(restarted.invite).toBeNull()
    expect(restarted.outcome).toBeNull()
    const rematchStart = ludoOf(restarted)
    expect(rematchStart).toEqual({
      ...start,
      lastAction: null,
    })
    // Seat order is stable across the rematch: same members in the same seats.
    expect(seatOf(restarted, a.publicRef)).toBe(seatA)
    expect(seatOf(restarted, b.publicRef)).toBe(seatB)
    // The earlier settlement is untouched by the restart.
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)
    expect(await prisma.gameResult.count({ where: { gameKey: restarted.gameId! } })).toBe(0)
    expect(
      await prisma.matchHistory.count({ where: { userId: { in: [a.userId, b.userId] } } }),
    ).toBe(2)
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Squad: four seats, turn order, departure abort
// ---------------------------------------------------------------------------

describe('real Ludo in a Squad room (P18.01, P18.02, P18.05)', () => {
  it('seats all four colours, cycles 0 -> 1 -> 2 -> 3 -> 0 with extra rolls, and aborts without a result on leave', async () => {
    const a = await createMember('SquadLudoA')
    const b = await createMember('SquadLudoB')
    const c = await createMember('SquadLudoC')
    const d = await createMember('SquadLudoD')
    await befriend(a, b)
    await befriend(a, c)
    await befriend(a, d)
    const roomId = await formRoom(a, [b, c, d], 'squad')
    const sockA = await connectSocket(a.cookie)
    const sockB = await connectSocket(b.cookie)
    const sockC = await connectSocket(c.cookie)
    const sockD = await connectSocket(d.cookie)
    const wA = watch(sockA)
    const wB = watch(sockB)
    const wC = watch(sockC)

    // Ludo is allowed in Squad; Chess never is (Phase 17 rule, still enforced).
    expect(await command(sockB, { roomId, command: 'INVITE', gameType: 'CHESS' })).toMatchObject({
      ok: false,
      error: { code: 'GAME_UNAVAILABLE' },
    })

    // One consent is not enough: all four seats must accept before the board opens.
    const inviting = await commandOk(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' })
    expect(inviting.phase).toBe('inviting')
    expect(inviting.seats).toHaveLength(4)
    expect((await commandOk(sockB, { roomId, command: 'ACCEPT' })).phase).toBe('inviting')
    expect((await commandOk(sockC, { roomId, command: 'ACCEPT' })).phase).toBe('inviting')
    const active = await commandOk(sockD, { roomId, command: 'ACCEPT' })
    expect(active.phase).toBe('active')
    expect(active.gameType).toBe('LUDO')
    const gameId = active.gameId!
    expect(active.seats).toHaveLength(4)

    const start = ludoOf(active)
    expect(start.seats).toBe(4)
    expect(start.colours).toEqual(['red', 'green', 'blue', 'yellow'])
    expect(start.tokens).toEqual([
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
    ])
    expect(start.phase).toBe('awaiting_roll')
    expect(start.turnSeat).toBe(0)
    expect(start.die).toBeNull()
    expect(start.ranked).toEqual([])

    // Each member maps onto a distinct seat and each socket's view names its own seat.
    const members = [a, b, c, d]
    const seatByMember = new Map(
      members.map((member) => [member.publicRef, seatOf(active, member.publicRef)]),
    )
    expect(new Set(seatByMember.values())).toEqual(new Set([0, 1, 2, 3]))
    const sockByRef = new Map<string, Socket>([
      [a.publicRef, sockA],
      [b.publicRef, sockB],
      [c.publicRef, sockC],
      [d.publicRef, sockD],
    ])
    const swarm = createSwarm(
      new Map(members.map((member) => [seatByMember.get(member.publicRef)!, member.cookie])),
      new Map(
        members.map((member) => [
          seatByMember.get(member.publicRef)!,
          {
            socket: sockByRef.get(member.publicRef)!,
            watch: watch(sockByRef.get(member.publicRef)!),
          },
        ]),
      ),
    )
    for (const member of members) {
      const seat = seatByMember.get(member.publicRef)!
      const mine = await sync(sockByRef.get(member.publicRef)!, roomId)
      expect(mine.selfSeat).toBe(seat)
      expect(mine.legalActions.length > 0).toBe(seat === 0)
      expect(ludoOf(mine)).toEqual(start)
    }
    // Everyone was pushed the started game.
    for (const w of [wA, wB, wC]) {
      const pushed = await waitForEvent(
        w,
        'game:update',
        gameViewSchema,
        (v) => v.phase === 'active' && v.gameId === gameId,
      )
      expect(ludoOf(pushed)).toEqual(start)
    }

    // The seat after the holder cannot roll; nothing changes.
    expect(await swarmAct(swarm, 1, roomId, active, { type: 'ROLL' })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })
    const unchanged = await swarmSync(swarm, 0, roomId)
    expect(unchanged.version).toBe(active.version)
    expect(ludoOf(unchanged)).toEqual(start)

    // Play until the turn has visited 0 -> 1 -> 2 -> 3 -> 0 in order. Whenever the
    // holder rolls a six (or captures) the same seat acts again, so repeats are
    // expected; only the changes must follow the clockwise seat order.
    let view = unchanged
    const turnOrder: number[] = [0]
    let steps = 0
    const maxSteps = 600
    while (steps < maxSteps && turnOrder.length < 5) {
      const snap = ludoOf(view)
      const turn = snap.turnSeat
      if (turn === null) break
      const mine = await holderView(swarm, roomId, view, turn)
      if (hasRoll(mine)) {
        view = await swarmActOk(swarm, turn, roomId, mine, { type: 'ROLL' })
      } else {
        const tokens = moveTokens(mine)
        if (tokens.length === 0) throw new Error(`no legal action for seat ${turn}`)
        view = await swarmActOk(swarm, turn, roomId, mine, { type: 'MOVE', token: tokens[0] })
      }
      steps += 1
      const after = ludoOf(view)
      if (after.turnSeat === null) break
      if (after.turnSeat !== turn) {
        expect(after.turnSeat).toBe((turn + 1) % 4)
        // The seat that just lost the turn holds no legal action in its own view.
        expect(view.selfSeat).toBe(turn)
        expect(view.legalActions).toEqual([])
        turnOrder.push(after.turnSeat)
      } else {
        // Still the same seat: either a roll is waiting for its move (any die,
        // phase awaiting_move), or the seat earned an extra roll (a six or a
        // capture) and is back in awaiting_roll with ROLL as its legal action.
        expect(view.selfSeat).toBe(turn)
        expect(view.legalActions.length).toBeGreaterThan(0)
        const action = after.lastAction
        expect(action).not.toBeNull()
        if (after.phase === 'awaiting_move') {
          expect(moveTokens(view).length).toBeGreaterThan(0)
          expect(after.die).toBe(action?.die)
        } else {
          expect(after.phase).toBe('awaiting_roll')
          expect(hasRoll(view)).toBe(true)
          if (action?.type === 'ROLL') expect(action.die).toBe(6)
        }
      }
      expect(view.phase).toBe('active')
    }
    expect(turnOrder.slice(0, 5), `observed seat order after ${steps} actions`).toEqual([
      0, 1, 2, 3, 0,
    ])
    expect(view.gameId).toBe(gameId)

    // Whoever holds the turn now is the only seat with legal actions (fresh syncs).
    const snapNow = ludoOf(view)
    const holderNow = snapNow.turnSeat!
    let holderSynced: GameView | null = null
    for (const member of members) {
      const seat = seatByMember.get(member.publicRef)!
      const synced = await swarmSync(swarm, seat, roomId)
      expect(synced.selfSeat).toBe(seat)
      expect(synced.gameId).toBe(gameId)
      expect(ludoOf(synced)).toEqual(snapNow)
      expect(synced.legalActions.length > 0).toBe(seat === holderNow)
      if (seat === holderNow) holderSynced = synced
    }
    expect(holderSynced).not.toBeNull()

    // --- a voluntary departure aborts the real Ludo game without any result ---
    const leaverSeat = [0, 1, 2, 3].find((seat) => seat !== holderNow)!
    for (const seat of [0, 1, 2, 3]) swarm.watchOf(seat).events.length = 0
    const left = await swarmEmit<{ roomId: string; ended: boolean }>(
      swarm,
      leaverSeat,
      'room:leave',
      {
        requestId: token('req'),
        roomId,
      },
    )
    expect(left.ok, `room:leave refused: ${JSON.stringify(left)}`).toBe(true)
    const watcherSeat = [0, 1, 2, 3].find((seat) => seat !== leaverSeat)!
    const watcher = swarm.watchOf(watcherSeat)
    const aborted = await waitForEvent(
      watcher,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'aborted' && v.abortReason === 'left',
    )
    expect(aborted.gameId).toBe(gameId)
    expect(aborted.outcome).toBeNull()
    expect(aborted.legalActions).toEqual([])

    // An aborted game is never settled and no statistics changed.
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(0)
    expect(
      await prisma.matchHistory.count({
        where: { userId: { in: [a.userId, b.userId, c.userId, d.userId] } },
      }),
    ).toBe(0)
    // A confirmed departure ends the room for everyone: no sync, action or invite survives.
    expect(
      await swarmEmit<GameView>(swarm, watcherSeat, 'game:sync', {
        requestId: token('req'),
        roomId,
      }),
    ).toMatchObject({ ok: false, error: { code: ROOM_UNAVAILABLE } })
    expect(await swarmAct(swarm, watcherSeat, roomId, view, { type: 'ROLL' })).toMatchObject({
      ok: false,
      error: { code: ROOM_UNAVAILABLE },
    })
    expect(
      await swarmCommand(swarm, watcherSeat, { roomId, command: 'INVITE', gameType: 'LUDO' }),
    ).toMatchObject({
      ok: false,
      error: { code: ROOM_UNAVAILABLE },
    })
  }, 60_000)
})
