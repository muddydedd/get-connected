/**
 * Phase 20 acceptance suite: owner-only administration and review
 * (P20.01-P20.05).
 *
 * Runs against the built `apps/api/dist/server.js` in a child process on a
 * free loopback port, backed by a throw-away PostgreSQL database. The owner
 * is provisioned only through the real out-of-band CLI library, with a
 * scripted prompter that types the password and a TOTP derived from the key
 * the CLI displays for that enrolment. Covered:
 *
 *  - P20.01: single owner slot, CLI provision / rotate / recover / status,
 *    encrypted TOTP secret, replay-protected codes, single-use recovery codes,
 *    owner refused by member login and member recovery, second owner refused;
 *  - P20.02: the access matrix (anonymous, guest, member, owner-without-MFA
 *    DB state, verified owner, revoked owner) over pages' APIs and sockets,
 *    CSRF/origin gate, reauthentication window, login throttling and redacted
 *    append-only audit events;
 *  - P20.03: directory search / filters / pagination, detail with masked
 *    personal fields, audited reveal, no secret or password material in any
 *    admin payload;
 *  - P20.04: warning, suspension, timed and permanent ban, early lift,
 *    restore, confirmed deletion, owner lockout protection, immediate session and
 *    socket revocation, timed expiry;
 *  - P20.05: report queue transitions and notes, feedback filters and
 *    archive, penalty queue and appeal reversal.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { io as ioClient, type Socket } from 'socket.io-client'
import { createPrismaClient, totpCode, type PrismaClient } from '@getconnected/db'
import { parseServerEnv, registerResponseSchema } from '@getconnected/contracts'
import { runOwnerCliScripted, type EnrolledOwnerFixture } from './helpers/owner.js'
import { createIsolatedDatabase, repoRoot, type IsolatedDatabase } from './helpers/test-db.js'
import { withVerificationTicket } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

const WEB_ORIGIN = 'http://localhost:8080'
const ADMIN_LOGIN_FAILURE = 'Account ID, password or authenticator code is incorrect.'
const UUID_ZERO = '00000000-0000-4000-8000-000000000000'

let database: IsolatedDatabase
let prisma: PrismaClient
let apiProcess: ChildProcess | undefined
let baseUrl = ''

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

type Body = Record<string, unknown>
const rec = (value: unknown): Body =>
  value !== null && typeof value === 'object' ? (value as Body) : {}
const itemsOf = (body: unknown): Body[] => {
  const items = rec(body)['items']
  return Array.isArray(items) ? (items as Body[]) : []
}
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
    child.kill('SIGTERM')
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
  headers: Headers
}

async function api<T = Body>(
  method: string,
  path: string,
  options: { cookie?: string; body?: unknown; csrf?: boolean; origin?: string; ip?: string } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {}
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  if (options.cookie) headers.cookie = options.cookie
  // The API trusts the loopback proxy, so a test client can present itself as
  // a distinct address and exercise the per-IP buckets without exhausting one.
  if (options.ip) headers['x-forwarded-for'] = options.ip
  if (method !== 'GET' && options.csrf !== false) {
    headers.origin = options.origin ?? WEB_ORIGIN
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

const unique = (): string => Math.random().toString(36).slice(2, 7).toUpperCase()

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
    },
    stdio: 'ignore',
  })
  baseUrl = `http://127.0.0.1:${apiPort}`
  const live = await waitForHttp(`${baseUrl}/api/health/live`)
  if (live.status !== 200) throw new Error(`API did not start (HTTP ${live.status})`)
}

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

async function createMember(
  nickname: string,
  overrides: { universitySlug?: string; dateOfBirth?: string; extra?: Body } = {},
): Promise<Member> {
  const password = `MuddyPass1${unique()}`
  const registered = await api('POST', '/api/auth/register', {
    body: withVerificationTicket(
      {
        nickname: nickname.slice(0, 20),
        password,
        gender: 'MALE',
        dateOfBirth: overrides.dateOfBirth ?? '2003-08-14',
        universitySlug: overrides.universitySlug ?? 'north-south-university',
        major: { kind: 'catalog', slug: 'cse' },
        interests: ['gaming', 'music', 'anime'],
        hobbies: ['#Gardening'],
        recoveryAnswer: 'Biryani',
        acceptedTerms: true,
        ...(overrides.extra ?? {}),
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

async function createGuest(nickname: string) {
  const created = await api('POST', '/api/auth/guest', { body: { nickname } })
  expect(created.status, created.text).toBe(200)
  const guestCookie = cookiePair(created.cookies, 'gc_guest') ?? ''
  const browserCookie = cookiePair(created.cookies, 'gc_browser') ?? ''
  expect(guestCookie).not.toBe('')
  expect(browserCookie).not.toBe('')
  return { nickname, cookieHeader: [guestCookie, browserCookie].join('; ') }
}

// ---------------------------------------------------------------------------
// Admin sign-in and sockets
// ---------------------------------------------------------------------------

let nextIpSuffix = 10

/** Each sign-in attempt by default comes from a fresh address (203.0.113.0/24 TEST-NET-3). */
function freshAdminIp(): string {
  nextIpSuffix += 1
  return `203.0.113.${nextIpSuffix}`
}

async function adminLogin(handle: string, password: string, code: string, ip = freshAdminIp()) {
  return api('POST', '/api/admin/auth/login', { body: { handle, password, code }, ip })
}

/** True when the response tried to issue a usable admin session cookie. */
function issuedAdminSession(cookies: string[]): boolean {
  return cookies.some((raw) => {
    const first = raw.split(';')[0] ?? ''
    return first.startsWith('gc_admin=') && first.length > 'gc_admin='.length
  })
}

function adminCookieOf(result: ApiResult): string {
  const pair = cookiePair(result.cookies, 'gc_admin') ?? ''
  expect(pair, result.text).not.toBe('')
  return pair
}

const openSockets: Socket[] = []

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

