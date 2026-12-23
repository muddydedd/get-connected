/**
 * Phase 11 acceptance suite: socket transport and live presence (P11.01-P11.04).
 *
 * Runs against a real PostgreSQL server in a throw-away database created by
 * helpers/test-db.ts. The built apps/api/dist/server.js is started as a child
 * process on a free loopback port with a short presence lease (3 s) and
 * reconnect grace (1 s) so lease expiry, grace and abrupt loss can be observed
 * in real time. The development database is never touched.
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
  parseServerEnv,
  registerResponseSchema,
  type PresenceFriendsEvent,
  type PresenceHeartbeatData,
  type PresenceSiteEvent,
  type PresenceSnapshot,
  type RegisterResponse,
  type SessionRevokedReason,
} from '@getconnected/contracts'
import { createIsolatedDatabase, repoRoot, type IsolatedDatabase } from './helpers/test-db.js'
import { withVerificationTicket } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

const WEB_ORIGIN = 'http://localhost:8080'
const LEASE_SECONDS = 3
const GRACE_SECONDS = 1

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
  sessionCookie: string
  userId: string
  recoveryCodes: string[]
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
  const sessionCookie = cookiePair(login.cookies, 'gc_session') ?? ''
  return {
    publicRef: parsed.account.publicRef,
    handle: parsed.account.handle,
    password,
    cookie: `gc_session=${sessionCookie.slice('gc_session='.length)}`,
    sessionCookie,
    userId: row.id,
    recoveryCodes: [...parsed.recoveryCodes],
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

interface SiteTracker {
  latest: number | null
  events: PresenceSiteEvent[]
  wake: () => void
}

const siteTrackers = new WeakMap<Socket, SiteTracker>()

/** Records every presence:site broadcast received on a socket. */
function trackSite(socket: Socket): void {
  const tracker: SiteTracker = {
    latest: null,
    events: [],
    wake: () => undefined,
  }
  siteTrackers.set(socket, tracker)
  socket.on('presence:site', (payload: PresenceSiteEvent) => {
    tracker.latest = payload.online
    tracker.events.push(payload)
    tracker.wake()
  })
}

function trackerOf(socket: Socket): SiteTracker {
  const tracker = siteTrackers.get(socket)
  if (!tracker) throw new Error('socket is not tracked for presence:site')
  return tracker
}

/** Waits for the next presence:site broadcast (or a timeout). */
function nextSite(socket: Socket, timeoutMs = 8000): Promise<PresenceSiteEvent> {
  const tracker = trackerOf(socket)
  const start = tracker.events.length
  return new Promise((resolveEvent, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('timed out waiting for presence:site'))
    }, timeoutMs)
    const check = () => {
      const next = tracker.events[start]
      if (next) {
        clearTimeout(timer)
        resolveEvent(next)
        return true
      }
      return false
    }
    if (check()) return
    const previousWake = tracker.wake
    tracker.wake = () => {
      previousWake()
      if (!check()) tracker.wake = previousWake
    }
  })
}

