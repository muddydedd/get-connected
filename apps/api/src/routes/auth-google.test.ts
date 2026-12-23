import { createSign, generateKeyPairSync } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_WINDOW_SECONDS,
  GOOGLE_VERIFY_IP_LIMIT,
  VERIFICATION_TICKET_TTL_SECONDS,
  parseServerEnv,
  type ServerEnv,
} from '@getconnected/contracts'
import { universityEmailDomains, type PrismaClient } from '@getconnected/db'
import { createApp } from '../app.js'
import { createStudentVerification } from '../auth/google.js'
import { MemoryLiveState } from '../live-state.js'
import { createLogger } from '../logger.js'

/**
 * Unit tests for POST /api/auth/google (post-handoff owner feature).
 *
 * The Google ID tokens are signed with a locally generated RSA key and the
 * API fetches a JWKS served by a throw-away loopback HTTP server, so the
 * real RS256/caching code path runs without contacting Google. These tests
 * use a stand-in Prisma client; the full register + persist path runs against
 * PostgreSQL in tests/integration/.
 */

const CLIENT_ID = '123456789012-testclient.apps.googleusercontent.com'
const ISSUER = 'https://accounts.google.com'
const KEY_ID = 'route-test-key-1'
const APP_SECRET = 'local-test-secret-that-is-long-enough-1234'

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const TEST_JWK = {
  ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
  kid: KEY_ID,
  alg: 'RS256',
  use: 'sig',
}

let currentNow = new Date('2026-12-22T10:00:00.000Z')
const now = () => currentNow

const UNIVERSITIES: Record<string, { slug: string; name: string; shortName: string }> = {
  'north-south-university': {
    slug: 'north-south-university',
    name: 'North South University',
    shortName: 'NSU',
  },
  'independent-university-bangladesh': {
    slug: 'independent-university-bangladesh',
    name: 'Independent University, Bangladesh',
    shortName: 'IUB',
  },
  'brahmaputra-international-university': {
    slug: 'brahmaputra-international-university',
    name: 'Brahmaputra International University',
    shortName: 'BIU',
  },
}

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

function signJwt(payload: Record<string, unknown>, kid = KEY_ID): string {
  const signingInput = `${b64url({ alg: 'RS256', kid, typ: 'JWT' })}.${b64url(payload)}`
  const signer = createSign('RSA-SHA256')
  signer.update(signingInput)
  signer.end()
  return `${signingInput}.${signer.sign(privateKey).toString('base64url')}`
}

function googleToken(overrides: Record<string, unknown> = {}, kid = KEY_ID): string {
  const nowSec = Math.floor(currentNow.getTime() / 1000)
  return signJwt(
    {
      iss: ISSUER,
      aud: CLIENT_ID,
      sub: '109876543210987654321',
      email: 'student@northsouth.edu',
      email_verified: true,
      iat: nowSec,
      exp: nowSec + 3600,
      ...overrides,
    },
    kid,
  )
}

interface ApiResponse<T = Record<string, unknown>> {
  status: number
  text: string
  body: T
  headers: Headers
}

interface ErrorBody {
  error: { code: string; message: string; requestId: string; details?: Record<string, unknown> }
}

let jwksServer: Server
let jwksUrl: string
let server: Server
let baseUrl: string
let configuredEnv: ServerEnv
const userFindFirst = vi.fn()

function fakePrisma(): PrismaClient {
  return {
    university: {
      findFirst: vi.fn(async ({ where }: { where: { slug: string; isActive: boolean } }) =>
        where.isActive && Object.hasOwn(UNIVERSITIES, where.slug)
          ? (UNIVERSITIES[where.slug] as { slug: string; name: string; shortName: string })
          : null,
      ),
    },
    user: { findFirst: userFindFirst },
  } as unknown as PrismaClient
}

let ipCounter = 0
function nextIp(): string {
  ipCounter += 1
  return `203.0.113.${ipCounter % 250}`
}

async function post<T = Record<string, unknown>>(
  path: string,
  payload: unknown,
  options: { headers?: Record<string, string>; target?: string; ip?: string } = {},
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    origin: 'http://localhost:8080',
    'x-gc-client': 'web',
    'x-forwarded-for': options.ip ?? nextIp(),
    ...options.headers,
  }
  const response = await fetch(`${options.target ?? baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  })
  const text = await response.text()
  return { status: response.status, text, body: JSON.parse(text) as T, headers: response.headers }
}

async function listen(app: ReturnType<typeof createApp>): Promise<{ server: Server; url: string }> {
  const instance = createServer(app)
  await new Promise<void>((resolve) => instance.listen(0, '127.0.0.1', resolve))
  const { port } = instance.address() as AddressInfo
  return { server: instance, url: `http://127.0.0.1:${port}` }
}

async function close(instance: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    instance.closeAllConnections?.()
    instance.close(() => resolve())
  })
}

