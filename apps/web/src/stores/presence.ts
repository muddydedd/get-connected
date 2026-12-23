'use client'

import { create } from 'zustand'

/**
 * Public online count (Phase 05, P05.04).
 *
 * `online` is `null` until a real count is known: Phase 11's presence channel
 * will call `setOnline(count)` with the server-reported number and
 * `setOnline(null)` when the channel drops. While it is `null` the footer
 * shows a truthful "coming soon" label instead of a number. No invented
 * counts are ever rendered.
 */
export interface PresenceState {
  online: number | null
  setOnline: (count: number | null) => void
}

export const usePresenceStore = create<PresenceState>((set) => ({
  online: null,
  setOnline: (count) =>
    set({
      online:
        typeof count === 'number' && Number.isFinite(count) && count >= 0
          ? Math.floor(count)
          : null,
    }),
}))
