import { z } from 'zod'

/**
 * Avatar contract (UI02, P08.03).
 *
 * The database stores only the opaque, allowlisted key `av-01` … `av-16`.
 * The mapping from key to sprite sheet cell lives here, on the server side of
 * the contract, and is read by both the validating API and the renderer. No
 * upload flow and no unused sprite cells: the 16 entries are exactly the ones
 * shown in reference 54 (design/html/54-avatar-gallery.html), in the same
 * reading order. Nine come from the 3×3 anime sheet, seven from the 4×4
 * mascots sheet; `av-02` is the full-bleed kitty portrait.
 */

export const AVATAR_KEYS = [
  'av-01',
  'av-02',
  'av-03',
  'av-04',
  'av-05',
  'av-06',
  'av-07',
  'av-08',
  'av-09',
  'av-10',
  'av-11',
  'av-12',
  'av-13',
  'av-14',
  'av-15',
  'av-16',
] as const

export type AvatarKey = (typeof AVATAR_KEYS)[number]

/** Alias kept for readability in call sites that iterate the allowlist. */
export const AVATAR_KEY_KEYS = AVATAR_KEYS

export const avatarKeySchema = z.enum(AVATAR_KEYS)

export const DEFAULT_AVATAR_KEY: AvatarKey = 'av-01'

export type AvatarSheet = 'anime' | 'mascots' | 'kitty'

export interface AvatarCell {
  /** Opaque key stored in profiles.avatar_key. */
  readonly key: AvatarKey
  /** Position in the reference 54 gallery (row-major, 4 columns). */
  readonly galleryIndex: number
  readonly sheet: AvatarSheet
  /** Zero-based sprite cell on the sheet's grid. Absent for the full-bleed kitty image. */
  readonly column?: number
  readonly row?: number
  /** CSS background-position / background-size on the sheet. */
  readonly position: string
  readonly size: string
}

// The reference gallery uses 300% 300% for the 3×3 anime sheet and the
// stylesheet default 400% 400% for the 4×4 mascots sheet. Percentage positions
// map cell index c on an n-column grid to c/(n-1)*100.
const anime = (pct: string) => ({ position: pct, size: '300% 300%' })
const mascots = (pct: string) => ({ position: pct, size: '400% 400%' })
const X33 = '33.333333333333336%'
const X66 = '66.66666666666667%'

export const AVATAR_CATALOG: Readonly<Record<AvatarKey, AvatarCell>> = {
  'av-01': { key: 'av-01', galleryIndex: 1, sheet: 'anime', column: 0, row: 0, ...anime('0% 0%') },
  'av-02': { key: 'av-02', galleryIndex: 2, sheet: 'kitty', position: 'center', size: 'cover' },
  'av-03': { key: 'av-03', galleryIndex: 3, sheet: 'anime', column: 1, row: 0, ...anime('50% 0%') },
  'av-04': {
    key: 'av-04',
    galleryIndex: 4,
    sheet: 'mascots',
    column: 1,
    row: 1,
    ...mascots(`${X33} ${X33}`),
  },
  'av-05': {
    key: 'av-05',
    galleryIndex: 5,
    sheet: 'anime',
    column: 2,
    row: 0,
    ...anime('100% 0%'),
  },
  'av-06': {
    key: 'av-06',
    galleryIndex: 6,
    sheet: 'mascots',
    column: 2,
    row: 1,
    ...mascots(`${X66} ${X33}`),
  },
  'av-07': { key: 'av-07', galleryIndex: 7, sheet: 'anime', column: 0, row: 1, ...anime('0% 50%') },
  'av-08': {
    key: 'av-08',
    galleryIndex: 8,
    sheet: 'mascots',
    column: 3,
    row: 1,
    ...mascots(`100% ${X33}`),
  },
  'av-09': {
    key: 'av-09',
    galleryIndex: 9,
    sheet: 'anime',
    column: 1,
    row: 1,
    ...anime('50% 50%'),
  },
  'av-10': {
    key: 'av-10',
    galleryIndex: 10,
    sheet: 'mascots',
    column: 0,
    row: 2,
    ...mascots('0% 100%'),
  },
  'av-11': {
    key: 'av-11',
    galleryIndex: 11,
    sheet: 'anime',
    column: 2,
    row: 1,
    ...anime('100% 50%'),
  },
  'av-12': {
    key: 'av-12',
    galleryIndex: 12,
    sheet: 'mascots',
    column: 1,
    row: 2,
    ...mascots(`${X33} 100%`),
  },
  'av-13': {
    key: 'av-13',
    galleryIndex: 13,
    sheet: 'anime',
    column: 0,
    row: 2,
    ...anime('0% 100%'),
  },
  'av-14': {
    key: 'av-14',
    galleryIndex: 14,
    sheet: 'mascots',
    column: 2,
    row: 2,
    ...mascots(`${X66} 100%`),
  },
  'av-15': {
    key: 'av-15',
    galleryIndex: 15,
    sheet: 'anime',
    column: 1,
    row: 2,
    ...anime('50% 100%'),
  },
  'av-16': {
    key: 'av-16',
    galleryIndex: 16,
    sheet: 'mascots',
    column: 3,
    row: 2,
    ...mascots('100% 100%'),
  },
}

/** Resolve the sprite cell for a stored opaque key. Invalid keys fall back to the default. */
export function avatarCell(key: string | null | undefined): AvatarCell {
  if (key && (AVATAR_KEYS as readonly string[]).includes(key))
    return AVATAR_CATALOG[key as AvatarKey]
  return AVATAR_CATALOG[DEFAULT_AVATAR_KEY]
}

/** True when the value is one of the 16 allowlisted keys. */
export function isAvatarKey(value: unknown): value is AvatarKey {
  return typeof value === 'string' && (AVATAR_KEYS as readonly string[]).includes(value)
}

/**
 * CSS for rendering an avatar. `assetBase` is where the web app serves the
 * approved art (default `/art`); the files are copied from design/assets in
 * their owner phase, never referenced from design/ directly.
 */
export function avatarBackgroundStyle(
  key: string | null | undefined,
  assetBase = '/art',
): { backgroundImage: string; backgroundPosition: string; backgroundSize: string } {
  const cell = avatarCell(key)
  const file =
    cell.sheet === 'anime' ? 'anime.png' : cell.sheet === 'kitty' ? 'kitty.png' : 'mascots.png'
  return {
    backgroundImage: `url("${assetBase.replace(/\/$/, '')}/${file}")`,
    backgroundPosition: cell.position,
    backgroundSize: cell.size,
  }
}