function emitAck(socket: Socket, event: string, payload: unknown): Promise<Body> {
  return new Promise((resolveAck) => {
    const timer = setTimeout(() => resolveAck({ ok: false, error: { code: 'NO_ACK' } }), 6000)
    ;(socket as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit(
      event,
      payload,
      (response: unknown) => {
        clearTimeout(timer)
        resolveAck(rec(response))
      },
    )
  })
}

function subscribe(socket: Socket): Promise<Body> {
  return emitAck(socket, 'admin:subscribe', { requestId: `sub-${unique()}-${Date.now()}` })
}

// ---------------------------------------------------------------------------
// Shared state across the ordered describes
// ---------------------------------------------------------------------------

let owner: Member
let enrolment: EnrolledOwnerFixture
let adminA1 = ''
let adminC2 = ''
let target: Member
let bystander: Member
let guest: { nickname: string; cookieHeader: string }
let adminCode = '' // newest valid recovery code reserved for high-impact MFA prompts

beforeAll(async () => {
  database = await createIsolatedDatabase()
  prisma = createPrismaClient({ connectionString: database.url, maxConnections: 10 })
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

// ===========================================================================
// 1. P20.01 - out-of-band provisioning, MFA, replay, owner-only sign-in
// ===========================================================================

describe('owner provisioning CLI, MFA and the single owner slot (P20.01)', () => {
  it('explains its usage and rejects bad arguments without touching the database', async () => {
    const help = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['help'],
      password: '',
    })
    expect(help.result.ok).toBe(true)
    expect(help.output).toContain('node tools/owner-cli.mjs provision <nickname#TAG>')
    // Help describes the encryption design but never prints a configured value.
    expect(help.output).not.toContain(baseEnv.APP_SECRET)

    const unknown = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['promote', 'Nobody#0000'],
      password: '',
    })
    expect(unknown.result).toMatchObject({ ok: false, code: 2 })
    expect(unknown.output).toContain('Unknown command')

    const missing = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['provision'],
      password: '',
    })
    expect(missing.result).toMatchObject({ ok: false, code: 2 })

    // No owner yet: status says so and there is no MFA secret anywhere.
    const status = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['status'],
      password: '',
    })
    expect(status.result).toMatchObject({ ok: true, owner: null })
    expect(status.output).toContain('No owner is provisioned yet')
    expect(await prisma.user.count({ where: { role: 'OWNER' } })).toBe(0)
    expect(await prisma.ownerCredential.count()).toBe(0)
    expect(status.passwordPrompts).toBe(0)
  })

  it('parses CLI arguments strictly, never accepts a flag as a handle, and refuses to run without the encryption key', async () => {
    const cli = (await import(
      pathToFileURL(resolve(repoRoot, 'tools/owner-cli-lib.mjs')).href
    )) as {
      OWNER_CLI_COMMANDS: string[]
      parseOwnerCliArgs: (argv: string[]) => Record<string, unknown>
    }
    expect(cli.OWNER_CLI_COMMANDS).toEqual(['provision', 'rotate', 'recover', 'status', 'help'])
    expect(cli.parseOwnerCliArgs([])).toEqual({ ok: true, command: 'help' })
    expect(cli.parseOwnerCliArgs(['STATUS'])).toEqual({ ok: true, command: 'status' })
    expect(cli.parseOwnerCliArgs(['Rotate', 'OwnerOmar#GD1H'])).toEqual({
      ok: true,
      command: 'rotate',
      handle: 'OwnerOmar#GD1H',
    })
    expect(cli.parseOwnerCliArgs(['status', 'extra'])).toEqual({
      ok: false,
      error: '"status" takes no arguments.',
    })
    expect(cli.parseOwnerCliArgs(['help', 'me'])).toEqual({
      ok: false,
      error: '"help" takes no arguments.',
    })
    expect(cli.parseOwnerCliArgs(['provision'])).toMatchObject({
      ok: false,
      error: 'Usage: node tools/owner-cli.mjs provision <nickname#TAG>',
    })
    expect(cli.parseOwnerCliArgs(['provision', '--force'])).toMatchObject({ ok: false })
    expect(cli.parseOwnerCliArgs(['provision', 'A#BBBB', 'B#CCCC'])).toMatchObject({ ok: false })
    expect(cli.parseOwnerCliArgs(['recover', ''])).toMatchObject({ ok: false })
    expect(cli.parseOwnerCliArgs(['demote', 'OwnerOmar#GD1H'])).toMatchObject({
      ok: false,
      error: expect.stringContaining('Unknown command "demote"') as unknown,
    })

    // Without APP_SECRET nothing can be encrypted or verified: every command
    // that touches the owner refuses before reading or writing any row.
    for (const argv of [
      ['status'],
      ['provision', 'OwnerOmar#GD1H'],
      ['rotate', 'OwnerOmar#GD1H'],
    ]) {
      const noKey = await runOwnerCliScripted({
        prisma,
        appSecret: '',
        argv,
        password: 'WhateverPass1',
      })
      expect(noKey.result, argv.join(' ')).toMatchObject({ ok: false, code: 1 })
      expect(noKey.output).toContain('APP_SECRET is not configured')
      expect(noKey.secret).toBeNull()
      expect(noKey.recoveryCodes).toHaveLength(0)
    }
    expect(await prisma.ownerCredential.count()).toBe(0)
    expect(await prisma.user.count({ where: { role: 'OWNER' } })).toBe(0)
  })

  it('gives an owner without enrolled MFA no admin access at all and no public elevation path', async () => {
    owner = await createMember('OwnerOmar')
    bystander = await createMember('BystanderBilal')
    guest = await createGuest('GuestVisitor')

    // Simulate a hand-edited database row: role OWNER without any MFA credential.
    const promoted = await prisma.$executeRawUnsafe(
      `UPDATE users SET role = 'OWNER', owner_slot = TRUE WHERE id = $1::uuid`,
      owner.id,
    )
    expect(promoted).toBe(1)

    // A direct admin sign-in cannot succeed without an enrolled authenticator.
    const direct = await adminLogin(owner.handle, owner.password, '123456')
    expect(direct.status, direct.text).toBe(401)
    expect(errorOf(direct.body).message).toBe(ADMIN_LOGIN_FAILURE)
    expect(issuedAdminSession(direct.cookies)).toBe(false)

    // The owner's ordinary member session and public endpoints grant nothing.
    for (const path of [
      '/api/admin/auth/session',
      '/api/admin/users',
      '/api/admin/reports',
      '/api/admin/feedback',
      '/api/admin/penalties',
    ]) {
      const viaMember = await api('GET', path, { cookie: owner.cookie })
      expect(viaMember.status, `owner member cookie ${path}`).toBe(401)
      const viaAdminGuess = await api('GET', path, {
        cookie: `gc_admin=${(owner.cookie.split('=')[1] ?? '').trim()}`,
      })
      expect(viaAdminGuess.status, `member token as gc_admin ${path}`).toBe(401)
    }

    // There is no HTTP route that provisions or elevates an owner.
    for (const path of ['/api/admin/owner/provision', '/api/admin/provision', '/api/admin/owner']) {
      const viaOwner = await api('POST', path, {
        cookie: owner.cookie,
        body: { handle: owner.handle, password: owner.password, code: '123456' },
      })
      expect(viaOwner.status, path).toBe(404)
      expect(JSON.stringify(viaOwner.body)).not.toContain('ownerSlots')
    }
    // Registration ignores/rejects role-shaped fields (strict schema).
    const forged = await api('POST', '/api/auth/register', {
      body: withVerificationTicket(
        {
          nickname: 'ForgedRole',
          password: 'MuddyPass1Forged',
          gender: 'MALE',
          dateOfBirth: '2003-08-14',
          universitySlug: 'north-south-university',
          major: { kind: 'catalog', slug: 'cse' },
          interests: ['gaming'],
          hobbies: ['#Gardening'],
          recoveryAnswer: 'Biryani',
          acceptedTerms: true,
          role: 'OWNER',
          ownerSlot: true,
        },
        baseEnv.APP_SECRET,
      ),
    })
    expect(forged.status).toBe(400)
    expect(errorOf(forged.body).code).toBe('VALIDATION_ERROR')
    expect(await prisma.user.count({ where: { role: 'OWNER' } })).toBe(1)

    // Undo the simulated row so the CLI starts from an un-provisioned database.
    await prisma.$executeRawUnsafe(
      `UPDATE users SET role = 'MEMBER', owner_slot = NULL WHERE id = $1::uuid`,
      owner.id,
    )
  })

  it('provisions the owner only behind the interactive CLI, with a fresh secret and ten recovery codes', async () => {
    // Wrong password: generic failure, nothing changed, no secret displayed.
    const wrongPassword = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['provision', owner.handle],
      password: 'NotThePassword1',
    })
    expect(wrongPassword.result).toMatchObject({ ok: false, code: 1 })
    expect(wrongPassword.output).toContain('Account ID or password is incorrect.')
    expect(wrongPassword.secret).toBeNull()
    expect(await prisma.user.count({ where: { role: 'OWNER' } })).toBe(0)

    // Wrong authenticator code: enrolment is refused and still nothing changed.
    const wrongCode = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['provision', owner.handle],
      password: owner.password,
      code: '000000',
    })
    expect(wrongCode.result).toMatchObject({ ok: false, code: 1 })
    expect(wrongCode.output).toContain('did not match the new authenticator key')
    expect(await prisma.user.count({ where: { role: 'OWNER' } })).toBe(0)
    expect(await prisma.ownerCredential.count()).toBe(0)

    // Real enrolment.
    const run = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['provision', owner.handle],
      password: owner.password,
    })
    expect(run.result.ok, run.output).toBe(true)
    expect(run.passwordPrompts).toBe(1)
    expect(run.secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(run.recoveryCodes).toHaveLength(10)
    expect(new Set(run.recoveryCodes).size).toBe(10)
    expect(run.output).toContain(`Owner provisioned: ${owner.handle}`)
    expect(run.output).not.toContain(owner.password)
    enrolment = {
      userId: owner.id,
      publicRef: owner.publicRef,
      handle: owner.handle,
      secret: run.secret ?? '',
      recoveryCodes: run.recoveryCodes,
    }

    const row = await prisma.user.findUniqueOrThrow({
      where: { id: owner.id },
      select: {
        role: true,
        ownerSlot: true,
        status: true,
        ownerCredential: { select: { secretCiphertext: true, totpLastUsedStep: true } },
        ownerRecoveryCodes: { select: { codeHash: true, usedAt: true } },
      },
    })
    expect(row.role).toBe('OWNER')
    expect(row.ownerSlot).toBe(true)
    expect(row.ownerCredential?.secretCiphertext.startsWith('v1.')).toBe(true)
    // The plaintext secret and recovery codes are nowhere in the database.
    expect(row.ownerCredential?.secretCiphertext).not.toContain(enrolment.secret)
    for (const recover of row.ownerRecoveryCodes) {
      expect(recover.codeHash.startsWith('$argon2id$')).toBe(true)
      expect(recover.usedAt).toBeNull()
      for (const code of enrolment.recoveryCodes) expect(recover.codeHash).not.toContain(code)
    }
    const credentialJson = JSON.stringify(row)
    for (const code of enrolment.recoveryCodes) expect(credentialJson).not.toContain(code)

    // Provisioning signed every existing member session of that account out.
    const staleSession = await api('GET', '/api/auth/session', { cookie: owner.cookie })
    expect(staleSession.status).toBe(200)
    expect(rec(staleSession.body)['role']).toBe('anonymous')

    // Audit records the provisioning without any secret material.
    const audits = await prisma.adminAuditLog.findMany({
      where: { action: 'admin.owner.provision' },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]?.targetRef).toBe(owner.publicRef)
    const auditText = JSON.stringify(audits)
    expect(auditText).not.toContain(enrolment.secret)
    for (const code of enrolment.recoveryCodes) expect(auditText).not.toContain(code)

    const status = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['status'],
      password: '',
    })
    expect(status.result.ok).toBe(true)
    expect(status.output).toContain(`Owner: ${owner.handle} (ACTIVE)`)
    expect(status.output).toContain('MFA: enrolled')
    expect(status.output).toContain('Unused recovery codes: 10 of 10')
    expect(status.output).not.toContain(enrolment.secret)
    for (const code of enrolment.recoveryCodes) expect(status.output).not.toContain(code)
  })

  it('signs the owner in only with password + MFA, rejects replay, and treats recovery codes as single-use', async () => {
    const firstCode = totpCode(enrolment.secret, Date.now())
    const login = await adminLogin(owner.handle, owner.password, firstCode)
    expect(login.status, login.text).toBe(200)
    const body = rec(login.body)
    expect(rec(body['owner'])).toMatchObject({
      handle: owner.handle,
      nickname: owner.nickname,
    })
    expect(rec(body['owner'])['avatarKey']).toBeTruthy()
    expect(typeof body['expiresAt']).toBe('string')
    expect(login.text).not.toContain(owner.password)
    expect(login.text).not.toContain(firstCode)
    expect(login.text).not.toContain('gc_admin')
    // Separate dedicated cookie: HttpOnly, SameSite=Strict, never gc_session.
    const setCookie = login.cookies.find((raw) => raw.startsWith('gc_admin=')) ?? ''
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Strict')
    expect(login.cookies.some((raw) => raw.startsWith('gc_session='))).toBe(false)
    adminA1 = adminCookieOf(login)

    const session = await api('GET', '/api/admin/auth/session', { cookie: adminA1 })
    expect(session.status, session.text).toBe(200)
    expect(rec(session.body)).toMatchObject({
      owner: { handle: owner.handle },
      reauthenticatedUntil: null,
      recoveryCodesRemaining: 10,
    })
    expect(session.headers.get('cache-control')).toContain('no-store')

    // Replay of the same TOTP code (same 30 s step) is refused.
    const replay = await adminLogin(owner.handle, owner.password, firstCode)
    expect(replay.status, replay.text).toBe(401)
    expect(errorOf(replay.body).message).toBe(ADMIN_LOGIN_FAILURE)
    expect(issuedAdminSession(replay.cookies)).toBe(false)

    // A recovery code works once, and only once.
    const recoveryLogin = await adminLogin(
      owner.handle,
      owner.password,
      enrolment.recoveryCodes[0] ?? '',
    )
    expect(recoveryLogin.status, recoveryLogin.text).toBe(200)
    const reused = await adminLogin(owner.handle, owner.password, enrolment.recoveryCodes[0] ?? '')
    expect(reused.status, reused.text).toBe(401)
    const afterRecovery = await api('GET', '/api/admin/auth/session', { cookie: adminA1 })
    expect(rec(afterRecovery.body)['recoveryCodesRemaining']).toBe(9)

    // Wrong password and wrong authenticator code look identical to unknown accounts.
    const wrongPassword = await adminLogin(
      owner.handle,
      'WrongPassword1',
      enrolment.recoveryCodes[1] ?? '',
    )
    expect(wrongPassword.status).toBe(401)
    expect(errorOf(wrongPassword.body).message).toBe(ADMIN_LOGIN_FAILURE)
    const wrongCode = await adminLogin(owner.handle, owner.password, '000000')
    expect(wrongCode.status).toBe(401)
    expect(errorOf(wrongCode.body).message).toBe(ADMIN_LOGIN_FAILURE)
    expect(issuedAdminSession(wrongCode.cookies)).toBe(false)

    // The recovery code tried alongside a wrong password was not consumed.
    const stillUnused = await prisma.ownerRecoveryCode.count({
      where: { userId: owner.id, usedAt: null },
    })
    expect(stillUnused).toBe(9)

    // Owner is refused by the ordinary member login and member recovery flow.
    const memberLogin = await api('POST', '/api/auth/login', {
      body: { handle: owner.handle, password: owner.password, rememberMe: false },
    })
    expect(memberLogin.status, memberLogin.text).toBe(401)
    const memberRecovery = await api('POST', '/api/auth/recovery/verify', {
      body: {
        handle: owner.handle,
        dateOfBirth: '2003-08-14',
        universitySlug: 'north-south-university',
        recoveryAnswer: 'Biryani',
      },
    })
    expect(memberRecovery.status, memberRecovery.text).toBe(401)
    expect(memberRecovery.cookies.some((raw) => raw.startsWith('gc_session='))).toBe(false)

    // Logout ends only that admin session.
    const recoveryCookie = adminCookieOf(recoveryLogin)
    const logout = await api('POST', '/api/admin/auth/logout', { cookie: recoveryCookie })
    expect(logout.status, logout.text).toBe(200)
    expect(logout.body).toEqual({ ok: true })
    const afterLogout = await api('GET', '/api/admin/auth/session', { cookie: recoveryCookie })
    expect(afterLogout.status).toBe(401)
    const stillLive = await api('GET', '/api/admin/auth/session', { cookie: adminA1 })
    expect(stillLive.status).toBe(200)
  }, 120_000)

  it('rotates and recovers through the CLI, revoking every old session and factor', async () => {
    // Rotation with a wrong new code changes nothing: the old session stays live.
    const badRotate = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['rotate', owner.handle],
      password: owner.password,
      code: '000000',
    })
    expect(badRotate.result.ok).toBe(false)
    expect((await api('GET', '/api/admin/auth/session', { cookie: adminA1 })).status).toBe(200)

    // A non-owner account can never be "rotated" or "recovered" into the owner.
    const notOwner = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['rotate', bystanderMember().handle],
      password: bystanderMember().password,
    })
    expect(notOwner.result.ok).toBe(false)
    expect(notOwner.output).toContain('not the current owner')

    // Rotation revokes existing admin sessions and replaces secret + codes.
    const rotated = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['rotate', owner.handle],
      password: owner.password,
    })
    expect(rotated.result.ok, rotated.output).toBe(true)
    expect(rotated.secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(rotated.secret).not.toBe(enrolment.secret)
    expect(rotated.recoveryCodes).toHaveLength(10)
    const oldSecret = enrolment.secret
    const oldCodes = enrolment.recoveryCodes
    enrolment = { ...enrolment, secret: rotated.secret ?? '', recoveryCodes: rotated.recoveryCodes }

    expect((await api('GET', '/api/admin/auth/session', { cookie: adminA1 })).status).toBe(401)

    // The old authenticator secret no longer works. (A successful sign-in clears
    // the handle's failure counter, so it comes before the next negative probe.)
    const oldTotp = await adminLogin(owner.handle, owner.password, totpCode(oldSecret, Date.now()))
    expect(oldTotp.status, oldTotp.text).toBe(401)

    // New secret signs in.
    const withNew = await adminLogin(
      owner.handle,
      owner.password,
      totpCode(enrolment.secret, Date.now()),
    )
    expect(withNew.status, withNew.text).toBe(200)
    expect(
      (await api('GET', '/api/admin/auth/session', { cookie: adminCookieOf(withNew) })).status,
    ).toBe(200)

    // Old recovery codes no longer work either.
    const oldRecovery = await adminLogin(owner.handle, owner.password, oldCodes[2] ?? '')
    expect(oldRecovery.status, oldRecovery.text).toBe(401)

    // Recover: wrong recovery code is refused before anything is generated.
    const badRecover = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['recover', owner.handle],
      password: owner.password,
      recoveryCode: 'AAAA-AAAA-AAAA',
    })
    expect(badRecover.result.ok).toBe(false)
    expect(badRecover.output).toContain('not valid or was already used')
    expect(badRecover.secret).toBeNull()

    // Recover with password + one unused recovery code: consumes it and re-enrols.
    const recovered = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['recover', owner.handle],
      password: owner.password,
      recoveryCode: enrolment.recoveryCodes[1] ?? '',
    })
    expect(recovered.result.ok, recovered.output).toBe(true)
    expect(recovered.output).toContain('Recovery code accepted')
    expect(recovered.output).toContain(`Owner recovered and re-enrolled: ${owner.handle}`)
    expect(recovered.secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(recovered.secret).not.toBe(enrolment.secret)
    enrolment = {
      ...enrolment,
      secret: recovered.secret ?? '',
      recoveryCodes: recovered.recoveryCodes,
    }
    expect(
      await prisma.ownerRecoveryCode.count({ where: { userId: owner.id, usedAt: null } }),
    ).toBe(10)

    // Sessions issued before recovery are revoked.
    const beforeRecovery = adminCookieOf(withNew)
    expect((await api('GET', '/api/admin/auth/session', { cookie: beforeRecovery })).status).toBe(
      401,
    )

    // Fresh TOTP → session used for the socket checks; one unused code → main session.
    const newest = await adminLogin(
      owner.handle,
      owner.password,
      totpCode(enrolment.secret, Date.now()),
    )
    expect(newest.status, newest.text).toBe(200)
    adminA1 = adminCookieOf(newest)
    const viaRecovery = await adminLogin(
      owner.handle,
      owner.password,
      enrolment.recoveryCodes[0] ?? '',
    )
    expect(viaRecovery.status, viaRecovery.text).toBe(200)
    adminC2 = adminCookieOf(viaRecovery)
    adminCode = enrolment.recoveryCodes[2] ?? ''

    const status = await runOwnerCliScripted({
      prisma,
      appSecret: baseEnv.APP_SECRET,
      argv: ['status'],
      password: '',
    })
    expect(status.output).toContain('Unused recovery codes: 9 of 10')
    expect(status.output).toContain('MFA: enrolled')
    expect(status.output).toContain(`Owner: ${owner.handle} (ACTIVE)`)
    expect(status.output).not.toContain(enrolment.secret)
  }, 120_000)
})

