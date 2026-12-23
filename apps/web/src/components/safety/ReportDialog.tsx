'use client'

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  REPORT_CATEGORY_OPTIONS,
  REPORT_PRIVACY_COPY,
  REPORT_REASON_MAX_LENGTH,
  REPORT_SAVED_NOTICE,
  reportBlockLabel,
  type ReportCategory,
  type ReportReceipt,
} from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { Avatar } from '@/components/ui/Avatar'
import { Dialog } from '@/components/ui/Dialog'
import { blockMemberByRef } from '@/lib/friends-api'
import { blockGuestByRef, newSubmissionId, submitReport } from '@/lib/safety-api'
import { ApiRequestError } from '@/lib/signup-api'
import { useSessionStore } from '@/stores/session'

/**
 * Report window (Phase 15, UI15 / P15.01-P15.03; reference 26).
 *
 * One compact 508px frame shared by members and guests inside a room:
 * the reported person's identity (never editable), a required category, a
 * required description of what happened, optionally the incoming messages
 * from that person that the reporter ticks as evidence, and an optional
 * immediate block. Submitting is private: the receipt carries only an opaque
 * reference and status, and the reported person is never told.
 *
 * States: editing -> submitting (button busy, Cancel disabled) -> either the
 * animated confirmation (with the report reference) or an inline error with
 * "Try again". Retrying reuses the same submission id, so a request that was
 * actually stored is replayed instead of filed twice.
 *
 * Blocking is its own request after the report attempt, so it still works
 * when the report could not be sent:
 *  - member -> member: durable account block (`POST /api/blocks`), which also
 *    separates both people from the live room on the server;
 *  - guest -> member: the opaque guest-browser block, then leaving the room;
 *  - any guest target: guests have no account to block, so the only option
 *    offered is leaving the room (the server ends it for everyone).
 */

export interface ReportTargetView {
  readonly kind: 'member' | 'guest'
  /** Member public ref or opaque guest id (the report target). */
  readonly ref: string
  readonly nickname: string
  /** Four-character public tag for members (`R81X`); null for guests. */
  readonly tag: string | null
  /** Compact second line: `BUET  \u00b7  M` or `Guest`. */
  readonly meta: string
  readonly avatarKey: string
}

export interface ReportEvidenceCandidate {
  readonly messageId: string
  readonly body: string
}

export interface ReportDialogProps {
  open: boolean
  target: ReportTargetView | null
  /** Room the report is filed from (the live room id captured when it opened). */
  roomId: string | null
  /** Incoming messages from the reported person that are still in this room. */
  evidence: readonly ReportEvidenceCandidate[]
  onClose: () => void
  /** Called when the reporter backs out of the form (Cancel, Escape, close glyph). */
  onCancel?: () => void
  /** Leaves the room (guest-side blocks have no durable record otherwise). */
  onLeaveRoom?: () => Promise<boolean>
  /** Prefill used only by the isolated visual capture and its tests. */
  initialCategory?: ReportCategory
  initialReason?: string
  initialEvidenceSelected?: boolean
  initialBlock?: boolean
  /** Isolated capture mode: never calls the API. */
  fixture?: boolean
}

const DEFAULT_SUBMIT_ERROR =
  'We couldn\u2019t send your report just now. Check your connection and try again.'
const DEFAULT_BLOCK_ERROR = 'We couldn\u2019t block this person just now.'

function messageOf(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return fallback
}

function evidencePreview(body: string): string {
  const clean = body.replace(/\s+/g, ' ').trim()
  return clean.length > 42 ? `${clean.slice(0, 41)}\u2026` : clean
}

interface BlockOutcome {
  readonly ok: boolean
  /** True only when a block was actually recorded. */
  readonly blocked: boolean
  readonly error: string | null
}

