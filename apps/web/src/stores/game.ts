'use client'

import { create } from 'zustand'
import {
  SOCKET_ERROR_MESSAGES,
  gameViewSchema,
  type GameActionBody,
  type GameCommand,
  type GameTimeControl,
  type GameType,
  type GameView,
  type SocketErrorCode,
} from '@getconnected/contracts'
import { playGameSoundCues } from '@/lib/game-sound'
import { emitGameAction, emitGameCommand, emitGameSync, onGameUpdate } from '@/stores/connection'

/**
 * Shared game store for the room this tab has open (Phase 17, P17.03).
 *
 * The store never decides anything about a game: it mirrors the personalized
 * `GameView` the server sends (pushed as `game:update` and returned in every
 * `game:sync` / `game:command` / `game:action` acknowledgement).
 *
 *  - `sync(roomId)` runs on entering a room and after every reconnect, so a
 *    reload or a dropped socket resumes the invitation, lobby, turn or result;
 *  - `applyView` validates each push with `gameViewSchema`, ignores views for
 *    another room and drops stale versions of the same game, so out-of-order
 *    deliveries never roll the board backwards;
 *  - `command` / `action` send intentions only (never a seat, never a
 *    result). On `GAME_CONFLICT` or `ILLEGAL_ACTION` the store re-syncs to
 *    pick up the authoritative state instead of guessing;
 *  - sound cues are derived from the transition (`lib/game-sound.ts`) and
 *    keyed, so a replayed view after reconnect stays silent.
 */

export type GameErrorCode = SocketErrorCode | 'UNAVAILABLE'

export interface GameActionResult {
  readonly ok: boolean
  readonly code: GameErrorCode | null
}

export interface GameState {
  /** The room this store currently mirrors; null before the first sync. */
  roomId: string | null
  view: GameView | null
  syncing: boolean
  /** Last sync failure (cleared by the next successful sync). */
  error: GameErrorCode | null
  /** Command currently in flight, for busy button states. */
  pending: GameCommand | null
  /** True while an intention (`game:action`) is in flight. */
  actionPending: boolean
  /** Last refusal shown in the panel ("The game changed…"), cleared on success. */
  feedback: string | null
  sync: (roomId: string) => Promise<GameErrorCode | null>
  applyView: (payload: unknown) => boolean
  command: (input: {
    roomId: string
    command: GameCommand
    gameType?: GameType
    /** Chess time control proposed with INVITE or REMATCH; `null` is untimed. */
    timeControl?: GameTimeControl | null
  }) => Promise<GameActionResult>
  action: (input: {
    roomId: string
    gameId: string
    version: number
    action: GameActionBody
  }) => Promise<GameActionResult>
  clearFeedback: () => void
  /** Leaves the current room's game state (navigation / unmount). */
  reset: () => void
}

let actionCounter = 0

function nextActionId(): string {
  actionCounter = (actionCounter + 1) % 1_000_000
  return `web-act-${Date.now().toString(36)}-${actionCounter.toString(36)}`
}

/** Human copy for a refused game request. */
export function gameErrorText(code: GameErrorCode): string {
  if (code === 'UNAVAILABLE') {
    return 'We couldn\u2019t reach the server. Check your connection and try again.'
  }
  return SOCKET_ERROR_MESSAGES[code]
}

const INITIAL = {
  roomId: null as string | null,
  view: null as GameView | null,
  syncing: false,
  error: null as GameErrorCode | null,
  pending: null as GameCommand | null,
  actionPending: false,
  feedback: null as string | null,
}

export const useGameStore = create<GameState>((set, get) => ({
  ...INITIAL,

  sync: async (roomId) => {
    const state = get()
    if (state.roomId !== roomId) {
      set({
        roomId,
        view: null,
        syncing: true,
        error: null,
        pending: null,
        actionPending: false,
        feedback: null,
      })
    } else {
      set({ syncing: true, error: null })
    }
    const result = await emitGameSync(roomId)
    if (get().roomId !== roomId) return null
    if (result.ok) {
      set({ syncing: false, error: null })
      get().applyView(result.data)
      return null
    }
    set({ syncing: false, error: result.code })
    return result.code
  },

  applyView: (payload) => {
    const parsed = gameViewSchema.safeParse(payload)
    if (!parsed.success) return false
    const next = parsed.data
    const state = get()
    if (state.roomId !== next.roomId) return false
    const current = state.view
    if (
      current &&
      current.phase === next.phase &&
      current.gameId === next.gameId &&
      next.phase !== 'idle' &&
      next.version < current.version
    ) {
      return false
    }
    const unchanged =
      current !== null &&
      current.phase === next.phase &&
      current.gameId === next.gameId &&
      current.version === next.version &&
      current.declinedBy?.kind === next.declinedBy?.kind &&
      current.abortReason === next.abortReason &&
      current.outcome?.endedAt === next.outcome?.endedAt &&
      current.invite?.createdAt === next.invite?.createdAt &&
      current.invite?.accepted.length === next.invite?.accepted.length &&
      current.outcome?.settled === next.outcome?.settled
    set({ view: next, syncing: false, error: null })
    if (!unchanged) playGameSoundCues(current, next)
    return true
  },

  command: async (input) => {
    const roomId = input.roomId
    set({ pending: input.command, feedback: null })
    const result = await emitGameCommand({
      roomId,
      command: input.command,
      ...(input.gameType ? { gameType: input.gameType } : {}),
      ...(input.timeControl !== undefined ? { timeControl: input.timeControl } : {}),
    })
    if (get().roomId !== roomId) return { ok: result.ok, code: result.ok ? null : result.code }
    if (result.ok) {
      set({ pending: null, feedback: null })
      get().applyView(result.data)
      return { ok: true, code: null }
    }
    set({ pending: null, feedback: gameErrorText(result.code) })
    // A conflict means someone else moved first (or the invitation expired):
    // fetch the authoritative view instead of guessing.
    if (result.code === 'GAME_CONFLICT' || result.code === 'ROOM_UNAVAILABLE') {
      void get().sync(roomId)
    }
    return { ok: false, code: result.code }
  },

  action: async (input) => {
    const roomId = input.roomId
    set({ actionPending: true, feedback: null })
    const result = await emitGameAction({
      roomId,
      gameId: input.gameId,
      version: input.version,
      actionId: nextActionId(),
      action: input.action,
    })
    if (get().roomId !== roomId) return { ok: result.ok, code: result.ok ? null : result.code }
    if (result.ok) {
      set({ actionPending: false, feedback: null })
      get().applyView(result.data)
      return { ok: true, code: null }
    }
    set({ actionPending: false, feedback: gameErrorText(result.code) })
    // Stale version, replayed id or an impossible turn: refresh from the
    // server so the panel shows the real board and the real legal actions.
    if (result.code !== 'UNAVAILABLE') void get().sync(roomId)
    return { ok: false, code: result.code }
  },

  clearFeedback: () => {
    if (get().feedback !== null) set({ feedback: null })
  },

  reset: () => set({ ...INITIAL }),
}))

// Every `game:update` push lands in the store; views for other rooms are
// ignored inside `applyView`.
onGameUpdate((payload) => {
  useGameStore.getState().applyView(payload)
})
