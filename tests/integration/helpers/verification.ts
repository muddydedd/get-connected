/**
 * Student-email verification helper for integration tests (post-handoff owner
 * feature).
 *
 * `POST /api/auth/register` requires a short-lived verification ticket that
 * `POST /api/auth/google` issues after checking a Google ID token. Integration
 * tests run the API as a child process, so this helper mints tickets directly
 * with the same HMAC scheme and shared APP_SECRET the API uses. The separate
 * `student-verification.test.ts` suite exercises the real `/api/auth/google`
 * route end to end against a local mock Google key set.
 */
import { createHmac, randomBytes } from 'node:crypto'
import { VERIFICATION_TICKET_TTL_SECONDS, normalizeEmailAddress } from '@getconnected/contracts'
import { universityEmailDomains } from '@getconnected/db'

const TICKET_KEY_CONTEXT = 'getconnected:student-verification-ticket:v1'
const DEFAULT_UNIVERSITY = 'north-south-university'

export interface VerificationTicketInput {
  /** University email address (any case; stored normalised). */
  email: string
  /** Google `sub` claim. */
  googleSubjectId: string
  universitySlug: string
  /** The API's APP_SECRET (the ticket key is derived from it). */
  appSecret: string
  /** Issuing clock; defaults to now. */
  now?: Date
}

export interface VerificationTicket {
  ticket: string
  expiresAt: Date
}

/** Mirrors `createStudentVerification().issueTicket` in apps/api/src/auth/google.ts. */
export function signVerificationTicket(input: VerificationTicketInput): VerificationTicket {
  const email = normalizeEmailAddress(input.email)
  if (!email || !input.googleSubjectId) throw new Error('Invalid verification identity')
  const issuedAt = Math.floor((input.now ?? new Date()).getTime() / 1000)
  const expiresAt = issuedAt + VERIFICATION_TICKET_TTL_SECONDS
  const payloadPart = Buffer.from(
    JSON.stringify({
      v: 1,
      email,
      sub: input.googleSubjectId,
      uni: input.universitySlug,
      iat: issuedAt,
      exp: expiresAt,
    }),
    'utf8',
  ).toString('base64url')
  const key = createHmac('sha256', input.appSecret).update(TICKET_KEY_CONTEXT).digest()
  const signature = createHmac('sha256', key).update(payloadPart).digest('base64url')
  return { ticket: `${payloadPart}.${signature}`, expiresAt: new Date(expiresAt * 1000) }
}

/** A fresh, unique student email + Google subject pair for a university. */
export function uniqueStudentIdentity(
  universitySlug: string = DEFAULT_UNIVERSITY,
): { email: string; googleSubjectId: string } {
  const domain = universityEmailDomains(universitySlug)[0]
  if (!domain) throw new Error(`No allow-listed student-email domain for ${universitySlug}`)
  const suffix = randomBytes(5).toString('hex')
  return {
    email: `student.${suffix}@${domain}`,
    googleSubjectId: `google-sub-${suffix}`,
  }
}

/** Verified identity options for direct `registerAccount` repository calls. */
export function verifiedRegistrationIdentity(
  universitySlug: string = DEFAULT_UNIVERSITY,
): { email: string; googleSubjectId: string; emailVerifiedAt: Date } {
  return { ...uniqueStudentIdentity(universitySlug), emailVerifiedAt: new Date() }
}

/**
 * Adds a valid verification ticket for the payload's university unless the
 * payload already carries one (misuse tests supply their own). Payloads naming
 * an unknown university or a university without an allow-listed domain are
 * returned unchanged so the route's own validation is what gets exercised.
 */
export function withVerificationTicket<T>(
  payload: T,
  appSecret: string,
  options: { now?: Date } = {},
): T {
  if (typeof payload !== 'object' || payload === null) return payload
  const record = payload as Record<string, unknown>
  if ('verificationTicket' in record) return payload
  const universitySlug = record['universitySlug']
  if (typeof universitySlug !== 'string' || universityEmailDomains(universitySlug).length === 0) {
    return payload
  }
  const identity = uniqueStudentIdentity(universitySlug)
  const { ticket } = signVerificationTicket({
    ...identity,
    universitySlug,
    appSecret,
    ...(options.now ? { now: options.now } : {}),
  })
  return { ...record, verificationTicket: ticket }
}
