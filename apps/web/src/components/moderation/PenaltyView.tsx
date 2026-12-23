'use client'

import Link from 'next/link'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react'
import {
  APPEAL_MESSAGE_MAX_LENGTH,
  APPEAL_MESSAGE_MIN_LENGTH,
  LIFELINES_MAX,
  PENALTY_SECONDS,
  formatCountdown,
  type ModerationState,
} from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { MemberShell } from '@/components/shell/MemberShell'
import { prefetchFor } from '@/lib/navigation'
import { fetchModerationState, submitModerationAppeal } from '@/lib/moderation-api'
import { readVisualQaFixture, type PenaltyQaFixture } from '@/lib/qa-fixture'
import { emitModerationSync } from '@/stores/connection'
import { remainingFromDeadline, useModerationStore } from '@/stores/moderation'
import { useSessionStore } from '@/stores/session'

/**
 * Penalty countdown (Phase 13, UI13 / P13.04; reference 25).
 *
 * `/penalty` is the one screen a restricted caller can use while the server
 * deadline runs. The countdown is derived from the server's `expiresAt` /
 * `remainingSeconds` (never a client-side timer that can grant access): the
 * page re-syncs on mount, on every socket (re)connect and when the clock hits
 * zero, and only the server's answer moves the caller back to "clear".
 *
 * Nothing on this page can dismiss or shorten the sanction. "Review room
 * rules" opens the guidelines, "Request a review" files an appeal record for
 * the owner, and the header keeps safety, guidelines and log out reachable.
 *
 * The isolated visual-QA fixture (`window.__GC_QA__.penalty`) freezes the
 * reference state at 09:42 for the capture; real visitors always see their
 * server-reported deadline.
 */

interface PenaltyViewState {
  readonly kind: 'loading' | 'penalized' | 'expiring' | 'available' | 'unavailable'
  readonly remainingSeconds: number
  readonly penaltySeconds: number
  readonly ruleLabel: string | null
  readonly lifelinesRemaining: number
  readonly warning: boolean
}

const FIXTURE_RULE_LABEL = 'Abusive language'

function ringStyle(remainingSeconds: number, penaltySeconds: number): CSSProperties {
  const ratio = penaltySeconds > 0 ? remainingSeconds / penaltySeconds : 0
  const percent = Math.max(0, Math.min(100, Math.round(ratio * 1000) / 10))
  return { '--pen-pct': `${percent}%` } as CSSProperties
}

function FrameBar() {
  return (
    <div className="retrobar">
      <span className="mod-bar__title">
        <PixelIcon name="window" size={15} />
        room rules
      </span>
      <span className="mod-bar__chrome" aria-hidden="true">
        <PixelIcon name="minimize" size={14} />
        <PixelIcon name="maximize" size={13} />
        <PixelIcon name="close" size={14} />
      </span>
    </div>
  )
}

function stateToView(
  state: ModerationState | null,
  deadlineMs: number | null,
  nowMs: number,
  unavailable: boolean,
): PenaltyViewState {
  if (!state) {
    return unavailable
      ? {
          kind: 'unavailable',
          remainingSeconds: 0,
          penaltySeconds: PENALTY_SECONDS,
          ruleLabel: null,
          lifelinesRemaining: LIFELINES_MAX,
          warning: false,
        }
      : {
          kind: 'loading',
          remainingSeconds: 0,
          penaltySeconds: PENALTY_SECONDS,
          ruleLabel: null,
          lifelinesRemaining: LIFELINES_MAX,
          warning: false,
        }
  }
  if (state.penalty) {
    const cap = state.penalty.penaltySeconds
    const remaining = remainingFromDeadline(deadlineMs, nowMs, cap)
    return {
      kind: remaining > 0 ? 'penalized' : 'expiring',
      remainingSeconds: remaining,
      penaltySeconds: cap,
      ruleLabel: state.penalty.ruleLabel,
      lifelinesRemaining: 0,
      warning:
        state.penalty.ruleCode === 'harassment' || state.penalty.ruleCode === 'abusive_language',
    }
  }
  return {
    kind: 'available',
    remainingSeconds: 0,
    penaltySeconds: PENALTY_SECONDS,
    ruleLabel: null,
    lifelinesRemaining: state.lifelinesRemaining,
    warning: state.finalWarning,
  }
}

