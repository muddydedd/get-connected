import { z } from 'zod'
import { INTEREST_SLUG_PATTERN } from './registration.js'

/**
 * Student-email verification (post-handoff owner feature).
 *
 * A member proves control of a university email address with Google Identity
 * Services before an account can be created. The browser receives a Google ID
 * token (a signed JWT) and posts it to `POST /api/auth/google`; the API checks
 * the signature, issuer, audience, expiry and verified email claim, matches the
 * email domain against the selected university and returns a short-lived,
 * HMAC-signed verification ticket. `POST /api/auth/register` accepts only a
 * valid ticket that names the same university.
 *
 * What this proves: the person controls a Google account whose address is on
 * that university's email domain. It is not an enrolment check against the
 * university's student records.
 */

/** Google's issuer claim for ID tokens (both spellings are emitted in practice). */
export const GOOGLE_ISSUER = 'https://accounts.google.com'
export const GOOGLE_ISSUER_ALIASES: readonly string[] = [GOOGLE_ISSUER, 'accounts.google.com']

/** Google's public key set for ID tokens. */
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs'

/** Shape of a Google OAuth web client ID (always this suffix). */
export const GOOGLE_CLIENT_ID_PATTERN = /^[0-9A-Za-z_-]+\.apps\.googleusercontent\.com$/

/** How long a verification ticket stays valid after Google verification. */
export const VERIFICATION_TICKET_TTL_SECONDS = 30 * 60

/** Clock skew tolerated on ID-token `exp` (seconds). */
export const GOOGLE_TOKEN_CLOCK_SKEW_SECONDS = 30

/** POST /api/auth/google body. */
export const studentVerificationRequestSchema = z
  .object({
    credential: z.string().min(16).max(8192),
    universitySlug: z.string().min(1).max(64).regex(INTEREST_SLUG_PATTERN, 'Invalid university'),
  })
  .strict()
export type StudentVerificationRequest = z.infer<typeof studentVerificationRequestSchema>

/** POST /api/auth/google success body (200). */
export const studentVerificationResponseSchema = z
  .object({
    ticket: z.string().min(1).max(4096),
    /** The verified university email address (the requester's own address). */
    email: z.string().min(3).max(254),
    university: z
      .object({
        slug: z.string().min(1).max(64),
        name: z.string().min(1).max(160),
        shortName: z.string().min(1).max(16),
      })
      .strict(),
    expiresAt: z.string().min(1),
  })
  .strict()
export type StudentVerificationResponse = z.infer<typeof studentVerificationResponseSchema>

const EMAIL_LOCAL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/
const DOMAIN_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * Normalise an email address for storage and comparison: NFKC, trimmed and
 * lower-cased. Returns null when the value is not a plausible plain address
 * (no display name, no quoted local part, at most 254 characters).
 */
export function normalizeEmailAddress(raw: string): string | null {
  const email = raw.normalize('NFKC').trim().toLowerCase()
  if (email.length < 6 || email.length > 254) return null
  const at = email.lastIndexOf('@')
  if (at <= 0 || at !== email.indexOf('@')) return null
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (local.length > 64 || !EMAIL_LOCAL_PATTERN.test(local)) return null
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null
  const labels = domain.split('.')
  if (labels.length < 2 || !labels.every((label) => DOMAIN_LABEL_PATTERN.test(label))) return null
  if (labels[labels.length - 1]!.length < 2) return null
  return email
}

/** Lower-case domain part of a normalised email address, or null. */
export function emailAddressDomain(raw: string): string | null {
  const email = normalizeEmailAddress(raw)
  if (!email) return null
  return email.slice(email.lastIndexOf('@') + 1)
}

/**
 * True when `domain` is `allowed` or a subdomain of it (for example
 * `g.bracu.ac.bd` matches `bracu.ac.bd` when the parent is allow-listed).
 */
export function emailDomainMatches(domain: string, allowed: string): boolean {
  const candidate = domain.trim().toLowerCase()
  const parent = allowed.trim().toLowerCase()
  if (!candidate || !parent) return false
  return candidate === parent || candidate.endsWith(`.${parent}`)
}
