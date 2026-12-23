import { describe, expect, it } from 'vitest'
import {
  HOBBY_LIMIT,
  PASSWORD_MAX_LENGTH,
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_COUNT,
  SIGNUP_MAX_AGE_YEARS,
  SIGNUP_MIN_AGE_DEFAULT,
  ADULT_AGE_YEARS,
  ageFromCalendarDates,
  ageGroupFor,
  ageInDhaka,
  calendarDateOf,
  assessDateOfBirth,
  dedupeHobbies,
  dhakaCalendarDate,
  formatRecoveryCode,
  hobbyCatalogSlug,
  isValidCalendarDate,
  normalizeRecoveryAnswer,
  normalizeRecoveryCode,
  parseCalendarDate,
  parseHobbyInput,
  passwordSchema,
  passwordStrength,
  recoveryAnswerSchema,
  recoveryCodeSchema,
  registerDetailsSchema,
  registerRequestSchema,
  registerResponseSchema,
  registerNicknameSchema,
} from './index.js'

// ---------------------------------------------------------------------------
// P06.02 - calendar dates, Asia/Dhaka age, eligibility
// ---------------------------------------------------------------------------

describe('calendar date parsing and age (P06.02)', () => {
  it('accepts real calendar dates and rejects impossible ones', () => {
    expect(parseCalendarDate('2003-08-14')).toEqual({ year: 2003, month: 8, day: 14 })
    expect(isValidCalendarDate('2004-02-29')).toBe(true) // leap year
    expect(isValidCalendarDate('2000-02-29')).toBe(true) // divisible by 400
    expect(isValidCalendarDate('1900-02-29')).toBe(false) // century, not leap
    expect(isValidCalendarDate('2003-02-29')).toBe(false)
    expect(isValidCalendarDate('2026-04-31')).toBe(false)
    expect(isValidCalendarDate('2026-13-01')).toBe(false)
    expect(isValidCalendarDate('2026-00-10')).toBe(false)
    expect(isValidCalendarDate('2026-1-1')).toBe(false)
    expect(isValidCalendarDate('')).toBe(false)
    expect(isValidCalendarDate('0000-01-01')).toBe(false)
  })

  it('computes whole years on the birthday and the day before', () => {
    const today = { year: 2026, month: 8, day: 14 }
    expect(ageFromCalendarDates('2003-08-14', today)).toBe(23)
    expect(ageFromCalendarDates('2003-08-15', today)).toBe(22)
    expect(ageFromCalendarDates('2026-08-14', today)).toBe(0)
    expect(ageFromCalendarDates('2026-08-15', today)).toBe(-1)
    expect(ageFromCalendarDates('2003-02-29', today)).toBeNull()
  })

  it('reaches a 29 February birthday on 1 March in non-leap years', () => {
    expect(ageFromCalendarDates('2004-02-29', { year: 2026, month: 2, day: 28 })).toBe(21)
    expect(ageFromCalendarDates('2004-02-29', { year: 2026, month: 3, day: 1 })).toBe(22)
    expect(ageFromCalendarDates('2004-02-29', { year: 2028, month: 2, day: 28 })).toBe(23)
    expect(ageFromCalendarDates('2004-02-29', { year: 2028, month: 2, day: 29 })).toBe(24)
  })

  it('evaluates "today" on the Asia/Dhaka calendar (UTC+6), not the host timezone', () => {
    // 18:30 UTC on 13 August is already 00:30 on 14 August in Dhaka.
    expect(dhakaCalendarDate(new Date('2026-08-13T18:30:00.000Z'))).toEqual({
      year: 2026,
      month: 8,
      day: 14,
    })
    expect(dhakaCalendarDate(new Date('2026-08-13T17:59:59.999Z'))).toEqual({
      year: 2026,
      month: 8,
      day: 13,
    })
    // Year rollover: 31 December 18:00 UTC is 1 January 00:00 in Dhaka.
    expect(dhakaCalendarDate(new Date('2026-12-31T18:00:00.000Z'))).toEqual({
      year: 2027,
      month: 1,
      day: 1,
    })
    const beforeMidnightDhaka = new Date('2026-08-13T17:59:59.000Z')
    const afterMidnightDhaka = new Date('2026-08-13T18:00:00.000Z')
    expect(ageInDhaka('2003-08-14', beforeMidnightDhaka)).toBe(22)
    expect(ageInDhaka('2003-08-14', afterMidnightDhaka)).toBe(23)
  })

  it('assesses validity, future dates, plausibility and the configurable minimum age', () => {
    const now = new Date('2026-08-14T06:00:00.000Z')

    expect(assessDateOfBirth('2003-08-14', now, 16)).toEqual({ ok: true, age: 23 })
    expect(assessDateOfBirth('2003-08-14', now)).toEqual({ ok: true, age: 23 })

    const invalid = assessDateOfBirth('2003-02-29', now)
    expect(invalid).toMatchObject({ ok: false, issue: 'INVALID_DATE' })

    // Tomorrow in Dhaka is still the future even though it is "today" in UTC-10.
    const future = assessDateOfBirth('2026-08-15', now)
    expect(future).toMatchObject({ ok: false, issue: 'FUTURE_DATE' })

    const implausible = assessDateOfBirth('1900-01-01', now)
    expect(implausible).toMatchObject({ ok: false, issue: 'IMPLAUSIBLE' })
    const exactMax = assessDateOfBirth(`${2026 - SIGNUP_MAX_AGE_YEARS}-08-14`, now)
    expect(exactMax).toEqual({ ok: true, age: SIGNUP_MAX_AGE_YEARS })

    // Default minimum is provisional 16; turning 16 today is allowed, tomorrow is not.
    expect(SIGNUP_MIN_AGE_DEFAULT).toBe(16)
    expect(assessDateOfBirth('2010-08-14', now)).toEqual({ ok: true, age: 16 })
    expect(assessDateOfBirth('2010-08-15', now)).toMatchObject({ ok: false, issue: 'TOO_YOUNG' })

    // Eligibility is configurable (server env SIGNUP_MIN_AGE_YEARS).
    expect(assessDateOfBirth('2008-08-14', now, 18)).toEqual({ ok: true, age: 18 })
    expect(assessDateOfBirth('2008-08-15', now, 18)).toMatchObject({
      ok: false,
      issue: 'TOO_YOUNG',
    })
    expect(assessDateOfBirth('2010-08-14', now, 18)).toMatchObject({
      ok: false,
      issue: 'TOO_YOUNG',
      message: 'You must be at least 18 years old to create an account.',
    })
    expect(assessDateOfBirth('2013-08-14', now, 13)).toEqual({ ok: true, age: 13 })
    expect(assessDateOfBirth('2013-08-15', now, 13)).toMatchObject({
      ok: false,
      issue: 'TOO_YOUNG',
    })
  })
})

