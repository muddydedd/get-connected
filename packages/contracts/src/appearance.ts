import { z } from 'zod'

/**
 * Appearance contract (UI02, P09.01).
 *
 * Site theme, profile effect collection, effect on/off and reduced motion are
 * four independent preferences. A member may combine any theme with either
 * collection or with effects turned off. Presentation-only state (hover,
 * previews, open menus) is never persisted.
 */

export const THEME_KEYS = ['CRIMSON_NIGHT', 'SAKURA_PINK', 'MONOCHROME', 'PURE_LIGHT'] as const
export type ThemeKey = (typeof THEME_KEYS)[number]

export const PROFILE_COLLECTIONS = ['CRIMSON_SAMURAI', 'SAKURA_CASSETTE'] as const
export type ProfileCollection = (typeof PROFILE_COLLECTIONS)[number]

export const GENDERS = ['MALE', 'FEMALE'] as const
export type Gender = (typeof GENDERS)[number]

export const AGE_VISIBILITY = ['SHOWN', 'HIDDEN'] as const
export type AgeVisibility = (typeof AGE_VISIBILITY)[number]

export const themeKeySchema = z.enum(THEME_KEYS)
export const profileCollectionSchema = z.enum(PROFILE_COLLECTIONS)
export const genderSchema = z.enum(GENDERS)
export const ageVisibilitySchema = z.enum(AGE_VISIBILITY)

export const DEFAULT_THEME: ThemeKey = 'CRIMSON_NIGHT'
export const DEFAULT_EFFECTS_ENABLED = true
export const DEFAULT_REDUCE_MOTION = false
export const DEFAULT_AGE_VISIBILITY: AgeVisibility = 'HIDDEN'
export const DEFAULT_DISCOVERABLE = true

/**
 * Initial effect collection for a new account (P09.01): female accounts start
 * with Sakura Cassette, male accounts with Crimson Samurai. Members may change
 * it afterwards; the choice is stored independently of the site theme.
 */
export const DEFAULT_COLLECTION_BY_GENDER: Record<Gender, ProfileCollection> = {
  FEMALE: 'SAKURA_CASSETTE',
  MALE: 'CRIMSON_SAMURAI',
}

export function defaultCollectionForGender(gender: Gender): ProfileCollection {
  return DEFAULT_COLLECTION_BY_GENDER[gender]
}

/** Complete appearance state as stored on the account (Settings). */
export const appearanceSettingsSchema = z
  .object({
    theme: themeKeySchema,
    profileCollection: profileCollectionSchema,
    effectsEnabled: z.boolean(),
    reduceMotion: z.boolean(),
  })
  .strict()

export type AppearanceSettings = z.infer<typeof appearanceSettingsSchema>

/** Partial update accepted by settings endpoints; unknown keys are rejected. */
export const appearancePatchSchema = appearanceSettingsSchema.partial().strict()
export type AppearancePatch = z.infer<typeof appearancePatchSchema>

export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  theme: DEFAULT_THEME,
  profileCollection: 'CRIMSON_SAMURAI',
  effectsEnabled: DEFAULT_EFFECTS_ENABLED,
  reduceMotion: DEFAULT_REDUCE_MOTION,
}

/**
 * Entitlement to the exclusive profile presentation (P09.01).
 *
 * `FULL` viewers (signed-in member or owner-account sessions) receive the
 * member's chosen collection and effect preference. `BASIC` viewers (guests
 * and anonymous visitors) never receive the exclusive collection or effect
 * flag: wherever a profile is projected for them, `profileCollection` is null
 * and `effectsEnabled` is false, so no client can render an exclusive scene
 * from a basic payload. The member profile endpoint additionally answers 403
 * for guests and anonymous callers; this helper is the second, data-level
 * line of that rule.
 */
export type ProfileEntitlement = 'FULL' | 'BASIC'

export function profileEntitlementForRole(role: string | null | undefined): ProfileEntitlement {
  return role === 'member' || role === 'owner' ? 'FULL' : 'BASIC'
}

/** Initial appearance for a new account of the given gender. */
export function initialAppearanceForGender(gender: Gender): AppearanceSettings {
  return {
    theme: DEFAULT_THEME,
    profileCollection: defaultCollectionForGender(gender),
    effectsEnabled: DEFAULT_EFFECTS_ENABLED,
    reduceMotion: DEFAULT_REDUCE_MOTION,
  }
}