function fixtureToView(fixture: PenaltyQaFixture): PenaltyViewState {
  const penaltySeconds = fixture.penaltySeconds ?? PENALTY_SECONDS
  const remainingSeconds = Math.max(0, Math.min(penaltySeconds, fixture.remainingSeconds ?? 582))
  const lifelinesRemaining = fixture.lifelinesRemaining ?? 0
  return {
    kind: 'penalized',
    remainingSeconds,
    penaltySeconds,
    ruleLabel: fixture.ruleLabel ?? FIXTURE_RULE_LABEL,
    lifelinesRemaining,
    warning: false,
  }
}

export function PenaltyView() {
  const qa = useMemo(() => readVisualQaFixture(), [])
  const fixture = qa?.penalty ?? null
  const storeState = useModerationStore((state) => state.state)
  const deadlineMs = useModerationStore((state) => state.deadlineMs)
  const unavailable = useModerationStore((state) => state.unavailable)
  const sessionStatus = useSessionStore((state) => state.status)
  const hydrate = useSessionStore((state) => state.hydrate)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [appealOpen, setAppealOpen] = useState(false)
  const [appealMessage, setAppealMessage] = useState('')
  const [appealError, setAppealError] = useState<string | null>(null)
  const [appealBusy, setAppealBusy] = useState(false)
  const [appealRef, setAppealRef] = useState<string | null>(null)
  const lastExpirySync = useRef<number | null>(null)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  const refreshFromHttp = useCallback(async () => {
    try {
      const fresh = await fetchModerationState()
      if (!useModerationStore.getState().applyState(fresh)) {
        useModerationStore.getState().markUnavailable()
      }
    } catch {
      useModerationStore.getState().markUnavailable()
    }
  }, [])

  // First load and every return to the tab: ask the HTTP route, which also
  // carries the short-lived browser cookie for guests and anonymous callers.
  useEffect(() => {
    if (fixture) return
    if (sessionStatus === 'idle' || sessionStatus === 'loading') return
    void refreshFromHttp()
  }, [fixture, sessionStatus, refreshFromHttp])

  useEffect(() => {
    if (fixture) return
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshFromHttp()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [fixture, refreshFromHttp])

  // The socket also pushes the caller's state on connect; syncing whenever the
  // view is showing a penalty keeps other tabs' decisions visible immediately.
  useEffect(() => {
    if (fixture) return
    if (sessionStatus === 'idle' || sessionStatus === 'loading') return
    void emitModerationSync()
  }, [fixture, sessionStatus])

  const realView = stateToView(storeState, deadlineMs, nowMs, unavailable)
  const view = fixture ? fixtureToView(fixture) : realView
  const blockedFor = view.kind === 'penalized' && view.ruleLabel ? view.ruleLabel : null
  const ticking = !fixture && (view.kind === 'penalized' || view.kind === 'expiring')

  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNowMs(Date.now()), 250)
    return () => clearInterval(timer)
  }, [ticking])

  // When the countdown reaches zero the server decides: re-sync until its
  // answer is no longer "penalized" (guards against small clock differences).
  useEffect(() => {
    if (fixture || view.kind !== 'expiring') return
    const key = deadlineMs ?? 0
    if (lastExpirySync.current === key) return
    lastExpirySync.current = key
    void emitModerationSync().then((result) => {
      if (!result.ok) void refreshFromHttp()
    })
  }, [fixture, view.kind, deadlineMs, refreshFromHttp])

  async function handleAppealSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (appealBusy) return
    const trimmed = appealMessage.trim()
    if (trimmed.length < APPEAL_MESSAGE_MIN_LENGTH) {
      setAppealError(
        `Tell the owner what happened in at least ${APPEAL_MESSAGE_MIN_LENGTH} characters.`,
      )
      return
    }
    setAppealBusy(true)
    setAppealError(null)
    try {
      const response = await submitModerationAppeal(trimmed)
      setAppealRef(response.appeal.publicRef)
      setAppealOpen(false)
      setAppealMessage('')
    } catch (error) {
      setAppealError(
        error instanceof Error && error.message
          ? error.message
          : 'The review request could not be sent. Try again shortly.',
      )
    } finally {
      setAppealBusy(false)
    }
  }

  const penaltySeconds = view.penaltySeconds
  const remaining = view.remainingSeconds

  return (
    <MemberShell width={840} active={null} wrapClassName="shell-wrap--penalty">
      <div className="penalty-stage">
        <div className="frame penalty-frame" data-penalty-state={view.kind}>
          <FrameBar />
          {view.kind === 'loading' ? (
            <div className="mod-body">
              <p role="status" className="mut">
                {'Checking your restriction\u2026'}
              </p>
            </div>
          ) : view.kind === 'penalized' || view.kind === 'expiring' ? (
            <div className="mod-body">
              <div className="mod-body__head">
                <h2>Chat paused</h2>
                <p>
                  You&rsquo;ve used all four lifelines and broken a chat rule again. You can join
                  another room when the timer ends.
                </p>
                {blockedFor ? (
                  <p className="sr-only">Blocked for {blockedFor.toLowerCase()}.</p>
                ) : null}
              </div>
              <div
                className="penalty-ring"
                style={ringStyle(remaining, penaltySeconds)}
                role="timer"
                aria-label={`${formatCountdown(remaining)} minutes remaining`}
              >
                <h1>{formatCountdown(remaining)}</h1>
              </div>
              <div className="mod-link-row">
                <small>Minutes remaining</small>
              </div>
              <Link
                className="btn wide main"
                href="/guidelines"
                prefetch={prefetchFor('/guidelines')}
              >
                Review room rules
              </Link>
              {appealRef ? (
                <p role="status" className="penalty-status">
                  Review requested. Reference {appealRef}.
                </p>
              ) : null}
              {appealOpen ? (
                <form className="penalty-appeal-form" onSubmit={handleAppealSubmit} noValidate>
                  <label htmlFor="penalty-appeal-message">Tell the owner what happened</label>
                  <textarea
                    id="penalty-appeal-message"
                    className="input penalty-appeal-input"
                    value={appealMessage}
                    onChange={(event) => setAppealMessage(event.target.value)}
                    minLength={APPEAL_MESSAGE_MIN_LENGTH}
                    maxLength={APPEAL_MESSAGE_MAX_LENGTH}
                    rows={4}
                    required
                    aria-describedby={appealError ? 'penalty-appeal-error' : undefined}
                    aria-invalid={appealError ? true : undefined}
                  />
                  {appealError ? (
                    <p id="penalty-appeal-error" role="alert" className="penalty-appeal-error">
                      {appealError}
                    </p>
                  ) : null}
                  <div className="penalty-appeal-actions">
                    <button type="submit" className="btn main sm" disabled={appealBusy}>
                      {appealBusy ? 'Sending\u2026' : 'Send review request'}
                    </button>
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => {
                        setAppealOpen(false)
                        setAppealError(null)
                      }}
                      disabled={appealBusy}
                    >
                      Cancel
                    </button>
                  </div>
                  <p className="penalty-appeal-note">
                    The pause stays active while the owner reviews your request.
                  </p>
                </form>
              ) : (
                <div className="mod-link-row">
                  <button
                    type="button"
                    className="mod-link penalty-appeal"
                    onClick={() => {
                      setAppealOpen(true)
                      setAppealError(null)
                    }}
                  >
                    Request a review
                  </button>
                </div>
              )}
            </div>
          ) : view.kind === 'available' ? (
            <div className="mod-body">
              <div className="mod-body__head">
                <h2>
                  {view.lifelinesRemaining === LIFELINES_MAX
                    ? 'No pause running.'
                    : 'You can chat again.'}
                </h2>
                <p>
                  {view.lifelinesRemaining === LIFELINES_MAX
                    ? 'You have all four lifelines. Join a room whenever you are ready.'
                    : `You have ${view.lifelinesRemaining} of ${LIFELINES_MAX} lifelines remaining. A new confirmed violation uses one lifeline.`}
                </p>
              </div>
              <div className="mod-lives-text">
                <b>
                  {view.lifelinesRemaining}{' '}
                  {view.lifelinesRemaining === 1 ? 'lifeline' : 'lifelines'} remaining
                </b>
              </div>
              <Link className="btn wide main" href="/rooms" prefetch={prefetchFor('/rooms')}>
                Find a room
              </Link>
              <div className="mod-link-row">
                <Link className="mod-link" href="/guidelines" prefetch={prefetchFor('/guidelines')}>
                  Review room rules
                </Link>
              </div>
            </div>
          ) : (
            <div className="mod-body">
              <div className="mod-body__head">
                <h2>Chat stays paused.</h2>
                <p>
                  We couldn&rsquo;t check your chat access right now. Nothing is granted until the
                  service answers.
                </p>
              </div>
              <button
                type="button"
                className="btn wide main"
                onClick={() => {
                  void refreshFromHttp()
                  void emitModerationSync()
                }}
              >
                Try again
              </button>
              <div className="mod-link-row">
                <Link className="mod-link" href="/safety" prefetch={prefetchFor('/safety')}>
                  Safety centre
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </MemberShell>
  )
}
