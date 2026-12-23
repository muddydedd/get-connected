/**
 * Phase 07 acceptance suite: login, recovery and one-time guests
 * (P07.01-P07.05).
 *
 * Runs against a real PostgreSQL server in a throw-away database created by
 * helpers/test-db.ts and the built apps/api/dist/server.js started on a free
 * loopback port (in-process live state, since Redis is optional in dev).
 * The development database is never touched.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { io as ioClient, type Socket } from 'socket.io-client'
import {
  AUTH_RATE_LIMIT_MESSAGE,
  GENERIC_LOGIN_FAILURE,
  GENERIC_RECOVERY_FAILURE,
  GENERIC_RESET_FAILURE,
  SESSION_REMEMBER_SECONDS,
  SESSION_STANDARD_SECONDS,
  parseServerEnv,
  registerResponseSchema,
  resetPasswordResponseSchema,
  type RegisterRequest,
  type RegisterResponse,
  type ResetPasswordResponse,
  type ServerEnv,
} from '@getconnected/contracts'
import {
  createPrismaClient,
  registrationRepository,
  verifySecret,
  type PrismaClient,
} from '@getconnected/db'
import { createIsolatedDatabase, repoRoot, type IsolatedDatabase } from './helpers/test-db.js'
import { verifiedRegistrationIdentity, withVerificationTicket } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv: ServerEnv = parseServerEnv(process.env)

const ORIGIN = 'http://localhost:8080'
const VALID_PASSWORD = 'MuddyPass1'

let database: IsolatedDatabase
let prisma: PrismaClient
let apiProcess: ChildProcess | undefined
let baseUrl = ''
let apiOutput = ''

/** Plaintext secrets submitted through the API; none may reach a log. */
const submittedSecrets: string[] = []

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

interface ApiResult<T = unknown> {
  status: number
  text: string
  body: T
  headers: Headers
  setCookies: string[]
}

/** Minimal browser-like cookie jar that honours Max-Age=0 deletions. */
class Jar {
  private readonly cookies = new Map<string, string>()

  apply(setCookies: readonly string[]): void {
    for (const line of setCookies) {
      const [pair, ...attributes] = line.split(';')
      if (!pair) continue
      const index = pair.indexOf('=')
      if (index <= 0) continue
      const name = pair.slice(0, index).trim()
      const value = pair.slice(index + 1).trim()
      const expired = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute))
      if (expired || value === '') this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  get(name: string): string | undefined {
    return this.cookies.get(name)
  }

  set(name: string, value: string): void {
    this.cookies.set(name, value)
  }

  header(): string | undefined {
    if (this.cookies.size === 0) return undefined
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }
}

interface CallOptions {
  /** false = send no CSRF headers at all. */
  csrf?: boolean
  origin?: string | null
  clientHeader?: boolean
  cookie?: string
}

async function call<T = unknown>(
  jar: Jar | null,
  method: string,
  path: string,
  payload?: unknown,
  options: CallOptions = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {}
  const cookie = options.cookie ?? jar?.header()
  if (cookie) headers['cookie'] = cookie
  if (payload !== undefined) headers['content-type'] = 'application/json'
  if (options.csrf !== false) {
    const origin = options.origin === undefined ? ORIGIN : options.origin
    if (origin) headers['origin'] = origin
    if (options.clientHeader !== false) headers['x-gc-client'] = 'web'
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  })
  const text = await response.text()
  const setCookies = response.headers.getSetCookie()
  jar?.apply(setCookies)
  return {
    status: response.status,
    text,
    body: (text ? JSON.parse(text) : null) as T,
    headers: response.headers,
    setCookies,
  }
}

function cookieValue(setCookies: readonly string[], name: string): string | null {
  for (const line of setCookies) {
    if (line.startsWith(`${name}=`)) {
      const value = line.slice(name.length + 1).split(';')[0] ?? ''
      return value === '' ? null : value
    }
  }
  return null
}

