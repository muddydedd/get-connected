'use client'

import { create } from 'zustand'
import {
  matchFoundEventSchema,
  matchmakingSnapshotSchema,
  type MatchmakingSnapshot,
  type RoomType,
  type SocketErrorCode,
} from '@getconnected/contracts'
import { playSound } from '@/lib/room-sound'
import {
  emitQueueCancel,
  emitQueueJoin,
  emitRoomSnapshot,
  onMatchFound,
  useConnectionStore,
  type MatchmakingAckResult,
} from '@/stores/connection'

/**
 * Matchmaking store (Phase 12, P12.02-P12.05; references 07 and 08).
 *
 * Mirrors only what the server reports over the socket: the caller's own
 * state machine (idle -> queued -> reserved -> in_room -> idle), returned by
 * `queue:join`, `queue:cancel`, `room:snapshot` or pushed by `match:found`.
 * Nothing is derived from local guesses:
 *
 *  - `join(roomType)` sends `queue:join`; the queued snapshot comes back in
 *    the acknowledgement. Refusals (already queued, in a room, ineligible)
 *    surface as `error` and trigger a fresh `room:snapshot` so the screen
 *    shows the real state instead of the one the user expected.
 *  - `cancel()` sends `queue:cancel`; on success the returned idle snapshot
 *    immediately dismisses the search.
 *  - `sync()` sends `room:snapshot` (the recovery path after a reconnect or a
 *    reload, and the cross-tab check for another tab's cancel).
 *  - `match:found` relays the server's room view into `in_room`.
 *
 * `syncAt` is the browser clock at the moment a snapshot arrived, so elapsed
 * time is measured on the server clock: `serverTime - joinedAt` at receipt,
 * plus the monotonic time since then.
 */

export type MatchmakingPending = 'join' | 'cancel' | 'sync' | null
export type MatchmakingErrorCode = SocketErrorCode | 'UNAVAILABLE'

export interface MatchmakingState {
  /** Last state confirmed by the server; null before the first reply. */
  snapshot: MatchmakingSnapshot | null
  /** Browser clock (ms) when `snapshot` was received. */
  syncAt: number
  /** Room type requested by an in-flight join (shown while the ack is pending). */
  pendingRoomType: RoomType | null
  pending: MatchmakingPending
  /** Last refusal code; cleared by the next action. */
  error: MatchmakingErrorCode | null
  /** Asks the server for the caller's real state (`room:snapshot`). */
  sync: () => Promise<boolean>
  /** Joins the Duo or Squad queue; true when the server queued this principal. */
  join: (roomType: RoomType) => Promise<boolean>
  /** Cancels the search / leaves the room; true when the server went idle. */
  cancel: () => Promise<boolean>
  /** Applies a `match:found` event; malformed payloads are ignored. */
  applyMatchFound: (payload: unknown) => boolean
  /** Drops every value (revocation, sign-out); the next page syncs again. */
  reset: () => void
}

function idleSnapshot(): MatchmakingSnapshot {
  return {
    state: 'idle',
    queue: null,
    reservation: null,
    room: null,
    self: null,
    serverTime: Date.now(),
  }
}

const INITIAL = {
  snapshot: null as MatchmakingSnapshot | null,
  syncAt: 0,
  pendingRoomType: null as RoomType | null,
  pending: null as MatchmakingPending,
  error: null as MatchmakingErrorCode | null,
}

export const useMatchmakingStore = create<MatchmakingState>((set, get) => ({
  ...INITIAL,

  sync: async () => {
    if (get().pending === 'join' || get().pending === 'cancel') return false
    set({ pending: 'sync' })
    const result = await emitRoomSnapshot()
    if (get().pending !== 'sync') return result.ok
    if (result.ok) {
      set({ snapshot: result.snapshot, syncAt: Date.now(), pending: null, error: null })
      return true
    }
    set({ pending: null, error: result.code })
    return false
  },

  join: async (roomType) => {
    const current = get().pending
    if (current === 'join' || current === 'cancel') return false
    set({ pending: 'join', pendingRoomType: roomType, error: null })
    const result: MatchmakingAckResult = await emitQueueJoin(roomType)
    if (result.ok) {
      set({
        snapshot: result.snapshot,
        syncAt: Date.now(),
        pending: null,
        pendingRoomType: null,
        error: null,
      })
      return result.snapshot.state === 'queued' || result.snapshot.state === 'reserved'
    }
    set({ pending: null, pendingRoomType: null, error: result.code })
    // A conflict means the server already knows a state for this principal
    // (another tab queued or entered a room): fetch it instead of guessing.
    if (result.code === 'QUEUE_CONFLICT') void get().sync()
    return false
  },

  cancel: async () => {
    const current = get().pending
    if (current === 'join' || current === 'cancel') return false
    set({ pending: 'cancel', error: null })
    const result = await emitQueueCancel()
    if (result.ok) {
      set({
        snapshot: result.snapshot,
        syncAt: Date.now(),
        pending: null,
        pendingRoomType: null,
        error: null,
      })
      return result.snapshot.state === 'idle'
    }
    set({ pending: null, error: result.code })
    void get().sync()
    return false
  },

  applyMatchFound: (payload) => {
    const parsed = matchFoundEventSchema.safeParse(payload)
    if (!parsed.success) return false
    const event = parsed.data
    const snapshot: MatchmakingSnapshot = {
      state: 'in_room',
      queue: null,
      reservation: null,
      room: {
        roomId: event.roomId,
        roomType: event.roomType,
        createdAt: event.matchedAt,
        members: event.members,
      },
      self: event.self,
      serverTime: Date.now(),
    }
    set({ snapshot, syncAt: Date.now(), pending: null, pendingRoomType: null, error: null })
    return true
  },

  reset: () => set({ ...INITIAL }),
}))

/**
 * A malformed snapshot from a rogue/buggy server is treated like an
 * unavailable service rather than rendered. Exposed for tests and views.
 */
export function parseMatchmakingSnapshot(payload: unknown): MatchmakingSnapshot | null {
  const parsed = matchmakingSnapshotSchema.safeParse(payload)
  return parsed.success ? parsed.data : null
}

// `match:found` pushed by the server while a socket is open. The "match
// found" cue is keyed by room id so a re-sent event never plays it twice.
onMatchFound((event) => {
  if (useMatchmakingStore.getState().applyMatchFound(event)) {
    playSound('match', { key: `matched:${event.roomId}` })
  }
})

// A revoked session closes the socket: member-only state is cleared so a
// stale room or queue can never be shown after the revocation.
useConnectionStore.subscribe((state, previous) => {
  if (state.status === 'revoked' && previous.status !== 'revoked') {
    useMatchmakingStore.getState().reset()
  }
})

export { idleSnapshot as idleMatchmakingSnapshot }
