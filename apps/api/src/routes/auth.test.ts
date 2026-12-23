import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { liveKeys, parseServerEnv, type ServerEnv } from '@getconnected/contracts'
import type { PrismaClient } from '@getconnected/db'
import { createApp } from '../app.js'
import { createStudentVerification, type StudentVerification } from '../auth/google.js'
import { hmacRef } from '../auth/tokens.js'
import { MemoryLiveState } from '../live-state.js'
import { createLogger } from '../logger.js'

/**
 * Unit tests for POST /api/auth/register (P06.04, P06.02).
 *
 * These cover the request-validation, verification-ticket and age-gate paths,
 * which reject before any database access. The success path, tag collisions
 * and atomicity run against a real isolated PostgreSQL in
 * tests/integration/registration.test.ts.
 */

const baseSource = {
  DATABASE_URL: 'postgresql://getconnected:local_dev_only_change_me@127.0.0.1:1/getconnected',
  APP_SECRET: 'local-test-secret-that-is-long-enough-1234',
  LOG_LEVEL: 'silent',
  NODE_ENV: 'test',
}
const env: ServerEnv = parseServerEnv(baseSource)

const validDetails = {
  nickname: 'Muddy',
  password: 'MuddyPass1',
  gender: 'MALE',
  dateOfBirth: '2003-08-14',
  universitySlug: 'north-south-university',
  major: { kind: 'catalog', slug: 'cse' },
  interests: ['gaming'],
  hobbies: ['#Gardening'],
  recoveryAnswer: 'Biryani',
  acceptedTerms: true,
}

/** Ticket signer sharing APP_SECRET + clock with the app under test. */
let ticketIssuer: StudentVerification

/**
 * A registration body with a fresh, valid student-email verification ticket
 * (post-handoff owner feature: registration requires one).
 */
function registerBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const universitySlug =
    typeof overrides['universitySlug'] === 'string'
      ? overrides['universitySlug']
      : validDetails.universitySlug
  const ticket = ticketIssuer.issueTicket({
    email: 'student@northsouth.edu',
    googleSubjectId: 'google-sub-1234567890',
    universitySlug,
  }).ticket
  return { ...validDetails, verificationTicket: ticket, ...overrides }
}

interface RegisterIssue {
  path: string
  message: string
}
interface ErrorResponse {
  error: {
    code: string
    message: string
    requestId: string
    details?: { issues?: RegisterIssue[] }
  }
}

/** A Prisma stand-in that fails loudly if the rejected paths touch the database. */
const noDatabase = new Proxy(
  {},
  {
    get() {
      throw new Error('Validation must reject before the database is touched')
    },
  },
) as PrismaClient

let server: Server
let baseUrl: string
let currentNow = new Date('2026-08-14T06:00:00.000Z')
let minAgeYears: number | undefined
let liveState: MemoryLiveState

/** Headers a same-origin browser request from the web app carries (CSRF gate). */
const CLIENT_HEADERS = {
  origin: 'http://localhost:8080',
  'x-gc-client': 'web',
}

async function post(
  payload: unknown,
  path = '/api/auth/register',
  headers: Record<string, string> = CLIENT_HEADERS,
): Promise<{ status: number; text: string; body: ErrorResponse }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  })
  const text = await response.text()
  return { status: response.status, text, body: JSON.parse(text) as ErrorResponse }
}

