import { z } from 'zod'
import { genderSchema } from './appearance.js'
import { avatarKeySchema } from './avatar.js'
import { customMajorInputSchema } from './catalog.js'
import { dateOnlySchema } from './dto.js'
import { accountTagSchema, fullHandleSchema, nicknameSchema } from './identity.js'

/**
 * Registration contracts (Phase 06: P06.02, P06.03, P06.04, P06.05, P06.06).
 *
 * Shared by the browser form and the API so both sides compute age and
 * normalise answers/tags the same way. Everything here is pure (no Node or
 * browser globals) and safe to import from both runtimes.
 */

// ---------------------------------------------------------------------------
// Age and date of birth (P06.02)
// ---------------------------------------------------------------------------

/**
 * Default minimum age. PROVISIONAL: the product owner must confirm the legal
 * minimum age for Bangladesh before public use. It is configurable through
 * `SIGNUP_MIN_AGE_YEARS` in the environment (server) and the matching Next
 * public variable for the client hint.
 */
export const SIGNUP_MIN_AGE_DEFAULT = 16

/** Upper sanity bound for a plausible date of birth. */
export const SIGNUP_MAX_AGE_YEARS = 120

/** Legally recognised age bands used only for configurable eligibility. */
export const SIGNUP_MIN_AGE_FLOOR = 13
export const SIGNUP_MIN_AGE_CEILING = 120

export interface CalendarDate {
  readonly year: number
  readonly month: number
  readonly day: number
}

const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

/** Parse a strict `YYYY-MM-DD` calendar date. Month 02 day 29 only exists in leap years. */
export function parseCalendarDate(value: string): CalendarDate | null {
  const match = CALENDAR_DATE_PATTERN.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null
  return { year, month, day }
}

export function isValidCalendarDate(value: string): boolean {
  return parseCalendarDate(value) !== null
}

const dhakaFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Dhaka',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  calendar: 'gregory',
  numberingSystem: 'latn',
})

/**
 * Calendar date of an instant in Asia/Dhaka (UTC+6, no daylight saving).
 * Uses Intl so the result does not depend on the host timezone.
 */
export function dhakaCalendarDate(now: Date): CalendarDate {
  const parts = dhakaFormatter.formatToParts(now)
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? '0')
  return { year: read('year'), month: read('month'), day: read('day') }
}

/**
 * Whole years between a date of birth and a "today" calendar date. A 29
 * February birthday is reached on 1 March in non-leap years (the birthday
 * date does not exist earlier), matching the common legal convention.
 */
export function ageFromCalendarDates(dateOfBirth: string, today: CalendarDate): number | null {
  const dob = parseCalendarDate(dateOfBirth)
  if (!dob) return null
  let age = today.year - dob.year
  const beforeBirthday =
    today.month < dob.month || (today.month === dob.month && today.day < dob.day)
  if (beforeBirthday) age -= 1
  return age
}

/** Age in whole years on `now`, evaluated on the Asia/Dhaka calendar date. */
export function ageInDhaka(dateOfBirth: string, now: Date): number | null {
  return ageFromCalendarDates(dateOfBirth, dhakaCalendarDate(now))
}

/**
 * Age at which a member joins the adult matching pool (Phase 22, P22.02).
 * Minor and adult pools are kept apart unless the owner explicitly approves
 * mixing through `AGE_GROUP_MIXING_APPROVED` (see docs/POLICY.md).
 */
export const ADULT_AGE_YEARS = 18

export type AgeGroup = 'minor' | 'adult'

/** Formats a calendar day (for example a Prisma `@db.Date` value, UTC midnight) as YYYY-MM-DD. */
export function calendarDateOf(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, '0')
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Age group for matchmaking. A missing or unreadable date of birth is treated
 * as a minor so the separation fails closed.
 */
export function ageGroupFor(
  dateOfBirth: string | null | undefined,
  now: Date = new Date(),
  adultAgeYears: number = ADULT_AGE_YEARS,
): AgeGroup {
  if (!dateOfBirth) return 'minor'
  const age = ageInDhaka(dateOfBirth, now)
  if (age === null) return 'minor'
  return age >= adultAgeYears ? 'adult' : 'minor'
}

export type DateOfBirthIssue = 'INVALID_DATE' | 'FUTURE_DATE' | 'TOO_YOUNG' | 'IMPLAUSIBLE'

export type DateOfBirthAssessment =
  | { readonly ok: true; readonly age: number }
  | { readonly ok: false; readonly issue: DateOfBirthIssue; readonly message: string }

