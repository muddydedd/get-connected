import { describe, expect, it } from 'vitest'
import {
  GOOGLE_CLIENT_ID_PATTERN,
  GOOGLE_ISSUER,
  GOOGLE_ISSUER_ALIASES,
  GOOGLE_JWKS_URL,
  VERIFICATION_TICKET_TTL_SECONDS,
  emailAddressDomain,
  emailDomainMatches,
  normalizeEmailAddress,
  studentVerificationRequestSchema,
  studentVerificationResponseSchema,
} from './index.js'

/**
 * Student-email verification contracts (post-handoff owner feature).
 */

describe('email normalisation', () => {
  it('trims, NFKC-normalises and lower-cases plain addresses', () => {
    expect(normalizeEmailAddress('  Student@IUB.EDU.BD ')).toBe('student@iub.edu.bd')
    expect(normalizeEmailAddress('MUDDY@ＮＯＲＴＨＳＯＵＴＨ.ＥＤＵ')).toBe('muddy@northsouth.edu')
    expect(normalizeEmailAddress('first.last+tag@northsouth.edu')).toBe(
      'first.last+tag@northsouth.edu',
    )
  })

  it('rejects display names, multiple @, empty parts, bad labels and long input', () => {
    const bad = [
      '',
      'student',
      '@northsouth.edu',
      'student@',
      'Muddy <student@northsouth.edu>',
      'a@b@northsouth.edu',
      'student@northsouth',
      'student@northsouth..edu',
      'student@-northsouth.edu',
      'student@northsouth.edu.',
      '.student@northsouth.edu',
      'stu..dent@northsouth.edu',
      'student @northsouth.edu',
      `${'a'.repeat(65)}@northsouth.edu`,
      `student@${'a'.repeat(250)}.edu`,
    ]
    for (const candidate of bad) {
      expect(normalizeEmailAddress(candidate), JSON.stringify(candidate)).toBeNull()
    }
  })

  it('extracts the domain of a valid address only', () => {
    expect(emailAddressDomain('Student@IUB.edu.bd')).toBe('iub.edu.bd')
    expect(emailAddressDomain('not-an-email')).toBeNull()
  })
})

describe('email domain matching', () => {
  it('accepts the exact domain and subdomains, never lookalikes', () => {
    expect(emailDomainMatches('iub.edu.bd', 'iub.edu.bd')).toBe(true)
    expect(emailDomainMatches('IUB.EDU.BD', 'iub.edu.bd')).toBe(true)
    expect(emailDomainMatches('g.bracu.ac.bd', 'bracu.ac.bd')).toBe(true)
    expect(emailDomainMatches('mail.cse.du.ac.bd', 'du.ac.bd')).toBe(true)
    // Lookalikes are not subdomains.
    expect(emailDomainMatches('notiub.edu.bd', 'iub.edu.bd')).toBe(false)
    expect(emailDomainMatches('iub.edu.bd.evil.com', 'iub.edu.bd')).toBe(false)
    expect(emailDomainMatches('evil-iub.edu.bd', 'iub.edu.bd')).toBe(false)
    expect(emailDomainMatches('', 'iub.edu.bd')).toBe(false)
    expect(emailDomainMatches('iub.edu.bd', '')).toBe(false)
  })
})

describe('Google constants', () => {
  it('pins Google issuer and key set and a bounded ticket lifetime', () => {
    expect(GOOGLE_ISSUER).toBe('https://accounts.google.com')
    expect(GOOGLE_ISSUER_ALIASES).toContain('accounts.google.com')
    expect(GOOGLE_JWKS_URL).toBe('https://www.googleapis.com/oauth2/v3/certs')
    expect(VERIFICATION_TICKET_TTL_SECONDS).toBeGreaterThanOrEqual(300)
    expect(VERIFICATION_TICKET_TTL_SECONDS).toBeLessThanOrEqual(3600)
  })

  it('accepts only Google web client IDs', () => {
    expect(GOOGLE_CLIENT_ID_PATTERN.test('123456789012-abc123.apps.googleusercontent.com')).toBe(
      true,
    )
    expect(GOOGLE_CLIENT_ID_PATTERN.test('abc.apps.googleusercontent.com.evil.com')).toBe(false)
    expect(GOOGLE_CLIENT_ID_PATTERN.test('not-a-client-id')).toBe(false)
  })
})

describe('student verification request and response schemas', () => {
  it('accepts a credential and a catalog university slug, nothing else', () => {
    const valid = {
      credential: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl',
      universitySlug: 'independent-university-bangladesh',
    }
    expect(studentVerificationRequestSchema.parse(valid)).toEqual(valid)
    expect(studentVerificationRequestSchema.safeParse({ ...valid, extra: true }).success).toBe(
      false,
    )
    expect(
      studentVerificationRequestSchema.safeParse({ ...valid, credential: 'short' }).success,
    ).toBe(false)
    expect(
      studentVerificationRequestSchema.safeParse({ ...valid, universitySlug: 'IUB!' }).success,
    ).toBe(false)
    expect(
      studentVerificationRequestSchema.safeParse({ universitySlug: 'north-south-university' })
        .success,
    ).toBe(false)
  })

  it('describes the verification ticket response without identity secrets', () => {
    const response = {
      ticket: 'payload.signature',
      email: 'student@iub.edu.bd',
      university: {
        slug: 'independent-university-bangladesh',
        name: 'Independent University, Bangladesh',
        shortName: 'IUB',
      },
      expiresAt: '2026-12-22T10:30:00.000Z',
    }
    expect(studentVerificationResponseSchema.parse(response)).toEqual(response)
    expect(
      studentVerificationResponseSchema.safeParse({ ...response, googleSubjectId: '123' }).success,
    ).toBe(false)
    expect(
      studentVerificationResponseSchema.safeParse({
        ...response,
        university: { slug: 'iub', name: 'IUB' },
      }).success,
    ).toBe(false)
  })
})
