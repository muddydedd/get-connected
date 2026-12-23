'use client'

import { create } from 'zustand'

/**
 * Guest signup-prompt gate (Phase 07, UI07/P07.05).
 *
 * Any restricted feature (friends, games, profile effects, saved chats ...)
 * calls `requireAccount()`; for a guest this opens the single "Stay in touch"
 * dialog (reference 49) and nothing else happens. The dialog is mounted once
 * in the root layout so every surface opens the same accessible instance.
 */
export interface GateState {
  open: boolean
  /** Short label of the restricted feature that opened the prompt (context only). */
  feature: string | null
  openGate: (feature?: string) => void
  closeGate: () => void
}

export const useGateStore = create<GateState>((set) => ({
  open: false,
  feature: null,
  openGate: (feature) => set({ open: true, feature: feature ?? null }),
  closeGate: () => set({ open: false }),
}))
