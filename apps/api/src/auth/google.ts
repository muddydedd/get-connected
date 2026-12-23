import {
  createHmac,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
  type KeyObject,
} from 'node:crypto'
import {
  GOOGLE_ISSUER_ALIASES,
  GOOGLE_JWKS_URL,
  GOOGLE_TOKEN_CLOCK_SKEW_SECONDS,
  INTEREST_SLUG_PATTERN,
  VERIFICATION_TICKET_TTL_SECONDS,
  normalizeEmailAddress,
  type ServerEnv,
} from '@getconnected/contracts'
import { emailMatchesUniversity } from '@getconnected/db'

/**
 * Google student-email verification primitives (post-handoff owner feature).
 *
 * `createStudentVerification` bundles the three server-side steps:
 *   1. verify a Google Identity Services ID token (RS256 JWT) against Google's
 *      published key set, checking `iss`, `aud`, `exp`, `email_verified`,
 *      `email` and `sub`;
 *   2. issue a short-lived HMAC-SHA256 ticket binding that email and Google
 *      subject to the university the member selected;
 *   3. verify such a ticket at registration time.
 *
 * No new dependency is needed: key import and signature checks use node:crypto.
 * The ID token never leaves the server and is never logged.
 */

const TICKET_VERSION = 1
const TICKET_KEY_CONTEXT = 'getconnected:student-verification-ticket:v1'
const JWKS_DEFAULT_TTL_SECONDS = 3600
const JWKS_MIN_TTL_SECONDS = 60
const JWKS_MAX_TTL_SECONDS = 86_400
const JWKS_REFRESH_COOLDOWN_MS = 5000
const JWKS_FETCH_TIMEOUT_MS = 5000
const TICKET_PART_PATTERN = /^[A-Za-z0-9_-]+$/
const MAX_CLOCK_SKEW_SECONDS = 60

export class GoogleTokenError extends Error {
  readonly reason: string

  constructor(reason: string) {
    super(`Google ID token rejected: ${reason}`)
    this.name = 'GoogleTokenError'
    this.reason = reason
  }
}

export interface VerifiedGoogleIdentity {
  /** Google `sub` claim: stable, unique per Google account. */
  readonly sub: string
  /** Normalised, Google-verified email address. */
  readonly email: string
}

export interface VerificationTicketClaims {
  readonly email: string
  readonly googleSubjectId: string
  readonly universitySlug: string
  /** Seconds since epoch when the ticket was issued. */
  readonly issuedAt: number
  /** Seconds since epoch when the ticket stops being valid. */
  readonly expiresAt: number
}

export interface IssuedVerificationTicket {
  readonly ticket: string
  readonly expiresAt: Date
}

export interface StudentVerification {
  /** False when GOOGLE_CLIENT_ID is not configured: verification fails closed. */
  readonly configured: boolean
  verifyCredential(credential: string): Promise<VerifiedGoogleIdentity>
  issueTicket(input: {
    email: string
    googleSubjectId: string
    universitySlug: string
  }): IssuedVerificationTicket
  verifyTicket(ticket: string): VerificationTicketClaims | null
  /** True when a verified email address belongs to the university's domains. */
  emailMatchesUniversity(email: string, universitySlug: string): boolean
}

