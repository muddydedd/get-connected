'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  FEEDBACK_BODY_MAX_LENGTH,
  FEEDBACK_CATEGORY_OPTIONS,
  FEEDBACK_NICKNAME_MAX_LENGTH,
  FEEDBACK_RATING_MAX,
  FEEDBACK_RATING_MIN,
  FEEDBACK_SAVED_NOTICE,
  type FeedbackCategory,
  type FeedbackReceipt,
} from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { PublicShell } from '@/components/shell/PublicShell'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { newSubmissionId, submitFeedback } from '@/lib/safety-api'
import { ApiRequestError } from '@/lib/signup-api'

/**
 * Private feedback form (Phase 15, UI15 / P15.04; reference 27).
 *
 * Opened from the landing footer's Feedback link at `/feedback` and reachable
 * directly by anyone - anonymous visitors, guests and members alike. The form
 * is the compact 508px frame: five-star rating (1-5, required), an optional
 * nickname, a category and the feedback text. Submissions go only to the
 * owner review queue: they are never shown to other visitors, never published
 * as testimonials and no account is created for a guest or anonymous sender.
 *
 * States: editing -> sending -> animated confirmation (or an inline error
 * with "Try again"; retries reuse the same submission id so an accepted note
 * is replayed instead of stored twice). Cancel goes back where the visitor
 * came from, or home when the form was opened directly.
 */

const STAR_COLORS = { filled: '#deb474', empty: '#696978' } as const

const DEFAULT_SUBMIT_ERROR =
  'We couldn\u2019t send your feedback just now. Check your connection and try again.'

function messageOf(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return fallback
}

function clampRating(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(FEEDBACK_RATING_MAX, Math.max(0, Math.round(value)))
}

