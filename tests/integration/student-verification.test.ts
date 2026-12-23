/**
 * Student-email verification end to end (post-handoff owner feature).
 *
 * Runs against a real PostgreSQL server in a throw-away database and the built
 * API child process. A local loopback HTTP server publishes a mock Google key
 * set and the API is pointed at it through the non-production test seams
 * (`GOOGLE_JWKS_URL`, `GOOGLE_ISSUER`), so the real RS256 verification, JWKS
 * fetch, ticket signing and registration checks all run; only Google itself
 * is stood in for. No request leaves the machine.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL (DATABASE_URL in the
 * root .env or environment).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createSign, generateKeyPairSync } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DbError,
  createPrismaClient,
  registrationRepository,
  type PrismaClient,
} from '@getconnected/db'
import {
  VERIFICATION_TICKET_TTL_SECONDS,
  parseServerEnv,
  registerResponseSchema,
  type RegisterResponse,
} from '@getconnected/contracts'
import { createIsolatedDatabase, repoRoot, type IsolatedDatabase } from './helpers/test-db.js'
import { signVerificationTicket, verifiedRegistrationIdentity } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

const CLIENT_ID = '123456789012-integration.apps.googleusercontent.com'
const ISSUER = 'https://accounts.google.com'
const KEY_ID = 'integration-key-1'
const ORIGIN = 'http://localhost:8080'

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const TEST_JWK = {
  ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
  kid: KEY_ID,
  alg: 'RS256',
  use: 'sig',
}

let database: IsolatedDatabase
let prisma: PrismaClient
let jwksServer: Server
let apiProcess: ChildProcess | undefined
let baseUrl = ''
let apiOutput = ''

interface ApiResult<T = Record<string, unknown>> {
  status: number
  text: string
  body: T
  headers: Headers
}

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> }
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

async function post<T = Record<string, unknown>>(
  path: string,
  payload: unknown,
): Promise<ApiResult<T>> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'x-gc-client': 'web',
    },
    body: JSON.stringify(payload),
  })
  const text = await response.text()
  return { status: response.status, text, body: JSON.parse(text) as T, headers: response.headers }
}

const b64url = (value: unknown): string =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')

/** Signs a Google-style ID token with the mock key the API trusts. */
function googleIdToken(claims: Record<string, unknown> = {}, kid = KEY_ID): string {
  const nowSec = Math.floor(Date.now() / 1000)
  const signingInput = `${b64url({ alg: 'RS256', kid, typ: 'JWT' })}.${b64url({
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: 'google-sub-default-0001',
    email: 'student.default@northsouth.edu',
    email_verified: true,
    iat: nowSec,
    exp: nowSec + 3600,
    ...claims,
  })}`
  const signer = createSign('RSA-SHA256')
  signer.update(signingInput)
  signer.end()
  return `${signingInput}.${signer.sign(privateKey).toString('base64url')}`
}

const unique = (): string => Math.random().toString(36).slice(2, 8).toLowerCase()

function registrationFor(universitySlug: string, overrides: Record<string, unknown> = {}) {
  return {
    nickname: `Verify ${unique().slice(0, 5)}`,
    password: `MuddyPass1${unique()}`,
    gender: 'MALE',
    dateOfBirth: '2003-08-14',
    universitySlug,
    major: { kind: 'catalog', slug: 'cse' },
    interests: ['gaming'],
    hobbies: ['#Gardening'],
    recoveryAnswer: 'Biryani',
    acceptedTerms: true,
    ...overrides,
  }
}

beforeAll(async () => {
  jwksServer = createServer((_req, res) => {
    res.writeHead(200, {
      'content-type': 'application/json',
      'cache-control': 'public, max-age=3600',
    })
    res.end(JSON.stringify({ keys: [TEST_JWK] }))
  })
  await new Promise<void>((resolveListen) => jwksServer.listen(0, '127.0.0.1', resolveListen))
  const jwksPort = (jwksServer.address() as AddressInfo).port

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
      LOG_LEVEL: 'info',
      APP_SECRET: baseEnv.APP_SECRET,
      DATABASE_URL: database.url,
      REDIS_URL: '',
      API_PORT: String(apiPort),
      WEB_ORIGIN: ORIGIN,
      NEXT_PUBLIC_APP_ORIGIN: ORIGIN,
      GOOGLE_CLIENT_ID: CLIENT_ID,
      GOOGLE_JWKS_URL: `http://127.0.0.1:${jwksPort}/certs`,
      GOOGLE_ISSUER: ISSUER,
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
  await new Promise<void>((resolveClose) => jwksServer.close(() => resolveClose()))
})