export interface StudentVerificationOptions {
  env: ServerEnv
  now: () => Date
  /** Test seam only; defaults to global fetch. */
  fetchImpl?: typeof fetch
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decodeBase64UrlJson(part: string): Record<string, unknown> | null {
  if (!TICKET_PART_PATTERN.test(part)) return null
  try {
    const parsed: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

interface DecodedJwt {
  readonly header: Record<string, unknown>
  readonly payload: Record<string, unknown>
  readonly signingInput: string
  readonly signature: Buffer
}

function decodeJwt(credential: string): DecodedJwt | null {
  const parts = credential.split('.')
  if (parts.length !== 3) return null
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string]
  if (!encodedSignature || !TICKET_PART_PATTERN.test(encodedSignature)) return null
  const header = decodeBase64UrlJson(encodedHeader)
  const payload = decodeBase64UrlJson(encodedPayload)
  if (!header || !payload) return null
  return {
    header,
    payload,
    signingInput: `${encodedHeader}.${encodedPayload}`,
    signature: Buffer.from(encodedSignature, 'base64url'),
  }
}

/** Remote JWKS cache with a bounded key-set age and a refresh cooldown. */
function createJwksCache(options: { url: string; fetchImpl: typeof fetch; now: () => Date }) {
  const keys = new Map<string, KeyObject>()
  let expiresAt = 0
  let lastFetchAt = 0
  let inflight: Promise<void> | null = null

  async function fetchKeys(): Promise<void> {
    const response = await options.fetchImpl(options.url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
    })
    if (!response.ok) throw new GoogleTokenError('jwks-unavailable')
    const body: unknown = await response.json().catch(() => null)
    if (!isRecord(body) || !Array.isArray(body['keys'])) throw new GoogleTokenError('jwks-invalid')
    const next = new Map<string, KeyObject>()
    for (const raw of body['keys']) {
      if (!isRecord(raw)) continue
      if (raw['kty'] !== 'RSA' || typeof raw['kid'] !== 'string' || !raw['kid']) continue
      if (raw['use'] !== undefined && raw['use'] !== 'sig') continue
      if (typeof raw['n'] !== 'string' || typeof raw['e'] !== 'string') continue
      try {
        // Node accepts a bare RSA JWK; the DOM `JsonWebKey` type is not part
        // of this package's lib, so the input is narrowed via Parameters<>.
        const keyInput = {
          key: { kty: 'RSA', n: raw['n'], e: raw['e'] },
          format: 'jwk',
        } as Parameters<typeof createPublicKey>[0]
        next.set(raw['kid'], createPublicKey(keyInput))
      } catch {
        // skip an unusable key entry; the rest of the set still applies
      }
    }
    if (next.size === 0) throw new GoogleTokenError('jwks-invalid')
    for (const [kid, key] of next) keys.set(kid, key)
    for (const kid of [...keys.keys()]) if (!next.has(kid)) keys.delete(kid)
    const maxAge = /max-age=(\d+)/i.exec(response.headers.get('cache-control') ?? '')
    const ttl = maxAge ? Number(maxAge[1]) : JWKS_DEFAULT_TTL_SECONDS
    const clamped = Math.min(JWKS_MAX_TTL_SECONDS, Math.max(JWKS_MIN_TTL_SECONDS, ttl))
    expiresAt = options.now().getTime() + clamped * 1000
    lastFetchAt = options.now().getTime()
  }

  async function refresh(): Promise<void> {
    if (!inflight) {
      inflight = fetchKeys().finally(() => {
        inflight = null
      })
    }
    await inflight
  }

  return {
    async getKey(kid: string): Promise<KeyObject | null> {
      const nowMs = options.now().getTime()
      const cacheStale = nowMs >= expiresAt || keys.size === 0
      const hasKey = keys.has(kid)
      if (cacheStale || !hasKey) {
        if (cacheStale || nowMs - lastFetchAt >= JWKS_REFRESH_COOLDOWN_MS) {
          await refresh()
        }
      }
      return keys.get(kid) ?? null
    },
  }
}

function ticketKey(appSecret: string): Buffer {
  return createHmac('sha256', appSecret).update(TICKET_KEY_CONTEXT).digest()
}

function signTicket(payloadPart: string, key: Buffer): string {
  return createHmac('sha256', key).update(payloadPart).digest('base64url')
}

export function createStudentVerification(
  options: StudentVerificationOptions,
): StudentVerification {
  const { env, now } = options
  const fetchImpl = options.fetchImpl ?? fetch
  const production = env.NODE_ENV === 'production'
  const clientId = env.GOOGLE_CLIENT_ID ?? null
  // The issuer/JWKS overrides exist for local and test seams only; a deployed
  // build always pins Google's issuer and key set.
  const jwksUrl = production ? GOOGLE_JWKS_URL : (env.GOOGLE_JWKS_URL ?? GOOGLE_JWKS_URL)
  const issuers: readonly string[] =
    !production && env.GOOGLE_ISSUER ? [env.GOOGLE_ISSUER] : GOOGLE_ISSUER_ALIASES
  const jwks = createJwksCache({ url: jwksUrl, fetchImpl, now })
  const key = ticketKey(env.APP_SECRET)

  async function verifyCredential(credential: string): Promise<VerifiedGoogleIdentity> {
    if (!clientId) throw new GoogleTokenError('not-configured')
    const decoded = decodeJwt(credential)
    if (!decoded) throw new GoogleTokenError('malformed')
    const { header, payload } = decoded
    if (header['alg'] !== 'RS256') throw new GoogleTokenError('alg')
    const kid = typeof header['kid'] === 'string' ? header['kid'] : ''
    if (!kid) throw new GoogleTokenError('kid')
    const publicKey = await jwks.getKey(kid)
    if (!publicKey) throw new GoogleTokenError('key-unavailable')
    let signatureOk: boolean
    try {
      signatureOk = verifySignature(
        'RSA-SHA256',
        Buffer.from(decoded.signingInput, 'utf8'),
        publicKey,
        decoded.signature,
      )
    } catch {
      signatureOk = false
    }
    if (!signatureOk) throw new GoogleTokenError('signature')

    const nowSec = Math.floor(now().getTime() / 1000)
    if (
      typeof payload['exp'] !== 'number' ||
      payload['exp'] <= nowSec - GOOGLE_TOKEN_CLOCK_SKEW_SECONDS
    ) {
      throw new GoogleTokenError('expired')
    }
    if (typeof payload['iat'] === 'number' && payload['iat'] > nowSec + MAX_CLOCK_SKEW_SECONDS) {
      throw new GoogleTokenError('iat')
    }
    if (typeof payload['nbf'] === 'number' && payload['nbf'] > nowSec + MAX_CLOCK_SKEW_SECONDS) {
      throw new GoogleTokenError('nbf')
    }
    if (typeof payload['iss'] !== 'string' || !issuers.includes(payload['iss'])) {
      throw new GoogleTokenError('issuer')
    }
    const audience = payload['aud']
    const audienceOk =
      typeof audience === 'string'
        ? audience === clientId
        : Array.isArray(audience) && audience.includes(clientId)
    if (!audienceOk) throw new GoogleTokenError('audience')
    const emailVerified = payload['email_verified']
    if (emailVerified !== true && emailVerified !== 'true') {
      throw new GoogleTokenError('email-unverified')
    }
    const email =
      typeof payload['email'] === 'string' ? normalizeEmailAddress(payload['email']) : null
    if (!email) throw new GoogleTokenError('email')
    const sub = typeof payload['sub'] === 'string' ? payload['sub'].trim() : ''
    if (!sub || sub.length > 255) throw new GoogleTokenError('sub')
    return { sub, email }
  }

  function issueTicket(input: {
    email: string
    googleSubjectId: string
    universitySlug: string
  }): IssuedVerificationTicket {
    const email = normalizeEmailAddress(input.email)
    if (!email || !input.googleSubjectId || !INTEREST_SLUG_PATTERN.test(input.universitySlug)) {
      throw new Error('Cannot issue a verification ticket for invalid input')
    }
    const issuedAt = Math.floor(now().getTime() / 1000)
    const expiresAt = issuedAt + VERIFICATION_TICKET_TTL_SECONDS
    const payloadPart = Buffer.from(
      JSON.stringify({
        v: TICKET_VERSION,
        email,
        sub: input.googleSubjectId,
        uni: input.universitySlug,
        iat: issuedAt,
        exp: expiresAt,
      }),
      'utf8',
    ).toString('base64url')
    return {
      ticket: `${payloadPart}.${signTicket(payloadPart, key)}`,
      expiresAt: new Date(expiresAt * 1000),
    }
  }

  function verifyTicket(ticket: string): VerificationTicketClaims | null {
    const parts = ticket.split('.')
    if (parts.length !== 2) return null
    const [payloadPart, signaturePart] = parts as [string, string]
    if (!payloadPart || !signaturePart) return null
    if (!TICKET_PART_PATTERN.test(payloadPart) || !TICKET_PART_PATTERN.test(signaturePart)) {
      return null
    }
    const expected = Buffer.from(signTicket(payloadPart, key), 'base64url')
    const actual = Buffer.from(signaturePart, 'base64url')
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null
    const payload = decodeBase64UrlJson(payloadPart)
    if (!payload || payload['v'] !== TICKET_VERSION) return null
    const email =
      typeof payload['email'] === 'string' ? normalizeEmailAddress(payload['email']) : null
    const sub = typeof payload['sub'] === 'string' ? payload['sub'] : ''
    const universitySlug = typeof payload['uni'] === 'string' ? payload['uni'] : ''
    const issuedAt = payload['iat']
    const expiresAt = payload['exp']
    if (!email || email !== payload['email'] || !sub || sub.length > 255) return null
    if (!INTEREST_SLUG_PATTERN.test(universitySlug)) return null
    if (typeof issuedAt !== 'number' || typeof expiresAt !== 'number') return null
    if (!Number.isInteger(issuedAt) || !Number.isInteger(expiresAt)) return null
    const nowSec = Math.floor(now().getTime() / 1000)
    if (expiresAt <= nowSec) return null
    if (issuedAt > nowSec + MAX_CLOCK_SKEW_SECONDS) return null
    if (expiresAt - issuedAt > VERIFICATION_TICKET_TTL_SECONDS) return null
    return { email, googleSubjectId: sub, universitySlug, issuedAt, expiresAt }
  }

  return {
    configured: clientId !== null,
    verifyCredential,
    issueTicket,
    verifyTicket,
    emailMatchesUniversity,
  }
}
