'use client'

import { create } from 'zustand'
import type { SelfProfile, SelfSettings } from '@getconnected/contracts'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { fetchSelfProfile, updateAppearanceRequest } from '@/lib/profile-api'
import { registerAccountThemeSync, useAppearanceStore } from '@/stores/appearance'

/**
 * Signed-in member profile store (Phase 08).
 *
 * Holds the member's own profile exactly as `GET /api/profile` returned it
 * (never tokens or secrets) so the rail avatar, settings shells and the
 * dashboard agree on the same data. Loading the profile also applies the
 * account theme to the document; changing the theme while signed in PATCHes
 * `/api/settings/appearance` through the Phase 04 account-sync hook, so the
 * choice follows the member to every device that signs in.
 *
 * Visual-QA fixture: when `window.__GC_QA__.member.profile` is present the
 * store uses it and makes no network request at all.
 */

export type ProfileStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface ProfileStore {
  self: SelfProfile | null
  status: ProfileStatus
  error: string | null
  /** Loads the own profile once (deduplicated). `force` re-reads from the server. */
  load: (force?: boolean) => Promise<void>
  /** Replaces the stored profile (after an edit or avatar change). */
  applyProfile: (profile: SelfProfile) => void
  /** Replaces only the settings block (after an appearance/privacy patch). */
  applySettings: (settings: SelfSettings) => void
  /** Clears everything on sign-out and restores the device theme. */
  clear: () => void
}

let inflight: Promise<void> | null = null

function applyProfileAppearance(profile: SelfProfile): void {
  useAppearanceStore.getState().setAccountTheme(profile.settings.theme)
}

/** Only one sync function is registered for the lifetime of the tab. */
let syncRegistered = false
function registerSync(): void {
  if (syncRegistered || typeof window === 'undefined') return
  syncRegistered = true
  registerAccountThemeSync(async (theme) => {
    try {
      const { settings } = await updateAppearanceRequest({ theme })
      useProfileStore.getState().applySettings(settings)
    } catch {
      // The optimistic theme stays on this device; the next load re-syncs
      // with whatever the server stored, so nothing is silently overwritten.
    }
  })
}

export const useProfileStore = create<ProfileStore>((set, get) => ({
  self: null,
  status: 'idle',
  error: null,

  load: async (force = false) => {
    registerSync()
    const current = get()
    if (!force && current.status === 'ready' && current.self) return
    if (!force && inflight) return inflight

    const qa = readVisualQaFixture()
    if (qa) {
      // Fixture mode: never touch the network.
      const profile = qa.member?.profile
      if (profile) {
        applyProfileAppearance(profile)
        set({ self: profile, status: 'ready', error: null })
      } else {
        set({ self: null, status: 'error', error: 'No member fixture.' })
      }
      return
    }

    set({ status: 'loading', error: current.self ? current.error : null })
    inflight = (async () => {
      try {
        const { profile } = await fetchSelfProfile()
        applyProfileAppearance(profile)
        set({ self: profile, status: 'ready', error: null })
      } catch (caught) {
        const message =
          caught instanceof Error && caught.message
            ? caught.message
            : 'We could not load your profile.'
        set({ status: 'error', error: message })
      } finally {
        inflight = null
      }
    })()
    return inflight
  },

  applyProfile: (profile) => {
    applyProfileAppearance(profile)
    set({ self: profile, status: 'ready', error: null })
  },

  applySettings: (settings) => {
    const self = get().self
    if (!self) return
    set({ self: { ...self, settings } })
  },

  clear: () => {
    inflight = null
    useAppearanceStore.getState().setAccountTheme(null)
    set({ self: null, status: 'idle', error: null })
  },
}))

/** Account-stored profile collection and effects (Phase 08 UI08). */
export interface ProfileEffectSettings {
  profileCollection: SelfSettings['profileCollection']
  effectsEnabled: boolean
  reduceMotion: boolean
}

export function selectEffectSettings(state: ProfileStore): ProfileEffectSettings | null {
  const settings = state.self?.settings
  if (!settings) return null
  return {
    profileCollection: settings.profileCollection,
    effectsEnabled: settings.effectsEnabled,
    reduceMotion: settings.reduceMotion,
  }
}
