/**
 * Phase 16 acceptance suite: private messages, notifications and friend rooms
 * (P16.01-P16.05).
 *
 * Runs against a throw-away PostgreSQL database (helpers/test-db.ts) and the
 * built `apps/api/dist/server.js` in a child process, so the real socket layer,
 * matchmaking lock and private-room host are exercised end to end:
 *
 *  - friends exchange DMs live, with idempotent retries, read cursors, typing
 *    indicators and scoped notifications; history stays readable after a
 *    removal or block while new sends stop, and a block never leaks to the
 *    person who was blocked;
 *  - non-friends and guests are refused on HTTP and on the socket;
 *  - Duo and Squad invitations form a private room at exactly 2 or 4
 *    consenting friends, with concurrent acceptance, decline, cancel, expiry
 *    and a refused completion when somebody is already in a room;
 *  - joining the public queue cancels open invitations;
 *  - reporting the other participant of a DM uses the shared report pipeline
 *    and only attaches that person's own messages as evidence.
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
  dmConversationEventSchema,
  dmConversationResponseSchema,
  dmConversationsResponseSchema,
  dmMessageEventSchema,
  dmMessagesResponseSchema,
  dmReadResultSchema,
  dmSendResultSchema,
  dmTypingAckSchema,
  friendActionResponseSchema,
  inviteResponseSchema,
  inviteUpdateEventSchema,
  matchFoundEventSchema,
  notificationActionText,
  notificationChangedEventSchema,
  notificationNewEventSchema,
  notificationReadResponseSchema,
  notificationsListResponseSchema,
  notificationsReadAllResponseSchema,
  notificationsUnreadResponseSchema,
  parseServerEnv,
  registerResponseSchema,
  reportReceiptSchema,
  sendFriendRequestResponseSchema,
  typingUpdateEventSchema,
  type DmConversationSummary,
  type DmMessage,
  type DmSendResult,
  type InviteResponse,
  type MatchFoundEvent,
  type NotificationView,
  type NotificationsListResponse,
  type RegisterResponse,
  type RoomInviteView,
  type SendFriendRequestResponse,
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

// ---------------------------------------------------------------------------
// Friends, DMs, sockets
// ---------------------------------------------------------------------------

/** Send a friend request from `a` to `b` and accept it from `b`. */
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

async function openDm(a: Member, b: Member): Promise<DmConversationSummary> {
  const result = await api('POST', '/api/conversations', {
    cookie: a.cookie,
    body: { memberRef: b.publicRef },
  })
  expect(result.status, result.text).toBe(200)
  return dmConversationResponseSchema.parse(result.body).conversation
}

async function inbox(member: Member) {
  const result = await api('GET', '/api/conversations', { cookie: member.cookie })
  expect(result.status, result.text).toBe(200)
  return dmConversationsResponseSchema.parse(result.body)
}

async function history(member: Member, conversationRef: string) {
  const result = await api('GET', `/api/conversations/${conversationRef}/messages`, {
    cookie: member.cookie,
  })
  expect(result.status, result.text).toBe(200)
  return dmMessagesResponseSchema.parse(result.body)
}

async function notifications(member: Member, query = '') {
  const result = await api('GET', `/api/notifications${query}`, { cookie: member.cookie })
  expect(result.status, result.text).toBe(200)
  return notificationsListResponseSchema.parse(result.body)
}

async function unreadOf(member: Member): Promise<number> {
  const result = await api('GET', '/api/notifications/unread', { cookie: member.cookie })
  expect(result.status, result.text).toBe(200)
  return notificationsUnreadResponseSchema.parse(result.body).unreadCount
}

async function createInvite(
  inviter: Member,
  body: Record<string, unknown>,
): Promise<ApiResult<InviteResponse>> {
  return api('POST', '/api/invites', { cookie: inviter.cookie, body })
}

async function inviteAccepted(
  inviter: Member,
  body: Record<string, unknown>,
): Promise<RoomInviteView> {
  const created = await createInvite(inviter, body)
  expect(created.status, created.text).toBe(200)
  return inviteResponseSchema.parse(created.body).invite
}

async function inviteAction(
  member: Member,
  ref: string,
  action: 'accept' | 'decline' | 'cancel',
): Promise<ApiResult<InviteResponse>> {
  if (action === 'cancel') return api('DELETE', `/api/invites/${ref}`, { cookie: member.cookie })
  return api('POST', `/api/invites/${ref}/${action}`, { cookie: member.cookie })
}

