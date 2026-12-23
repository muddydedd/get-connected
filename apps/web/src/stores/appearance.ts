'use client'

import { create } from 'zustand'
import { DEFAULT_THEME, type ThemeKey } from '@getconnected/contracts'
import {
  applyMotionToDocument,
  applyThemeToDocument,
  isThemeKey,
  nextTheme,
  persistMotion,
  persistTheme,
  readStoredMotion,
  readStoredTheme,
} from '@/lib/preferences'

/**
 * Appearance store (Phase 04, P04.03).
 *
 * Client-only UI state: the device theme, the opt-in motion flag, and the
 * account theme slot. Nothing here is ever written to a cookie or sent over
 * the network by this phase.
 *
 * Account sync (wired in Phase 08): call `registerAccountThemeSync(fn)` once
 * with a function that PATCHes the signed-in member's appearance, and call
 * `setAccountTheme(key)` when the member's profile loads (null on sign-out).
 * While an account theme is set it takes precedence over the device value and
 * `setTheme` forwards the change to the registered sync function.
 */
export type AccountThemeSync = (theme: ThemeKey) => void | Promise<void>

let accountThemeSync: AccountThemeSync | null = null

/** Phase 08 entry point: registers the server sync for signed-in theme changes. */
export function registerAccountThemeSync(sync: AccountThemeSync | null): void {
  accountThemeSync = sync
}

export interface AppearanceState {
  /** Guest/device preference, remembered only on this device (`gc.theme`). */
  deviceTheme: ThemeKey
  /** Signed-in account preference (Phase 08); takes precedence when present. */
  accountTheme: ThemeKey | null
  /** Effective theme applied to <html data-theme>. */
  theme: ThemeKey
  /** Opt-in low-amplitude motion, remembered on this device (`gc.motion`). */
  motion: boolean
  /** True once the device preferences have been read after hydration. */
  hydrated: boolean
}

export interface AppearanceActions {
  /** Reads device preferences after mount and applies them to the document. */
  hydrate: () => void
  /** Applies a theme; persists to the device for guests or forwards to account sync. */
  setTheme: (key: ThemeKey) => void
  /** Sets or clears (null) the signed-in account theme. */
  setAccountTheme: (key: ThemeKey | null) => void
  /** Enables or disables the opt-in decorative motion. */
  setMotion: (on: boolean) => void
  /** Moves to the next/previous theme (for keyboard shortcuts and tests). */
  cycleTheme: (delta?: number) => void
}

export type AppearanceStore = AppearanceState & AppearanceActions

export const INITIAL_APPEARANCE_STATE: AppearanceState = {
  deviceTheme: DEFAULT_THEME,
  accountTheme: null,
  theme: DEFAULT_THEME,
  motion: false,
  hydrated: false,
}

export const useAppearanceStore = create<AppearanceStore>((set, get) => ({
  ...INITIAL_APPEARANCE_STATE,

  hydrate: () => {
    const deviceTheme = readStoredTheme()
    const motion = readStoredMotion()
    const { accountTheme } = get()
    const theme = accountTheme ?? deviceTheme
    applyThemeToDocument(theme)
    applyMotionToDocument(motion)
    set({ deviceTheme, motion, theme, hydrated: true })
  },

  setTheme: (key) => {
    if (!isThemeKey(key)) return
    applyThemeToDocument(key)
    const { accountTheme } = get()
    if (accountTheme !== null) {
      set({ accountTheme: key, theme: key })
      try {
        const pending = accountThemeSync?.(key)
        if (pending && typeof pending.catch === 'function') pending.catch(() => undefined)
      } catch {
        // The Phase 08 sync reports its own failures; the local state stands.
      }
      return
    }
    persistTheme(key)
    set({ deviceTheme: key, theme: key })
  },

  setAccountTheme: (key) => {
    const accountTheme = key && isThemeKey(key) ? key : null
    const { deviceTheme } = get()
    const theme = accountTheme ?? deviceTheme
    applyThemeToDocument(theme)
    set({ accountTheme, theme })
  },

  setMotion: (on) => {
    persistMotion(on)
    applyMotionToDocument(on)
    set({ motion: on })
  },

  cycleTheme: (delta = 1) => {
    get().setTheme(nextTheme(get().theme, delta))
  },
}))
