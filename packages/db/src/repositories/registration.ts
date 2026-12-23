import {
  assessDateOfBirth,
  formatFullHandle,
  hobbyCatalogSlug,
  initialAppearanceForGender,
  normalizeEmailAddress,
  normalizeLookupKey,
  normalizeRecoveryAnswer,
  normalizeRecoveryCode,
  registerDetailsSchema,
  registerResponseSchema,
  toCatalogSlug,
  type RegisterDetails,
  type RegisterResponse,
} from '@getconnected/contracts'
import { emailMatchesUniversity } from '../email-domains.js'
import { classifyDatabaseError, DbError, rethrowDatabaseError } from '../errors.js'
import {
  generateAccountTag,
  generateRecoveryCodes,
  hashSecret,
  type RandomIndex,
} from '../security.js'
import type { Prisma, PrismaClient } from '../generated/prisma/client.js'

/**
 * Account registration (Phase 06: P06.04, P06.05, P06.06).
 *
 * One atomic transaction creates the user together with its profile,
 * settings, recovery-code hashes and interest/hobby joins. Only the `tag`
 * unique constraint is retried, with a bounded number of fresh tags; any
 * other failure rolls the whole transaction back.
 *
 * Post-handoff owner feature: every member account must be tied to a
 * university email verified through Google. The API route verifies the Google
 * ID token and its short-lived ticket, then hands the resolved identity in
 * `options.verified`; this repository re-checks the email domain against the
 * selected university and stores the email, verification time and Google
 * subject, refusing duplicates.
 */

export const DEFAULT_MAX_TAG_ATTEMPTS = 12

/** Student-email identity resolved by the API from a valid verification ticket. */
export interface VerifiedRegistrationIdentity {
  /** University email address verified through Google (stored normalised). */
  readonly email: string
  /** Google `sub` claim of the account that proved the email. */
  readonly googleSubjectId: string
  /** When the email was verified; defaults to the registration clock. */
  readonly emailVerifiedAt?: Date
}

export interface RegisterAccountOptions {
  /**
   * Verified student-email identity. Required: registration does not exist
   * without a Google-verified university email.
   */
  verified: VerifiedRegistrationIdentity
  /** Minimum age for eligibility (P06.02). Defaults to the shared default. */
  minAgeYears?: number
  /** Clock used for the server-side age check. */
  now?: Date
  /** Tag randomness source; defaults to crypto.randomInt. */
  tagSource?: RandomIndex
  /** Recovery-code randomness source; defaults to crypto.randomInt. */
  recoverySource?: RandomIndex
  /** Upper bound on tag-collision retries (default 12). */
  maxTagAttempts?: number
  /** Hash override for tests; defaults to Argon2id from ../security.js. */
  hash?: (secret: string) => Promise<string>
  /** Fault-injection hook used by transaction-atomicity tests. */
  afterUserCreated?: () => void | Promise<void>
}

/**
 * True only when `constraint` names the `tag` unique index. Prisma reports the
 * field list (`tag`) or the PostgreSQL index name (`users_tag_key`); any other
 * unique violation (or one with no reported target) is never retried.
 */
function isTagConstraint(constraint: string | undefined): boolean {
  if (constraint === undefined) return false
  const name = constraint.trim().toLowerCase()
  return name === 'tag' || name === 'users_tag_key' || name.endsWith('.users_tag_key')
}

/**
 * True when `constraint` names one of the student-identity unique indexes
 * (`users_email_key`, `users_google_subject_id_key`). These are never retried:
 * they mean a member account already exists for that email or Google account.
 */
export function isStudentIdentityConstraint(constraint: string | undefined): boolean {
  if (constraint === undefined) return false
  const name = constraint.trim().toLowerCase()
  return (
    name === 'email' ||
    name === 'users_email_key' ||
    name.endsWith('.users_email_key') ||
    name === 'google_subject_id' ||
    name === 'googlesubjectid' ||
    name === 'users_google_subject_id_key' ||
    name.endsWith('.users_google_subject_id_key')
  )
}

export const ACCOUNT_EXISTS_MESSAGE =
  'An account already exists for this university email. Log in instead, or verify with a different university Google account.'

interface ResolvedCatalog {
  university: { id: string; slug: string; name: string; shortName: string }
  department: { id: string; slug: string; name: string; isCustom: boolean }
  interests: Array<{ id: string; label: string }>
  hobbies: Array<{ id: string; label: string }>
}

/**
 * Materialises the per-university department row for a major.
 *
 * Phase 23 audit fix: Prisma's nested `upsert` is a read followed by an
 * insert, so two registrations choosing the same catalog major (or typing the
 * same custom major) at the same moment both tried to create the department
 * row and one failed with a spurious 409 CONFLICT on
 * `departments_university_id_slug_key`. A single `INSERT ... ON CONFLICT DO
 * UPDATE` is atomic under concurrency, keeps the existing name on conflict and
 * always returns the shared row.
 */