function connectSocket(
  cookie: string | undefined,
  options: { origin?: string; transport?: 'websocket' | 'polling' } = {},
): Promise<Socket> {
  return new Promise((resolveConnect, reject) => {
    const extraHeaders: Record<string, string> = {}
    if (cookie) extraHeaders.cookie = cookie
    if (options.origin) extraHeaders.origin = options.origin
    const socket = ioClient(baseUrl, {
      path: '/socket.io',
      transports: [options.transport ?? 'websocket'],
      reconnection: false,
      forceNew: true,
      timeout: 4000,
      extraHeaders,
    })
    trackSite(socket)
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

const NO_ACK: AckErr = {
  ok: false,
  error: { code: 'NO_ACK', message: 'no acknowledgement', requestId: '', retryable: false },
}

function emitAck<T>(socket: Socket, event: string, payload: unknown): Promise<Ack<T>> {
  return new Promise((resolveAck) => {
    const timer = setTimeout(() => resolveAck(NO_ACK), 4000)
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

async function sync(socket: Socket): Promise<Ack<PresenceSnapshot>> {
  return emitAck<PresenceSnapshot>(socket, 'presence:sync', {
    requestId: `req-sync-${Math.random().toString(36).slice(2, 10)}`,
  })
}

/**
 * Latest aggregate count observed through presence:site on this socket. The
 * server emits the current count as soon as a socket connects, so this never
 * spends the (deliberately small) presence:sync allowance polling.
 */
async function onlineOf(socket: Socket): Promise<number> {
  const tracker = trackerOf(socket)
  if (tracker.latest === null) {
    await nextSite(socket)
  }
  return tracker.latest ?? 0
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

function waitOnline(
  label: string,
  observer: Socket,
  expected: number,
  timeoutMs = 9000,
): Promise<void> {
  return waitFor(
    `${label} (online ${expected})`,
    async () => ((await onlineOf(observer)) === expected ? true : null),
    timeoutMs,
  )
}

function nextRevoked(socket: Socket): Promise<SessionRevokedReason> {
  return new Promise((resolveRevoked) => {
    socket.once('session:revoked', (payload: { reason: SessionRevokedReason }) => {
      resolveRevoked(payload.reason)
    })
  })
}

function nextDisconnect(socket: Socket): Promise<string> {
  return new Promise((resolveDisconnect) => {
    socket.once('disconnect', (reason: string) => resolveDisconnect(reason))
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

describe('live presence (P11.03)', () => {
  it('counts distinct eligible principals: member, guest, anonymous; zero is a real value', async () => {
    const observer = await connectSocket(undefined)
    const siteEvents: PresenceSiteEvent[] = []
    observer.on('presence:site', (payload: PresenceSiteEvent) => siteEvents.push(payload))
    try {
      expect(await onlineOf(observer)).toBe(0)
      // The observer's own first site event is the real zero count.
      await waitFor('initial zero', () => siteEvents.some((event) => event.online === 0))

      const memberA = await createMember('PresA')
      const memberB = await createMember('PresB')
      const sockA = await connectSocket(memberA.cookie)
      await waitOnline('member A', observer, 1)
      const sockB = await connectSocket(memberB.cookie)
      await waitOnline('member B', observer, 2)

      const guestCookie = await createGuest()
      const sockGuest = await connectSocket(guestCookie)
      await waitOnline('guest', observer, 3)

      // Anonymous visitors connect but are never counted or leased.
      const anon = await connectSocket(undefined)
      await sleep(250)
      expect(await onlineOf(observer)).toBe(3)

      // Every site event carries only a count and a timestamp - never a member list.
      for (const event of siteEvents) expect(Object.keys(event).sort()).toEqual(['at', 'online'])
      expect(siteEvents.at(-1)?.online).toBe(3)

      // Scoped snapshot: a member sees own state and (empty) friend list; a guest gets no lists.
      const aSync = await sync(sockA)
      expect(aSync.ok && aSync.data.self).toEqual({ online: true })
      expect(aSync.ok && aSync.data.friends).toEqual([])
      const guestSync = await sync(sockGuest)
      expect(guestSync.ok && guestSync.data).toMatchObject({ online: 3, self: null, friends: [] })

      anon.disconnect()
      sockA.disconnect()
      sockB.disconnect()
      sockGuest.disconnect()
      await waitOnline('everyone gone', observer, 0)
      expect(siteEvents.at(-1)?.online).toBe(0)
    } finally {
      observer.disconnect()
    }
  }, 60_000)

  it('counts two tabs once, keeps grace on last-tab close, revives on reconnect, expires stale leases and drops abrupt losses', async () => {
    const observer = await connectSocket(undefined)
    try {
      await waitOnline('baseline', observer, 0)
      const member = await createMember('Tabs')
      const tab1 = await connectSocket(member.cookie)
      await waitOnline('tab 1', observer, 1)
      const tab2 = await connectSocket(member.cookie)
      await sleep(250)
      expect(await onlineOf(observer)).toBe(1)

      // Closing one of two tabs leaves the member online.
      tab1.disconnect()
      await sleep(300)
      expect(await onlineOf(observer)).toBe(1)

      // Closing the last tab holds a grace lease: still counted right after close...
      tab2.disconnect()
      await sleep(150)
      expect(await onlineOf(observer)).toBe(1)
      // ...and a reconnect inside the grace window continues the same principal (still one).
      const tab3 = await connectSocket(member.cookie)
      await sleep(250)
      expect(await onlineOf(observer)).toBe(1)
      // The grace lease from tab2 expires; tab3's connected lease keeps the count at one.
      await sleep(GRACE_SECONDS * 1000 + 600)
      expect(await onlineOf(observer)).toBe(1)

      // Stale lease expiry: tab3 stays connected but sends no heartbeat. Its lease
      // runs out after LEASE_SECONDS and the member is no longer counted.
      await waitOnline('stale lease expiry', observer, 0, 9000)
      expect(tab3.connected).toBe(true)

      // A heartbeat re-creates the lease and the member is online again.
      const revived = await emitAck<PresenceHeartbeatData>(tab3, 'presence:heartbeat', {
        requestId: 'req-revive-0001',
      })
      expect(revived.ok, JSON.stringify(revived)).toBe(true)
      if (revived.ok) {
        expect(revived.data.online).toBe(1)
        expect(revived.data.leaseTtlSeconds).toBe(LEASE_SECONDS)
      }
      expect(await onlineOf(observer)).toBe(1)

      // Abrupt loss: the transport dies without a Socket.IO disconnect; the member
      // is counted through the grace window and then drops to zero.
      abruptLoss(tab3)
      await waitOnline('abrupt loss expiry', observer, 0, 9000)
    } finally {
      observer.disconnect()
    }
  }, 60_000)

  it('survives a server restart: no stale leases, reconnects and fresh counts are accurate', async () => {
    const before = await createMember('Restart')
    const beforeSocket = await connectSocket(before.cookie)
    const watcher = await connectSocket(undefined)
    await waitOnline('before restart', watcher, 1)
    beforeSocket.close()
    watcher.close()

    // Restart the API process (the in-process live state starts empty).
    await stopChild(apiProcess)
    await startApi()

    const observer = await connectSocket(undefined)
    try {
      expect(await onlineOf(observer)).toBe(0)
      const member = await createMember('AfterRestart')
      const socket = await connectSocket(member.cookie)
      await waitOnline('after restart', observer, 1)
      const snapshot = await sync(socket)
      expect(snapshot.ok && snapshot.data).toMatchObject({ online: 1, self: { online: true } })
      socket.disconnect()
      await waitOnline('closed after restart', observer, 0)
      // The old cookie for the earlier member still works (its session is durable).
      const old = await connectSocket(before.cookie)
      await waitOnline('old member reconnects', observer, 1)
      old.disconnect()
      await waitOnline('old member closes', observer, 0)
    } finally {
      observer.disconnect()
    }
  }, 60_000)
})

describe('transport hardening (P11.01-P11.02)', () => {
  it('rejects forbidden origins on polling and websocket and accepts the configured origin', async () => {
    await expect(
      connectSocket(undefined, { origin: 'https://evil.example', transport: 'polling' }),
    ).rejects.toThrow(/connect_error/)
    await expect(
      connectSocket(undefined, { origin: 'https://evil.example', transport: 'websocket' }),
    ).rejects.toThrow(/connect_error/)

    const badPoll = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`, {
      headers: { origin: 'https://evil.example' },
    })
    expect(badPoll.ok).toBe(false)
    expect(badPoll.status).toBeGreaterThanOrEqual(400)

    const goodPoll = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`, {
      headers: { origin: WEB_ORIGIN },
    })
    expect(goodPoll.status).toBe(200)

    const allowed = await connectSocket(undefined, { origin: WEB_ORIGIN })
    expect(allowed.connected).toBe(true)
    allowed.disconnect()
  }, 30_000)

  it('validates payloads, echoes request IDs, honours idempotency keys and never joins client rooms', async () => {
    const observer = await connectSocket(undefined)
    const member = await createMember('Envelope')
    const socket = await connectSocket(member.cookie)
    try {
      // Spoofed sender ids and unknown fields fail strict validation.
      const spoof = await emitAck(socket, 'presence:heartbeat', { senderId: 'someone-else' })
      expect(spoof).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
      if (!spoof.ok) expect(spoof.error.message).not.toContain('senderId')

      const badRequestId = await emitAck(socket, 'presence:heartbeat', { requestId: 'short' })
      expect(badRequestId).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
      // An invalid request id is replaced by a server-generated one.
      if (!badRequestId.ok) expect(badRequestId.error.requestId).not.toBe('short')

      const primitive = await emitAck(socket, 'presence:sync', 'not-an-object')
      expect(primitive).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })

      const echoed = await emitAck<PresenceHeartbeatData>(socket, 'presence:heartbeat', {
        requestId: 'req-echo-0001',
        clientAt: 1_700_000_000_000,
      })
      expect(echoed).toMatchObject({ ok: true, requestId: 'req-echo-0001' })

      // Idempotency: the same key replays the first acknowledgement...
      const first = await emitAck<PresenceHeartbeatData>(socket, 'presence:heartbeat', {
        requestId: 'req-idem-0001',
        idempotencyKey: 'idem-0000-0001',
        clientAt: 1000,
      })
      expect(first.ok).toBe(true)
      await sleep(30)
      const replay = await emitAck<PresenceHeartbeatData>(socket, 'presence:heartbeat', {
        requestId: 'req-idem-0002',
        idempotencyKey: 'idem-0000-0001',
        clientAt: 1000,
      })
      expect(replay.ok).toBe(true)
      if (first.ok && replay.ok) {
        expect(replay.data.renewedAt).toBe(first.data.renewedAt)
        expect(replay.requestId).toBe('req-idem-0002')
      }
      // ...and a reused key with different content is refused.
      const conflict = await emitAck(socket, 'presence:heartbeat', {
        requestId: 'req-idem-0003',
        idempotencyKey: 'idem-0000-0001',
        clientAt: 2000,
      })
      expect(conflict).toMatchObject({ ok: false, error: { code: 'IDEMPOTENCY_CONFLICT' } })

      const snapshot = await emitAck<PresenceSnapshot>(socket, 'presence:sync', {
        requestId: 'req-sync-0001',
      })
      expect(snapshot.ok).toBe(true)
      if (snapshot.ok) {
        expect(Object.keys(snapshot.data).sort()).toEqual(['at', 'friends', 'online', 'self'])
      }

      // A client cannot join a room, and asking for one is refused by validation.
      const roomAttempt = await emitAck(socket, 'presence:sync', {
        requestId: 'req-sync-0002',
        room: `member:${member.publicRef}`,
      })
      expect(roomAttempt).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
      ;(socket as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit(
        'room:join',
        { room: `member:${member.publicRef}` },
      )
      ;(socket as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit('join', [
        `member:${member.publicRef}`,
      ])
      await sleep(250)
      expect(socket.connected).toBe(true)
      expect(await onlineOf(observer)).toBe(1)
    } finally {
      socket.disconnect()
      observer.disconnect()
    }
  }, 30_000)

  it('bounds payload size and floods with safe error codes', async () => {
    const member = await createMember('Flood')
    const socket = await connectSocket(member.cookie)
    try {
      // 40 heartbeats in a burst: the per-event window (30) rate-limits the excess.
      const acks: Array<Ack<PresenceHeartbeatData>> = []
      for (let i = 0; i < 40; i += 1) {
        acks.push(
          await emitAck<PresenceHeartbeatData>(socket, 'presence:heartbeat', {
            requestId: `req-flood-${String(i).padStart(4, '0')}`,
          }),
        )
      }
      const limited = acks.filter((ack) => !ack.ok && ack.error.code === 'RATE_LIMITED')
      const accepted = acks.filter((ack) => ack.ok)
      expect(limited.length).toBeGreaterThan(0)
      expect(accepted.length).toBeLessThanOrEqual(30)
      for (const ack of limited) {
        if (!ack.ok) {
          expect(ack.error.retryable).toBe(true)
          // Rate-limited acks still echo the caller's request id and never leak internals.
          expect(ack.error.requestId).toMatch(/^req-flood-\d{4}$/)
          expect(ack.error.message).not.toContain('window')
        }
      }
      // The socket survives throttling.
      expect(socket.connected).toBe(true)
    } finally {
      socket.disconnect()
    }

    // An oversized frame exceeds the engine payload cap and the connection is closed.
    const big = await connectSocket(member.cookie)
    const closed = nextDisconnect(big)
    ;(big as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit(
      'presence:heartbeat',
      {
        requestId: 'req-big-00001',
        padding: 'x'.repeat(6000),
      },
    )
    const reason = await Promise.race([closed, sleep(5000).then(() => 'timeout')])
    expect(reason).not.toBe('timeout')
    expect(big.connected).toBe(false)
  }, 40_000)
})

describe('revocation cannot regain access through reconnect (P11.01, P11.04)', () => {
  it('ends the socket on live logout and treats the revoked cookie as anonymous on reconnect', async () => {
    const observer = await connectSocket(undefined)
    const member = await createMember('Logout')
    const socket = await connectSocket(member.cookie)
    await waitOnline('member online', observer, 1)

    const revoked = nextRevoked(socket)
    const closed = nextDisconnect(socket)
    const logout = await api('POST', '/api/auth/logout', { cookie: member.cookie })
    expect(logout.status).toBe(200)
    expect(await Promise.race([revoked, sleep(3000).then(() => 'timeout')])).toBe('logout')
    await Promise.race([closed, sleep(3000).then(() => 'timeout')])
    await waitOnline('lease removed at once', observer, 0, 3000)

    const back = await connectSocket(member.cookie)
    const snapshot = await sync(back)
    expect(snapshot.ok && snapshot.data.self).toBeNull()
    expect(await onlineOf(observer)).toBe(0)
    back.disconnect()
    observer.disconnect()
  }, 30_000)

  it('ends a guest socket when the guest session ends', async () => {
    const observer = await connectSocket(undefined)
    const guestCookie = await createGuest('GuestEnd')
    const socket = await connectSocket(guestCookie)
    await waitOnline('guest online', observer, 1)

    const revoked = nextRevoked(socket)
    const ended = await api('DELETE', '/api/auth/guest', { cookie: guestCookie })
    expect(ended.status).toBe(200)
    expect(await Promise.race([revoked, sleep(3000).then(() => 'timeout')])).toBe('guest_ended')
    await waitOnline('guest lease removed', observer, 0, 3000)

    // The ended guest cookie no longer maps to a guest: no lease, never counted.
    const back = await connectSocket(guestCookie)
    const snapshot = await sync(back)
    expect(snapshot.ok && snapshot.data.self).toBeNull()
    expect(await onlineOf(observer)).toBe(0)
    back.disconnect()
    observer.disconnect()
  }, 30_000)

  it('ends every socket of an account on password reset', async () => {
    const observer = await connectSocket(undefined)
    const member = await createMember('Reset')
    const tab1 = await connectSocket(member.cookie)
    const tab2 = await connectSocket(member.cookie)
    await waitOnline('member online', observer, 1)

    const revoked1 = nextRevoked(tab1)
    const revoked2 = nextRevoked(tab2)
    const verify = await api('POST', '/api/auth/recovery/verify', {
      body: {
        handle: member.handle,
        dateOfBirth: '2003-08-14',
        universitySlug: 'north-south-university',
        recoveryAnswer: 'Biryani',
      },
    })
    expect(verify.status, verify.text).toBe(200)
    const resetCookie = cookiePair(verify.cookies, 'gc_reset') ?? ''
    const code = member.recoveryCodes[0] ?? ''
    const reset = await api('POST', '/api/auth/reset-password', {
      cookie: resetCookie,
      body: { code, password: 'NewMuddyPass123' },
    })
    expect(reset.status, reset.text).toBe(200)

    expect(await Promise.race([revoked1, sleep(3000).then(() => 'timeout')])).toBe('password_reset')
    expect(await Promise.race([revoked2, sleep(3000).then(() => 'timeout')])).toBe('password_reset')
    await waitOnline('reset cleared presence', observer, 0, 3000)

    const back = await connectSocket(member.cookie)
    const snapshot = await sync(back)
    expect(snapshot.ok && snapshot.data.self).toBeNull()
    expect(await onlineOf(observer)).toBe(0)
    back.disconnect()
    observer.disconnect()
  }, 40_000)

  it('ends a suspended account socket on revalidation and clears its presence', async () => {
    const observer = await connectSocket(undefined)
    const member = await createMember('Suspend')
    const socket = await connectSocket(member.cookie)
    await waitOnline('member online', observer, 1)

    const revoked = nextRevoked(socket)
    await prisma.user.update({ where: { id: member.userId }, data: { status: 'SUSPENDED' } })
    // Revalidation runs on a timer (<= half the lease) and on every presence action.
    expect(await Promise.race([revoked, sleep(5000).then(() => 'timeout')])).toBe('session_expired')
    await waitOnline('suspended cleared presence', observer, 0, 5000)

    const back = await connectSocket(member.cookie)
    const snapshot = await sync(back)
    expect(snapshot.ok && snapshot.data.self).toBeNull()
    back.disconnect()
    observer.disconnect()
  }, 30_000)

  it('revalidates on every presence action: a session revoked elsewhere fails the next heartbeat', async () => {
    const observer = await connectSocket(undefined)
    const member = await createMember('RevokeElsewhere')
    // Second login creates a second session for the same member.
    const loginTwo = await api('POST', '/api/auth/login', {
      body: { handle: member.handle, password: member.password, rememberMe: false },
    })
    expect(loginTwo.status, loginTwo.text).toBe(200)
    const cookieTwo = cookiePair(loginTwo.cookies, 'gc_session') ?? ''
    const socket = await connectSocket(member.cookie)
    const otherTab = await connectSocket(cookieTwo)
    await waitOnline('member online', observer, 1)

    // Revoke every session except the current one - the connected socket on the
    // first cookie is now stale even though the account itself is active.
    const revoked = nextRevoked(socket)
    const revokeOthers = await api('POST', '/api/settings/sessions/revoke-others', {
      cookie: cookieTwo,
    })
    expect(revokeOthers.status, revokeOthers.text).toBe(200)
    expect(await Promise.race([revoked, sleep(5000).then(() => 'timeout')])).toBe('session_expired')
    await waitOnline('only the surviving session stays online', observer, 1, 5000)

    // The surviving session's socket is still valid.
    const still = await emitAck<PresenceHeartbeatData>(otherTab, 'presence:heartbeat', {
      requestId: 'req-still-0001',
    })
    expect(still.ok).toBe(true)
    otherTab.disconnect()
    await waitOnline('all closed', observer, 0, 5000)
    observer.disconnect()
  }, 40_000)
})

describe('scoped friend presence (P11.03)', () => {
  it('delivers friend status only to authorized friends who share presence, never to strangers or via room names', async () => {
    const friendA = await createMember('ScopeA')
    const friendB = await createMember('ScopeB')
    const stranger = await createMember('ScopeC')

    // A sends a request to B; B accepts. Now A and B are friends.
    const sent = await api('POST', '/api/friends/requests', {
      cookie: friendA.cookie,
      body: { handle: friendB.handle },
    })
    expect(sent.status, sent.text).toBe(200)
    const requestId = (sent.body as { overview: { outgoing: Array<{ requestId: string }> } })
      .overview.outgoing[0]?.requestId
    expect(requestId).toBeTruthy()
    const accepted = await api('POST', `/api/friends/requests/${requestId ?? ''}/accept`, {
      cookie: friendB.cookie,
    })
    expect(accepted.status, accepted.text).toBe(200)

    const recvA: PresenceFriendsEvent[] = []
    const recvC: PresenceFriendsEvent[] = []
    const sockA = await connectSocket(friendA.cookie)
    sockA.on('presence:friends', (payload: PresenceFriendsEvent) => recvA.push(payload))

    // Stranger tries to subscribe to A's scoped updates by speaking room names.
    const sockC = await connectSocket(stranger.cookie)
    sockC.on('presence:friends', (payload: PresenceFriendsEvent) => recvC.push(payload))
    for (const event of [
      'room:join',
      'rooms:join',
      'join',
      'presence:join',
      'presence:subscribe',
    ]) {
      ;(sockC as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit(event, {
        room: `member:${friendA.publicRef}`,
        publicRef: friendA.publicRef,
      })
    }

    const sockB = await connectSocket(friendB.cookie)
    // A receives B's status as online; the stranger never receives A or B.
    const forA = await waitFor('A receives B online', () => {
      const latest = recvA.at(-1)
      return latest?.friends.some(
        (friend) => friend.publicRef === friendB.publicRef && friend.online,
      )
        ? latest
        : null
    })
    expect(forA.friends).toEqual([{ publicRef: friendB.publicRef, online: true }])
    await sleep(300)
    // The stranger may receive its own (empty) scoped update, but never a friend.
    for (const event of recvC) expect(event.friends).toEqual([])
    expect(JSON.stringify(recvC)).not.toContain(friendA.publicRef)
    expect(JSON.stringify(recvC)).not.toContain(friendB.publicRef)
    const strangerSnap = await sync(sockC)
    expect(strangerSnap.ok && strangerSnap.data.friends).toEqual([])
    const strangerRaw = JSON.stringify(strangerSnap)
    expect(strangerRaw).not.toContain(friendA.publicRef)
    expect(strangerRaw).not.toContain(friendB.publicRef)
    // No member ids or nicknames are ever part of the scoped payload.
    expect(JSON.stringify(recvA)).not.toContain(friendB.userId)
    expect(JSON.stringify(recvA)).not.toContain(friendB.handle)

    // B hides presence: the fresh snapshot for A no longer includes B.
    const privacy = await api('PATCH', '/api/settings/privacy', {
      cookie: friendB.cookie,
      body: { discoverable: true, showPresence: false, shareCommonInterests: true },
    })
    expect(privacy.status, privacy.text).toBe(200)
    const aAfterPrivacy = await sync(sockA)
    expect(aAfterPrivacy.ok && aAfterPrivacy.data.friends).toEqual([])

    // B shows presence again: A sees B online in the very next snapshot.
    const privacyBack = await api('PATCH', '/api/settings/privacy', {
      cookie: friendB.cookie,
      body: { discoverable: true, showPresence: true, shareCommonInterests: true },
    })
    expect(privacyBack.status, privacyBack.text).toBe(200)
    const aAgain = await sync(sockA)
    expect(aAgain.ok && aAgain.data.friends).toEqual([
      { publicRef: friendB.publicRef, online: true },
    ])

    // A blocks B: the block suppresses the presence edge in both directions.
    const blocked = await api('POST', '/api/blocks', {
      cookie: friendA.cookie,
      body: { ref: friendB.publicRef },
    })
    expect(blocked.status, blocked.text).toBe(200)
    const aBlocked = await sync(sockA)
    expect(aBlocked.ok && aBlocked.data.friends).toEqual([])

    sockA.disconnect()
    sockB.disconnect()
    sockC.disconnect()
  }, 60_000)
})