// ===========================================================================
// 2. P20.02 - authorization matrix, CSRF, sockets, audit
// ===========================================================================

function bystanderMember(): Member {
  return bystander
}

describe('owner authorization on every admin endpoint and live subscription (P20.02)', () => {
  it('refuses anonymous, guest, member, forged-cookie and revoked-session callers on every admin route', async () => {
    target = await createMember('TargetTania')
    const plain = await createMember('PlainMember')
    const forgedAdmin = `gc_admin=${'f'.repeat(43)}`
    const revoked = 'gc_admin=revoked-token-value'

    const routes: Array<[string, string, Body | undefined]> = [
      ['GET', '/api/admin/auth/session', undefined],
      ['GET', '/api/admin/users', undefined],
      ['GET', '/api/admin/users/universities', undefined],
      ['GET', `/api/admin/users/${target.publicRef}`, undefined],
      ['GET', '/api/admin/reports', undefined],
      ['GET', `/api/admin/reports/${UUID_ZERO}`, undefined],
      ['GET', '/api/admin/feedback', undefined],
      ['GET', `/api/admin/feedback/${UUID_ZERO}`, undefined],
      ['GET', '/api/admin/penalties', undefined],
      ['GET', `/api/admin/penalties/${UUID_ZERO}`, undefined],
      ['POST', '/api/admin/auth/reauth', { code: '123456' }],
      [
        'POST',
        `/api/admin/users/${target.publicRef}/actions`,
        { action: 'NOTE', reason: 'Forged attempt', note: 'Forged note' },
      ],
      [
        'POST',
        `/api/admin/users/${target.publicRef}/reveal`,
        { field: 'dateOfBirth', reason: 'Forged reveal attempt', code: '123456' },
      ],
      ['POST', `/api/admin/reports/${UUID_ZERO}/transition`, { status: 'UNDER_REVIEW' }],
      ['POST', `/api/admin/feedback/${UUID_ZERO}/transition`, { status: 'ARCHIVED' }],
      ['POST', `/api/admin/penalties/${UUID_ZERO}/lift`, { reason: 'Forged lift attempt' }],
      [
        'POST',
        `/api/admin/appeals/${UUID_ZERO}/resolve`,
        { decision: 'GRANTED', resolutionNote: 'Forged decision' },
      ],
    ]

    const identities: Array<[string, string | undefined]> = [
      ['anonymous', undefined],
      ['guest', guest.cookieHeader],
      ['member', plain.cookie],
      ['owner member session', owner.cookie],
      ['forged admin cookie', forgedAdmin],
      ['revoked/unknown admin cookie', revoked],
    ]

    for (const [label, cookie] of identities) {
      for (const [method, path, body] of routes) {
        const result = await api(method, path, {
          ...(cookie ? { cookie } : {}),
          ...(body !== undefined ? { body } : {}),
        })
        expect(result.status, `${label} ${method} ${path}`).toBe(401)
        expect(errorOf(result.body).code, `${label} ${method} ${path}`).toBe('UNAUTHORIZED')
      }
    }

    // None of those probes wrote anything.
    expect(await prisma.adminAuditLog.count({ where: { action: 'admin.user.note' } })).toBe(0)
    expect(await prisma.adminAuditLog.count({ where: { action: 'admin.user.reveal' } })).toBe(0)
    const untouched = await prisma.user.findUniqueOrThrow({ where: { id: target.id } })
    expect(untouched.status).toBe('ACTIVE')

    // The verified owner passes the same gate.
    const allowed = await api('GET', '/api/admin/users', { cookie: adminC2 })
    expect(allowed.status, allowed.text).toBe(200)
  })

  it('enforces the CSRF client header and trusted origin on admin mutations, even for the owner', async () => {
    const noHeader = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'NOTE', reason: 'CSRF probe', note: 'Should not be written' },
      csrf: false,
    })
    expect(noHeader.status, noHeader.text).toBe(403)
    expect(errorOf(noHeader.body).code).toBe('FORBIDDEN')

    const badOrigin = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'NOTE', reason: 'CSRF probe', note: 'Should not be written' },
      origin: 'https://evil.example',
    })
    expect(badOrigin.status, badOrigin.text).toBe(403)

    const noHeaderLogout = await api('POST', '/api/admin/auth/logout', {
      cookie: adminC2,
      csrf: false,
    })
    expect(noHeaderLogout.status).toBe(403)
    // The session was not logged out by the refused request.
    expect((await api('GET', '/api/admin/auth/session', { cookie: adminC2 })).status).toBe(200)
    expect(await prisma.adminAuditLog.count({ where: { action: 'admin.user.note' } })).toBe(0)
  })

  it('explains validation failures for admin payloads and refuses unknown routes', async () => {
    const badAction = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'PROMOTE_TO_OWNER', reason: 'Trying to escalate' },
    })
    expect(badAction.status).toBe(400)
    expect(errorOf(badAction.body).code).toBe('VALIDATION_ERROR')

    const suspendWithoutDuration = await api(
      'POST',
      `/api/admin/users/${target.publicRef}/actions`,
      { cookie: adminC2, body: { action: 'SUSPEND', reason: 'Missing duration' } },
    )
    expect(suspendWithoutDuration.status).toBe(400)
    expect(suspendWithoutDuration.text).toContain('Choose how long this sanction lasts')

    const unknownFilter = await api('GET', '/api/admin/users?status=NOPE', { cookie: adminC2 })
    expect(unknownFilter.status).toBe(400)
    const unknownFeedbackRating = await api('GET', '/api/admin/feedback?rating=9', {
      cookie: adminC2,
    })
    expect(unknownFeedbackRating.status).toBe(400)
    const missingUser = await api('GET', `/api/admin/users/${UUID_ZERO}`, { cookie: adminC2 })
    expect(missingUser.status).toBe(404)
    const missingRoute = await api('GET', '/api/admin/does-not-exist', { cookie: adminC2 })
    expect(missingRoute.status).toBe(404)
  })

  it('lets only sockets with a live admin session subscribe to console hints, and purges them on logout', async () => {
    // Anonymous, guest, member and owner-member sockets are all refused.
    for (const [label, cookie] of [
      ['anonymous', undefined],
      ['guest', guest.cookieHeader],
      ['member', target.cookie],
      ['owner member session', owner.cookie],
      ['forged admin cookie', `gc_admin=${'e'.repeat(43)}`],
    ] as const) {
      const socket = await connectSocket(cookie)
      const ack = await subscribe(socket)
      expect(ack['ok'], label).toBe(false)
      expect(rec(ack['error'])['code'], label).toBe('UNAUTHORIZED')
      socket.close()
    }

    const updates: Array<{ kind: string; at: string }> = []
    const adminSocket = await connectSocket(adminA1)
    adminSocket.on('admin:update', (payload: unknown) => {
      const event = rec(payload)
      updates.push({ kind: String(event['kind']), at: String(event['at']) })
    })
    const ack = await subscribe(adminSocket)
    expect(ack['ok'], JSON.stringify(ack)).toBe(true)
    expect(rec(ack['data'])['subscribed']).toBe(true)

    // A console mutation produces a content-free hint with only kind + at.
    const note = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'NOTE', reason: 'First contact', note: 'Member asked about clubs.' },
    })
    expect(note.status, note.text).toBe(200)
    const userHint = await waitFor('users hint', () =>
      updates.find((event) => event.kind === 'users'),
    )
    expect(Object.keys(userHint).sort()).toEqual(['at', 'kind'])
    expect(Number.isNaN(Date.parse(userHint.at))).toBe(false)
    expect(JSON.stringify(updates)).not.toContain(target.nickname)
    expect(JSON.stringify(updates)).not.toContain('clubs')

    // Logging the socket's session out purges it from the console room.
    const logout = await api('POST', '/api/admin/auth/logout', { cookie: adminA1 })
    expect(logout.status).toBe(200)
    expect((await api('GET', '/api/admin/auth/session', { cookie: adminA1 })).status).toBe(401)
    await sleep(300)
    const countAfterLogout = updates.length

    const secondNote = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'NOTE', reason: 'Second contact', note: 'Follow-up booked.' },
    })
    expect(secondNote.status, secondNote.text).toBe(200)
    // The still-valid session gets its hint; the purged socket gets nothing.
    const freshSocket = await connectSocket(adminC2)
    const freshUpdates: string[] = []
    freshSocket.on('admin:update', (payload: unknown) =>
      freshUpdates.push(String(rec(payload)['kind'])),
    )
    expect((await subscribe(freshSocket))['ok']).toBe(true)
    await waitFor(
      'fresh socket users hint',
      async () => {
        await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
          cookie: adminC2,
          body: { action: 'NOTE', reason: 'Hint probe', note: 'Probe note.' },
        })
        await sleep(60)
        return freshUpdates.includes('users')
      },
      5000,
    )
    await sleep(250)
    expect(updates.length).toBe(countAfterLogout)
    expect(updates.filter((event) => event.kind === 'users')).toHaveLength(1)
    adminSocket.close()
    freshSocket.close()
  })
})

// ===========================================================================
// 3. P20.03 - user directory, detail, masked fields and audited reveal
// ===========================================================================