// ---------------------------------------------------------------------------
// P06.01 / P06.04 - nickname, password, recovery answer
// ---------------------------------------------------------------------------

describe('nickname, password and recovery answer rules (P06.01, P06.04)', () => {
  it('preserves the display spelling of nicknames and trims only the ends', () => {
    expect(registerNicknameSchema.parse('  Muddy  ')).toBe('Muddy')
    expect(registerNicknameSchema.parse('MuDdY')).toBe('MuDdY')
    expect(registerNicknameSchema.parse('মুদ্দি')).toBe('মুদ্দি')
    expect(registerNicknameSchema.parse('Md. Rakib_ Hasan-2')).toBe('Md. Rakib_ Hasan-2')
    expect(registerNicknameSchema.parse('  মিশু  ')).toBe('মিশু')
  })

  it('rejects # and control or format characters in names', () => {
    expect(registerNicknameSchema.safeParse('Muddy#4Y22').success).toBe(false)
    expect(registerNicknameSchema.safeParse('Muddy\u0000').success).toBe(false)
    expect(registerNicknameSchema.safeParse('Muddy\n').success).toBe(false)
    expect(registerNicknameSchema.safeParse('Mud\rdy').success).toBe(false)
    expect(registerNicknameSchema.safeParse('Muddy\u202E').success).toBe(false) // bidi override
    expect(registerNicknameSchema.safeParse('Muddy\u200B').success).toBe(false) // zero-width space
    expect(registerNicknameSchema.safeParse('Mud\u2028dy').success).toBe(false)
  })

  it('enforces the nickname length and alphabet', () => {
    expect(registerNicknameSchema.safeParse('A').success).toBe(false)
    expect(registerNicknameSchema.safeParse('   A   ').success).toBe(false)
    expect(registerNicknameSchema.safeParse('x'.repeat(21)).success).toBe(false)
    expect(registerNicknameSchema.safeParse('x'.repeat(20)).success).toBe(true)
    expect(registerNicknameSchema.safeParse('Muddy!').success).toBe(false)
    expect(registerNicknameSchema.safeParse('😀😀').success).toBe(false)
  })

  it('requires a policy-compliant password and scores strength', () => {
    expect(passwordSchema.safeParse('MuddyPass1').success).toBe(true)
    expect(passwordSchema.safeParse('মুদ্দি১২৩৪').success).toBe(true) // Bangla letters + digits
    expect(passwordSchema.safeParse('short1').success).toBe(false)
    expect(passwordSchema.safeParse('allletters').success).toBe(false)
    expect(passwordSchema.safeParse('12345678').success).toBe(false)
    expect(passwordSchema.safeParse('MuddyPass1\u0000').success).toBe(false)
    expect(passwordSchema.safeParse(`a1${'x'.repeat(PASSWORD_MAX_LENGTH)}`).success).toBe(false)

    expect(passwordStrength('abc').score).toBe(0)
    expect(passwordStrength('abcdefgh').label).toBe('Weak')
    expect(passwordStrength('abcdefgh').meetsPolicy).toBe(false)
    expect(passwordStrength('MuddyPass1').score).toBe(2)
    expect(passwordStrength('MuddyPass1').meetsPolicy).toBe(true)
    expect(passwordStrength('MuddyPass12').label).toBe('Fair')
    expect(passwordStrength('MuddyPass123').score).toBe(3)
    // 14 characters and all four character classes are needed for the top score.
    expect(passwordStrength('MuddyPass123!').score).toBe(3)
    expect(passwordStrength('MuddyPass1234!').score).toBe(4)
    expect(passwordStrength('MuddyPass1234!').label).toBe('Strong')
  })

  it('normalises the recovery answer before hashing', () => {
    expect(normalizeRecoveryAnswer('  Biryani  ')).toBe('biryani')
    expect(normalizeRecoveryAnswer('BIRYANI')).toBe('biryani')
    expect(normalizeRecoveryAnswer('ＢＩＲＹＡＮＩ')).toBe('biryani') // full-width NFKC
    expect(normalizeRecoveryAnswer('  Chicken \t biryani \n ')).toBe('chicken biryani')
    expect(normalizeRecoveryAnswer('bir\u200Byani')).toBe('biryani') // zero-width space removed
    expect(normalizeRecoveryAnswer('\uFEFFBiryani\u200D')).toBe('biryani')
    expect(normalizeRecoveryAnswer('বিরিয়ানি')).toBe('বিরিয়ানি') // Bangla has no case
    expect(recoveryAnswerSchema.parse('  Biryani  ')).toBe('Biryani')
    expect(recoveryAnswerSchema.safeParse('  x  ').success).toBe(false)
    expect(recoveryAnswerSchema.safeParse('bad\u0000answer').success).toBe(false)
    expect(recoveryAnswerSchema.safeParse('x'.repeat(101)).success).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// P06.03 - hobbies: Unicode-aware parsing and duplicate prevention
// ---------------------------------------------------------------------------

describe('hobby hashtags (P06.03)', () => {
  it('parses a typed hashtag with or without # and keeps the display spelling', () => {
    expect(parseHobbyInput('#Gardening')).toEqual({ ok: true, key: 'gardening', tag: '#Gardening' })
    expect(parseHobbyInput('  Chess  ')).toEqual({ ok: true, key: 'chess', tag: '#Chess' })
    expect(parseHobbyInput('#Ｇａｒｄｅｎｉｎｇ')).toEqual({
      ok: true,
      key: 'gardening',
      tag: '#Gardening',
    })
  })

  it('accepts Bangla and other Unicode scripts', () => {
    const bangla = parseHobbyInput('#রান্না')
    expect(bangla).toEqual({ ok: true, key: 'রান্না', tag: '#রান্না' })
    const withKars = parseHobbyInput('#বইপড়া')
    expect(withKars.ok).toBe(true)
    expect(parseHobbyInput('#写真')).toEqual({ ok: true, key: '写真', tag: '#写真' })
  })

  it('rejects spaces, inner #, control characters and bad lengths', () => {
    expect(parseHobbyInput('#')).toMatchObject({ ok: false })
    expect(parseHobbyInput('#a')).toMatchObject({ ok: false })
    expect(parseHobbyInput('#a b')).toMatchObject({ ok: false })
    expect(parseHobbyInput('#a#b')).toMatchObject({ ok: false })
    expect(parseHobbyInput('#bad\u0000tag')).toMatchObject({ ok: false })
    expect(parseHobbyInput(`#${'x'.repeat(31)}`)).toMatchObject({ ok: false })
    expect(parseHobbyInput('#hello!')).toMatchObject({ ok: false })
    expect(parseHobbyInput('#snake_case')).toEqual({
      ok: true,
      key: 'snake_case',
      tag: '#snake_case',
    })
  })

  it('deduplicates by Unicode-normalised key and keeps the first spelling', () => {
    const inputs = ['#Gardening', '#gardening', '#ＧＡＲＤＥＮＩＮＧ', '#Chess', ' gardening ']
    const parsed = inputs.map((raw) => {
      const result = parseHobbyInput(raw)
      if (!result.ok) throw new Error(result.message)
      return { key: result.key, tag: result.tag }
    })
    expect(dedupeHobbies(parsed)).toEqual([
      { key: 'gardening', tag: '#Gardening' },
      { key: 'chess', tag: '#Chess' },
    ])
    const bangla = [parseHobbyInput('#রান্না'), parseHobbyInput('#রান্না')].map((r) => {
      if (!r.ok) throw new Error(r.message)
      return { key: r.key, tag: r.tag }
    })
    expect(dedupeHobbies(bangla)).toHaveLength(1)
  })

  it('derives a catalog slug that keeps Bangla and underscores', () => {
    expect(hobbyCatalogSlug('#Gardening')).toBe('gardening')
    expect(hobbyCatalogSlug('snake_case')).toBe('snake_case')
    expect(hobbyCatalogSlug('#রান্না')).toBe('রান্না')
  })
})

// ---------------------------------------------------------------------------
// P06.06 - recovery code format
// ---------------------------------------------------------------------------

describe('recovery code format (P06.06)', () => {
  it('normalises typed codes and groups them as XXXX-XXXX-XXXX', () => {
    expect(normalizeRecoveryCode('abcd-efgh-jklm')).toBe('ABCDEFGHJKLM')
    expect(normalizeRecoveryCode('  ab cd ef gh jk lm ')).toBe('ABCDEFGHJKLM')
    expect(formatRecoveryCode('ABCDEFGHJKLM')).toBe('ABCD-EFGH-JKLM')
    expect(recoveryCodeSchema.parse('abcd efgh jklm')).toBe('ABCDEFGHJKLM')
    expect(recoveryCodeSchema.safeParse('ABCD-EFGH').success).toBe(false)
  })

  it('uses an unambiguous 32-symbol alphabet with 60 bits per code', () => {
    expect(RECOVERY_CODE_ALPHABET).toHaveLength(32)
    expect(RECOVERY_CODE_ALPHABET).not.toMatch(/[IO01]/)
    expect(RECOVERY_CODE_COUNT).toBe(8)
  })
})

// ---------------------------------------------------------------------------
// P06.04 / P06.05 - register request and response schemas
// ---------------------------------------------------------------------------

const validRequest = {
  nickname: 'Muddy',
  password: 'MuddyPass1',
  gender: 'MALE',
  dateOfBirth: '2003-08-14',
  universitySlug: 'north-south-university',
  major: { kind: 'catalog', slug: 'cse' },
  interests: ['gaming', 'music', 'anime'],
  hobbies: ['#Gardening', '#Chess'],
  recoveryAnswer: 'Biryani',
  acceptedTerms: true,
  verificationTicket: 'signed-verification-ticket-value-1234567890',
}

const validResponse = {
  account: {
    publicRef: '8f6c2a6e-2f0d-4a4e-9a0b-1b3c7d9e0f12',
    nickname: 'Muddy',
    tag: '4Y22',
    handle: 'Muddy#4Y22',
    avatarKey: 'av-01',
    gender: 'MALE',
    university: {
      slug: 'north-south-university',
      name: 'North South University',
      shortName: 'NSU',
    },
    department: { slug: 'cse', name: 'Computer Science and Engineering', isCustom: false },
    interests: ['Gaming', 'Music', 'Anime'],
    hobbies: ['#Gardening', '#Chess'],
  },
  recoveryCodes: ['ABCD-EFGH-JKLM'],
}

describe('register request schema (P06.04)', () => {
  it('accepts a full request and applies defaults', () => {
    const parsed = registerRequestSchema.parse(validRequest)
    expect(parsed).toEqual({
      ...validRequest,
      hobbies: [
        { key: 'gardening', tag: '#Gardening' },
        { key: 'chess', tag: '#Chess' },
      ],
    })

    const minimal = registerRequestSchema.parse({
      ...validRequest,
      interests: undefined,
      hobbies: undefined,
    })
    expect(minimal.interests).toEqual([])
    expect(minimal.hobbies).toEqual([])
  })

  it('accepts Bangla names, custom majors and deduplicates hobbies and interests', () => {
    const parsed = registerRequestSchema.parse({
      ...validRequest,
      nickname: 'মুদ্দি',
      major: { kind: 'custom', name: '  রোবোটিক্স ও মেকাট্রনিক্স  ' },
      interests: ['gaming', 'gaming', 'music'],
      hobbies: ['#Gardening', '#gardening', '#রান্না', ' রান্না '],
      recoveryAnswer: 'বিরিয়ানি',
    })
    expect(parsed.nickname).toBe('মুদ্দি')
    expect(parsed.major).toEqual({ kind: 'custom', name: 'রোবোটিক্স ও মেকাট্রনিক্স' })
    expect(parsed.interests).toEqual(['gaming', 'music'])
    expect(parsed.hobbies).toEqual([
      { key: 'gardening', tag: '#Gardening' },
      { key: 'রান্না', tag: '#রান্না' },
    ])
  })

  it('rejects invalid form data with field paths', () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['nickname', { nickname: 'Muddy#4Y22' }],
      ['nickname', { nickname: 'Muddy\n' }],
      ['nickname', { nickname: 'M' }],
      ['password', { password: 'short' }],
      ['password', { password: 'allletters' }],
      ['gender', { gender: 'OTHER' }],
      ['dateOfBirth', { dateOfBirth: '2003-02-29' }],
      ['dateOfBirth', { dateOfBirth: '14 August 2003' }],
      ['major', { major: { kind: 'catalog', slug: 'Not A Slug' } }],
      ['major', { major: { kind: 'custom', name: 'x' } }],
      ['major', { major: { kind: 'custom', name: 'CSE#1' } }],
      ['major', { major: { kind: 'other', slug: 'cse' } }],
      ['interests', { interests: ['gaming', 'Not Valid'] }],
      ['interests', { interests: Array.from({ length: 33 }, (_, i) => `interest-${i}`) }],
      ['hobbies', { hobbies: Array.from({ length: HOBBY_LIMIT + 1 }, (_, i) => `#hobby${i}`) }],
      ['hobbies', { hobbies: ['#has space'] }],
      ['recoveryAnswer', { recoveryAnswer: 'x' }],
      ['recoveryAnswer', { recoveryAnswer: 'bad\u0007answer' }],
      ['acceptedTerms', { acceptedTerms: false }],
      ['acceptedTerms', { acceptedTerms: 'true' }],
      ['verificationTicket', { verificationTicket: '' }],
      ['verificationTicket', { verificationTicket: 'too-short' }],
      ['verificationTicket', { verificationTicket: undefined }],
      ['verificationTicket', { verificationTicket: 12345 }],
    ]
    for (const [field, patch] of cases) {
      const result = registerRequestSchema.safeParse({ ...validRequest, ...patch })
      expect(result.success, `${field} should reject ${JSON.stringify(patch)}`).toBe(false)
      if (!result.success) {
        expect(result.error.issues.some((issue) => issue.path[0] === field)).toBe(true)
      }
    }
  })

  it('rejects unknown fields instead of silently dropping them', () => {
    expect(registerRequestSchema.safeParse({ ...validRequest, role: 'ADMIN' }).success).toBe(false)
    expect(
      registerRequestSchema.safeParse({ ...validRequest, confirmPassword: 'MuddyPass1' }).success,
    ).toBe(false)
  })

  it('requires a verification ticket on the HTTP request but not in the repository details schema', () => {
    // Post-handoff owner feature: no account can be created without the
    // ticket issued by POST /api/auth/google.
    const { verificationTicket: _ticket, ...withoutTicket } = validRequest
    const missing = registerRequestSchema.safeParse(withoutTicket)
    expect(missing.success).toBe(false)
    if (!missing.success) {
      expect(missing.error.issues.some((issue) => issue.path[0] === 'verificationTicket')).toBe(
        true,
      )
    }
    // The repository receives the details after the route verified the ticket.
    const details = registerDetailsSchema.parse(withoutTicket)
    expect(details).not.toHaveProperty('verificationTicket')
    expect(registerDetailsSchema.safeParse(validRequest).success).toBe(false)
  })
})

describe('register response schema (P06.04, P06.05)', () => {
  it('accepts the public account projection with one-time recovery codes', () => {
    expect(registerResponseSchema.parse(validResponse)).toEqual(validResponse)
  })

  it('rejects hashes, the date of birth and other private fields', () => {
    const leaked = [
      { ...validResponse, passwordHash: '$argon2id$...' },
      { ...validResponse, account: { ...validResponse.account, dateOfBirth: '2003-08-14' } },
      { ...validResponse, account: { ...validResponse.account, passwordHash: 'x' } },
      { ...validResponse, recoveryCodeHashes: ['x'] },
    ]
    for (const candidate of leaked) {
      expect(registerResponseSchema.safeParse(candidate).success).toBe(false)
    }
  })
})

describe('age groups for matching (P22.02)', () => {
  const now = new Date('2026-12-22T10:00:00.000Z')

  it('put members under 18 in the minor pool and adults in the adult pool', () => {
    expect(ADULT_AGE_YEARS).toBe(18)
    expect(ageGroupFor('2008-12-23', now)).toBe('minor') // turns 18 tomorrow
    expect(ageGroupFor('2008-12-22', now)).toBe('adult') // turns 18 today
    expect(ageGroupFor('1995-01-15', now)).toBe('adult')
    expect(ageGroupFor('2012-06-01', now)).toBe('minor')
  })

  it('fails closed into the minor pool when the date of birth is missing or unreadable', () => {
    expect(ageGroupFor(null, now)).toBe('minor')
    expect(ageGroupFor(undefined, now)).toBe('minor')
    expect(ageGroupFor('', now)).toBe('minor')
    expect(ageGroupFor('not-a-date', now)).toBe('minor')
  })

  it('formats a database calendar date as YYYY-MM-DD without a timezone shift', () => {
    expect(calendarDateOf(new Date('2008-06-01T00:00:00.000Z'))).toBe('2008-06-01')
    expect(calendarDateOf(new Date('2003-01-05T00:00:00.000Z'))).toBe('2003-01-05')
  })
})