function cookieLine(setCookies: readonly string[], name: string): string | undefined {
  return setCookies.find((line) => line.startsWith(`${name}=`))
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolveListen) => probe.listen(0, '127.0.0.1', resolveListen))
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((resolveClose) => probe.close(() => resolveClose()))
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
      await new Promise((resolveSleep) => setTimeout(resolveSleep, 150))
    }
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`)
}

function stopChild(child: ChildProcess | undefined): Promise<void> {
  return new Promise((resolveStop) => {
    if (!child || child.exitCode !== null) return resolveStop()
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolveStop()
    }, 5000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolveStop()
    })
    child.kill()
  })
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let sequence = 0
const unique = () => Math.random().toString(36).slice(2, 6).toUpperCase()

interface TestAccount {
  account: RegisterResponse['account']
  recoveryCodes: string[]
  userId: string
  handle: string
  password: string
  answer: string
}

/** Registers an account straight through the repository (fast, deterministic data). */
async function createAccount(overrides: Partial<RegisterRequest> = {}): Promise<TestAccount> {
  sequence += 1
  const nickname = overrides.nickname ?? `Tester${sequence} ${unique()}`
  const password = overrides.password ?? VALID_PASSWORD
  const answer = overrides.recoveryAnswer ?? 'Biryani'
  const request: RegisterRequest = {
    nickname,
    password,
    gender: 'MALE',
    dateOfBirth: '2003-08-14',
    universitySlug: 'north-south-university',
    major: { kind: 'catalog', slug: 'cse' },
    interests: ['gaming'],
    hobbies: ['#Gardening'],
    recoveryAnswer: answer,
    acceptedTerms: true,
    ...overrides,
  }
  submittedSecrets.push(password, answer)
  const result = await registrationRepository.registerAccount(prisma, request, {
    // Post-handoff owner feature: a verified university email is required.
    verified: verifiedRegistrationIdentity(request.universitySlug),
    now: new Date(),
    minAgeYears: baseEnv.SIGNUP_MIN_AGE_YEARS,
  })
  submittedSecrets.push(...result.recoveryCodes)
  const row = await prisma.user.findUnique({ where: { publicRef: result.account.publicRef } })
  if (!row) throw new Error('registered user row missing')
  return {
    account: result.account,
    recoveryCodes: result.recoveryCodes,
    userId: row.id,
    handle: result.account.handle,
    password,
    answer,
  }
}

async function login(
  jar: Jar | null,
  handle: string,
  password: string,
  rememberMe = false,
): Promise<ApiResult<{ user: Record<string, unknown>; expiresAt: string; rememberMe: boolean }>> {
  return call(jar, 'POST', '/api/auth/login', { handle, password, rememberMe })
}

function recoveryBody(account: TestAccount, overrides: Record<string, unknown> = {}) {
  return {
    handle: account.handle,
    dateOfBirth: '2003-08-14',
    universitySlug: 'north-south-university',
    recoveryAnswer: '  biryani  ',
    ...overrides,
  }
}

async function verifyRecovery(
  jar: Jar | null,
  account: TestAccount,
  overrides: Record<string, unknown> = {},
) {
  return call(jar, 'POST', '/api/auth/recovery/verify', recoveryBody(account, overrides))
}

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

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
      LOG_LEVEL: 'trace',
      APP_SECRET: baseEnv.APP_SECRET,
      DATABASE_URL: database.url,
      REDIS_URL: '',
      API_PORT: String(apiPort),
      WEB_ORIGIN: ORIGIN,
      NEXT_PUBLIC_APP_ORIGIN: ORIGIN,
    },
    stdio: 'pipe',
  })
  apiProcess.stdout?.on('data', (chunk: Buffer) => {
    apiOutput += chunk.toString('utf8')
  })
  apiProcess.stderr?.on('data', (chunk: Buffer) => {
    apiOutput += chunk.toString('utf8')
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
// P07.01 - login, sessions, rotation, revocation, lockout
// ---------------------------------------------------------------------------

describe('login, logout and member sessions (P07.01)', () => {
  it('registers, logs in with a case-insensitive handle, then logs out', async () => {
    const jar = new Jar()
    const password = `SecretPass9${unique()}`
    const nickname = `Muddy ${unique()}`
    submittedSecrets.push(password)
    const registered = await call<RegisterResponse>(
      jar,
      'POST',
      '/api/auth/register',
      withVerificationTicket(
        {
          nickname,
          password,
          gender: 'MALE',
          dateOfBirth: '2003-08-14',
          universitySlug: 'north-south-university',
          major: { kind: 'catalog', slug: 'cse' },
          interests: ['gaming'],
          hobbies: ['#Gardening'],
          recoveryAnswer: 'Biryani',
          acceptedTerms: true,
        },
        baseEnv.APP_SECRET,
      ),
    )
    expect(registered.status, registered.text).toBe(201)
    const parsed = registerResponseSchema.parse(registered.body)
    submittedSecrets.push(...parsed.recoveryCodes)
    // Registration never creates a session.
    expect(registered.setCookies.some((line) => line.startsWith('gc_session='))).toBe(false)

    // Lower-case nickname AND tag still finds the account.
    const before = Date.now()
    const loggedIn = await login(jar, parsed.account.handle.toLowerCase(), password)
    expect(loggedIn.status, loggedIn.text).toBe(200)
    expect(loggedIn.headers.get('cache-control')).toBe('no-store')
    expect(loggedIn.body.user).toMatchObject({
      nickname: parsed.account.nickname,
      tag: parsed.account.tag,
      handle: parsed.account.handle,
      role: 'member',
    })
    expect(Object.keys(loggedIn.body.user).sort()).toEqual(
      ['avatarKey', 'handle', 'nickname', 'publicRef', 'role', 'tag'].sort(),
    )
    for (const forbidden of ['password', 'Hash', 'argon2', 'dateOfBirth', '2003-08-14']) {
      expect(loggedIn.text).not.toContain(forbidden)
    }
    // Standard session: browser-session cookie (no Max-Age), 12h server expiry.
    const line = cookieLine(loggedIn.setCookies, 'gc_session')
    expect(line).toBeDefined()
    expect(line).toContain('HttpOnly')
    expect(line).toContain('SameSite=Lax')
    expect(line).toContain('Path=/')
    expect(line).not.toContain('Max-Age')
    expect(line).not.toContain('Secure') // NODE_ENV=test (HTTP)
    const expiresIn = new Date(loggedIn.body.expiresAt).getTime() - before
    expect(Math.abs(expiresIn - SESSION_STANDARD_SECONDS * 1000)).toBeLessThan(60_000)
    const token = cookieValue(loggedIn.setCookies, 'gc_session')
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    submittedSecrets.push(token ?? '')

    // Hashed at rest: only SHA-256(token) is stored, never the raw token.
    const user = await prisma.user.findUnique({ where: { publicRef: parsed.account.publicRef } })
    if (!user) throw new Error('user row missing')
    const session = await prisma.session.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
    })
    if (!session) throw new Error('session row missing')
    expect(session.tokenHash).toBe(sha256(token ?? ''))
    expect(session.tokenHash).not.toBe(token)
    expect(session.revokedAt).toBeNull()
    expect(session.expiresAt.getTime()).toBe(new Date(loggedIn.body.expiresAt).getTime())
    expect(session.userAgentLabel ?? '').not.toContain(token)

    // Session endpoint reports the member and is never shared-cacheable.
    const state = await call<{ role: string; user: Record<string, unknown> }>(
      jar,
      'GET',
      '/api/auth/session',
    )
    expect(state.status).toBe(200)
    expect(state.headers.get('cache-control')).toBe('no-store')
    expect(state.headers.get('vary')).toContain('Cookie')
    expect(state.body).toMatchObject({ role: 'member', user: { handle: parsed.account.handle } })
    expect(state.text).not.toContain(token ?? '')
    const anonymous = await call<{ role: string }>(null, 'GET', '/api/auth/session')
    expect(anonymous.body).toEqual({ role: 'anonymous' })

    // Logout revokes the session server-side and clears the cookie.
    const savedToken = token ?? ''
    const loggedOut = await call<{ ok: boolean }>(jar, 'POST', '/api/auth/logout')
    expect(loggedOut.status).toBe(200)
    expect(loggedOut.body).toEqual({ ok: true })
    expect(jar.get('gc_session')).toBeUndefined()
    const clearLine = cookieLine(loggedOut.setCookies, 'gc_session')
    expect(clearLine).toContain('Max-Age=0')
    const revoked = await prisma.session.findUnique({ where: { id: session.id } })
    expect(revoked?.revokedAt).not.toBeNull()
    expect(revoked?.revokedReason).toBe('logout')

    // Replaying the revoked token is treated as signed out, even if a client
    // ignored the clearing cookie.
    const replay = await call<{ role: string }>(null, 'GET', '/api/auth/session', undefined, {
      cookie: `gc_session=${savedToken}`,
    })
    expect(replay.body).toEqual({ role: 'anonymous' })
    expect(cookieLine(replay.setCookies, 'gc_session')).toContain('Max-Age=0')
  })

  it('Remember Me issues a persistent 30-day cookie; default stays a session cookie', async () => {
    const account = await createAccount()
    const jar = new Jar()
    const before = Date.now()
    const remembered = await login(jar, account.handle, account.password, true)
    expect(remembered.status).toBe(200)
    expect(remembered.body.rememberMe).toBe(true)
    const line = cookieLine(remembered.setCookies, 'gc_session')
    expect(line).toContain(`Max-Age=${SESSION_REMEMBER_SECONDS}`)
    expect(line).toContain('HttpOnly')
    const expiresIn = new Date(remembered.body.expiresAt).getTime() - before
    expect(Math.abs(expiresIn - SESSION_REMEMBER_SECONDS * 1000)).toBeLessThan(60_000)
    const row = await prisma.session.findFirst({
      where: { userId: account.userId },
      orderBy: { createdAt: 'desc' },
    })
    expect(row?.expiresAt.getTime()).toBe(new Date(remembered.body.expiresAt).getTime())
    expect((row?.expiresAt.getTime() ?? 0) - (row?.createdAt.getTime() ?? 0)).toBeGreaterThan(
      SESSION_REMEMBER_SECONDS * 1000 - 60_000,
    )

    const standard = await login(new Jar(), account.handle, account.password, false)
    expect(standard.status).toBe(200)
    expect(cookieLine(standard.setCookies, 'gc_session')).not.toContain('Max-Age')
    const standardRow = await prisma.session.findFirst({
      where: { userId: account.userId },
      orderBy: { createdAt: 'desc' },
    })
    expect(standardRow?.id).not.toBe(row?.id)
  })

  it('fails with one generic message for unknown handles, wrong passwords and wrong nicknames', async () => {
    const account = await createAccount()
    const [tag] = account.handle.split('#')
    const results = [
      await login(new Jar(), `Nobody#${unique()}`, account.password),
      await login(new Jar(), account.handle, 'WrongPassw0rd'),
      await login(new Jar(), `Impostor#${account.account.tag}`, account.password),
      await login(new Jar(), 'not-a-handle', account.password),
    ]
    for (const result of results) {
      expect(result.status).toBe(401)
      expect(result.body).toMatchObject({
        error: { code: 'UNAUTHORIZED', message: GENERIC_LOGIN_FAILURE },
      })
      expect(result.setCookies.some((line) => line.startsWith('gc_session='))).toBe(false)
      expect(result.text).not.toContain(account.password)
      expect(result.text).not.toContain('WrongPassw0rd')
    }
    expect(tag).toBeTruthy()
  })

  it('rejects cross-site, header-less and unheadered login attempts (CSRF + trusted origin)', async () => {
    const account = await createAccount()
    const sessionsBefore = await prisma.session.count({ where: { userId: account.userId } })
    const attempts = [
      await call(
        new Jar(),
        'POST',
        '/api/auth/login',
        { handle: account.handle, password: account.password },
        { csrf: false },
      ),
      await call(
        new Jar(),
        'POST',
        '/api/auth/login',
        { handle: account.handle, password: account.password },
        { origin: 'https://evil.example' },
      ),
      await call(
        new Jar(),
        'POST',
        '/api/auth/login',
        { handle: account.handle, password: account.password },
        { clientHeader: false },
      ),
      await call(
        new Jar(),
        'POST',
        '/api/auth/login',
        { handle: account.handle, password: account.password },
        { origin: null },
      ),
    ]
    for (const attempt of attempts) {
      expect(attempt.status).toBe(403)
      expect(attempt.body).toMatchObject({ error: { code: 'FORBIDDEN' } })
      expect(attempt.setCookies.some((line) => line.startsWith('gc_session='))).toBe(false)
    }
    expect(await prisma.session.count({ where: { userId: account.userId } })).toBe(sessionsBefore)

    // Logout is CSRF-protected too.
    const badLogout = await call(new Jar(), 'POST', '/api/auth/logout', undefined, {
      origin: 'https://evil.example',
    })
    expect(badLogout.status).toBe(403)
  })

  it('rotates the session token after a quiet period and invalidates the previous token', async () => {
    const account = await createAccount()
    const jar = new Jar()
    const loggedIn = await login(jar, account.handle, account.password)
    expect(loggedIn.status).toBe(200)
    const token1 = jar.get('gc_session') ?? ''
    const row = await prisma.session.findFirst({
      where: { userId: account.userId },
      orderBy: { createdAt: 'desc' },
    })
    if (!row) throw new Error('session missing')

    // Simulate a session created 25 minutes ago and idle for 16 minutes.
    const now = Date.now()
    await prisma.session.update({
      where: { id: row.id },
      data: {
        createdAt: new Date(now - 25 * 60_000),
        lastUsedAt: new Date(now - 16 * 60_000),
        expiresAt: new Date(now + 11 * 60 * 60_000),
      },
    })

    const state = await call<{ role: string }>(jar, 'GET', '/api/auth/session')
    expect(state.status).toBe(200)
    expect(state.body).toMatchObject({ role: 'member' })
    const token2 = cookieValue(state.setCookies, 'gc_session')
    expect(token2).toBeTruthy()
    expect(token2).not.toBe(token1)
    submittedSecrets.push(token2 ?? '')
    // Still a browser-session cookie after rotation (standard lifetime).
    expect(cookieLine(state.setCookies, 'gc_session')).not.toContain('Max-Age')

    const updated = await prisma.session.findUnique({ where: { id: row.id } })
    expect(updated?.tokenHash).toBe(sha256(token2 ?? ''))
    expect(updated?.tokenHash).not.toBe(sha256(token1))
    expect(updated?.expiresAt.getTime()).toBeGreaterThan(now + 10 * 60 * 60_000)

    const oldToken = await call<{ role: string }>(null, 'GET', '/api/auth/session', undefined, {
      cookie: `gc_session=${token1}`,
    })
    expect(oldToken.body).toEqual({ role: 'anonymous' })
    const newToken = await call<{ role: string }>(null, 'GET', '/api/auth/session', undefined, {
      cookie: `gc_session=${token2}`,
    })
    expect(newToken.body).toMatchObject({ role: 'member' })
  })

  it('treats expired, revoked and suspended-account sessions as signed out', async () => {
    const account = await createAccount()
    const jar = new Jar()
    await login(jar, account.handle, account.password)
    const token = jar.get('gc_session') ?? ''
    submittedSecrets.push(token)

    // Expired session: server-side expiry is authoritative.
    await prisma.session.updateMany({
      where: { userId: account.userId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    })
    const expired = await call<{ role: string }>(null, 'GET', '/api/auth/session', undefined, {
      cookie: `gc_session=${token}`,
    })
    expect(expired.body).toEqual({ role: 'anonymous' })
    expect(cookieLine(expired.setCookies, 'gc_session')).toContain('Max-Age=0')

    // Revoked session (e.g. by an admin or password reset).
    const jar2 = new Jar()
    await login(jar2, account.handle, account.password)
    await prisma.session.updateMany({
      where: { userId: account.userId },
      data: { revokedAt: new Date(), revokedReason: 'test_revoke' },
    })
    const revoked = await call<{ role: string }>(jar2, 'GET', '/api/auth/session')
    expect(revoked.body).toEqual({ role: 'anonymous' })

    // Suspended account: a still-valid token is refused.
    const jar3 = new Jar()
    const third = await login(jar3, account.handle, account.password)
    expect(third.status).toBe(200)
    await prisma.user.update({ where: { id: account.userId }, data: { status: 'SUSPENDED' } })
    const suspended = await call<{ role: string }>(jar3, 'GET', '/api/auth/session')
    expect(suspended.body).toEqual({ role: 'anonymous' })
    await prisma.user.update({ where: { id: account.userId }, data: { status: 'ACTIVE' } })
  })

  it('temporarily locks an Account ID after repeated failures, whether or not it exists', async () => {
    const account = await createAccount()
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failed = await login(new Jar(), account.handle, `WrongPass${attempt}x`)
      expect(failed.status, `attempt ${attempt}`).toBe(401)
      expect(failed.body).toMatchObject({ error: { message: GENERIC_LOGIN_FAILURE } })
    }
    // Even the correct password is refused while the lock is active.
    const locked = await login(new Jar(), account.handle, account.password)
    expect(locked.status).toBe(429)
    expect(locked.body).toMatchObject({
      error: { code: 'RATE_LIMITED', message: AUTH_RATE_LIMIT_MESSAGE },
    })
    expect(locked.setCookies.some((line) => line.startsWith('gc_session='))).toBe(false)

    // An unknown Account ID behaves identically (no enumeration through lockout).
    const ghost = `Ghost#${unique()}`
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failed = await login(new Jar(), ghost, 'WrongPass1')
      expect(failed.status).toBe(401)
      expect(failed.body).toMatchObject({ error: { message: GENERIC_LOGIN_FAILURE } })
    }
    const ghostLocked = await login(new Jar(), ghost, 'WrongPass1')
    expect(ghostLocked.status).toBe(429)
    expect(ghostLocked.body).toMatchObject({ error: { message: AUTH_RATE_LIMIT_MESSAGE } })
  })
})

