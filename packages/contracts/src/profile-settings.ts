import { z } from 'zod'
import { ageVisibilitySchema, genderSchema } from './appearance.js'
import { avatarKeySchema } from './avatar.js'
import {
  dateOnlySchema,
  memberSummarySchema,
  presenceStateSchema,
  publicDetailsSchema,
  publicProfileSchema,
  selfProfileSchema,
  selfSettingsSchema,
} from './dto.js'
import {
  HOBBY_LIMIT,
  INTEREST_SLUG_PATTERN,
  PASSWORD_MAX_LENGTH,
  SIGNUP_INTEREST_LIMIT,
  hobbyListSchema,
  isValidCalendarDate,
  passwordSchema,
  recoveryAnswerSchema,
  registerMajorSchema,
  registerNicknameSchema,
} from './registration.js'

/**
 * Profile, dashboard and account-settings contracts (Phase 08: P08.01-P08.05).
 *
 * Shared by the API and the web client. Every mutation is a strict object:
 * unknown keys are rejected so presentation-only flags (hover, previews, …)
 * and private fields can never be smuggled into an update. The tag is never
 * part of any edit payload — it is assigned once and stays for the account's
 * lifetime.
 */

export const PROFILE_BIO_MAX = 300
export const PROFILE_RECENT_CHATS_LIMIT = 3
export const RECOVERY_QUESTION = 'What is your favorite food?'

const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}\u2028\u2029]/u
// Allows LF and CR (line endings are normalised to LF) but no other control
// characters or line/paragraph separators.
// eslint-disable-next-line no-control-regex -- the control characters are the point of this validator
const CONTROL_EXCEPT_NEWLINE = /[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F-\u009F\u2028\u2029]/u

/** Bio input: trimmed, at most 300 characters, blank becomes null, no control characters. */
export const bioInputSchema = z
  .union([
    z
      .string()
      .max(PROFILE_BIO_MAX, `Bio must be at most ${PROFILE_BIO_MAX} characters`)
      .refine((value) => !CONTROL_EXCEPT_NEWLINE.test(value), {
        message: 'Bio must not contain control characters',
      }),
    z.null(),
  ])
  .transform((value) => {
    if (value === null) return null
    const normalised = value.replace(/\r\n?/g, '\n').trim()
    return normalised.length === 0 ? null : normalised
  })

const universitySlugSchema = z
  .string()
  .trim()
  .min(1, 'Choose your university')
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Choose your university')

const interestSlugSchema = z
  .string()
  .min(1)
  .max(48)
  .regex(INTEREST_SLUG_PATTERN, 'Invalid interest')

// ---------------------------------------------------------------------------
// Profile reads and mutations
// ---------------------------------------------------------------------------

/** Wrapper for responses that return the signed-in member's own profile. */
export const selfProfileResponseSchema = z.object({ profile: selfProfileSchema }).strict()
export type SelfProfileResponse = z.infer<typeof selfProfileResponseSchema>

export const selfSettingsResponseSchema = z.object({ settings: selfSettingsSchema }).strict()
export type SelfSettingsResponse = z.infer<typeof selfSettingsResponseSchema>

/** GET /api/profile/options — chips and popular hobby tags for the settings screen. */
export const profileOptionsSchema = z
  .object({
    interests: z.array(
      z.object({ slug: z.string().min(1).max(48), label: z.string().min(1).max(64) }).strict(),
    ),
    popularHobbies: z.array(
      z
        .object({
          slug: z.string().min(1).max(48),
          label: z.string().min(1).max(40),
          tag: z.string().min(2).max(41),
        })
        .strict(),
    ),
  })
  .strict()
export type ProfileOptions = z.infer<typeof profileOptionsSchema>

/** PATCH /api/profile — nickname, bio, academic information and gender. Never the tag. */
export const profileUpdateRequestSchema = z
  .object({
    nickname: registerNicknameSchema,
    gender: genderSchema,
    bio: bioInputSchema,
    universitySlug: universitySlugSchema,
    major: registerMajorSchema,
  })
  .strict()
export type ProfileUpdateRequest = z.infer<typeof profileUpdateRequestSchema>
export type ProfileUpdateRequestInput = z.input<typeof profileUpdateRequestSchema>

/** PUT /api/profile/avatar — allowlisted avatar id only (never a URL or path). */
export const avatarUpdateRequestSchema = z.object({ avatarKey: avatarKeySchema }).strict()
export type AvatarUpdateRequest = z.infer<typeof avatarUpdateRequestSchema>

