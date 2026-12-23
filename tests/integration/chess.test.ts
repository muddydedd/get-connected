/**
 * Phase 19 acceptance suite: real multiplayer Chess for two (P19.01-P19.05).
 *
 * Runs against a throw-away PostgreSQL database and the built API in a child
 * process with the REAL Chess adapter registered (no test-only adapter). The
 * fine-grained rule catalogue - castling through check, en-passant expiry,
 * pins, underpromotion, stalemate, insufficient material, fifty-move rule and
 * the move/timeout race at unit level - lives in `apps/api/src/games/chess.test.ts`;
 * this suite proves the same game over real sockets and the real clock:
 *
 *  - a Duo game starts only after both players agree, with the time control
 *    carried on the invitation, seat 0 (the inviter) as White and seat 1 as
 *    Black; legal actions only ever list the viewer's own colour;
 *  - out-of-turn, illegal, forged, stale-version and replayed intentions are
 *    refused without moving the board, the version or the clocks;
 *  - a complete two-client Scholar's mate (1.e4 e5 2.Bc4 Nc6 3.Qh5 Nf6 4.Qxf7#)
 *    ends as checkmate for both clients, settles exactly once (winner WIN, loser
 *    LOSS) and cannot be replayed;
 *  - a rematch needs fresh unanimous consent, carries its own time control,
 *    keeps the same colours under a new game key and leaves the first result
 *    untouched; a decline keeps the frozen result;
 *  - draw offers are answered only by the opponent, and acceptance ends the
 *    game as an agreed draw with `rank: null` for both seats;
 *  - resignation is a forfeit for the resigner, freezes the board and clock and
 *    outranks an open draw offer;
 *  - the server owns both clocks: with 30-second games running in parallel,
 *    White flags in one room and Black flags in the other, a move sent at or
 *    after the flag is never accepted, and each result is dated at its deadline
 *    and settled once;
 *  - a Squad room refuses Chess from every member while real Ludo stays
 *    available there, and a Chess-only clock is refused for Ludo;
 *  - after both players reconnect, the stored move list still rebuilds the
 *    position history: the third occurrence of the starting position ends the
 *    game as a threefold-repetition draw.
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
  CHESS_START_FEN,
  gameViewSchema,
  inviteResponseSchema,
  parseServerEnv,
  registerResponseSchema,
  sendFriendRequestResponseSchema,
  type ChessSnapshot,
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
const GAME_UNAVAILABLE = 'GAME_UNAVAILABLE'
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

/** Reads the authoritative Chess snapshot out of a GameView. */
function chessOf(view: GameView): ChessSnapshot {
  const snapshot = view.snapshot as ChessSnapshot | null
  if (!snapshot || snapshot.variant !== 'chess' || !Array.isArray(snapshot.moves)) {
    throw new Error(`missing chess snapshot: ${JSON.stringify(view.snapshot)}`)
  }
  return snapshot
}

function seatOf(view: GameView, publicRef: string): number {
  const found = view.seats.find(
    (seat) => seat.member.kind === 'member' && seat.member.publicRef === publicRef,
  )
  if (!found) throw new Error(`no seat for ${publicRef}`)
  return found.seat
}

/**
 * One scripted move: takes the actor's own synced view (so the assertion is
 * about the legal actions that seat was actually shown), checks the move is
 * listed, and sends only `{from, to}` (plus `promotion` when asked).
 */
async function playMove(
  socket: Socket,
  roomId: string,
  move: { from: string; to: string; promotion?: 'q' | 'r' | 'b' | 'n' },
): Promise<{ view: GameView; before: GameView }> {
  const before = await sync(socket, roomId)
  const action: Record<string, unknown> = move.promotion
    ? { type: 'MOVE', from: move.from, to: move.to, promotion: move.promotion }
    : { type: 'MOVE', from: move.from, to: move.to }
  expect(before.legalActions, `move ${move.from}${move.to} should be listed`).toContainEqual(action)
  const view = await actOk(socket, roomId, before, action)
  return { view, before }
}

const START_POSITION = CHESS_START_FEN.split(' ').slice(0, 4).join(' ')
const BLITZ_5 = { initialSeconds: 300, incrementSeconds: 0 }
const BLITZ_3_2 = { initialSeconds: 180, incrementSeconds: 2 }
const THIRTY_SECONDS = { initialSeconds: 30, incrementSeconds: 0 }

interface Table {
  a: Member
  b: Member
  roomId: string
  sockA: Socket
  sockB: Socket
  watchA: Watch
  watchB: Watch
}

/** Two befriended members in a fresh Duo room with one live socket each. */
async function seatDuo(nickA: string, nickB: string): Promise<Table> {
  const a = await createMember(nickA)
  const b = await createMember(nickB)
  await befriend(a, b)
  const roomId = await formRoom(a, [b], 'duo')
  const sockA = await connectSocket(a.cookie)
  const sockB = await connectSocket(b.cookie)
  return { a, b, roomId, sockA, sockB, watchA: watch(sockA), watchB: watch(sockB) }
}