/**
 * Full server/client assessment of a date of birth: real calendar date, not
 * in the future (Asia/Dhaka), plausible upper bound and minimum age.
 */
export function assessDateOfBirth(
  value: string,
  now: Date,
  minAgeYears: number = SIGNUP_MIN_AGE_DEFAULT,
): DateOfBirthAssessment {
  const today = dhakaCalendarDate(now)
  const age = ageFromCalendarDates(value, today)
  if (age === null) {
    return {
      ok: false,
      issue: 'INVALID_DATE',
      message: 'Enter a valid date of birth (YYYY-MM-DD).',
    }
  }
  if (age < 0) {
    return { ok: false, issue: 'FUTURE_DATE', message: 'Date of birth cannot be in the future.' }
  }
  if (age > SIGNUP_MAX_AGE_YEARS) {
    return { ok: false, issue: 'IMPLAUSIBLE', message: 'Enter a valid date of birth.' }
  }
  if (age < minAgeYears) {
    return {
      ok: false,
      issue: 'TOO_YOUNG',
      message: `You must be at least ${minAgeYears} years old to create an account.`,
    }
  }
  return { ok: true, age }
}

// ---------------------------------------------------------------------------
// Nickname, password and recovery answer (P06.01, P06.04)
// ---------------------------------------------------------------------------

/** Control characters (C0/C1), format characters and line/paragraph separators. */
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}\u2028\u2029]/u

/**
 * Display name on signup. Trims the ends but preserves the display spelling
 * (case, script, internal spacing). Rejects `#` (reserved for the handle
 * separator) and control/format characters.
 */
export const registerNicknameSchema = z
  .string()
  .refine((value) => !CONTROL_OR_FORMAT.test(value), {
    message: 'Name must not contain control characters',
  })
  .refine((value) => !value.includes('#'), { message: 'Name must not contain #' })
  .transform((value) => value.trim())
  .pipe(nicknameSchema)

export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 128

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`)
  .refine((value) => !CONTROL_OR_FORMAT.test(value), {
    message: 'Password must not contain control characters',
  })
  .refine((value) => /\p{L}/u.test(value) && /\p{N}/u.test(value), {
    message: 'Password must include at least one letter and one number',
  })

export type PasswordStrengthScore = 0 | 1 | 2 | 3 | 4
export interface PasswordStrength {
  readonly score: PasswordStrengthScore
  readonly label: 'Too short' | 'Weak' | 'Fair' | 'Good' | 'Strong'
  /** True when the password would pass the server policy. */
  readonly meetsPolicy: boolean
}

const STRENGTH_LABELS = ['Too short', 'Weak', 'Fair', 'Good', 'Strong'] as const

/** Client-side strength meter heuristic. Not a substitute for the server policy. */
export function passwordStrength(value: string): PasswordStrength {
  const meetsPolicy = passwordSchema.safeParse(value).success
  const classes = [
    /\p{Ll}/u.test(value),
    /\p{Lu}/u.test(value),
    /\p{N}/u.test(value),
    /[^\p{L}\p{N}]/u.test(value),
  ].filter(Boolean).length
  let score: PasswordStrengthScore = 0
  if (value.length >= PASSWORD_MIN_LENGTH) score = 1
  if (meetsPolicy && value.length >= 10 && classes >= 3) score = 2
  if (meetsPolicy && value.length >= 12 && classes >= 3) score = 3
  if (meetsPolicy && value.length >= 14 && classes >= 4) score = 4
  return { score, label: STRENGTH_LABELS[score] ?? 'Too short', meetsPolicy }
}

export const RECOVERY_ANSWER_MIN_LENGTH = 2
export const RECOVERY_ANSWER_MAX_LENGTH = 100

/** Raw recovery answer input; trimmed, length-bounded and free of control characters. */
export const recoveryAnswerSchema = z
  .string()
  .trim()
  .min(RECOVERY_ANSWER_MIN_LENGTH, 'Enter your answer')
  .max(RECOVERY_ANSWER_MAX_LENGTH, 'Answer must be at most 100 characters')
  .refine((value) => !CONTROL_OR_FORMAT.test(value), {
    message: 'Answer must not contain control characters',
  })

/**
 * Normalisation used before hashing (and later before verification):
 * NFKC (folds compatibility forms), zero-width characters removed, trimmed,
 * whitespace collapsed, lower-cased for en-US. Display spelling is never
 * stored for the answer; only the Argon2id hash is kept.
 */
export function normalizeRecoveryAnswer(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLocaleLowerCase('en-US')
}

// ---------------------------------------------------------------------------
// Interests and hobbies (P06.03)
// ---------------------------------------------------------------------------

export const INTEREST_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const SIGNUP_INTEREST_LIMIT = 32
export const HOBBY_LIMIT = 20
export const HOBBY_TERM_MIN = 2
export const HOBBY_TERM_MAX = 30
/** Hobby stored label limit including the leading '#'. */
export const HOBBY_LABEL_MAX = 40

export const interestSlugSchema = z
  .string()
  .min(1)
  .max(48)
  .regex(INTEREST_SLUG_PATTERN, 'Invalid interest')

const HOBBY_TERM_PATTERN = /^[\p{L}\p{N}\p{M}_]+$/u

export interface NormalizedHobby {
  /** NFKC, lower-cased, '#'-free key used for duplicate prevention. */
  readonly key: string
  /** Display tag with a leading '#', keeping the typed spelling (e.g. `#Gardening`). */
  readonly tag: string
}