describe('POST /api/auth/google + POST /api/auth/register end to end', () => {
  it('creates an account only after a Google-verified university email and stores the identity', async () => {
    const suffix = unique()
    const email = `student.${suffix}@northsouth.edu`
    const googleSub = `google-sub-${suffix}`
    const credential = googleIdToken({ email, sub: googleSub })
    const usersBefore = await prisma.user.count()

    // Step 1: prove the university email with Google. No account exists yet.
    const verified = await post<{
      ticket: string
      email: string
      university: { slug: string; name: string; shortName: string }
      expiresAt: string
    }>('/api/auth/google', { credential, universitySlug: 'north-south-university' })
    expect(verified.status, verified.text).toBe(200)
    expect(verified.headers.get('cache-control')).toBe('no-store')
    expect(verified.body.email).toBe(email)
    expect(verified.body.university).toEqual({
      slug: 'north-south-university',
      name: 'North South University',
      shortName: 'NSU',
    })
    const ttlMs = Date.parse(verified.body.expiresAt) - Date.now()
    expect(ttlMs).toBeGreaterThan((VERIFICATION_TICKET_TTL_SECONDS - 60) * 1000)
    expect(ttlMs).toBeLessThanOrEqual(VERIFICATION_TICKET_TTL_SECONDS * 1000)
    expect(verified.text).not.toContain(credential)
    expect(await prisma.user.count()).toBe(usersBefore)
    expect(await prisma.user.findFirst({ where: { email } })).toBeNull()

    // Step 2: register with the ticket. The account is created and its
    // verified student identity is persisted (never returned to the client).
    const registration = registrationFor('north-south-university')
    const registered = await post<RegisterResponse>('/api/auth/register', {
      ...registration,
      verificationTicket: verified.body.ticket,
    })
    expect(registered.status, registered.text).toBe(201)
    const parsed = registerResponseSchema.parse(registered.body)
    expect(registered.text).not.toContain(email)
    expect(registered.text).not.toContain(googleSub)
    expect(registered.text).not.toContain('google')
    expect(registered.text).not.toContain('email')

    const row = await prisma.user.findUnique({ where: { publicRef: parsed.account.publicRef } })
    if (!row) throw new Error('registered user row missing')
    expect(row.email).toBe(email)
    expect(row.googleSubjectId).toBe(googleSub)
    expect(row.emailVerifiedAt).not.toBeNull()

    // Step 3: the created member can log in normally.
    const login = await post<{ user: { role: string; handle: string } }>('/api/auth/login', {
      handle: parsed.account.handle,
      password: registration.password,
      rememberMe: false,
    })
    expect(login.status, login.text).toBe(200)
    expect(login.body.user).toMatchObject({ role: 'member', handle: parsed.account.handle })
  }, 60_000)

  it('refuses to verify the same Google account or email twice (409 ACCOUNT_EXISTS)', async () => {
    const suffix = unique()
    const email = `student.${suffix}@northsouth.edu`
    const credential = googleIdToken({ email, sub: `google-sub-${suffix}` })
    const first = await post<{ ticket: string }>('/api/auth/google', {
      credential,
      universitySlug: 'north-south-university',
    })
    expect(first.status).toBe(200)
    const usersBefore = await prisma.user.count()

    // Same Google account again, before any registration: still "exists" once registered below.
    const registered = await post<RegisterResponse>('/api/auth/register', {
      ...registrationFor('north-south-university'),
      verificationTicket: first.body.ticket,
    })
    expect(registered.status, registered.text).toBe(201)
    expect(await prisma.user.count()).toBe(usersBefore + 1)

    // A new Google sign-in with the same email or same Google subject is refused up front.
    const again = await post<ErrorBody>('/api/auth/google', {
      credential,
      universitySlug: 'north-south-university',
    })
    expect(again.status).toBe(409)
    expect(again.body.error.code).toBe('ACCOUNT_EXISTS')
    expect(again.body.error.message).toContain('already exists')
    // A second Google account with the same verified email is refused too.
    const sameEmail = await post<ErrorBody>('/api/auth/google', {
      credential: googleIdToken({ email, sub: `google-sub-other-${suffix}` }),
      universitySlug: 'north-south-university',
    })
    expect(sameEmail.status).toBe(409)
    expect(sameEmail.body.error.code).toBe('ACCOUNT_EXISTS')

    // Replaying the consumed ticket cannot create a second account.
    const replay = await post<ErrorBody>('/api/auth/register', {
      ...registrationFor('north-south-university'),
      verificationTicket: first.body.ticket,
    })
    expect(replay.status).toBe(409)
    expect(replay.body.error.code).toBe('ACCOUNT_EXISTS')
    expect(await prisma.user.count()).toBe(usersBefore + 1)
  }, 60_000)

  it('refuses an email outside the selected university domain (422 UNIVERSITY_EMAIL_MISMATCH)', async () => {
    const suffix = unique()
    const usersBefore = await prisma.user.count()
    // A real IUB address cannot be used to register at NSU...
    const wrongUniversity = await post<ErrorBody>('/api/auth/google', {
      credential: googleIdToken({
        email: `student.${suffix}@iub.edu.bd`,
        sub: `google-sub-${suffix}`,
      }),
      universitySlug: 'north-south-university',
    })
    expect(wrongUniversity.status).toBe(422)
    expect(wrongUniversity.body.error.code).toBe('UNIVERSITY_EMAIL_MISMATCH')
    expect(wrongUniversity.body.error.details).toEqual({
      reason: 'mismatch',
      domains: ['northsouth.edu'],
    })
    // ...nor a personal mailbox, nor a lookalike domain...
    for (const email of [
      `someone.${suffix}@gmail.com`,
      `student.${suffix}@notnorthsouth.edu`,
      `student.${suffix}@northsouth.edu.evil.example`,
    ]) {
      const refused = await post<ErrorBody>('/api/auth/google', {
        credential: googleIdToken({ email, sub: `google-sub-${suffix}` }),
        universitySlug: 'north-south-university',
      })
      expect(refused.status, email).toBe(422)
      expect(refused.body.error.code).toBe('UNIVERSITY_EMAIL_MISMATCH')
    }
    // ...so no ticket is issued and nobody is registered.
    expect(await prisma.user.count()).toBe(usersBefore)
    // The same IUB address verifies fine for IUB itself.
    const rightUniversity = await post<{ ticket: string; email: string }>('/api/auth/google', {
      credential: googleIdToken({
        email: `student.${suffix}@iub.edu.bd`,
        sub: `google-sub-${suffix}`,
      }),
      universitySlug: 'independent-university-bangladesh',
    })
    expect(rightUniversity.status, rightUniversity.text).toBe(200)
    expect(rightUniversity.body.email).toBe(`student.${suffix}@iub.edu.bd`)
  }, 60_000)

  it('refuses a university with no recognised student-email domain (422, reason unlisted)', async () => {
    const unlisted = await prisma.university.findFirst({
      where: { slug: 'brahmaputra-international-university' },
    })
    expect(unlisted).not.toBeNull()
    const result = await post<ErrorBody>('/api/auth/google', {
      credential: googleIdToken({ email: `student.${unique()}@example.edu` }),
      universitySlug: 'brahmaputra-international-university',
    })
    expect(result.status).toBe(422)
    expect(result.body.error.code).toBe('UNIVERSITY_EMAIL_MISMATCH')
    expect(result.body.error.details).toEqual({ reason: 'unlisted', domains: [] })
  }, 60_000)

  it('rejects Google tokens that are unverified, forged or for another app (401 GOOGLE_TOKEN_INVALID)', async () => {
    const suffix = unique()
    const usersBefore = await prisma.user.count()
    const cases: Array<[string, Record<string, unknown>, string?]> = [
      ['unverified email', { email: `student.${suffix}@northsouth.edu`, email_verified: false }],
      ['wrong audience', { aud: '999999999999-other.apps.googleusercontent.com' }],
      ['wrong issuer', { iss: 'https://evil.example' }],
      ['expired', { exp: Math.floor(Date.now() / 1000) - 3600 }],
      ['unknown signing key', {}, 'unknown-kid'],
    ]
    for (const [label, claims, kid] of cases) {
      const result = await post<ErrorBody>('/api/auth/google', {
        credential: googleIdToken(
          { email: `student.${suffix}@northsouth.edu`, sub: `google-sub-${suffix}`, ...claims },
          kid,
        ),
        universitySlug: 'north-south-university',
      })
      expect(result.status, label).toBe(401)
      expect(result.body.error.code, label).toBe('GOOGLE_TOKEN_INVALID')
      expect(result.text, label).not.toContain('eyJ')
    }
    expect(await prisma.user.count()).toBe(usersBefore)
  }, 60_000)
})

