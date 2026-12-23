// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_THEME, THEME_KEYS } from '@getconnected/contracts'
import { THEME_BOOT_SCRIPT } from './boot-script'
import {
  DEVICE_STORAGE_KEYS,
  MOTION_STORAGE_KEY,
  THEMES,
  THEME_STORAGE_KEY,
  applyMotionToDocument,
  applyThemeToDocument,
  isThemeKey,
  nextTheme,
  parseMotion,
  parseTheme,
  persistMotion,
  persistTheme,
  readDocumentTheme,
  readStoredMotion,
  readStoredTheme,
  themeAt,
  themeIndex,
  themeLabel,
  themeMeta,
  type StorageLike,
} from './preferences'

function memoryStorage(initial: Record<string, string> = {}): StorageLike & {
  data: Record<string, string>
} {
  const data = { ...initial }
  return {
    data,
    getItem: (key) => (key in data ? data[key]! : null),
    setItem: (key, value) => {
      data[key] = value
    },
  }
}

beforeEach(() => {
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-motion')
})

describe('theme catalogue', () => {
  it('lists the four contract themes in switcher order', () => {
    expect(THEMES.map((theme) => theme.key)).toEqual(THEME_KEYS)
    expect(THEMES.map((theme) => theme.label)).toEqual([
      'Crimson Night',
      'Sakura Pink',
      'Monochrome',
      'Pure Light',
    ])
    expect(DEFAULT_THEME).toBe('CRIMSON_NIGHT')
  })

  it('persists device preferences under exactly two keys', () => {
    expect(DEVICE_STORAGE_KEYS).toEqual(['gc.theme', 'gc.motion'])
    expect(THEME_STORAGE_KEY).toBe('gc.theme')
    expect(MOTION_STORAGE_KEY).toBe('gc.motion')
  })

  it('accepts only allowlisted theme keys', () => {
    expect(isThemeKey('SAKURA_PINK')).toBe(true)
    expect(isThemeKey('sakura_pink')).toBe(false)
    expect(isThemeKey('')).toBe(false)
    expect(isThemeKey(null)).toBe(false)
    expect(isThemeKey(3)).toBe(false)
  })

  it('falls back to Crimson Night for missing or unknown stored values', () => {
    expect(parseTheme('MONOCHROME')).toBe('MONOCHROME')
    expect(parseTheme('neon')).toBe('CRIMSON_NIGHT')
    expect(parseTheme(null)).toBe('CRIMSON_NIGHT')
    expect(parseTheme(undefined)).toBe('CRIMSON_NIGHT')
  })

  it('wraps around the theme ring in both directions', () => {
    expect(themeIndex('CRIMSON_NIGHT')).toBe(0)
    expect(themeIndex('PURE_LIGHT')).toBe(3)
    expect(nextTheme('CRIMSON_NIGHT')).toBe('SAKURA_PINK')
    expect(nextTheme('PURE_LIGHT')).toBe('CRIMSON_NIGHT')
    expect(nextTheme('CRIMSON_NIGHT', -1)).toBe('PURE_LIGHT')
    expect(themeAt(7)).toBe('PURE_LIGHT')
    expect(themeAt(-1)).toBe('PURE_LIGHT')
    expect(themeLabel('MONOCHROME')).toBe('Monochrome')
    expect(themeMeta('SAKURA_PINK').swatch).toBe('#ffdfed')
  })
})

describe('device persistence', () => {
  it('round-trips the theme through the device storage', () => {
    const storage = memoryStorage()
    expect(readStoredTheme(storage)).toBe('CRIMSON_NIGHT')
    persistTheme('SAKURA_PINK', storage)
    expect(storage.data).toEqual({ 'gc.theme': 'SAKURA_PINK' })
    expect(readStoredTheme(storage)).toBe('SAKURA_PINK')
    persistTheme('MONOCHROME', storage)
    expect(readStoredTheme(storage)).toBe('MONOCHROME')
  })

  it('treats motion as opt-in and stores only "on" or "off"', () => {
    const storage = memoryStorage()
    expect(parseMotion('on')).toBe(true)
    expect(parseMotion('true')).toBe(false)
    expect(parseMotion(null)).toBe(false)
    expect(readStoredMotion(storage)).toBe(false)
    persistMotion(true, storage)
    expect(storage.data).toEqual({ 'gc.motion': 'on' })
    expect(readStoredMotion(storage)).toBe(true)
    persistMotion(false, storage)
    expect(storage.data).toEqual({ 'gc.motion': 'off' })
    expect(readStoredMotion(storage)).toBe(false)
  })

  it('survives storage that throws (private mode, blocked storage)', () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(readStoredTheme(broken)).toBe('CRIMSON_NIGHT')
    expect(readStoredMotion(broken)).toBe(false)
    expect(() => persistTheme('SAKURA_PINK', broken)).not.toThrow()
    expect(() => persistMotion(true, broken)).not.toThrow()
  })
})

describe('document application', () => {
  it('writes the theme and motion flags to the html element', () => {
    applyThemeToDocument('PURE_LIGHT')
    expect(document.documentElement.getAttribute('data-theme')).toBe('PURE_LIGHT')
    expect(readDocumentTheme()).toBe('PURE_LIGHT')

    applyMotionToDocument(true)
    expect(document.documentElement.getAttribute('data-motion')).toBe('on')
    applyMotionToDocument(false)
    expect(document.documentElement.hasAttribute('data-motion')).toBe(false)
  })
})

describe('boot script (first paint)', () => {
  function runBootScript() {
    new Function(THEME_BOOT_SCRIPT)()
  }

  it('defaults to Crimson Night without touching localStorage when nothing is stored', () => {
    runBootScript()
    expect(document.documentElement.getAttribute('data-theme')).toBe('CRIMSON_NIGHT')
    expect(document.documentElement.hasAttribute('data-motion')).toBe(false)
  })

  it('applies a stored theme and opt-in motion before the body exists', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'SAKURA_PINK')
    window.localStorage.setItem(MOTION_STORAGE_KEY, 'on')
    runBootScript()
    expect(document.documentElement.getAttribute('data-theme')).toBe('SAKURA_PINK')
    expect(document.documentElement.getAttribute('data-motion')).toBe('on')
  })

  it('ignores unknown stored themes and non-opt-in motion values', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, '<script>')
    window.localStorage.setItem(MOTION_STORAGE_KEY, 'true')
    runBootScript()
    expect(document.documentElement.getAttribute('data-theme')).toBe('CRIMSON_NIGHT')
    expect(document.documentElement.hasAttribute('data-motion')).toBe(false)
  })

  it('falls back safely when storage access throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => runBootScript()).not.toThrow()
    expect(document.documentElement.getAttribute('data-theme')).toBe('CRIMSON_NIGHT')
  })

  it('never writes anything while booting', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    window.localStorage.setItem(THEME_STORAGE_KEY, 'MONOCHROME')
    setItem.mockClear()
    runBootScript()
    expect(setItem).not.toHaveBeenCalled()
    expect(window.localStorage.length).toBe(1)
  })
})