describe('owner user directory, detail and audited reveal (P20.03)', () => {
  it('searches, filters and paginates the directory, and lists universities for the filter', async () => {
    const universities = await api('GET', '/api/admin/users/universities', { cookie: adminC2 })
    expect(universities.status, universities.text).toBe(200)
    const options = universities.body as unknown as Body[]
    expect(Array.isArray(options)).toBe(true)
    expect(options.length).toBeGreaterThan(3)
    const northSouth = options.find((option) => rec(option)['slug'] === 'north-south-university')
    expect(northSouth).toBeTruthy()
    expect(JSON.stringify(options)).not.toContain('password')

    // Search by the unique nickname.
    const search = await api('GET', `/api/admin/users?q=${encodeURIComponent(target.nickname)}`, {
      cookie: adminC2,
    })
    expect(search.status, search.text).toBe(200)
    const found = itemsOf(search.body)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      publicRef: target.publicRef,
      handle: target.handle,
      nickname: target.nickname,
      status: 'ACTIVE',
      role: 'member',
    })
    expect(
      rec(found[0]?.['universityName'])['shortName'] ?? found[0]?.['universityShort'],
    ).toBeTruthy()
    // Summary payloads carry no credentials or session tokens.
    const sessionToken = (target.cookie.split('=')[1] ?? '').trim()
    expect(search.text).not.toContain(sessionToken)
    expect(search.text).not.toContain('argon2')
    expect(search.text).not.toContain('passwordHash')
    expect(search.text).not.toContain(target.password)

    // University filter.
    const byUniversity = await api(
      'GET',
      '/api/admin/users?university=north-south-university&limit=50',
      { cookie: adminC2 },
    )
    expect(byUniversity.status, byUniversity.text).toBe(200)
    const sameUniversity = itemsOf(byUniversity.body)
    expect(sameUniversity.length).toBeGreaterThanOrEqual(4)
    for (const item of sameUniversity) {
      expect(item['universityName']).toBe(found[0]?.['universityName'])
    }

    // Pagination walks every member exactly once with a stable cursor.
    const seen: string[] = []
    let cursor: string | null = null
    for (let page = 0; page < 30; page += 1) {
      const query: string = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2'
      const list = await api('GET', `/api/admin/users${query}`, { cookie: adminC2 })
      expect(list.status, list.text).toBe(200)
      const pageItems = itemsOf(list.body)
      expect(pageItems.length).toBeLessThanOrEqual(2)
      for (const item of pageItems) seen.push(String(item['publicRef']))
      cursor = (rec(list.body)['nextCursor'] as string | null) ?? null
      if (!cursor) break
    }
    const totalUsers = await prisma.user.count()
    expect(totalUsers).toBeGreaterThanOrEqual(4)
    expect(seen.length).toBe(totalUsers)
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen).toContain(target.publicRef)
    expect(seen).toContain(owner.publicRef)
    const ownerRow = await api('GET', `/api/admin/users?q=${encodeURIComponent(owner.nickname)}`, {
      cookie: adminC2,
    })
    expect(itemsOf(ownerRow.body)[0]?.['role']).toBe('owner')

    // Invalid pagination parameters are refused, never silently reinterpreted.
    const badLimit = await api('GET', '/api/admin/users?limit=500', { cookie: adminC2 })
    expect(badLimit.status).toBe(400)
    const badCursor = await api('GET', '/api/admin/users?cursor=not-a-valid-cursor', {
      cookie: adminC2,
    })
    expect(badCursor.status, badCursor.text).toBe(400)
  })

  it('returns masked personal fields and no secrets in the member detail', async () => {
    const detail = await api('GET', `/api/admin/users/${target.publicRef}`, { cookie: adminC2 })
    expect(detail.status, detail.text).toBe(200)
    const body = rec(detail.body)
    expect(rec(body['user'])).toMatchObject({
      publicRef: target.publicRef,
      handle: target.handle,
      nickname: target.nickname,
      status: 'ACTIVE',
      createdAt: expect.any(String) as unknown,
    })
    const personal = rec(body['personal'])
    expect(rec(personal['dateOfBirth'])).toMatchObject({ revealed: false })
    expect(rec(personal['gender'])).toMatchObject({ revealed: false })
    expect(String(rec(personal['dateOfBirth'])['masked'])).not.toContain('2003')
    expect(String(rec(personal['dateOfBirth'])['masked'])).not.toContain('08')
    expect(String(rec(personal['gender'])['masked'])).not.toContain('Male')
    // Interests, hobby tags and creation dates are present.
    expect(Array.isArray(body['interests'])).toBe(true)
    expect((body['interests'] as Body[]).map((entry) => entry['slug'])).toEqual(
      expect.arrayContaining(['gaming', 'music', 'anime']),
    )
    const hobbies = body['hobbies'] as Body[]
    expect(hobbies.some((entry) => String(entry['label']).toLowerCase().includes('garden'))).toBe(
      true,
    )
    expect(typeof body['profileCreatedAt']).toBe('string')
    // Members can now be deleted on owner confirmation; the detail carries the explanation.
    expect(body['deletion']).toMatchObject({ available: true })
    expect(String(rec(body['deletion'])['note']).length).toBeGreaterThan(10)
    expect(Array.isArray(body['auditTrail'])).toBe(true)

    // Explicit non-disclosure checks on the raw payload.
    const sessionToken = (target.cookie.split('=')[1] ?? '').trim()
    for (const forbidden of [
      target.password,
      sessionToken,
      'Biryani',
      'argon2',
      'passwordHash',
      'recoveryAnswer',
      'gc_session',
      '2003-08-14',
    ]) {
      expect(detail.text, `detail must not contain ${forbidden}`).not.toContain(forbidden)
    }
    expect(Object.keys(rec(body['user'])).sort()).toEqual(
      [
        'avatarKey',
        'createdAt',
        'departmentName',
        'departmentShort',
        'handle',
        'nickname',
        'publicRef',
        'role',
        'status',
        'tag',
        'universityName',
        'universityShort',
      ].sort(),
    )
  })

  it('requires fresh MFA before high-impact actions and audits each justified reveal without the value', async () => {
    // Not reauthenticated yet: a suspension without a code is refused.
    const blocked = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'SUSPEND', reason: 'Pre-window probe', durationSeconds: 900 },
    })
    expect(blocked.status, blocked.text).toBe(403)
    expect(errorOf(blocked.body).code).toBe('REAUTH_REQUIRED')
    expect(rec(blocked.body)['error']).toMatchObject({ message: expect.any(String) as unknown })
    expect(await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).toMatchObject({
      status: 'ACTIVE',
    })

    // A wrong code is refused and does not open the window.
    const wrongCode = await api('POST', `/api/admin/users/${target.publicRef}/reveal`, {
      cookie: adminC2,
      body: { field: 'dateOfBirth', reason: 'Verifying age on a safety report', code: '000000' },
    })
    expect(wrongCode.status, wrongCode.text).toBe(401)
    const sessionAfterWrong = await api('GET', '/api/admin/auth/session', { cookie: adminC2 })
    expect(rec(sessionAfterWrong.body)['reauthenticatedUntil']).toBeNull()

    // Missing code is a validation error (the reveal contract always asks for it).
    const noCode = await api('POST', `/api/admin/users/${target.publicRef}/reveal`, {
      cookie: adminC2,
      body: { field: 'gender', reason: 'Verifying gender on a safety report' },
    })
    expect(noCode.status).toBe(400)

    // Correct code: reveals one field, opens the window, consumes the code.
    const reason = 'Verifying date of birth on safety report R-2041'
    const reveal = await api('POST', `/api/admin/users/${target.publicRef}/reveal`, {
      cookie: adminC2,
      body: { field: 'dateOfBirth', reason, code: adminCode },
    })
    expect(reveal.status, reveal.text).toBe(200)
    expect(reveal.body).toEqual({ field: 'dateOfBirth', value: '2003-08-14' })

    // The same code cannot be replayed for a second reveal.
    const replayCode = await api('POST', `/api/admin/users/${target.publicRef}/reveal`, {
      cookie: adminC2,
      body: { field: 'gender', reason: 'Second reveal with a used code', code: adminCode },
    })
    expect(replayCode.status, replayCode.text).toBe(401)

    const sessionAfter = await api('GET', '/api/admin/auth/session', { cookie: adminC2 })
    expect(typeof rec(sessionAfter.body)['reauthenticatedUntil']).toBe('string')
    expect(rec(sessionAfter.body)['recoveryCodesRemaining']).toBe(8)

    // The reveal is on record with actor, target, reason and time - not the value.
    const audits = await prisma.adminAuditLog.findMany({
      where: { action: 'admin.user.reveal', targetType: 'user', targetRef: target.publicRef },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      actorUserId: owner.id,
      targetType: 'user',
      targetRef: target.publicRef,
    })
    expect(audits[0]?.reason).toBe(`dateOfBirth: ${reason}`)
    expect(audits[0]?.createdAt).toBeInstanceOf(Date)
    expect(JSON.stringify(audits)).not.toContain('2003-08-14')

    // The detail payload stays masked for every later reader; the reveal is
    // only the one-off response and the audit row.
    const detail = await api('GET', `/api/admin/users/${target.publicRef}`, { cookie: adminC2 })
    expect(rec(rec(rec(detail.body)['personal'])['dateOfBirth'])['revealed']).toBe(false)
    const trail = rec(detail.body)['auditTrail'] as Body[]
    const revealEntry = trail.find((entry) => entry['action'] === 'admin.user.reveal')
    expect(revealEntry).toMatchObject({
      action: 'admin.user.reveal',
      targetType: 'user',
      targetRef: target.publicRef,
      actorLabel: expect.any(String) as unknown,
    })
    expect(Object.keys(rec(revealEntry)).sort()).toEqual(
      ['action', 'actorLabel', 'createdAt', 'id', 'reason', 'targetRef', 'targetType'].sort(),
    )
    expect(JSON.stringify(trail)).not.toContain('2003-08-14')

    // Any audit rows in the whole table are free of secret material.
    const allAudits = await prisma.adminAuditLog.findMany()
    const auditText = JSON.stringify(allAudits)
    expect(auditText).not.toContain(enrolment.secret)
    expect(auditText).not.toContain('MuddyPass')
    expect(auditText).not.toContain(target.password)
    expect(auditText).not.toContain('Biryani')
  })
})

// ===========================================================================
// 4. P20.04 - sanctions, restoration, lockout protection and immediate effect
// ===========================================================================

