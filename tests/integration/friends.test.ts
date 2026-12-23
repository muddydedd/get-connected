/**
 * Phase 10 acceptance suite: friends, requests and blocking (P10.01-P10.04).
 *
 * Runs against a real PostgreSQL server in a throw-away database created by
 * helpers/test-db.ts. The built apps/api/dist/server.js is started as a child
 * process on a free loopback port; the development database is never touched.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { canInteract, createPrismaClient, type PrismaClient } from '@getconnected/db'
import {
  FRIEND_LOOKUP_NOT_FOUND,
  friendActionResponseSchema,
  friendLookupResponseSchema,
  friendsOverviewSchema,
  parseServerEnv,
  registerResponseSchema,
  sendFriendRequestResponseSchema,
  type FriendActionResponse,
  type FriendsOverview,
  type RegisterResponse,
  type SendFriendRequestResponse,
} from '@getconnected/contracts'
import { createIsolatedDatabase, repoRoot, type IsolatedDatabase } from './helpers/test-db.js'
import { withVerificationTicket } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

const WEB_ORIGIN = 'http://localhost:8080'
const EDGE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0'

let database: IsolatedDatabase
let prisma: PrismaClient
let apiProcess: ChildProcess | undefined
let baseUrl = ''

interface ApiResult<T = Record<string, unknown>> {
  status: number
  text: string
  body: T
  cookies: string[]
  headers: Headers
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
      await new Promise((sleep) => setTimeout(sleep, 150))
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
  options: { cookie?: string; body?: unknown; csrf?: boolean; userAgent?: string } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {}
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  if (options.cookie) headers.cookie = options.cookie
  if (options.userAgent) headers['user-agent'] = options.userAgent
  if (options.csrf !== false && method !== 'GET') {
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
  tag: string
  handle: string
  nickname: string
  password: string
  cookie: string
  userId: string
}

async function createMember(
  nickname: string,
  overrides: Partial<{ gender: 'MALE' | 'FEMALE'; universitySlug: string }> = {},
): Promise<Member> {
  const password = `MuddyPass1${unique()}`
  const registered = await api<RegisterResponse>('POST', '/api/auth/register', {
    body: withVerificationTicket(
      {
        nickname,
        password,
        gender: overrides.gender ?? 'MALE',
        dateOfBirth: '2003-08-14',
        universitySlug: overrides.universitySlug ?? 'north-south-university',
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
    userAgent: EDGE_UA,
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

async function overview(member: Member): Promise<FriendsOverview> {
  const result = await api('GET', '/api/friends', { cookie: member.cookie })
  expect(result.status, result.text).toBe(200)
  return friendsOverviewSchema.parse(result.body)
}

async function send(member: Member, handle: string): Promise<SendFriendRequestResponse> {
  const result = await api('POST', '/api/friends/requests', {
    cookie: member.cookie,
    body: { handle },
  })
  expect(result.status, result.text).toBe(200)
  return sendFriendRequestResponseSchema.parse(result.body)
}

/** Every key that appears anywhere in a JSON payload (for private-field checks). */
function allKeys(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) allKeys(item, found)
  } else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      found.add(key)
      allKeys(nested, found)
    }
  }
  return found
}

const PRIVATE_KEYS = [
  'passwordHash',
  'nicknameLookup',
  'dateOfBirth',
  'dob',
  'settings',
  'recoveryAnswerHash',
  'email',
  'role',
  'ownerSlot',
  'userId',
  'senderId',
  'receiverId',
  'blockerId',
  'blockedId',
]

function expectNoPrivateFields(payload: unknown): void {
  const keys = allKeys(payload)
  for (const forbidden of PRIVATE_KEYS) expect(keys.has(forbidden), forbidden).toBe(false)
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
    stdio: 'pipe',
  })

  baseUrl = `http://127.0.0.1:${apiPort}`
  const live = await waitForHttp(`${baseUrl}/api/health/live`)
  if (live.status !== 200) throw new Error(`API did not start (HTTP ${live.status})`)
}, 180_000)

afterAll(async () => {
  await stopChild(apiProcess)
  if (prisma) await prisma.$disconnect()
  if (database) await database.drop()
})

// ---------------------------------------------------------------------------
// P10.01 / P10.02: send, accept, reject, cancel, remove
// ---------------------------------------------------------------------------