// ---------------------------------------------------------------------------
// P07.02 / P07.03 - recovery and reset
// ---------------------------------------------------------------------------

describe('recovery verification and password reset (P07.02, P07.03)', () => {
  it('never lets the four profile details alone reset a password; failures are indistinguishable', async () => {
    const account = await createAccount()
    const jar = new Jar()
    await login(jar, account.handle, account.password)
    const sessionsBefore = await prisma.session.count({
      where: { userId: account.userId, revokedAt: null },
    })

    const failures = [
      await verifyRecovery(new Jar(), account, { recoveryAnswer: 'WrongFood' }),
      await verifyRecovery(new Jar(), account, { dateOfBirth: '2003-08-15' }),
      await verifyRecovery(new Jar(), account, { universitySlug: 'brac-university' }),
      await verifyRecovery(new Jar(), account, { handle: `Nobody#${unique()}` }),
    ]
    for (const failure of failures) {
      expect(failure.status).toBe(401)
      expect(failure.body).toMatchObject({
        error: { code: 'UNAUTHORIZED', message: GENERIC_RECOVERY_FAILURE },
      })
      expect(failure.setCookies.some((line) => line.startsWith('gc_reset='))).toBe(false)
    }

    // Correct details (case/space-insensitive answer, lower-case handle) issue
    // ONLY a short-lived reset session - never a member session.
    const resetJar = new Jar()
    const verified = await verifyRecovery(resetJar, account, {
      handle: account.handle.toLowerCase(),
      recoveryAnswer: '   BIRYANI ',
    })
    expect(verified.status, verified.text).toBe(200)
    expect(verified.body).toMatchObject({ verified: true })
    expect(new Date((verified.body as { expiresAt: string }).expiresAt).getTime()).toBeGreaterThan(
      Date.now() + 9 * 60_000,
    )
    const line = cookieLine(verified.setCookies, 'gc_reset')
    expect(line).toContain('HttpOnly')
    expect(line).toContain('SameSite=Strict')
    expect(line).toContain('Path=/api/auth')
    expect(line).toContain('Max-Age=600')
    expect(verified.setCookies.some((entry) => entry.startsWith('gc_session='))).toBe(false)
    expect(resetJar.get('gc_session')).toBeUndefined()

    // A reset session alone is not enough: no code / wrong code -> generic
    // failure, password unchanged, member sessions untouched.
    const resetToken = resetJar.get('gc_reset') ?? ''
    submittedSecrets.push(resetToken)
    const noCode = await call(resetJar, 'POST', '/api/auth/reset-password', {
      code: 'ZZZZ-ZZZZ-ZZZZ',
      password: 'BrandNewPass9',
    })
    expect(noCode.status).toBe(401)
    expect(noCode.body).toMatchObject({
      error: { code: 'UNAUTHORIZED', message: GENERIC_RESET_FAILURE },
    })
    const state = await call<{ role: string }>(jar, 'GET', '/api/auth/session')
    expect(state.body).toMatchObject({ role: 'member' })
    expect(await prisma.session.count({ where: { userId: account.userId, revokedAt: null } })).toBe(
      sessionsBefore,
    )
    const row = await prisma.user.findUnique({ where: { id: account.userId } })
    expect(await verifySecret(row?.passwordHash ?? '', account.password)).toBe(true)
    expect(await verifySecret(row?.passwordHash ?? '', 'BrandNewPass9')).toBe(false)

    // Five wrong codes burn the reset session itself.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wrong = await call(resetJar, 'POST', '/api/auth/reset-password', {
        code: `AAAA-AAAA-AAA${attempt}`,
        password: 'BrandNewPass9',
      })
      expect(wrong.status).toBe(401)
    }
    const afterBurn = await call(
      new Jar(),
      'POST',
      '/api/auth/reset-password',
      {
        code: account.recoveryCodes[0],
        password: 'BrandNewPass9',
      },
      { cookie: `gc_reset=${resetToken}` },
    )
    expect(afterBurn.status).toBe(401)
    expect(afterBurn.text).toContain('reset session has expired')
  })

  it('resets atomically with an unused recovery code, revoking sessions and burning every code', async () => {
    const account = await createAccount()
    const first = new Jar()
    const second = new Jar()
    await login(first, account.handle, account.password)
    await login(second, account.handle, account.password, true)
    const oldTokenA = first.get('gc_session') ?? ''
    const oldTokenB = second.get('gc_session') ?? ''
    submittedSecrets.push(oldTokenA, oldTokenB)

    const resetJar = new Jar()
    const verified = await verifyRecovery(resetJar, account)
    expect(verified.status).toBe(200)
    const resetToken = resetJar.get('gc_reset') ?? ''
    submittedSecrets.push(resetToken)

    const newPassword = `BrandNew${unique()}9`
    submittedSecrets.push(newPassword)
    const usedCode = account.recoveryCodes[0] ?? ''
    const reset = await call<ResetPasswordResponse>(resetJar, 'POST', '/api/auth/reset-password', {
      code: ` ${usedCode.toLowerCase()} `, // case/space-insensitive code input
      password: newPassword,
    })
    expect(reset.status, reset.text).toBe(200)
    expect(resetPasswordResponseSchema.parse(reset.body)).toEqual({ reset: true })
    expect(reset.headers.get('cache-control')).toBe('no-store')
    expect(resetJar.get('gc_reset')).toBeUndefined()
    expect(cookieLine(reset.setCookies, 'gc_reset')).toContain('Max-Age=0')
    expect(cookieLine(reset.setCookies, 'gc_session')).toContain('Max-Age=0')

    // Database: code consumed, password replaced, sessions revoked, every
    // other unused code burned.
    const codes = await prisma.recoveryCode.findMany({ where: { userId: account.userId } })
    expect(codes).toHaveLength(8)
    expect(codes.every((code) => code.usedAt !== null)).toBe(true)
    const sessions = await prisma.session.findMany({ where: { userId: account.userId } })
    expect(sessions.length).toBeGreaterThanOrEqual(2)
    expect(sessions.every((session) => session.revokedAt !== null)).toBe(true)
    expect(sessions.every((session) => session.revokedReason === 'password_reset')).toBe(true)
    const row = await prisma.user.findUnique({ where: { id: account.userId } })
    expect(await verifySecret(row?.passwordHash ?? '', newPassword)).toBe(true)
    expect(await verifySecret(row?.passwordHash ?? '', account.password)).toBe(false)

    // Old live access is dead; old password no longer works; new one does.
    for (const token of [oldTokenA, oldTokenB]) {
      const state = await call<{ role: string }>(null, 'GET', '/api/auth/session', undefined, {
        cookie: `gc_session=${token}`,
      })
      expect(state.body).toEqual({ role: 'anonymous' })
    }
    expect((await login(new Jar(), account.handle, account.password)).status).toBe(401)
    const fresh = new Jar()
    const relogin = await login(fresh, account.handle, newPassword)
    expect(relogin.status).toBe(200)

    // Duplicate use of the reset session fails.
    const replay = await call(
      new Jar(),
      'POST',
      '/api/auth/reset-password',
      {
        code: account.recoveryCodes[1] ?? '',
        password: 'YetAnotherPass9',
      },
      { cookie: `gc_reset=${resetToken}` },
    )
    expect(replay.status).toBe(401)
    expect(replay.text).toContain('reset session has expired')

    // Even a brand-new reset session cannot reuse ANY code issued before the
    // reset: the used one and the burned ones are all invalid.
    const secondReset = new Jar()
    expect((await verifyRecovery(secondReset, account)).status).toBe(200)
    for (const [index, code] of account.recoveryCodes.entries()) {
      const attempt = await call(
        new Jar(),
        'POST',
        '/api/auth/reset-password',
        {
          code,
          password: 'YetAnotherPass9',
        },
        { cookie: `gc_reset=${secondReset.get('gc_reset')}` },
      )
      expect(attempt.status, `old code ${index}`).toBe(401)
      // The first five wrong guesses answer with the generic failure; after
      // that the reset session itself is burned.
      if (index < 5) {
        expect(attempt.body, `old code ${index}`).toMatchObject({
          error: { message: GENERIC_RESET_FAILURE },
        })
      }
    }
    expect(
      (
        await call(
          new Jar(),
          'POST',
          '/api/auth/reset-password',
          {
            code: account.recoveryCodes[5] ?? '',
            password: 'YetAnotherPass9',
          },
          { cookie: `gc_reset=${secondReset.get('gc_reset')}` },
        )
      ).body,
    ).toMatchObject({
      error: { message: 'Your reset session has expired. Start again from Forgot password.' },
    })
    // The password is still the one set by the successful reset.
    expect((await login(new Jar(), account.handle, newPassword)).status).toBe(200)
  })

  it('lets only one of two concurrent resets with the same code and session succeed', async () => {
    const account = await createAccount()
    const resetJar = new Jar()
    expect((await verifyRecovery(resetJar, account)).status).toBe(200)
    const resetToken = resetJar.get('gc_reset') ?? ''
    const newPassword = `Concurrent${unique()}9`
    submittedSecrets.push(resetToken, newPassword)
    const code = account.recoveryCodes[0] ?? ''

    const [a, b] = await Promise.all([
      call(
        new Jar(),
        'POST',
        '/api/auth/reset-password',
        { code, password: newPassword },
        { cookie: `gc_reset=${resetToken}` },
      ),
      call(
        new Jar(),
        'POST',
        '/api/auth/reset-password',
        { code, password: newPassword },
        { cookie: `gc_reset=${resetToken}` },
      ),
    ])
    const statuses = [a.status, b.status].sort((x, y) => x - y)
    expect(statuses).toEqual([200, 401])
    const winner = a.status === 200 ? a : b
    expect(winner.body).toEqual({ reset: true })
    const codes = await prisma.recoveryCode.findMany({ where: { userId: account.userId } })
    expect(codes.every((row) => row.usedAt !== null)).toBe(true)
    const row = await prisma.user.findUnique({ where: { id: account.userId } })
    expect(await verifySecret(row?.passwordHash ?? '', newPassword)).toBe(true)
  })

  it('invalidates every other outstanding reset session when one reset succeeds', async () => {
    const account = await createAccount()
    const jarA = new Jar()
    const jarB = new Jar()
    expect((await verifyRecovery(jarA, account)).status).toBe(200)
    expect((await verifyRecovery(jarB, account)).status).toBe(200)
    const tokenA = jarA.get('gc_reset') ?? ''
    const tokenB = jarB.get('gc_reset') ?? ''
    expect(tokenA).not.toBe(tokenB)
    submittedSecrets.push(tokenA, tokenB)

    const newPassword = `EpochPass${unique()}9`
    submittedSecrets.push(newPassword)
    const reset = await call(
      new Jar(),
      'POST',
      '/api/auth/reset-password',
      {
        code: account.recoveryCodes[0] ?? '',
        password: newPassword,
      },
      { cookie: `gc_reset=${tokenA}` },
    )
    expect(reset.status).toBe(200)

    // The other reset session is dead (epoch bump), even before any code check.
    const stale = await call(
      new Jar(),
      'POST',
      '/api/auth/reset-password',
      {
        code: account.recoveryCodes[1] ?? '',
        password: `AnotherPass${unique()}9`,
      },
      { cookie: `gc_reset=${tokenB}` },
    )
    expect(stale.status).toBe(401)
    expect(stale.body).toMatchObject({
      error: { message: 'Your reset session has expired. Start again from Forgot password.' },
    })
  })

  it('locks recovery verification after repeated mismatches without revealing the account exists', async () => {
    const account = await createAccount()
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failure = await verifyRecovery(new Jar(), account, {
        recoveryAnswer: `Wrong${attempt}`,
      })
      expect(failure.status).toBe(401)
      expect(failure.body).toMatchObject({ error: { message: GENERIC_RECOVERY_FAILURE } })
    }
    // Correct details are still refused during the temporary lockout, with
    // the same generic failure as every other attempt.
    const locked = await verifyRecovery(new Jar(), account)
    expect(locked.status).toBe(401)
    expect(locked.body).toMatchObject({ error: { message: GENERIC_RECOVERY_FAILURE } })
    expect(locked.setCookies.some((line) => line.startsWith('gc_reset='))).toBe(false)
  })

  it('reissues recovery codes only for a signed-in member who re-enters the password', async () => {
    const account = await createAccount()
    const anonymous = await call(new Jar(), 'POST', '/api/auth/recovery-codes/regenerate', {
      password: account.password,
    })
    expect(anonymous.status).toBe(403)
    expect(anonymous.body).toMatchObject({ error: { code: 'SIGNUP_REQUIRED' } })

    const jar = new Jar()
    expect((await login(jar, account.handle, account.password)).status).toBe(200)
    const wrong = await call(jar, 'POST', '/api/auth/recovery-codes/regenerate', {
      password: 'NotMyPassword1',
    })
    expect(wrong.status).toBe(401)
    expect(wrong.body).toMatchObject({ error: { message: 'Password is incorrect.' } })
    expect(wrong.text).not.toContain('NotMyPassword1')

    const before = await prisma.recoveryCode.findMany({ where: { userId: account.userId } })
    const issued = await call<{ recoveryCodes: string[] }>(
      jar,
      'POST',
      '/api/auth/recovery-codes/regenerate',
      {
        password: account.password,
      },
    )
    expect(issued.status, issued.text).toBe(200)
    expect(issued.headers.get('cache-control')).toBe('no-store')
    expect(issued.body.recoveryCodes).toHaveLength(8)
    expect(new Set(issued.body.recoveryCodes).size).toBe(8)
    for (const code of issued.body.recoveryCodes) {
      expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/)
    }
    submittedSecrets.push(...issued.body.recoveryCodes)

    // Old hashes are gone; only the new eight remain, unused, no plaintext.
    const after = await prisma.recoveryCode.findMany({ where: { userId: account.userId } })
    expect(after).toHaveLength(8)
    expect(after.every((row) => row.usedAt === null && row.codeHash.startsWith('$argon2id$'))).toBe(
      true,
    )
    const oldHashes = new Set(before.map((row) => row.codeHash))
    expect(after.some((row) => oldHashes.has(row.codeHash))).toBe(false)

    // A reissued code works in the real reset flow; an old code does not.
    const freshJar = new Jar()
    const verified = await verifyRecovery(freshJar, account)
    expect(verified.status).toBe(200)
    const resetToken = freshJar.get('gc_reset') ?? ''
    submittedSecrets.push(resetToken)
    const oldCode = await call(
      new Jar(),
      'POST',
      '/api/auth/reset-password',
      {
        code: account.recoveryCodes[0] ?? '',
        password: 'FinalPassw0rd9',
      },
      { cookie: `gc_reset=${resetToken}` },
    )
    expect(oldCode.status).toBe(401)
    const newPassword = `FinalPassw0rd${unique()}`
    submittedSecrets.push(newPassword)
    const accepted = await call(
      new Jar(),
      'POST',
      '/api/auth/reset-password',
      {
        code: issued.body.recoveryCodes[0] ?? '',
        password: newPassword,
      },
      { cookie: `gc_reset=${resetToken}` },
    )
    expect(accepted.status, accepted.text).toBe(200)
    expect((await login(new Jar(), account.handle, newPassword)).status).toBe(200)
  })
})