async function upsertDepartment(
  tx: Prisma.TransactionClient,
  universityId: string,
  slug: string,
  name: string,
  isCustom: boolean,
): Promise<ResolvedCatalog['department']> {
  const rows = await tx.$queryRaw<
    Array<{ id: string; slug: string; name: string; isCustom: boolean }>
  >`
    INSERT INTO departments (university_id, slug, name, is_custom)
    VALUES (${universityId}::uuid, ${slug}, ${name}, ${isCustom})
    ON CONFLICT (university_id, slug) DO UPDATE SET slug = EXCLUDED.slug
    RETURNING id, slug, name, is_custom AS "isCustom"
  `
  const row = rows[0]
  if (!row) throw new Error('Department upsert returned no row')
  return row
}

/**
 * Materialises a typed hobby tag. Same Phase 23 fix as upsertDepartment: two
 * members typing the same brand-new hobby at the same time raced on the
 * `hobbies_slug_key` unique index and one registration was rejected. On
 * conflict the stored spelling (often the seeded "#Chess" label) is kept.
 */
async function upsertHobby(
  tx: Prisma.TransactionClient,
  slug: string,
  label: string,
): Promise<{ id: string; label: string }> {
  const rows = await tx.$queryRaw<Array<{ id: string; label: string }>>`
    INSERT INTO hobbies (slug, label, is_suggested)
    VALUES (${slug}, ${label}, false)
    ON CONFLICT (slug) DO UPDATE SET slug = EXCLUDED.slug
    RETURNING id, label
  `
  const row = rows[0]
  if (!row) throw new Error('Hobby upsert returned no row')
  return row
}

async function resolveCatalog(
  tx: Prisma.TransactionClient,
  input: RegisterDetails,
): Promise<ResolvedCatalog> {
  const university = await tx.university.findFirst({
    where: { slug: input.universitySlug, isActive: true },
    select: { id: true, slug: true, name: true, shortName: true },
  })
  if (!university) throw new DbError('CHECK_VIOLATION', 'Select a valid university')

  let department: ResolvedCatalog['department']
  if (input.major.kind === 'catalog') {
    const subject = await tx.subject.findFirst({
      where: { slug: input.major.slug, isActive: true },
      select: { slug: true, name: true },
    })
    if (!subject) throw new DbError('CHECK_VIOLATION', 'Select a valid department or major')
    // Catalog-backed department for this university (isCustom = false).
    department = await upsertDepartment(tx, university.id, subject.slug, subject.name, false)
  } else {
    const name = input.major.name.replace(/\s+/gu, ' ').trim()
    const slug = toCatalogSlug(name, 96)
    if (!slug) throw new DbError('CHECK_VIOLATION', 'Major name is not valid')
    department = await upsertDepartment(tx, university.id, slug, name, true)
  }

  let interests: ResolvedCatalog['interests'] = []
  if (input.interests.length > 0) {
    const rows = await tx.interest.findMany({
      where: { slug: { in: input.interests }, isActive: true },
      select: { id: true, slug: true, label: true, sortOrder: true },
    })
    if (rows.length !== input.interests.length) {
      throw new DbError('CHECK_VIOLATION', 'Select valid interests')
    }
    rows.sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label))
    interests = rows.map((row) => ({ id: row.id, label: row.label }))
  }

  const hobbies: ResolvedCatalog['hobbies'] = []
  const seenSlugs = new Set<string>()
  for (const hobby of input.hobbies) {
    const slug = hobbyCatalogSlug(hobby.key)
    if (!slug || seenSlugs.has(slug)) continue
    seenSlugs.add(slug)
    // Known catalog hobbies keep their catalog display label (e.g. "#Chess");
    // a new typed hobby is stored with the spelling the member typed.
    const row = await upsertHobby(tx, slug, hobby.tag)
    hobbies.push(row)
  }

  return { university, department, interests, hobbies }
}

/**
 * Validate, hash and persist a new account.
 *
 * Secrets (password, normalised recovery answer, recovery codes) are hashed
 * with Argon2id and distinct random salts BEFORE the transaction starts; the
 * plain values are never written or logged. The returned DTO is parsed with
 * the strict success schema, so hashes, the internal id and the date of birth
 * cannot leak into the response.
 */
