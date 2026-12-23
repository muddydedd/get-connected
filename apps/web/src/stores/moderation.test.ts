import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MODERATION_RULES_VERSION,
  type ModerationState,
  type ModerationWarning,
} from '@getconnected/contracts'
import { remainingFromDeadline, useModerationStore } from './moderation'

/**
 * Moderation store (Phase 13, P13.03 / P13.04).
 *
 * The store is a mirror of what the server sent this tab: it can show a
 * warning or a countdown, but nothing here can grant lifelines, shorten a
 * deadline or clear a sanction.
 */

const PENALTY_REF = '00000000-0000-4000-8000-0000000000f1'
const NOW = 1_767_000_000_000

function warning(overrides: Partial<ModerationWarning> = {}): ModerationWarning {
  return {
    messageId: 'msg-2026-0001',
    ruleCode: 'abusive_language',
    ruleLabel: 'Abusive language',
    category: 'abusive_language',
    lifelinesRemaining: 3,
    finalWarning: false,
    penaltySeconds: 600,
    at: new Date(NOW).toISOString(),
    ...overrides,
  }
}

function clearState(lifelinesRemaining = 4): ModerationState {
  return {
    status: lifelinesRemaining === 4 ? 'clear' : 'warned',
    lifelinesRemaining,
    finalWarning: lifelinesRemaining === 0,
    penalty: null,
    serverTime: new Date(NOW).toISOString(),
    ruleVersion: MODERATION_RULES_VERSION,
  }
}