beforeAll(async () => {
  liveState = new MemoryLiveState()
  ticketIssuer = createStudentVerification({ env, now: () => currentNow })
  const app = createApp({
    env,
    logger: createLogger('silent'),
    prisma: noDatabase,
    liveState,
    now: () => currentNow,
  })
  // Re-mount the router with a configurable minimum age for the 18+ case.
  server = createServer(app)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${port}`
  minAgeYears = env.SIGNUP_MIN_AGE_YEARS
})

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections?.()
    server.close(() => resolve())
  })
})

describe('POST /api/auth/register validation (P06.04)', () => {
  it('rejects malformed JSON with the standard error envelope', async () => {
    const result = await post('{"nickname": "Muddy",')
    expect(result.status).toBe(400)
    expect(result.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Request body is not valid JSON',
    })
    expect(result.body.error.requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('reports every invalid field with its path and never echoes secret values', async () => {
    const result = await post(
      registerBody({
        password: 'short',
        recoveryAnswer: 'x',
        acceptedTerms: false,
        nickname: 'Muddy#4Y22',
      }),
    )
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VALIDATION_ERROR')
    expect(result.body.error.message).toBe('Registration details are not valid')
    const paths = (result.body.error.details?.issues ?? []).map((issue) => issue.path)
    expect(paths).toEqual(
      expect.arrayContaining(['password', 'recoveryAnswer', 'acceptedTerms', 'nickname']),
    )
    expect(result.text).not.toContain('short')
    expect(result.text).not.toContain('Muddy#4Y22')
  })

  it('rejects a request that omits required fields or adds unknown ones', async () => {
    const missing = await post({ nickname: 'Muddy' })
    expect(missing.status).toBe(400)
    const missingPaths = (missing.body.error.details?.issues ?? []).map((issue) => issue.path)
    expect(missingPaths).toEqual(
      expect.arrayContaining([
        'password',
        'gender',
        'dateOfBirth',
        'universitySlug',
        'major',
        'recoveryAnswer',
        'acceptedTerms',
        'verificationTicket',
      ]),
    )

    const extra = await post(registerBody({ role: 'ADMIN' }))
    expect(extra.status).toBe(400)
    expect((extra.body.error.details?.issues ?? []).map((issue) => issue.path)).toContain('')
  })

  it('rejects impossible calendar dates before the age gate', async () => {
    const result = await post(registerBody({ dateOfBirth: '2003-02-29' }))
    expect(result.status).toBe(400)
    expect(result.body.error.details?.issues).toEqual([
      { path: 'dateOfBirth', message: 'Enter a valid date of birth (YYYY-MM-DD)' },
    ])
  })
})

describe('POST /api/auth/register age gate (P06.02)', () => {
  it('rejects an under-age date of birth with the configured minimum', async () => {
    currentNow = new Date('2026-08-14T06:00:00.000Z')
    const result = await post(registerBody({ dateOfBirth: '2010-08-15' }))
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VALIDATION_ERROR')
    expect(result.body.error.details?.issues).toEqual([
      {
        path: 'dateOfBirth',
        message: `You must be at least ${minAgeYears ?? 16} years old to create an account.`,
      },
    ])
  })

  it('evaluates "today" on the Asia/Dhaka calendar date', async () => {
    // 18:00 UTC on 13 Aug is 00:00 on 14 Aug in Dhaka (UTC+6), so someone born
    // on 14 Aug 2010 turns 16 and passes validation. The request then reaches
    // the repository, which fails loudly against the stub (not a 400).
    currentNow = new Date('2026-08-13T18:00:00.000Z')
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...CLIENT_HEADERS },
      body: JSON.stringify(registerBody({ dateOfBirth: '2010-08-14' })),
    })
    expect(response.status).not.toBe(400)
    expect(response.status).not.toBe(201)

    // One minute earlier it is still 23:59 on 13 Aug in Dhaka: still 15.
    currentNow = new Date('2026-08-13T17:59:00.000Z')
    const young = await post(registerBody({ dateOfBirth: '2010-08-14' }))
    expect(young.status).toBe(400)
    expect(young.body.error.details?.issues?.[0]?.message).toContain('at least 16 years old')
  })

  it('rejects dates in the future relative to Dhaka', async () => {
    currentNow = new Date('2026-08-13T18:00:00.000Z')
    const result = await post(registerBody({ dateOfBirth: '2026-08-15' }))
    expect(result.status).toBe(400)
    expect(result.body.error.details?.issues).toEqual([
      { path: 'dateOfBirth', message: 'Date of birth cannot be in the future.' },
    ])
  })
})

describe('POST /api/auth/register student-email verification ticket', () => {
  it('refuses to create an account without a valid ticket and never touches the database', async () => {
    const { verificationTicket: _omitted, ...unticketed } = registerBody()
    const missing = await post(unticketed)
    expect(missing.status).toBe(400)
    expect(missing.body.error.code).toBe('VALIDATION_ERROR')
    expect((missing.body.error.details?.issues ?? []).map((issue) => issue.path)).toContain(
      'verificationTicket',
    )

    const forged = await post({
      ...unticketed,
      verificationTicket: 'forged.ticket-value-1234567890',
    })
    expect(forged.status).toBe(400)
    expect(forged.body.error.code).toBe('VERIFICATION_REQUIRED')
    expect(forged.body.error.details?.issues?.[0]?.path).toBe('verificationTicket')
  })

  it('refuses a ticket issued for a different university', async () => {
    const body = registerBody()
    const otherUniversity = ticketIssuer.issueTicket({
      email: 'student@bracu.ac.bd',
      googleSubjectId: 'google-sub-1234567890',
      universitySlug: 'brac-university',
    }).ticket
    const result = await post({ ...body, verificationTicket: otherUniversity })
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VERIFICATION_REQUIRED')
    expect(result.body.error.message).toContain('different university')
  })

  it('refuses an expired ticket even when the signature is valid', async () => {
    currentNow = new Date('2026-08-14T06:00:00.000Z')
    const body = registerBody()
    // Tickets live 30 minutes; move the clock past that.
    currentNow = new Date('2026-08-14T06:31:00.000Z')
    const result = await post(body)
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VERIFICATION_REQUIRED')
    currentNow = new Date('2026-08-14T06:00:00.000Z')
  })

  it('refuses a ticket whose email does not belong to the selected university', async () => {
    // Signed by the server, but the domain does not match the university the
    // request selects (for example a tampered or stale client state).
    const ticket = ticketIssuer.issueTicket({
      email: 'student@northsouth.edu',
      googleSubjectId: 'google-sub-1234567890',
      universitySlug: 'independent-university-bangladesh',
    }).ticket
    const result = await post(
      registerBody({
        universitySlug: 'independent-university-bangladesh',
        verificationTicket: ticket,
      }),
    )
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VERIFICATION_REQUIRED')
    expect(result.body.error.message).toContain('no longer matches')
  })
})

// ---------------------------------------------------------------------------
// Phase 07 - trusted-origin + CSRF gate and request validation
// ---------------------------------------------------------------------------

describe('auth CSRF and trusted-origin gate (P07.01)', () => {
  const loginBody = { handle: 'Muddy#4Y22', password: 'MuddyPass1', rememberMe: false }

  it('rejects a state-changing auth call without the client header', async () => {
    const result = await post(loginBody, '/api/auth/login', { origin: 'http://localhost:8080' })
    expect(result.status).toBe(403)
    expect(result.body.error.code).toBe('FORBIDDEN')
    expect(result.text).not.toContain('MuddyPass1')
  })

  it('rejects a cross-site Origin even with the client header', async () => {
    const result = await post(loginBody, '/api/auth/login', {
      origin: 'https://evil.example',
      'x-gc-client': 'web',
    })
    expect(result.status).toBe(403)
    expect(result.body.error.code).toBe('FORBIDDEN')
  })

  it('rejects a request with neither Origin nor Referer', async () => {
    const result = await post(loginBody, '/api/auth/login', { 'x-gc-client': 'web' })
    expect(result.status).toBe(403)
    expect(result.body.error.code).toBe('FORBIDDEN')
  })

  it('accepts a trusted Origin + client header and then applies validation', async () => {
    const result = await post({ handle: '', password: '' }, '/api/auth/login')
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VALIDATION_ERROR')
    const paths = (result.body.error.details?.issues ?? []).map((issue) => issue.path)
    expect(paths).toEqual(expect.arrayContaining(['handle', 'password']))
  })

  it('does not gate safe methods (GET session) on CSRF headers', async () => {
    const response = await fetch(`${baseUrl}/api/auth/session`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ role: 'anonymous' })
  })

  it('accepts the loopback-forwarded web host as a trusted origin (standalone Next proxy)', async () => {
    const result = await post({ handle: '', password: '' }, '/api/auth/login', {
      origin: 'http://127.0.0.1:3100',
      'x-forwarded-host': '127.0.0.1:3100',
      'x-gc-client': 'web',
    })
    // Passed the CSRF gate; reaches login validation and stops before any DB
    // access because the body is invalid (the stub would throw otherwise).
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VALIDATION_ERROR')

    // A foreign Origin never matches the forwarded web host.
    const spoofed = await post(loginBody, '/api/auth/login', {
      origin: 'http://attacker.example',
      'x-forwarded-host': '127.0.0.1:3100',
      'x-gc-client': 'web',
    })
    expect(spoofed.status).toBe(403)
    expect(spoofed.body.error.code).toBe('FORBIDDEN')
  })
})

describe('Phase 07 validation and guards (P07.01-P07.05)', () => {
  it('validates recovery verification fields', async () => {
    const result = await post({ handle: 'Muddy#4Y22' }, '/api/auth/recovery/verify')
    expect(result.status).toBe(400)
    const paths = (result.body.error.details?.issues ?? []).map((issue) => issue.path)
    expect(paths).toEqual(
      expect.arrayContaining(['dateOfBirth', 'universitySlug', 'recoveryAnswer']),
    )
  })

  it('validates the reset password body (weak password, malformed code)', async () => {
    const result = await post({ code: 'nope', password: 'short' }, '/api/auth/reset-password')
    expect(result.status).toBe(400)
    const paths = (result.body.error.details?.issues ?? []).map((issue) => issue.path)
    expect(paths).toEqual(expect.arrayContaining(['code', 'password']))
  })

  it('rejects a reset without a reset session cookie before touching recovery codes', async () => {
    const result = await post(
      { code: 'ABCD-EFGH-JKLM', password: 'NewPassw0rd' },
      '/api/auth/reset-password',
    )
    expect(result.status).toBe(401)
    expect(result.body.error.code).toBe('UNAUTHORIZED')
    expect(result.body.error.message).toContain('reset session has expired')
  })

  it('guards recovery-code regeneration for members only', async () => {
    const result = await post({ password: 'MuddyPass1' }, '/api/auth/recovery-codes/regenerate')
    expect(result.status).toBe(403)
    expect(result.body.error.code).toBe('SIGNUP_REQUIRED')
  })

  it('validates the guest nickname like an account nickname', async () => {
    for (const nickname of ['A', 'Bad#Name', 'x'.repeat(21), 'Has\u0000Null']) {
      const result = await post({ nickname }, '/api/auth/guest')
      expect(result.status, nickname).toBe(400)
      expect(result.body.error.code).toBe('VALIDATION_ERROR')
    }
  })

  it('ends a guest session idempotently with a cleared cookie', async () => {
    const response = await fetch(`${baseUrl}/api/auth/guest`, {
      method: 'DELETE',
      headers: CLIENT_HEADERS,
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    const cookies = response.headers.getSetCookie()
    expect(
      cookies.some((cookie) => cookie.startsWith('gc_guest=;') && cookie.includes('Max-Age=0')),
    ).toBe(true)
  })

  it('clears the browser-keyed guest block list when the guest session ends (P10.04)', async () => {
    // A guest is created in this browser; that browser then blocks a member.
    const created = await fetch(`${baseUrl}/api/auth/guest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...CLIENT_HEADERS },
      body: JSON.stringify({ nickname: 'NightOwl' }),
    })
    expect(created.status).toBe(200)
    const setCookies = created.headers.getSetCookie()
    const cookieValue = (name: string) =>
      setCookies
        .find((cookie) => cookie.startsWith(`${name}=`))
        ?.split(';')[0]
        ?.slice(name.length + 1) ?? ''
    const guestId = cookieValue('gc_guest')
    const browserToken = cookieValue('gc_browser')
    expect(guestId).not.toBe('')
    expect(browserToken).not.toBe('')
    const browserRef = hmacRef(env.APP_SECRET, `browser:${browserToken}`)
    const blockKey = liveKeys.guestBlock(browserRef)
    await liveState.set(blockKey, JSON.stringify(['00000000-0000-4000-8000-0000000000aa']), 3600)

    // Ending the session removes the guest identity and the temporary blocks.
    const ended = await fetch(`${baseUrl}/api/auth/guest`, {
      method: 'DELETE',
      headers: {
        ...CLIENT_HEADERS,
        cookie: `gc_guest=${guestId}; gc_browser=${browserToken}`,
      },
    })
    expect(ended.status).toBe(200)
    expect(await liveState.get(liveKeys.guestSession(guestId))).toBeNull()
    expect(await liveState.get(blockKey)).toBeNull()

    // A different browser's list is never touched by this session ending.
    const otherRef = hmacRef(env.APP_SECRET, 'browser:another-browser-token')
    await liveState.set(liveKeys.guestBlock(otherRef), JSON.stringify([]), 3600)
    await fetch(`${baseUrl}/api/auth/guest`, {
      method: 'DELETE',
      headers: { ...CLIENT_HEADERS, cookie: `gc_guest=${guestId}; gc_browser=${browserToken}` },
    })
    expect(await liveState.get(liveKeys.guestBlock(otherRef))).toBe(JSON.stringify([]))
    await liveState.del(liveKeys.guestBlock(otherRef))
  })
})
