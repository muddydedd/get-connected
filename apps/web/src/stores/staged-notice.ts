import { create } from 'zustand'
import type { StagedKey } from '@/lib/public-links'

/**
 * The "not open yet" notice for a staged destination (Phase 08).
 *
 * Staged links live inside popovers, drawers and menus that close as soon as
 * one of their items is chosen. Holding the notice in a store and rendering it
 * from a host mounted in the root layout keeps the dialog open even though the
 * trigger's parent has unmounted; the dialog itself is still the same native
 * `<dialog>` with the same title, body and Close button.
 */
export interface StagedNoticeState {
  key: StagedKey | null
  open: (key: StagedKey) => void
  close: () => void
}

export const useStagedNoticeStore = create<StagedNoticeState>((set) => ({
  key: null,
  open: (key) => set({ key }),
  close: () => set({ key: null }),
}))

/** Imperative entry point used by StagedLink's button. */
export function openStagedNotice(key: StagedKey): void {
  useStagedNoticeStore.getState().open(key)
}
