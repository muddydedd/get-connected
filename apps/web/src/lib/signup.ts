import {
  HOBBY_LIMIT,
  SIGNUP_MIN_AGE_DEFAULT,
  assessDateOfBirth,
  customMajorInputSchema,
  parseCalendarDate,
  parseHobbyInput,
  passwordSchema,
  recoveryAnswerSchema,
  registerNicknameSchema,
  type DateOfBirthAssessment,
  type Gender,
  type NormalizedHobby,
  type RegisterMajor,
  type RegisterRequestInput,
} from '@getconnected/contracts'

/**
 * Pure signup-journey helpers shared by the six-step form, its unit tests
 * and (where relevant) later phases that reuse the interest/hobby editor.
 * Nothing here touches storage or the network.
 */

export const SIGNUP_STEP_COUNT = 6
export type SignupStep = 1 | 2 | 3 | 4 | 5 | 6

export interface SignupStepCopy {
  readonly title: string
  readonly subtitle: string
}

/**
 * Reference copy for steps 1-6 (design/html 02, 40-44). Where the approved
 * design writes a typographic apostrophe (U+2019), the same character is kept
 * here so headings and the completion reminder match the reference renders.
 */
export const SIGNUP_STEP_COPY: Readonly<Record<SignupStep, SignupStepCopy>> = {
  1: { title: 'Create your account', subtitle: 'Choose a name your friends will recognize.' },
  2: { title: 'About you', subtitle: 'Your date of birth stays private.' },
  3: { title: 'Your campus', subtitle: 'Your university abbreviation appears in chat.' },
  4: { title: 'What do you love?', subtitle: 'Shared interests help us find your next match.' },
  5: {
    title: 'Protect your account',
    subtitle: 'You\u2019ll need your answer to recover your password.',
  },
  6: {
    title: 'You\u2019re all set!',
    subtitle: 'Copy your full ID. You\u2019ll use it to log in.',
  },
}

/** Completion reminder under the handle (reference 44, U+2019 apostrophes). */
export const RECOVERY_REMINDER =
  'Keep these somewhere private. You\u2019ll need one to reset your password.'

/** Link that opens the missing-university request (reference 41). */
export const UNIVERSITY_REQUEST_LABEL = 'Can\u2019t find your university?'

export type SignupField =
  | 'nickname'
  | 'password'
  | 'confirmPassword'
  | 'gender'
  | 'dateOfBirth'
  | 'university'
  | 'major'
  | 'verification'
  | 'interests'
  | 'hobbies'
  | 'recoveryAnswer'
  | 'acceptedTerms'
  | 'form'

export type FieldErrors = Partial<Record<SignupField, string>>

/** Error copy for the mandatory student-email verification on step 3. */
export const VERIFICATION_REQUIRED_MESSAGE = 'Verify your student email with Google to continue.'
export const VERIFICATION_MISMATCH_MESSAGE =
  'Verify your student email for the university you selected.'

/**
 * Result of a successful Google student-email verification (POST
 * /api/auth/google). The ticket is single-registration proof for the email
 * domain of one university and expires after 30 minutes.
 */
export interface SignupVerification {
  readonly ticket: string
  readonly email: string
  readonly universitySlug: string
  readonly expiresAt: string
}

export type MajorState =
  | {
      readonly kind: 'catalog'
      readonly slug: string
      readonly name: string
      /** Catalog abbreviation ("CSE") when the option carries one. */
      readonly shortName?: string
    }
  | { readonly kind: 'custom'; readonly name: string }

export interface SignupUniversityChoice {
  readonly slug: string
  readonly name: string
  readonly shortName: string
  readonly label: string
}

/** Everything typed in the journey. Lives in React state only (never storage). */
export interface SignupDraft {
  nickname: string
  password: string
  confirmPassword: string
  gender: Gender | null
  /** Raw text in the date field. */
  dobInput: string
  /** Canonical `YYYY-MM-DD` once the text parses to a real calendar date. */
  dobIso: string | null
  university: SignupUniversityChoice | null
  major: MajorState | null
  /** Google student-email verification for `university`; cleared when it changes. */
  verification: SignupVerification | null
  interests: string[]
  hobbies: NormalizedHobby[]
  recoveryAnswer: string
  acceptedTerms: boolean
  /** True once the member has typed in the password field (shows the meter). */
  passwordTouched: boolean
}

export function emptySignupDraft(): SignupDraft {
  return {
    nickname: '',
    password: '',
    confirmPassword: '',
    gender: null,
    dobInput: '',
    dobIso: null,
    university: null,
    major: null,
    verification: null,
    interests: [],
    hobbies: [],
    recoveryAnswer: '',
    acceptedTerms: false,
    passwordTouched: false,
  }
}

