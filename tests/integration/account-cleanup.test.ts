/**
 * Phase 22 acceptance suite: confirmed account deletion and scheduled retention
 * cleanup (P22.01).
 *
 * Runs against the built `apps/api/dist/server.js` in a child process on a
 * free loopback port, backed by a throw-away PostgreSQL database created by
 * helpers/test-db.ts (the development database is never touched). Covered:
 *
 *  - member self-service deletion: password re-authentication, typed account
 *    ID confirmation, CSRF/origin gate, session revocation, socket eviction,
 *    clearing of friendships, blocks, DMs, notifications, invitations,
 *    penalties and the link on reports/evidence/feedback/moderation records,
 *    and the content-free append-only audit row;
 *  - retention cleanup: every documented cut-off (ended sessions, recovery
 *    codes, notifications, evidence, reports, appeals, feedback, penalties,
 *    moderation events, expired invitations, raw metric rows) with rows just
 *    inside and just outside each limit, idempotent second run, and the
 *    append-only audit log untouched.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { io as ioClient } from 'socket.io-client'
import { cleanupRepository, createPrismaClient, type PrismaClient } from '@getconnected/db'
import {
  parseServerEnv,
  registerResponseSchema,
  type RegisterResponse,
} from '@getconnected/contracts'
import { createIsolatedDatabase, repoRoot, type IsolatedDatabase } from './helpers/test-db.js'
import { withVerificationTicket } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

const WEB_ORIGIN = 'http://localhost:8080'
const DAY_MS = 24 * 60 * 60 * 1000
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

let database: IsolatedDatabase
let prisma: PrismaClient
let apiProcess: ChildProcess | undefined
let baseUrl = ''

type Body = Record<string, unknown>
const rec = (value: unknown): Body =>
  value !== null && typeof value === 'object' ? (value as Body) : {}
const errorOf = (body: unknown): { code?: string; message?: string } => rec(rec(body)['error'])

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

interface ApiResult<T = Body> {
  status: number
  text: string
  body: T
  cookies: string[]
}

async function api<T = Body>(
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
  }
}

async function waitFor<T>(
  label: string,
  check: () => T | null | undefined | false,
  timeoutMs = 8000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = check()
    if (value !== null && value !== undefined && value !== false) return value
    await sleep(50)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const unique = (): string => Math.random().toString(36).slice(2, 8).toUpperCase()

interface Member {
  id: string
  publicRef: string
  tag: string
  handle: string
  nickname: string
  password: string
  cookie: string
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
        hobbies: ['#Gardening', '#Chess'],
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
  const cookie = cookiePair(login.cookies, 'gc_session') ?? ''
  expect(cookie).not.toBe('')
  return {
    id: row.id,
    publicRef: parsed.account.publicRef,
    tag: parsed.account.tag,
    handle: parsed.account.handle,
    nickname: parsed.account.nickname,
    password,
    cookie,
  }
}

function connectSocket(cookie: string): Promise<{
  socket: ReturnType<typeof ioClient>
  reasons: string[]
}> {
  return new Promise((resolveConnect, reject) => {
    const socket = ioClient(baseUrl, {
      path: '/socket.io',
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      timeout: 4000,
      extraHeaders: { cookie },
    })
    const reasons: string[] = []
    socket.on('session:revoked', (payload: unknown) => reasons.push(String(rec(payload)['reason'])))
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error('socket connect timeout'))
    }, 6000)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolveConnect({ socket, reasons })
    })
    socket.once('connect_error', (error: Error) => {
      clearTimeout(timer)
      socket.close()
      reject(new Error(`connect_error: ${error.message}`))
    })
  })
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
      RETENTION_SWEEP_SECONDS: '0',
    },
    stdio: 'ignore',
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

// ===========================================================================
// 1. Confirmed member self-service deletion (P22.01)
// ===========================================================================

describe('confirmed member self-service account deletion (P22.01)', () => {
  it('refuses bad confirmation, wrong password, missing CSRF and anonymous callers without deleting anything', async () => {
    const probe = await createMember(`Probe ${unique()}`.slice(0, 20))
    const before = await prisma.user.count({ where: { id: probe.id } })

    // Anonymous caller.
    const anonymous = await api('POST', '/api/settings/account/delete', {
      body: { password: probe.password, confirmation: probe.handle },
    })
    expect(anonymous.status, anonymous.text).toBe(403)
    expect(errorOf(anonymous.body).code).toBe('SIGNUP_REQUIRED')

    // Missing CSRF client header / untrusted origin (same gate as every mutation).
    const noCsrf = await api('POST', '/api/settings/account/delete', {
      cookie: probe.cookie,
      body: { password: probe.password, confirmation: probe.handle },
      csrf: false,
    })
    expect(noCsrf.status, noCsrf.text).toBe(403)
    expect(errorOf(noCsrf.body).code).toBe('FORBIDDEN')

    // Wrong or missing typed confirmation: 400 with a field issue, before the password check.
    const wrongConfirmation = await api('POST', '/api/settings/account/delete', {
      cookie: probe.cookie,
      body: { password: probe.password, confirmation: 'Someone#ELSE' },
    })
    expect(wrongConfirmation.status, wrongConfirmation.text).toBe(400)
    expect(errorOf(wrongConfirmation.body).code).toBe('VALIDATION_ERROR')
    expect(
      JSON.stringify(rec(wrongConfirmation.body)['error']?.['details'] ?? wrongConfirmation.body),
    ).toContain('confirmation')

    const blank = await api('POST', '/api/settings/account/delete', {
      cookie: probe.cookie,
      body: { password: probe.password, confirmation: '   ' },
    })
    expect(blank.status, blank.text).toBe(400)

    // Wrong password with the right confirmation: 401, uniform message.
    const wrongPassword = await api('POST', '/api/settings/account/delete', {
      cookie: probe.cookie,
      body: { password: 'NotThePassword1', confirmation: probe.handle },
    })
    expect(wrongPassword.status, wrongPassword.text).toBe(401)
    expect(errorOf(wrongPassword.body).message).toBe('Password is incorrect.')

    // Extra unknown field is rejected by the strict schema.
    const extraField = await api('POST', '/api/settings/account/delete', {
      cookie: probe.cookie,
      body: { password: probe.password, confirmation: probe.handle, userId: 'someone-else' },
    })
    expect(extraField.status, extraField.text).toBe(400)

    expect(await prisma.user.count({ where: { id: probe.id } })).toBe(before)
    const session = await api('GET', '/api/auth/session', { cookie: probe.cookie })
    expect(rec(session.body)['role']).toBe('member')
    // No audit or deletion side effect from any refused attempt.
    expect(await prisma.adminAuditLog.count({ where: { targetRef: probe.publicRef } })).toBe(0)
  })

  it('deletes the account on confirmation: rows cascade, surviving records lose the link, the socket is evicted and an audit row is appended', async () => {
    const doomed = await createMember(`Doomed ${unique()}`.slice(0, 20))
    const friend = await createMember(`Friend ${unique()}`.slice(0, 20))
    const now = new Date()
    const past = new Date(now.getTime() - 3600_000)

    // Durable rows tied to the doomed member (isolated test database fixtures).
    // Pairs are stored in canonical order (user_one_id < user_two_id).
    const [firstId, secondId] = [doomed.id, friend.id].sort() as [string, string]
    const pairKey = `${firstId}:${secondId}`
    await prisma.friendship.create({
      data: { userOneId: firstId, userTwoId: secondId, pairKey },
    })
    await prisma.block.create({ data: { blockerId: doomed.id, blockedId: friend.id } })
    const conversation = await prisma.conversation.create({
      data: {
        kind: 'DIRECT',
        pairKey,
        userOneId: firstId,
        userTwoId: secondId,
        participants: { create: [{ userId: doomed.id }, { userId: friend.id }] },
      },
    })
    const message = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        senderId: doomed.id,
        body: 'See you around',
        createdAt: past,
      },
    })
    await prisma.readCursor.create({
      data: {
        conversationId: conversation.id,
        userId: friend.id,
        lastReadAt: past,
        lastReadMessageId: message.id,
      },
    })
    await prisma.notification.create({
      data: {
        userId: doomed.id,
        actorId: friend.id,
        type: 'MESSAGE',
        title: 'New message from a friend',
      },
    })
    const friendNotification = await prisma.notification.create({
      data: {
        userId: friend.id,
        actorId: doomed.id,
        type: 'FRIEND_ACCEPTED',
        title: 'New friend',
      },
    })
    // A pending room invitation has pendingKey = inviter id (schema check).
    const invite = await prisma.roomInvite.create({
      data: {
        inviterId: friend.id,
        roomType: 'duo',
        intent: 'ROOM',
        status: 'PENDING',
        pendingKey: friend.id,
        expiresAt: new Date(now.getTime() + 3600_000),
        seats: { create: [{ inviteeId: doomed.id }] },
      },
    })
    const penalty = await prisma.penalty.create({
      data: {
        userId: doomed.id,
        source: 'OWNER',
        reason: 'Fixture sanction',
        ruleCode: 'OWNER_SUSPENSION',
        startsAt: past,
        expiresAt: new Date(now.getTime() + 86_400_000),
      },
    })
    await prisma.moderationEvent.create({
      data: {
        targetUserId: doomed.id,
        source: 'OWNER',
        action: 'SUSPENDED',
        ruleCode: 'OWNER_SUSPENSION',
        penaltyId: penalty.id,
        createdAt: past,
      },
    })
    await prisma.accountDeletionRequest.create({
      data: { userId: doomed.id, reason: 'Earlier staged request', requestedAt: past },
    })
    const ownAppeal = await prisma.appeal.create({
      data: {
        userId: doomed.id,
        penaltyId: penalty.id,
        message: 'Fixture appeal written by the doomed member',
        status: 'DENIED',
        reviewedAt: past,
        resolutionNote: 'Fixture review',
      },
    })
    const report = await prisma.report.create({
      data: {
        reporterUserId: friend.id,
        targetType: 'MEMBER',
        targetUserId: doomed.id,
        targetRef: doomed.publicRef,
        category: 'HARASSMENT',
        description: 'Fixture report against the doomed member',
        evidence: { create: [{ kind: 'TEXT', content: 'Selected evidence line that must stay' }] },
      },
    })
    await prisma.feedback.create({
      data: { userId: doomed.id, category: 'GENERAL_FEEDBACK', body: 'Fixture feedback body' },
    })

    const { socket, reasons } = await connectSocket(doomed.cookie)
    await waitFor('doomed socket connected', () => socket.connected)

    const deleted = await api('POST', '/api/settings/account/delete', {
      cookie: doomed.cookie,
      body: {
        password: doomed.password,
        // Typed confirmation is case-insensitive: the member may type their handle in lower case.
        confirmation: doomed.handle.toLowerCase(),
        reason: 'Private note that must not reach the audit log',
      },
    })
    expect(deleted.status, deleted.text).toBe(200)
    expect(rec(deleted.body)['deleted']).toBe(true)
    expect(typeof rec(deleted.body)['deletedAt']).toBe('string')

    // The browser cookie is cleared by the response.
    const cleared = deleted.cookies.find((raw) => raw.startsWith('gc_session='))
    expect(cleared, deleted.cookies.join(' | ')).toBeTruthy()
    expect(/1970|Max-Age=0/i.test(cleared ?? '')).toBe(true)

    // Live socket: told with reason 'deleted' and disconnected.
    await waitFor('session:revoked on the deleted socket', () => reasons.length > 0, 5000)
    expect(reasons[0]).toBe('deleted')
    await waitFor('deleted socket disconnect', () => socket.disconnected, 5000)
    socket.close()

    // The account and everything that cascades with it is gone.
    expect(await prisma.user.findUnique({ where: { id: doomed.id } })).toBeNull()
    expect(await prisma.profile.count({ where: { userId: doomed.id } })).toBe(0)
    expect(await prisma.settings.count({ where: { userId: doomed.id } })).toBe(0)
    expect(await prisma.session.count({ where: { userId: doomed.id } })).toBe(0)
    expect(await prisma.recoveryCode.count({ where: { userId: doomed.id } })).toBe(0)
    expect(
      await prisma.friendship.count({
        where: { OR: [{ userOneId: doomed.id }, { userTwoId: doomed.id }] },
      }),
    ).toBe(0)
    expect(
      await prisma.block.count({
        where: { OR: [{ blockerId: doomed.id }, { blockedId: doomed.id }] },
      }),
    ).toBe(0)
    expect(await prisma.conversation.count({ where: { id: conversation.id } })).toBe(0)
    expect(await prisma.message.count({ where: { conversationId: conversation.id } })).toBe(0)
    expect(await prisma.readCursor.count({ where: { conversationId: conversation.id } })).toBe(0)
    expect(await prisma.notification.count({ where: { userId: doomed.id } })).toBe(0)
    expect(await prisma.penalty.count({ where: { userId: doomed.id } })).toBe(0)
    expect(await prisma.accountDeletionRequest.count({ where: { userId: doomed.id } })).toBe(0)
    // The member's own appeal (written text) is removed with the account.
    expect(await prisma.appeal.findUnique({ where: { id: ownAppeal.id } })).toBeNull()

    // A pending invitation whose only invitee was the doomed member is cancelled.
    const inviteAfter = await prisma.roomInvite.findUniqueOrThrow({ where: { id: invite.id } })
    expect(inviteAfter.status).toBe('CANCELLED')
    expect(inviteAfter.resolvedAt).not.toBeNull()

    // Surviving records stay, without the account link.
    const reportAfter = await prisma.report.findUniqueOrThrow({
      where: { id: report.id },
      include: { evidence: true },
    })
    expect(reportAfter.targetUserId).toBeNull()
    expect(reportAfter.reporterUserId).toBe(friend.id)
    expect(reportAfter.description).toBe('Fixture report against the doomed member')
    expect(reportAfter.evidence).toHaveLength(1)
    expect(reportAfter.evidence[0]?.content).toBe('Selected evidence line that must stay')

    const feedbackAfter = await prisma.feedback.findFirstOrThrow({
      where: { body: 'Fixture feedback body' },
    })
    expect(feedbackAfter.userId).toBeNull()

    const eventAfter = await prisma.moderationEvent.findFirstOrThrow({
      where: { ruleCode: 'OWNER_SUSPENSION' },
    })
    expect(eventAfter.targetUserId).toBeNull()
    expect(eventAfter.penaltyId).toBeNull()

    const notificationAfter = await prisma.notification.findUniqueOrThrow({
      where: { id: friendNotification.id },
    })
    expect(notificationAfter.actorId).toBeNull()
    expect(notificationAfter.userId).toBe(friend.id)

    // Content-free append-only audit row; the member's optional note is not copied.
    const audits = await prisma.adminAuditLog.findMany({
      where: { targetRef: doomed.publicRef, action: 'account.self_deleted' },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]?.actorUserId).toBeNull()
    expect(audits[0]?.reason).toBe('Member confirmed account deletion')
    expect(audits[0]?.reason ?? '').not.toContain('Private note')

    // The revoked cookie and the old credentials no longer work.
    const stale = await api('GET', '/api/auth/session', { cookie: doomed.cookie })
    expect(rec(stale.body)['role']).toBe('anonymous')
    const dashboard = await api('GET', '/api/dashboard', { cookie: doomed.cookie })
    expect(dashboard.status, dashboard.text).toBe(403)
    expect(errorOf(dashboard.body).code).toBe('SIGNUP_REQUIRED')
    const replay = await api('POST', '/api/settings/account/delete', {
      cookie: doomed.cookie,
      body: { password: doomed.password, confirmation: doomed.handle },
    })
    expect(replay.status, replay.text).toBe(403)
    expect(errorOf(replay.body).code).toBe('SIGNUP_REQUIRED')
    const oldLogin = await api('POST', '/api/auth/login', {
      body: { handle: doomed.handle, password: doomed.password, rememberMe: false },
    })
    expect(oldLogin.status, oldLogin.text).toBe(401)
    // The handle is free again only for a new registration; the surviving friend is untouched.
    const friendSession = await api('GET', '/api/auth/session', { cookie: friend.cookie })
    expect(rec(friendSession.body)['role']).toBe('member')
  })

  it('never lets the owner account be deleted through the member route', async () => {
    // The owner suite provisions the single owner through the CLI; here it is
    // enough that a member row with role OWNER is refused before any password check.
    const candidate = await createMember(`OwnerLike ${unique()}`.slice(0, 20))
    // This isolated database has no owner yet, so the first slot can be filled
    // (the schema's check constraint keeps role and slot in step).
    await prisma.user.update({
      where: { id: candidate.id },
      data: { role: 'OWNER', ownerSlot: true },
    })
    try {
      const attempt = await api('POST', '/api/settings/account/delete', {
        cookie: candidate.cookie,
        body: { password: candidate.password, confirmation: candidate.handle },
      })
      expect(attempt.status, attempt.text).toBe(409)
      expect(errorOf(attempt.body).code).toBe('OWNER_PROTECTED')
      expect(await prisma.user.findUnique({ where: { id: candidate.id } })).not.toBeNull()
    } finally {
      await prisma.user.update({
        where: { id: candidate.id },
        data: { role: 'MEMBER', ownerSlot: null },
      })
    }
  })
})

// ===========================================================================
// 2. Scheduled retention cleanup (P22.01)
// ===========================================================================

describe('retention cleanup cut-offs (P22.01)', () => {
  it('prunes only rows past each documented cut-off, is idempotent, and never touches the append-only audit log', async () => {
    const anchor = await createMember(`Keeper ${unique()}`.slice(0, 20))
    const other = await createMember(`Other ${unique()}`.slice(0, 20))
    const now = new Date()
    const ago = (days: number) => new Date(now.getTime() - days * DAY_MS)
    const soon = new Date(now.getTime() + 30 * DAY_MS)

    // --- sessions (30 days after end)
    const oldSessions = await Promise.all(
      [200, 31].map((days) =>
        prisma.session.create({
          data: {
            userId: anchor.id,
            tokenHash: `p22-old-session-${days}-${unique()}`,
            expiresAt: ago(days + 1),
          },
        }),
      ),
    )
    const recentEndedSession = await prisma.session.create({
      data: {
        userId: anchor.id,
        tokenHash: `p22-recent-session-${unique()}`,
        expiresAt: soon,
        revokedAt: ago(10),
        revokedReason: 'logout',
      },
    })
    const liveSession = await prisma.session.create({
      data: { userId: anchor.id, tokenHash: `p22-live-session-${unique()}`, expiresAt: soon },
    })
    const adminOld = await prisma.adminSession.create({
      data: { userId: anchor.id, tokenHash: `p22-admin-old-${unique()}`, expiresAt: ago(40) },
    })
    const adminRecent = await prisma.adminSession.create({
      data: { userId: anchor.id, tokenHash: `p22-admin-recent-${unique()}`, expiresAt: soon },
    })

    // --- recovery codes (90 days after use)
    const usedCodeOld = await prisma.recoveryCode.create({
      data: { userId: anchor.id, codeHash: `p22-code-old-${unique()}`, usedAt: ago(91) },
    })
    const usedCodeRecent = await prisma.recoveryCode.create({
      data: { userId: anchor.id, codeHash: `p22-code-recent-${unique()}`, usedAt: ago(89) },
    })
    const unusedCode = await prisma.recoveryCode.create({
      data: {
        userId: anchor.id,
        codeHash: `p22-code-unused-${unique()}`,
        createdAt: ago(400),
      },
    })

    // --- notifications (expired; read/dismissed 90 d; any state 180 d)
    const notifExpired = await prisma.notification.create({
      data: {
        userId: anchor.id,
        type: 'SYSTEM',
        title: 'expired',
        createdAt: ago(2),
        expiresAt: ago(1),
      },
    })
    const notifReadOld = await prisma.notification.create({
      data: { userId: anchor.id, type: 'SYSTEM', title: 'read old', readAt: ago(91) },
    })
    const notifReadRecent = await prisma.notification.create({
      data: { userId: anchor.id, type: 'SYSTEM', title: 'read recent', readAt: ago(10) },
    })
    const notifOldUnread = await prisma.notification.create({
      data: { userId: anchor.id, type: 'SYSTEM', title: 'old unread', createdAt: ago(181) },
    })
    const notifFresh = await prisma.notification.create({
      data: { userId: anchor.id, type: 'SYSTEM', title: 'fresh', createdAt: ago(5) },
    })

    // --- reports + evidence (evidence 180 d after close; reports 24 months)
    const reportClosedLongAgo = await prisma.report.create({
      data: {
        reporterUserId: anchor.id,
        targetType: 'MEMBER',
        targetUserId: anchor.id,
        targetRef: anchor.publicRef,
        category: 'SPAM',
        description: 'closed 800 days ago',
        status: 'RESOLVED',
        createdAt: ago(900),
        reviewedAt: ago(805),
        resolvedAt: ago(800),
        evidence: { create: [{ kind: 'TEXT', content: 'old evidence' }] },
      },
    })
    const reportClosedMid = await prisma.report.create({
      data: {
        reporterUserId: anchor.id,
        targetType: 'MEMBER',
        targetUserId: anchor.id,
        targetRef: anchor.publicRef,
        category: 'SPAM',
        description: 'closed 200 days ago',
        status: 'DISMISSED',
        createdAt: ago(300),
        reviewedAt: ago(205),
        resolvedAt: ago(200),
        evidence: {
          create: [{ kind: 'TEXT', content: 'evidence kept with the report' }],
        },
      },
    })
    const reportClosedRecently = await prisma.report.create({
      data: {
        reporterUserId: anchor.id,
        targetType: 'MEMBER',
        targetUserId: anchor.id,
        targetRef: anchor.publicRef,
        category: 'SPAM',
        description: 'closed 100 days ago',
        status: 'RESOLVED',
        createdAt: ago(150),
        reviewedAt: ago(105),
        resolvedAt: ago(100),
        evidence: { create: [{ kind: 'TEXT', content: 'recent evidence' }] },
      },
    })
    const reportOpenOld = await prisma.report.create({
      data: {
        reporterUserId: anchor.id,
        targetType: 'MEMBER',
        targetUserId: anchor.id,
        targetRef: anchor.publicRef,
        category: 'SPAM',
        description: 'still open after 900 days',
        status: 'PENDING',
        createdAt: ago(900),
        evidence: { create: [{ kind: 'TEXT', content: 'open report evidence' }] },
      },
    })

    // --- appeals (24 months after review; open appeals stay)
    const appealResolvedOld = await prisma.appeal.create({
      data: {
        userId: anchor.id,
        message: 'resolved long ago',
        status: 'DENIED',
        createdAt: ago(900),
        reviewedAt: ago(800),
      },
    })
    const appealOpenOld = await prisma.appeal.create({
      data: { userId: anchor.id, message: 'still open', status: 'OPEN', createdAt: ago(900) },
    })

    // --- moderation events (24 months, only when no surviving penalty points at them)
    const oldEvent = await prisma.moderationEvent.create({
      data: { targetUserId: anchor.id, source: 'SYSTEM', action: 'NOTE', createdAt: ago(800) },
    })
    // A permanent sanction keeps both its penalty row and its originating event.
    const permanentPenalty = await prisma.penalty.create({
      data: {
        userId: anchor.id,
        source: 'OWNER',
        reason: 'Permanent fixture sanction',
        ruleCode: 'OWNER_BAN_PERMANENT',
        startsAt: ago(900),
        expiresAt: new Date(now.getTime() + 100 * 365 * DAY_MS),
      },
    })
    const permanentEvent = await prisma.moderationEvent.create({
      data: {
        targetUserId: anchor.id,
        source: 'OWNER',
        action: 'BANNED',
        ruleCode: 'OWNER_BAN_PERMANENT',
        penaltyId: permanentPenalty.id,
        createdAt: ago(800),
      },
    })

    // --- penalties (12 months after expiry or lifting)
    const penaltyExpiredOld = await prisma.penalty.create({
      data: {
        userId: anchor.id,
        source: 'AUTOMATED',
        reason: 'expired long ago',
        startsAt: ago(500),
        expiresAt: ago(366),
      },
    })
    const penaltyLiftedOld = await prisma.penalty.create({
      data: {
        userId: anchor.id,
        source: 'OWNER',
        reason: 'lifted long ago',
        startsAt: ago(500),
        expiresAt: soon,
        liftedAt: ago(400),
        liftedByUserId: anchor.id,
      },
    })
    const penaltyRecentlyExpired = await prisma.penalty.create({
      data: {
        userId: anchor.id,
        source: 'AUTOMATED',
        reason: 'expired recently',
        startsAt: ago(400),
        expiresAt: ago(30),
      },
    })
    const penaltyLinkedEvent = await prisma.moderationEvent.create({
      data: {
        targetUserId: anchor.id,
        source: 'AUTOMATED',
        action: 'PENALTY_APPLIED',
        penaltyId: penaltyExpiredOld.id,
        createdAt: ago(500),
      },
    })

    // --- feedback (24 months after review/archive; NEW stays)
    const feedbackArchivedOld = await prisma.feedback.create({
      data: {
        userId: anchor.id,
        body: 'archived long ago',
        status: 'ARCHIVED',
        createdAt: ago(900),
        archivedAt: ago(800),
      },
    })
    const feedbackReviewedRecent = await prisma.feedback.create({
      data: {
        userId: anchor.id,
        body: 'reviewed recently',
        status: 'REVIEWED',
        createdAt: ago(900),
        reviewedAt: ago(100),
      },
    })
    const feedbackNewOld = await prisma.feedback.create({
      data: { userId: anchor.id, body: 'new and waiting', status: 'NEW', createdAt: ago(900) },
    })

    // --- staged deletion requests (withdrawn 90 d) and invitations (past expiry)
    const withdrawnOld = await prisma.accountDeletionRequest.create({
      data: {
        userId: anchor.id,
        status: 'WITHDRAWN',
        requestedAt: ago(120),
        resolvedAt: ago(100),
      },
    })
    const pendingRequest = await prisma.accountDeletionRequest.create({
      data: { userId: anchor.id, status: 'PENDING', requestedAt: ago(200) },
    })
    const expiredInvite = await prisma.roomInvite.create({
      data: {
        inviterId: anchor.id,
        roomType: 'duo',
        intent: 'ROOM',
        status: 'PENDING',
        pendingKey: anchor.id,
        expiresAt: ago(1),
      },
    })
    const liveInvite = await prisma.roomInvite.create({
      data: {
        inviterId: other.id,
        roomType: 'duo',
        intent: 'ROOM',
        status: 'PENDING',
        pendingKey: other.id,
        expiresAt: soon,
      },
    })

    // --- raw Phase 21 metric rows
    const metricOld = await prisma.metricMessage.create({
      data: {
        channel: 'room',
        subjectId: `p22-old-${unique()}`,
        messageId: 'm1',
        day: ago(120),
        hour: 3,
        acceptedAt: ago(120),
      },
    })
    const metricRecent = await prisma.metricMessage.create({
      data: {
        channel: 'room',
        subjectId: `p22-recent-${unique()}`,
        messageId: 'm1',
        day: ago(5),
        hour: 3,
        acceptedAt: ago(5),
      },
    })
    const waitOld = await prisma.matchWaitSample.create({
      data: {
        roomType: 'DUO',
        outcome: 'matched',
        waitMs: 900,
        day: ago(120),
        hour: 3,
        createdAt: ago(120),
      },
    })
    const waitRecent = await prisma.matchWaitSample.create({
      data: {
        roomType: 'DUO',
        outcome: 'matched',
        waitMs: 900,
        day: ago(5),
        hour: 3,
        createdAt: ago(5),
      },
    })
    const activityOld = await prisma.memberActivityDay.create({
      data: { userId: anchor.id, day: ago(150) },
    })
    const activityRecent = await prisma.memberActivityDay.create({
      data: { userId: anchor.id, day: ago(2) },
    })
    const auditBefore = await prisma.adminAuditLog.count()

    const result = await cleanupRepository.runRetentionCleanup(prisma, { now })

    // Returned counts for the rows created above.
    expect(result.sessions).toBeGreaterThanOrEqual(2)
    expect(result.adminSessions).toBeGreaterThanOrEqual(1)
    expect(result.recoveryCodes).toBeGreaterThanOrEqual(1)
    expect(result.notifications).toBeGreaterThanOrEqual(3)
    expect(result.withdrawnDeletionRequests).toBeGreaterThanOrEqual(1)
    expect(result.expiredInvites).toBeGreaterThanOrEqual(1)
    expect(result.reportEvidence).toBeGreaterThanOrEqual(2)
    expect(result.reports).toBeGreaterThanOrEqual(1)
    expect(result.appeals).toBeGreaterThanOrEqual(1)
    expect(result.feedback).toBeGreaterThanOrEqual(1)
    expect(result.penalties).toBeGreaterThanOrEqual(2)
    expect(result.moderationEvents).toBeGreaterThanOrEqual(1)
    expect(result.metricMessages).toBeGreaterThanOrEqual(1)
    expect(result.metricWaitSamples).toBeGreaterThanOrEqual(1)
    expect(result.metricActivityDays).toBeGreaterThanOrEqual(1)

    // Sessions: old ones gone, recently ended, live and recent admin sessions stay.
    const remainingSessionIds = (
      await prisma.session.findMany({ where: { userId: anchor.id }, select: { id: true } })
    ).map((row) => row.id)
    for (const old of oldSessions) expect(remainingSessionIds).not.toContain(old.id)
    expect(remainingSessionIds).toContain(recentEndedSession.id)
    expect(remainingSessionIds).toContain(liveSession.id)
    expect(await prisma.adminSession.findUnique({ where: { id: adminOld.id } })).toBeNull()
    expect(await prisma.adminSession.findUnique({ where: { id: adminRecent.id } })).not.toBeNull()

    // Recovery codes.
    expect(await prisma.recoveryCode.findUnique({ where: { id: usedCodeOld.id } })).toBeNull()
    expect(
      await prisma.recoveryCode.findUnique({ where: { id: usedCodeRecent.id } }),
    ).not.toBeNull()
    expect(await prisma.recoveryCode.findUnique({ where: { id: unusedCode.id } })).not.toBeNull()

    // Notifications.
    for (const id of [notifExpired.id, notifReadOld.id, notifOldUnread.id]) {
      expect(await prisma.notification.findUnique({ where: { id } })).toBeNull()
    }
    for (const id of [notifReadRecent.id, notifFresh.id]) {
      expect(await prisma.notification.findUnique({ where: { id } })).not.toBeNull()
    }

    // Reports + evidence.
    expect(await prisma.report.findUnique({ where: { id: reportClosedLongAgo.id } })).toBeNull()
    expect(await prisma.evidence.count({ where: { reportId: reportClosedLongAgo.id } })).toBe(0)
    expect(await prisma.report.findUnique({ where: { id: reportClosedMid.id } })).not.toBeNull()
    expect(await prisma.evidence.count({ where: { reportId: reportClosedMid.id } })).toBe(0)
    expect(await prisma.evidence.count({ where: { reportId: reportClosedRecently.id } })).toBe(1)
    expect(await prisma.report.findUnique({ where: { id: reportOpenOld.id } })).not.toBeNull()
    expect(await prisma.evidence.count({ where: { reportId: reportOpenOld.id } })).toBe(1)

    // Appeals.
    expect(await prisma.appeal.findUnique({ where: { id: appealResolvedOld.id } })).toBeNull()
    expect(await prisma.appeal.findUnique({ where: { id: appealOpenOld.id } })).not.toBeNull()

    // Moderation events and penalties.
    expect(await prisma.moderationEvent.findUnique({ where: { id: oldEvent.id } })).toBeNull()
    expect(
      await prisma.moderationEvent.findUnique({ where: { id: permanentEvent.id } }),
    ).not.toBeNull()
    expect(await prisma.penalty.findUnique({ where: { id: permanentPenalty.id } })).not.toBeNull()
    expect(await prisma.penalty.findUnique({ where: { id: penaltyExpiredOld.id } })).toBeNull()
    expect(await prisma.penalty.findUnique({ where: { id: penaltyLiftedOld.id } })).toBeNull()
    expect(
      await prisma.penalty.findUnique({ where: { id: penaltyRecentlyExpired.id } }),
    ).not.toBeNull()
    // The event of the deleted penalty lost its link in the same sweep (still younger than 24 months).
    const orphanedEvent = await prisma.moderationEvent.findUniqueOrThrow({
      where: { id: penaltyLinkedEvent.id },
    })
    expect(orphanedEvent.penaltyId).toBeNull()

    // Feedback.
    expect(await prisma.feedback.findUnique({ where: { id: feedbackArchivedOld.id } })).toBeNull()
    expect(
      await prisma.feedback.findUnique({ where: { id: feedbackReviewedRecent.id } }),
    ).not.toBeNull()
    expect(await prisma.feedback.findUnique({ where: { id: feedbackNewOld.id } })).not.toBeNull()

    // Requests and invitations.
    expect(
      await prisma.accountDeletionRequest.findUnique({ where: { id: withdrawnOld.id } }),
    ).toBeNull()
    expect(
      await prisma.accountDeletionRequest.findUnique({ where: { id: pendingRequest.id } }),
    ).not.toBeNull()
    const expiredInviteAfter = await prisma.roomInvite.findUniqueOrThrow({
      where: { id: expiredInvite.id },
    })
    expect(expiredInviteAfter.status).toBe('EXPIRED')
    expect(expiredInviteAfter.resolvedAt).not.toBeNull()
    const liveInviteAfter = await prisma.roomInvite.findUniqueOrThrow({
      where: { id: liveInvite.id },
    })
    expect(liveInviteAfter.status).toBe('PENDING')

    // Raw metric rows.
    expect(await prisma.metricMessage.findUnique({ where: { id: metricOld.id } })).toBeNull()
    expect(await prisma.metricMessage.findUnique({ where: { id: metricRecent.id } })).not.toBeNull()
    expect(await prisma.matchWaitSample.findUnique({ where: { id: waitOld.id } })).toBeNull()
    expect(await prisma.matchWaitSample.findUnique({ where: { id: waitRecent.id } })).not.toBeNull()
    expect(
      await prisma.memberActivityDay.findUnique({
        where: { day_userId: { day: activityOld.day, userId: anchor.id } },
      }),
    ).toBeNull()
    expect(
      await prisma.memberActivityDay.findUnique({
        where: { day_userId: { day: activityRecent.day, userId: anchor.id } },
      }),
    ).not.toBeNull()

    // The append-only audit log is never pruned.
    expect(await prisma.adminAuditLog.count()).toBe(auditBefore)

    // Idempotent: a second sweep at the same instant removes nothing more.
    const second = await cleanupRepository.runRetentionCleanup(prisma, { now })
    expect(second.sessions).toBe(0)
    expect(second.adminSessions).toBe(0)
    expect(second.recoveryCodes).toBe(0)
    expect(second.notifications).toBe(0)
    expect(second.withdrawnDeletionRequests).toBe(0)
    expect(second.expiredInvites).toBe(0)
    expect(second.reportEvidence).toBe(0)
    expect(second.reports).toBe(0)
    expect(second.appeals).toBe(0)
    expect(second.feedback).toBe(0)
    expect(second.penalties).toBe(0)
    expect(second.moderationEvents).toBe(0)
    expect(second.metricMessages).toBe(0)
    expect(second.metricWaitSamples).toBe(0)
    expect(second.metricActivityDays).toBe(0)
    expect(second.metricActivityHours).toBe(0)

    // Repository refuses a deletion without a target and refuses the owner account.
    await expect(cleanupRepository.deleteMemberAccount(prisma, { now })).rejects.toThrow()
    await prisma.user.update({
      where: { id: anchor.id },
      data: { role: 'OWNER', ownerSlot: true },
    })
    try {
      await expect(
        cleanupRepository.deleteMemberAccount(prisma, { userId: anchor.id, now }),
      ).rejects.toThrow(/owner account is protected/i)
      expect(await prisma.user.findUnique({ where: { id: anchor.id } })).not.toBeNull()
    } finally {
      await prisma.user.update({
        where: { id: anchor.id },
        data: { role: 'MEMBER', ownerSlot: null },
      })
    }
  })

  it('deletes a user row directly when parents and cascades allow it, and reports a missing target as NOT_FOUND', async () => {
    const target = await createMember(`Solo ${unique()}`.slice(0, 20))
    const result = await cleanupRepository.deleteMemberAccount(prisma, {
      userId: target.id,
      now: new Date(),
    })
    expect(result.targetUserId).toBe(target.id)
    expect(await prisma.user.findUnique({ where: { id: target.id } })).toBeNull()
    await expect(
      cleanupRepository.deleteMemberAccount(prisma, { userId: target.id, now: new Date() }),
    ).rejects.toThrow(/not found/i)
  })
})
