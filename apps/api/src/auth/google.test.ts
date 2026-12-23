import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  GOOGLE_JWKS_URL,
  VERIFICATION_TICKET_TTL_SECONDS,
  parseServerEnv,
  type ServerEnv,
} from '@getconnected/contracts'
import { GoogleTokenError, createStudentVerification, type StudentVerification } from './google.js'

/**
 * Unit tests for Google student-email verification (post-handoff owner
 * feature): RS256 ID-token checks against a JWKS, ticket signing/expiry and
 * fail-closed behaviour when no client ID is configured.
 */

const CLIENT_ID = '123456789012-testclient.apps.googleusercontent.com'
const KEY_ID = 'test-key-1'
const ISSUER = 'https://accounts.google.com'

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const { publicKey: otherPublicKey, privateKey: otherPrivateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
})

function jwkFor(key: KeyObject, kid: string): Record<string, unknown> {
  return {
    ...(key.export({ format: 'jwk' }) as Record<string, unknown>),
    kid,
    alg: 'RS256',
    use: 'sig',
  }
}

const TEST_JWK = jwkFor(publicKey, KEY_ID)
const OTHER_JWK = jwkFor(otherPublicKey, 'test-key-2')

const baseSource = {
  DATABASE_URL: 'postgresql://getconnected:local_dev_only_change_me@127.0.0.1:1/getconnected',
  APP_SECRET: 'local-test-secret-that-is-long-enough-1234',
  LOG_LEVEL: 'silent',
  NODE_ENV: 'test',
  GOOGLE_CLIENT_ID: CLIENT_ID,
  GOOGLE_JWKS_URL: 'http://127.0.0.1:4999/certs',
}

let currentNow = new Date('2026-12-22T10:00:00.000Z')
const now = () => currentNow

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

function signJwt(
  payload: Record<string, unknown>,
  options: { header?: Record<string, unknown>; key?: KeyObject } = {},
): string {
  const header = options.header ?? { alg: 'RS256', kid: KEY_ID, typ: 'JWT' }
  const signingInput = `${b64url(header)}.${b64url(payload)}`
  const signer = createSign('RSA-SHA256')
  signer.update(signingInput)
  signer.end()
  return `${signingInput}.${signer.sign(options.key ?? privateKey).toString('base64url')}`
}

function validPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const nowSec = Math.floor(currentNow.getTime() / 1000)
  return {
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: '109876543210987654321',
    email: 'Student@IUB.edu.bd',
    email_verified: true,
    iat: nowSec,
    exp: nowSec + 3600,
    ...overrides,
  }
}

function jsonResponse(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function jwksFetch(...keys: Array<Record<string, unknown>>) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => jsonResponse({ keys }))
}

function makeVerifier(
  options: { env?: ServerEnv; fetchImpl?: typeof fetch; clock?: () => Date } = {},
) {
  const env = options.env ?? parseServerEnv(baseSource)
  const fetchImpl = options.fetchImpl ?? jwksFetch(TEST_JWK, OTHER_JWK)
  return {
    verifier: createStudentVerification({
      env,
      now: options.clock ?? now,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }),
    fetchImpl,
  }
}

async function rejection(promise: Promise<unknown>): Promise<GoogleTokenError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(GoogleTokenError)
    return error as GoogleTokenError
  }
  throw new Error('expected the verification to be rejected')
}