/** PUT /api/profile/interests — the member's interests and typed hobby hashtags. */
export const interestsUpdateRequestSchema = z
  .object({
    interests: z
      .array(interestSlugSchema)
      .max(SIGNUP_INTEREST_LIMIT, `Choose at most ${SIGNUP_INTEREST_LIMIT} interests`)
      .transform((slugs) => [...new Set(slugs)]),
    hobbies: hobbyListSchema.default([]),
  })
  .strict()
export type InterestsUpdateRequest = z.infer<typeof interestsUpdateRequestSchema>
export type InterestsUpdateRequestInput = z.input<typeof interestsUpdateRequestSchema>

/**
 * Relationship between the viewing member and the profile owner (Phase 09,
 * UI09). It decides which primary action the profile shows: `SELF` -> "Edit
 * profile", `FRIENDS` -> "Message", everyone else -> "Add friend". Friend
 * requests and the actions themselves ship in Phase 10; the value is derived
 * from the real `FriendRequest` and `Friendship` rows.
 */
export const PROFILE_RELATIONSHIPS = [
  'SELF',
  'FRIENDS',
  'REQUEST_SENT',
  'REQUEST_RECEIVED',
  'NONE',
] as const
export const profileRelationshipSchema = z.enum(PROFILE_RELATIONSHIPS)
export type ProfileRelationship = z.infer<typeof profileRelationshipSchema>

/** GET /api/profiles/:ref - compact profile plus authorized "More about" details. */
export const profileViewSchema = z
  .object({
    profile: publicProfileSchema,
    details: publicDetailsSchema.nullable(),
    isSelf: z.boolean(),
    detailsVisible: z.boolean(),
    relationship: profileRelationshipSchema,
    /**
     * Phase 10: the pending incoming request the viewer can answer from this
     * profile ("Respond to request" calls accept with this id). Present only
     * when `relationship` is `REQUEST_RECEIVED`; optional so older fixtures
     * without it still parse.
     */
    incomingRequestId: z.string().uuid().nullable().optional(),
  })
  .strict()
export type ProfileView = z.infer<typeof profileViewSchema>

/**
 * The other participant of a recent chat. Same public fields as a member
 * summary plus the university abbreviation shown beside the name in
 * reference 13 (`null` when the member has no university on file) and their
 * shared presence (`null` when they switched presence sharing off), which
 * drives the live dot on the chat avatar exactly like on a profile.
 */
export const dashboardChatMemberSchema = memberSummarySchema
  .extend({
    universityShortName: z.string().min(1).max(16).nullable(),
    presence: presenceStateSchema.nullable(),
  })
  .strict()
export type DashboardChatMember = z.infer<typeof dashboardChatMemberSchema>

/** GET /api/dashboard — signed-in home (reference 13). Chats are real rows only. */
export const dashboardChatSchema = z
  .object({
    conversationRef: z.string().uuid(),
    other: dashboardChatMemberSchema,
    preview: z.string().max(200).nullable(),
    lastMessageAt: z.string().datetime().nullable(),
  })
  .strict()
export type DashboardChat = z.infer<typeof dashboardChatSchema>

export const dashboardResponseSchema = z
  .object({
    profile: selfProfileSchema,
    recentChats: z.array(dashboardChatSchema).max(PROFILE_RECENT_CHATS_LIMIT),
    stats: z.object({ friends: z.number().int().min(0) }).strict(),
  })
  .strict()
export type DashboardResponse = z.infer<typeof dashboardResponseSchema>

// ---------------------------------------------------------------------------
// Appearance and privacy
// ---------------------------------------------------------------------------