export type HobbyParseResult =
  ({ readonly ok: true } & NormalizedHobby) | { readonly ok: false; readonly message: string }

/**
 * Validate and normalise one typed hobby hashtag. A single leading '#' is
 * optional; the term is Unicode-aware (Bangla and other scripts are kept),
 * must be 2-30 characters of letters, digits, combining marks or underscore,
 * and may not contain spaces, extra '#' or control characters.
 */
export function parseHobbyInput(raw: string): HobbyParseResult {
  if (CONTROL_OR_FORMAT.test(raw)) {
    return { ok: false, message: 'Hobbies must not contain control characters' }
  }
  const folded = raw.normalize('NFKC').trim()
  const term = folded.startsWith('#') ? folded.slice(1) : folded
  if (term.includes('#')) return { ok: false, message: 'Use # only at the start of a hobby' }
  if (/\s/u.test(term)) return { ok: false, message: 'A hobby is one word without spaces' }
  const length = [...term].length
  if (length < HOBBY_TERM_MIN) return { ok: false, message: 'Hobby is too short' }
  if (length > HOBBY_TERM_MAX) return { ok: false, message: 'Hobby is too long' }
  if (!HOBBY_TERM_PATTERN.test(term)) {
    return { ok: false, message: 'Use letters, numbers or _ in a hobby' }
  }
  return { ok: true, key: term.toLocaleLowerCase('en-US'), tag: `#${term}` }
}

/**
 * Hobby key used to store and match a tag in the catalog (`slug` column):
 * NFKC, lower-cased, runs of anything except letters/digits/marks replaced
 * by '-'. Underscores are kept distinct from spaces because spaces are not
 * allowed in a typed hobby.
 */
export function hobbyCatalogSlug(tag: string): string {
  const parsed = parseHobbyInput(tag)
  const term = parsed.ok ? parsed.key : tag.normalize('NFKC').trim().replace(/^#+/, '')
  return term
    .replace(/[^\p{L}\p{N}\p{M}_]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 48)
}

/** Deduplicate hobbies by their Unicode-normalised key, preserving first spelling/order. */
export function dedupeHobbies(
  hobbies: readonly NormalizedHobby[],
): Array<{ key: string; tag: string }> {
  const seen = new Set<string>()
  const result: Array<{ key: string; tag: string }> = []
  for (const hobby of hobbies) {
    if (seen.has(hobby.key)) continue
    seen.add(hobby.key)
    result.push({ key: hobby.key, tag: hobby.tag })
  }
  return result
}

export const hobbyInputSchema = z.string().transform((raw, ctx): NormalizedHobby => {
  const parsed = parseHobbyInput(raw)
  if (!parsed.ok) {
    ctx.addIssue({ code: 'custom', message: parsed.message })
    return z.NEVER
  }
  return { key: parsed.key, tag: parsed.tag }
})

export const hobbyListSchema = z
  .array(hobbyInputSchema)
  .max(HOBBY_LIMIT, `Add at most ${HOBBY_LIMIT} hobbies`)
  .transform((hobbies) => dedupeHobbies(hobbies))

// ---------------------------------------------------------------------------
// Recovery codes (P06.06)
// ---------------------------------------------------------------------------

/** 32 unambiguous symbols (no I, O, 0, 1). 12 symbols = 60 bits of entropy. */
export const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const RECOVERY_CODE_LENGTH = 12
export const RECOVERY_CODE_COUNT = 8

/** Normalise a user-typed recovery code: uppercase, separators removed. */
export function normalizeRecoveryCode(value: string): string {
  return value
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

/** Format 12 symbols as XXXX-XXXX-XXXX. */
export function formatRecoveryCode(normalized: string): string {
  const groups = normalized.match(/.{1,4}/g) ?? []
  return groups.join('-')
}

export const recoveryCodeSchema = z
  .string()
  .transform(normalizeRecoveryCode)
  .pipe(z.string().regex(/^[A-Z0-9]{12}$/, 'Recovery code must have 12 symbols'))

// ---------------------------------------------------------------------------
// POST /api/auth/register (P06.04, P06.05)
// ---------------------------------------------------------------------------

const catalogSlug = z.string().min(1).max(96).regex(INTEREST_SLUG_PATTERN, 'Invalid catalog slug')

export const registerMajorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('catalog'), slug: catalogSlug }).strict(),
  z.object({ kind: z.literal('custom'), name: customMajorInputSchema.shape.name }).strict(),
])
export type RegisterMajor = z.infer<typeof registerMajorSchema>