function penalizedState(remainingSeconds = 582): ModerationState {
  return {
    status: 'penalized',
    lifelinesRemaining: 0,
    finalWarning: true,
    penalty: {
      expiresAt: new Date(NOW + remainingSeconds * 1000).toISOString(),
      remainingSeconds,
      penaltySeconds: 600,
      ruleCode: 'abusive_language',
      ruleLabel: 'Abusive language',
      penaltyRef: PENALTY_REF,
    },
    serverTime: new Date(NOW).toISOString(),
    ruleVersion: MODERATION_RULES_VERSION,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  useModerationStore.getState().reset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('moderation store (Phase 13)', () => {
  it('derives the shared deadline from the server payload and clears it when the penalty ends', () => {
    const store = useModerationStore.getState()
    expect(store.applyState(penalizedState(582))).toBe(true)
    expect(useModerationStore.getState().state).toMatchObject({
      status: 'penalized',
      lifelinesRemaining: 0,
      penalty: { penaltyRef: PENALTY_REF },
    })
    expect(useModerationStore.getState().deadlineMs).toBe(NOW + 582_000)

    // A later broadcast from the same server deadline (e.g. 09:41) keeps one
    // consistent deadline: every tab counts down to the same instant.
    vi.setSystemTime(NOW + 1000)
    expect(useModerationStore.getState().applyState(penalizedState(581))).toBe(true)
    expect(useModerationStore.getState().deadlineMs).toBe(NOW + 582_000)

    // The server's "clear" answer is the only thing that removes the deadline.
    expect(useModerationStore.getState().applyState(clearState(4))).toBe(true)
    const cleared = useModerationStore.getState()
    expect(cleared.deadlineMs).toBeNull()
    expect(cleared.state).toMatchObject({ status: 'clear', penalty: null, lifelinesRemaining: 4 })
  })

  it('shows private warnings, hides them locally on dismiss, and re-asserts server state', () => {
    const store = useModerationStore.getState()
    expect(store.applyWarning(warning({ lifelinesRemaining: 3 }))).toBe(true)
    expect(useModerationStore.getState().warning?.lifelinesRemaining).toBe(3)

    // Dismissing only hides the modal in this tab; the server state is untouched.
    store.dismissWarning()
    expect(useModerationStore.getState().warning).toBeNull()
    expect(useModerationStore.getState().state).toBeNull()

    // The server sends `moderation:warning` immediately followed by a
    // `warned` state for the same blocked message: that state must NOT close
    // the modal the warning just opened.
    store.applyWarning(warning({ lifelinesRemaining: 3 }))
    expect(store.applyState(clearState(3))).toBe(true)
    expect(useModerationStore.getState().warning).toMatchObject({ lifelinesRemaining: 3 })
    expect(useModerationStore.getState().state?.status).toBe('warned')

    // A penalty state also leaves an open warning alone.
    store.applyWarning(warning({ lifelinesRemaining: 0, finalWarning: true }))
    expect(store.applyState(penalizedState(600))).toBe(true)
    expect(useModerationStore.getState().warning).toMatchObject({
      lifelinesRemaining: 0,
      finalWarning: true,
    })

    // Only the fresh-cycle "clear" state (penalty over, four lifelines back)
    // retires a warning left open from the finished cycle.
    expect(store.applyState(clearState(4))).toBe(true)
    expect(useModerationStore.getState().warning).toBeNull()
  })

  it('rejects malformed state and warning payloads without touching what is shown', () => {
    const store = useModerationStore.getState()
    expect(store.applyState(penalizedState(582))).toBe(true)
    const before = useModerationStore.getState()

    expect(store.applyState(null)).toBe(false)
    expect(store.applyState({ status: 'penalized' })).toBe(false)
    // A penalty that claims more than the 600-second maximum is not trusted.
    expect(
      store.applyState({
        ...penalizedState(582),
        penalty: { ...penalizedState(582).penalty, remainingSeconds: 601 },
      }),
    ).toBe(false)
    // A penalty with remainingSeconds above 0 but no server deadline is rejected.
    const broken = penalizedState(582)
    expect(
      store.applyState({
        ...broken,
        penalty: { ...(broken.penalty ?? {}), expiresAt: undefined },
      }),
    ).toBe(false)
    expect(useModerationStore.getState().state).toEqual(before.state)
    expect(useModerationStore.getState().deadlineMs).toEqual(before.deadlineMs)

    expect(store.applyWarning({ messageId: 'msg-2026-0001' })).toBe(false)
    expect(store.applyWarning({ ...warning(), lifelinesRemaining: 5 })).toBe(false)
    expect(useModerationStore.getState().warning).toBeNull()
  })

  it('tracks service unavailability separately from the last known state and marks it cleared on success', () => {
    const store = useModerationStore.getState()
    expect(store.applyState(penalizedState(300))).toBe(true)
    store.markUnavailable()
    expect(useModerationStore.getState().unavailable).toBe(true)
    // The last known penalty stays visible: nothing is granted while offline.
    expect(useModerationStore.getState().state?.status).toBe('penalized')
    expect(store.applyState(clearState(4))).toBe(true)
    expect(useModerationStore.getState().unavailable).toBe(false)
  })

  it('reset clears state, deadline, warning and availability (socket stop / principal change)', () => {
    const store = useModerationStore.getState()
    store.applyState(penalizedState(200))
    store.applyWarning(warning())
    store.markUnavailable()
    store.reset()
    expect(useModerationStore.getState()).toMatchObject({
      state: null,
      deadlineMs: null,
      warning: null,
      unavailable: false,
    })
  })

  it('remainingFromDeadline rounds up, clamps to the penalty length and floors at zero', () => {
    expect(remainingFromDeadline(null, NOW, 600)).toBe(0)
    expect(remainingFromDeadline(NOW + 582_000, NOW, 600)).toBe(582)
    // 581.1 s left is shown as 582: the countdown never reaches 00:00 early.
    expect(remainingFromDeadline(NOW + 581_100, NOW, 600)).toBe(582)
    expect(remainingFromDeadline(NOW - 50, NOW, 600)).toBe(0)
    expect(remainingFromDeadline(NOW + 7_200_000, NOW, 600)).toBe(600)
  })
})