describe('registration ticket misuse', () => {
  it('rejects registration without a ticket or with a forged ticket, writing nothing', async () => {
    const usersBefore = await prisma.user.count()
    const missing = await post<ErrorBody>(
      '/api/auth/register',
      registrationFor('north-south-university'),
    )
    expect(missing.status).toBe(400)
    expect(missing.body.error.code).toBe('VALIDATION_ERROR')

    for (const verificationTicket of [
      'forged.ticket-value-0123456789',
      `${Buffer.from(JSON.stringify({ v: 1, email: 'a@northsouth.edu', sub: 's', uni: 'north-south-university', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url')}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`,
    ]) {
      const result = await post<ErrorBody>('/api/auth/register', {
        ...registrationFor('north-south-university'),
        verificationTicket,
      })
      expect(result.status).toBe(400)
      expect(result.body.error.code).toBe('VERIFICATION_REQUIRED')
      expect(result.body.error.message).toContain('Verify your student email')
    }
    expect(await prisma.user.count()).toBe(usersBefore)
  }, 60_000)

  it('rejects a genuine ticket for one university used to register at another', async () => {
    const suffix = unique()
    const { ticket } = signVerificationTicket({
      email: `student.${suffix}@northsouth.edu`,
      googleSubjectId: `google-sub-${suffix}`,
      universitySlug: 'north-south-university',
      appSecret: baseEnv.APP_SECRET,
    })
    const result = await post<ErrorBody>('/api/auth/register', {
      ...registrationFor('independent-university-bangladesh'),
      verificationTicket: ticket,
    })
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VERIFICATION_REQUIRED')
    expect(result.body.error.message).toContain('different university')
  }, 60_000)

  it('rejects a signed ticket whose email does not belong to the university', async () => {
    // Even a correctly signed ticket is re-checked against the domain catalog,
    // so a NSU-domain email can never be registered at IUB (and vice versa).
    const suffix = unique()
    const { ticket } = signVerificationTicket({
      email: `student.${suffix}@northsouth.edu`,
      googleSubjectId: `google-sub-${suffix}`,
      universitySlug: 'independent-university-bangladesh',
      appSecret: baseEnv.APP_SECRET,
    })
    const result = await post<ErrorBody>('/api/auth/register', {
      ...registrationFor('independent-university-bangladesh'),
      verificationTicket: ticket,
    })
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VERIFICATION_REQUIRED')
    expect(result.body.error.message).toContain('no longer matches')
  }, 60_000)

  it('rejects an expired ticket', async () => {
    const suffix = unique()
    const past = new Date(Date.now() - (VERIFICATION_TICKET_TTL_SECONDS + 60) * 1000)
    const { ticket } = signVerificationTicket({
      email: `student.${suffix}@northsouth.edu`,
      googleSubjectId: `google-sub-${suffix}`,
      universitySlug: 'north-south-university',
      appSecret: baseEnv.APP_SECRET,
      now: past,
    })
    const result = await post<ErrorBody>('/api/auth/register', {
      ...registrationFor('north-south-university'),
      verificationTicket: ticket,
    })
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VERIFICATION_REQUIRED')
  }, 60_000)

  it('rejects a ticket signed with the wrong secret', async () => {
    const suffix = unique()
    const { ticket } = signVerificationTicket({
      email: `student.${suffix}@northsouth.edu`,
      googleSubjectId: `google-sub-${suffix}`,
      universitySlug: 'north-south-university',
      appSecret: 'a-different-secret-that-is-also-long-enough-1234',
    })
    const result = await post<ErrorBody>('/api/auth/register', {
      ...registrationFor('north-south-university'),
      verificationTicket: ticket,
    })
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VERIFICATION_REQUIRED')
  }, 60_000)
})