describe('Google ID token verification', () => {
  it('accepts a correctly signed token and returns the normalised email and subject', async () => {
    const { verifier } = makeVerifier()
    expect(verifier.configured).toBe(true)
    const identity = await verifier.verifyCredential(signJwt(validPayload()))
    expect(identity).toEqual({ sub: '109876543210987654321', email: 'student@iub.edu.bd' })
  })

  it('tolerates Google issuer alias, audience arrays and string email_verified', async () => {
    const { verifier } = makeVerifier()
    const alias = await verifier.verifyCredential(
      signJwt(validPayload({ iss: 'accounts.google.com' })),
    )
    expect(alias.email).toBe('student@iub.edu.bd')
    const arrayAud = await verifier.verifyCredential(
      signJwt(validPayload({ aud: ['other-client', CLIENT_ID], email_verified: 'true' })),
    )
    expect(arrayAud.sub).toBe('109876543210987654321')
  })

  it('rejects malformed tokens and anything that is not an RS256 JWT', async () => {
    const { verifier } = makeVerifier()
    for (const credential of ['', 'not-a-jwt', 'a.b', 'a.b.c.d', 'a.b.!!!']) {
      expect((await rejection(verifier.verifyCredential(credential))).reason).toBe('malformed')
    }
    const none = `${b64url({ alg: 'none', kid: KEY_ID })}.${b64url(validPayload())}.c2ln`
    expect((await rejection(verifier.verifyCredential(none))).reason).toBe('alg')
    const hs = signJwt(validPayload(), { header: { alg: 'HS256', kid: KEY_ID } })
    expect((await rejection(verifier.verifyCredential(hs))).reason).toBe('alg')
    const noKid = signJwt(validPayload(), { header: { alg: 'RS256' } })
    expect((await rejection(verifier.verifyCredential(noKid))).reason).toBe('kid')
  })

  it('rejects tampered payloads and tokens signed by another key', async () => {
    const { verifier } = makeVerifier()
    const token = signJwt(validPayload())
    const [header, payload, signature] = token.split('.') as [string, string, string]
    const tampered = b64url({ ...validPayload(), email: 'student@northsouth.edu' })
    expect(
      (await rejection(verifier.verifyCredential(`${header}.${tampered}.${signature}`))).reason,
    ).toBe('signature')
    const forged = signJwt(validPayload(), {
      header: { alg: 'RS256', kid: KEY_ID },
      key: otherPrivateKey,
    })
    expect((await rejection(verifier.verifyCredential(forged))).reason).toBe('signature')
    expect(signature.length > 0).toBe(true)
    expect(payload.length > 0).toBe(true)
  })

  it('checks issuer, audience, expiry, nbf/iat, email_verified, email and sub claims', async () => {
    const { verifier } = makeVerifier()
    const nowSec = Math.floor(currentNow.getTime() / 1000)
    const cases: Array<[string, Record<string, unknown>]> = [
      ['issuer', { iss: 'https://evil.example' }],
      ['issuer', { iss: undefined }],
      ['audience', { aud: 'another-client.apps.googleusercontent.com' }],
      ['audience', { aud: ['another-client'] }],
      ['audience', { aud: undefined }],
      ['expired', { exp: nowSec - 31 }],
      ['expired', { exp: undefined }],
      ['expired', { exp: String(nowSec + 3600) }],
      ['iat', { iat: nowSec + 61 }],
      ['nbf', { nbf: nowSec + 61 }],
      ['email-unverified', { email_verified: false }],
      ['email-unverified', { email_verified: undefined }],
      ['email-unverified', { email_verified: 'false' }],
      ['email', { email: 'not-an-email' }],
      ['email', { email: undefined }],
      ['sub', { sub: '' }],
      ['sub', { sub: undefined }],
      ['sub', { sub: 12345 }],
      ['sub', { sub: 'x'.repeat(256) }],
    ]
    for (const [reason, patch] of cases) {
      const token = signJwt(validPayload(patch))
      expect(
        (await rejection(verifier.verifyCredential(token))).reason,
        JSON.stringify(patch),
      ).toBe(reason)
    }
    // Small clock skew on expiry is tolerated (30 seconds).
    const skewed = signJwt(validPayload({ exp: nowSec - 20 }))
    expect((await verifier.verifyCredential(skewed)).email).toBe('student@iub.edu.bd')
  })

  it('fails closed when no Google client ID is configured', async () => {
    const { GOOGLE_CLIENT_ID: _omit, ...withoutClientId } = baseSource
    const fetchImpl = jwksFetch(TEST_JWK)
    const { verifier } = makeVerifier({ env: parseServerEnv(withoutClientId), fetchImpl })
    expect(verifier.configured).toBe(false)
    expect((await rejection(verifier.verifyCredential(signJwt(validPayload())))).reason).toBe(
      'not-configured',
    )
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('JWKS fetching and caching', () => {
  it('caches the key set, refuses unknown kids during the cooldown, then picks up rotated keys', async () => {
    const fetchImpl = jwksFetch(TEST_JWK)
    const { verifier } = makeVerifier({ fetchImpl })
    await verifier.verifyCredential(signJwt(validPayload()))
    await verifier.verifyCredential(signJwt(validPayload()))
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe('http://127.0.0.1:4999/certs')

    // Unknown kid inside the refresh cooldown: no refetch, key unavailable.
    const rotated = signJwt(validPayload(), {
      header: { alg: 'RS256', kid: 'test-key-2' },
      key: otherPrivateKey,
    })
    expect((await rejection(verifier.verifyCredential(rotated))).reason).toBe('key-unavailable')
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    // After the cooldown the key set is fetched again and the rotated key works.
    fetchImpl.mockImplementation(async () => jsonResponse({ keys: [TEST_JWK, OTHER_JWK] }))
    currentNow = new Date(currentNow.getTime() + 6000)
    expect((await verifier.verifyCredential(rotated)).sub).toBe('109876543210987654321')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('reports JWKS outages and malformed key sets as token rejections', async () => {
    const failing = vi.fn(async () => new Response('down', { status: 500 }))
    const { verifier } = makeVerifier({ fetchImpl: failing as unknown as typeof fetch })
    expect((await rejection(verifier.verifyCredential(signJwt(validPayload())))).reason).toBe(
      'jwks-unavailable',
    )

    const malformed = vi.fn(async () => jsonResponse({ keys: [{ kty: 'RSA', kid: 'x' }] }))
    const second = makeVerifier({ fetchImpl: malformed as unknown as typeof fetch })
    expect(
      (await rejection(second.verifier.verifyCredential(signJwt(validPayload())))).reason,
    ).toBe('jwks-invalid')
  })

  it('always uses Google issuer and key set in production, ignoring test overrides', async () => {
    const productionEnv = parseServerEnv({
      DATABASE_URL: 'postgresql://gc:realStrongPassword@db:5432/getconnected',
      APP_SECRET: 'a-real-production-secret-value-0123456789abcdef',
      NODE_ENV: 'production',
      REDIS_URL: 'rediss://:realRedisPassword@cache:6379',
      WEB_ORIGIN: 'https://getconnected.example',
      GOOGLE_CLIENT_ID: CLIENT_ID,
      GOOGLE_JWKS_URL: 'http://127.0.0.1:4999/certs',
      GOOGLE_ISSUER: 'https://evil.example',
    })
    const fetchImpl = jwksFetch(TEST_JWK)
    const { verifier } = makeVerifier({ env: productionEnv, fetchImpl })
    // An issuer override is ignored: tokens from it are rejected.
    expect(
      (
        await rejection(
          verifier.verifyCredential(signJwt(validPayload({ iss: 'https://evil.example' }))),
        )
      ).reason,
    ).toBe('issuer')
    // A Google-issued token is accepted, and the key set came from Google.
    expect((await verifier.verifyCredential(signJwt(validPayload()))).email).toBe(
      'student@iub.edu.bd',
    )
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(GOOGLE_JWKS_URL)
    expect(GOOGLE_JWKS_URL).toBe('https://www.googleapis.com/oauth2/v3/certs')
  })
})

describe('verification tickets', () => {
  const issue = (verifier: StudentVerification) =>
    verifier.issueTicket({
      email: 'Student@NorthSouth.edu',
      googleSubjectId: 'google-sub-1',
      universitySlug: 'north-south-university',
    })

  it('binds the verified email, Google subject and university into a signed short-lived ticket', () => {
    const { verifier } = makeVerifier()
    const issued = issue(verifier)
    expect(issued.ticket.split('.')).toHaveLength(2)
    expect(issued.expiresAt.getTime()).toBe(
      Math.floor(currentNow.getTime() / 1000 + VERIFICATION_TICKET_TTL_SECONDS) * 1000,
    )
    expect(verifier.verifyTicket(issued.ticket)).toEqual({
      email: 'student@northsouth.edu',
      googleSubjectId: 'google-sub-1',
      universitySlug: 'north-south-university',
      issuedAt: Math.floor(currentNow.getTime() / 1000),
      expiresAt: Math.floor(issued.expiresAt.getTime() / 1000),
    })
  })

  it('rejects tickets that are tampered, malformed, expired or signed with another secret', () => {
    const { verifier } = makeVerifier()
    const { ticket } = issue(verifier)
    const [payload, signature] = ticket.split('.') as [string, string]
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >
    const forgedPayload = Buffer.from(
      JSON.stringify({ ...claims, email: 'student@iub.edu.bd' }),
      'utf8',
    ).toString('base64url')
    expect(verifier.verifyTicket(`${forgedPayload}.${signature}`)).toBeNull()
    expect(verifier.verifyTicket(`${payload}.${'A'.repeat(signature.length)}`)).toBeNull()
    expect(verifier.verifyTicket(`${payload}.AAAA`)).toBeNull()
    expect(verifier.verifyTicket('')).toBeNull()
    expect(verifier.verifyTicket('a.b.c')).toBeNull()
    expect(verifier.verifyTicket(`${payload}.${signature}.x`)).toBeNull()

    // Another APP_SECRET cannot mint or accept the ticket.
    const other = makeVerifier({
      env: parseServerEnv({ ...baseSource, APP_SECRET: 'a-different-secret-value-1234567890' }),
    })
    expect(other.verifier.verifyTicket(ticket)).toBeNull()

    // Expired after the 30 minute lifetime.
    currentNow = new Date(currentNow.getTime() + (VERIFICATION_TICKET_TTL_SECONDS + 1) * 1000)
    expect(verifier.verifyTicket(ticket)).toBeNull()
    currentNow = new Date('2026-12-22T10:00:00.000Z')
  })

  it('refuses to issue a ticket for invalid input', () => {
    const { verifier } = makeVerifier()
    expect(() =>
      verifier.issueTicket({ email: 'not-an-email', googleSubjectId: 's', universitySlug: 'x-y' }),
    ).toThrow()
    expect(() =>
      verifier.issueTicket({
        email: 'student@northsouth.edu',
        googleSubjectId: '',
        universitySlug: 'north-south-university',
      }),
    ).toThrow()
    expect(() =>
      verifier.issueTicket({
        email: 'student@northsouth.edu',
        googleSubjectId: 's',
        universitySlug: 'Not A Slug',
      }),
    ).toThrow()
  })

  it('checks an email against the selected university through the shared domain catalog', () => {
    const { verifier } = makeVerifier()
    expect(
      verifier.emailMatchesUniversity('student@iub.edu.bd', 'independent-university-bangladesh'),
    ).toBe(true)
    expect(verifier.emailMatchesUniversity('student@iub.edu.bd', 'north-south-university')).toBe(
      false,
    )
  })
})