export function ReportDialog({
  open,
  target,
  roomId,
  evidence,
  onClose,
  onCancel,
  onLeaveRoom,
  initialCategory = 'HARASSMENT',
  initialReason = '',
  initialEvidenceSelected = false,
  initialBlock = false,
  fixture = false,
}: ReportDialogProps) {
  const categoryId = useId()
  const reasonId = useId()
  const errorId = useId()
  const role = useSessionStore((state) => state.session.role)
  const [phase, setPhase] = useState<'form' | 'submitting' | 'success' | 'error'>('form')
  const [category, setCategory] = useState<ReportCategory>(initialCategory)
  const [reason, setReason] = useState(initialReason)
  const [evidenceIds, setEvidenceIds] = useState<readonly string[]>([])
  const [block, setBlock] = useState(initialBlock)
  const [error, setError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<ReportReceipt | null>(null)
  const [blockNotice, setBlockNotice] = useState<string | null>(null)
  const submissionIdRef = useRef<string>(newSubmissionId('report'))
  const reasonRef = useRef<HTMLTextAreaElement>(null)
  const doneRef = useRef<HTMLDivElement>(null)

  const targetRef = target?.ref ?? null
  const evidenceKey = evidence.map((item) => item.messageId).join('|')

  // Fresh form for every opening / target: one stable submission id per open
  // dialog. Evidence starts unticked unless the caller preselected it, so only
  // the messages the reporter ticks are ever attached.
  useEffect(() => {
    if (!open) return
    setPhase('form')
    setCategory(initialCategory)
    setReason(initialReason)
    setEvidenceIds(initialEvidenceSelected && evidenceKey ? evidenceKey.split('|') : [])
    setBlock(initialBlock)
    setError(null)
    setReceipt(null)
    setBlockNotice(null)
    submissionIdRef.current = newSubmissionId('report')
  }, [open, targetRef, roomId])

  // After a successful report, move focus into the confirmation.
  useEffect(() => {
    if (phase === 'success') doneRef.current?.focus({ preventScroll: true })
  }, [phase])

  function requestClose() {
    if (phase === 'submitting') return
    onCancel?.()
    onClose()
  }

  function toggleEvidence(messageId: string) {
    setEvidenceIds((current) =>
      current.includes(messageId)
        ? current.filter((id) => id !== messageId)
        : [...current, messageId],
    )
  }

  const blocking = target !== null && block

  async function applyBlock(wanted: boolean): Promise<BlockOutcome> {
    if (!wanted || !target) return { ok: true, blocked: false, error: null }
    if (fixture) return { ok: true, blocked: true, error: null }
    try {
      if (target.kind === 'member') {
        if (role === 'member') {
          // Durable account block; the server ends any shared live room for
          // everyone through the block-separation bridge.
          await blockMemberByRef(target.ref)
          return { ok: true, blocked: true, error: null }
        }
        // A guest browser records the member in its opaque block list, then
        // leaves the room so the other person is not left beside them.
        await blockGuestByRef(target.ref)
        const left = onLeaveRoom ? await onLeaveRoom() : true
        return left
          ? { ok: true, blocked: true, error: null }
          : {
              ok: false,
              blocked: true,
              error: `${target.nickname} is blocked, but the room is still open. Leave the room to finish.`,
            }
      }
      // A guest target has no account to block: ending the room is the lever.
      const left = onLeaveRoom ? await onLeaveRoom() : true
      return left
        ? { ok: true, blocked: false, error: null }
        : { ok: false, blocked: false, error: DEFAULT_BLOCK_ERROR }
    } catch (caught) {
      return { ok: false, blocked: false, error: messageOf(caught, DEFAULT_BLOCK_ERROR) }
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (phase === 'submitting' || !target || !roomId) return
    const trimmed = reason.trim()
    if (trimmed.length === 0) {
      setError('Tell us what happened so the team can review your report.')
      reasonRef.current?.focus()
      return
    }
    if (trimmed.length > REPORT_REASON_MAX_LENGTH) {
      setError(`Keep the description under ${REPORT_REASON_MAX_LENGTH} characters.`)
      reasonRef.current?.focus()
      return
    }

    setError(null)
    setPhase('submitting')

    let sent: ReportReceipt | null = null
    let submitError: string | null = null
    if (fixture) {
      sent = {
        publicRef: '00000000-0000-4000-8000-000000000000',
        status: 'PENDING',
        category,
        evidenceCount: evidenceIds.length,
        createdAt: new Date().toISOString(),
        duplicate: false,
        blocked: false,
      }
    } else {
      try {
        sent = await submitReport({
          submissionId: submissionIdRef.current,
          roomId,
          target: { kind: target.kind, ref: target.ref },
          category,
          reason: trimmed,
          evidence: evidence
            .filter((item) => evidenceIds.includes(item.messageId))
            .map((item) => ({ messageId: item.messageId })),
          // Blocking is performed by its own call below so it still works when
          // the report itself cannot be sent.
          block: false,
        })
      } catch (caught) {
        // Evidence that left the room buffer can never be attached: drop the
        // ticks so the retry can send the report without the message.
        if (
          caught instanceof ApiRequestError &&
          (caught.code === 'EVIDENCE_EXPIRED' || caught.code === 'EVIDENCE_INVALID')
        ) {
          setEvidenceIds([])
        }
        submitError = messageOf(caught, DEFAULT_SUBMIT_ERROR)
      }
    }

    // The optional block never depends on the report having been stored.
    const blockOutcome = await applyBlock(blocking)

    if (sent) {
      let notice: string | null = null
      let noticeIsError = false
      if (blocking) {
        const memberTargetBlock = target.kind === 'member' && role === 'member' && !fixture
        if (!blockOutcome.ok) {
          notice = blockOutcome.blocked
            ? (blockOutcome.error ??
              `Your report was sent, but ${target.nickname} is only partly blocked.`)
            : target.kind === 'member'
              ? `Your report was sent, but we couldn\u2019t block ${target.nickname} right now.`
              : (blockOutcome.error ?? DEFAULT_BLOCK_ERROR)
          noticeIsError = true
        } else if (blockOutcome.blocked) {
          notice = memberTargetBlock
            ? `${target.nickname} is blocked. You won\u2019t share rooms or profiles again.`
            : `${target.nickname} is blocked for this browser. You\u2019ve left the room.`
        } else {
          notice = 'You\u2019ve left the room.'
        }
      }
      setReceipt(sent)
      setBlockNotice(notice ? `${noticeIsError ? 'err:' : ''}${notice}` : null)
      setPhase('success')
      return
    }

    if (blockOutcome.ok && blocking) {
      // The block (or the room exit) went through even though the report did
      // not: the room is ending or has ended, so close quietly instead of
      // showing a form error about a room that no longer exists.
      onClose()
      return
    }
    setError(
      blockOutcome.ok || !blockOutcome.error
        ? (submitError ?? DEFAULT_SUBMIT_ERROR)
        : `${submitError ?? DEFAULT_SUBMIT_ERROR} ${blockOutcome.error}`,
    )
    setPhase('error')
  }

  const pending = phase === 'submitting'
  const categoryLabel =
    REPORT_CATEGORY_OPTIONS.find((option) => option.value === category)?.label ?? 'Harassment'
  const singleEvidence = evidence.length === 1
  const blockLabel =
    target === null
      ? ''
      : target.kind === 'guest'
        ? 'Leave the room when I send this report'
        : reportBlockLabel(target.nickname)
  const noticeIsError = blockNotice?.startsWith('err:') ?? false
  const noticeText = blockNotice?.replace(/^err:/, '') ?? null

  return (
    <Dialog
      open={open && target !== null}
      onClose={requestClose}
      title="Report a user"
      description={REPORT_PRIVACY_COPY}
      chromeLabel="report"
      chromeIcon="chats"
      closeLabel="Close report window"
      className="safety-dialog report-dialog"
    >
      {target ? (
        phase === 'success' && receipt ? (
          <div className="safety-done" role="status" tabIndex={-1} ref={doneRef}>
            <div className="safety-done__mark" aria-hidden="true">
              <PixelIcon name="checkboxCheck" size={30} />
            </div>
            <div className="safety-done__head">
              <h3>Report sent</h3>
              <p>{REPORT_SAVED_NOTICE}</p>
            </div>
            {noticeText ? (
              <p
                className={noticeIsError ? 'safety-error' : 'safety-done__note'}
                role={noticeIsError ? 'alert' : undefined}
              >
                {noticeText}
              </p>
            ) : null}
            <small className="safety-done__ref">Reference {receipt.publicRef}</small>
            <button type="button" className="btn wide main" onClick={onClose}>
              Done
            </button>
          </div>
        ) : (
          <form className="safety-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
            <div className="safety-target">
              <Avatar avatarKey={target.avatarKey} size={42} live />
              <div className="safety-target__col">
                <b>
                  {target.nickname}
                  {target.tag ? (
                    <span className="mut safety-target__tag">#{target.tag}</span>
                  ) : null}
                </b>
                <small>{target.meta}</small>
              </div>
            </div>

            <div className="safety-field">
              <label htmlFor={categoryId}>Category</label>
              <div className="safety-input safety-select">
                <PixelIcon name="flag" size={19} />
                <div className="u-grow">
                  <b>{categoryLabel}</b>
                </div>
                <PixelIcon name="chevronDown" size={19} />
                <select
                  id={categoryId}
                  className="safety-select__native"
                  value={category}
                  onChange={(event) => setCategory(event.target.value as ReportCategory)}
                >
                  {REPORT_CATEGORY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label htmlFor={reasonId} className="safety-label--strong">
              What happened?
            </label>
            <textarea
              id={reasonId}
              ref={reasonRef}
              className="safety-input safety-textarea safety-textarea--report"
              value={reason}
              onChange={(event) => {
                setReason(event.target.value)
                if (error) setError(null)
              }}
              maxLength={REPORT_REASON_MAX_LENGTH}
              rows={3}
              required
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
            />

            {evidence.length > 0 ? (
              <div className="safety-checks" role="group" aria-label="Evidence from this room">
                {evidence.map((item) => {
                  const checked = evidenceIds.includes(item.messageId)
                  return (
                    <label key={item.messageId} className="safety-check" data-checked={checked}>
                      <input
                        type="checkbox"
                        className="sr-only safety-check__input"
                        checked={checked}
                        onChange={() => toggleEvidence(item.messageId)}
                      />
                      <span className="safety-check__box" aria-hidden="true">
                        <PixelIcon name={checked ? 'checkboxCheck' : 'checkbox'} size={19} />
                      </span>
                      <span className="safety-check__text">
                        {singleEvidence
                          ? 'Include the selected message as evidence'
                          : `Include \u201c${evidencePreview(item.body)}\u201d as evidence`}
                      </span>
                    </label>
                  )
                })}
              </div>
            ) : null}

            <label className="safety-check" data-checked={block}>
              <input
                type="checkbox"
                className="sr-only safety-check__input"
                checked={block}
                onChange={(event) => setBlock(event.target.checked)}
              />
              <span className="safety-check__box" aria-hidden="true">
                <PixelIcon name={block ? 'checkboxCheck' : 'checkbox'} size={19} />
              </span>
              <span className="safety-check__text">{blockLabel}</span>
            </label>

            {error ? (
              <p id={errorId} role="alert" className="safety-error">
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              className="btn wide main"
              disabled={pending}
              aria-busy={pending || undefined}
            >
              {pending ? 'Sending\u2026' : phase === 'error' ? 'Try again' : 'Submit report'}
            </button>
            <div className="safety-cancel-row">
              <button
                type="button"
                className="safety-cancel"
                onClick={requestClose}
                disabled={pending}
              >
                <small>Cancel</small>
              </button>
            </div>
          </form>
        )
      ) : null}
    </Dialog>
  )
}
