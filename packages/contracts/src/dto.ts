import { z } from 'zod'
import {
  ageVisibilitySchema,
  genderSchema,
  profileCollectionSchema,
  themeKeySchema,
  type AgeVisibility,
  type Gender,
  type ProfileCollection,
  type ProfileEntitlement,
  type ThemeKey,
} from './appearance.js'
import { DEFAULT_AVATAR_KEY, avatarKeySchema, isAvatarKey } from './avatar.js'
import { accountTagSchema } from './identity.js'

/**
 * Member DTO projections (UI02, P02.01, P02.02).
 *
 * Four separate projections exist so private fields can never ride along:
 *   - memberSummary   minimal identity embedded in lists, chats and games
 *   - publicProfile   compact public card (reference 14 / 45)
 *   - publicDetails   "More about" details, only when the viewer is authorized
 *   - selfProfile     the member's own account view; the only one with DOB
 *                     and settings. Never returned for another member.
 *
 * Mappers take explicit source shapes and rebuild the object key by key, then
 * parse with a strict schema. Extra properties on the source (passwordHash,
 * dateOfBirth, recovery codes, session hashes, …) are therefore dropped, not
 * passed through. `PRIVATE_ACCOUNT_FIELDS` lists what must never appear in a
 * public projection.
 */

export const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
export const dateOnlySchema = z
  .string()
  .regex(DATE_ONLY_PATTERN, 'Expected a date-only value (YYYY-MM-DD)')

export const UNIVERSITY_TYPES = ['PUBLIC', 'PRIVATE', 'INTERNATIONAL'] as const
export type UniversityType = (typeof UNIVERSITY_TYPES)[number]
export const universityTypeSchema = z.enum(UNIVERSITY_TYPES)

export const ACCOUNT_STATUSES = ['ACTIVE', 'SUSPENDED', 'BANNED'] as const
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number]
export const accountStatusSchema = z.enum(ACCOUNT_STATUSES)

const uuid = z.string().uuid()
const label = (max: number) => z.string().min(1).max(max).regex(/\S/, 'Must not be blank')

/** Account fields that must never appear in a public profile or public details projection. */
export const PRIVATE_ACCOUNT_FIELDS = [
  'passwordHash',
  'dateOfBirth',
  'recoveryCodes',
  'sessions',
  'tokenHash',
  'ipHash',
  'ownerSlot',
  'settings',
] as const

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const memberSummarySchema = z
  .object({
    publicRef: uuid,
    nickname: z.string().min(2).max(20),
    tag: accountTagSchema,
    avatarKey: avatarKeySchema,
  })
  .strict()
export type MemberSummary = z.infer<typeof memberSummarySchema>

/**
 * Presence on a profile (Phase 08, P08.02). `null` means the member switched
 * "Show my age"-adjacent presence sharing off (privacy setting `showPresence`);
 * the server never sends ONLINE/OFFLINE in that case.
 */
export const PRESENCE_STATES = ['ONLINE', 'OFFLINE'] as const
export const presenceStateSchema = z.enum(PRESENCE_STATES)
export type PresenceState = (typeof PRESENCE_STATES)[number]

export const publicProfileSchema = z
  .object({
    publicRef: uuid,
    nickname: z.string().min(2).max(20),
    tag: accountTagSchema,
    avatarKey: avatarKeySchema,
    bio: z.string().max(300).nullable(),
    gender: genderSchema,
    /** University abbreviation shown on the compact profile. */
    universityShortName: z.string().min(1).max(16).nullable(),
    /** Major / department name shown on the compact profile. */
    departmentName: z.string().min(1).max(120).nullable(),
    interests: z.array(label(64)).max(32),
    /**
     * Exclusive effect collection (Phase 09). `null` for viewers entitled to
     * the basic profile only (guests / anonymous): the server withholds the
     * member's collection and effect flag from them entirely.
     */
    profileCollection: profileCollectionSchema.nullable(),
    effectsEnabled: z.boolean(),
    /** Shared presence; null when the member does not share it (Phase 08). */
    presence: presenceStateSchema.nullable(),
  })
  .strict()
export type PublicProfile = z.infer<typeof publicProfileSchema>

