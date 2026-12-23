'use client'

import { create } from 'zustand'
import type { SessionRole } from '@/lib/public-links'

/**
 * Entry routing slot (Phase 05, P05.01).
 *
 * Non-persistent, credential-free: it only records which kind of visitor is
 * browsing so public calls to action can pick their destination (`/guest` for
 * guests and anonymous visitors, `/rooms` for signed-in members). Phase 07's
 * session layer writes the real role after it checks the server session; on
 * sign-out it resets the slot to `anonymous`. Nothing here is stored on the
 * device.
 */
export interface EntryState {
  role: SessionRole
  setRole: (role: SessionRole) => void
}

export const useEntryStore = create<EntryState>((set) => ({
  role: 'anonymous',
  setRole: (role) => set({ role }),
}))