// ---------------------------------------------------------------------------
// Date of birth (P06.02)
// ---------------------------------------------------------------------------

const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
] as const

const MONTH_ABBREVIATIONS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
] as const

function monthFromName(token: string): number | null {
  const lower = token.toLowerCase().replace(/\.$/u, '')
  const full = MONTH_NAMES.indexOf(lower as (typeof MONTH_NAMES)[number])
  if (full >= 0) return full + 1
  const short = MONTH_ABBREVIATIONS.indexOf(lower as (typeof MONTH_ABBREVIATIONS)[number])
  if (short >= 0) return short + 1
  if (lower === 'sept') return 9
  return null
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function isoFromParts(year: number, month: number, day: number): string | null {
  if (year < 1 || year > 9999) return null
  const iso = `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`
  return parseCalendarDate(iso) ? iso : null
}

/**
 * Parse a typed date of birth. Accepted forms (day-first, as written in
 * Bangladesh): `14 August 2003`, `14 Aug 2003`, `14/08/2003`, `14-08-2003`,
 * `14.08.2003`, `August 14, 2003`, `2003-08-14`. Returns a canonical calendar
 * date only when the date really exists (29 February only in leap years).
 */
export function parseDateOfBirthText(raw: string): string | null {
  const text = raw.normalize('NFKC').trim().replace(/\s+/gu, ' ')
  if (!text) return null

  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/u.exec(text)
  if (iso) return isoFromParts(Number(iso[1]), Number(iso[2]), Number(iso[3]))

  const numeric = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/u.exec(text)
  if (numeric) return isoFromParts(Number(numeric[3]), Number(numeric[2]), Number(numeric[1]))

  const dayFirst = /^(\d{1,2})\s+([\p{L}]+)\.?,?\s+(\d{4})$/u.exec(text)
  if (dayFirst) {
    const month = monthFromName(dayFirst[2] ?? '')
    return month === null ? null : isoFromParts(Number(dayFirst[3]), month, Number(dayFirst[1]))
  }

  const monthFirst = /^([\p{L}]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/u.exec(text)
  if (monthFirst) {
    const month = monthFromName(monthFirst[1] ?? '')
    return month === null ? null : isoFromParts(Number(monthFirst[3]), month, Number(monthFirst[2]))
  }

  return null
}

const DISPLAY_DATE_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
  calendar: 'gregory',
  numberingSystem: 'latn',
})

/** `2003-08-14` -> `14 August 2003` (the reference field text). */
export function formatDateOfBirth(iso: string): string {
  const parts = parseCalendarDate(iso)
  if (!parts) return iso
  return DISPLAY_DATE_FORMAT.format(
    new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0, 0)),
  )
}

/** Reference age line, e.g. `Your age · 23 years` (middle dot U+00B7). */
export function ageLine(age: number): string {
  return `Your age \u00B7 ${age} ${age === 1 ? 'year' : 'years'}`
}

export interface DateOfBirthFieldState {
  /** Canonical date when the text parses, else null. */
  readonly iso: string | null
  readonly assessment: DateOfBirthAssessment | null
  /** Small line under the field while the date is not yet valid. */
  readonly hint: string
  /** Error shown when the member continues with an unusable date. */
  readonly error: string | null
}

export function evaluateDateOfBirth(
  input: string,
  now: Date,
  minAgeYears: number = SIGNUP_MIN_AGE_DEFAULT,
): DateOfBirthFieldState {
  const text = input.trim()
  if (!text) {
    return {
      iso: null,
      assessment: null,
      hint: 'Use DD Month YYYY, for example 14 August 2003.',
      error: null,
    }
  }
  const iso = parseDateOfBirthText(text)
  if (!iso) {
    return {
      iso: null,
      assessment: null,
      hint: 'Use DD Month YYYY, for example 14 August 2003.',
      error: 'Enter a real date of birth, like 14 August 2003.',
    }
  }
  const assessment = assessDateOfBirth(iso, now, minAgeYears)
  if (!assessment.ok) {
    return { iso, assessment, hint: '', error: assessment.message }
  }
  return { iso, assessment, hint: ageLine(assessment.age), error: null }
}

// ---------------------------------------------------------------------------
// Step validation
// ---------------------------------------------------------------------------

function firstIssue(result: { success: boolean; error?: { issues: Array<{ message: string }> } }) {
  if (result.success) return null
  return result.error?.issues[0]?.message ?? 'This value is not valid.'
}