describe('moderation actions, owner protection and immediate enforcement (P20.04)', () => {
  let socketRevocations: Array<{ reason?: string; at?: string }> = []

  it('records internal notes and warnings without sanctioning the member', async () => {
    const note = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: {
        action: 'NOTE',
        reason: 'Context from a friend',
        note: 'Reports may be retaliatory.',
      },
    })
    expect(note.status, note.text).toBe(200)
    expect(note.body).toMatchObject({ status: 'ACTIVE', message: 'Internal note added.' })
    expect(rec(note.body)['user']).toMatchObject({ publicRef: target.publicRef, status: 'ACTIVE' })

    const warn = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'WARN', reason: 'Off-topic messages after a first reminder' },
    })
    expect(warn.status, warn.text).toBe(200)
    expect(warn.body).toMatchObject({ status: 'ACTIVE', message: 'Warning recorded.' })

    const detail = await api('GET', `/api/admin/users/${target.publicRef}`, { cookie: adminC2 })
    const history = rec(detail.body)['moderationHistory'] as Body[]
    const rules = history.map((entry) => entry['ruleCode'])
    expect(rules).toEqual(expect.arrayContaining(['OWNER_NOTE', 'OWNER_WARNING']))
    const warning = history.find((entry) => entry['ruleCode'] === 'OWNER_WARNING')
    expect(warning).toMatchObject({ action: 'WARNING', source: 'OWNER' })
    expect(rec(detail.body)['user']).toMatchObject({ status: 'ACTIVE' })
    expect(rec(detail.body)['activePenalty']).toBeNull()

    // The warnings were audited with actor, target, reason and timestamp.
    const audits = await prisma.adminAuditLog.findMany({
      where: {
        action: { in: ['admin.user.note', 'admin.user.warn'] },
        targetType: 'user',
        targetRef: target.publicRef,
        reason: { in: ['Context from a friend', 'Off-topic messages after a first reminder'] },
      },
      orderBy: { createdAt: 'asc' },
    })
    expect(audits.map((entry) => entry.action)).toEqual(['admin.user.note', 'admin.user.warn'])
    expect(audits[1]).toMatchObject({
      actorUserId: owner.id,
      reason: 'Off-topic messages after a first reminder',
    })
    // Every note/warning row on record carries actor, target, reason and time.
    const allNotes = await prisma.adminAuditLog.findMany({
      where: {
        action: { in: ['admin.user.note', 'admin.user.warn'] },
        targetRef: target.publicRef,
      },
    })
    expect(allNotes.length).toBeGreaterThanOrEqual(2)
    for (const entry of allNotes) {
      expect(entry.actorUserId).toBe(owner.id)
      expect(entry.targetType).toBe('user')
      expect(entry.reason).toBeTruthy()
      expect(entry.createdAt).toBeInstanceOf(Date)
    }
  })

  it('protects the owner from every action and deletion, and rejects a second owner in the database', async () => {
    for (const action of [
      'WARN',
      'SUSPEND',
      'BAN_TIMED',
      'BAN_PERMANENT',
      'RESTORE',
      'DELETE',
    ] as const) {
      const attempt = await api('POST', `/api/admin/users/${owner.publicRef}/actions`, {
        cookie: adminC2,
        body: {
          action,
          reason: 'Attempting to act on the owner',
          ...(action === 'SUSPEND' || action === 'BAN_TIMED' ? { durationSeconds: 900 } : {}),
        },
      })
      expect(attempt.status, `${action} on owner`).toBe(409)
      expect(errorOf(attempt.body).code, `${action} on owner`).toBe('OWNER_PROTECTED')
    }
    const ownerRow = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })
    expect(ownerRow).toMatchObject({ role: 'OWNER', status: 'ACTIVE', ownerSlot: true })
    // Only the owner may be listed with role owner.
    expect(await prisma.user.count({ where: { role: 'OWNER' } })).toBe(1)

    // A second owner cannot be created by a direct database update either.
    const promoteOther = await prisma
      .$executeRawUnsafe(
        `UPDATE users SET role = 'OWNER', owner_slot = TRUE WHERE id = $1::uuid`,
        target.id,
      )
      .then(
        () => null,
        (error: unknown) => error,
      )
    expect(promoteOther, 'second owner must be rejected by the database').toBeTruthy()
    // Nor can the owner slot flag be set on another member, nor a role without the slot.
    const slotOnly = await prisma
      .$executeRawUnsafe(`UPDATE users SET owner_slot = TRUE WHERE id = $1::uuid`, target.id)
      .then(
        () => null,
        (error: unknown) => error,
      )
    expect(slotOnly).toBeTruthy()
    const roleOnly = await prisma
      .$executeRawUnsafe(`UPDATE users SET role = 'OWNER' WHERE id = $1::uuid`, target.id)
      .then(
        () => null,
        (error: unknown) => error,
      )
    expect(roleOnly).toBeTruthy()
    expect(await prisma.user.count({ where: { role: 'OWNER' } })).toBe(1)
    expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).role).toBe('MEMBER')
  })

  it('deletes a member account on owner confirmation (MFA-gated), evicts its socket and keeps a content-free audit record', async () => {
    const doomed = await createMember('DoomedDiba')

    // The detail offers confirmed deletion for members and never for the owner.
    const memberDetail = await api('GET', `/api/admin/users/${doomed.publicRef}`, {
      cookie: adminC2,
    })
    expect(memberDetail.status, memberDetail.text).toBe(200)
    expect(rec(memberDetail.body)['deletion']).toMatchObject({ available: true })
    const ownerDetail = await api('GET', `/api/admin/users/${owner.publicRef}`, {
      cookie: adminC2,
    })
    expect(ownerDetail.status, ownerDetail.text).toBe(200)
    expect(rec(ownerDetail.body)['deletion']).toMatchObject({ available: false })
    const ownerDelete = await api('POST', `/api/admin/users/${owner.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'DELETE', reason: 'Owner self deletion attempt' },
    })
    expect(ownerDelete.status, ownerDelete.text).toBe(409)
    expect(errorOf(ownerDelete.body).code).toBe('OWNER_PROTECTED')
    expect(await prisma.user.findUnique({ where: { id: owner.id } })).not.toBeNull()

    // A fresh owner session (signed in with an unused recovery code) has no
    // recent re-authentication window.
    const freshLogin = await adminLogin(
      owner.handle,
      owner.password,
      enrolment.recoveryCodes[5] ?? '',
    )
    expect(freshLogin.status, freshLogin.text).toBe(200)
    const freshAdmin = adminCookieOf(freshLogin)
    const doomedSocket = await connectSocket(doomed.cookie)
    const reasons: string[] = []
    doomedSocket.on('session:revoked', (payload: unknown) =>
      reasons.push(String(rec(payload)['reason'])),
    )

    // Without an MFA code the request is refused and nothing is deleted.
    const noMfa = await api('POST', `/api/admin/users/${doomed.publicRef}/actions`, {
      cookie: freshAdmin,
      body: { action: 'DELETE', reason: 'Member asked for confirmed account deletion' },
    })
    expect(noMfa.status, noMfa.text).toBe(403)
    expect(errorOf(noMfa.body).code).toBe('REAUTH_REQUIRED')
    expect(await prisma.user.findUnique({ where: { id: doomed.id } })).not.toBeNull()

    const deletion = await api('POST', `/api/admin/users/${doomed.publicRef}/actions`, {
      cookie: freshAdmin,
      body: {
        action: 'DELETE',
        reason: 'Member asked for confirmed account deletion',
        code: enrolment.recoveryCodes[6] ?? '',
      },
    })
    expect(deletion.status, deletion.text).toBe(200)
    expect(rec(deletion.body)).toMatchObject({
      user: null,
      status: null,
      message: 'Account permanently deleted.',
    })

    // The account, its sessions and its profile rows are gone.
    expect(await prisma.user.findUnique({ where: { id: doomed.id } })).toBeNull()
    expect(await prisma.profile.count({ where: { userId: doomed.id } })).toBe(0)
    expect(await prisma.session.count({ where: { userId: doomed.id } })).toBe(0)

    // The live socket is told, disconnected, and the old cookie resolves as anonymous.
    await waitFor('session:revoked on the deleted socket', () => reasons.length > 0, 5000)
    expect(reasons[0]).toBe('deleted')
    await waitFor('deleted socket disconnect', () => doomedSocket.disconnected, 5000)
    const stale = await api('GET', '/api/auth/session', { cookie: doomed.cookie })
    expect(stale.status).toBe(200)
    expect(rec(stale.body)['role']).toBe('anonymous')

    // Append-only audit trail: actor and reason recorded, addressable by the old public ref.
    const auditRows = await prisma.adminAuditLog.findMany({
      where: { action: 'admin.user.delete', targetRef: doomed.publicRef },
    })
    expect(auditRows).toHaveLength(1)
    expect(auditRows[0]?.actorUserId).toBe(owner.id)
    expect(auditRows[0]?.reason).toBe('Member asked for confirmed account deletion')
    const denied = await prisma.adminAuditLog.count({
      where: { action: 'admin.user.delete_denied' },
    })
    expect(denied).toBe(0)

    const missing = await api('GET', `/api/admin/users/${doomed.publicRef}`, { cookie: adminC2 })
    expect(missing.status, missing.text).toBe(404)

    // Hand the fresh session back unused so the later throttling checks keep their exact counts.
    const logout = await api('POST', '/api/admin/auth/logout', { cookie: freshAdmin })
    expect(logout.status, logout.text).toBe(200)
  })

  it('suspends a member: sessions and live sockets end at once, the penalty appears in the queue, and lifting restores the account', async () => {
    const memberSocket = await connectSocket(target.cookie)
    socketRevocations = []
    memberSocket.on('session:revoked', (payload: unknown) =>
      socketRevocations.push(rec(payload) as { reason?: string }),
    )

    const suspend = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: {
        action: 'SUSPEND',
        reason: 'Repeated harassment after a warning',
        durationSeconds: 900,
      },
    })
    expect(suspend.status, suspend.text).toBe(200)
    expect(suspend.body).toMatchObject({ status: 'SUSPENDED', message: 'Account suspended.' })
    expect(rec(suspend.body)['user']).toMatchObject({
      publicRef: target.publicRef,
      status: 'SUSPENDED',
    })

    // The live socket is told and closed; the HTTP session resolves as anonymous.
    await waitFor(
      'session:revoked on the suspended socket',
      () => socketRevocations.length > 0,
      5000,
    )
    expect(socketRevocations[0]?.reason).toBe('suspended')
    await waitFor('suspended socket disconnect', () => memberSocket.disconnected, 5000)
    const staleSession = await api('GET', '/api/auth/session', { cookie: target.cookie })
    expect(staleSession.status).toBe(200)
    expect(rec(staleSession.body)['role']).toBe('anonymous')
    const memberLogin = await api('POST', '/api/auth/login', {
      body: { handle: target.handle, password: target.password, rememberMe: false },
    })
    expect(memberLogin.status, memberLogin.text).toBe(401)

    // Every session row of the member is revoked in the database.
    expect(await prisma.session.count({ where: { userId: target.id, revokedAt: null } })).toBe(0)

    // The queue lists the active penalty with reason, kind and remaining time.
    const active = await api(
      'GET',
      `/api/admin/penalties?tab=active&q=${encodeURIComponent(target.nickname)}`,
      { cookie: adminC2 },
    )
    expect(active.status, active.text).toBe(200)
    const penaltyRow = itemsOf(active.body).find(
      (row) => rec(row['user'])['publicRef'] === target.publicRef,
    )
    expect(penaltyRow).toBeTruthy()
    expect(penaltyRow).toMatchObject({
      kind: 'suspension',
      permanent: false,
      reason: 'Repeated harassment after a warning',
      ruleCode: 'OWNER_SUSPENSION',
      liftedAt: null,
      appeal: null,
    })
    expect(Number(penaltyRow?.['violations'])).toBeGreaterThanOrEqual(1)
    const penaltyRef = String(penaltyRow?.['publicRef'])
    const expiresAt = Date.parse(String(penaltyRow?.['expiresAt']))
    const startsAt = Date.parse(String(penaltyRow?.['startsAt']))
    expect(expiresAt - startsAt).toBe(900_000)

    const detail = await api('GET', `/api/admin/penalties/${penaltyRef}`, { cookie: adminC2 })
    expect(detail.status, detail.text).toBe(200)
    expect(rec(detail.body)).toMatchObject({ publicRef: penaltyRef, canLift: true })
    expect(Array.isArray(rec(detail.body)['auditTrail'])).toBe(true)

    // Status filter shows the suspended member; detail shows the active penalty.
    const suspended = await api('GET', '/api/admin/users?status=SUSPENDED&limit=50', {
      cookie: adminC2,
    })
    expect(itemsOf(suspended.body).map((row) => row['publicRef'])).toContain(target.publicRef)
    for (const row of itemsOf(suspended.body)) expect(row['status']).toBe('SUSPENDED')
    const userDetail = await api('GET', `/api/admin/users/${target.publicRef}`, { cookie: adminC2 })
    expect(rec(rec(userDetail.body)['activePenalty'])).toMatchObject({
      publicRef: penaltyRef,
      kind: 'suspension',
    })

    // Early removal with an explicit reason restores the account.
    const lift = await api('POST', `/api/admin/penalties/${penaltyRef}/lift`, {
      cookie: adminC2,
      body: { reason: 'Warning was enough; lifting after review' },
    })
    expect(lift.status, lift.text).toBe(200)
    expect(rec(lift.body)['message']).toBe('Penalty lifted and account restored.')
    expect(rec(rec(lift.body)['penalty'])).toMatchObject({ canLift: false })
    expect(rec(rec(lift.body)['penalty'])['liftedAt']).toEqual(expect.any(String) as unknown)
    const restored = await prisma.user.findUniqueOrThrow({ where: { id: target.id } })
    expect(restored.status).toBe('ACTIVE')

    const liftAgain = await api('POST', `/api/admin/penalties/${penaltyRef}/lift`, {
      cookie: adminC2,
      body: { reason: 'Trying to lift the same penalty twice' },
    })
    expect(liftAgain.status).toBe(409)

    // The member can sign in again and lands in the history tab, not active.
    const relogin = await api('POST', '/api/auth/login', {
      body: { handle: target.handle, password: target.password, rememberMe: false },
    })
    expect(relogin.status, relogin.text).toBe(200)
    target.cookie = cookiePair(relogin.cookies, 'gc_session') ?? target.cookie
    const activeAfter = await api('GET', '/api/admin/penalties?tab=active&limit=50', {
      cookie: adminC2,
    })
    expect(itemsOf(activeAfter.body).map((row) => row['publicRef'])).not.toContain(penaltyRef)
    const history = await api('GET', '/api/admin/penalties?tab=history&limit=50', {
      cookie: adminC2,
    })
    expect(itemsOf(history.body).map((row) => row['publicRef'])).toContain(penaltyRef)

    const audits = await prisma.adminAuditLog.findMany({
      where: {
        targetRef: { in: [penaltyRef, target.publicRef] },
        action: { startsWith: 'admin.' },
      },
    })
    expect(audits.map((entry) => entry.action)).toEqual(
      expect.arrayContaining(['admin.user.suspend', 'admin.penalty.lift']),
    )
    // The lift is recorded against the penalty with the owner's stated reason,
    // and the audit rows never carry credential or answer material.
    const liftAudit = audits.find((entry) => entry.action === 'admin.penalty.lift')
    expect(liftAudit).toMatchObject({
      actorUserId: owner.id,
      targetType: 'penalty',
      targetRef: penaltyRef,
    })
    expect(liftAudit?.reason).toContain('Warning was enough; lifting after review')
    const auditText = JSON.stringify(audits)
    expect(auditText).not.toContain(target.password)
    expect(auditText).not.toContain('Biryani')
  })

  it('reverses a sanction through an appeal: granting lifts the penalty and restores the member; denying keeps it', async () => {
    // A second suspension, then an appeal recorded against that penalty.
    const suspend = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'SUSPEND', reason: 'Abuse in a live room', durationSeconds: 3600 },
    })
    expect(suspend.status, suspend.text).toBe(200)
    const penalty = await prisma.penalty.findFirstOrThrow({
      where: { userId: target.id, liftedAt: null, source: 'OWNER' },
      orderBy: { createdAt: 'desc' },
    })
    const appeal = await prisma.appeal.create({
      data: {
        penaltyId: penalty.id,
        userId: target.id,
        message: 'The other player started it; please look at the room log again.',
        status: 'OPEN',
      },
      select: { publicRef: true },
    })
    const secondAppeal = await prisma.appeal.create({
      data: {
        penaltyId: penalty.id,
        userId: target.id,
        message: 'Sending a second copy of my appeal in case the first was missed.',
        status: 'OPEN',
      },
      select: { publicRef: true },
    })

    const queue = await api(
      'GET',
      `/api/admin/penalties?tab=appeals&q=${encodeURIComponent(target.nickname)}`,
      { cookie: adminC2 },
    )
    expect(queue.status, queue.text).toBe(200)
    expect(Number(rec(queue.body)['appealsCount'])).toBeGreaterThanOrEqual(2)
    const penaltyDetail = await api('GET', `/api/admin/penalties/${penalty.publicRef}`, {
      cookie: adminC2,
    })
    const appeals = rec(penaltyDetail.body)['appeals'] as Body[]
    const targetAppeal = appeals.find((entry) => entry['publicRef'] === appeal.publicRef)
    expect(targetAppeal).toMatchObject({ status: 'OPEN', penaltyRef: penalty.publicRef })
    expect(targetAppeal?.['message']).toContain('please look at the room log')

    // Validation: a decision needs a real note.
    const tooShort = await api('POST', `/api/admin/appeals/${appeal.publicRef}/resolve`, {
      cookie: adminC2,
      body: { decision: 'GRANTED', resolutionNote: 'ok' },
    })
    expect(tooShort.status).toBe(400)

    // Granting reverses the sanction at once.
    const granted = await api('POST', `/api/admin/appeals/${appeal.publicRef}/resolve`, {
      cookie: adminC2,
      body: { decision: 'GRANTED', resolutionNote: 'Room log shows the other player started it.' },
    })
    expect(granted.status, granted.text).toBe(200)
    const grantedBody = rec(granted.body)
    expect(rec(grantedBody['appeal'])).toMatchObject({
      publicRef: appeal.publicRef,
      status: 'GRANTED',
      resolutionNote: 'Room log shows the other player started it.',
    })
    expect(rec(grantedBody['appeal'])['reviewedAt']).toEqual(expect.any(String) as unknown)
    expect(rec(grantedBody['appeal'])['reviewerLabel']).toEqual(expect.any(String) as unknown)
    expect(rec(grantedBody['penalty'])).toMatchObject({ publicRef: penalty.publicRef })
    expect(rec(grantedBody['penalty'])['liftedAt']).toEqual(expect.any(String) as unknown)
    expect(grantedBody['message']).toBe('Appeal granted; the penalty was lifted.')

    const afterGrant = await prisma.user.findUniqueOrThrow({ where: { id: target.id } })
    expect(afterGrant.status).toBe('ACTIVE')
    const liftedPenalty = await prisma.penalty.findUniqueOrThrow({ where: { id: penalty.id } })
    expect(liftedPenalty.liftedAt).not.toBeNull()
    expect(liftedPenalty.liftedByUserId).toBe(owner.id)

    const resolvedAgain = await api('POST', `/api/admin/appeals/${appeal.publicRef}/resolve`, {
      cookie: adminC2,
      body: { decision: 'DENIED', resolutionNote: 'Trying to overturn a decided appeal.' },
    })
    expect(resolvedAgain.status).toBe(409)

    // Denying the duplicate appeal leaves the (already lifted) penalty alone.
    const denied = await api('POST', `/api/admin/appeals/${secondAppeal.publicRef}/resolve`, {
      cookie: adminC2,
      body: { decision: 'DENIED', resolutionNote: 'Duplicate of the appeal already decided.' },
    })
    expect(denied.status, denied.text).toBe(200)
    expect(rec(denied.body)['appeal']).toMatchObject({ status: 'DENIED' })
    expect(rec(denied.body)['message']).toBe('Appeal denied.')
    expect(rec(rec(denied.body)['penalty'])['liftedAt']).toEqual(expect.any(String) as unknown)

    const audits = await prisma.adminAuditLog.findMany({
      where: {
        action: { in: ['admin.appeal.resolve', 'admin.penalty.lift'] },
        targetRef: { in: [appeal.publicRef, secondAppeal.publicRef, penalty.publicRef] },
      },
    })
    expect(audits.filter((entry) => entry.action === 'admin.appeal.resolve')).toHaveLength(2)
    expect(audits.filter((entry) => entry.action === 'admin.penalty.lift')).toHaveLength(1)
  })

  it('applies timed and permanent bans immediately, expires a timed ban on the server clock, and restores on demand', async () => {
    // Timed ban: 60 seconds in the contract minimum.
    const ban = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'BAN_TIMED', reason: 'Threats against another member', durationSeconds: 60 },
    })
    expect(ban.status, ban.text).toBe(200)
    expect(ban.body).toMatchObject({
      status: 'BANNED',
      message: 'Account banned for the chosen period.',
    })
    const timed = await prisma.penalty.findFirstOrThrow({
      where: { userId: target.id, ruleCode: 'OWNER_BAN_TIMED', liftedAt: null },
      orderBy: { createdAt: 'desc' },
    })
    expect(timed.expiresAt.getTime() - timed.startsAt.getTime()).toBe(60_000)
    expect(await prisma.session.count({ where: { userId: target.id, revokedAt: null } })).toBe(0)

    const bannedList = await api('GET', '/api/admin/penalties?tab=active&limit=50', {
      cookie: adminC2,
    })
    const banRow = itemsOf(bannedList.body).find((row) => row['publicRef'] === timed.publicRef)
    expect(banRow).toMatchObject({ kind: 'ban_timed', permanent: false })

    // Time passes on the server clock (simulated by moving the whole window
    // into the past, keeping expires_at > starts_at as the schema requires):
    // the next owner read expires the timed sanction and records the restore.
    await prisma.penalty.update({
      where: { id: timed.id },
      data: {
        startsAt: new Date(Date.now() - 120_000),
        expiresAt: new Date(Date.now() - 60_000),
      },
    })
    const moved = await prisma.penalty.findUniqueOrThrow({ where: { id: timed.id } })
    expect(moved.expiresAt.getTime()).toBeLessThan(Date.now())
    const afterDeadline = await api('GET', `/api/admin/users/${target.publicRef}`, {
      cookie: adminC2,
    })
    expect(afterDeadline.status, afterDeadline.text).toBe(200)
    expect(rec(afterDeadline.body)['user']).toMatchObject({ status: 'ACTIVE' })
    expect(rec(rec(afterDeadline.body)['user'])['status']).toBe('ACTIVE')
    const history = rec(afterDeadline.body)['moderationHistory'] as Body[]
    expect(
      history.some(
        (entry) => entry['ruleCode'] === 'OWNER_SANCTION_EXPIRED' && entry['source'] === 'SYSTEM',
      ),
    ).toBe(true)
    const expiredUser = await prisma.user.findUniqueOrThrow({ where: { id: target.id } })
    expect(expiredUser.status).toBe('ACTIVE')

    // Permanent ban: flagged permanent with a century-long deadline and BANNED status.
    const permanent = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'BAN_PERMANENT', reason: 'Serious repeated threats after a ban' },
    })
    expect(permanent.status, permanent.text).toBe(200)
    expect(permanent.body).toMatchObject({
      status: 'BANNED',
      message: 'Account permanently banned.',
    })
    const permanentRow = await prisma.penalty.findFirstOrThrow({
      where: { userId: target.id, ruleCode: 'OWNER_BAN_PERMANENT', liftedAt: null },
      orderBy: { createdAt: 'desc' },
    })
    expect(permanentRow.expiresAt.getTime() - permanentRow.startsAt.getTime()).toBeGreaterThan(
      50 * 365 * 24 * 3600 * 1000,
    )
    const detail = await api('GET', `/api/admin/users/${target.publicRef}`, { cookie: adminC2 })
    expect(rec(rec(detail.body)['activePenalty'])).toMatchObject({
      ruleCode: 'OWNER_BAN_PERMANENT',
      kind: 'ban_permanent',
      permanent: true,
    })
    const permanentList = await api(
      'GET',
      `/api/admin/penalties?tab=active&q=${encodeURIComponent(target.nickname)}`,
      { cookie: adminC2 },
    )
    expect(itemsOf(permanentList.body).some((row) => row['permanent'] === true)).toBe(true)

    // A member appeal recorded against the permanent ban does NOT auto-restore.
    const permanentAppeal = await prisma.appeal.create({
      data: {
        penaltyId: permanentRow.id,
        userId: target.id,
        message: 'I am sorry and will not do it again.',
        status: 'OPEN',
      },
      select: { publicRef: true },
    })
    const deny = await api('POST', `/api/admin/appeals/${permanentAppeal.publicRef}/resolve`, {
      cookie: adminC2,
      body: { decision: 'DENIED', resolutionNote: 'Threats continued after the timed ban.' },
    })
    expect(deny.status, deny.text).toBe(200)
    expect(rec(rec(deny.body)['penalty'])['liftedAt']).toBeNull()
    expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).status).toBe(
      'BANNED',
    )

    // Explicit restoration lifts the active owner sanctions and returns the account.
    const restore = await api('POST', `/api/admin/users/${target.publicRef}/actions`, {
      cookie: adminC2,
      body: { action: 'RESTORE', reason: 'Fresh evidence cleared the member' },
    })
    expect(restore.status, restore.text).toBe(200)
    expect(restore.body).toMatchObject({ status: 'ACTIVE', message: 'Account restored.' })
    expect(await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).toMatchObject({
      status: 'ACTIVE',
    })
    const remaining = await prisma.penalty.count({
      where: { userId: target.id, source: 'OWNER', liftedAt: null, expiresAt: { gt: new Date() } },
    })
    expect(remaining).toBe(0)
    const activeNow = await api('GET', '/api/admin/penalties?tab=active&limit=50', {
      cookie: adminC2,
    })
    expect(
      itemsOf(activeNow.body).filter((row) => rec(row['user'])['publicRef'] === target.publicRef),
    ).toHaveLength(0)

    const relogin = await api('POST', '/api/auth/login', {
      body: { handle: target.handle, password: target.password, rememberMe: false },
    })
    expect(relogin.status, relogin.text).toBe(200)
    target.cookie = cookiePair(relogin.cookies, 'gc_session') ?? target.cookie

    // The member's own drawer trail carries the restore; the ban and appeal
    // decisions are on record against the member and their penalty refs.
    const detailAfter = await api('GET', `/api/admin/users/${target.publicRef}`, {
      cookie: adminC2,
    })
    const trail = rec(detailAfter.body)['auditTrail'] as Body[]
    const actions = trail.map((entry) => entry['action'])
    expect(actions).toContain('admin.user.restore')
    const relatedRefs = [
      target.publicRef,
      timed.publicRef,
      permanentRow.publicRef,
      permanentAppeal.publicRef,
    ]
    const recorded = await prisma.adminAuditLog.findMany({
      where: { actorUserId: owner.id, targetRef: { in: relatedRefs } },
    })
    const recordedActions = recorded.map((entry) => entry.action)
    expect(recordedActions).toEqual(
      expect.arrayContaining([
        'admin.user.ban_timed',
        'admin.user.ban_permanent',
        'admin.user.restore',
        'admin.appeal.resolve',
      ]),
    )
    // Audit rows hold no secret or answer material.
    const auditText = JSON.stringify(await prisma.adminAuditLog.findMany())
    for (const forbidden of [
      enrolment.secret,
      owner.password,
      target.password,
      'Biryani',
      'gc_admin=',
    ]) {
      expect(auditText).not.toContain(forbidden)
    }
  })
})

// ===========================================================================
// 5. P20.05 - report and feedback review queues
// ===========================================================================

describe('report and feedback review queues (P20.05)', () => {
  it('reviews reports with evidence, owner notes and forward-only transitions', async () => {
    const evidenceReport = await prisma.report.create({
      data: {
        reporterUserId: bystander.id,
        targetType: 'MEMBER',
        targetUserId: target.id,
        targetRef: target.publicRef,
        category: 'HARASSMENT',
        description: 'Owner console queue report: repeated insults in the room.',
        status: 'PENDING',
        evidence: {
          create: [
            { kind: 'TEXT', content: 'Selected message one that the reporter could see.' },
            { kind: 'MESSAGE_REF', content: 'Selected message two.', sourceRef: 'msg:test-ref-2' },
          ],
        },
      },
      select: { publicRef: true },
    })
    const otherReport = await prisma.report.create({
      data: {
        reporterGuestRef: 'fixture-guest-report-0001',
        targetType: 'MEMBER',
        targetUserId: bystander.id,
        targetRef: bystander.publicRef,
        category: 'SPAM',
        description: 'Owner console queue report: advertising in every room.',
        status: 'PENDING',
      },
      select: { publicRef: true },
    })
    const resolvedReport = await prisma.report.create({
      data: {
        reporterUserId: bystander.id,
        targetType: 'MEMBER',
        targetUserId: target.id,
        targetRef: target.publicRef,
        category: 'OTHER',
        description: 'Already handled before the console opened.',
        status: 'RESOLVED',
        reviewedAt: new Date(),
        resolvedAt: new Date(),
      },
      select: { publicRef: true },
    })

    // Pending tab + search.
    const pending = await api(
      'GET',
      `/api/admin/reports?tab=pending&q=${encodeURIComponent(target.nickname)}`,
      { cookie: adminC2 },
    )
    expect(pending.status, pending.text).toBe(200)
    const pendingItems = itemsOf(pending.body)
    expect(pendingItems.map((row) => row['publicRef'])).toEqual([evidenceReport.publicRef])
    expect(pendingItems[0]).toMatchObject({
      status: 'PENDING',
      category: 'HARASSMENT',
      reason: 'Owner console queue report: repeated insults in the room.',
      targetKind: 'member',
      evidenceCount: 2,
      reporterKind: 'member',
    })
    expect(rec(pendingItems[0]?.['targetProfile'])).toMatchObject({
      publicRef: target.publicRef,
      handle: target.handle,
      nickname: target.nickname,
    })
    // The reporter's raw identifier is never in the row (member ref is publicRef).
    expect(JSON.stringify(pendingItems)).not.toContain(bystander.password)

    const all = await api('GET', '/api/admin/reports?tab=all&limit=50', { cookie: adminC2 })
    expect(all.status, all.text).toBe(200)
    const allRefs = itemsOf(all.body).map((row) => row['publicRef'])
    expect(allRefs).toEqual(
      expect.arrayContaining([
        evidenceReport.publicRef,
        otherReport.publicRef,
        resolvedReport.publicRef,
      ]),
    )
    const resolvedTab = await api('GET', '/api/admin/reports?tab=resolved&limit=50', {
      cookie: adminC2,
    })
    expect(itemsOf(resolvedTab.body).map((row) => row['publicRef'])).toContain(
      resolvedReport.publicRef,
    )
    for (const row of itemsOf(resolvedTab.body)) expect(row['status']).toBe('RESOLVED')
    const dismissedTab = await api('GET', '/api/admin/reports?tab=dismissed&limit=50', {
      cookie: adminC2,
    })
    expect(itemsOf(dismissedTab.body).every((row) => row['status'] === 'DISMISSED')).toBe(true)

    // Detail: only the attached evidence, target summary and history, audit trail.
    const detail = await api('GET', `/api/admin/reports/${evidenceReport.publicRef}`, {
      cookie: adminC2,
    })
    expect(detail.status, detail.text).toBe(200)
    const detailBody = rec(detail.body)
    expect(detailBody['ownerNotes']).toBeNull()
    const evidence = detailBody['evidence'] as Body[]
    expect(evidence).toHaveLength(2)
    // Only the two selected pieces are attached, whatever order they come in.
    expect(evidence.find((entry) => entry['kind'] === 'TEXT')).toMatchObject({
      kind: 'TEXT',
      content: 'Selected message one that the reporter could see.',
      sourceRef: null,
    })
    expect(evidence.find((entry) => entry['kind'] === 'MESSAGE_REF')).toMatchObject({
      kind: 'MESSAGE_REF',
      content: 'Selected message two.',
      sourceRef: 'msg:test-ref-2',
    })
    expect(evidence.every((entry) => typeof entry['createdAt'] === 'string')).toBe(true)
    expect(rec(detailBody['targetSummary'])).toMatchObject({ publicRef: target.publicRef })
    expect(Array.isArray(detailBody['targetHistory'])).toBe(true)
    expect((detailBody['targetHistory'] as Body[]).length).toBeGreaterThan(0)
    expect(Array.isArray(detailBody['auditTrail'])).toBe(true)

    const missing = await api('GET', `/api/admin/reports/${UUID_ZERO}`, { cookie: adminC2 })
    expect(missing.status).toBe(404)

    // Forward-only transitions: PENDING cannot jump straight to RESOLVED.
    const jump = await api('POST', `/api/admin/reports/${evidenceReport.publicRef}/transition`, {
      cookie: adminC2,
      body: { status: 'RESOLVED' },
    })
    expect(jump.status, jump.text).toBe(409)

    // PENDING -> UNDER_REVIEW with owner notes.
    const underReview = await api(
      'POST',
      `/api/admin/reports/${evidenceReport.publicRef}/transition`,
      {
        cookie: adminC2,
        body: { status: 'UNDER_REVIEW', ownerNotes: 'Checking the chat evidence.' },
      },
    )
    expect(underReview.status, underReview.text).toBe(200)
    expect(rec(underReview.body)).toMatchObject({
      status: 'UNDER_REVIEW',
      ownerNotes: 'Checking the chat evidence.',
    })
    expect(rec(underReview.body)['reviewedAt']).toEqual(expect.any(String) as unknown)
    expect(rec(underReview.body)['resolvedAt']).toBeNull()

    const duplicate = await api(
      'POST',
      `/api/admin/reports/${evidenceReport.publicRef}/transition`,
      { cookie: adminC2, body: { status: 'UNDER_REVIEW' } },
    )
    expect(duplicate.status).toBe(409)

    const resolved = await api(
      'POST',
      `/api/admin/reports/${evidenceReport.publicRef}/transition`,
      {
        cookie: adminC2,
        body: {
          status: 'RESOLVED',
          ownerNotes: 'Warning issued; reporter informed in the receipt.',
        },
      },
    )
    expect(resolved.status, resolved.text).toBe(200)
    expect(rec(resolved.body)).toMatchObject({
      status: 'RESOLVED',
      ownerNotes: 'Warning issued; reporter informed in the receipt.',
    })
    expect(rec(resolved.body)['resolvedAt']).toEqual(expect.any(String) as unknown)
    expect(rec(resolved.body)['ownerNotes']).not.toBe('Checking the chat evidence.') // replaced, not appended
    const afterResolved = await api(
      'POST',
      `/api/admin/reports/${evidenceReport.publicRef}/transition`,
      { cookie: adminC2, body: { status: 'DISMISSED' } },
    )
    expect(afterResolved.status).toBe(409)

    const stored = await prisma.report.findUniqueOrThrow({
      where: { publicRef: evidenceReport.publicRef },
    })
    expect(stored.reviewedByUserId).toBe(owner.id)
    expect(stored.reviewedAt).not.toBeNull()
    expect(stored.resolvedAt).not.toBeNull()
    expect(stored.ownerNotes).toBe('Warning issued; reporter informed in the receipt.')

    // A pending report may be dismissed directly.
    const dismiss = await api('POST', `/api/admin/reports/${otherReport.publicRef}/transition`, {
      cookie: adminC2,
      body: { status: 'DISMISSED', ownerNotes: 'No rule broken.' },
    })
    expect(dismiss.status, dismiss.text).toBe(200)
    expect(rec(dismiss.body)).toMatchObject({ status: 'DISMISSED', ownerNotes: 'No rule broken.' })

    const audits = await prisma.adminAuditLog.findMany({
      where: { action: 'admin.report.transition', targetRef: evidenceReport.publicRef },
    })
    expect(audits).toHaveLength(2)
    expect(audits.map((entry) => entry.reason)).toEqual([
      'Status set to UNDER_REVIEW',
      'Status set to RESOLVED',
    ])
    const trail = rec(
      (await api('GET', `/api/admin/reports/${evidenceReport.publicRef}`, { cookie: adminC2 }))
        .body,
    )['auditTrail'] as Body[]
    expect(trail.filter((entry) => entry['action'] === 'admin.report.transition')).toHaveLength(2)
  })

  it('sorts and filters feedback by category, rating and tab, then marks reviewed and archives', async () => {
    const hour = 3600_000
    const now = Date.now()
    const memberFeedback = await prisma.feedback.create({
      data: {
        userId: bystander.id,
        nickname: bystander.nickname,
        rating: 5,
        category: 'GAMES',
        body: 'Chess clock is easy to read on my phone.',
        status: 'NEW',
        createdAt: new Date(now - 3 * hour),
      },
      select: { publicRef: true },
    })
    const guestFeedback = await prisma.feedback.create({
      data: {
        guestRef: 'fixture-guest-feedback-0001',
        nickname: 'Guest',
        rating: 4,
        category: 'BUG_REPORT',
        body: 'Can we get a rematch button right on the results screen?',
        status: 'NEW',
        createdAt: new Date(now - 2 * hour),
      },
      select: { publicRef: true },
    })
    const anonymousFeedback = await prisma.feedback.create({
      data: {
        rating: 4,
        category: 'GAMES',
        body: 'I\u2019d like to pick a different theme for each profile.',
        status: 'NEW',
        createdAt: new Date(now - hour),
      },
      select: { publicRef: true },
    })

    // Inbox: newest first, with author kind and label derived safely.
    const inbox = await api('GET', '/api/admin/feedback?limit=50', { cookie: adminC2 })
    expect(inbox.status, inbox.text).toBe(200)
    const inboxItems = itemsOf(inbox.body)
    const createdTimes = inboxItems.map((row) => Date.parse(String(row['createdAt'])))
    expect(createdTimes).toEqual([...createdTimes].sort((a, b) => b - a))
    expect(inboxItems.every((row) => row['status'] === 'NEW')).toBe(true)

    const memberRow = inboxItems.find((row) => row['publicRef'] === memberFeedback.publicRef)
    expect(memberRow).toMatchObject({
      rating: 5,
      category: 'GAMES',
      authorKind: 'member',
      authorLabel: bystander.nickname,
      authorTag: bystander.handle.split('#')[1],
      reviewedAt: null,
      archivedAt: null,
    })
    const guestRow = inboxItems.find((row) => row['publicRef'] === guestFeedback.publicRef)
    expect(guestRow).toMatchObject({
      rating: 4,
      category: 'BUG_REPORT',
      authorKind: 'guest',
      authorLabel: 'Guest',
      authorTag: null,
    })
    expect(String(guestRow?.['authorRef'])).not.toContain('Guest')
    const anonRow = inboxItems.find((row) => row['publicRef'] === anonymousFeedback.publicRef)
    expect(anonRow).toMatchObject({ rating: 4, authorKind: null, authorLabel: 'Anonymous' })
    expect(anonRow?.['authorRef']).toBeNull()

    // Filters: rating, category and a search query combine.
    const rated = await api('GET', '/api/admin/feedback?rating=4&limit=50', { cookie: adminC2 })
    const ratedRefs = itemsOf(rated.body).map((row) => row['publicRef'])
    expect(ratedRefs).toEqual(
      expect.arrayContaining([guestFeedback.publicRef, anonymousFeedback.publicRef]),
    )
    expect(ratedRefs).not.toContain(memberFeedback.publicRef)
    for (const row of itemsOf(rated.body)) expect(row['rating']).toBe(4)

    const games = await api('GET', '/api/admin/feedback?category=GAMES&limit=50', {
      cookie: adminC2,
    })
    const gamesRefs = itemsOf(games.body).map((row) => row['publicRef'])
    expect(gamesRefs).toEqual(
      expect.arrayContaining([memberFeedback.publicRef, anonymousFeedback.publicRef]),
    )
    expect(gamesRefs).not.toContain(guestFeedback.publicRef)
    for (const row of itemsOf(games.body)) expect(row['category']).toBe('GAMES')

    const combined = await api('GET', '/api/admin/feedback?category=GAMES&rating=4&limit=50', {
      cookie: adminC2,
    })
    expect(itemsOf(combined.body).map((row) => row['publicRef'])).toEqual([
      anonymousFeedback.publicRef,
    ])

    const searched = await api('GET', '/api/admin/feedback?q=rematch', { cookie: adminC2 })
    expect(itemsOf(searched.body).map((row) => row['publicRef'])).toEqual([guestFeedback.publicRef])

    // Pagination: one item per page walks the whole inbox without repeats.
    const paged: string[] = []
    let cursor: string | null = null
    for (let page = 0; page < 30; page += 1) {
      const query: string = cursor ? `?limit=1&cursor=${encodeURIComponent(cursor)}` : '?limit=1'
      const list = await api('GET', `/api/admin/feedback${query}`, { cookie: adminC2 })
      expect(list.status, list.text).toBe(200)
      for (const item of itemsOf(list.body)) paged.push(String(item['publicRef']))
      cursor = (rec(list.body)['nextCursor'] as string | null) ?? null
      if (!cursor) break
    }
    expect(new Set(paged).size).toBe(paged.length)
    expect(paged).toEqual(
      expect.arrayContaining([
        memberFeedback.publicRef,
        guestFeedback.publicRef,
        anonymousFeedback.publicRef,
      ]),
    )

    // Detail → REVIEWED → ARCHIVED, each once.
    const detail = await api('GET', `/api/admin/feedback/${guestFeedback.publicRef}`, {
      cookie: adminC2,
    })
    expect(detail.status, detail.text).toBe(200)
    expect(rec(detail.body)).toMatchObject({ publicRef: guestFeedback.publicRef, status: 'NEW' })
    expect(rec(detail.body)['auditTrail']).toEqual([])

    const archivedDirect = await api(
      'POST',
      `/api/admin/feedback/${anonymousFeedback.publicRef}/transition`,
      {
        cookie: adminC2,
        body: { status: 'ARCHIVED' },
      },
    )
    expect(archivedDirect.status, archivedDirect.text).toBe(200)
    expect(rec(archivedDirect.body)).toMatchObject({ status: 'ARCHIVED' })
    const archivedDirectAt = rec(archivedDirect.body)['archivedAt']
    expect(archivedDirectAt).toEqual(expect.any(String) as unknown)
    // Archiving without a separate review step stamps both marks together.
    expect(rec(archivedDirect.body)['reviewedAt']).toBe(archivedDirectAt)

    const reviewed = await api(
      'POST',
      `/api/admin/feedback/${guestFeedback.publicRef}/transition`,
      {
        cookie: adminC2,
        body: { status: 'REVIEWED' },
      },
    )
    expect(reviewed.status, reviewed.text).toBe(200)
    expect(rec(reviewed.body)).toMatchObject({ status: 'REVIEWED' })
    expect(rec(reviewed.body)['reviewedAt']).toEqual(expect.any(String) as unknown)
    expect(rec(reviewed.body)['archivedAt']).toBeNull()
    expect((rec(reviewed.body)['auditTrail'] as Body[]).map((entry) => entry['action'])).toEqual([
      'admin.feedback.transition',
    ])

    const again = await api('POST', `/api/admin/feedback/${guestFeedback.publicRef}/transition`, {
      cookie: adminC2,
      body: { status: 'REVIEWED' },
    })
    expect(again.status).toBe(409)

    // The member note moves from the inbox to reviewed only.
    const memberReviewed = await api(
      'POST',
      `/api/admin/feedback/${memberFeedback.publicRef}/transition`,
      { cookie: adminC2, body: { status: 'REVIEWED' } },
    )
    expect(memberReviewed.status, memberReviewed.text).toBe(200)
    expect(rec(memberReviewed.body)).toMatchObject({ status: 'REVIEWED' })
    expect(rec(memberReviewed.body)['reviewedAt']).toEqual(expect.any(String) as unknown)
    expect(rec(memberReviewed.body)['archivedAt']).toBeNull()

    const archived = await api(
      'POST',
      `/api/admin/feedback/${guestFeedback.publicRef}/transition`,
      {
        cookie: adminC2,
        body: { status: 'ARCHIVED' },
      },
    )
    expect(archived.status, archived.text).toBe(200)
    expect(rec(archived.body)).toMatchObject({ status: 'ARCHIVED' })
    expect(rec(archived.body)['archivedAt']).toEqual(expect.any(String) as unknown)

    const afterArchive = await api(
      'POST',
      `/api/admin/feedback/${guestFeedback.publicRef}/transition`,
      {
        cookie: adminC2,
        body: { status: 'REVIEWED' },
      },
    )
    expect(afterArchive.status).toBe(409)

    const invalid = await api('POST', `/api/admin/feedback/${guestFeedback.publicRef}/transition`, {
      cookie: adminC2,
      body: { status: 'NEW' },
    })
    expect(invalid.status).toBe(400)

    // Tabs reflect the new states: the three notes ended in three different
    // places and the inbox is empty again.
    const reviewedTab = await api('GET', '/api/admin/feedback?tab=reviewed&limit=50', {
      cookie: adminC2,
    })
    expect(reviewedTab.status, reviewedTab.text).toBe(200)
    const reviewedRefs = itemsOf(reviewedTab.body).map((row) => row['publicRef'])
    expect(reviewedRefs).toEqual([memberFeedback.publicRef])
    expect(reviewedRefs).not.toContain(guestFeedback.publicRef)
    expect(reviewedRefs).not.toContain(anonymousFeedback.publicRef)
    const archivedTab = await api('GET', '/api/admin/feedback?tab=archived&limit=50', {
      cookie: adminC2,
    })
    expect(archivedTab.status, archivedTab.text).toBe(200)
    const archivedRefs = itemsOf(archivedTab.body).map((row) => row['publicRef'])
    expect(archivedRefs).toEqual(
      expect.arrayContaining([guestFeedback.publicRef, anonymousFeedback.publicRef]),
    )
    expect(archivedRefs).not.toContain(memberFeedback.publicRef)
    const inboxAfter = await api('GET', '/api/admin/feedback?limit=50', { cookie: adminC2 })
    expect(inboxAfter.status, inboxAfter.text).toBe(200)
    expect(itemsOf(inboxAfter.body)).toHaveLength(0)

    const stored = await prisma.feedback.findUniqueOrThrow({
      where: { publicRef: guestFeedback.publicRef },
    })
    expect(stored.reviewedByUserId).toBe(owner.id)
    expect(stored.reviewedAt).not.toBeNull()
    expect(stored.archivedAt).not.toBeNull()

    const audits = await prisma.adminAuditLog.findMany({
      where: {
        action: 'admin.feedback.transition',
        targetRef: { in: [guestFeedback.publicRef, anonymousFeedback.publicRef] },
      },
    })
    expect(audits).toHaveLength(3)
    expect(
      audits.every((entry) => entry.actorUserId === owner.id && entry.targetType === 'feedback'),
    ).toBe(true)
  })
})

// ===========================================================================
// 6. Login throttling and lockout (kept last: it locks the owner handle)
// ===========================================================================

describe('owner sign-in throttling (P20.02)', () => {
  it('locks the account handle after five failed attempts and answers 429 even for the right credentials', async () => {
    // Earlier probes in this file failed against this handle, so start from a
    // clean counter: one genuine sign-in clears the handle's failure bucket.
    const unlock = await adminLogin(owner.handle, owner.password, enrolment.recoveryCodes[3] ?? '')
    expect(unlock.status, unlock.text).toBe(200)

    // Five failures: each is a generic 401 and the fifth sets the lock. Every
    // attempt comes from its own address so only the handle bucket is involved.
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const failure = await adminLogin(owner.handle, `WrongPassword${attempt}`, '000000')
      expect(failure.status, `attempt ${attempt}: ${failure.text}`).toBe(401)
      expect(errorOf(failure.body).message).toBe(ADMIN_LOGIN_FAILURE)
      expect(issuedAdminSession(failure.cookies)).toBe(false)
    }

    // The handle is now locked: even the right password + an unused recovery
    // code is answered with 429, and no session is issued.
    const rightCode = enrolment.recoveryCodes[4] ?? ''
    for (let probe = 1; probe <= 2; probe += 1) {
      const locked = await adminLogin(owner.handle, owner.password, rightCode)
      expect(locked.status, locked.text).toBe(429)
      expect(errorOf(locked.body).code).toBe('RATE_LIMITED')
      expect(issuedAdminSession(locked.cookies)).toBe(false)
    }
    // The unused code offered while locked was not consumed: 10 fresh codes;
    // three spent earlier in the file (recovery sign-in, reveal, second login)
    // plus two on the confirmed deletion (P22.01: sign-in and action code) and
    // one on the unlocking sign-in leave 5.
    expect(
      await prisma.ownerRecoveryCode.count({ where: { userId: owner.id, usedAt: null } }),
    ).toBe(5)
    expect(enrolment.recoveryCodes[4]).toBe(rightCode)

    // A different handle is not locked by this account's failures.
    const otherHandle = await adminLogin('Nobody#ZZZZ', 'WrongPassword1', '000000')
    expect(otherHandle.status, otherHandle.text).toBe(401)

    // Existing admin sessions stay valid for reads until they expire or log out.
    const session = await api('GET', '/api/admin/auth/session', { cookie: adminC2 })
    expect(session.status, session.text).toBe(200)
    expect(rec(session.body)).toMatchObject({
      owner: { handle: owner.handle },
      recoveryCodesRemaining: 5,
    })
    expect(Date.parse(String(rec(session.body)['expiresAt']))).toBeGreaterThan(Date.now())
    const sessionUnlocked = await api('GET', '/api/admin/auth/session', {
      cookie: adminCookieOf(unlock),
    })
    expect(sessionUnlocked.status).toBe(200)
  })

  it('throttles one address after twenty sign-in requests across any handles', async () => {
    const ip = '198.51.100.77'
    // This one address spends its own 20-request budget across a different
    // handle each time, so only the address bucket can be the one that trips
    // (a single handle would lock after five failures).
    const handleFor = (attempt: number): string => `Nobody#A${String(attempt).padStart(3, '0')}`
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      const probe = await adminLogin(handleFor(attempt), `WrongPassword${attempt}`, '000000', ip)
      expect(probe.status, `address attempt ${attempt}: ${probe.text}`).toBe(401)
      expect(errorOf(probe.body).message).toBe(ADMIN_LOGIN_FAILURE)
    }
    const overLimit = await adminLogin(handleFor(21), 'WrongPasswordX', '000000', ip)
    expect(overLimit.status, overLimit.text).toBe(429)
    expect(errorOf(overLimit.body).code).toBe('RATE_LIMITED')
    expect(issuedAdminSession(overLimit.cookies)).toBe(false)
    const retryAfter = rec(errorOf(overLimit.body)['details'] ?? {})['retryAfterSeconds']
    expect(typeof retryAfter).toBe('number')
    expect(Number(retryAfter)).toBeGreaterThan(0)

    // Another address is unaffected by that bucket, and the genuine admin
    // sessions opened earlier in this file keep working throughout.
    const elsewhere = await adminLogin('Nobody#CCCC', 'WrongPassword1', '000000', '198.51.100.78')
    expect(elsewhere.status, elsewhere.text).toBe(401)
    expect((await api('GET', '/api/admin/auth/session', { cookie: adminC2 })).status).toBe(200)
    expect(
      await prisma.adminSession.count({
        where: { revokedAt: null, expiresAt: { gt: new Date() } },
      }),
    ).toBe(2)
  }, 120_000)
})