/** Invites Chess with `timeControl` (`'omit'` leaves it off the command) and accepts. */
async function startChess(
  table: Table,
  timeControl: { initialSeconds: number; incrementSeconds: number } | null | 'omit',
): Promise<{ inviting: GameView; active: GameView }> {
  const body: Record<string, unknown> & { roomId: string; command: string } = {
    roomId: table.roomId,
    command: 'INVITE',
    gameType: 'CHESS',
  }
  if (timeControl !== 'omit') body['timeControl'] = timeControl
  const inviting = await commandOk(table.sockA, body)
  const active = await commandOk(table.sockB, { roomId: table.roomId, command: 'ACCEPT' })
  return { inviting, active }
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
// Duo: full real-Chess match, refusals, settlement, rematch
// ---------------------------------------------------------------------------

describe('real Chess in a Duo room (P19.01-P19.05)', () => {
  it('seats White and Black, refuses bad intentions, ends on checkmate, settles once and rematches with a new clock', async () => {
    const table = await seatDuo('ChessAarav', 'ChessBashar')
    const { a, b, roomId, sockA, sockB, watchA, watchB } = table

    // --- invitation with a mutually agreed clock; nothing runs before consent ---
    const inviting = await commandOk(sockA, {
      roomId,
      command: 'INVITE',
      gameType: 'CHESS',
      timeControl: BLITZ_5,
    })
    expect(inviting.phase).toBe('inviting')
    expect(inviting.gameType).toBe('CHESS')
    expect(inviting.gameId).toBeNull()
    expect(inviting.outcome).toBeNull()
    expect(inviting.invite).toMatchObject({
      kind: 'START',
      gameType: 'CHESS',
      accepted: [a.publicRef],
      timeControl: BLITZ_5,
    })
    // The invitee sees exactly the clock they are agreeing to.
    const inviteSeen = await waitForEvent(
      watchB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'inviting' && v.invite?.gameType === 'CHESS',
    )
    expect(inviteSeen.invite?.timeControl).toEqual(BLITZ_5)
    // Nothing is on the board before both seats agree: the snapshot only exists once active.
    const waiting = await sync(sockA, roomId)
    expect(waiting.phase).toBe('inviting')
    expect(waiting.snapshot).toBeNull()

    // --- both accept: seats, colours and the starting clock come from the server ---
    const active = await commandOk(sockB, { roomId, command: 'ACCEPT' })
    expect(active.phase).toBe('active')
    expect(active.gameType).toBe('CHESS')
    const gameId = active.gameId!
    expect(gameId).toBeTruthy()
    expect(active.seats).toHaveLength(2)
    // Seats follow room join order: the inviter is seat 0 (White) and moves first.
    const seatA = seatOf(active, a.publicRef)
    const seatB = seatOf(active, b.publicRef)
    expect(seatA).toBe(0)
    expect(seatB).toBe(1)
    expect(active.selfSeat).toBe(1)

    const start = chessOf(active)
    expect(start).toMatchObject({
      variant: 'chess',
      fen: CHESS_START_FEN,
      turn: 'w',
      turnSeat: 0,
      check: false,
      phase: 'playing',
      moves: [],
      lastMove: null,
      captured: { w: [], b: [] },
      drawOfferBy: null,
      finished: null,
    })
    expect(start.clock).toMatchObject({
      initialMs: 300_000,
      incrementMs: 0,
      whiteMs: 300_000,
      blackMs: 300_000,
    })
    expect(typeof start.clock?.runningSince).toBe('number')

    // Both players are pushed the active game; the snapshot is identical for both,
    // while legal actions are personalized: only the viewer's own colour on its turn.
    const pushA = await waitForEvent(
      watchA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'active' && v.gameId === gameId,
    )
    const pushB = await waitForEvent(
      watchB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'active' && v.gameId === gameId,
    )
    expect(pushA.selfSeat).toBe(0)
    expect(pushB.selfSeat).toBe(1)
    expect(chessOf(pushA)).toEqual(start)
    expect(chessOf(pushB)).toEqual(start)

    // White (seat 0) is shown the twenty opening moves plus the draw offer.
    const whiteMoves = pushA.legalActions.filter((entry) => entry.type === 'MOVE')
    expect(whiteMoves).toHaveLength(20)
    expect(
      [...new Set(whiteMoves.map((entry) => (entry.type === 'MOVE' ? entry.from : '')))].sort(),
    ).toEqual(['a2', 'b1', 'b2', 'c2', 'd2', 'e2', 'f2', 'g1', 'g2', 'h2'].sort())
    expect(whiteMoves.every((entry) => entry.type === 'MOVE' && !entry.promotion)).toBe(true)
    expect(pushA.legalActions.filter((entry) => entry.type !== 'MOVE')).toEqual([
      { type: 'OFFER_DRAW' },
    ])
    // Black's own view lists no moves (it is not Black's turn) - only the draw offer.
    const blackAtStart = await sync(sockB, roomId)
    expect(blackAtStart.selfSeat).toBe(1)
    expect(blackAtStart.legalActions).toEqual([{ type: 'OFFER_DRAW' }])
    expect(chessOf(blackAtStart)).toEqual(start)

    // --- refusals never move the board, the version or the clocks ---
    const version0 = active.version
    // Black moves first: out of turn.
    expect(
      await act(sockB, roomId, blackAtStart, { type: 'MOVE', from: 'e7', to: 'e5' }),
    ).toMatchObject({ ok: false, error: { code: ILLEGAL_ACTION } })
    // White tries an illegal pawn jump, a move with Black's piece, and a forged promotion flag.
    expect(await act(sockA, roomId, active, { type: 'MOVE', from: 'e2', to: 'e5' })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })
    expect(await act(sockA, roomId, active, { type: 'MOVE', from: 'e7', to: 'e5' })).toMatchObject({
      ok: false,
      error: { code: ILLEGAL_ACTION },
    })
    expect(
      await act(sockA, roomId, active, { type: 'MOVE', from: 'e2', to: 'e4', promotion: 'q' }),
    ).toMatchObject({ ok: false, error: { code: ILLEGAL_ACTION } })
    // Unknown extra fields never reach the board.
    expect(
      await act(sockA, roomId, active, { type: 'MOVE', from: 'e2', to: 'e4', outcome: 'WIN' }),
    ).toMatchObject({ ok: false, error: { code: ILLEGAL_ACTION } })
    // A seat or colour claimed by the client is rejected as a malformed payload.
    const forged = await emitAck<GameView>(sockA, 'game:action', {
      requestId: token('req'),
      roomId,
      gameId,
      version: active.version,
      actionId: token('act'),
      action: { type: 'MOVE', from: 'e2', to: 'e4' },
      seat: 1,
    })
    expect(forged).toMatchObject({ ok: false, error: { code: VALIDATION_ERROR } })
    // A square outside the board is refused.
    const malformed = await act(sockA, roomId, active, { type: 'MOVE', from: 'e2', to: 'e9' })
    expect(malformed.ok).toBe(false)
    if (!malformed.ok) {
      expect([VALIDATION_ERROR, ILLEGAL_ACTION]).toContain(malformed.error.code)
    }
    // A stale version and another game's id are conflicts.
    expect(
      await act(
        sockA,
        roomId,
        active,
        { type: 'MOVE', from: 'e2', to: 'e4' },
        { version: version0 - 1 },
      ),
    ).toMatchObject({ ok: false, error: { code: GAME_CONFLICT } })
    expect(
      await act(
        sockA,
        roomId,
        active,
        { type: 'MOVE', from: 'e2', to: 'e4' },
        { gameId: 'another-game' },
      ),
    ).toMatchObject({ ok: false, error: { code: GAME_CONFLICT } })

    const afterRefusals = await sync(sockA, roomId)
    expect(afterRefusals.version).toBe(version0)
    expect(chessOf(afterRefusals)).toEqual(start)
    expect(chessOf(await sync(sockB, roomId))).toEqual(start)

    // --- Scholar's mate: 1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# ---
    const script: Array<{ seat: 0 | 1; from: string; to: string; san: string }> = [
      { seat: 0, from: 'e2', to: 'e4', san: 'e4' },
      { seat: 1, from: 'e7', to: 'e5', san: 'e5' },
      { seat: 0, from: 'f1', to: 'c4', san: 'Bc4' },
      { seat: 1, from: 'b8', to: 'c6', san: 'Nc6' },
      { seat: 0, from: 'd1', to: 'h5', san: 'Qh5' },
      { seat: 1, from: 'g8', to: 'f6', san: 'Nf6' },
      { seat: 0, from: 'h5', to: 'f7', san: 'Qxf7#' },
    ]
    let view = afterRefusals
    let firstMoveActionId: string | null = null
    for (const [index, step] of script.entries()) {
      const socket = step.seat === 0 ? sockA : sockB
      const mine = await sync(socket, roomId)
      expect(mine.selfSeat).toBe(step.seat)
      // Legal actions are always the viewer's own colour on its own turn.
      expect(mine.legalActions).toContainEqual({ type: 'MOVE', from: step.from, to: step.to })
      const actionId = index === 0 ? token('act') : undefined
      if (actionId) firstMoveActionId = actionId
      const ack = await act(
        socket,
        roomId,
        mine,
        { type: 'MOVE', from: step.from, to: step.to },
        actionId ? { actionId } : {},
      )
      expect(ack.ok, `move ${step.san} refused: ${JSON.stringify(ack)}`).toBe(true)
      if (!ack.ok) throw new Error('expected an accepted move')
      view = ack.data
      const ply = index + 1
      const snap = chessOf(view)
      expect(snap.moves).toHaveLength(ply)
      expect(snap.moves[ply - 1]).toMatchObject({
        ply,
        san: step.san,
        from: step.from,
        to: step.to,
        colour: step.seat === 0 ? 'w' : 'b',
      })
      expect(snap.lastMove).toEqual({ from: step.from, to: step.to })
      if (ply < script.length) {
        expect(view.phase).toBe('active')
        expect(snap.turnSeat).toBe(1 - step.seat)
        expect(snap.turn).toBe(step.seat === 0 ? 'b' : 'w')
        // Legal actions are personalized: the turn has passed to the opponent, whose
        // own view lists their replies, while the player who just moved is shown none.
        const other = await sync(step.seat === 0 ? sockB : sockA, roomId)
        expect(other.selfSeat).toBe(1 - step.seat)
        expect(other.legalActions).toContainEqual({ type: 'OFFER_DRAW' })
        const otherMoves = other.legalActions.filter((entry) => entry.type === 'MOVE')
        expect(otherMoves.length).toBeGreaterThan(0)
        expect(view.legalActions).toContainEqual({ type: 'OFFER_DRAW' })
        expect(view.legalActions.filter((entry) => entry.type === 'MOVE')).toEqual([])
      }
    }

    // A replayed action id is refused even with the current version; the board stays at mate.
    expect(
      await act(
        sockA,
        roomId,
        view,
        { type: 'MOVE', from: 'e2', to: 'e4' },
        { actionId: firstMoveActionId ?? 'missing' },
      ),
    ).toMatchObject({ ok: false, error: { code: GAME_CONFLICT } })

    // --- checkmate: the frozen board and the outcome agree on both clients ---
    expect(view.phase).toBe('finished')
    const mate = chessOf(view)
    expect(mate.phase).toBe('finished')
    expect(mate.finished).toEqual({ reason: 'checkmate', winnerSeat: 0 })
    expect(mate.turn).toBeNull()
    expect(mate.turnSeat).toBeNull()
    expect(mate.check).toBe(false)
    expect(mate.drawOfferBy).toBeNull()
    expect(mate.lastMove).toEqual({ from: 'h5', to: 'f7' })
    expect(mate.captured).toEqual({ w: [], b: ['p'] })
    expect(mate.moves.map((entry) => entry.san)).toEqual(script.map((step) => step.san))
    expect(mate.moves[6]).toMatchObject({
      san: 'Qxf7#',
      piece: 'q',
      captured: 'p',
      promotion: null,
      check: true,
      checkmate: true,
    })
    expect(mate.clock).toMatchObject({ runningSince: null })
    expect(view.legalActions).toEqual([])
    expect(view.outcome).toMatchObject({
      status: 'FINISHED',
      reason: 'checkmate',
      winners: [0],
      settled: true,
    })
    expect(view.outcome?.standings).toEqual([
      { seat: 0, outcome: 'WIN', rank: 1 },
      { seat: 1, outcome: 'LOSS', rank: 2 },
    ])

    // Both players receive the finished push and sync the same frozen position.
    const matePushA = await waitForEvent(
      watchA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === gameId,
    )
    const matePushB = await waitForEvent(
      watchB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === gameId,
    )
    expect(matePushA.outcome).toEqual(view.outcome)
    expect(matePushB.outcome).toEqual(view.outcome)
    expect(chessOf(matePushA)).toEqual(mate)
    expect(chessOf(matePushB)).toEqual(mate)
    const finishedA = await sync(sockA, roomId)
    const finishedB = await sync(sockB, roomId)
    expect(chessOf(finishedA)).toEqual(mate)
    expect(chessOf(finishedB)).toEqual(mate)
    expect(finishedA.outcome).toEqual(view.outcome)
    expect(finishedB.outcome).toEqual(view.outcome)

    // The real result is persisted exactly once: one game, two participants, two history rows.
    const result = await prisma.gameResult.findUnique({
      where: { gameType_gameKey: { gameType: 'CHESS', gameKey: gameId } },
      include: { participants: true, matchHistory: true },
    })
    expect(result).not.toBeNull()
    expect(result).toMatchObject({
      gameType: 'CHESS',
      gameKey: gameId,
      playerCount: 2,
      status: 'COMPLETED',
    })
    expect(result!.participants).toHaveLength(2)
    expect(
      result!.participants
        .map((row) => ({
          seat: row.seat,
          userId: row.userId,
          outcome: row.outcome,
          rank: row.rank,
        }))
        .sort((x, y) => x.seat - y.seat),
    ).toEqual([
      { seat: 0, userId: a.userId, outcome: 'WIN', rank: 1 },
      { seat: 1, userId: b.userId, outcome: 'LOSS', rank: 2 },
    ])
    expect(result!.matchHistory.find((row) => row.userId === a.userId)).toMatchObject({
      gameType: 'CHESS',
      playerCount: 2,
      outcome: 'WIN',
    })
    expect(result!.matchHistory.find((row) => row.userId === b.userId)).toMatchObject({
      gameType: 'CHESS',
      playerCount: 2,
      outcome: 'LOSS',
    })

    // --- a finished game takes no more moves, no re-invite and no second settlement ---
    expect(
      await act(sockB, roomId, matePushB, { type: 'MOVE', from: 'e7', to: 'e5' }),
    ).toMatchObject({ ok: false, error: { code: GAME_CONFLICT } })
    expect(await act(sockA, roomId, matePushA, { type: 'ACCEPT_DRAW' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(await command(sockA, { roomId, command: 'INVITE', gameType: 'CHESS' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)

    // --- rematch: one request is not enough; a decline keeps the frozen result ---
    watchA.events.length = 0
    watchB.events.length = 0
    const vote = await commandOk(sockA, { roomId, command: 'REMATCH', timeControl: BLITZ_3_2 })
    expect(vote.phase).toBe('inviting')
    expect(vote.gameId).toBe(gameId)
    expect(vote.outcome?.winners).toEqual([0])
    expect(vote.invite).toMatchObject({
      kind: 'REMATCH',
      gameType: 'CHESS',
      accepted: [a.publicRef],
      timeControl: BLITZ_3_2,
    })
    const voteSeen = await waitForEvent(
      watchB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'inviting' && v.invite?.kind === 'REMATCH',
    )
    expect(voteSeen.invite?.timeControl).toEqual(BLITZ_3_2)
    expect(voteSeen.phase).toBe('inviting')

    watchA.events.length = 0
    const declined = await commandOk(sockB, { roomId, command: 'DECLINE' })
    expect(declined.phase).toBe('finished')
    expect(declined.invite).toBeNull()
    expect(declined.gameId).toBe(gameId)
    expect(declined.declinedBy).toMatchObject({ publicRef: b.publicRef })
    expect(declined.outcome).toEqual(view.outcome)
    const declineSeen = await waitForEvent(
      watchA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.declinedBy !== null,
    )
    expect(declineSeen.outcome?.winners).toEqual([0])
    expect(chessOf(declineSeen)).toEqual(mate)
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)

    // --- fresh unanimous consent starts a brand-new game: untimed, same colours, new key ---
    watchA.events.length = 0
    watchB.events.length = 0
    const untimedVote = await commandOk(sockA, { roomId, command: 'REMATCH', timeControl: null })
    expect(untimedVote.phase).toBe('inviting')
    expect(untimedVote.declinedBy).toBeNull()
    expect(untimedVote.invite?.timeControl).toBeNull()
    expect(untimedVote.invite?.kind).toBe('REMATCH')
    const restarted = await commandOk(sockB, { roomId, command: 'ACCEPT' })
    expect(restarted.phase).toBe('active')
    expect(restarted.gameType).toBe('CHESS')
    const secondId = restarted.gameId!
    expect(secondId).toBeTruthy()
    expect(secondId).not.toBe(gameId)
    expect(restarted.invite).toBeNull()
    expect(restarted.outcome).toBeNull()
    expect(chessOf(restarted)).toEqual({
      variant: 'chess',
      fen: CHESS_START_FEN,
      turn: 'w',
      turnSeat: 0,
      check: false,
      phase: 'playing',
      moves: [],
      lastMove: null,
      captured: { w: [], b: [] },
      clock: null,
      drawOfferBy: null,
      finished: null,
    })
    // The rematch keeps the same seats and colours; White again holds the first move.
    expect(seatOf(restarted, a.publicRef)).toBe(0)
    expect(seatOf(restarted, b.publicRef)).toBe(1)
    expect(restarted.selfSeat).toBe(1)
    const restartedWhite = await sync(sockA, roomId)
    expect(restartedWhite.legalActions.filter((entry) => entry.type === 'MOVE')).toHaveLength(20)
    // The earlier settlement is untouched and the new game has not settled anything.
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)
    expect(await prisma.gameResult.count({ where: { gameKey: secondId } })).toBe(0)
    expect(
      await prisma.matchHistory.count({ where: { userId: { in: [a.userId, b.userId] } } }),
    ).toBe(2)
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Draws by agreement
// ---------------------------------------------------------------------------

describe('draws by agreement (P19.02)', () => {
  it('lets only the opponent answer an offer: decline clears it, accept ends as an agreed draw settled once', async () => {
    const table = await seatDuo('ChessChandni', 'ChessDilip')
    const { a, b, roomId, sockA, sockB, watchA, watchB } = table

    // No timeControl on the invitation: the Chess default (Blitz 5 min) applies.
    const { inviting, active } = await startChess(table, 'omit')
    expect(inviting.invite?.timeControl).toEqual(BLITZ_5)
    expect(active.phase).toBe('active')
    const gameId = active.gameId!
    expect(chessOf(active).clock).toMatchObject({
      initialMs: 300_000,
      incrementMs: 0,
      whiteMs: 300_000,
      blackMs: 300_000,
    })

    // 1. e4 - now it is Black's turn and Black offers a draw.
    const afterE4 = (await playMove(sockA, roomId, { from: 'e2', to: 'e4' })).view
    expect(afterE4.phase).toBe('active')
    const bView = await sync(sockB, roomId)
    expect(bView.legalActions).toContainEqual({ type: 'MOVE', from: 'e7', to: 'e5' })
    expect(bView.legalActions).toContainEqual({ type: 'OFFER_DRAW' })
    const offered = await actOk(sockB, roomId, bView, { type: 'OFFER_DRAW' })
    expect(chessOf(offered).drawOfferBy).toBe(1)
    expect(chessOf(offered).phase).toBe('playing')
    expect(offered.outcome).toBeNull()

    // The offerer cannot offer again, accept or decline their own offer.
    const bAfter = await sync(sockB, roomId)
    expect(chessOf(bAfter).drawOfferBy).toBe(1)
    expect(bAfter.legalActions.filter((entry) => entry.type !== 'MOVE')).toEqual([])
    expect(bAfter.legalActions).toContainEqual({ type: 'MOVE', from: 'e7', to: 'e5' })
    for (const type of ['OFFER_DRAW', 'ACCEPT_DRAW', 'DECLINE_DRAW']) {
      expect(await act(sockB, roomId, bAfter, { type })).toMatchObject({
        ok: false,
        error: { code: ILLEGAL_ACTION },
      })
    }

    // The opponent (White, not on turn) may only accept or decline: no moves are listed.
    const aOffer = await sync(sockA, roomId)
    expect(aOffer.legalActions).toEqual([{ type: 'ACCEPT_DRAW' }, { type: 'DECLINE_DRAW' }])
    const declined = await actOk(sockA, roomId, aOffer, { type: 'DECLINE_DRAW' })
    expect(declined.phase).toBe('active')
    expect(chessOf(declined).drawOfferBy).toBeNull()
    expect(chessOf(declined).moves).toHaveLength(1)
    expect(chessOf(declined).turnSeat).toBe(1)
    // Declining does not pass the turn: Black is still to move and may offer again.
    const bAgain = await sync(sockB, roomId)
    expect(bAgain.legalActions).toContainEqual({ type: 'OFFER_DRAW' })
    const offeredAgain = await actOk(sockB, roomId, bAgain, { type: 'OFFER_DRAW' })
    expect(chessOf(offeredAgain).drawOfferBy).toBe(1)

    // White accepts: the game ends as an agreed draw with the position frozen.
    const aAgain = await sync(sockA, roomId)
    expect(aAgain.legalActions).toEqual([{ type: 'ACCEPT_DRAW' }, { type: 'DECLINE_DRAW' }])
    watchA.events.length = 0
    watchB.events.length = 0
    const agreed = await actOk(sockA, roomId, aAgain, { type: 'ACCEPT_DRAW' })
    expect(agreed.phase).toBe('finished')
    const snap = chessOf(agreed)
    expect(snap).toMatchObject({
      phase: 'finished',
      turn: null,
      turnSeat: null,
      check: false,
      drawOfferBy: null,
      finished: { reason: 'agreement', winnerSeat: null },
    })
    // One move was played (1. e4); agreement does not add a move or change the position.
    expect(snap.moves.map((entry) => entry.san)).toEqual(['e4'])
    expect(snap.fen).toBe(chessOf(afterE4).fen)
    expect(snap.clock).toMatchObject({ initialMs: 300_000, incrementMs: 0, runningSince: null })
    expect(snap.clock!.whiteMs).toBeLessThanOrEqual(300_000)
    expect(snap.clock!.blackMs).toBe(300_000)
    expect(agreed.legalActions).toEqual([])
    expect(agreed.outcome).toMatchObject({
      status: 'FINISHED',
      reason: 'agreement',
      winners: [],
      settled: true,
    })
    expect(agreed.outcome?.standings).toEqual([
      { seat: 0, outcome: 'DRAW', rank: null },
      { seat: 1, outcome: 'DRAW', rank: null },
    ])

    // Both players are told; the draw is settled exactly once with no winner and no rank.
    const pushA = await waitForEvent(
      watchA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === gameId,
    )
    const pushB = await waitForEvent(
      watchB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === gameId,
    )
    expect(pushA.outcome).toEqual(agreed.outcome)
    expect(pushB.outcome).toEqual(agreed.outcome)
    expect(chessOf(pushB)).toEqual(snap)
    const result = await prisma.gameResult.findUnique({
      where: { gameType_gameKey: { gameType: 'CHESS', gameKey: gameId } },
      include: { participants: true, matchHistory: true },
    })
    expect(result).toMatchObject({ status: 'COMPLETED', playerCount: 2 })
    expect(result!.participants.map((row) => ({ outcome: row.outcome, rank: row.rank }))).toEqual([
      { outcome: 'DRAW', rank: null },
      { outcome: 'DRAW', rank: null },
    ])
    expect(result!.matchHistory.find((row) => row.userId === a.userId)?.outcome).toBe('DRAW')
    expect(result!.matchHistory.find((row) => row.userId === b.userId)?.outcome).toBe('DRAW')
    // Nothing can be offered or accepted after the game is over.
    expect(await act(sockB, roomId, pushB, { type: 'OFFER_DRAW' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Resignation
// ---------------------------------------------------------------------------

describe('resignation (P19.02)', () => {
  it('ends as a forfeit for the resigning seat, freezes the board and clock, and outranks an open draw offer', async () => {
    const table = await seatDuo('ChessEmon', 'ChessFarhan')
    const { a, b, roomId, sockA, sockB, watchA, watchB } = table

    const { active } = await startChess(table, BLITZ_5)
    expect(active.phase).toBe('active')
    const gameId = active.gameId!

    // 1. d4 d5
    const afterD4 = (await playMove(sockA, roomId, { from: 'd2', to: 'd4' })).view
    const afterD5 = (await playMove(sockB, roomId, { from: 'd7', to: 'd5' })).view
    expect(chessOf(afterD5).turnSeat).toBe(0)
    expect(afterD4.phase).toBe('active')

    // White offers a draw; Black resigns instead - resignation is final.
    const aView = await sync(sockA, roomId)
    const offered = await actOk(sockA, roomId, aView, { type: 'OFFER_DRAW' })
    expect(chessOf(offered).drawOfferBy).toBe(0)

    watchA.events.length = 0
    watchB.events.length = 0
    const resigned = await commandOk(sockB, { roomId, command: 'RESIGN' })
    expect(resigned.phase).toBe('finished')
    expect(resigned.gameId).toBe(gameId)
    expect(resigned.outcome).toMatchObject({
      status: 'FORFEIT',
      reason: 'resign',
      winners: [0],
      settled: true,
    })
    const standings = [...(resigned.outcome?.standings ?? [])].sort((x, y) => x.seat - y.seat)
    expect(standings).toEqual([
      { seat: 0, outcome: 'WIN', rank: null },
      { seat: 1, outcome: 'LOSS', rank: 2 },
    ])

    const snap = chessOf(resigned)
    expect(snap).toMatchObject({
      phase: 'finished',
      turn: null,
      turnSeat: null,
      check: false,
      drawOfferBy: null,
      finished: { reason: 'resign', winnerSeat: 0 },
    })
    // The board is frozen at the position where Black resigned, with the clock stopped.
    expect(snap.fen).toBe(chessOf(afterD5).fen)
    expect(snap.moves.map((entry) => entry.san)).toEqual(['d4', 'd5'])
    expect(snap.lastMove).toEqual({ from: 'd7', to: 'd5' })
    expect(snap.clock).toMatchObject({ initialMs: 300_000, incrementMs: 0, runningSince: null })
    expect(snap.clock!.whiteMs).toBeGreaterThan(299_000)
    expect(snap.clock!.whiteMs).toBeLessThanOrEqual(300_000)
    expect(snap.clock!.blackMs).toBeGreaterThan(299_000)
    expect(snap.clock!.blackMs).toBeLessThanOrEqual(300_000)
    expect(resigned.legalActions).toEqual([])

    // Both seats see the same forfeit.
    const pushA = await waitForEvent(
      watchA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === gameId,
    )
    const pushB = await waitForEvent(
      watchB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === gameId,
    )
    expect(pushA.outcome).toEqual(resigned.outcome)
    expect(pushB.outcome).toEqual(resigned.outcome)
    expect(chessOf(pushA)).toEqual(snap)
    expect(chessOf(pushB)).toEqual(snap)
    const syncedB = await sync(sockB, roomId)
    expect(chessOf(syncedB)).toEqual(snap)
    expect(syncedB.outcome).toEqual(resigned.outcome)

    // Stored once: the resigner is LOSS rank 2; the winner is WIN with no rank.
    const result = await prisma.gameResult.findUnique({
      where: { gameType_gameKey: { gameType: 'CHESS', gameKey: gameId } },
      include: { participants: true, matchHistory: true },
    })
    expect(result).toMatchObject({ status: 'COMPLETED', playerCount: 2 })
    expect(
      result!.participants
        .map((row) => ({
          seat: row.seat,
          userId: row.userId,
          outcome: row.outcome,
          rank: row.rank,
        }))
        .sort((x, y) => x.seat - y.seat),
    ).toEqual([
      { seat: 0, userId: a.userId, outcome: 'WIN', rank: null },
      { seat: 1, userId: b.userId, outcome: 'LOSS', rank: 2 },
    ])
    expect(result!.matchHistory.find((row) => row.userId === a.userId)?.outcome).toBe('WIN')
    expect(result!.matchHistory.find((row) => row.userId === b.userId)?.outcome).toBe('LOSS')

    // Resigning twice or moving after the end changes nothing.
    expect(await command(sockB, { roomId, command: 'RESIGN' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(await act(sockA, roomId, syncedB, { type: 'MOVE', from: 'c2', to: 'c4' })).toMatchObject(
      {
        ok: false,
        error: { code: GAME_CONFLICT },
      },
    )
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Server-owned clocks: both colours flag, and a late move never beats the flag
// ---------------------------------------------------------------------------

describe('server-owned clocks (P19.03)', () => {
  it('flags White in one room and Black in another, refuses a move sent after the flag, and dates each result at its deadline', async () => {
    // Two short-clock Duo rooms that run in parallel so both colours flag in ~30 s.
    const a = await createMember('ChessGita')
    const b = await createMember('ChessHasan')
    const c = await createMember('ChessIqra')
    const d = await createMember('ChessJamil')
    await befriend(a, b)
    await befriend(c, d)
    const room1 = await formRoom(a, [b], 'duo')
    const room2 = await formRoom(c, [d], 'duo')
    const sockA = await connectSocket(a.cookie)
    const sockB = await connectSocket(b.cookie)
    const sockC = await connectSocket(c.cookie)
    const sockD = await connectSocket(d.cookie)
    const watchA = watch(sockA)
    const watchB = watch(sockB)
    const watchC = watch(sockC)
    const watchD = watch(sockD)

    // Room 1: nobody moves. Room 2: White plays 1. e4 at once and Black never answers.
    const invite1 = await commandOk(sockA, {
      roomId: room1,
      command: 'INVITE',
      gameType: 'CHESS',
      timeControl: THIRTY_SECONDS,
    })
    expect(invite1.invite?.timeControl).toEqual(THIRTY_SECONDS)
    const invite2 = await commandOk(sockC, {
      roomId: room2,
      command: 'INVITE',
      gameType: 'CHESS',
      timeControl: THIRTY_SECONDS,
    })
    expect(invite2.invite?.timeControl).toEqual(THIRTY_SECONDS)
    const active1 = await commandOk(sockB, { roomId: room1, command: 'ACCEPT' })
    const active2 = await commandOk(sockD, { roomId: room2, command: 'ACCEPT' })
    expect([active1.phase, active2.phase]).toEqual(['active', 'active'])
    const game1 = active1.gameId!
    const game2 = active2.gameId!
    expect(game1).not.toBe(game2)

    // Kickoff: both clocks hold 30.000 s and the side to move (White) is running.
    const clock1 = chessOf(active1).clock!
    expect(clock1).toMatchObject({
      initialMs: 30_000,
      incrementMs: 0,
      whiteMs: 30_000,
      blackMs: 30_000,
    })
    expect(typeof clock1.runningSince).toBe('number')
    const started1 = clock1.runningSince!
    const started2 = chessOf(active2).clock!.runningSince!
    expect(typeof started2).toBe('number')
    expect(chessOf(active1).turnSeat).toBe(0)
    expect(chessOf(active2).turnSeat).toBe(0)
    const whiteDeadline = started1 + clock1.whiteMs

    // Room 2: White's move moves the clock to Black (elapsed time is charged to White only).
    const moved = await actOk(sockC, room2, active2, { type: 'MOVE', from: 'e2', to: 'e4' })
    expect(moved.phase).toBe('active')
    const clock2 = chessOf(moved).clock!
    expect(clock2.blackMs).toBe(30_000)
    expect(clock2.whiteMs).toBeGreaterThan(29_000)
    expect(clock2.whiteMs).toBeLessThanOrEqual(30_000)
    expect(clock2.runningSince).toBeGreaterThanOrEqual(started2)
    expect(chessOf(moved).turnSeat).toBe(1)
    const blackDeadline = clock2.runningSince! + clock2.blackMs

    // Sleep until just after Black's flag in room 2, then send Black's move: a move
    // that arrives at or after the deadline must never be accepted, and the timeout
    // is the only outcome.
    const untilBlackFlag = blackDeadline - Date.now()
    expect(untilBlackFlag).toBeGreaterThan(25_000)
    await sleep(Math.max(0, untilBlackFlag) + 40)
    const late = await act(sockD, room2, moved, { type: 'MOVE', from: 'e7', to: 'e5' })
    expect(late).toMatchObject({ ok: false, error: { code: GAME_CONFLICT } })

    // Room 2 settles: Black flagged, White wins, dated at the deadline moment.
    const dead2D = await waitForEvent(
      watchD,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === game2,
      6_000,
    )
    const dead2C = await waitForEvent(
      watchC,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === game2,
      6_000,
    )
    expect(dead2D.outcome).toEqual(dead2C.outcome)
    expect(dead2D.outcome).toMatchObject({
      status: 'FINISHED',
      reason: 'timeout',
      winners: [0],
      settled: true,
    })
    expect(dead2D.outcome?.standings).toEqual([
      { seat: 0, outcome: 'WIN', rank: 1 },
      { seat: 1, outcome: 'LOSS', rank: 2 },
    ])
    expect(new Date(dead2D.outcome!.endedAt).getTime()).toBe(blackDeadline)
    const lost2 = chessOf(dead2D)
    expect(lost2).toMatchObject({
      phase: 'finished',
      turn: null,
      turnSeat: null,
      check: false,
      finished: { reason: 'timeout', winnerSeat: 0 },
      lastMove: { from: 'e2', to: 'e4' },
    })
    // The move Black tried after the flag was never recorded.
    expect(lost2.moves.map((entry) => entry.san)).toEqual(['e4'])
    expect(lost2.clock).toEqual({
      initialMs: 30_000,
      incrementMs: 0,
      whiteMs: clock2.whiteMs,
      blackMs: 0,
      runningSince: null,
    })
    expect(dead2D.legalActions).toEqual([])
    // Sync is idempotent afterwards and a late move stays refused.
    const synced2 = await sync(sockD, room2)
    expect(chessOf(synced2)).toEqual(lost2)
    expect(synced2.outcome).toEqual(dead2D.outcome)
    expect(await act(sockD, room2, synced2, { type: 'MOVE', from: 'e7', to: 'e5' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })

    // Room 1 settles too: White flagged, Black wins, dated at the deadline moment.
    const dead1A = await waitForEvent(
      watchA,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === game1,
      6_000,
    )
    const dead1B = await waitForEvent(
      watchB,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === game1,
      6_000,
    )
    expect(dead1A.outcome).toEqual(dead1B.outcome)
    expect(dead1A.outcome).toMatchObject({
      status: 'FINISHED',
      reason: 'timeout',
      winners: [1],
      settled: true,
    })
    expect(dead1A.outcome?.standings).toEqual([
      { seat: 0, outcome: 'LOSS', rank: 2 },
      { seat: 1, outcome: 'WIN', rank: 1 },
    ])
    expect(new Date(dead1A.outcome!.endedAt).getTime()).toBe(whiteDeadline)
    const lost1 = chessOf(dead1A)
    expect(lost1).toMatchObject({
      phase: 'finished',
      turn: null,
      turnSeat: null,
      check: false,
      moves: [],
      lastMove: null,
      finished: { reason: 'timeout', winnerSeat: 1 },
    })
    expect(lost1.clock).toEqual({
      initialMs: 30_000,
      incrementMs: 0,
      whiteMs: 0,
      blackMs: 30_000,
      runningSince: null,
    })
    expect(dead1A.legalActions).toEqual([])
    // White's late move and a late resignation can no longer change the timeout result.
    expect(await act(sockA, room1, dead1A, { type: 'MOVE', from: 'e2', to: 'e4' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(await command(sockA, { roomId: room1, command: 'RESIGN' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(chessOf(await sync(sockA, room1))).toEqual(lost1)

    // Each timeout settled exactly once, with the winner and the flagger recorded.
    const result1 = await prisma.gameResult.findUnique({
      where: { gameType_gameKey: { gameType: 'CHESS', gameKey: game1 } },
      include: { participants: true, matchHistory: true },
    })
    const result2 = await prisma.gameResult.findUnique({
      where: { gameType_gameKey: { gameType: 'CHESS', gameKey: game2 } },
      include: { participants: true, matchHistory: true },
    })
    expect(result1).toMatchObject({ status: 'COMPLETED', playerCount: 2 })
    expect(result2).toMatchObject({ status: 'COMPLETED', playerCount: 2 })
    expect(result1!.endedAt.getTime()).toBe(whiteDeadline)
    expect(result2!.endedAt.getTime()).toBe(blackDeadline)
    expect(
      result1!.participants
        .map((row) => ({
          seat: row.seat,
          userId: row.userId,
          outcome: row.outcome,
          rank: row.rank,
        }))
        .sort((x, y) => x.seat - y.seat),
    ).toEqual([
      { seat: 0, userId: a.userId, outcome: 'LOSS', rank: 2 },
      { seat: 1, userId: b.userId, outcome: 'WIN', rank: 1 },
    ])
    expect(
      result2!.participants
        .map((row) => ({
          seat: row.seat,
          userId: row.userId,
          outcome: row.outcome,
          rank: row.rank,
        }))
        .sort((x, y) => x.seat - y.seat),
    ).toEqual([
      { seat: 0, userId: c.userId, outcome: 'WIN', rank: 1 },
      { seat: 1, userId: d.userId, outcome: 'LOSS', rank: 2 },
    ])
    expect(result1!.matchHistory.find((row) => row.userId === a.userId)?.outcome).toBe('LOSS')
    expect(result1!.matchHistory.find((row) => row.userId === b.userId)?.outcome).toBe('WIN')
    expect(result2!.matchHistory.find((row) => row.userId === c.userId)?.outcome).toBe('WIN')
    expect(result2!.matchHistory.find((row) => row.userId === d.userId)?.outcome).toBe('LOSS')
    expect(await prisma.gameResult.count({ where: { gameKey: { in: [game1, game2] } } })).toBe(2)
    expect(
      await prisma.matchHistory.count({
        where: { userId: { in: [a.userId, b.userId, c.userId, d.userId] } },
      }),
    ).toBe(4)
  }, 75_000)
})

// ---------------------------------------------------------------------------
// Squad rejection (P19.05)
// ---------------------------------------------------------------------------

describe('Squad rejection (P19.05)', () => {
  it('refuses Chess from every member of a Squad room while real Ludo stays available there', async () => {
    // A Squad room seats four: the inviter plus exactly three friends.
    const a = await createMember('ChessKiran')
    const b = await createMember('ChessLina')
    const c = await createMember('ChessMitu')
    const e = await createMember('ChessNusrat')
    for (const [x, y] of [
      [a, b],
      [a, c],
      [a, e],
      [b, c],
      [b, e],
      [c, e],
    ] as const) {
      await befriend(x, y)
    }
    const roomId = await formRoom(a, [b, c, e], 'squad')
    const sockA = await connectSocket(a.cookie)
    const sockB = await connectSocket(b.cookie)
    const sockC = await connectSocket(c.cookie)
    // Other cases in this file have already settled games; count only what this room adds.
    const chessResultsBefore = await prisma.gameResult.count({ where: { gameType: 'CHESS' } })

    // Every member is refused, with or without a clock; the room stays idle.
    expect(await command(sockA, { roomId, command: 'INVITE', gameType: 'CHESS' })).toMatchObject({
      ok: false,
      error: { code: GAME_UNAVAILABLE },
    })
    expect(
      await command(sockB, { roomId, command: 'INVITE', gameType: 'CHESS', timeControl: BLITZ_5 }),
    ).toMatchObject({ ok: false, error: { code: GAME_UNAVAILABLE } })
    expect(await command(sockC, { roomId, command: 'INVITE', gameType: 'CHESS' })).toMatchObject({
      ok: false,
      error: { code: GAME_UNAVAILABLE },
    })
    const idle = await sync(sockA, roomId)
    expect(idle.phase).toBe('idle')
    expect(idle.gameType).toBeNull()
    expect(idle.gameId).toBeNull()
    expect(idle.snapshot).toBeNull()
    expect(idle.outcome).toBeNull()

    // Real Ludo is still available in a Squad room. A Chess-only clock must not be
    // accepted for Ludo, and its invitation still proceeds through consent.
    expect(
      await command(sockA, { roomId, command: 'INVITE', gameType: 'LUDO', timeControl: BLITZ_5 }),
    ).toMatchObject({ ok: false, error: { code: GAME_UNAVAILABLE } })
    const inviting = await commandOk(sockA, { roomId, command: 'INVITE', gameType: 'LUDO' })
    expect(inviting.phase).toBe('inviting')
    expect(inviting.gameType).toBe('LUDO')
    expect(inviting.invite).toMatchObject({ kind: 'START', gameType: 'LUDO' })
    // One acceptance is not enough: the Squad start still needs every member.
    const oneAccepted = await commandOk(sockB, { roomId, command: 'ACCEPT' })
    expect(oneAccepted.phase).toBe('inviting')
    expect(await sync(sockC, roomId)).toMatchObject({ phase: 'inviting', gameType: 'LUDO' })
    // No Chess game was created or settled along the way.
    expect(await prisma.gameResult.count({ where: { gameType: 'CHESS' } })).toBe(chessResultsBefore)
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Reconnect: stored history keeps threefold repetition alive
// ---------------------------------------------------------------------------

describe('reconnect and repetition (P19.02)', () => {
  it('keeps the start position and full move history across a reconnect, so the third occurrence after it is a draw', async () => {
    const table = await seatDuo('ChessNabila', 'ChessOmar')
    const { a, b, roomId, sockA, sockB } = table

    // Untimed: draws come only from the rules or agreement, never from a flag.
    const { inviting, active } = await startChess(table, null)
    expect(inviting.invite?.timeControl).toBeNull()
    expect(active.phase).toBe('active')
    const gameId = active.gameId!
    expect(chessOf(active).clock).toBeNull()

    // 1. Nf3 Nf6 2. Ng1 Ng8 - the starting position appears for the second time.
    const opening: Array<{ socket: Socket; from: string; to: string; san: string }> = [
      { socket: sockA, from: 'g1', to: 'f3', san: 'Nf3' },
      { socket: sockB, from: 'g8', to: 'f6', san: 'Nf6' },
      { socket: sockA, from: 'f3', to: 'g1', san: 'Ng1' },
      { socket: sockB, from: 'f6', to: 'g8', san: 'Ng8' },
    ]
    let view = active
    for (const step of opening) {
      view = (await playMove(step.socket, roomId, { from: step.from, to: step.to })).view
      expect(view.phase).toBe('active')
    }
    expect(chessOf(view).moves.map((entry) => entry.san)).toEqual(opening.map((step) => step.san))
    // Same position as the start (side to move, castling and en-passant rights included),
    // but only the second occurrence - play continues.
    expect(chessOf(view).fen!.split(' ').slice(0, 4).join(' ')).toBe(START_POSITION)
    expect(chessOf(view).finished).toBeNull()
    expect(view.outcome).toBeNull()
    const beforeReconnect = chessOf(view)
    const versionBefore = view.version

    // --- both players drop their connections and return on fresh sockets ---
    sockA.close()
    sockB.close()
    await sleep(150)
    const sockA2 = await connectSocket(a.cookie)
    const sockB2 = await connectSocket(b.cookie)
    const watchA2 = watch(sockA2)
    const watchB2 = watch(sockB2)

    // The fresh clients rebuild the exact same position and history from the stored moves.
    const syncA = await sync(sockA2, roomId)
    const syncB = await sync(sockB2, roomId)
    expect(syncA.selfSeat).toBe(0)
    expect(syncB.selfSeat).toBe(1)
    expect(syncA.version).toBe(versionBefore)
    expect(chessOf(syncA)).toEqual(beforeReconnect)
    expect(chessOf(syncB)).toEqual(beforeReconnect)
    expect(chessOf(syncA).moves).toHaveLength(4)
    expect(chessOf(syncA).clock).toBeNull()
    // White (to move again) is offered the same twenty opening moves; Black none.
    expect(syncA.legalActions.filter((entry) => entry.type === 'MOVE')).toContainEqual({
      type: 'MOVE',
      from: 'g1',
      to: 'f3',
    })
    expect(syncB.legalActions.filter((entry) => entry.type === 'MOVE')).toEqual([])

    // 3. Nf3 Nf6 4. Ng1 - second time for each intermediate position, still playing.
    view = (await playMove(sockA2, roomId, { from: 'g1', to: 'f3' })).view
    expect(view.phase).toBe('active')
    view = (await playMove(sockB2, roomId, { from: 'g8', to: 'f6' })).view
    expect(view.phase).toBe('active')
    view = (await playMove(sockA2, roomId, { from: 'f3', to: 'g1' })).view
    expect(view.phase).toBe('active')
    expect(view.outcome).toBeNull()

    // 4... Ng8 repeats the starting position for the third time: automatic draw.
    watchA2.events.length = 0
    watchB2.events.length = 0
    const drawn = (await playMove(sockB2, roomId, { from: 'f6', to: 'g8' })).view
    expect(drawn.phase).toBe('finished')
    const snap = chessOf(drawn)
    expect(snap.finished).toEqual({ reason: 'threefold_repetition', winnerSeat: null })
    expect(snap.phase).toBe('finished')
    expect(snap.turn).toBeNull()
    expect(snap.turnSeat).toBeNull()
    expect(snap.check).toBe(false)
    expect(snap.fen!.split(' ').slice(0, 4).join(' ')).toBe(START_POSITION)
    expect(snap.moves.map((entry) => entry.san)).toEqual([
      'Nf3',
      'Nf6',
      'Ng1',
      'Ng8',
      'Nf3',
      'Nf6',
      'Ng1',
      'Ng8',
    ])
    expect(drawn.legalActions).toEqual([])
    expect(drawn.outcome).toMatchObject({
      status: 'FINISHED',
      reason: 'threefold_repetition',
      winners: [],
      settled: true,
    })
    expect(drawn.outcome?.standings).toEqual([
      { seat: 0, outcome: 'DRAW', rank: null },
      { seat: 1, outcome: 'DRAW', rank: null },
    ])

    // Both reconnected clients are pushed the draw; it settles once as a draw.
    const pushA = await waitForEvent(
      watchA2,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === gameId,
    )
    const pushB = await waitForEvent(
      watchB2,
      'game:update',
      gameViewSchema,
      (v) => v.phase === 'finished' && v.gameId === gameId,
    )
    expect(pushA.outcome).toEqual(drawn.outcome)
    expect(pushB.outcome).toEqual(drawn.outcome)
    expect(chessOf(pushA)).toEqual(snap)
    expect(chessOf(pushB)).toEqual(snap)
    const result = await prisma.gameResult.findUnique({
      where: { gameType_gameKey: { gameType: 'CHESS', gameKey: gameId } },
      include: { matchHistory: true },
    })
    expect(result).toMatchObject({ status: 'COMPLETED', playerCount: 2 })
    expect(result!.matchHistory.find((row) => row.userId === a.userId)?.outcome).toBe('DRAW')
    expect(result!.matchHistory.find((row) => row.userId === b.userId)?.outcome).toBe('DRAW')
    // A further attempt to keep playing is a conflict; nothing more is stored.
    expect(await act(sockA2, roomId, pushA, { type: 'MOVE', from: 'g1', to: 'f3' })).toMatchObject({
      ok: false,
      error: { code: GAME_CONFLICT },
    })
    expect(await prisma.gameResult.count({ where: { gameKey: gameId } })).toBe(1)
    expect(
      await prisma.matchHistory.count({ where: { userId: { in: [a.userId, b.userId] } } }),
    ).toBe(2)
  }, 60_000)
})