// ---------------------------------------------------------------------------
// P07.04 / P07.05 - one-time guests, guards and the socket gate
// ---------------------------------------------------------------------------

describe('one-time guests and role guards (P07.04, P07.05)', () => {
  it('creates a live-state guest with a browser-session cookie and no database row', async () => {
    const usersBefore = await prisma.user.count()
    const profilesBefore = await prisma.profile.count()
    const sessionsBefore = await prisma.session.count()
    const jar = new Jar()
    const created = await call<{ guest: { nickname: string; expiresAt: string } }>(
      jar,
      'POST',
      '/api/auth/guest',
      { nickname: 'NightOwl' },
    )
    expect(created.status, created.text).toBe(200)
    expect(created.body.guest.nickname).toBe('NightOwl')
    const expiresAt = new Date(created.body.guest.expiresAt).getTime()
    expect(expiresAt).toBeGreaterThan(Date.now() + 119 * 60_000)
    expect(expiresAt).toBeLessThan(Date.now() + 121 * 60_000)
    const line = cookieLine(created.setCookies, 'gc_guest')
    expect(line).toContain('HttpOnly')
    expect(line).toContain('SameSite=Lax')
    expect(line).toContain('Path=/')
    expect(line).not.toContain('Max-Age') // browser-session cookie
    expect(line).not.toContain('Secure')
    const guestToken = jar.get('gc_guest') ?? ''
    expect(guestToken).toMatch(/^[A-Za-z0-9_-]{32}$/)
    submittedSecrets.push(guestToken)

    const state = await call<{ role: string; guest: { nickname: string } }>(
      jar,
      'GET',
      '/api/auth/session',
    )
    expect(state.status).toBe(200)
    expect(state.headers.get('cache-control')).toBe('no-store')
    expect(state.body).toMatchObject({ role: 'guest', guest: { nickname: 'NightOwl' } })
    expect(state.text).not.toContain(guestToken)

    // No durable identity of any kind was written.
    expect(await prisma.user.count()).toBe(usersBefore)
    expect(await prisma.profile.count()).toBe(profilesBefore)
    expect(await prisma.session.count()).toBe(sessionsBefore)
    expect(await prisma.user.count({ where: { nickname: 'NightOwl' } })).toBe(0)

    // Nickname-only body: unknown fields and invalid nicknames are rejected.
    const extra = await call(new Jar(), 'POST', '/api/auth/guest', {
      nickname: 'NightOwl',
      universitySlug: 'north-south-university',
      gender: 'FEMALE',
    })
    expect(extra.status).toBe(400)
    const badName = await call(new Jar(), 'POST', '/api/auth/guest', { nickname: 'Bad#Name' })
    expect(badName.status).toBe(400)
    expect(badName.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  })

  it('guards account-only endpoints, refuses guest creation for members, and ends guest sessions', async () => {
    const jar = new Jar()
    const created = await call(jar, 'POST', '/api/auth/guest', { nickname: 'GhostGuest' })
    expect(created.status).toBe(200)
    const guestToken = jar.get('gc_guest') ?? ''
    submittedSecrets.push(guestToken)

    // Guest and anonymous visitors are pointed at signup by the API guard.
    const guestCall = await call(jar, 'POST', '/api/auth/recovery-codes/regenerate', {
      password: 'MuddyPass1',
    })
    expect(guestCall.status).toBe(403)
    expect(guestCall.body).toMatchObject({ error: { code: 'SIGNUP_REQUIRED' } })
    const anonCall = await call(new Jar(), 'POST', '/api/auth/recovery-codes/regenerate', {
      password: 'MuddyPass1',
    })
    expect(anonCall.status).toBe(403)
    expect(anonCall.body).toMatchObject({ error: { code: 'SIGNUP_REQUIRED' } })

    // DELETE needs the CSRF headers like every state-changing auth call.
    const unprotected = await call(jar, 'DELETE', '/api/auth/guest', undefined, {
      origin: 'https://evil.example',
    })
    expect(unprotected.status).toBe(403)
    expect((await call<{ role: string }>(jar, 'GET', '/api/auth/session')).body).toMatchObject({
      role: 'guest',
    })

    const ended = await call<{ ok: boolean }>(jar, 'DELETE', '/api/auth/guest')
    expect(ended.status).toBe(200)
    expect(ended.body).toEqual({ ok: true })
    expect(jar.get('gc_guest')).toBeUndefined()
    expect(cookieLine(ended.setCookies, 'gc_guest')).toContain('Max-Age=0')

    // Replaying the ended guest token is anonymous: the live key is gone.
    const replay = await call<{ role: string }>(null, 'GET', '/api/auth/session', undefined, {
      cookie: `gc_guest=${guestToken}`,
    })
    expect(replay.body).toEqual({ role: 'anonymous' })

    // A signed-in member cannot start a guest session.
    const member = await createAccount()
    const memberJar = new Jar()
    expect((await login(memberJar, member.handle, member.password)).status).toBe(200)
    const denied = await call(memberJar, 'POST', '/api/auth/guest', { nickname: 'SecondFace' })
    expect(denied.status).toBe(409)
    expect(denied.body).toMatchObject({ error: { code: 'CONFLICT' } })
  })

  it('ends the guest identity when the browser signs in (never retained after sign-in)', async () => {
    const account = await createAccount()
    const jar = new Jar()
    expect((await call(jar, 'POST', '/api/auth/guest', { nickname: 'Temporary' })).status).toBe(200)
    const guestToken = jar.get('gc_guest') ?? ''
    expect(guestToken).toBeTruthy()
    submittedSecrets.push(guestToken)

    const loggedIn = await login(jar, account.handle, account.password)
    expect(loggedIn.status).toBe(200)
    // Response clears the guest cookie.
    expect(cookieLine(loggedIn.setCookies, 'gc_guest')).toContain('Max-Age=0')
    expect(jar.get('gc_guest')).toBeUndefined()
    expect((await call<{ role: string }>(jar, 'GET', '/api/auth/session')).body).toMatchObject({
      role: 'member',
    })
    // The old guest identity is dead server-side as well.
    const staleGuest = await call<{ role: string }>(null, 'GET', '/api/auth/session', undefined, {
      cookie: `gc_guest=${guestToken}`,
    })
    expect(staleGuest.body).toEqual({ role: 'anonymous' })
  })

  it('guards sockets by role: anonymous and guests cannot emit account-only events', async () => {
    const account = await createAccount()

    // Guest socket.
    const guestJar = new Jar()
    expect(
      (await call(guestJar, 'POST', '/api/auth/guest', { nickname: 'SocketGuest' })).status,
    ).toBe(200)
    const guestSocket = await connectSocket(`gc_guest=${guestJar.get('gc_guest') ?? ''}`)
    try {
      expect(await ping(guestSocket)).toBeGreaterThan(0)
      const denial = await expectDenied(guestSocket, 'rooms:join')
      expect(denial).toEqual({
        error: { code: 'SIGNUP_REQUIRED', message: 'Create an account to use this feature.' },
      })
    } finally {
      guestSocket.close()
    }

    // Anonymous socket.
    const anonSocket = await connectSocket()
    try {
      expect(await ping(anonSocket)).toBeGreaterThan(0)
      const denial = await expectDenied(anonSocket, 'rooms:join')
      expect(denial).toEqual({ error: { code: 'UNAUTHORIZED', message: 'Sign in to continue.' } })
    } finally {
      anonSocket.close()
    }

    // A revoked member session is treated as anonymous on the socket too.
    const revokedJar = new Jar()
    expect((await login(revokedJar, account.handle, account.password)).status).toBe(200)
    const revokedToken = revokedJar.get('gc_session') ?? ''
    submittedSecrets.push(revokedToken)
    await call(revokedJar, 'POST', '/api/auth/logout')
    const staleSocket = await connectSocket(`gc_session=${revokedToken}`)
    try {
      const denial = await expectDenied(staleSocket, 'rooms:join')
      expect(denial.error.code).toBe('UNAUTHORIZED')
    } finally {
      staleSocket.close()
    }

    // Member socket passes the guard (no denial) and keeps the transport ping.
    const memberJar = new Jar()
    expect((await login(memberJar, account.handle, account.password)).status).toBe(200)
    const memberSocket = await connectSocket(`gc_session=${memberJar.get('gc_session') ?? ''}`)
    try {
      expect(await ping(memberSocket)).toBeGreaterThan(0)
      const denied = await expectNoDenial(memberSocket, 'rooms:join')
      expect(denied).toBe(false)
      expect(await ping(memberSocket)).toBeGreaterThan(0)
    } finally {
      memberSocket.close()
    }
  })
})

// ---------------------------------------------------------------------------
// Socket helpers
// ---------------------------------------------------------------------------

function connectSocket(cookie?: string): Promise<Socket> {
  return new Promise((resolveConnect, reject) => {
    const socket = ioClient(baseUrl, {
      path: '/socket.io',
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      ...(cookie ? { extraHeaders: { cookie } } : {}),
    })
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error('socket connect timeout'))
    }, 5000)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolveConnect(socket)
    })
    socket.once('connect_error', (error) => {
      clearTimeout(timer)
      socket.close()
      reject(error)
    })
  })
}