/** PATCH /api/settings/privacy — the four privacy switches (reference 23). */
export const privacyPatchSchema = z
  .object({
    ageVisibility: ageVisibilitySchema.optional(),
    discoverable: z.boolean().optional(),
    showPresence: z.boolean().optional(),
    shareCommonInterests: z.boolean().optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, 'Nothing to update')
export type PrivacyPatch = z.infer<typeof privacyPatchSchema>

// ---------------------------------------------------------------------------
// Reauthentication-protected account changes (P08.03, P08.04)
// ---------------------------------------------------------------------------

const currentPasswordSchema = z
  .string()
  .min(1, 'Enter your password')
  .max(PASSWORD_MAX_LENGTH, 'Password is too long')

/** POST /api/settings/password */
export const changePasswordRequestSchema = z
  .object({
    currentPassword: currentPasswordSchema,
    newPassword: passwordSchema,
  })
  .strict()
  .refine((value) => value.newPassword !== value.currentPassword, {
    path: ['newPassword'],
    message: 'Choose a password you have not used here',
  })
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>

export const changePasswordResponseSchema = z
  .object({
    changed: z.literal(true),
    revokedOtherSessions: z.number().int().min(0),
    passwordChangedAt: z.string().datetime(),
  })
  .strict()
export type ChangePasswordResponse = z.infer<typeof changePasswordResponseSchema>

/** POST /api/settings/recovery-answer — confirm password, set a new answer. */
export const updateRecoveryAnswerRequestSchema = z
  .object({
    password: currentPasswordSchema,
    answer: recoveryAnswerSchema,
  })
  .strict()
export type UpdateRecoveryAnswerRequest = z.infer<typeof updateRecoveryAnswerRequestSchema>

export const updateRecoveryAnswerResponseSchema = z.object({ updated: z.literal(true) }).strict()

/** POST /api/settings/date-of-birth — "Verify to edit" on reference 22. */
export const updateDateOfBirthRequestSchema = z
  .object({
    password: currentPasswordSchema,
    dateOfBirth: dateOnlySchema.refine(
      isValidCalendarDate,
      'Enter a valid date of birth (YYYY-MM-DD)',
    ),
  })
  .strict()
export type UpdateDateOfBirthRequest = z.infer<typeof updateDateOfBirthRequestSchema>

// ---------------------------------------------------------------------------
// Sessions and security (reference 24)
// ---------------------------------------------------------------------------

export const sessionSummarySchema = z
  .object({
    id: z.string().uuid(),
    /** Derived from the stored user-agent label, e.g. "Windows · Edge". */
    deviceLabel: z.string().min(1).max(80),
    /**
     * Coarse location recorded by a trusted server-side lookup when the session
     * was created (e.g. "Dhaka, Bangladesh"). Null when none was resolved; the
     * client never guesses it from an IP address.
     */
    locationLabel: z.string().min(1).max(80).nullable(),
    isCurrent: z.boolean(),
    createdAt: z.string().datetime(),
    lastUsedAt: z.string().datetime().nullable(),
    expiresAt: z.string().datetime(),
  })
  .strict()
export type SessionSummary = z.infer<typeof sessionSummarySchema>

export const securitySummarySchema = z
  .object({
    passwordChangedAt: z.string().datetime().nullable(),
    recoveryQuestion: z.literal(RECOVERY_QUESTION),
    hasRecoveryAnswer: z.boolean(),
    unusedRecoveryCodes: z.number().int().min(0),
  })
  .strict()
export type SecuritySummary = z.infer<typeof securitySummarySchema>

/** GET /api/settings/security */
export const securityResponseSchema = z
  .object({
    security: securitySummarySchema,
    sessions: z.array(sessionSummarySchema),
  })
  .strict()
export type SecurityResponse = z.infer<typeof securityResponseSchema>

/** POST /api/settings/sessions/revoke-others */
export const revokeOtherSessionsResponseSchema = z
  .object({
    revoked: z.number().int().min(0),
    sessions: z.array(sessionSummarySchema),
  })
  .strict()
export type RevokeOtherSessionsResponse = z.infer<typeof revokeOtherSessionsResponseSchema>

/** DELETE /api/settings/sessions/:id */
export const revokeSessionResponseSchema = z
  .object({
    revoked: z.literal(true),
    sessions: z.array(sessionSummarySchema),
  })
  .strict()
export type RevokeSessionResponse = z.infer<typeof revokeSessionResponseSchema>

// ---------------------------------------------------------------------------
// Account deletion request (staged in Phase 08; removal executes in Phase 22)
// ---------------------------------------------------------------------------

export const deletionRequestSchema = z
  .object({
    status: z.literal('PENDING'),
    requestedAt: z.string().datetime(),
  })
  .strict()
export type DeletionRequest = z.infer<typeof deletionRequestSchema>

export const deletionRequestCreateSchema = z
  .object({
    password: currentPasswordSchema,
    reason: z
      .string()
      .trim()
      .max(300, 'Reason must be at most 300 characters')
      .refine((value) => !CONTROL_OR_FORMAT.test(value), {
        message: 'Reason must not contain control characters',
      })
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
  })
  .strict()
export type DeletionRequestCreate = z.infer<typeof deletionRequestCreateSchema>
export type DeletionRequestCreateInput = z.input<typeof deletionRequestCreateSchema>

export const deletionRequestResponseSchema = z
  .object({ request: deletionRequestSchema.nullable() })
  .strict()
export type DeletionRequestResponse = z.infer<typeof deletionRequestResponseSchema>

// ---------------------------------------------------------------------------
// Confirmed account deletion (Phase 22, P22.01). The staged request above is
// kept for members who want a withdrawable request; confirmed deletion runs
// immediately once the member re-enters their password and types their own
// handle (Name#TAG) as an explicit confirmation.
// ---------------------------------------------------------------------------

export const ACCOUNT_DELETE_CONFIRMATION_MAX = 40

/** POST /api/settings/account/delete */
export const accountDeleteRequestSchema = z
  .object({
    password: currentPasswordSchema,
    confirmation: z
      .string()
      .trim()
      .min(1, 'Type your handle to confirm')
      .max(ACCOUNT_DELETE_CONFIRMATION_MAX, 'Type your handle to confirm'),
    reason: z
      .string()
      .trim()
      .max(300, 'Reason must be at most 300 characters')
      .refine((value) => !CONTROL_OR_FORMAT.test(value), {
        message: 'Reason must not contain control characters',
      })
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
  })
  .strict()
export type AccountDeleteRequest = z.infer<typeof accountDeleteRequestSchema>
export type AccountDeleteRequestInput = z.input<typeof accountDeleteRequestSchema>

/** True when the typed confirmation matches the member's own handle (case-insensitive). */
export function deletionConfirmationMatches(handle: string, typed: string): boolean {
  const expected = handle.trim().toLowerCase()
  return expected.length > 0 && typed.trim().toLowerCase() === expected
}

export const ACCOUNT_DELETED_MESSAGE = 'Your account has been deleted.'

export const accountDeleteResponseSchema = z
  .object({ deleted: z.literal(true), deletedAt: z.string().datetime() })
  .strict()
export type AccountDeleteResponse = z.infer<typeof accountDeleteResponseSchema>

// ---------------------------------------------------------------------------
// Pure client helpers
// ---------------------------------------------------------------------------

/** Route segment for a profile: opaque UUID ref, or URL-encoded full handle. */
export function profileRouteSegment(idOrHandle: string): string {
  const trimmed = idOrHandle.trim()
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)
  return isUuid ? trimmed.toLowerCase() : encodeURIComponent(trimmed)
}