// ===========================================================================
// 7. The real CLI entry point over piped stdio (kept last: it replaces the owner)
// ===========================================================================

describe('real tools/owner-cli.mjs process over piped stdio (P20.01)', () => {
  interface CliRun {
    code: number | null
    stdout: string
    stderr: string
    secret: string | null
    recoveryCodes: string[]
  }

  async function runRealCli(
    argv: string[],
    answers: { password: string; recoveryCode?: string },
  ): Promise<CliRun> {
    const child = spawn(process.execPath, ['tools/owner-cli.mjs', ...argv], {
      cwd: repoRoot,
      env: { ...process.env, DATABASE_URL: database.url, APP_SECRET: baseEnv.APP_SECRET },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let sentPassword = false
    let sentRecovery = false
    let sentCode = false
    const respond = (): void => {
      if (!sentPassword && stdout.includes('Account password: ')) {
        sentPassword = true
        child.stdin.write(`${answers.password}\n`)
      }
      if (answers.recoveryCode && !sentRecovery && stdout.includes('One unused recovery code: ')) {
        sentRecovery = true
        child.stdin.write(`${answers.recoveryCode}\n`)
      }
      if (!sentCode && stdout.includes('Enter the 6-digit code from the authenticator: ')) {
        const secret = /Secret:\s+([A-Z2-7]{32})/.exec(stdout)?.[1]
        if (!secret) throw new Error(`secret not found in CLI output:\n${stdout}`)
        sentCode = true
        child.stdin.write(`${totpCode(secret, Date.now())}\n`)
      }
    }
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
      respond()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    const code = await new Promise<number | null>((done, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error(`CLI timed out: ${argv.join(' ')}\n${stdout}\n${stderr}`))
      }, 40_000)
      child.once('error', reject)
      child.once('exit', (exitCode) => {
        clearTimeout(timer)
        done(exitCode)
      })
    })
    const secret = /Secret:\s+([A-Z2-7]{32})/.exec(stdout)?.[1] ?? null
    const recoveryCodes = [
      ...stdout.matchAll(/^ {2}([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})\s*$/gm),
    ].map((match) => match[1] ?? '')
    return { code, stdout, stderr, secret, recoveryCodes }
  }

  it('provisions, reports status, rotates and recovers through the real script without echoing the password', async () => {
    const cliMember = await createMember('CliOwner')

    const before = await runRealCli(['status'], { password: '' })
    expect(before.code).toBe(0)
    expect(before.stdout).toContain(`Owner: ${owner.handle} (ACTIVE)`)
    expect(before.stdout).toContain('MFA: enrolled')
    expect(before.stdout).not.toContain(enrolment.secret)

    // Help runs without any database work.
    const help = await runRealCli(['help'], { password: '' })
    expect(help.code).toBe(0)
    expect(help.stdout).toContain('getconnected owner CLI')
    expect(help.stdout).not.toContain(baseEnv.APP_SECRET)

    // provision over piped stdin: password → secret shown once → 6-digit code → 10 codes.
    const provision = await runRealCli(['provision', cliMember.handle], {
      password: cliMember.password,
    })
    expect(provision.code, `${provision.stdout}\n${provision.stderr}`).toBe(0)
    expect(provision.stdout).toContain(`Owner provisioned: ${cliMember.handle}`)
    expect(provision.secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(provision.recoveryCodes).toHaveLength(10)
    expect(provision.stdout).not.toContain(cliMember.password)
    expect(provision.stderr).toBe('')

    // The previous owner is an ordinary member again; exactly one owner remains.
    expect(await prisma.user.count({ where: { role: 'OWNER' } })).toBe(1)
    expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).role).toBe('MEMBER')
    expect((await prisma.user.findUniqueOrThrow({ where: { id: cliMember.id } })).role).toBe(
      'OWNER',
    )
    // Signing the new owner in revoked every earlier admin session.
    expect(await prisma.adminSession.count({ where: { revokedAt: null } })).toBe(0)
    expect((await api('GET', '/api/admin/auth/session', { cookie: adminC2 })).status).toBe(401)

    const statusAfter = await runRealCli(['status'], { password: '' })
    expect(statusAfter.code).toBe(0)
    expect(statusAfter.stdout).toContain(`Owner: ${cliMember.handle} (ACTIVE)`)
    expect(statusAfter.stdout).toContain('Unused recovery codes: 10 of 10')
    expect(statusAfter.stdout).toContain('Active admin sessions: 0')
    expect(statusAfter.stdout).not.toContain(provision.secret ?? 'x')

    // rotate: fresh secret and codes, password required again.
    const rotate = await runRealCli(['rotate', cliMember.handle], { password: cliMember.password })
    expect(rotate.code, `${rotate.stdout}\n${rotate.stderr}`).toBe(0)
    expect(rotate.secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(rotate.secret).not.toBe(provision.secret)
    expect(rotate.recoveryCodes).toHaveLength(10)
    expect(rotate.stdout).not.toContain(cliMember.password)

    // recover with one of the printed codes: consumes it and enrols yet again.
    const recover = await runRealCli(['recover', cliMember.handle], {
      password: cliMember.password,
      recoveryCode: rotate.recoveryCodes[3] ?? '',
    })
    expect(recover.code, `${recover.stdout}\n${recover.stderr}`).toBe(0)
    expect(recover.stdout).toContain('Recovery code accepted')
    expect(recover.stdout).toContain(`Owner recovered and re-enrolled: ${cliMember.handle}`)
    expect(recover.secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(recover.secret).not.toBe(rotate.secret)
    expect(recover.recoveryCodes).toHaveLength(10)
    expect(recover.stdout).not.toContain(cliMember.password)

    // Fresh codes replace the old set entirely.
    const afterRecover = await runRealCli(['status'], { password: '' })
    expect(afterRecover.stdout).toContain('Unused recovery codes: 10 of 10')
    expect(
      (await adminLogin(cliMember.handle, cliMember.password, rotate.recoveryCodes[4] ?? ''))
        .status,
    ).toBe(401)

    // The secret printed by the real CLI signs in on the admin API.
    const login = await adminLogin(
      cliMember.handle,
      cliMember.password,
      totpCode(recover.secret ?? '', Date.now()),
    )
    expect(login.status, login.text).toBe(200)
    const adminCookie = adminCookieOf(login)
    const session = await api('GET', '/api/admin/auth/session', { cookie: adminCookie })
    expect(rec(session.body)).toMatchObject({ owner: { handle: cliMember.handle } })
    // And the directory lists exactly one owner.
    const directory = await api('GET', '/api/admin/users?limit=50', { cookie: adminCookie })
    const owners = itemsOf(directory.body).filter((row) => row['role'] === 'owner')
    expect(owners.map((row) => row['handle'])).toEqual([cliMember.handle])

    // Usage errors exit with code 2 and leave the owner alone.
    const usage = await runRealCli(['promote', cliMember.handle], { password: '' })
    expect(usage.code).toBe(2)
    expect(usage.stdout).toContain('Unknown command')
    expect((await prisma.user.findUniqueOrThrow({ where: { id: cliMember.id } })).role).toBe(
      'OWNER',
    )
  }, 180_000)
})