function ping(socket: Socket): Promise<number> {
  return new Promise((resolvePing, reject) => {
    const timer = setTimeout(() => reject(new Error('ping timeout')), 3000)
    socket.emit('transport:ping', { sentAt: Date.now() }, (pong) => {
      clearTimeout(timer)
      resolvePing(pong?.receivedAt ?? 0)
    })
  })
}

function expectDenied(
  socket: Socket,
  event: string,
): Promise<{ error: { code: string; message: string } }> {
  return new Promise((resolveDenied, reject) => {
    const timer = setTimeout(() => reject(new Error('no guard:denied received')), 3000)
    socket.once('guard:denied', (payload) => {
      clearTimeout(timer)
      resolveDenied(payload)
    })
    ;(socket as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit(
      event,
      { sentAt: Date.now() },
      () => {
        clearTimeout(timer)
        reject(new Error('handler ran for a guarded event'))
      },
    )
  })
}

function expectNoDenial(socket: Socket, event: string): Promise<boolean> {
  return new Promise((resolveDenied) => {
    let denied = false
    const onDenied = () => {
      denied = true
    }
    socket.once('guard:denied', onDenied)
    ;(socket as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit(event, {
      sentAt: Date.now(),
    })
    setTimeout(() => {
      socket.off('guard:denied', onDenied)
      resolveDenied(denied)
    }, 350)
  })
}

// ---------------------------------------------------------------------------
// Secret handling
// ---------------------------------------------------------------------------

describe('secret handling (P07.01-P07.04)', () => {
  it('never writes passwords, recovery codes or session/guest/reset tokens to API logs', () => {
    expect(apiOutput.length).toBeGreaterThan(0)
    expect(submittedSecrets.length).toBeGreaterThan(20)
    for (const secret of submittedSecrets) {
      if (!secret || secret.length < 6) continue
      expect(apiOutput, `log leaked a submitted secret`).not.toContain(secret)
    }
    expect(apiOutput).not.toContain('argon2id$')
    expect(apiOutput).not.toContain('tokenHash')
    expect(apiOutput).not.toContain('passwordHash')
  })

  it('stores only hashes for session tokens, passwords, recovery answers and codes', async () => {
    const sessions = await prisma.session.findMany({ take: 100 })
    expect(sessions.length).toBeGreaterThan(0)
    for (const session of sessions) {
      expect(session.tokenHash).toMatch(/^[0-9a-f]{64}$/)
    }
    const users = await prisma.user.findMany({ take: 100 })
    for (const user of users) {
      expect(user.passwordHash).toMatch(/^\$argon2id\$/)
      if (user.foodAnswerHash !== null) expect(user.foodAnswerHash).toMatch(/^\$argon2id\$/)
    }
    const codes = await prisma.recoveryCode.findMany({ take: 200 })
    expect(codes.length).toBeGreaterThan(0)
    for (const code of codes) {
      expect(code.codeHash).toMatch(/^\$argon2id\$/)
    }
  })
})