/** True when `value` looks like the opaque public reference. */
export function isPublicRef(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim())
}

/** Unused-export guard so HOBBY_LIMIT stays referenced by this module's docs. */
export const PROFILE_HOBBY_LIMIT = HOBBY_LIMIT

/**
 * Human-readable device label derived only from the stored user-agent label
 * (`Session.userAgentLabel`). No IP-based geolocation is stored or invented:
 * when the browser is not recognised the honest fallback is "Unknown device".
 */
export function describeSessionDevice(userAgentLabel: string | null | undefined): string {
  const label = (userAgentLabel ?? '').trim()
  if (!label) return 'Unknown device'
  let os: string | null = null
  if (/Windows NT/i.test(label)) os = 'Windows'
  else if (/Android/i.test(label)) os = 'Android'
  else if (/iPhone|iPad|iPod/i.test(label)) os = 'iOS'
  else if (/Mac OS X|Macintosh/i.test(label)) os = 'macOS'
  else if (/CrOS/i.test(label)) os = 'ChromeOS'
  else if (/Linux/i.test(label)) os = 'Linux'

  let browser: string | null = null
  if (/Edg(e|A|iOS)?\//i.test(label)) browser = 'Edge'
  else if (/OPR\/|Opera/i.test(label)) browser = 'Opera'
  else if (/Firefox\/|FxiOS\//i.test(label)) browser = 'Firefox'
  else if (/Chrome\/|CriOS\//i.test(label)) browser = 'Chrome'
  else if (/Safari\//i.test(label) && /Version\//i.test(label)) browser = 'Safari'

  if (os && browser) return `${os} · ${browser}`
  if (os) return os
  if (browser) return browser
  return 'Unknown device'
}
