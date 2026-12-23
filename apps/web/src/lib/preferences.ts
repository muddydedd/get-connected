import { DEFAULT_THEME, THEME_KEYS, type ThemeKey } from '@getconnected/contracts'

/**
 * Device appearance preferences (Phase 04, P04.03).
 *
 * Guests get the theme and the opt-in motion switch remembered on this device
 * only. These are the ONLY keys the web app writes to localStorage; no guest
 * personal data is ever persisted (enforced by the end-to-end test). Signed-in
 * accounts keep the theme on their profile instead (Phase 08) and that account
 * preference takes precedence over the device value.
 */
export const THEME_STORAGE_KEY = 'gc.theme'
export const MOTION_STORAGE_KEY = 'gc.motion'
export const DEVICE_STORAGE_KEYS = [THEME_STORAGE_KEY, MOTION_STORAGE_KEY] as const

export type ThemeIconName = 'crimson' | 'sun'

export interface ThemeMeta {
  readonly key: ThemeKey
  readonly label: string
  /** Preview tile background taken from reference 21-appearance-settings. */
  readonly swatch: string
  /** Preview glyph colour taken from reference 21-appearance-settings. */
  readonly swatchIcon: string
  readonly icon: ThemeIconName
}

/** Themes in the order shown in the switcher and in reference 21. */
export const THEMES: readonly ThemeMeta[] = [
  {
    key: 'CRIMSON_NIGHT',
    label: 'Crimson Night',
    swatch: '#14060b',
    swatchIcon: '#bb5d67',
    icon: 'crimson',
  },
  {
    key: 'SAKURA_PINK',
    label: 'Sakura Pink',
    swatch: '#ffdfed',
    swatchIcon: '#e93b91',
    icon: 'sun',
  },
  {
    key: 'MONOCHROME',
    label: 'Monochrome',
    swatch: '#030303',
    swatchIcon: '#eeeeee',
    icon: 'crimson',
  },
  {
    key: 'PURE_LIGHT',
    label: 'Pure Light',
    swatch: '#f6f7fa',
    swatchIcon: '#222222',
    icon: 'sun',
  },
]

export function isThemeKey(value: unknown): value is ThemeKey {
  return typeof value === 'string' && (THEME_KEYS as readonly string[]).includes(value)
}

/** Stored or remote values are untrusted; anything unknown falls back to Crimson Night. */
export function parseTheme(raw: string | null | undefined): ThemeKey {
  return isThemeKey(raw) ? raw : DEFAULT_THEME
}

export function themeMeta(key: ThemeKey): ThemeMeta {
  return THEMES.find((theme) => theme.key === key) ?? THEMES[0]!
}

export function themeLabel(key: ThemeKey): string {
  return themeMeta(key).label
}

export function themeIndex(key: ThemeKey): number {
  const index = THEMES.findIndex((theme) => theme.key === key)
  return index < 0 ? 0 : index
}

/** Theme at a wrapped position; used by arrow-key navigation in the switcher. */
export function themeAt(index: number): ThemeKey {
  const count = THEMES.length
  return THEMES[((index % count) + count) % count]!.key
}

export function nextTheme(key: ThemeKey, delta = 1): ThemeKey {
  return themeAt(themeIndex(key) + delta)
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

function safeStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage) return storage
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/** Reads the device theme; storage failures (private mode, blocked cookies) are ignored. */
export function readStoredTheme(storage?: StorageLike | null): ThemeKey {
  try {
    return parseTheme(safeStorage(storage)?.getItem(THEME_STORAGE_KEY))
  } catch {
    return DEFAULT_THEME
  }
}

export function persistTheme(key: ThemeKey, storage?: StorageLike | null): void {
  try {
    safeStorage(storage)?.setItem(THEME_STORAGE_KEY, key)
  } catch {
    // Storage unavailable: the theme still applies for this page view.
  }
}

/** Motion is opt-in: only the exact value "on" enables it. */
export function parseMotion(raw: string | null | undefined): boolean {
  return raw === 'on'
}

export function readStoredMotion(storage?: StorageLike | null): boolean {
  try {
    return parseMotion(safeStorage(storage)?.getItem(MOTION_STORAGE_KEY))
  } catch {
    return false
  }
}

export function persistMotion(on: boolean, storage?: StorageLike | null): void {
  try {
    safeStorage(storage)?.setItem(MOTION_STORAGE_KEY, on ? 'on' : 'off')
  } catch {
    // Storage unavailable: motion preference applies for this page view only.
  }
}

/** Applies the theme to the document root (tokens key off html[data-theme]). */
export function applyThemeToDocument(key: ThemeKey, root?: HTMLElement | null): void {
  const target = root ?? (typeof document === 'undefined' ? null : document.documentElement)
  target?.setAttribute('data-theme', key)
}

/** Opt-in motion flag; decorative CSS only runs with html[data-motion='on']. */
export function applyMotionToDocument(on: boolean, root?: HTMLElement | null): void {
  const target = root ?? (typeof document === 'undefined' ? null : document.documentElement)
  if (!target) return
  if (on) target.setAttribute('data-motion', 'on')
  else target.removeAttribute('data-motion')
}

/** Reads the theme the boot script (or a previous call) left on the document. */
export function readDocumentTheme(root?: HTMLElement | null): ThemeKey {
  const target = root ?? (typeof document === 'undefined' ? null : document.documentElement)
  return parseTheme(target?.getAttribute('data-theme'))
}
