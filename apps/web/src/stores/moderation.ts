'use client'

import { create } from 'zustand'
import {
  moderationStateSchema,
  moderationWarningSchema,
  type ModerationState,
  type ModerationWarning,
} from '@getconnected/contracts'

/**
 * Moderation store (Phase 13, P13.03/P13.04; references 25 and 48).
 *
 * Mirrors only what the server sent this tab: the caller's lifelines, the
 * current penalty deadline and the latest private warning. Nothing here can
 * grant, shorten or remove a sanction:
 *
 *   - `deadlineMs` is derived from the server payload at receipt
 *     (`Date.now() + remainingSeconds * 1000`), so every tab counts down to the
 *     same server deadline even if one tab's state event arrives late;
 *   - `dismissWarning()` only hides the local modal. The lifeline deduction or
 *     penalty stays on the server and the next `moderation:state` re-asserts it;
 *     server states never close the modal except a fresh-cycle `clear` one
 *     (the server emits `moderation:warning` + a `warned` state together);
 *   - `reset()` runs when the socket is stopped or replaced; the fresh socket
 *     receives the authoritative state again on connect.
 */

export interface ModerationStore {
  /** Last server-reported state for the caller; null until one arrives. */
  state: ModerationState | null
  /** Client-clock instant of the current penalty deadline; null when clear. */
  deadlineMs: number | null
  /** Latest private warning for the caller's own blocked message. */
  warning: ModerationWarning | null
  /** True when the last sync could not reach the moderation service. */
  unavailable: boolean
  /** Applies a validated `moderation:state` event or sync acknowledgement. */
  applyState: (payload: unknown) => boolean
  /** Applies a validated `moderation:warning` event; returns false if malformed. */
  applyWarning: (payload: unknown) => boolean
  /** Hides the warning modal locally; the server sanction is untouched. */
  dismissWarning: () => void
  /** Records that the service could not be reached; keeps the last known state. */
  markUnavailable: () => void
  /** Clears everything (socket stop / principal change). */
  reset: () => void
}

export function remainingFromDeadline(
  deadlineMs: number | null,
  nowMs: number,
  capSeconds: number,
): number {
  if (deadlineMs === null) return 0
  const raw = Math.ceil((deadlineMs - nowMs) / 1000)
  return Math.max(0, Math.min(capSeconds, raw))
}

export const useModerationStore = create<ModerationStore>((set) => ({
  state: null,
  deadlineMs: null,
  warning: null,
  unavailable: false,

  applyState: (payload) => {
    const parsed = moderationStateSchema.safeParse(payload)
    if (!parsed.success) return false
    const state = parsed.data
    set({
      state,
      deadlineMs:
        state.penalty !== null ? Date.now() + state.penalty.remainingSeconds * 1000 : null,
      unavailable: false,
      // Only a fresh-cycle "clear" state (no active penalty, all lifelines
      // restored) retires a stale warning left open from a finished cycle.
      // A "warned" state is sent right after every warning event, so it must
      // never close the modal that event just opened.
      ...(state.status === 'clear' ? { warning: null } : {}),
    })
    return true
  },

  applyWarning: (payload) => {
    const parsed = moderationWarningSchema.safeParse(payload)
    if (!parsed.success) return false
    set({ warning: parsed.data })
    return true
  },

  dismissWarning: () => set({ warning: null }),

  markUnavailable: () => set({ unavailable: true }),

  reset: () => set({ state: null, deadlineMs: null, warning: null, unavailable: false }),
}))