export function FeedbackView() {
  const router = useRouter()
  const nicknameId = useId()
  const categoryId = useId()
  const bodyId = useId()
  const ratingLabelId = useId()
  const errorId = useId()
  const [ready, setReady] = useState(false)
  const [fixture, setFixture] = useState(false)
  const [rating, setRating] = useState(0)
  const [nickname, setNickname] = useState('')
  const [category, setCategory] = useState<FeedbackCategory>('GENERAL_FEEDBACK')
  const [body, setBody] = useState('')
  const [phase, setPhase] = useState<'form' | 'sending' | 'success' | 'error'>('form')
  const [error, setError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<FeedbackReceipt | null>(null)
  const submissionIdRef = useRef<string>(newSubmissionId('feedback'))
  const starRefs = useRef<Array<HTMLButtonElement | null>>([])
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const doneRef = useRef<HTMLDivElement>(null)

  // Visual-QA fixture only: pre-fills the reference values (screen 27) and
  // keeps the form offline. A normal visitor never has this global.
  useEffect(() => {
    const seed = readVisualQaFixture()?.feedback
    if (seed) {
      if (typeof seed.rating === 'number') setRating(clampRating(seed.rating))
      if (typeof seed.nickname === 'string') setNickname(seed.nickname)
      if (seed.category) setCategory(seed.category)
      if (typeof seed.body === 'string') setBody(seed.body)
      setFixture(true)
    }
    setReady(true)
  }, [])

  useEffect(() => {
    if (phase === 'success') doneRef.current?.focus({ preventScroll: true })
  }, [phase])

  function cancel() {
    if (phase === 'sending') return
    if (typeof window !== 'undefined' && window.history.length > 1) router.back()
    else router.push('/')
  }

  function chooseRating(value: number, moveFocus: boolean) {
    const next = clampRating(value)
    if (next < FEEDBACK_RATING_MIN) return
    setRating(next)
    if (error) setError(null)
    if (moveFocus) starRefs.current[next - 1]?.focus()
  }

  function onStarKeyDown(event: KeyboardEvent<HTMLButtonElement>, star: number) {
    let next: number
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        next = star >= FEEDBACK_RATING_MAX ? FEEDBACK_RATING_MIN : star + 1
        break
      case 'ArrowLeft':
      case 'ArrowDown':
        next = star <= FEEDBACK_RATING_MIN ? FEEDBACK_RATING_MAX : star - 1
        break
      case 'Home':
        next = FEEDBACK_RATING_MIN
        break
      case 'End':
        next = FEEDBACK_RATING_MAX
        break
      default:
        return
    }
    event.preventDefault()
    chooseRating(next, true)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (phase === 'sending') return
    if (rating < FEEDBACK_RATING_MIN || rating > FEEDBACK_RATING_MAX) {
      setError('Choose a rating from 1 to 5 stars before sending.')
      starRefs.current[0]?.focus()
      return
    }
    const trimmed = body.trim()
    if (trimmed.length === 0) {
      setError('Write a short note so the team knows what you think.')
      bodyRef.current?.focus()
      return
    }
    if (trimmed.length > FEEDBACK_BODY_MAX_LENGTH) {
      setError(`Keep the feedback under ${FEEDBACK_BODY_MAX_LENGTH} characters.`)
      bodyRef.current?.focus()
      return
    }

    setError(null)
    setPhase('sending')

    const nick = nickname.trim()
    if (fixture) {
      setReceipt({
        publicRef: '00000000-0000-4000-8000-000000000000',
        status: 'NEW',
        rating,
        category,
        createdAt: new Date().toISOString(),
        duplicate: false,
      })
      setPhase('success')
      return
    }

    try {
      const sent = await submitFeedback({
        submissionId: submissionIdRef.current,
        ...(nick.length > 0 ? { nickname: nick } : {}),
        rating,
        category,
        body: trimmed,
      })
      setReceipt(sent)
      setPhase('success')
    } catch (caught) {
      setError(messageOf(caught, DEFAULT_SUBMIT_ERROR))
      setPhase('error')
    }
  }

  const sending = phase === 'sending'
  const categoryLabel =
    FEEDBACK_CATEGORY_OPTIONS.find((option) => option.value === category)?.label ??
    'General Feedback'
  const selectedStar = rating >= FEEDBACK_RATING_MIN ? rating : 1

  return (
    <PublicShell>
      <div className="safety-stage" data-feedback-ready={ready ? 'true' : 'false'}>
        <div className="frame safety-frame feedback-frame">
          <div className="retrobar">
            <span className="dialog__chrome-icon">
              <PixelIcon name="chats" size={15} />
              feedback
            </span>
            <span className="dialog__chrome">
              <PixelIcon name="minimize" size={14} />
              <PixelIcon name="maximize" size={13} />
              <Link href="/" className="dialog__close" aria-label="Close feedback form">
                <PixelIcon name="close" size={14} />
              </Link>
            </span>
          </div>
          <div className="safety-body">
            <div className="u-stack">
              <h2>Your feedback</h2>
              <p>Only the getconnected team will see this.</p>
            </div>

            {phase === 'success' && receipt ? (
              <div className="safety-done" role="status" tabIndex={-1} ref={doneRef}>
                <div className="safety-done__mark" aria-hidden="true">
                  <PixelIcon name="checkboxCheck" size={30} />
                </div>
                <div className="safety-done__head">
                  <h3>Feedback sent</h3>
                  <p>{FEEDBACK_SAVED_NOTICE}</p>
                </div>
                <small className="safety-done__ref">Reference {receipt.publicRef}</small>
                <Link className="btn wide main" href="/" prefetch={false}>
                  Done
                </Link>
                <div className="safety-cancel-row">
                  <button
                    type="button"
                    className="safety-cancel"
                    onClick={() => {
                      submissionIdRef.current = newSubmissionId('feedback')
                      setReceipt(null)
                      setBody('')
                      setError(null)
                      setPhase('form')
                    }}
                  >
                    <small>Send another</small>
                  </button>
                </div>
              </div>
            ) : (
              <form
                className="safety-form"
                onSubmit={(event) => void handleSubmit(event)}
                noValidate
              >
                <div
                  className="safety-stars"
                  role="radiogroup"
                  aria-labelledby={ratingLabelId}
                  aria-describedby={error && rating === 0 ? errorId : undefined}
                >
                  <span id={ratingLabelId} className="sr-only">
                    Rating, 1 to 5 stars
                  </span>
                  {Array.from({ length: FEEDBACK_RATING_MAX }, (_, index) => index + 1).map(
                    (star) => {
                      const filled = star <= rating
                      return (
                        <button
                          key={star}
                          ref={(node) => {
                            starRefs.current[star - 1] = node
                          }}
                          type="button"
                          role="radio"
                          aria-checked={rating === star}
                          aria-label={`${star} star${star === 1 ? '' : 's'}`}
                          tabIndex={star === selectedStar ? 0 : -1}
                          className="safety-star"
                          data-filled={filled}
                          onClick={() => chooseRating(star, false)}
                          onKeyDown={(event) => onStarKeyDown(event, star)}
                        >
                          <PixelIcon
                            name="star"
                            size={20}
                            style={{ color: filled ? STAR_COLORS.filled : STAR_COLORS.empty }}
                          />
                        </button>
                      )
                    },
                  )}
                </div>

                <div className="safety-grid">
                  <div className="safety-field">
                    <label htmlFor={nicknameId}>Nickname (optional)</label>
                    <div className="safety-input">
                      <PixelIcon name="person" size={19} />
                      <input
                        id={nicknameId}
                        className="safety-input__field"
                        type="text"
                        value={nickname}
                        onChange={(event) => setNickname(event.target.value)}
                        maxLength={FEEDBACK_NICKNAME_MAX_LENGTH}
                        autoComplete="nickname"
                      />
                    </div>
                  </div>
                  <div className="safety-field">
                    <label htmlFor={categoryId}>Category</label>
                    <div className="safety-input safety-select">
                      <div className="u-grow">
                        <b>{categoryLabel}</b>
                      </div>
                      <PixelIcon name="chevronDown" size={19} />
                      <select
                        id={categoryId}
                        className="safety-select__native"
                        value={category}
                        onChange={(event) => setCategory(event.target.value as FeedbackCategory)}
                      >
                        {FEEDBACK_CATEGORY_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div className="safety-field">
                  <label htmlFor={bodyId} className="safety-label--strong">
                    Feedback
                  </label>
                  <textarea
                    id={bodyId}
                    ref={bodyRef}
                    className="safety-input safety-textarea"
                    value={body}
                    onChange={(event) => {
                      setBody(event.target.value)
                      if (error) setError(null)
                    }}
                    maxLength={FEEDBACK_BODY_MAX_LENGTH}
                    rows={4}
                    required
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? errorId : undefined}
                  />
                </div>

                {error ? (
                  <p id={errorId} role="alert" className="safety-error">
                    {error}
                  </p>
                ) : null}

                <button
                  type="submit"
                  className="btn wide main"
                  disabled={sending}
                  aria-busy={sending || undefined}
                >
                  {sending ? 'Sending\u2026' : phase === 'error' ? 'Try again' : 'Send feedback'}
                </button>
                <div className="safety-cancel-row">
                  <button
                    type="button"
                    className="safety-cancel"
                    onClick={cancel}
                    disabled={sending}
                  >
                    <small>Cancel</small>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    </PublicShell>
  )
}
