// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  INITIAL_APPEARANCE_STATE,
  registerAccountThemeSync,
  useAppearanceStore,
} from './appearance'

function reset() {
  registerAccountThemeSync(null)
  useAppearanceStore.setState(INITIAL_APPEARANCE_STATE)
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-motion')
}

beforeEach(reset)
afterEach(reset)

describe('appearance store', () => {
  it('hydrates guest preferences from the device and applies them', () => {
    window.localStorage.setItem('gc.theme', 'PURE_LIGHT')
    window.localStorage.setItem('gc.motion', 'on')
    useAppearanceStore.getState().hydrate()

    const state = useAppearanceStore.getState()
    expect(state.hydrated).toBe(true)
    expect(state.theme).toBe('PURE_LIGHT')
    expect(state.deviceTheme).toBe('PURE_LIGHT')
    expect(state.motion).toBe(true)
    expect(document.documentElement.getAttribute('data-theme')).toBe('PURE_LIGHT')
    expect(document.documentElement.getAttribute('data-motion')).toBe('on')
  })

  it('persists only the theme key for guests, never credentials or profile data', () => {
    useAppearanceStore.getState().setTheme('MONOCHROME')
    expect(document.documentElement.getAttribute('data-theme')).toBe('MONOCHROME')
    expect(window.localStorage.getItem('gc.theme')).toBe('MONOCHROME')
    expect(Object.keys(window.localStorage)).toEqual(['gc.theme'])

    useAppearanceStore.getState().setMotion(true)
    expect(window.localStorage.getItem('gc.motion')).toBe('on')
    expect(Object.keys(window.localStorage).sort()).toEqual(['gc.motion', 'gc.theme'])
  })

  it('ignores themes outside the allowlist', () => {
    useAppearanceStore.getState().setTheme('NEON' as never)
    expect(useAppearanceStore.getState().theme).toBe('CRIMSON_NIGHT')
    expect(window.localStorage.length).toBe(0)
  })

  it('cycles through the four themes', () => {
    const store = useAppearanceStore.getState()
    store.cycleTheme()
    expect(useAppearanceStore.getState().theme).toBe('SAKURA_PINK')
    store.cycleTheme()
    store.cycleTheme()
    expect(useAppearanceStore.getState().theme).toBe('PURE_LIGHT')
    store.cycleTheme()
    expect(useAppearanceStore.getState().theme).toBe('CRIMSON_NIGHT')
    store.cycleTheme(-1)
    expect(useAppearanceStore.getState().theme).toBe('PURE_LIGHT')
  })

  it('lets a signed-in account theme take precedence and forwards changes to the sync hook', () => {
    const sync = vi.fn()
    registerAccountThemeSync(sync)

    // Guest picks Sakura on this device first.
    useAppearanceStore.getState().hydrate()
    useAppearanceStore.getState().setTheme('SAKURA_PINK')
    expect(window.localStorage.getItem('gc.theme')).toBe('SAKURA_PINK')

    // Phase 08 supplies the member's saved account theme when the profile loads.
    useAppearanceStore.getState().setAccountTheme('MONOCHROME')
    expect(useAppearanceStore.getState().theme).toBe('MONOCHROME')
    expect(document.documentElement.getAttribute('data-theme')).toBe('MONOCHROME')

    // Changing the theme while signed in updates the account and calls the sync
    // hook; the guest device key is left untouched.
    useAppearanceStore.getState().setTheme('PURE_LIGHT')
    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith('PURE_LIGHT')
    expect(useAppearanceStore.getState().accountTheme).toBe('PURE_LIGHT')
    expect(useAppearanceStore.getState().deviceTheme).toBe('SAKURA_PINK')
    expect(window.localStorage.getItem('gc.theme')).toBe('SAKURA_PINK')
    expect(document.documentElement.getAttribute('data-theme')).toBe('PURE_LIGHT')

    // Signing out clears the account slot and restores the device preference.
    useAppearanceStore.getState().setAccountTheme(null)
    expect(useAppearanceStore.getState().theme).toBe('SAKURA_PINK')
    expect(document.documentElement.getAttribute('data-theme')).toBe('SAKURA_PINK')
  })

  it('keeps the local state when the account sync rejects', async () => {
    registerAccountThemeSync(() => Promise.reject(new Error('offline')))
    useAppearanceStore.getState().setAccountTheme('CRIMSON_NIGHT')
    expect(() => useAppearanceStore.getState().setTheme('MONOCHROME')).not.toThrow()
    expect(useAppearanceStore.getState().theme).toBe('MONOCHROME')
    await Promise.resolve()
  })
})