export function validateNickname(value: string): string | null {
  if (!value.trim()) return 'Enter a nickname or name.'
  return firstIssue(registerNicknameSchema.safeParse(value))
}

export function validatePassword(value: string): string | null {
  if (!value) return 'Enter a password.'
  return firstIssue(passwordSchema.safeParse(value))
}

export function validateConfirmPassword(password: string, confirmation: string): string | null {
  if (!confirmation) return 'Re-enter your password.'
  if (password !== confirmation) return 'Passwords do not match.'
  return null
}

export interface Step1Errors {
  nickname?: string
  password?: string
  confirmPassword?: string
}

export function validateStep1(values: {
  nickname: string
  password: string
  confirmPassword: string
}): Step1Errors {
  const errors: Step1Errors = {}
  const nickname = validateNickname(values.nickname)
  if (nickname) errors.nickname = nickname
  const password = validatePassword(values.password)
  if (password) errors.password = password
  const confirmPassword = validateConfirmPassword(values.password, values.confirmPassword)
  if (confirmPassword) errors.confirmPassword = confirmPassword
  return errors
}

export interface Step2Errors {
  gender?: string
  dateOfBirth?: string
}

export function validateStep2(
  values: { gender: Gender | null; dobInput: string },
  now: Date,
  minAgeYears: number = SIGNUP_MIN_AGE_DEFAULT,
): Step2Errors {
  const errors: Step2Errors = {}
  if (!values.gender) errors.gender = 'Choose Male or Female.'
  if (!values.dobInput.trim()) {
    errors.dateOfBirth = 'Enter your date of birth.'
  } else {
    const state = evaluateDateOfBirth(values.dobInput, now, minAgeYears)
    if (state.error) errors.dateOfBirth = state.error
  }
  return errors
}

export interface Step3Errors {
  university?: string
  major?: string
  verification?: string
}

/** Validate a typed custom major name; returns the cleaned name or an error message. */
export function validateCustomMajor(
  raw: string,
): { ok: true; name: string } | { ok: false; message: string } {
  const text = raw.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  if (text.length < 2) return { ok: false, message: 'Choose a department or major.' }
  const parsed = customMajorInputSchema.shape.name.safeParse(text)
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Major name contains unsupported characters',
    }
  }
  return { ok: true, name: parsed.data }
}

export function validateStep3(values: {
  university: SignupUniversityChoice | null
  major: MajorState | null
  /** Text currently typed in the major combobox (may be a custom major). */
  majorQuery: string
  /** Google student-email verification; required for the selected university. */
  verification?: SignupVerification | null
}): Step3Errors {
  const errors: Step3Errors = {}
  if (!values.university) {
    errors.university = 'Choose your university.'
  } else if (!values.verification) {
    errors.verification = VERIFICATION_REQUIRED_MESSAGE
  } else if (values.verification.universitySlug !== values.university.slug) {
    errors.verification = VERIFICATION_MISMATCH_MESSAGE
  }
  if (!values.major) {
    const custom = validateCustomMajor(values.majorQuery)
    if (!custom.ok) errors.major = custom.message
  }
  return errors
}

export interface Step5Errors {
  recoveryAnswer?: string
  acceptedTerms?: string
}

export function validateStep5(values: {
  recoveryAnswer: string
  acceptedTerms: boolean
}): Step5Errors {
  const errors: Step5Errors = {}
  if (!values.recoveryAnswer.trim()) {
    errors.recoveryAnswer = 'Enter your answer.'
  } else {
    const message = firstIssue(recoveryAnswerSchema.safeParse(values.recoveryAnswer))
    if (message) errors.recoveryAnswer = message
  }
  if (!values.acceptedTerms) {
    errors.acceptedTerms = 'You must accept the terms and privacy policy.'
  }
  return errors
}

// ---------------------------------------------------------------------------
// Hobbies (P06.03)
// ---------------------------------------------------------------------------