export async function registerAccount(
  prisma: PrismaClient,
  rawInput: unknown,
  options: RegisterAccountOptions,
): Promise<RegisterResponse> {
  const input = registerDetailsSchema.parse(rawInput)
  const now = options.now ?? new Date()
  const assessment = assessDateOfBirth(input.dateOfBirth, now, options.minAgeYears)
  if (!assessment.ok) throw new DbError('CHECK_VIOLATION', assessment.message)

  // The caller (API route) already verified the Google ID token and ticket;
  // the repository still refuses an email that does not belong to the chosen
  // university, so no code path can persist an unverified identity.
  const verifiedEmail = normalizeEmailAddress(options.verified.email)
  const googleSubjectId = options.verified.googleSubjectId.trim()
  const emailVerifiedAt = options.verified.emailVerifiedAt ?? now
  if (
    !verifiedEmail ||
    googleSubjectId.length === 0 ||
    googleSubjectId.length > 255 ||
    !emailMatchesUniversity(verifiedEmail, input.universitySlug)
  ) {
    throw new DbError(
      'CHECK_VIOLATION',
      'Verify your student email with Google for the university you selected',
    )
  }

  const hash = options.hash ?? hashSecret
  const recoveryCodes = generateRecoveryCodes(undefined, options.recoverySource)
  const normalizedAnswer = normalizeRecoveryAnswer(input.recoveryAnswer)
  // Distinct Argon2id calls => distinct random salts for password and answer.
  const [passwordHash, foodAnswerHash, ...recoveryCodeHashes] = await Promise.all([
    hash(input.password),
    hash(normalizedAnswer),
    ...recoveryCodes.map((code) => hash(normalizeRecoveryCode(code))),
  ])
  if (!passwordHash || !foodAnswerHash) throw new Error('Hashing failed')

  const appearance = initialAppearanceForGender(input.gender)
  const dateOfBirth = new Date(`${input.dateOfBirth}T00:00:00.000Z`)
  const maxAttempts = Math.max(1, options.maxTagAttempts ?? DEFAULT_MAX_TAG_ATTEMPTS)

  let lastConflict: DbError | null = null
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const tag = generateAccountTag(options.tagSource)
    try {
      const response = await prisma.$transaction(
        async (tx) => {
          const catalog = await resolveCatalog(tx, input)
          const created = await tx.user.create({
            data: {
              nickname: input.nickname,
              tag,
              nicknameLookup: normalizeLookupKey(input.nickname),
              passwordHash,
              foodAnswerHash,
              gender: input.gender,
              dateOfBirth,
              email: verifiedEmail,
              emailVerifiedAt,
              googleSubjectId,
              universityId: catalog.university.id,
              departmentId: catalog.department.id,
              profile: { create: {} },
              settings: {
                create: {
                  theme: appearance.theme,
                  profileCollection: appearance.profileCollection,
                  effectsEnabled: appearance.effectsEnabled,
                  reduceMotion: appearance.reduceMotion,
                },
              },
              recoveryCodes: {
                create: recoveryCodeHashes.map((codeHash) => ({ codeHash })),
              },
              ...(catalog.interests.length > 0
                ? {
                    interests: {
                      create: catalog.interests.map((interest) => ({ interestId: interest.id })),
                    },
                  }
                : {}),
              ...(catalog.hobbies.length > 0
                ? {
                    hobbies: {
                      create: catalog.hobbies.map((hobby) => ({ hobbyId: hobby.id })),
                    },
                  }
                : {}),
            },
            select: {
              publicRef: true,
              profile: { select: { avatarKey: true } },
            },
          })

          await options.afterUserCreated?.()

          return registerResponseSchema.parse({
            account: {
              publicRef: created.publicRef,
              nickname: input.nickname,
              tag,
              handle: formatFullHandle(input.nickname, tag),
              avatarKey: created.profile?.avatarKey ?? 'av-01',
              gender: input.gender,
              university: {
                slug: catalog.university.slug,
                name: catalog.university.name,
                shortName: catalog.university.shortName,
              },
              department: {
                slug: catalog.department.slug,
                name: catalog.department.name,
                isCustom: catalog.department.isCustom,
              },
              interests: catalog.interests.map((interest) => interest.label),
              hobbies: catalog.hobbies.map((hobby) => hobby.label),
            },
            recoveryCodes,
          })
        },
        { timeout: 15_000, maxWait: 5_000 },
      )
      return response
    } catch (error) {
      const classified = classifyDatabaseError(error)
      if (classified?.kind === 'UNIQUE_VIOLATION' && isTagConstraint(classified.constraint)) {
        lastConflict = new DbError('CONFLICT', 'Account tag was taken during registration')
        continue
      }
      if (
        classified?.kind === 'UNIQUE_VIOLATION' &&
        isStudentIdentityConstraint(classified.constraint)
      ) {
        throw new DbError('CONFLICT', ACCOUNT_EXISTS_MESSAGE, classified.constraint)
      }
      rethrowDatabaseError(error)
    }
  }

  throw new DbError(
    'CONFLICT',
    `Could not allocate a unique account tag after ${maxAttempts} attempts. Please try again.`,
    lastConflict?.constraint,
  )
}

/** Exposed for tests that verify the server-side age gate without the repository. */
export { assessDateOfBirth }

export type { RandomIndex }
