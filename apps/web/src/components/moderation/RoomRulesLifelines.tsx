'use client'

import { useCallback, useEffect, useMemo } from 'react'
import {
  LIFELINES_MAX,
  MODERATION_CATEGORIES,
  MODERATION_RULE_LABELS,
  MODERATION_RULE_SUMMARIES,
} from '@getconnected/contracts'
import { fetchModerationState } from '@/lib/moderation-api'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { remainingFromDeadline, useModerationStore } from '@/stores/moderation'

/**
 * "Room rules" lifelines (Phase 13, UI13).
 *
 * Lists the six moderated categories and the caller's CURRENT lifelines as
 * the server reports them, drawn as hearts plus a written count (never colour
 * alone). The same component is used by the live room's rules section and can
 * be dropped into the Phase 14 rules drawer; it never invents a count.
 */
export function RoomRulesLifelines() {
  const fixture = useMemo(() => readVisualQaFixture()?.penalty ?? null, [])
  const state = useModerationStore((store) => store.state)
  const deadlineMs = useModerationStore((store) => store.deadlineMs)
  const unavailable = useModerationStore((store) => store.unavailable)

  const refresh = useCallback(async () => {
    try {
      const fresh = await fetchModerationState()
      useModerationStore.getState().applyState(fresh)
    } catch {
      useModerationStore.getState().markUnavailable()
    }
  }, [])

  useEffect(() => {
    if (fixture) return
    void refresh()
  }, [fixture, refresh])

  const lifelines = fixture
    ? Math.max(0, Math.min(LIFELINES_MAX, fixture.lifelinesRemaining ?? 0))
    : state
      ? state.penalty
        ? remainingFromDeadline(deadlineMs, Date.now(), state.penalty.penaltySeconds) > 0
          ? 0
          : state.lifelinesRemaining
        : state.lifelinesRemaining
      : null

  return (
    <section className="room-rules" aria-labelledby="room-rules-title">
      <h3 id="room-rules-title">Room rules</h3>
      <div className="room-rules-lifelines">
        {lifelines === null ? (
          <span className="room-rules-lifelines__text">
            {unavailable
              ? 'Lifelines are unavailable right now. Chat stays paused until the service answers.'
              : 'Checking your lifelines\u2026'}
          </span>
        ) : (
          <>
            <span className="room-rules-lifelines__hearts" aria-hidden="true">
              {Array.from({ length: LIFELINES_MAX }, (_, index) => (
                <svg
                  key={index}
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill={index < lifelines ? 'var(--accent)' : 'var(--line)'}
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path d="M12 22h-2v-2h2v2Zm-2-2H8v-2h2v2Zm4 0h-2v-2h2v2ZM8 18H6v-2h2v2Zm6 0h-2v-2h2v2Zm4 0h-2v-2h2v2ZM6 16H4v-2h2v2Zm8 0h-2v-2h2v2Zm6 0h-2v-2h2v2ZM4 14H2V8h2v6Zm10 0h-2v-2h2v2ZM20 14h-2V8h2v6ZM15 10h-2V8h2v2ZM6 8H4V6h2v2Zm2-2H6V4h2v2Zm4 0H8V4h4v2Zm4 0h-2V4h2v2Zm2 2h-2V6h2v2Z" />
                </svg>
              ))}
            </span>
            <span className="room-rules-lifelines__text">
              {lifelines} of {LIFELINES_MAX} lifelines remaining
            </span>
          </>
        )}
        <p className="room-rules-lifelines__note mut">
          Every confirmed violation blocks that message and uses one lifeline. The fifth violation
          pauses chat for 10 minutes.
        </p>
      </div>
      <ul className="room-rules__list">
        {MODERATION_CATEGORIES.map((category) => (
          <li key={category}>
            <b>{MODERATION_RULE_LABELS[category]}</b>
            <span className="mut"> {MODERATION_RULE_SUMMARIES[category]}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