/**
 * Registration details without the student-email verification ticket. This is
 * what the repository accepts once the API route has verified the ticket and
 * resolved it to a university email + Google subject.
 */
const registerDetailsFields = {
  nickname: registerNicknameSchema,
  password: passwordSchema,
  gender: genderSchema,
  dateOfBirth: dateOnlySchema.refine(
    isValidCalendarDate,
    'Enter a valid date of birth (YYYY-MM-DD)',
  ),
  universitySlug: catalogSlug.max(64),
  major: registerMajorSchema,
  interests: z
    .array(interestSlugSchema)
    .max(SIGNUP_INTEREST_LIMIT, `Choose at most ${SIGNUP_INTEREST_LIMIT} interests`)
    .default([])
    .transform((slugs) => [...new Set(slugs)]),
  hobbies: hobbyListSchema.default([]),
  recoveryAnswer: recoveryAnswerSchema,
  acceptedTerms: z
    .boolean()
    .refine((value) => value === true, 'You must accept the terms and privacy policy'),
}

export const registerDetailsSchema = z.object(registerDetailsFields).strict()
export type RegisterDetails = z.infer<typeof registerDetailsSchema>

/**
 * Opaque ticket issued by POST /api/auth/google after a university email was
 * verified. Required for every registration: accounts can no longer be created
 * without proving control of a university email address.
 */
export const verificationTicketSchema = z
  .string()
  .min(24, 'Verify your student email with Google')
  .max(4096, 'Verification ticket is not valid')

export const registerRequestSchema = z
  .object({
    ...registerDetailsFields,
    verificationTicket: verificationTicketSchema,
  })
  .strict()
export type RegisterRequest = z.infer<typeof registerRequestSchema>
/** Raw JSON input shape accepted by the endpoint (before defaults/transforms). */
export type RegisterRequestInput = z.input<typeof registerRequestSchema>

export const registerAccountSchema = z
  .object({
    publicRef: z.string().uuid(),
    nickname: z.string().min(2).max(20),
    tag: accountTagSchema,
    handle: fullHandleSchema,
    avatarKey: avatarKeySchema,
    gender: genderSchema,
    university: z
      .object({
        slug: z.string().min(1).max(64),
        name: z.string().min(1).max(160),
        shortName: z.string().min(1).max(16),
      })
      .strict(),
    department: z
      .object({
        slug: z.string().min(1).max(96),
        name: z.string().min(1).max(120),
        isCustom: z.boolean(),
      })
      .strict(),
    interests: z.array(z.string().min(1).max(64)).max(SIGNUP_INTEREST_LIMIT),
    hobbies: z.array(z.string().min(1).max(HOBBY_LABEL_MAX)).max(SIGNUP_INTEREST_LIMIT),
  })
  .strict()
export type RegisteredAccount = z.infer<typeof registerAccountSchema>

/**
 * Success response of POST /api/auth/register (201). Contains the public
 * projection of the new account and the one-time recovery codes. It never
 * contains password/answer hashes, recovery code hashes, the internal id or
 * the date of birth.
 */
export const registerResponseSchema = z
  .object({
    account: registerAccountSchema,
    recoveryCodes: z
      .array(z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/))
      .min(1)
      .max(20),
  })
  .strict()
export type RegisterResponse = z.infer<typeof registerResponseSchema>