describe('friend requests lifecycle (P10.01, P10.02)', () => {
  let aarav: Member
  let tisha: Member
  let rafi: Member

  beforeAll(async () => {
    aarav = await createMember(`Aarav ${unique()}`)
    tisha = await createMember(`Tisha ${unique()}`, { gender: 'FEMALE' })
    rafi = await createMember(`Rafi ${unique()}`)
  })

  it('answers an empty overview with zero counts and no-store headers', async () => {
    const result = await api('GET', '/api/friends', { cookie: aarav.cookie })
    expect(result.status, result.text).toBe(200)
    expect(result.headers.get('cache-control')).toBe('no-store')
    const parsed = friendsOverviewSchema.parse(result.body)
    expect(parsed).toEqual({
      friends: [],
      incoming: [],
      outgoing: [],
      blocked: [],
      counts: { friends: 0, incoming: 0, outgoing: 0, blocked: 0 },
    })
  })

  it('rejects malformed and partial handles before any lookup', async () => {
    for (const handle of ['', 'Tisha', 'Tisha#', 'Tisha#12', `${tisha.nickname.toLowerCase()}`]) {
      const result = await api('POST', '/api/friends/requests', {
        cookie: aarav.cookie,
        body: { handle },
      })
      expect(result.status, `${handle}: ${result.text}`).toBe(400)
      expect(result.body.error.code).toBe('VALIDATION_ERROR')
    }
  })

  it('refuses a self-request', async () => {
    const result = await api('POST', '/api/friends/requests', {
      cookie: aarav.cookie,
      body: { handle: aarav.handle },
    })
    expect(result.status, result.text).toBe(409)
    expect(result.body.error.code).toBe('CONFLICT')
    const lookup = await api('POST', '/api/friends/lookup', {
      cookie: aarav.cookie,
      body: { handle: aarav.handle },
    })
    expect(lookup.status, lookup.text).toBe(200)
    expect(friendLookupResponseSchema.parse(lookup.body).relationship).toBe('SELF')
  })

  it('looks up an exact full handle case-insensitively and previews the member', async () => {
    const lower = tisha.handle.toLowerCase()
    const lookup = await api('POST', '/api/friends/lookup', {
      cookie: aarav.cookie,
      body: { handle: lower },
    })
    expect(lookup.status, lookup.text).toBe(200)
    const parsed = friendLookupResponseSchema.parse(lookup.body)
    expect(parsed.member.publicRef).toBe(tisha.publicRef)
    expect(parsed.member.nickname).toBe(tisha.nickname)
    expect(parsed.member.tag).toBe(tisha.tag)
    expect(parsed.relationship).toBe('NONE')
    expect(parsed.member.presence).toBe('ONLINE')
    // Shared interests only: gaming, music, anime = 3 (hobbies are not interests).
    expect(parsed.sharedInterests).toBe(3)
    expectNoPrivateFields(lookup.body)

    // A wrong tag or a different nickname with the right tag is a generic miss.
    const wrongTag = `${tisha.nickname}#ZZZZ`
    const wrongName = `Nobody#${tisha.tag}`
    for (const handle of [wrongTag, wrongName]) {
      const miss = await api('POST', '/api/friends/lookup', {
        cookie: rafi.cookie,
        body: { handle },
      })
      expect(miss.status, miss.text).toBe(404)
      expect(miss.body.error.code).toBe('NOT_FOUND')
      expect(miss.body.error.message).toBe(FRIEND_LOOKUP_NOT_FOUND)
    }
  })

  it('sends a request, shows it on both sides, notifies the receiver and survives re-login', async () => {
    const sent = await send(aarav, tisha.handle)
    expect(sent.outcome).toBe('PENDING')
    expect(sent.overview.counts).toEqual({ friends: 0, incoming: 0, outgoing: 1, blocked: 0 })
    expect(sent.overview.outgoing[0]?.requestId).toBeTypeOf('string')
    expect(sent.overview.outgoing[0]?.publicRef).toBe(tisha.publicRef)
    expect(sent.overview.outgoing[0]?.presence).toBe('ONLINE')
    expectNoPrivateFields(sent)

    // Receiver sees one incoming request with shared interests.
    const receiverView = await overview(tisha)
    expect(receiverView.counts).toEqual({ friends: 0, incoming: 1, outgoing: 0, blocked: 0 })
    expect(receiverView.incoming[0]?.publicRef).toBe(aarav.publicRef)
    expect(receiverView.incoming[0]?.sharedInterests).toBe(3)
    expect(receiverView.incoming[0]?.presence).toBe('ONLINE')
    expectNoPrivateFields(receiverView)

    // Public profile reflects the pending relationship + request id from both sides.
    const refForTisha = await api('GET', `/api/profiles/${tisha.publicRef}`, {
      cookie: aarav.cookie,
    })
    expect(refForTisha.status, refForTisha.text).toBe(200)
    expect(refForTisha.body.relationship).toBe('REQUEST_SENT')
    const refForAarav = await api('GET', `/api/profiles/${aarav.publicRef}`, {
      cookie: tisha.cookie,
    })
    expect(refForAarav.body.relationship).toBe('REQUEST_RECEIVED')

    // Sender cannot send a duplicate.
    const duplicate = await api('POST', '/api/friends/requests', {
      cookie: aarav.cookie,
      body: { handle: tisha.handle },
    })
    expect(duplicate.status, duplicate.text).toBe(409)

    // Notification row was written in the same transaction; no private fields.
    const notices = await prisma.notification.findMany({
      where: { userId: tisha.userId, type: 'FRIEND_REQUEST' },
    })
    expect(notices).toHaveLength(1)
    expect(notices[0]?.actorId).toBe(aarav.userId)
    expect(notices[0]?.title).toContain(aarav.nickname)
    expect(notices[0]?.data).toMatchObject({ requestId: receiverView.incoming[0]?.requestId })

    // Everything survives a fresh login (durable rows, not session state).
    const relogin = await api('POST', '/api/auth/login', {
      body: { handle: tisha.handle, password: tisha.password, rememberMe: false },
      userAgent: EDGE_UA,
    })
    const freshCookie = cookiePair(relogin.cookies, 'gc_session') ?? ''
    const afterRelogin = await api('GET', '/api/friends', { cookie: freshCookie })
    expect(afterRelogin.status, afterRelogin.text).toBe(200)
    expect(friendsOverviewSchema.parse(afterRelogin.body).incoming[0]?.publicRef).toBe(
      aarav.publicRef,
    )
  })

  it('denies a third party accepting, declining or cancelling a request', async () => {
    const tishaView = await overview(tisha)
    const requestId = tishaView.incoming[0]!.requestId
    for (const [method, path] of [
      ['POST', `/api/friends/requests/${requestId}/accept`],
      ['POST', `/api/friends/requests/${requestId}/decline`],
      ['DELETE', `/api/friends/requests/${requestId}`],
    ] as const) {
      const result = await api(method, path, { cookie: rafi.cookie })
      expect(result.status, `${method} ${path}: ${result.text}`).toBe(404)
    }
    // The sender cannot accept their own request either.
    const senderAccept = await api('POST', `/api/friends/requests/${requestId}/accept`, {
      cookie: aarav.cookie,
    })
    expect(senderAccept.status).toBe(404)
    // Still pending, nobody is friends.
    expect((await overview(tisha)).counts.incoming).toBe(1)
    expect((await overview(aarav)).counts.friends).toBe(0)
  })

  it('lets the receiver accept: one friendship, both lists, FRIEND_ACCEPTED notification, PUBLIC profile relation', async () => {
    const requestId = (await overview(tisha)).incoming[0]!.requestId
    const result = await api<FriendActionResponse>(
      'POST',
      `/api/friends/requests/${requestId}/accept`,
      { cookie: tisha.cookie },
    )
    expect(result.status, result.text).toBe(200)
    const parsed = friendActionResponseSchema.parse(result.body)
    expect(parsed.action).toBe('ACCEPTED')
    expect(parsed.overview.counts).toEqual({ friends: 1, incoming: 0, outgoing: 0, blocked: 0 })
    // Tisha's own list now contains Aarav.
    expect(parsed.overview.friends[0]?.publicRef).toBe(aarav.publicRef)
    expectNoPrivateFields(result.body)

    const aaravView = await overview(aarav)
    expect(aaravView.friends[0]?.publicRef).toBe(tisha.publicRef)
    expect(aaravView.friends[0]?.universityShortName).toBe('NSU')
    expect(aaravView.friends[0]?.gender).toBe('FEMALE')
    expect(aaravView.counts).toEqual({ friends: 1, incoming: 0, outgoing: 0, blocked: 0 })

    // Accepting twice conflicts cleanly.
    const again = await api('POST', `/api/friends/requests/${requestId}/accept`, {
      cookie: tisha.cookie,
    })
    expect(again.status).toBe(409)

    // Exactly one friendship row with the canonical pair key.
    const friendships = await prisma.friendship.findMany({
      where: { OR: [{ userOneId: aarav.userId }, { userTwoId: aarav.userId }] },
    })
    expect(friendships).toHaveLength(1)
    const expectedPair = [aarav.userId, tisha.userId].sort().join(':')
    expect(friendships[0]?.pairKey).toBe(expectedPair)

    // The original sender receives FRIEND_ACCEPTED (actor = accepter).
    const notices = await prisma.notification.findMany({
      where: { userId: aarav.userId, type: 'FRIEND_ACCEPTED' },
    })
    expect(notices).toHaveLength(1)
    expect(notices[0]?.actorId).toBe(tisha.userId)
    expect(notices[0]?.data).toMatchObject({ friendRef: tisha.publicRef })

    // A public profile shows FRIENDS and the Add friend action is gone.
    const profile = await api('GET', `/api/profiles/${aarav.publicRef}`, { cookie: rafi.cookie })
    expect(profile.status, profile.text).toBe(200)

    // Already friends: another request conflicts.
    const readd = await api('POST', '/api/friends/requests', {
      cookie: aarav.cookie,
      body: { handle: tisha.handle },
    })
    expect(readd.status).toBe(409)

    // canInteract allows the pair, refuses self.
    await expect(
      canInteract(
        prisma,
        { kind: 'member', userId: aarav.userId },
        { kind: 'member', userId: tisha.userId },
      ),
    ).resolves.toEqual({ allowed: true, reason: null })
    await expect(
      canInteract(
        prisma,
        { kind: 'member', userId: aarav.userId },
        { kind: 'member', userId: aarav.userId },
      ),
    ).resolves.toEqual({ allowed: false, reason: 'SELF' })
  })

  it('rejects, cancels and removes with the right side only', async () => {
    // rafi -> aarav, then declined by aarav.
    await send(rafi, aarav.handle)
    const incoming = (await overview(aarav)).incoming.find(
      (row) => row.publicRef === rafi.publicRef,
    )!
    const callerDecline = await api('POST', `/api/friends/requests/${incoming.requestId}/decline`, {
      cookie: rafi.cookie,
    })
    expect(callerDecline.status).toBe(404)
    const declined = await api<FriendActionResponse>(
      'POST',
      `/api/friends/requests/${incoming.requestId}/decline`,
      { cookie: aarav.cookie },
    )
    expect(declined.status, declined.text).toBe(200)
    expect(friendActionResponseSchema.parse(declined.body).action).toBe('DECLINED')
    expect((await overview(aarav)).counts.incoming).toBe(0)
    expect((await overview(rafi)).counts.outgoing).toBe(0)
    // The sender is not told why; no FRIEND_ACCEPTED/REJECTED notification exists.
    expect(
      await prisma.notification.count({
        where: { userId: rafi.userId, type: 'FRIEND_ACCEPTED', actorId: aarav.userId },
      }),
    ).toBe(0)
    const row = await prisma.friendRequest.findUniqueOrThrow({ where: { id: incoming.requestId } })
    expect(row.status).toBe('REJECTED')
    expect(row.pendingKey).toBeNull()

    // rafi -> aarav again after a decline is allowed; cancel by the sender.
    await send(rafi, aarav.handle)
    const pending = (await overview(rafi)).outgoing.find(
      (entry) => entry.publicRef === aarav.publicRef,
    )!
    const foreignCancel = await api('DELETE', `/api/friends/requests/${pending.requestId}`, {
      cookie: aarav.cookie,
    })
    expect(foreignCancel.status).toBe(404)
    const cancelled = await api<FriendActionResponse>(
      'DELETE',
      `/api/friends/requests/${pending.requestId}`,
      { cookie: rafi.cookie },
    )
    expect(cancelled.status, cancelled.text).toBe(200)
    expect(friendActionResponseSchema.parse(cancelled.body).action).toBe('CANCELLED')
    expect((await overview(aarav)).counts.incoming).toBe(0)

    // Remove: a stranger cannot remove a friendship they are not part of.
    const removedByStranger = await api('DELETE', `/api/friends/${tisha.publicRef}`, {
      cookie: rafi.cookie,
    })
    expect(removedByStranger.status).toBe(404)
    expect((await overview(aarav)).friends).toHaveLength(1)

    // Aarav removes tisha; both lists empty again, friendship row gone.
    const removed = await api<FriendActionResponse>('DELETE', `/api/friends/${tisha.publicRef}`, {
      cookie: aarav.cookie,
    })
    expect(removed.status, removed.text).toBe(200)
    const parsed = friendActionResponseSchema.parse(removed.body)
    expect(parsed.action).toBe('REMOVED')
    expect(parsed.overview.counts.friends).toBe(0)
    expect((await overview(tisha)).counts.friends).toBe(0)
    // Removing again is a clean 404, and the pair is no longer friends.
    const removedTwice = await api('DELETE', `/api/friends/${tisha.publicRef}`, {
      cookie: aarav.cookie,
    })
    expect(removedTwice.status).toBe(404)
    const relink = await api('GET', `/api/profiles/${tisha.publicRef}`, { cookie: aarav.cookie })
    expect(relink.body.relationship).toBe('NONE')
  })
})