async function inviteState(member: Member, ref: string): Promise<RoomInviteView> {
  const result = await api('GET', `/api/invites/${ref}`, { cookie: member.cookie })
  expect(result.status, result.text).toBe(200)
  return inviteResponseSchema.parse(result.body).invite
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
      // The connect handler joins the member room before the first
      // `presence:site` push; once that arrives the socket is fully attached.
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

/** Emit an event without waiting for an acknowledgement (for refused packets). */
function fire(socket: Socket, event: string, payload: unknown): void {
  ;(socket as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit(event, payload)
}

interface Parse<T> {
  parse(value: unknown): T
}

interface Watch {
  socket: Socket
  events: Array<{ event: string; payload: unknown }>
}

const DM_EVENTS = [
  'dm:message',
  'dm:conversation',
  'notification:new',
  'notification:changed',
  'typing:update',
  'invite:update',
  'match:found',
] as const

function watch(socket: Socket): Watch {
  const w: Watch = { socket, events: [] }
  for (const name of DM_EVENTS) {
    socket.on(name, (payload: unknown) => {
      w.events.push({ event: name, payload })
    })
  }
  return w
}

function parsedEvents<T>(w: Watch, event: string, schema: Parse<T>): T[] {
  const out: T[] = []
  for (const entry of w.events) {
    if (entry.event !== event) continue
    try {
      out.push(schema.parse(entry.payload))
    } catch {
      // ignore payloads that do not match the event schema
    }
  }
  return out
}

async function waitForEvent<T>(
  w: Watch,
  event: string,
  schema: Parse<T>,
  predicate: (value: T) => boolean = () => true,
  timeoutMs = 8000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    for (const value of parsedEvents(w, event, schema)) {
      if (predicate(value)) return value
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${event}; saw [${w.events.map((entry) => entry.event).join(', ')}]`,
      )
    }
    await sleep(25)
  }
}

let requestCounter = 0
function nextRequestId(prefix: string): string {
  requestCounter += 1
  return `req-${prefix}-${String(requestCounter).padStart(6, '0')}`
}

let messageCounter = 0
function nextClientMessageId(prefix = 'dm'): string {
  messageCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${String(messageCounter).padStart(4, '0')}`
}

async function dmSend(
  socket: Socket,
  conversationRef: string,
  body: string,
  clientMessageId = nextClientMessageId(),
): Promise<Ack<DmSendResult>> {
  const ack = await emitAck<DmSendResult>(socket, 'dm:send', {
    requestId: nextRequestId('dmsend'),
    conversationRef,
    clientMessageId,
    body,
  })
  if (ack.ok) dmSendResultSchema.parse(ack.data)
  return ack
}

async function dmSendOk(
  socket: Socket,
  conversationRef: string,
  body: string,
): Promise<DmSendResult> {
  const ack = await dmSend(socket, conversationRef, body)
  expect(ack.ok, `dm:send refused: ${JSON.stringify(ack)}`).toBe(true)
  if (!ack.ok) throw new Error('expected an ok dm:send acknowledgement')
  return ack.data
}

async function dmRead(socket: Socket, conversationRef: string, lastReadMessageRef?: string) {
  const ack = await emitAck<{ conversationRef: string; readAt: string; unreadCount: number }>(
    socket,
    'dm:read',
    {
      requestId: nextRequestId('dmread'),
      conversationRef,
      ...(lastReadMessageRef ? { lastReadMessageRef } : {}),
    },
  )
  expect(ack.ok, `dm:read refused: ${JSON.stringify(ack)}`).toBe(true)
  if (!ack.ok) throw new Error('expected an ok dm:read acknowledgement')
  return dmReadResultSchema.parse(ack.data)
}

/** Text that passes the shared moderation classifier. */
const BENIGN_ONE = 'The soundtrack is so good.'
const BENIGN_TWO = 'Hello from the other room.'
const BENIGN_THREE = 'Just finished Haikyu, it was great.'

function memberRefs(found: MatchFoundEvent): string[] {
  return found.members.map((member) => member.publicRef).sort()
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
      PRESENCE_GRACE_SECONDS: '2',
      MATCH_TICK_MS: '150',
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
// P16.01 / P16.02: direct messages between accepted friends
// ---------------------------------------------------------------------------

describe('direct messages between accepted friends (P16.01, P16.02)', () => {
  it('delivers live to both participants only, retries idempotently, tracks read cursors and typing', async () => {
    const aarav = await createMember('Aarav')
    const tisha = await createMember('Tisha')
    const outsider = await createMember('Outsider')
    await befriend(aarav, tisha)

    const conversation = await openDm(aarav, tisha)
    const ref = conversation.ref
    expect(conversation.other.nickname).toBe('Tisha')
    expect(conversation.canSend).toBe(true)
    expect(conversation.unreadCount).toBe(0)
    // Opening twice reuses the same durable conversation.
    expect((await openDm(tisha, aarav)).ref).toBe(ref)

    const wa = watch(await connectSocket(aarav.cookie))
    const wt = watch(await connectSocket(tisha.cookie))
    const wo = watch(await connectSocket(outsider.cookie))

    // --- send + live delivery -------------------------------------------------
    const clientMessageId = nextClientMessageId('hello')
    const first = await dmSend(wa.socket, ref, BENIGN_ONE, clientMessageId)
    expect(first.ok, JSON.stringify(first)).toBe(true)
    if (!first.ok) return
    const sent = first.data
    expect(sent.conversationRef).toBe(ref)
    expect(sent.message.mine).toBe(true)
    expect(sent.message.kind).toBe('TEXT')
    expect(sent.message.body).toBe(BENIGN_ONE)
    expect(sent.message.senderRef).toBe(aarav.publicRef)
    expect(sent.message.clientMessageId).toBe(clientMessageId)

    const forTisha = await waitForEvent(
      wt,
      'dm:message',
      dmMessageEventSchema,
      (event) => event.message.ref === sent.message.ref,
    )
    expect(forTisha.conversationRef).toBe(ref)
    expect(forTisha.message.mine).toBe(false)
    expect(forTisha.message.senderRef).toBe(aarav.publicRef)
    expect(forTisha.message.body).toBe(BENIGN_ONE)

    // The sender's own other-device echo carries `mine: true`.
    const echo = await waitForEvent(
      wa,
      'dm:message',
      dmMessageEventSchema,
      (event) => event.message.ref === sent.message.ref,
    )
    expect(echo.message.mine).toBe(true)

    // Both inbox rows are refreshed; only Tisha has unread messages.
    const rowForTisha = await waitForEvent(
      wt,
      'dm:conversation',
      dmConversationEventSchema,
      (event) => event.conversation.ref === ref && event.conversation.unreadCount === 1,
    )
    expect(rowForTisha.conversation.lastMessage?.body).toBe(BENIGN_ONE)
    const rowForAarav = await waitForEvent(
      wa,
      'dm:conversation',
      dmConversationEventSchema,
      (event) => event.conversation.ref === ref && event.conversation.unreadCount === 0,
    )
    expect(rowForAarav.conversation.other.nickname).toBe('Tisha')

    // Tisha gets one scoped MESSAGE notification; no preview in the payload.
    const notice = await waitForEvent(
      wt,
      'notification:new',
      notificationNewEventSchema,
      (value) => value.type === 'MESSAGE' && value.data.conversationRef === ref,
    )
    expect(notice.actor?.publicRef).toBe(aarav.publicRef)
    expect(notice.actionText).toBe(notificationActionText(notice))
    expect(notice.target).toBe('CONVERSATION')
    expect(notice.data.messageRef).toBe(sent.message.ref)
    expect(notice.body).not.toContain(BENIGN_ONE)
    expect(JSON.stringify(notice)).not.toContain(BENIGN_ONE)

    // --- retry with the same clientMessageId is idempotent --------------------
    const retry = await dmSend(wa.socket, ref, BENIGN_ONE, clientMessageId)
    expect(retry.ok, JSON.stringify(retry)).toBe(true)
    if (retry.ok) expect(retry.data.message.ref).toBe(sent.message.ref)
    await sleep(300)
    expect(
      parsedEvents(wt, 'dm:message', dmMessageEventSchema).filter(
        (event) => event.message.ref === sent.message.ref,
      ),
    ).toHaveLength(1)
    expect(
      parsedEvents(wt, 'notification:new', notificationNewEventSchema).filter(
        (n) => n.type === 'MESSAGE',
      ),
    ).toHaveLength(1)

    // --- the outsider's socket never saw anything ------------------------------
    expect(wo.events).toHaveLength(0)
    // And the DB holds exactly one message row.
    expect(await prisma.message.count({ where: { conversation: { publicRef: ref } } })).toBe(1)

    // --- history + inbox are participant-scoped --------------------------------
    const tishaHistory = await history(tisha, ref)
    expect(tishaHistory.items).toHaveLength(1)
    expect(tishaHistory.items[0]?.mine).toBe(false)
    expect(tishaHistory.conversation.unreadCount).toBe(1)
    expect(tishaHistory.conversation.canSend).toBe(true)
    const aaravHistory = await history(aarav, ref)
    expect(aaravHistory.items[0]?.mine).toBe(true)
    expect((await inbox(tisha)).unreadTotal).toBe(1)
    expect((await inbox(aarav)).unreadTotal).toBe(0)

    // --- read cursor ------------------------------------------------------------
    const before = await unreadOf(tisha)
    expect(before).toBeGreaterThanOrEqual(1)
    const read = await dmRead(wt.socket, ref, sent.message.ref)
    expect(read.conversationRef).toBe(ref)
    expect(read.unreadCount).toBe(0)
    await waitForEvent(
      wt,
      'dm:conversation',
      dmConversationEventSchema,
      (event) => event.conversation.ref === ref && event.conversation.unreadCount === 0,
    )
    expect(await unreadOf(tisha)).toBe(before - 1)
    expect(
      (await notifications(tisha, '?tab=unread')).items.some((n) => n.type === 'MESSAGE'),
    ).toBe(false)
    expect((await history(tisha, ref)).conversation.unreadCount).toBe(0)

    // --- typing indicator reaches only the other participant -------------------
    const typingAck = await emitAck<{ conversationRef: string }>(wa.socket, 'dm:typing', {
      requestId: nextRequestId('dmtype'),
      conversationRef: ref,
      typing: true,
    })
    expect(typingAck.ok, JSON.stringify(typingAck)).toBe(true)
    if (typingAck.ok) expect(dmTypingAckSchema.parse(typingAck.data).conversationRef).toBe(ref)
    const typingOn = await waitForEvent(
      wt,
      'typing:update',
      typingUpdateEventSchema,
      (event) => event.conversationRef === ref && event.typers.length === 1,
    )
    expect(typingOn.typers).toEqual(['Aarav'])
    expect(typingOn.expiresAt).toBeGreaterThan(Date.now() - 1000)

    const stopAck = await emitAck<{ conversationRef: string }>(wa.socket, 'dm:typing', {
      requestId: nextRequestId('dmtype'),
      conversationRef: ref,
      typing: false,
    })
    expect(stopAck.ok, JSON.stringify(stopAck)).toBe(true)
    const typingOff = await waitForEvent(
      wt,
      'typing:update',
      typingUpdateEventSchema,
      (event) => event.conversationRef === ref && event.typers.length === 0,
    )
    expect(typingOff.typers).toEqual([])
    // The typer never receives their own indicator.
    expect(
      parsedEvents(wa, 'typing:update', typingUpdateEventSchema).filter(
        (event) => event.conversationRef === ref,
      ),
    ).toHaveLength(0)

    // A second message stores a new row and is also fanned out.
    const second = await dmSendOk(wa.socket, ref, BENIGN_TWO)
    expect(second.message.ref).not.toBe(sent.message.ref)
    const secondForTisha = await waitForEvent(
      wt,
      'dm:message',
      dmMessageEventSchema,
      (event) => event.message.ref === second.message.ref,
    )
    expect(secondForTisha.message.mine).toBe(false)
    const page = await history(tisha, ref)
    // History pages are newest-first; reversed they read top to bottom.
    expect(page.items.map((m: DmMessage) => m.body).reverse()).toEqual([BENIGN_ONE, BENIGN_TWO])
  })

  it('refuses non-friends and guests on HTTP and on the socket', async () => {
    const nina = await createMember('Nina')
    const tanya = await createMember('Tanya')
    const omar = await createMember('Omar')
    await befriend(nina, tanya)
    const conversation = await openDm(nina, tanya)
    const ref = conversation.ref

    // --- non-friend -------------------------------------------------------------
    const start = await api('POST', '/api/conversations', {
      cookie: omar.cookie,
      body: { memberRef: tanya.publicRef },
    })
    expect(start.status).toBe(403)
    expect(start.body.error.code).toBe('FORBIDDEN')
    expect(start.body.error.message).toBe('You can only message accepted friends.')
    // Reverse direction gives the same answer.
    const reverse = await openDm(tanya, nina)
    expect(reverse.ref).toBe(ref)

    // A non-participant cannot read, read-receipt or type into the conversation.
    const readHistory = await api('GET', `/api/conversations/${ref}/messages`, {
      cookie: omar.cookie,
    })
    expect(readHistory.status).toBe(404)
    const readCursor = await api('POST', `/api/conversations/${ref}/read`, {
      cookie: omar.cookie,
      body: {},
    })
    expect(readCursor.status).toBe(404)
    expect((await inbox(omar)).conversations).toHaveLength(0)

    const wo = watch(await connectSocket(omar.cookie))
    const refusedSend = await dmSend(wo.socket, ref, BENIGN_ONE)
    expect(refusedSend.ok).toBe(false)
    if (!refusedSend.ok) expect(refusedSend.error.code).toBe('CONVERSATION_UNAVAILABLE')
    const refusedType = await emitAck(wo.socket, 'dm:typing', {
      requestId: nextRequestId('dmtype'),
      conversationRef: ref,
      typing: true,
    })
    expect(refusedType.ok).toBe(false)
    if (!refusedType.ok) expect(refusedType.error.code).toBe('CONVERSATION_UNAVAILABLE')
    const refusedRead = await emitAck(wo.socket, 'dm:read', {
      requestId: nextRequestId('dmread'),
      conversationRef: ref,
    })
    expect(refusedRead.ok).toBe(false)
    if (!refusedRead.ok) expect(refusedRead.error.code).toBe('CONVERSATION_UNAVAILABLE')

    // Omar's inbox has nothing, and Tanya never got a typing indicator from him.
    expect(wo.events).toHaveLength(0)

    // Self-conversation is refused like a non-friend.
    const self = await api('POST', '/api/conversations', {
      cookie: nina.cookie,
      body: { memberRef: nina.publicRef },
    })
    expect(self.status).toBe(403)

    // --- guest -----------------------------------------------------------------
    const guestCreated = await api<{ guest: { nickname: string } }>('POST', '/api/auth/guest', {
      body: { nickname: 'Guesty' },
    })
    expect(guestCreated.status, guestCreated.text).toBe(200)
    const guestCookie = cookiePair(guestCreated.cookies, 'gc_guest') ?? ''
    expect(guestCookie).not.toBe('')

    for (const [method, path, body] of [
      ['GET', '/api/conversations', undefined],
      ['POST', '/api/conversations', { memberRef: tanya.publicRef }],
      ['GET', `/api/conversations/${ref}/messages`, undefined],
      ['POST', `/api/conversations/${ref}/read`, {}],
      ['GET', '/api/notifications', undefined],
      ['GET', '/api/notifications/unread', undefined],
      ['POST', '/api/notifications/read-all', {}],
      ['GET', '/api/invites', undefined],
      ['POST', '/api/invites', { inviteeRefs: [tanya.publicRef], roomType: 'duo' }],
    ] as Array<[string, string, unknown]>) {
      const attempt = await api(method, path, {
        cookie: guestCookie,
        ...(body !== undefined ? { body } : {}),
      })
      expect(attempt.status, `${method} ${path}: ${attempt.text}`).toBe(403)
      expect(attempt.body.error.code, `${method} ${path}`).toBe('SIGNUP_REQUIRED')
    }

    // A guest socket cannot send, read or type: the role gate rejects each
    // packet with SIGNUP_REQUIRED before any handler runs, so no ack and no
    // persistent row is ever produced.
    const guestSocket = await connectSocket(guestCookie)
    const denials: Array<{ error: { code: string; message: string } }> = []
    guestSocket.on('guard:denied', (denied: { error: { code: string; message: string } }) => {
      denials.push(denied)
    })
    fire(guestSocket, 'dm:send', {
      requestId: nextRequestId('dmsend'),
      conversationRef: ref,
      clientMessageId: nextClientMessageId('guest'),
      body: BENIGN_ONE,
    })
    fire(guestSocket, 'dm:typing', {
      requestId: nextRequestId('dmtype'),
      conversationRef: ref,
      typing: true,
    })
    fire(guestSocket, 'dm:read', { requestId: nextRequestId('dmread'), conversationRef: ref })
    const denialDeadline = Date.now() + 4000
    while (denials.length < 3 && Date.now() < denialDeadline) await sleep(25)
    expect(denials).toHaveLength(3)
    for (const denial of denials) {
      expect(denial.error.code).toBe('SIGNUP_REQUIRED')
      expect(denial.error.message).toBe('Create an account to use this feature.')
    }
    expect(await prisma.message.count({ where: { conversation: { publicRef: ref } } })).toBe(0)
    // The guest's attempts created no conversation: among these three members
    // there is only the one DIRECT conversation Nina opened with Tanya.
    expect(
      await prisma.conversation.count({
        where: {
          participants: { some: { userId: { in: [nina.userId, tanya.userId, omar.userId] } } },
        },
      }),
    ).toBe(1)
  })

  it('blocking keeps history readable, stops sends, cancels open invites without revealing the block, and re-friending resumes the same chat', async () => {
    const aarav = await createMember('AaravB')
    const tisha = await createMember('TishaB')
    await befriend(aarav, tisha)
    const conversation = await openDm(aarav, tisha)
    const ref = conversation.ref

    const wa = watch(await connectSocket(aarav.cookie))
    const wt = watch(await connectSocket(tisha.cookie))
    const sent = await dmSendOk(wa.socket, ref, BENIGN_ONE)
    await waitForEvent(
      wt,
      'dm:message',
      dmMessageEventSchema,
      (e) => e.message.ref === sent.message.ref,
    )
    await dmRead(wt.socket, ref, sent.message.ref)

    // An open invitation from Aarav to Tisha, which the block must cancel.
    const invite = await inviteAccepted(aarav, {
      inviteeRefs: [tisha.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
      conversationRef: ref,
    })
    expect(invite.status).toBe('PENDING')
    await waitForEvent(wt, 'invite:update', inviteUpdateEventSchema, (e) => e.ref === invite.ref)

    // --- block -----------------------------------------------------------------
    const blocked = await api('POST', '/api/blocks', {
      cookie: aarav.cookie,
      body: { ref: tisha.publicRef },
    })
    expect(blocked.status, blocked.text).toBe(200)
    expect(friendActionResponseSchema.parse(blocked.body).action).toBe('BLOCKED')

    // Tisha's invite flips to CANCELLED live and she can no longer respond.
    const cancelled = await waitForEvent(
      wt,
      'invite:update',
      inviteUpdateEventSchema,
      (e) => e.ref === invite.ref && e.status === 'CANCELLED',
    )
    expect(cancelled.canRespond).toBe(false)
    expect(cancelled.canCancel).toBe(false)
    expect(cancelled.roomId).toBeNull()

    // Both inbox rows flip to read-only; Tisha's copy never mentions a block.
    const theirs = await waitForEvent(
      wt,
      'dm:conversation',
      dmConversationEventSchema,
      (e) => e.conversation.ref === ref && e.conversation.canSend === false,
    )
    expect(JSON.stringify(theirs.conversation).toLowerCase()).not.toContain('block')
    await waitForEvent(
      wa,
      'dm:conversation',
      dmConversationEventSchema,
      (e) => e.conversation.ref === ref && e.conversation.canSend === false,
    )

    // History stays readable for both, marked read-only.
    const herHistory = await history(tisha, ref)
    expect(herHistory.items).toHaveLength(1)
    expect(herHistory.conversation.canSend).toBe(false)
    const hisHistory = await history(aarav, ref)
    expect(hisHistory.items).toHaveLength(1)
    expect(hisHistory.conversation.canSend).toBe(false)

    // Neither can send; the refusal is the same neutral code for both.
    const herSend = await dmSend(wt.socket, ref, BENIGN_TWO)
    expect(herSend.ok).toBe(false)
    if (!herSend.ok) expect(herSend.error.code).toBe('CONVERSATION_UNAVAILABLE')
    const hisSend = await dmSend(wa.socket, ref, BENIGN_TWO)
    expect(hisSend.ok).toBe(false)
    if (!hisSend.ok) expect(hisSend.error.code).toBe('CONVERSATION_UNAVAILABLE')
    const herTyping = await emitAck(wt.socket, 'dm:typing', {
      requestId: nextRequestId('dmtype'),
      conversationRef: ref,
      typing: true,
    })
    expect(herTyping.ok).toBe(false)

    // Re-opening from either side is refused like a non-friend (no block leak).
    const reopen = await api('POST', '/api/conversations', {
      cookie: tisha.cookie,
      body: { memberRef: aarav.publicRef },
    })
    expect(reopen.status).toBe(403)
    expect(reopen.body.error.message).toBe('You can only message accepted friends.')
    const reopenHis = await api('POST', '/api/conversations', {
      cookie: aarav.cookie,
      body: { memberRef: tisha.publicRef },
    })
    expect(reopenHis.status).toBe(403)
    expect(reopenHis.body.error.message).toBe('You can only message accepted friends.')

    // The invite is closed for good: accepting now changes nothing.
    const lateAccept = await inviteAction(tisha, invite.ref, 'accept')
    expect(lateAccept.status, lateAccept.text).toBe(200)
    expect(inviteResponseSchema.parse(lateAccept.body).invite.status).toBe('CANCELLED')
    expect(inviteResponseSchema.parse(lateAccept.body).invite.roomId).toBeNull()

    // --- unblock + re-friend ----------------------------------------------------
    const unblocked = await api('DELETE', `/api/blocks/${tisha.publicRef}`, {
      cookie: aarav.cookie,
    })
    expect(unblocked.status, unblocked.text).toBe(200)
    expect(friendActionResponseSchema.parse(unblocked.body).action).toBe('UNBLOCKED')
    // Blocking removed the friendship, so unblocking alone does not re-open sending.
    expect((await history(tisha, ref)).conversation.canSend).toBe(false)

    await befriend(aarav, tisha)
    expect((await history(tisha, ref)).conversation.canSend).toBe(true)
    // Same durable conversation, same history.
    const reopened = await openDm(tisha, aarav)
    expect(reopened.ref).toBe(ref)
    const resumed = await dmSendOk(wt.socket, ref, BENIGN_THREE)
    expect(resumed.conversationRef).toBe(ref)
    const forAarav = await waitForEvent(
      wa,
      'dm:message',
      dmMessageEventSchema,
      (e) => e.message.ref === resumed.message.ref,
    )
    expect(forAarav.message.mine).toBe(false)
    expect((await history(aarav, ref)).items.map((m: DmMessage) => m.body).reverse()).toEqual([
      BENIGN_ONE,
      BENIGN_THREE,
    ])
  })

  it('removing a friend keeps history, stops new sends and cancels their pending invitation', async () => {
    const aarav = await createMember('AaravR')
    const tisha = await createMember('TishaR')
    await befriend(aarav, tisha)
    const conversation = await openDm(aarav, tisha)
    const ref = conversation.ref
    const wa = watch(await connectSocket(aarav.cookie))
    const sent = await dmSendOk(wa.socket, ref, BENIGN_TWO)

    const invite = await inviteAccepted(aarav, {
      inviteeRefs: [tisha.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
    })

    const removed = await api('DELETE', `/api/friends/${tisha.publicRef}`, { cookie: aarav.cookie })
    expect(removed.status, removed.text).toBe(200)
    expect(friendActionResponseSchema.parse(removed.body).action).toBe('REMOVED')

    const after = await inviteState(tisha, invite.ref)
    expect(after.status).toBe('CANCELLED')
    expect(after.roomId).toBeNull()

    const readable = await history(tisha, ref)
    expect(readable.items.map((m: DmMessage) => m.ref)).toEqual([sent.message.ref])
    expect(readable.conversation.canSend).toBe(false)

    const refused = await dmSend(wa.socket, ref, BENIGN_THREE)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error.code).toBe('CONVERSATION_UNAVAILABLE')
    expect((await history(aarav, ref)).conversation.canSend).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// P16.03: scoped notifications
// ---------------------------------------------------------------------------

describe('notifications (P16.03)', () => {
  it('delivers friend decisions and offline message catch-up, dedupes per conversation, and supports read, read-all and dismiss', async () => {
    const aarav = await createMember('AaravN')
    const tisha = await createMember('TishaN')
    const wt = watch(await connectSocket(tisha.cookie))

    // --- friend request → live notification for the receiver only --------------
    const sent = await api<SendFriendRequestResponse>('POST', '/api/friends/requests', {
      cookie: aarav.cookie,
      body: { handle: tisha.handle },
    })
    expect(sent.status, sent.text).toBe(200)
    const request = sendFriendRequestResponseSchema.parse(sent.body)
    expect(request.outcome).toBe('PENDING')
    const incoming = request.overview.outgoing.find((row) => row.publicRef === tisha.publicRef)
    expect(incoming).toBeTruthy()

    const requestNotice: NotificationView = await waitForEvent(
      wt,
      'notification:new',
      notificationNewEventSchema,
      (n) => n.type === 'FRIEND_REQUEST',
    )
    expect(requestNotice.actor?.publicRef).toBe(aarav.publicRef)
    expect(requestNotice.actionText).toBe('sent you a friend request')
    expect(requestNotice.target).toBe('FRIEND_REQUEST')
    expect(requestNotice.data.requestId).toBe(incoming!.requestId)
    expect(requestNotice.readAt).toBeNull()
    const countAfterRequest = await waitForEvent(
      wt,
      'notification:changed',
      notificationChangedEventSchema,
      (c) => c.unreadCount >= 1,
    )
    expect(await unreadOf(tisha)).toBe(countAfterRequest.unreadCount)

    // The sender got no notification for their own request.
    const aaravList = await notifications(aarav)
    expect(aaravList.items.filter((n) => n.type === 'FRIEND_REQUEST')).toHaveLength(0)

    // --- reading one notification lowers the count and pushes the change -------
    const readOne = await api(`POST`, `/api/notifications/${requestNotice.ref}/read`, {
      cookie: tisha.cookie,
      body: {},
    })
    expect(readOne.status, readOne.text).toBe(200)
    const readResult = notificationReadResponseSchema.parse(readOne.body)
    expect(readResult.notification.readAt).not.toBeNull()
    expect(readResult.unreadCount).toBe(countAfterRequest.unreadCount - 1)
    await waitForEvent(
      wt,
      'notification:changed',
      notificationChangedEventSchema,
      (c) => c.unreadCount === readResult.unreadCount,
    )
    // Re-reading the same notification is idempotent.
    const readAgain = await api('POST', `/api/notifications/${requestNotice.ref}/read`, {
      cookie: tisha.cookie,
      body: {},
    })
    expect(notificationReadResponseSchema.parse(readAgain.body).unreadCount).toBe(
      readResult.unreadCount,
    )
    // Someone else's notification cannot be read or dismissed by Tisha.
    const readForeign = await api('POST', `/api/notifications/${requestNotice.ref}/read`, {
      cookie: aarav.cookie,
      body: {},
    })
    expect(readForeign.status).toBe(404)

    // --- accepting the request notifies the requester live ---------------------
    const wa = watch(await connectSocket(aarav.cookie))
    const accepted = await api('POST', `/api/friends/requests/${incoming!.requestId}/accept`, {
      cookie: tisha.cookie,
    })
    expect(accepted.status, accepted.text).toBe(200)
    const acceptedNotice = await waitForEvent(
      wa,
      'notification:new',
      notificationNewEventSchema,
      (n) => n.type === 'FRIEND_ACCEPTED',
    )
    expect(acceptedNotice.actionText).toBe('accepted your request')
    expect(acceptedNotice.actor?.publicRef).toBe(tisha.publicRef)
    expect(acceptedNotice.target).toBe('FRIEND_ACCEPTED')

    // --- offline catch-up: two messages while Tisha is disconnected ------------
    wt.socket.close()
    const conversation = await openDm(aarav, tisha)
    const ref = conversation.ref
    const unreadBefore = await unreadOf(tisha)
    const firstMsg = await dmSendOk(wa.socket, ref, BENIGN_ONE)
    const secondMsg = await dmSendOk(wa.socket, ref, BENIGN_TWO)

    const offlineInbox = await inbox(tisha)
    expect(offlineInbox.unreadTotal).toBe(2)
    expect(offlineInbox.conversations[0]?.ref).toBe(ref)
    expect(offlineInbox.conversations[0]?.unreadCount).toBe(2)
    expect(offlineInbox.conversations[0]?.lastMessage?.body).toBe(BENIGN_TWO)

    const unreadList: NotificationsListResponse = await notifications(tisha, '?tab=unread')
    const messageNotices = unreadList.items.filter((n) => n.type === 'MESSAGE')
    // One unread "sent you a message" notice per conversation, pointing at the newest message.
    expect(messageNotices).toHaveLength(1)
    expect(messageNotices[0]?.data.conversationRef).toBe(ref)
    // The single unread notice keeps pointing at the first unread message of
    // the conversation; later messages add none until the chat is read.
    expect(messageNotices[0]?.data.messageRef).toBe(firstMsg.message.ref)
    expect(messageNotices[0]?.data.messageRef).not.toBe(secondMsg.message.ref)
    expect(JSON.stringify(messageNotices[0])).not.toContain(BENIGN_ONE)
    expect(JSON.stringify(messageNotices[0])).not.toContain(BENIGN_TWO)
    expect(unreadList.unreadCount).toBe(unreadBefore + 1)

    // Accepting the request settled and dismissed the actionable friend-request
    // notice; the all-activity list now holds only the message notice, newest first.
    const all = await notifications(tisha)
    expect(all.items.some((n) => n.ref === requestNotice.ref)).toBe(false)
    expect(all.items[0]?.type).toBe('MESSAGE')
    expect(all.items.map((n) => n.type)).not.toContain('FRIEND_REQUEST')
    expect(all.unreadCount).toBe(unreadBefore + 1)

    // --- reading the conversation dismisses its message notice -----------------
    const reconnect = watch(await connectSocket(tisha.cookie))
    const read = await dmRead(reconnect.socket, ref, secondMsg.message.ref)
    expect(read.unreadCount).toBe(0)
    await waitForEvent(
      reconnect,
      'notification:changed',
      notificationChangedEventSchema,
      (c) => c.unreadCount === unreadBefore,
    )
    expect(
      (await notifications(tisha, '?tab=unread')).items.some((n) => n.type === 'MESSAGE'),
    ).toBe(false)
    expect(await unreadOf(tisha)).toBe(unreadBefore)

    // --- a new message raises fresh notice; dismiss removes it without reading -
    const third = await dmSendOk(wa.socket, ref, BENIGN_THREE)
    const fresh = await waitForEvent(
      reconnect,
      'notification:new',
      notificationNewEventSchema,
      (n) => n.type === 'MESSAGE' && n.data.messageRef === third.message.ref,
    )
    expect(await unreadOf(tisha)).toBe(unreadBefore + 1)
    const foreignDismiss = await api('DELETE', `/api/notifications/${fresh.ref}`, {
      cookie: aarav.cookie,
    })
    expect(foreignDismiss.status).toBe(404)
    const dismissed = await api('DELETE', `/api/notifications/${fresh.ref}`, {
      cookie: tisha.cookie,
    })
    expect(dismissed.status).toBe(204)
    expect((await notifications(tisha)).items.some((n) => n.ref === fresh.ref)).toBe(false)
    expect(await unreadOf(tisha)).toBe(unreadBefore)
    const dismissAgain = await api('DELETE', `/api/notifications/${fresh.ref}`, {
      cookie: tisha.cookie,
    })
    expect(dismissAgain.status).toBe(404)

    // --- mark all read ----------------------------------------------------------
    // Raise two unread notices for Tisha: another message + (from the earlier flow) none else.
    const fourth = await dmSendOk(wa.socket, ref, BENIGN_ONE)
    await waitForEvent(
      reconnect,
      'notification:new',
      notificationNewEventSchema,
      (n) => n.type === 'MESSAGE' && n.data.messageRef === fourth.message.ref,
    )
    expect(await unreadOf(tisha)).toBe(unreadBefore + 1)
    const readAll = await api('POST', '/api/notifications/read-all', {
      cookie: tisha.cookie,
      body: {},
    })
    expect(readAll.status, readAll.text).toBe(200)
    expect(notificationsReadAllResponseSchema.parse(readAll.body).unreadCount).toBe(0)
    expect(await unreadOf(tisha)).toBe(0)
    expect((await notifications(tisha, '?tab=unread')).items).toHaveLength(0)
    await waitForEvent(
      reconnect,
      'notification:changed',
      notificationChangedEventSchema,
      (c) => c.unreadCount === 0,
    )
    // Marking notifications read does not touch the conversation's own unread
    // counter: the two messages sent after Tisha's last read still count there.
    expect((await inbox(tisha)).unreadTotal).toBe(2)
    // Aarav's own list only contains notices addressed to him.
    const his = await notifications(aarav)
    expect(his.items.every((n) => n.type !== 'MESSAGE' || n.data.conversationRef === ref)).toBe(
      true,
    )
    expect(his.items.filter((n) => n.type === 'MESSAGE')).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// P16.04 / P16.05: friend-room invitations
// ---------------------------------------------------------------------------

describe('friend-room invitations (P16.04, P16.05)', () => {
  it('Duo: only accepted friends can be invited, one open invite per inviter, and accepting forms a room of exactly two', async () => {
    const inviter = await createMember('InviterD')
    const friend = await createMember('FriendD')
    const stranger = await createMember('StrangerD')
    const extra = await createMember('ExtraD')
    await befriend(inviter, friend)
    const conversation = await openDm(inviter, friend)

    const wInviter = watch(await connectSocket(inviter.cookie))
    const wFriend = watch(await connectSocket(friend.cookie))
    const wStranger = watch(await connectSocket(stranger.cookie))

    // --- validation and eligibility ---------------------------------------------
    const notFriend = await createInvite(inviter, {
      inviteeRefs: [stranger.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
    })
    expect(notFriend.status).toBe(404)
    expect(notFriend.body.error.message).toBe('You can only invite accepted friends.')
    const wrongSeats = await createInvite(inviter, {
      inviteeRefs: [friend.publicRef, stranger.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
    })
    expect(wrongSeats.status).toBe(400)
    expect(wrongSeats.body.error.code).toBe('VALIDATION_ERROR')
    const squadShort = await createInvite(inviter, {
      inviteeRefs: [friend.publicRef],
      roomType: 'squad',
      intent: 'ROOM',
    })
    expect(squadShort.status).toBe(400)
    const self = await createInvite(inviter, {
      inviteeRefs: [inviter.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
    })
    expect(self.status).toBe(400)
    const badGame = await createInvite(inviter, {
      inviteeRefs: [friend.publicRef],
      roomType: 'duo',
      intent: 'GAME',
    })
    expect(badGame.status).toBe(400)
    const chessSquad = await createInvite(inviter, {
      inviteeRefs: [friend.publicRef, stranger.publicRef, extra.publicRef],
      roomType: 'squad',
      intent: 'GAME',
      gameType: 'CHESS',
    })
    expect(chessSquad.status).toBe(400)

    // --- create ------------------------------------------------------------------
    const invite = await inviteAccepted(inviter, {
      inviteeRefs: [friend.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
      conversationRef: conversation.ref,
    })
    expect(invite.status).toBe('PENDING')
    expect(invite.myRole).toBe('inviter')
    expect(invite.waitingCount).toBe(1)
    expect(invite.canRespond).toBe(false)
    expect(invite.canCancel).toBe(true)
    expect(invite.roomId).toBeNull()
    expect(invite.conversationRef).toBe(conversation.ref)
    expect(invite.seats).toHaveLength(1)
    expect(invite.seats[0]?.member.publicRef).toBe(friend.publicRef)
    expect(invite.seats[0]?.status).toBe('PENDING')
    const ttlMs = Date.parse(invite.expiresAt) - Date.parse(invite.createdAt)
    expect(ttlMs).toBe(60_000)

    // The invitee's live views: invite:update + ROOM_INVITE notification.
    const friendView = await waitForEvent(
      wFriend,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === invite.ref,
    )
    expect(friendView.myRole).toBe('invitee')
    expect(friendView.canRespond).toBe(true)
    expect(friendView.canCancel).toBe(false)
    expect(friendView.mySeatStatus).toBe('PENDING')
    const notice = await waitForEvent(
      wFriend,
      'notification:new',
      notificationNewEventSchema,
      (n) => n.type === 'ROOM_INVITE' && n.data.inviteRef === invite.ref,
    )
    expect(notice.actionText).toBe('invited you to a Duo room')
    expect(notice.target).toBe('INVITE')
    expect(notice.data.roomType).toBe('duo')
    expect(notice.actor?.publicRef).toBe(inviter.publicRef)
    expect(notice.expiresAt).not.toBeNull()

    // Notifications dedupe: the same invitation never raises a second notice.
    expect(
      parsedEvents(wFriend, 'notification:new', notificationNewEventSchema).filter(
        (n) => n.data.inviteRef === invite.ref,
      ),
    ).toHaveLength(1)

    // One open invitation per inviter: a second one conflicts.
    const duplicate = await createInvite(inviter, {
      inviteeRefs: [friend.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.error.code).toBe('CONFLICT')
    expect(duplicate.body.error.message).toBe('You already have an open room invitation.')
    // An invite addressed to the inviter is invisible to a stranger.
    const peek = await api('GET', `/api/invites/${invite.ref}`, {
      cookie: stranger.cookie,
    })
    expect(peek.status).toBe(404)
    const foreignAccept = await inviteAction(stranger, invite.ref, 'accept')
    expect(foreignAccept.status).toBe(404)
    const foreignCancel = await inviteAction(friend, invite.ref, 'cancel')
    expect(foreignCancel.status).toBe(404)

    // The invitee sees it in their inbox of open invitations.
    const listed = await api('GET', '/api/invites', { cookie: friend.cookie })
    expect(listed.status, listed.text).toBe(200)
    expect(JSON.stringify(listed.body)).toContain(invite.ref)

    // --- accept: the room forms at exactly two consenting members ---------------
    const accepted = await inviteAction(friend, invite.ref, 'accept')
    expect(accepted.status, accepted.text).toBe(200)
    const completed = inviteResponseSchema.parse(accepted.body).invite
    expect(completed.status).toBe('COMPLETED')
    expect(completed.roomId).toBeTruthy()
    expect(completed.waitingCount).toBe(0)
    expect(completed.canRespond).toBe(false)
    expect(completed.canCancel).toBe(false)
    expect(completed.mySeatStatus).toBe('ACCEPTED')
    expect(completed.seats[0]?.status).toBe('ACCEPTED')

    const roomId = completed.roomId!
    const found = await waitForEvent(
      wFriend,
      'match:found',
      matchFoundEventSchema,
      (e) => e.roomId === roomId,
    )
    expect(found.roomType).toBe('duo')
    expect(memberRefs(found)).toEqual([inviter.publicRef, friend.publicRef].sort())
    expect(found.self.publicRef).toBe(friend.publicRef)
    const foundInviter = await waitForEvent(
      wInviter,
      'match:found',
      matchFoundEventSchema,
      (e) => e.roomId === roomId,
    )
    expect(foundInviter.self.publicRef).toBe(inviter.publicRef)
    expect(memberRefs(foundInviter)).toEqual(memberRefs(found))

    // The inviter's live view flips to COMPLETED with the same room.
    const inviterDone = await waitForEvent(
      wInviter,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === invite.ref && v.status === 'COMPLETED',
    )
    expect(inviterDone.roomId).toBe(roomId)
    expect(inviterDone.waitingCount).toBe(0)

    // The inviter gets the decision notice; the invitee does not get their own.
    const inviterNotice = await waitForEvent(
      wInviter,
      'notification:new',
      notificationNewEventSchema,
      (n) => n.data.inviteRef === invite.ref && n.data.inviteStatus === 'ACCEPTED',
    )
    expect(inviterNotice.type).toBe('ROOM_INVITE')
    expect(inviterNotice.actionText).toBe('accepted your Duo room invitation')
    expect(inviterNotice.actor?.publicRef).toBe(friend.publicRef)
    await sleep(250)
    expect(
      parsedEvents(wFriend, 'notification:new', notificationNewEventSchema).filter(
        (n) => n.data.inviteRef === invite.ref,
      ),
    ).toHaveLength(1)

    // A fourth person can never take a seat, and the invite is frozen.
    const lateAccept = await inviteAction(friend, invite.ref, 'accept')
    expect(lateAccept.status, lateAccept.text).toBe(200)
    expect(inviteResponseSchema.parse(lateAccept.body).invite.roomId).toBe(roomId)
    const lateCancel = await inviteAction(inviter, invite.ref, 'cancel')
    expect(lateCancel.status, lateCancel.text).toBe(200)
    expect(inviteResponseSchema.parse(lateCancel.body).invite.status).toBe('COMPLETED')
    expect(parsedEvents(wStranger, 'match:found', matchFoundEventSchema)).toHaveLength(0)
    expect(wStranger.events).toHaveLength(0)
    // Exactly one room exists in live state for this private set: no public room,
    // no extra participant.
    await sleep(200)
    expect(
      parsedEvents(wInviter, 'match:found', matchFoundEventSchema).filter(
        (e) => e.roomId === roomId,
      ),
    ).toHaveLength(1)

    // The conversation is untouched by the invitation.
    const after = await history(friend, conversation.ref)
    expect(after.conversation.canSend).toBe(true)

    // --- while those two are in a private room, a second invite cannot form ----
    const rematch = await inviteAccepted(inviter, {
      inviteeRefs: [friend.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
    })
    const rematchAccept = await inviteAction(friend, rematch.ref, 'accept')
    expect(rematchAccept.status, rematchAccept.text).toBe(200)
    const refused = inviteResponseSchema.parse(rematchAccept.body).invite
    expect(refused.status).toBe('CANCELLED')
    expect(refused.roomId).toBeNull()
    const failure = await waitForEvent(
      wInviter,
      'notification:new',
      notificationNewEventSchema,
      (n) => n.type === 'SYSTEM' && n.data.inviteRef === rematch.ref,
    )
    expect(failure.title).toBe('Your Duo room invitation could not be started')
    expect(failure.body).toContain('Send a new invitation to try again.')
  })

  it('Game intent (Phase 17 path): a Chess Duo invite uses the same private room and keeps the chat after expiry', async () => {
    const inviter = await createMember('InviterG')
    const friend = await createMember('FriendG')
    await befriend(inviter, friend)
    const conversation = await openDm(inviter, friend)
    const wInviter = watch(await connectSocket(inviter.cookie))
    const wFriend = watch(await connectSocket(friend.cookie))

    const invite = await inviteAccepted(inviter, {
      inviteeRefs: [friend.publicRef],
      roomType: 'duo',
      intent: 'GAME',
      gameType: 'CHESS',
      conversationRef: conversation.ref,
    })
    expect(invite.intent).toBe('GAME')
    expect(invite.gameType).toBe('CHESS')
    expect(invite.conversationRef).toBe(conversation.ref)

    const notice = await waitForEvent(
      wFriend,
      'notification:new',
      notificationNewEventSchema,
      (n) => n.type === 'GAME_INVITE' && n.data.inviteRef === invite.ref,
    )
    expect(notice.actionText).toBe('invited you to play Chess')
    expect(notice.data.gameType).toBe('CHESS')
    expect(notice.data.roomType).toBe('duo')

    const accepted = await inviteAction(friend, invite.ref, 'accept')
    expect(accepted.status, accepted.text).toBe(200)
    const completed = inviteResponseSchema.parse(accepted.body).invite
    expect(completed.status).toBe('COMPLETED')
    expect(completed.roomId).toBeTruthy()
    const found = await waitForEvent(
      wFriend,
      'match:found',
      matchFoundEventSchema,
      (e) => e.roomId === completed.roomId,
    )
    expect(memberRefs(found)).toEqual([inviter.publicRef, friend.publicRef].sort())
    const acceptedNotice = await waitForEvent(
      wInviter,
      'notification:new',
      notificationNewEventSchema,
      (n) => n.type === 'GAME_INVITE' && n.data.inviteStatus === 'ACCEPTED',
    )
    expect(acceptedNotice.actionText).toBe('accepted your Chess invitation')

    // --- expiry path on another pair: the conversation is preserved -------------
    const inviter2 = await createMember('InviterG2')
    const friend2 = await createMember('FriendG2')
    await befriend(inviter2, friend2)
    const chat = await openDm(inviter2, friend2)
    const wFriend2 = watch(await connectSocket(friend2.cookie))
    const sent = await dmSendOk(wFriend2.socket, chat.ref, BENIGN_TWO)

    const expiring = await inviteAccepted(inviter2, {
      inviteeRefs: [friend2.publicRef],
      roomType: 'duo',
      intent: 'GAME',
      gameType: 'LUDO',
      conversationRef: chat.ref,
    })
    // Move the deadline into the past (the TTL itself is 60 s).
    await prisma.roomInvite.update({
      where: { publicRef: expiring.ref },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    const late = await inviteAction(friend2, expiring.ref, 'accept')
    expect(late.status, late.text).toBe(200)
    const expired = inviteResponseSchema.parse(late.body).invite
    expect(expired.status).toBe('EXPIRED')
    expect(expired.roomId).toBeNull()
    expect(expired.canRespond).toBe(false)
    expect(expired.canCancel).toBe(false)
    const expiryView = await waitForEvent(
      wFriend2,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === expiring.ref && v.status === 'EXPIRED',
    )
    expect(expiryView.roomId).toBeNull()

    // The chat is exactly where it was: same conversation, same history, still writable.
    const after = await history(inviter2, chat.ref)
    expect(after.conversation.ref).toBe(chat.ref)
    expect(after.conversation.canSend).toBe(true)
    expect(after.items.map((m: DmMessage) => m.ref)).toEqual([sent.message.ref])
    const resumed = await dmSendOk(wFriend2.socket, chat.ref, BENIGN_THREE)
    expect(resumed.message.body).toBe(BENIGN_THREE)
    // And the inviter can send a fresh invitation afterwards.
    const fresh = await inviteAccepted(inviter2, {
      inviteeRefs: [friend2.publicRef],
      roomType: 'duo',
      intent: 'GAME',
      gameType: 'LUDO',
    })
    expect(fresh.ref).not.toBe(expiring.ref)
    expect(fresh.status).toBe('PENDING')
  })

  it('Squad: four consenting friends form the room; concurrent acceptance completes it once; decline closes the whole invite', async () => {
    const inviter = await createMember('InviterS')
    const f1 = await createMember('SquadOne')
    const f2 = await createMember('SquadTwo')
    const f3 = await createMember('SquadThree')
    const extra = await createMember('SquadExtra')
    for (const f of [f1, f2, f3]) await befriend(inviter, f)
    const conversation = await openDm(inviter, f1)

    const wInviter = watch(await connectSocket(inviter.cookie))
    const w1 = watch(await connectSocket(f1.cookie))
    const w2 = watch(await connectSocket(f2.cookie))
    const w3 = watch(await connectSocket(f3.cookie))

    const invite = await inviteAccepted(inviter, {
      inviteeRefs: [f1.publicRef, f2.publicRef, f3.publicRef],
      roomType: 'squad',
      intent: 'ROOM',
      conversationRef: conversation.ref,
    })
    expect(invite.status).toBe('PENDING')
    expect(invite.seats).toHaveLength(3)
    expect(invite.waitingCount).toBe(3)
    expect(invite.seats.every((seat) => seat.status === 'PENDING' && seat.mine === false)).toBe(
      true,
    )

    // Every invitee is notified; the last of those who is not in this describe is not.
    for (const w of [w1, w2, w3]) {
      const view = await waitForEvent(
        w,
        'invite:update',
        inviteUpdateEventSchema,
        (v) => v.ref === invite.ref,
      )
      expect(view.roomType).toBe('squad')
      expect(view.seats).toHaveLength(3)
      expect(view.seats.filter((seat) => seat.mine)).toHaveLength(1)
      expect(view.canRespond).toBe(true)
      const n = await waitForEvent(
        w,
        'notification:new',
        notificationNewEventSchema,
        (value) => value.type === 'ROOM_INVITE' && value.data.inviteRef === invite.ref,
      )
      expect(n.actionText).toBe('invited you to a Squad room')
    }

    // The inviter cannot respond for a seat and cannot cancel somebody else's invite.
    const inviterRespond = await inviteAction(inviter, invite.ref, 'accept')
    expect(inviterRespond.status).toBe(404)
    const extraJoin = await inviteAction(extra, invite.ref, 'accept')
    expect(extraJoin.status).toBe(404)
    // A second Squad invite by the same inviter is refused while this one is open.
    const second = await createInvite(inviter, {
      inviteeRefs: [f1.publicRef, f2.publicRef, f3.publicRef],
      roomType: 'squad',
      intent: 'ROOM',
    })
    expect(second.status).toBe(409)

    // --- f1 accepts: three of four in, nobody gets a room yet -------------------
    const first = await inviteAction(f1, invite.ref, 'accept')
    expect(first.status, first.text).toBe(200)
    const afterFirst = inviteResponseSchema.parse(first.body).invite
    expect(afterFirst.status).toBe('PENDING')
    expect(afterFirst.waitingCount).toBe(2)
    expect(afterFirst.roomId).toBeNull()
    expect(afterFirst.seats.find((seat) => seat.mine)?.status).toBe('ACCEPTED')
    await waitForEvent(
      wInviter,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === invite.ref && v.waitingCount === 2,
    )
    // f1 cannot accept twice and change anything.
    const again = await inviteAction(f1, invite.ref, 'accept')
    expect(inviteResponseSchema.parse(again.body).invite.waitingCount).toBe(2)
    await sleep(300)
    expect(parsedEvents(wInviter, 'match:found', matchFoundEventSchema)).toHaveLength(0)

    // --- f2 and f3 accept at the same instant: the seat count stays exact ------
    const [r2, r3] = await Promise.all([
      inviteAction(f2, invite.ref, 'accept'),
      inviteAction(f3, invite.ref, 'accept'),
    ])
    expect(r2.status, r2.text).toBe(200)
    expect(r3.status, r3.text).toBe(200)
    const v2 = inviteResponseSchema.parse(r2.body).invite
    const v3 = inviteResponseSchema.parse(r3.body).invite
    // Exactly one caller completes the invite (the one whose accept found the
    // last pending seat). The other response is the snapshot at its own commit
    // (three of four in) or already the completed invite - never a second room.
    const responses = [v2, v3]
    const completer = responses.find((view) => view.status === 'COMPLETED')
    expect(completer, JSON.stringify(responses.map((view) => view.status))).toBeTruthy()
    expect(completer?.roomId).toBeTruthy()
    const early = responses.find((view) => view !== completer)!
    expect(['PENDING', 'COMPLETED']).toContain(early.status)
    expect(early.roomId).toBeNull()
    const roomId = completer!.roomId!
    // The settled state is COMPLETED for every participant: all three seats accepted.
    const finalInvite = await inviteState(inviter, invite.ref)
    expect(finalInvite.status).toBe('COMPLETED')
    expect(finalInvite.roomId).toBe(roomId)
    expect(finalInvite.waitingCount).toBe(0)
    expect(finalInvite.seats.every((seat) => seat.status === 'ACCEPTED')).toBe(true)

    const expected = [inviter.publicRef, f1.publicRef, f2.publicRef, f3.publicRef].sort()
    const foundInviter = await waitForEvent(
      wInviter,
      'match:found',
      matchFoundEventSchema,
      (e) => e.roomId === roomId,
    )
    expect(foundInviter.roomType).toBe('squad')
    expect(memberRefs(foundInviter)).toEqual(expected)
    const [found1, found2, found3] = await Promise.all([
      waitForEvent(w1, 'match:found', matchFoundEventSchema, (e) => e.roomId === roomId),
      waitForEvent(w2, 'match:found', matchFoundEventSchema, (e) => e.roomId === roomId),
      waitForEvent(w3, 'match:found', matchFoundEventSchema, (e) => e.roomId === roomId),
    ])
    expect(memberRefs(found1)).toEqual(expected)
    expect(memberRefs(found2)).toEqual(expected)
    expect(memberRefs(found3)).toEqual(expected)
    expect([found1.self.publicRef, found2.self.publicRef, found3.self.publicRef].sort()).toEqual(
      [f1.publicRef, f2.publicRef, f3.publicRef].sort(),
    )

    // Each socket receives the room exactly once, and every participant's view completes.
    for (const w of [wInviter, w1, w2, w3]) {
      const view = await waitForEvent(
        w,
        'invite:update',
        inviteUpdateEventSchema,
        (v) => v.ref === invite.ref && v.status === 'COMPLETED',
      )
      expect(view.roomId).toBe(roomId)
      expect(view.waitingCount).toBe(0)
    }
    await sleep(400)
    for (const w of [wInviter, w1, w2, w3]) {
      expect(
        parsedEvents(w, 'match:found', matchFoundEventSchema).filter((e) => e.roomId === roomId),
      ).toHaveLength(1)
    }
    expect(parsedEvents(wInviter, 'match:found', matchFoundEventSchema)).toHaveLength(1)
    // The fourth friend stays out of the room and is never substituted in.
    expect(memberRefs(foundInviter)).not.toContain(extra.publicRef)
    // The inviter got two accepted notices? No - the invite resolves once, on the completion.
    const acceptedNotices = parsedEvents(
      wInviter,
      'notification:new',
      notificationNewEventSchema,
    ).filter((n) => n.data.inviteRef === invite.ref && n.data.inviteStatus === 'ACCEPTED')
    expect(acceptedNotices).toHaveLength(1)
    expect(acceptedNotices[0]?.actionText).toBe('accepted your Squad room invitation')

    // --- decline closes the whole invitation for everyone -----------------------
    const inviter2 = await createMember('InviterD2')
    const a = await createMember('DeclineA')
    const b = await createMember('DeclineB')
    const c = await createMember('DeclineC')
    for (const f of [a, b, c]) await befriend(inviter2, f)
    const wInviter2 = watch(await connectSocket(inviter2.cookie))
    const wb = watch(await connectSocket(b.cookie))
    const wc = watch(await connectSocket(c.cookie))
    const chat2 = await openDm(inviter2, a)
    const inv2 = await inviteAccepted(inviter2, {
      inviteeRefs: [a.publicRef, b.publicRef, c.publicRef],
      roomType: 'squad',
      intent: 'ROOM',
      conversationRef: chat2.ref,
    })
    const aAccepted = await inviteAction(a, inv2.ref, 'accept')
    expect(inviteResponseSchema.parse(aAccepted.body).invite.waitingCount).toBe(2)

    const declined = await inviteAction(b, inv2.ref, 'decline')
    expect(declined.status, declined.text).toBe(200)
    const closed = inviteResponseSchema.parse(declined.body).invite
    expect(closed.status).toBe('DECLINED')
    expect(closed.roomId).toBeNull()
    expect(closed.canRespond).toBe(false)
    expect(closed.canCancel).toBe(false)
    expect(closed.waitingCount).toBe(0)
    expect(closed.seats.find((seat) => seat.member.publicRef === b.publicRef)?.status).toBe(
      'DECLINED',
    )
    expect(closed.seats.find((seat) => seat.member.publicRef === a.publicRef)?.status).toBe(
      'ACCEPTED',
    )

    const declinedView = await waitForEvent(
      wc,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === inv2.ref && v.status === 'DECLINED',
    )
    expect(declinedView.canRespond).toBe(false)
    // The already-accepted friend is told live and the inviter gets the decision notice.
    await waitForEvent(
      wInviter2,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === inv2.ref && v.status === 'DECLINED',
    )
    const declinedNotice = await waitForEvent(
      wInviter2,
      'notification:new',
      notificationNewEventSchema,
      (n) =>
        n.type === 'ROOM_INVITE' &&
        n.data.inviteRef === inv2.ref &&
        n.data.inviteStatus === 'DECLINED',
    )
    expect(declinedNotice.actor?.publicRef).toBe(b.publicRef)
    expect(declinedNotice.actionText).toBe('declined your Squad room invitation')
    expect(declinedNotice.body).toContain('Nobody was added to a room.')

    // c cannot accept a declined invite; the remaining seat is never filled by a stranger.
    const cLate = await inviteAction(c, inv2.ref, 'accept')
    expect(cLate.status, cLate.text).toBe(200)
    const frozen = inviteResponseSchema.parse(cLate.body).invite
    expect(frozen.status).toBe('DECLINED')
    expect(frozen.roomId).toBeNull()
    expect(frozen.seats.find((seat) => seat.member.publicRef === c.publicRef)?.status).toBe(
      'PENDING',
    )
    await sleep(300)
    expect(parsedEvents(wInviter2, 'match:found', matchFoundEventSchema)).toHaveLength(0)
    expect(parsedEvents(wb, 'match:found', matchFoundEventSchema)).toHaveLength(0)
    expect(parsedEvents(wc, 'match:found', matchFoundEventSchema)).toHaveLength(0)
    // The private chat between inviter and a is untouched.
    expect((await history(inviter2, chat2.ref)).conversation.canSend).toBe(true)

    // The inviter can send a fresh invitation, and cancelling it closes it live.
    const inv3 = await inviteAccepted(inviter2, {
      inviteeRefs: [b.publicRef, c.publicRef, a.publicRef],
      roomType: 'squad',
      intent: 'ROOM',
    })
    const cancelByInvitee = await inviteAction(b, inv3.ref, 'cancel')
    expect(cancelByInvitee.status).toBe(404)
    const cancelled = await inviteAction(inviter2, inv3.ref, 'cancel')
    expect(cancelled.status, cancelled.text).toBe(200)
    const cancelledView = inviteResponseSchema.parse(cancelled.body).invite
    expect(cancelledView.status).toBe('CANCELLED')
    expect(cancelledView.roomId).toBeNull()
    expect(cancelledView.canCancel).toBe(false)
    await waitForEvent(
      wc,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === inv3.ref && v.status === 'CANCELLED',
    )
    const lateAccept = await inviteAction(c, inv3.ref, 'accept')
    expect(inviteResponseSchema.parse(lateAccept.body).invite.status).toBe('CANCELLED')
    await sleep(200)
    expect(parsedEvents(wInviter2, 'match:found', matchFoundEventSchema)).toHaveLength(0)
  })

  it('a block cancels a pending Squad invite for everyone, and joining the public queue gives up open invites', async () => {
    const inviter = await createMember('InviterQ')
    const f1 = await createMember('QueueOne')
    const f2 = await createMember('QueueTwo')
    const f3 = await createMember('QueueThree')
    for (const f of [f1, f2, f3]) await befriend(inviter, f)
    const w1 = watch(await connectSocket(f1.cookie))
    const w2 = watch(await connectSocket(f2.cookie))
    const w3 = watch(await connectSocket(f3.cookie))
    const wInviter = watch(await connectSocket(inviter.cookie))

    // --- block as one seat: the whole Squad invite closes -----------------------
    const invite = await inviteAccepted(inviter, {
      inviteeRefs: [f1.publicRef, f2.publicRef, f3.publicRef],
      roomType: 'squad',
      intent: 'ROOM',
    })
    await waitForEvent(w1, 'invite:update', inviteUpdateEventSchema, (v) => v.ref === invite.ref)
    await waitForEvent(w2, 'invite:update', inviteUpdateEventSchema, (v) => v.ref === invite.ref)
    await waitForEvent(w3, 'invite:update', inviteUpdateEventSchema, (v) => v.ref === invite.ref)
    const accepted = await inviteAction(f1, invite.ref, 'accept')
    expect(inviteResponseSchema.parse(accepted.body).invite.waitingCount).toBe(2)

    // f2 blocks the inviter.
    const blocked = await api('POST', '/api/blocks', {
      cookie: f2.cookie,
      body: { ref: inviter.publicRef },
    })
    expect(blocked.status, blocked.text).toBe(200)
    const cancelled = await waitForEvent(
      wInviter,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === invite.ref && v.status === 'CANCELLED',
    )
    expect(cancelled.canCancel).toBe(false)
    // The already-accepted friend and the other invitee see it live too.
    await waitForEvent(
      w1,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === invite.ref && v.status === 'CANCELLED',
    )
    await waitForEvent(
      w3,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === invite.ref && v.status === 'CANCELLED',
    )
    // Nobody is ever swapped in: f3 accepting now changes nothing.
    const f3Late = await inviteAction(f3, invite.ref, 'accept')
    expect(inviteResponseSchema.parse(f3Late.body).invite.status).toBe('CANCELLED')
    // And the inviter can no longer invite the blocker (not an accepted friend any more).
    const reinvite = await createInvite(inviter, {
      inviteeRefs: [f1.publicRef, f2.publicRef, f3.publicRef],
      roomType: 'squad',
      intent: 'ROOM',
    })
    expect(reinvite.status).toBe(404)
    await sleep(250)
    expect(parsedEvents(wInviter, 'match:found', matchFoundEventSchema)).toHaveLength(0)

    // --- joining the public queue gives up sent and accepted invitations --------
    const qInviter = await createMember('InviterQ2')
    const qJoiner = await createMember('QueueJoiner')
    const qOther = await createMember('QueueOther')
    const qThird = await createMember('QueueThird')
    await befriend(qJoiner, qInviter)
    await befriend(qInviter, qOther)
    await befriend(qInviter, qThird)
    const wqInviter = watch(await connectSocket(qInviter.cookie))
    const wJoiner = watch(await connectSocket(qJoiner.cookie))
    const wOther = watch(await connectSocket(qOther.cookie))

    // (1) qJoiner sent qInviter a Duo invite; (2) qInviter sent a Squad invite
    // to qJoiner, qOther and qThird, and qJoiner already accepted that seat.
    const sentByJoiner = await inviteAccepted(qJoiner, {
      inviteeRefs: [qInviter.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
    })
    const acceptedByJoiner = await inviteAccepted(qInviter, {
      inviteeRefs: [qJoiner.publicRef, qOther.publicRef, qThird.publicRef],
      roomType: 'squad',
      intent: 'ROOM',
    })
    const joinerAccept = await inviteAction(qJoiner, acceptedByJoiner.ref, 'accept')
    expect(inviteResponseSchema.parse(joinerAccept.body).invite.waitingCount).toBe(2)
    await waitForEvent(
      wqInviter,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === acceptedByJoiner.ref && v.waitingCount === 2,
    )
    await waitForEvent(
      wOther,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === acceptedByJoiner.ref,
    )

    const joinAck = await emitAck<{ roomType: string }>(wJoiner.socket, 'queue:join', {
      requestId: nextRequestId('join'),
      roomType: 'duo',
    })
    expect(joinAck.ok, JSON.stringify(joinAck)).toBe(true)

    // Both invitations are cancelled: the one qJoiner sent and the one they
    // had already accepted a seat in.
    const sentCancelled = await inviteState(qInviter, sentByJoiner.ref)
    expect(sentCancelled.status).toBe('CANCELLED')
    expect(sentCancelled.roomId).toBeNull()
    const acceptedCancelled = await inviteState(qInviter, acceptedByJoiner.ref)
    expect(acceptedCancelled.status).toBe('CANCELLED')
    expect(acceptedCancelled.roomId).toBeNull()
    expect(acceptedCancelled.waitingCount).toBe(0)

    // Everybody involved is told live.
    await waitForEvent(
      wJoiner,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === sentByJoiner.ref && v.status === 'CANCELLED',
    )
    await waitForEvent(
      wqInviter,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === sentByJoiner.ref && v.status === 'CANCELLED',
    )
    await waitForEvent(
      wqInviter,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === acceptedByJoiner.ref && v.status === 'CANCELLED',
    )
    await waitForEvent(
      wOther,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === acceptedByJoiner.ref && v.status === 'CANCELLED',
    )
    // The remaining invitee can no longer take a seat: nobody is substituted.
    const lateOther = await inviteAction(qOther, acceptedByJoiner.ref, 'accept')
    expect(lateOther.status, lateOther.text).toBe(200)
    expect(inviteResponseSchema.parse(lateOther.body).invite.status).toBe('CANCELLED')
    expect(inviteResponseSchema.parse(lateOther.body).invite.roomId).toBeNull()
    // qInviter's pending slot is free again: a fresh invite can be sent and cancelled.
    const freshAfterQueue = await inviteAccepted(qInviter, {
      inviteeRefs: [qOther.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
    })
    expect(freshAfterQueue.status).toBe('PENDING')
    const freshCancelled = await inviteAction(qInviter, freshAfterQueue.ref, 'cancel')
    expect(inviteResponseSchema.parse(freshCancelled.body).invite.status).toBe('CANCELLED')
    // Leave the queue again so the server is clean for what follows.
    const cancelAck = await emitAck(wJoiner.socket, 'queue:cancel', {
      requestId: nextRequestId('cancel'),
      idempotencyKey: nextRequestId('cancelkey'),
    })
    expect(cancelAck.ok, JSON.stringify(cancelAck)).toBe(true)
    await sleep(200)
    expect(parsedEvents(wqInviter, 'match:found', matchFoundEventSchema)).toHaveLength(0)
    expect(parsedEvents(wJoiner, 'match:found', matchFoundEventSchema)).toHaveLength(0)
    expect(parsedEvents(wOther, 'match:found', matchFoundEventSchema)).toHaveLength(0)
  })

  it('expiring invitations resolve to EXPIRED on list and are reported once to participants', async () => {
    const inviter = await createMember('InviterE')
    const f1 = await createMember('ExpireOne')
    const f2 = await createMember('ExpireTwo')
    const f3 = await createMember('ExpireThree')
    for (const f of [f1, f2, f3]) await befriend(inviter, f)
    const w2 = watch(await connectSocket(f2.cookie))
    const chat = await openDm(inviter, f2)
    const sent = await dmSendOk(w2.socket, chat.ref, BENIGN_ONE)

    const invite = await inviteAccepted(inviter, {
      inviteeRefs: [f1.publicRef, f2.publicRef, f3.publicRef],
      roomType: 'squad',
      intent: 'ROOM',
      conversationRef: chat.ref,
    })
    await waitForEvent(
      w2,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === invite.ref && v.status === 'PENDING',
    )

    await prisma.roomInvite.update({
      where: { publicRef: invite.ref },
      data: { expiresAt: new Date(Date.now() - 1500) },
    })

    // Listing open invitations resolves what is due and pushes the update.
    const listed = await api('GET', '/api/invites', { cookie: f1.cookie })
    expect(listed.status, listed.text).toBe(200)
    expect(JSON.stringify(listed.body)).not.toContain(invite.ref)
    const expired = await waitForEvent(
      w2,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === invite.ref && v.status === 'EXPIRED',
    )
    expect(expired.roomId).toBeNull()
    expect(expired.canRespond).toBe(false)
    const state = await inviteState(inviter, invite.ref)
    expect(state.status).toBe('EXPIRED')
    expect(state.resolvedAt).not.toBeNull()

    // Nobody can accept, decline or cancel an expired invitation, and no room forms.
    const w1 = watch(await connectSocket(f1.cookie))
    const lateAccept = await inviteAction(f1, invite.ref, 'accept')
    expect(lateAccept.status, lateAccept.text).toBe(200)
    expect(inviteResponseSchema.parse(lateAccept.body).invite.status).toBe('EXPIRED')
    expect(inviteResponseSchema.parse(lateAccept.body).invite.roomId).toBeNull()
    const lateCancel = await inviteAction(inviter, invite.ref, 'cancel')
    expect(inviteResponseSchema.parse(lateCancel.body).invite.status).toBe('EXPIRED')
    await sleep(250)
    expect(parsedEvents(w1, 'match:found', matchFoundEventSchema)).toHaveLength(0)
    expect(parsedEvents(w2, 'match:found', matchFoundEventSchema)).toHaveLength(0)

    // The inviter's pending slot is free again and the chat survived untouched.
    const fresh = await inviteAccepted(inviter, {
      inviteeRefs: [f1.publicRef, f2.publicRef, f3.publicRef],
      roomType: 'squad',
      intent: 'ROOM',
    })
    expect(fresh.status).toBe('PENDING')
    const after = await history(f2, chat.ref)
    expect(after.items.map((m: DmMessage) => m.ref)).toEqual([sent.message.ref])
    expect(after.conversation.canSend).toBe(true)
    const cancelFresh = await inviteAction(inviter, fresh.ref, 'cancel')
    expect(inviteResponseSchema.parse(cancelFresh.body).invite.status).toBe('CANCELLED')
  })
})

// ---------------------------------------------------------------------------
// P16.01: shared moderation and reporting from a DM
// ---------------------------------------------------------------------------

describe('moderation and reporting from a DM (P16.01)', () => {
  it('runs the shared moderation gate on DMs and reports the other participant with their own messages as evidence', async () => {
    const aarav = await createMember('AaravM')
    const tisha = await createMember('TishaM')
    const outsider = await createMember('OutsiderM')
    await befriend(aarav, tisha)
    const conversation = await openDm(aarav, tisha)
    const ref = conversation.ref
    const wa = watch(await connectSocket(aarav.cookie))
    const wt = watch(await connectSocket(tisha.cookie))

    // --- moderation: an abusive DM is refused and never stored or delivered ----
    const abusive = await dmSend(wa.socket, ref, 'Nobody asked you, go away.')
    expect(abusive.ok).toBe(false)
    if (!abusive.ok) expect(abusive.error.code).not.toBe('')
    await sleep(250)
    expect(await prisma.message.count({ where: { conversation: { publicRef: ref } } })).toBe(0)
    expect(parsedEvents(wt, 'dm:message', dmMessageEventSchema)).toHaveLength(0)

    // --- two real messages -------------------------------------------------------
    const fromAarav = await dmSendOk(wa.socket, ref, BENIGN_ONE)
    const fromTisha = await dmSendOk(wt.socket, ref, BENIGN_TWO)

    const reportBody = (overrides: Record<string, unknown> = {}) => ({
      submissionId: `report-${Date.now().toString(36)}-${unique().toLowerCase()}`,
      roomId: ref,
      target: { kind: 'member', ref: aarav.publicRef },
      category: 'HARASSMENT',
      reason: 'Kept insulting me in the room.',
      evidence: [],
      block: false,
      ...overrides,
    })

    // --- evidence must be the reported person's own message in this conversation
    const ownEvidence = await api('POST', '/api/reports', {
      cookie: tisha.cookie,
      body: reportBody({ evidence: [{ messageId: fromTisha.message.ref }] }),
    })
    expect(ownEvidence.status, ownEvidence.text).toBe(400)
    expect(ownEvidence.body.error.code).toBe('EVIDENCE_INVALID')

    // Another member's observation is not evidence either.
    const outsiderReport = await api('POST', '/api/reports', {
      cookie: outsider.cookie,
      body: reportBody({ evidence: [{ messageId: fromAarav.message.ref }] }),
    })
    expect(outsiderReport.status, outsiderReport.text).toBe(404)
    expect(outsiderReport.body.error.code).toBe('NOT_FOUND')

    // Wrong target (self / not the other participant) is refused.
    const wrongTarget = await api('POST', '/api/reports', {
      cookie: tisha.cookie,
      body: reportBody({ target: { kind: 'member', ref: tisha.publicRef } }),
    })
    expect(wrongTarget.status, wrongTarget.text).toBe(403)
    const guestTarget = await api('POST', '/api/reports', {
      cookie: tisha.cookie,
      body: reportBody({ target: { kind: 'guest', ref: '00000000-0000-4000-8000-000000000999' } }),
    })
    expect(guestTarget.status, guestTarget.text).toBe(403)

    // --- a valid report with the other person's message as evidence ------------
    const validBody = reportBody({ evidence: [{ messageId: fromAarav.message.ref }] })
    const accepted = await api('POST', '/api/reports', { cookie: tisha.cookie, body: validBody })
    expect(accepted.status, accepted.text).toBe(201)
    const receipt = reportReceiptSchema.parse(accepted.body)
    expect(receipt.duplicate).toBe(false)
    expect(receipt.evidenceCount).toBe(1)
    expect(receipt.category).toBe('HARASSMENT')
    expect(JSON.stringify(receipt)).not.toContain('TishaM')
    expect(JSON.stringify(receipt)).not.toContain(aarav.publicRef)

    // Duplicate submission replays the same receipt without a second report.
    const replay = await api('POST', '/api/reports', { cookie: tisha.cookie, body: validBody })
    expect([200, 201]).toContain(replay.status)
    const replayed = reportReceiptSchema.parse(replay.body)
    expect(replayed.publicRef).toBe(receipt.publicRef)
    expect(replayed.duplicate).toBe(true)

    // Stored evidence is the reported person's message; reporter identity is kept out of it.
    const stored = await prisma.report.findFirst({
      where: { publicRef: receipt.publicRef },
      include: { evidence: true },
    })
    expect(stored?.evidence).toHaveLength(1)
    expect(stored?.evidence[0]?.content).toBe(BENIGN_ONE)
    expect(stored?.evidence[0]?.sourceRef).toBe(`msg:${fromAarav.message.ref}`)
    expect(stored?.reporterUserId).toBe(tisha.userId)
    expect(stored?.targetUserId).toBe(aarav.userId)
    expect(stored?.roomRef).toBe(ref)

    // Reporting does not stop the conversation by itself.
    const stillOpen = await dmSendOk(wt.socket, ref, BENIGN_THREE)
    expect(stillOpen.message.body).toBe(BENIGN_THREE)

    // A second report against the same person right away is refused by the
    // shared duplicate guard instead of queueing twice.
    const repeat = await api('POST', '/api/reports', {
      cookie: tisha.cookie,
      body: reportBody({ block: true, evidence: [{ messageId: fromAarav.message.ref }] }),
    })
    expect(repeat.status, repeat.text).toBe(409)
    expect(repeat.body.error.code).toBe('DUPLICATE_SUBMISSION')

    // --- reporting and blocking uses the same cancellation path as a block -----
    const aarav2 = await createMember('AaravMB')
    const tisha2 = await createMember('TishaMB')
    await befriend(aarav2, tisha2)
    const second = await openDm(aarav2, tisha2)
    const ref2 = second.ref
    const wa2 = watch(await connectSocket(aarav2.cookie))
    const wt2 = watch(await connectSocket(tisha2.cookie))
    // An open invitation between the pair must be cancelled by the block.
    const openInvite = await inviteAccepted(aarav2, {
      inviteeRefs: [tisha2.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
    })
    const badMessage = await dmSendOk(wa2.socket, ref2, BENIGN_ONE)
    const withBlock = await api('POST', '/api/reports', {
      cookie: tisha2.cookie,
      body: {
        ...reportBody({ block: true, evidence: [{ messageId: badMessage.message.ref }] }),
        roomId: ref2,
        target: { kind: 'member', ref: aarav2.publicRef },
      },
    })
    expect(withBlock.status, withBlock.text).toBe(201)
    const blockedReceipt = reportReceiptSchema.parse(withBlock.body)
    expect(blockedReceipt.evidenceCount).toBe(1)
    expect(blockedReceipt.blocked).toBe(true)

    const afterBlock = await history(tisha2, ref2)
    expect(afterBlock.items.map((m: DmMessage) => m.ref)).toEqual([badMessage.message.ref])
    expect(afterBlock.conversation.canSend).toBe(false)
    await waitForEvent(
      wa2,
      'dm:conversation',
      dmConversationEventSchema,
      (e) => e.conversation.ref === ref2 && e.conversation.canSend === false,
    )
    const refused = await dmSend(wa2.socket, ref2, BENIGN_TWO)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error.code).toBe('CONVERSATION_UNAVAILABLE')
    // Blocking inside the report cancelled the open invitation for both sides.
    expect((await inviteState(aarav2, openInvite.ref)).status).toBe('CANCELLED')
    expect((await inviteState(tisha2, openInvite.ref)).status).toBe('CANCELLED')
    await waitForEvent(
      wt2,
      'invite:update',
      inviteUpdateEventSchema,
      (v) => v.ref === openInvite.ref && v.status === 'CANCELLED',
    )
    // The reporter's own block list now contains the person; the blocked side
    // only sees the neutral read-only conversation.
    const theirInbox = await inbox(aarav2)
    expect(theirInbox.conversations[0]?.canSend).toBe(false)
    expect(JSON.stringify(theirInbox)).not.toContain('block')
    const blockerOverview = await api('GET', '/api/friends', { cookie: tisha2.cookie })
    expect(JSON.stringify(blockerOverview.body)).toContain(aarav2.publicRef)
    const blockedOverview = await api('GET', '/api/friends', { cookie: aarav2.cookie })
    expect(JSON.stringify(blockedOverview.body)).not.toContain(tisha2.publicRef)
  })
})