beforeAll(async () => {
  jwksServer = createServer((_req, res) => {
    res.writeHead(200, {
      'content-type': 'application/json',
      'cache-control': 'public, max-age=3600',
    })
    res.end(JSON.stringify({ keys: [TEST_JWK] }))
  })
  await new Promise<void>((resolve) => jwksServer.listen(0, '127.0.0.1', resolve))
  const jwksPort = (jwksServer.address() as AddressInfo).port
  jwksUrl = `http://127.0.0.1:${jwksPort}/certs`

  configuredEnv = parseServerEnv({
    DATABASE_URL: 'postgresql://getconnected:local_dev_only_change_me@127.0.0.1:1/getconnected',
    APP_SECRET,
    LOG_LEVEL: 'silent',
    NODE_ENV: 'test',
    GOOGLE_CLIENT_ID: CLIENT_ID,
    GOOGLE_JWKS_URL: jwksUrl,
    GOOGLE_ISSUER: ISSUER,
  })
  const started = await listen(
    createApp({
      env: configuredEnv,
      logger: createLogger('silent'),
      prisma: fakePrisma(),
      liveState: new MemoryLiveState(),
      now,
    }),
  )
  server = started.server
  baseUrl = started.url
})

afterAll(async () => {
  await close(server)
  await close(jwksServer)
})

beforeEach(() => {
  currentNow = new Date('2026-12-22T10:00:00.000Z')
  userFindFirst.mockReset()
  userFindFirst.mockResolvedValue(null)
})

const validBody = {
  credential: 'placeholder-replaced-per-test',
  universitySlug: 'north-south-university',
}

describe('POST /api/auth/google validation and gates', () => {
  it('passes through the CSRF + trusted-origin gate', async () => {
    const result = await post<ErrorBody>(
      '/api/auth/google',
      { ...validBody, credential: googleToken() },
      {
        headers: { origin: 'https://evil.example' },
      },
    )
    expect(result.status).toBe(403)
    expect(result.body.error.code).toBe('FORBIDDEN')
    expect(userFindFirst).not.toHaveBeenCalled()
  })

  it('validates the body (credential + catalog university slug)', async () => {
    const bad = await post<ErrorBody>('/api/auth/google', {
      credential: 'x',
      universitySlug: 'Not A Slug',
    })
    expect(bad.status).toBe(400)
    expect(bad.body.error.code).toBe('VALIDATION_ERROR')
    const paths = ((bad.body.error.details?.['issues'] ?? []) as Array<{ path: string }>).map(
      (issue) => issue.path,
    )
    expect(paths).toEqual(expect.arrayContaining(['credential', 'universitySlug']))

    const extra = await post<ErrorBody>('/api/auth/google', {
      ...validBody,
      credential: googleToken(),
      admin: true,
    })
    expect(extra.status).toBe(400)
  })

  it('returns 400 for an unknown or inactive university before checking the token', async () => {
    const result = await post<ErrorBody>('/api/auth/google', {
      credential: 'any-token-value-that-is-long-enough',
      universitySlug: 'no-such-university',
    })
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('VALIDATION_ERROR')
    expect(JSON.stringify(result.body.error.details)).toContain('universitySlug')
  })

  it('fails closed with 503 GOOGLE_NOT_CONFIGURED when GOOGLE_CLIENT_ID is absent', async () => {
    const { GOOGLE_CLIENT_ID: _omit, ...withoutGoogle } = {
      DATABASE_URL: 'postgresql://getconnected:local_dev_only_change_me@127.0.0.1:1/getconnected',
      APP_SECRET,
      LOG_LEVEL: 'silent',
      NODE_ENV: 'test',
      GOOGLE_CLIENT_ID: CLIENT_ID,
    }
    const started = await listen(
      createApp({
        env: parseServerEnv(withoutGoogle),
        logger: createLogger('silent'),
        prisma: fakePrisma(),
        liveState: new MemoryLiveState(),
        now,
      }),
    )
    try {
      const result = await post<ErrorBody>(
        '/api/auth/google',
        { ...validBody, credential: googleToken() },
        {
          target: started.url,
        },
      )
      expect(result.status).toBe(503)
      expect(result.body.error.code).toBe('GOOGLE_NOT_CONFIGURED')
      expect(userFindFirst).not.toHaveBeenCalled()
    } finally {
      await close(started.server)
    }
  })
})