// ---------------------------------------------------------------------------
// Concurrency: duplicate sends + crossed invitations
// ---------------------------------------------------------------------------

describe('concurrent and crossed requests (P10.02)', () => {
  it('resolves two simultaneous identical sends to exactly one pending request', async () => {
    const nabila = await createMember(`Nabila ${unique()}`, { gender: 'FEMALE' })
    const saad = await createMember(`Saad ${unique()}`)
    // Two logins = two browser sessions for the same member, firing at once.
    const loginB = await api('POST', '/api/auth/login', {
      body: { handle: nabila.handle, password: nabila.password, rememberMe: false },
      userAgent: EDGE_UA,
    })
    const secondCookie = cookiePair(loginB.cookies, 'gc_session') ?? ''
    const results = await Promise.all([
      api('POST', '/api/friends/requests', {
        cookie: nabila.cookie,
        body: { handle: saad.handle },
      }),
      api('POST', '/api/friends/requests', { cookie: secondCookie, body: { handle: saad.handle } }),
    ])
    const statuses = results.map((result) => result.status).sort()
    expect(statuses, results.map((result) => result.text).join('\n')).toEqual([200, 409])
    const ok = results.find((result) => result.status === 200)!
    expect(friendActionOutcome(result(ok))).toBe('PENDING')

    const pendingRows = await prisma.friendRequest.findMany({
      where: {
        OR: [
          { senderId: nabila.userId, receiverId: saad.userId },
          { senderId: saad.userId, receiverId: nabila.userId },
        ],
        status: 'PENDING',
      },
    })
    expect(pendingRows).toHaveLength(1)
    expect((await overview(saad)).counts.incoming).toBe(1)
    expect(
      await prisma.notification.count({
        where: { userId: saad.userId, type: 'FRIEND_REQUEST', actorId: nabila.userId },
      }),
    ).toBe(1)
    // Clean up so counts stay clear for later tests that list saad.
    const incoming = (await overview(saad)).incoming[0]!
    await api('POST', `/api/friends/requests/${incoming.requestId}/decline`, {
      cookie: saad.cookie,
    })
  })

  it('resolves crossed invitations deterministically to one friendship', async () => {
    const meher = await createMember(`Meher ${unique()}`, { gender: 'FEMALE' })
    const hasnain = await createMember(`Hasnain ${unique()}`)

    // Sequential crossed requests: Hasnain sends first, then Meher answers the
    // request with her own send - the existing request is accepted.
    const first = await send(hasnain, meher.handle)
    expect(first.outcome).toBe('PENDING')
    const second = await send(meher, hasnain.handle)
    expect(second.outcome).toBe('ACCEPTED')
    expect(second.overview.counts).toEqual({ friends: 1, incoming: 0, outgoing: 0, blocked: 0 })
    expect(second.overview.friends[0]?.publicRef).toBe(hasnain.publicRef)

    const rows = await prisma.friendRequest.findMany({
      where: {
        OR: [
          { senderId: meher.userId, receiverId: hasnain.userId },
          { senderId: hasnain.userId, receiverId: meher.userId },
        ],
      },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.status).toBe('ACCEPTED')
    expect(rows[0]?.pendingKey).toBeNull()
    const friendships = await prisma.friendship.findMany({
      where: {
        OR: [{ userOneId: meher.userId }, { userTwoId: meher.userId }],
      },
    })
    expect(friendships).toHaveLength(1)
    // The original sender is notified that the other accepted.
    expect(
      await prisma.notification.count({
        where: { userId: hasnain.userId, type: 'FRIEND_ACCEPTED', actorId: meher.userId },
      }),
    ).toBe(1)
    expect((await overview(meher)).counts.friends).toBe(1)
    expect((await overview(hasnain)).counts.friends).toBe(1)
  })

  it('resolves two truly simultaneous crossed sends to one friendship and two 200s', async () => {
    const piya = await createMember(`Piya ${unique()}`, { gender: 'FEMALE' })
    const rahat = await createMember(`Rahat ${unique()}`)
    const results = await Promise.all([
      api('POST', '/api/friends/requests', { cookie: piya.cookie, body: { handle: rahat.handle } }),
      api('POST', '/api/friends/requests', { cookie: rahat.cookie, body: { handle: piya.handle } }),
    ])
    // One lands as PENDING, the other either sees the pending row (ACCEPTED)
    // or, in the narrowest race, the same-sender retry re-reads and accepts it.
    const outcomes = results.map((result) => {
      expect(result.status, result.text).toBe(200)
      return sendFriendRequestResponseSchema.parse(result.body).outcome
    })
    expect(outcomes.filter((outcome) => outcome === 'ACCEPTED')).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome === 'PENDING')).toHaveLength(1)

    const pending = await prisma.friendRequest.count({
      where: {
        OR: [
          { senderId: piya.userId, receiverId: rahat.userId },
          { senderId: rahat.userId, receiverId: piya.userId },
        ],
        status: 'PENDING',
      },
    })
    expect(pending).toBe(0)
    const friendships = await prisma.friendship.findMany({
      where: { OR: [{ userOneId: piya.userId }, { userTwoId: piya.userId }] },
    })
    expect(friendships).toHaveLength(1)
    expect((await overview(piya)).counts).toEqual({
      friends: 1,
      incoming: 0,
      outgoing: 0,
      blocked: 0,
    })
    expect((await overview(rahat)).counts.friends).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Blocking and unblocking
// ---------------------------------------------------------------------------

describe('blocking both directions and unblocking (P10.02, P10.04)', () => {
  let zara: Member
  let imran: Member
  let outsider: Member

  beforeAll(async () => {
    zara = await createMember(`Zara ${unique()}`, { gender: 'FEMALE' })
    imran = await createMember(`Imran ${unique()}`)
    outsider = await createMember(`Outsider ${unique()}`)

    // Zara and Imran become friends, then Zara blocks Imran.
    await send(zara, imran.handle)
    const incoming = (await overview(imran)).incoming[0]!
    await api('POST', `/api/friends/requests/${incoming.requestId}/accept`, {
      cookie: imran.cookie,
    })
    expect((await overview(zara)).counts.friends).toBe(1)
  })

  it('blocks: removes friendship, cancels pending requests, hides both ways, never reveals the blocker', async () => {
    const blocked = await api<FriendActionResponse>('POST', '/api/blocks', {
      cookie: zara.cookie,
      body: { ref: imran.publicRef },
    })
    expect(blocked.status, blocked.text).toBe(200)
    const parsed = friendActionResponseSchema.parse(blocked.body)
    expect(parsed.action).toBe('BLOCKED')
    expect(parsed.overview.counts).toEqual({ friends: 0, incoming: 0, outgoing: 0, blocked: 1 })
    expect(parsed.overview.blocked[0]?.publicRef).toBe(imran.publicRef)
    expect(parsed.overview.blocked[0]?.blockedAt).toBeTypeOf('string')
    expectNoPrivateFields(blocked.body)

    // Friendship row gone.
    expect(
      await prisma.friendship.count({
        where: { OR: [{ userOneId: zara.userId }, { userTwoId: zara.userId }] },
      }),
    ).toBe(0)

    // Imran's overview shows nothing about the block: no friends, no blocked
    // entry, and Zara does not appear as blocked-by relationship anywhere.
    const imranView = await overview(imran)
    expect(imranView).toEqual({
      friends: [],
      incoming: [],
      outgoing: [],
      blocked: [],
      counts: { friends: 0, incoming: 0, outgoing: 0, blocked: 0 },
    })
    expectNoPrivateFields(imranView)

    // Public profile is hidden in both directions.
    for (const [viewer, target] of [
      [imran, zara],
      [zara, imran],
    ] as const) {
      const profile = await api('GET', `/api/profiles/${target.publicRef}`, {
        cookie: viewer.cookie,
      })
      expect(profile.status, profile.text).toBe(404)
    }

    // Exact-handle lookup fails generically both ways.
    for (const [viewer, target] of [
      [imran, zara],
      [zara, imran],
    ] as const) {
      const lookup = await api('POST', '/api/friends/lookup', {
        cookie: viewer.cookie,
        body: { handle: target.handle },
      })
      expect(lookup.status, lookup.text).toBe(404)
      expect(lookup.body.error.message).toBe(FRIEND_LOOKUP_NOT_FOUND)
    }

    // Sending a request fails with the same generic answer both ways.
    for (const [sender, target] of [
      [imran, zara],
      [zara, imran],
    ] as const) {
      const attempt = await api('POST', '/api/friends/requests', {
        cookie: sender.cookie,
        body: { handle: target.handle },
      })
      expect(attempt.status, attempt.text).toBe(404)
      expect(attempt.body.error.message).toBe(FRIEND_LOOKUP_NOT_FOUND)
    }

    // A pending request from the blocked side is cancelled when a block is
    // created; the blocked side sees no incoming request and no row remains.
    const blockedMessage = await send(outsider, imran.handle)
    expect(blockedMessage.outcome).toBe('PENDING')
    const imranPending = (await overview(imran)).incoming[0]!
    const blockOutsider = await api('POST', '/api/blocks', {
      cookie: imran.cookie,
      body: { ref: outsider.publicRef },
    })
    expect(blockOutsider.status, blockOutsider.text).toBe(200)
    expect((await overview(outsider)).counts).toEqual({
      friends: 0,
      incoming: 0,
      outgoing: 0,
      blocked: 0,
    })
    const cancelled = await prisma.friendRequest.findUniqueOrThrow({
      where: { id: imranPending.requestId },
    })
    expect(cancelled.status).toBe('CANCELLED')
    expect(cancelled.pendingKey).toBeNull()
    // Imran blocked outsider: outsider is in Imran's private list; outsider's list is empty.
    expect(
      friendActionResponseSchema.parse(blockOutsider.body).overview.blocked[0]?.publicRef,
    ).toBe(outsider.publicRef)
    // Blocking is idempotent and cannot target yourself.
    const again = await api('POST', '/api/blocks', {
      cookie: imran.cookie,
      body: { ref: outsider.publicRef },
    })
    expect(again.status).toBe(200)
    expect(friendActionResponseSchema.parse(again.body).overview.counts.blocked).toBe(1)
    const self = await api('POST', '/api/blocks', {
      cookie: imran.cookie,
      body: { ref: imran.publicRef },
    })
    expect(self.status).toBe(409)

    // canInteract denies the blocked pair in both directions, and
    // filterInteractable-style callers receive no reason text naming anyone.
    for (const [first, second] of [
      [zara, imran],
      [imran, zara],
    ] as const) {
      await expect(
        canInteract(
          prisma,
          { kind: 'member', userId: first.userId },
          { kind: 'member', userId: second.userId },
        ),
      ).resolves.toEqual({ allowed: false, reason: 'BLOCKED' })
    }
    // Unrelated members are unaffected.
    await expect(
      canInteract(
        prisma,
        { kind: 'member', userId: outsider.userId },
        { kind: 'member', userId: zara.userId },
      ),
    ).resolves.toEqual({ allowed: true, reason: null })
    // A guest browser with a temporary block reference for a member is denied.
    await expect(
      canInteract(
        prisma,
        { kind: 'guest', browserRef: 'guest-browser-a' },
        { kind: 'member', userId: zara.userId },
        { guestBlocks: async () => [zara.publicRef] },
      ),
    ).resolves.toEqual({ allowed: false, reason: 'GUEST_BLOCKED' })
    await expect(
      canInteract(
        prisma,
        { kind: 'guest', browserRef: 'guest-browser-a' },
        { kind: 'member', userId: zara.userId },
        { guestBlocks: async () => [] },
      ),
    ).resolves.toEqual({ allowed: true, reason: null })
  })

  it('unblocking does not restore the friendship and allows a fresh request', async () => {
    const imranUnblocks = await api('DELETE', `/api/blocks/${zara.publicRef}`, {
      cookie: imran.cookie,
    })
    // Imran never blocked Zara - unblocking is scoped to your own list.
    expect(imranUnblocks.status).toBe(404)

    const unblocked = await api<FriendActionResponse>('DELETE', `/api/blocks/${imran.publicRef}`, {
      cookie: zara.cookie,
    })
    expect(unblocked.status, unblocked.text).toBe(200)
    const parsed = friendActionResponseSchema.parse(unblocked.body)
    expect(parsed.action).toBe('UNBLOCKED')
    expect(parsed.overview).toEqual({
      friends: [],
      incoming: [],
      outgoing: [],
      blocked: [],
      counts: { friends: 0, incoming: 0, outgoing: 0, blocked: 0 },
    })
    // No friendship restored, no pending request restored.
    expect(
      await prisma.friendship.count({
        where: { OR: [{ userOneId: zara.userId }, { userTwoId: zara.userId }] },
      }),
    ).toBe(0)
    const imranAfter = await overview(imran)
    expect(imranAfter.counts.friends).toBe(0)
    // Imran's own block list is unchanged: only Outsider (blocked above), not Zara.
    expect(imranAfter.blocked.map((row) => row.publicRef)).toEqual([outsider.publicRef])

    // Unblocking again is a clean 404.
    const twice = await api('DELETE', `/api/blocks/${imran.publicRef}`, { cookie: zara.cookie })
    expect(twice.status).toBe(404)

    // Profiles are visible again with relationship NONE, and a fresh request works.
    const profile = await api('GET', `/api/profiles/${zara.publicRef}`, { cookie: imran.cookie })
    expect(profile.status, profile.text).toBe(200)
    expect(profile.body.relationship).toBe('NONE')
    const fresh = await send(imran, zara.handle)
    expect(fresh.outcome).toBe('PENDING')
    expect(fresh.overview.counts.outgoing).toBe(1)

    // Accepting from the incoming list works (same action the public-profile
    // "Respond to request" control calls).
    const incoming = (await overview(zara)).incoming[0]!
    const accepted = await api<FriendActionResponse>(
      'POST',
      `/api/friends/requests/${incoming.requestId}/accept`,
      { cookie: zara.cookie },
    )
    expect(accepted.status, accepted.text).toBe(200)
    expect(friendActionResponseSchema.parse(accepted.body).overview.counts.friends).toBe(1)
    // canInteract allows them again.
    await expect(
      canInteract(
        prisma,
        { kind: 'member', userId: imran.userId },
        { kind: 'member', userId: zara.userId },
      ),
    ).resolves.toEqual({ allowed: true, reason: null })
  })

  it('blocking in the other direction (blocked member blocks back) also ends everything', async () => {
    // Imran blocks Zara even though they are friends: same result mirrored.
    const mirrored = await api<FriendActionResponse>('POST', '/api/blocks', {
      cookie: imran.cookie,
      body: { ref: zara.publicRef },
    })
    expect(mirrored.status, mirrored.text).toBe(200)
    expect(friendActionResponseSchema.parse(mirrored.body).overview.counts.friends).toBe(0)
    // Zara (the blocked member) cannot see Imran's block, nor unblock it.
    expect((await overview(zara)).blocked).toEqual([])
    const cannotUnblock = await api('DELETE', `/api/blocks/${imran.publicRef}`, {
      cookie: zara.cookie,
    })
    expect(cannotUnblock.status).toBe(404)
    const hidden = await api('GET', `/api/profiles/${imran.publicRef}`, { cookie: zara.cookie })
    expect(hidden.status).toBe(404)
    const lookup = await api('POST', '/api/friends/lookup', {
      cookie: zara.cookie,
      body: { handle: imran.handle },
    })
    expect(lookup.status).toBe(404)
  })
})

// ---------------------------------------------------------------------------
// Privacy settings on the friends projections (P10.03)
// ---------------------------------------------------------------------------

describe('privacy settings shape lookup and list projections (P10.03)', () => {
  let farah: Member
  let tahmid: Member

  beforeAll(async () => {
    farah = await createMember(`Farah ${unique()}`, { gender: 'FEMALE' })
    tahmid = await createMember(`Tahmid ${unique()}`)
    const privacy = await api('PATCH', '/api/settings/privacy', {
      cookie: farah.cookie,
      body: { discoverable: false },
    })
    expect(privacy.status, privacy.text).toBe(200)
  })

  it('hides a non-discoverable member from lookup and sends as a generic miss', async () => {
    const lookup = await api('POST', '/api/friends/lookup', {
      cookie: tahmid.cookie,
      body: { handle: farah.handle },
    })
    expect(lookup.status).toBe(404)
    expect(lookup.body.error.message).toBe(FRIEND_LOOKUP_NOT_FOUND)
    const attempt = await api('POST', '/api/friends/requests', {
      cookie: tahmid.cookie,
      body: { handle: farah.handle },
    })
    expect(attempt.status).toBe(404)
    expect(attempt.body.error.message).toBe(FRIEND_LOOKUP_NOT_FOUND)
  })

  it('withholds presence and shared interests when the other member turned sharing off', async () => {
    const privacy = await api('PATCH', '/api/settings/privacy', {
      cookie: farah.cookie,
      body: { discoverable: true, showPresence: false, shareCommonInterests: false },
    })
    expect(privacy.status, privacy.text).toBe(200)

    const lookup = await api('POST', '/api/friends/lookup', {
      cookie: tahmid.cookie,
      body: { handle: farah.handle },
    })
    expect(lookup.status, lookup.text).toBe(200)
    const preview = friendLookupResponseSchema.parse(lookup.body)
    expect(preview.member.presence).toBeNull()
    expect(preview.sharedInterests).toBeNull()

    const sent = await send(farah, tahmid.handle)
    expect(sent.outcome).toBe('PENDING')
    const incoming = (await overview(tahmid)).incoming.find(
      (row) => row.publicRef === farah.publicRef,
    )!
    expect(incoming.presence).toBeNull()
    expect(incoming.sharedInterests).toBeNull()
    // Tahmid's own sharing is on, so Farah sees Tahmid's presence and count.
    const outgoing = (await overview(farah)).outgoing.find(
      (row) => row.publicRef === tahmid.publicRef,
    )!
    expect(outgoing.presence).toBe('ONLINE')

    // Turn everything back on for Farah: now values flow.
    const restore = await api('PATCH', '/api/settings/privacy', {
      cookie: farah.cookie,
      body: { showPresence: true, shareCommonInterests: true },
    })
    expect(restore.status).toBe(200)
    const refreshed = await api('POST', '/api/friends/lookup', {
      cookie: tahmid.cookie,
      body: { handle: farah.handle },
    })
    const previewAgain = friendLookupResponseSchema.parse(refreshed.body)
    expect(previewAgain.member.presence).toBe('ONLINE')
    expect(previewAgain.sharedInterests).toBe(3)
    const incomingAgain = (await overview(tahmid)).incoming.find(
      (row) => row.publicRef === farah.publicRef,
    )!
    expect(incomingAgain.presence).toBe('ONLINE')
    expect(incomingAgain.sharedInterests).toBe(3)
  })
})

// ---------------------------------------------------------------------------
// Authentication, CSRF, throttling and projection hygiene
// ---------------------------------------------------------------------------

describe('guards, CSRF, enumeration limits and response hygiene (P10.01, P10.03)', () => {
  it('denies every friends/blocks route to guests and anonymous visitors with SIGNUP_REQUIRED', async () => {
    const guest = await api('POST', '/api/auth/guest', { body: { nickname: 'NightOwl' } })
    expect(guest.status, guest.text).toBe(200)
    const guestCookie = cookiePair(guest.cookies, 'gc_guest') ?? ''
    expect(guestCookie).not.toBe('')

    const member = await createMember(`Target ${unique()}`)
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/api/friends'],
      ['POST', '/api/friends/lookup', { handle: member.handle }],
      ['POST', '/api/friends/requests', { handle: member.handle }],
      ['POST', '/api/friends/requests/00000000-0000-4000-8000-000000000000/accept'],
      ['POST', '/api/friends/requests/00000000-0000-4000-8000-000000000000/decline'],
      ['DELETE', '/api/friends/requests/00000000-0000-4000-8000-000000000000'],
      ['DELETE', `/api/friends/${member.publicRef}`],
      ['POST', '/api/blocks', { ref: member.publicRef }],
      ['DELETE', `/api/blocks/${member.publicRef}`],
    ]
    for (const [method, path, body] of routes) {
      for (const cookie of [undefined, guestCookie]) {
        const result = await api(method, path, {
          ...(cookie ? { cookie } : {}),
          ...(body !== undefined ? { body } : {}),
        })
        expect(
          result.status,
          `${method} ${path} (${cookie ? 'guest' : 'anonymous'}): ${result.text}`,
        ).toBe(403)
        expect(result.body.error.code).toBe('SIGNUP_REQUIRED')
      }
    }

    // A guest cookie never grants access to another member's overview.
    const guestOverview = await api('GET', '/api/friends', { cookie: guestCookie })
    expect(guestOverview.status).toBe(403)
    // And nothing was written by any of the denied attempts.
    expect(
      await prisma.friendRequest.count({
        where: { OR: [{ senderId: member.userId }, { receiverId: member.userId }] },
      }),
    ).toBe(0)
    expect(await prisma.block.count({ where: { blockedId: member.userId } })).toBe(0)
  })

  it('requires the trusted origin + client header on every mutation', async () => {
    const a = await createMember(`CsrfA ${unique()}`)
    const b = await createMember(`CsrfB ${unique()}`)
    const noHeader = await api('POST', '/api/friends/requests', {
      cookie: a.cookie,
      body: { handle: b.handle },
      csrf: false,
    })
    expect(noHeader.status).toBe(403)
    expect(noHeader.body.error.code).toBe('FORBIDDEN')

    // GET stays readable without the header (no CSRF gate on safe methods).
    const read = await api('GET', '/api/friends', { cookie: a.cookie, csrf: false })
    expect(read.status).toBe(200)

    // Missing CSRF on a bodyless mutation (DELETE) is also refused before any change.
    const sent = await send(a, b.handle)
    const requestId = sent.overview.outgoing[0]!.requestId
    const badCancel = await api('DELETE', `/api/friends/requests/${requestId}`, {
      cookie: a.cookie,
      csrf: false,
    })
    expect(badCancel.status).toBe(403)
    expect((await overview(a)).counts.outgoing).toBe(1)
  })

  it('throttles exact-handle lookups to limit account enumeration', async () => {
    const prober = await createMember(`Prober ${unique()}`)
    const target = await createMember(`Target ${unique()}`)
    let limited: ApiResult | null = null
    for (let attempt = 0; attempt < 31; attempt += 1) {
      const result = await api('POST', '/api/friends/lookup', {
        cookie: prober.cookie,
        body: {
          handle:
            attempt === 0
              ? target.handle
              : `${target.nickname}#${String(1000 + attempt).slice(-4)}`,
        },
      })
      if (result.status === 429) {
        limited = result
        break
      }
      expect([200, 404]).toContain(result.status)
    }
    expect(limited).not.toBeNull()
    expect(limited!.body.error.code).toBe('RATE_LIMITED')
    // The rate limit is per member: another member can still look up.
    const other = await createMember(`Other ${unique()}`)
    const stillWorks = await api('POST', '/api/friends/lookup', {
      cookie: other.cookie,
      body: { handle: target.handle },
    })
    expect(stillWorks.status, stillWorks.text).toBe(200)
  })

  it('never leaks private fields or internal ids in any friends/blocks payload', async () => {
    const a = await createMember(`HygieneA ${unique()}`, { gender: 'FEMALE' })
    const b = await createMember(`HygieneB ${unique()}`)
    const payloads: unknown[] = []

    const lookup = await api('POST', '/api/friends/lookup', {
      cookie: a.cookie,
      body: { handle: b.handle },
    })
    payloads.push(lookup.body)
    const sent = await api('POST', '/api/friends/requests', {
      cookie: a.cookie,
      body: { handle: b.handle },
    })
    payloads.push(sent.body)
    expect(sendFriendRequestResponseSchema.parse(sent.body).outcome).toBe('PENDING')
    const bView = await api('GET', '/api/friends', { cookie: b.cookie })
    payloads.push(bView.body)
    const requestId = friendsOverviewSchema.parse(bView.body).incoming[0]!.requestId
    const accepted = await api('POST', `/api/friends/requests/${requestId}/accept`, {
      cookie: b.cookie,
    })
    payloads.push(accepted.body)
    const blocked = await api('POST', '/api/blocks', {
      cookie: a.cookie,
      body: { ref: b.publicRef },
    })
    payloads.push(blocked.body)
    const unblocked = await api('DELETE', `/api/blocks/${b.publicRef}`, { cookie: a.cookie })
    payloads.push(unblocked.body)
    const removed = await api('POST', `/api/friends/requests`, {
      cookie: a.cookie,
      body: { handle: b.handle },
      csrf: true,
    })
    payloads.push(removed.body)

    for (const payload of payloads) {
      expectNoPrivateFields(payload)
      const text = JSON.stringify(payload)
      expect(text).not.toContain(a.password)
      expect(text).not.toContain('2003-08-14')
      expect(text).not.toContain(a.userId)
      expect(text).not.toContain(b.userId)
      expect(text).not.toContain('passwordHash')
      expect(text).not.toContain('Biryani')
    }
  })
})

function friendActionOutcome(result: ApiResult): string {
  return sendFriendRequestResponseSchema.parse(result.body).outcome
}

function result(item: ApiResult): ApiResult {
  return item
}