export const publicAcademicSchema = z
  .object({
    university: z
      .object({
        /** Stable natural key for signup and recovery (Phase 03); never the display abbreviation. */
        slug: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[a-z0-9][a-z0-9-]*$/, 'Slug must be lowercase letters, digits and hyphens'),
        name: label(160),
        shortName: label(16),
        type: universityTypeSchema,
        city: z.string().min(1).max(64).nullable(),
      })
      .strict()
      .nullable(),
    department: z
      .object({
        name: label(120),
        isCustom: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict()
export type PublicAcademic = z.infer<typeof publicAcademicSchema>

/**
 * "More about" details (P08.02). Shown only when the viewer is authorized:
 * the profile owner, the owner account, or a member when the profile is
 * discoverable. `age` is null unless the member set ageVisibility = SHOWN.
 * `connections` is the profile's accepted friendship count; `mutualFriends`
 * is the viewer's overlap and is null when there is no signed-in member viewer.
 */
export const publicDetailsSchema = z
  .object({
    publicRef: uuid,
    academic: publicAcademicSchema,
    age: z.number().int().min(13).max(120).nullable(),
    hobbies: z.array(label(40)).max(32),
    joinedAt: z.string().datetime(),
    connections: z.number().int().min(0),
    mutualFriends: z.number().int().min(0).nullable(),
    /**
     * Avatar keys of up to three mutual friends (Phase 09, phone profile
     * row). Real members only; empty when there is no member viewer or no
     * mutual friend. Never names or account ids.
     */
    mutualFriendAvatars: z.array(avatarKeySchema).max(3),
    gamesPlayed: z.number().int().min(0),
    wins: z.number().int().min(0),
    /**
     * Interest labels the viewer and the profile owner share (Phase 08).
     * null when the owner switched `shareCommonInterests` off or when the
     * viewer is not a signed-in member.
     */
    commonInterests: z.array(label(64)).max(32).nullable(),
  })
  .strict()
export type PublicDetails = z.infer<typeof publicDetailsSchema>

export const selfSettingsSchema = z
  .object({
    theme: themeKeySchema,
    profileCollection: profileCollectionSchema,
    effectsEnabled: z.boolean(),
    reduceMotion: z.boolean(),
    ageVisibility: ageVisibilitySchema,
    discoverable: z.boolean(),
    showPresence: z.boolean(),
    shareCommonInterests: z.boolean(),
  })
  .strict()
export type SelfSettings = z.infer<typeof selfSettingsSchema>

/**
 * Academic details for the owner's own profile (Phase 08 edit form).
 * `university.slug` and `department.{slug,name,isCustom}` are the inputs the
 * PATCH endpoint expects back, and `department.shortName` is the abbreviation
 * shown on the compact card and the dashboard (for example "CSE").
 */
export const selfAcademicSchema = z
  .object({
    university: z
      .object({
        slug: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[a-z0-9][a-z0-9-]*$/, 'Slug must be lowercase letters, digits and hyphens'),
        name: label(160),
        shortName: label(16),
      })
      .strict()
      .nullable(),
    department: z
      .object({
        slug: z.string().min(1).max(96),
        name: label(120),
        shortName: label(24),
        isCustom: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict()
export type SelfAcademic = z.infer<typeof selfAcademicSchema>

export const selfProfileSchema = publicProfileSchema
  .extend({
    /** The member's own profile always carries their collection (never basic). */
    profileCollection: profileCollectionSchema,
    dateOfBirth: dateOnlySchema,
    status: accountStatusSchema,
    universityId: uuid.nullable(),
    departmentId: uuid.nullable(),
    academic: selfAcademicSchema,
    hobbies: z.array(label(40)).max(32),
    joinedAt: z.string().datetime(),
    settings: selfSettingsSchema,
    /** When the member asked for account deletion (Phase 08 staged request; removal is Phase 22). */
    deletionRequestedAt: z.string().datetime().nullable(),
  })
  .strict()
export type SelfProfile = z.infer<typeof selfProfileSchema>

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

export interface MemberSummarySource {
  publicRef: string
  nickname: string
  tag: string
  avatarKey: string | null
}

export function toMemberSummary(source: MemberSummarySource): MemberSummary {
  return memberSummarySchema.parse({
    publicRef: source.publicRef,
    nickname: source.nickname,
    tag: source.tag,
    avatarKey: isAvatarKey(source.avatarKey) ? source.avatarKey : DEFAULT_AVATAR_KEY,
  })
}

export interface PublicProfileSource extends MemberSummarySource {
  bio: string | null
  gender: Gender
  universityShortName: string | null
  departmentName: string | null
  interests: readonly string[]
  profileCollection: ProfileCollection | null
  effectsEnabled: boolean
  presence?: PresenceState | null
}

export function toPublicProfile(source: PublicProfileSource): PublicProfile {
  return publicProfileSchema.parse({
    ...toMemberSummary(source),
    bio: source.bio ?? null,
    gender: source.gender,
    universityShortName: source.universityShortName ?? null,
    departmentName: source.departmentName ?? null,
    interests: [...source.interests],
    profileCollection: source.profileCollection,
    effectsEnabled: source.effectsEnabled,
    presence: source.presence ?? null,
  })
}

/**
 * Basic profile projection for viewers without exclusive-scene entitlement
 * (P09.01): the member's collection and effect choice are withheld, so a
 * guest or anonymous surface can only ever show the plain profile.
 */
export function toBasicPublicProfile(source: PublicProfileSource): PublicProfile {
  return toPublicProfile({ ...source, profileCollection: null, effectsEnabled: false })
}

/** Applies the entitlement rule to a public profile projection. */
export function toEntitledPublicProfile(
  entitlement: ProfileEntitlement,
  source: PublicProfileSource,
): PublicProfile {
  return entitlement === 'FULL' ? toPublicProfile(source) : toBasicPublicProfile(source)
}

export interface PublicDetailsSource {
  publicRef: string
  academic: PublicAcademic
  age: number | null
  hobbies: readonly string[]
  joinedAt: Date | string
  connections: number
  mutualFriends: number | null
  /** Avatar keys of up to three mutual friends (allowlisted keys only). */
  mutualFriendAvatars?: readonly string[] | null
  gamesPlayed: number
  wins: number
  commonInterests?: readonly string[] | null
}

export function toPublicDetails(source: PublicDetailsSource): PublicDetails {
  const mutualFriendAvatars = (source.mutualFriendAvatars ?? [])
    .filter((key): key is typeof DEFAULT_AVATAR_KEY => isAvatarKey(key))
    .slice(0, 3)
  return publicDetailsSchema.parse({
    publicRef: source.publicRef,
    academic: { university: source.academic.university, department: source.academic.department },
    age: source.age ?? null,
    hobbies: [...source.hobbies],
    joinedAt: toIsoString(source.joinedAt),
    connections: source.connections,
    mutualFriends: source.mutualFriends,
    mutualFriendAvatars: source.mutualFriends === null ? [] : mutualFriendAvatars,
    gamesPlayed: source.gamesPlayed,
    wins: source.wins,
    commonInterests: source.commonInterests ? [...source.commonInterests] : null,
  })
}

export interface SelfProfileSource extends PublicProfileSource {
  dateOfBirth: string
  status: AccountStatus
  universityId: string | null
  departmentId: string | null
  /** Editable academic data; omitted by callers that do not need the edit form. */
  academic?: {
    university: { slug: string; name: string; shortName: string } | null
    department: { slug: string; name: string; shortName: string; isCustom: boolean } | null
  } | null
  hobbies: readonly string[]
  joinedAt: Date | string
  deletionRequestedAt?: Date | string | null
  settings: {
    theme: ThemeKey
    profileCollection: ProfileCollection
    effectsEnabled: boolean
    reduceMotion: boolean
    ageVisibility: AgeVisibility
    discoverable: boolean
    showPresence: boolean
    shareCommonInterests: boolean
  }
}

export function toSelfProfile(source: SelfProfileSource): SelfProfile {
  return selfProfileSchema.parse({
    ...toPublicProfile(source),
    dateOfBirth: source.dateOfBirth,
    status: source.status,
    universityId: source.universityId ?? null,
    departmentId: source.departmentId ?? null,
    academic: {
      university: source.academic?.university
        ? {
            slug: source.academic.university.slug,
            name: source.academic.university.name,
            shortName: source.academic.university.shortName,
          }
        : null,
      department: source.academic?.department
        ? {
            slug: source.academic.department.slug,
            name: source.academic.department.name,
            shortName: source.academic.department.shortName,
            isCustom: source.academic.department.isCustom,
          }
        : null,
    },
    hobbies: [...source.hobbies],
    joinedAt: toIsoString(source.joinedAt),
    deletionRequestedAt: source.deletionRequestedAt
      ? toIsoString(source.deletionRequestedAt)
      : null,
    settings: {
      theme: source.settings.theme,
      profileCollection: source.settings.profileCollection,
      effectsEnabled: source.settings.effectsEnabled,
      reduceMotion: source.settings.reduceMotion,
      ageVisibility: source.settings.ageVisibility,
      discoverable: source.settings.discoverable,
      showPresence: source.settings.showPresence,
      shareCommonInterests: source.settings.shareCommonInterests,
    },
  })
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}