describe('POST /api/auth/google verification', () => {
  it('rejects a forged or malformed token with 401 GOOGLE_TOKEN_INVALID', async () => {
    const forged = await post<ErrorBody>('/api/auth/google', {
      ...validBody,
      credential: googleToken({ email: 'student@iub.edu.bd' }, 'unknown-kid'),
    })
    expect(forged.status).toBe(401)
    expect(forged.body.error.code).toBe('GOOGLE_TOKEN_INVALID')

    const malformed = await post<ErrorBody>('/api/auth/google', {
      ...validBody,
      credential: 'this-is-not-a-google-id-token',
    })
    expect(malformed.status).toBe(401)
    expect(malformed.body.error.code).toBe('GOOGLE_TOKEN_INVALID')
    expect(malformed.text).not.toContain('this-is-not-a-google-id-token')
    expect(userFindFirst).not.toHaveBeenCalled()
  })

  it('returns a ticket for a Google account on the selected university domain', async () => {
    const credential = googleToken({ email: 'Student@NorthSouth.edu' })
    const result = await post<Record<string, unknown>>('/api/auth/google', {
      ...validBody,
      credential,
    })
    expect(result.status).toBe(200)
    expect(result.headers.get('cache-control')).toBe('no-store')
    const body = result.body as {
      ticket: string
      email: string
      university: { slug: string; name: string; shortName: string }
      expiresAt: string
    }
    expect(body.email).toBe('student@northsouth.edu')
    expect(body.university).toEqual(UNIVERSITIES['north-south-university'])
    expect(body.expiresAt).toBe(
      new Date(
        (Math.floor(currentNow.getTime() / 1000) + VERIFICATION_TICKET_TTL_SECONDS) * 1000,
      ).toISOString(),
    )
    // The raw Google credential is never echoed back.
    expect(result.text).not.toContain(credential)
    // The ticket verifies with the shared secret and names the same university.
    const verifier = createStudentVerification({ env: configuredEnv, now })
    expect(verifier.verifyTicket(body.ticket)).toMatchObject({
      email: 'student@northsouth.edu',
      googleSubjectId: '109876543210987654321',
      universitySlug: 'north-south-university',
    })
  })

  it('accepts a student on an allow-listed subdomain (BRACU g.bracu.ac.bd-style)', async () => {
    // IUB lists iub.edu.bd; a subdomain address such as mail.iub.edu.bd also passes.
    const result = await post<Record<string, unknown>>('/api/auth/google', {
      credential: googleToken({ email: 'student@mail.iub.edu.bd' }),
      universitySlug: 'independent-university-bangladesh',
    })
    expect(result.status).toBe(200)
    expect((result.body as { email: string }).email).toBe('student@mail.iub.edu.bd')
  })

  it('refuses an email from another university with 422 UNIVERSITY_EMAIL_MISMATCH', async () => {
    const result = await post<ErrorBody>('/api/auth/google', {
      ...validBody,
      credential: googleToken({ email: 'student@iub.edu.bd' }),
    })
    expect(result.status).toBe(422)
    expect(result.body.error.code).toBe('UNIVERSITY_EMAIL_MISMATCH')
    expect(result.body.error.message).toContain('North South University')
    expect(result.body.error.message).toContain('@northsouth.edu')
    expect(result.body.error.details).toEqual({
      reason: 'mismatch',
      domains: ['northsouth.edu'],
    })
    // A personal mailbox is refused the same way.
    const personal = await post<ErrorBody>('/api/auth/google', {
      ...validBody,
      credential: googleToken({ email: 'someone@gmail.com' }),
    })
    expect(personal.status).toBe(422)
    expect(personal.body.error.code).toBe('UNIVERSITY_EMAIL_MISMATCH')
  })

  it('says so when the selected university has no recognised student-email domain', async () => {
    expect(universityEmailDomains('brahmaputra-international-university')).toEqual([])
    const result = await post<ErrorBody>('/api/auth/google', {
      credential: googleToken({ email: 'student@example.edu' }),
      universitySlug: 'brahmaputra-international-university',
    })
    expect(result.status).toBe(422)
    expect(result.body.error.code).toBe('UNIVERSITY_EMAIL_MISMATCH')
    expect(result.body.error.details).toEqual({ reason: 'unlisted', domains: [] })
    expect(result.body.error.message).toContain('can\u2019t be created right now')
  })

  it('refuses a second account for the same email or Google account with 409 ACCOUNT_EXISTS', async () => {
    userFindFirst.mockResolvedValue({ id: 'user-existing' })
    const result = await post<ErrorBody>('/api/auth/google', {
      ...validBody,
      credential: googleToken(),
    })
    expect(result.status).toBe(409)
    expect(result.body.error.code).toBe('ACCOUNT_EXISTS')
    expect(userFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [{ email: 'student@northsouth.edu' }, { googleSubjectId: '109876543210987654321' }],
        },
      }),
    )
  })

  it('throttles verification attempts per client address', async () => {
    const ip = '198.51.100.77'
    const limit = GOOGLE_VERIFY_IP_LIMIT
    expect(limit).toBeGreaterThan(0)
    expect(AUTH_WINDOW_SECONDS).toBeGreaterThan(0)
    for (let attempt = 1; attempt <= limit; attempt += 1) {
      const result = await post(
        '/api/auth/google',
        { ...validBody, credential: googleToken() },
        { ip },
      )
      expect(result.status, `attempt ${attempt}`).toBe(200)
    }
    const blocked = await post<ErrorBody>(
      '/api/auth/google',
      { ...validBody, credential: googleToken() },
      { ip },
    )
    expect(blocked.status).toBe(429)
    expect(blocked.body.error.code).toBe('RATE_LIMITED')
    // Another address is unaffected.
    const other = await post('/api/auth/google', { ...validBody, credential: googleToken() })
    expect(other.status).toBe(200)
  })
})