/** Split pasted text into candidate hobby tokens (spaces, commas, semicolons, newlines). */
export function splitPastedHobbies(text: string): string[] {
  return text
    .split(/[\s,;]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
}

export interface HobbyAddResult {
  readonly hobbies: NormalizedHobby[]
  /** Number of new hobbies actually added (duplicates are skipped). */
  readonly added: number
  /** First validation message, if any token was rejected. */
  readonly error: string | null
}

/**
 * Add one or more typed hobbies to the list. Duplicate prevention compares
 * the Unicode-normalised key (NFKC + case fold), so `#Chess`, `#chess` and
 * `#Ｃｈｅｓｓ` are the same hobby. Nothing is added when the lock limit is hit.
 */
export function addHobbies(
  current: readonly NormalizedHobby[],
  rawInputs: readonly string[],
  limit: number = HOBBY_LIMIT,
): HobbyAddResult {
  const seen = new Set(current.map((hobby) => hobby.key))
  const next = [...current]
  let added = 0
  let error: string | null = null
  for (const raw of rawInputs) {
    const parsed = parseHobbyInput(raw)
    if (!parsed.ok) {
      error ??= parsed.message
      continue
    }
    if (seen.has(parsed.key)) {
      error ??= `#${parsed.key} is already in your hobbies.`
      continue
    }
    if (next.length >= limit) {
      error ??= `Add at most ${limit} hobbies.`
      break
    }
    seen.add(parsed.key)
    next.push({ key: parsed.key, tag: parsed.tag })
    added += 1
  }
  return { hobbies: next, added, error }
}

export function removeHobby(current: readonly NormalizedHobby[], key: string): NormalizedHobby[] {
  return current.filter((hobby) => hobby.key !== key)
}

// ---------------------------------------------------------------------------
// Request assembly and server issue mapping (P06.04, P06.05)
// ---------------------------------------------------------------------------

export interface ResolvedRegistration {
  readonly gender: Gender
  readonly dateOfBirth: string
  readonly universitySlug: string
  readonly major: RegisterMajor
  /** Ticket returned by POST /api/auth/google for `universitySlug`. */
  readonly verificationTicket: string
}

/** Build the POST /api/auth/register body. The confirmation is never sent. */
export function toRegisterRequest(
  draft: SignupDraft,
  resolved: ResolvedRegistration,
): RegisterRequestInput {
  return {
    nickname: draft.nickname,
    password: draft.password,
    gender: resolved.gender,
    dateOfBirth: resolved.dateOfBirth,
    universitySlug: resolved.universitySlug,
    major: resolved.major,
    interests: draft.interests,
    hobbies: draft.hobbies.map((hobby) => hobby.tag),
    recoveryAnswer: draft.recoveryAnswer,
    acceptedTerms: draft.acceptedTerms,
    verificationTicket: resolved.verificationTicket,
  }
}

export interface ServerIssue {
  readonly path: string
  readonly message: string
}

const ISSUE_ROUTES: Readonly<Record<string, { field: SignupField; step: SignupStep }>> = {
  nickname: { field: 'nickname', step: 1 },
  password: { field: 'password', step: 1 },
  confirmPassword: { field: 'confirmPassword', step: 1 },
  gender: { field: 'gender', step: 2 },
  dateOfBirth: { field: 'dateOfBirth', step: 2 },
  universitySlug: { field: 'university', step: 3 },
  major: { field: 'major', step: 3 },
  verificationTicket: { field: 'verification', step: 3 },
  interests: { field: 'interests', step: 4 },
  hobbies: { field: 'hobbies', step: 4 },
  recoveryAnswer: { field: 'recoveryAnswer', step: 5 },
  acceptedTerms: { field: 'acceptedTerms', step: 5 },
}

export interface MappedServerIssues {
  errors: FieldErrors
  /** Earliest step that has an issue (where the form should jump). */
  step: SignupStep
}

/** Map `details.issues` from a 400 VALIDATION_ERROR response onto fields and steps. */
export function mapServerIssues(issues: readonly ServerIssue[]): MappedServerIssues {
  const errors: FieldErrors = {}
  let earliest: SignupStep = 5
  for (const issue of issues) {
    const key = (issue.path.split('.')[0] ?? '').trim()
    const route = ISSUE_ROUTES[key]
    if (!route) {
      errors.form ??= issue.message
      continue
    }
    errors[route.field] ??= issue.message
    if (route.step < earliest) earliest = route.step
  }
  return { errors, step: earliest }
}

// ---------------------------------------------------------------------------
// Recovery codes file (P06.06)
// ---------------------------------------------------------------------------

export const RECOVERY_FILE_NAME = 'getconnected-recovery-codes.txt'

export function formatRecoveryCodesFile(handle: string, codes: readonly string[]): string {
  const lines = [
    'getconnected - recovery codes',
    `Account: ${handle}`,
    '',
    'Keep these codes somewhere private. Each code works once and lets you reset your password.',
    '',
    ...codes.map((code) => `  ${code}`),
    '',
    'These codes were shown once when your account was created and cannot be viewed again.',
    'getconnected will never ask you for a recovery code by message, email or phone.',
    '',
  ]
  return lines.join('\n')
}