describe('repository enforcement (defence in depth)', () => {
  it('refuses to store an unverified or mismatched identity directly through the repository', async () => {
    const usersBefore = await prisma.user.count()
    const now = new Date()
    await expect(
      registrationRepository.registerAccount(prisma, registrationFor('north-south-university'), {
        now,
        verified: {
          email: `student.${unique()}@iub.edu.bd`,
          googleSubjectId: `google-sub-${unique()}`,
          emailVerifiedAt: now,
        },
      }),
    ).rejects.toMatchObject({ kind: 'CHECK_VIOLATION' })
    // Missing / blank identity fields are refused too.
    for (const bad of [
      { email: '', googleSubjectId: 'google-sub-x', emailVerifiedAt: now },
      { email: `student.${unique()}@northsouth.edu`, googleSubjectId: '  ', emailVerifiedAt: now },
    ]) {
      await expect(
        registrationRepository.registerAccount(prisma, registrationFor('north-south-university'), {
          now,
          verified: bad,
        }),
      ).rejects.toMatchObject({ kind: 'CHECK_VIOLATION' })
    }
    expect(await prisma.user.count()).toBe(usersBefore)
  }, 60_000)

  it('reports duplicate email / Google account as ACCOUNT_EXISTS, never retrying the tag', async () => {
    const now = new Date()
    const identity = verifiedRegistrationIdentity('north-south-university')
    const first = await registrationRepository.registerAccount(
      prisma,
      registrationFor('north-south-university'),
      { now, verified: identity },
    )
    expect(first.account.handle.length).toBeGreaterThan(0)

    const duplicateEmail = await registrationRepository
      .registerAccount(prisma, registrationFor('north-south-university'), {
        now,
        verified: { ...identity, googleSubjectId: `google-sub-${unique()}` },
      })
      .then(
        () => null,
        (error: unknown) => error,
      )
    expect(duplicateEmail).toBeInstanceOf(DbError)
    expect(duplicateEmail).toMatchObject({ kind: 'CONFLICT' })
    if (duplicateEmail instanceof DbError) {
      expect(registrationRepository.isStudentIdentityConstraint(duplicateEmail.constraint)).toBe(
        true,
      )
      expect(duplicateEmail.message).toBe(registrationRepository.ACCOUNT_EXISTS_MESSAGE)
    }

    const duplicateSubject = await registrationRepository
      .registerAccount(prisma, registrationFor('north-south-university'), {
        now,
        verified: { ...identity, email: `student.${unique()}@northsouth.edu` },
      })
      .then(
        () => null,
        (error: unknown) => error,
      )
    expect(duplicateSubject).toBeInstanceOf(DbError)
    if (duplicateSubject instanceof DbError) {
      expect(registrationRepository.isStudentIdentityConstraint(duplicateSubject.constraint)).toBe(
        true,
      )
      expect(duplicateSubject.message).toBe(registrationRepository.ACCOUNT_EXISTS_MESSAGE)
    }
  }, 60_000)

  it('never logs the Google ID token, the ticket or the student email', () => {
    expect(apiOutput.length).toBeGreaterThan(0)
    expect(apiOutput).not.toContain('eyJ')
    expect(apiOutput).not.toMatch(/@northsouth\.edu|@iub\.edu\.bd/)
  })
})
