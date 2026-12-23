'use client'

import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import type { IconName } from '@/components/PixelIcon'
import { Dialog } from '@/components/ui/Dialog'
import { TextAreaField, TextField } from '@/components/ui/Field'
import { ApiRequestError } from '@/lib/signup-api'

/**
 * Confirmation dialog for every owner action (Phase 20, P20.02 / P20.04 /
 * P20.05): a written reason (and optional duration), plus an optional
 * authenticator/recovery code for high-impact actions. The server decides
 * whether the code is required (5-minute MFA window); when it answers
 * REAUTH_REQUIRED the dialog keeps the typed reason and asks for the code.
 * Codes are never stored: they live in this component only while the request
 * is in flight and are cleared on success or close.
 */

export interface AdminActionSubmit {
  readonly reason: string
  readonly durationSeconds?: number
  readonly code: string
}

export interface AdminDurationOption {
  readonly value: number
  readonly label: string
}

export interface AdminActionDialogProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  confirmLabel: string
  chromeLabel?: string
  chromeIcon?: IconName
  reasonLabel?: string
  reasonPlaceholder?: string
  reasonHint?: string
  reasonMinLength?: number
  reasonMaxLength?: number
  /** Shows a duration select (suspend / timed ban); value is sent as durationSeconds. */
  durations?: readonly AdminDurationOption[]
  initialDurationSeconds?: number
  /** Reveal / sensitive read: a code is always required. */
  codeRequired?: boolean
  codeLabel?: string
  codeHint?: string
  /** Resolves to an error message to show, or null when the action succeeded. */
  onSubmit: (input: AdminActionSubmit) => Promise<string | null>
}

function messageOf(caught: unknown): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return 'The action failed. Please try again.'
}

export interface AdminConfirmDialogProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  confirmLabel: string
  chromeLabel?: string
  chromeIcon?: IconName
  /** Resolves to an error message to show, or null when the action succeeded. */
  onConfirm: () => Promise<string | null>
  children?: ReactNode
}

/**
 * Plain confirmation dialog for transitions that need no reason or code
 * (report/feedback status changes, starting a review). The optional children
 * carry an inline field such as the owner-notes textarea.
 */
export function AdminConfirmDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel,
  chromeLabel = 'owner',
  chromeIcon = 'ownerShield',
  onConfirm,
  children,
}: AdminConfirmDialogProps) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setBusy(false)
  }, [open])

  async function handleConfirm() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const failure = await onConfirm()
      if (failure) {
        setError(failure)
        return
      }
      onClose()
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!busy) onClose()
      }}
      title={title}
      description={description}
      chromeLabel={chromeLabel}
      chromeIcon={chromeIcon}
    >
      <div className="admin-form">
        {children}
        {error ? (
          <p className="admin-form__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog__footer">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn main"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void handleConfirm()}
          >
            {busy ? 'Working\u2026' : confirmLabel}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export function AdminActionDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel,
  chromeLabel = 'owner',
  chromeIcon = 'ownerShield',
  reasonLabel = 'Reason',
  reasonPlaceholder = 'Explain why this action is being taken',
  reasonHint,
  reasonMinLength = 2,
  reasonMaxLength = 500,
  durations,
  initialDurationSeconds,
  codeRequired = false,
  codeLabel = 'Authenticator or recovery code',
  codeHint,
  onSubmit,
}: AdminActionDialogProps) {
  const reasonId = useId()
  const durationId = useId()
  const codeId = useId()
  const [reason, setReason] = useState('')
  const [duration, setDuration] = useState<number>(
    initialDurationSeconds ?? durations?.[0]?.value ?? 0,
  )
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Every opening starts clean: no stale reason, code or error from last time.
  useEffect(() => {
    if (!open) return
    setReason('')
    setDuration(initialDurationSeconds ?? durations?.[0]?.value ?? 0)
    setCode('')
    setError(null)
    setBusy(false)
    // Reset only on the open edge; duration options are read at that moment.
  }, [open])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const trimmed = reason.trim()
    if (trimmed.length < reasonMinLength) {
      setError(
        reasonMinLength <= 2
          ? `Write a short ${reasonLabel.toLowerCase()} first.`
          : `Write at least ${reasonMinLength} characters for the ${reasonLabel.toLowerCase()}.`,
      )
      return
    }
    const trimmedCode = code.trim()
    if (codeRequired && trimmedCode.length < 6) {
      setError('Enter the 6-digit authenticator code or one unused recovery code.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const failure = await onSubmit({
        reason: trimmed,
        ...(durations ? { durationSeconds: duration } : {}),
        code: trimmedCode,
      })
      if (failure) {
        setError(failure)
        return
      }
      setCode('')
      setReason('')
      onClose()
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setBusy(false)
    }
  }

  function handleClose() {
    if (busy) return
    setCode('')
    onClose()
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={title}
      description={description}
      chromeLabel={chromeLabel}
      chromeIcon={chromeIcon}
    >
      <form className="admin-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <TextAreaField
          id={reasonId}
          label={reasonLabel}
          value={reason}
          placeholder={reasonPlaceholder}
          rows={3}
          maxLength={reasonMaxLength}
          hint={reasonHint}
          disabled={busy}
          onChange={(event) => {
            setReason(event.target.value)
            if (error) setError(null)
          }}
        />
        {durations && durations.length > 0 ? (
          <div className="field">
            <label className="field__label" htmlFor={durationId}>
              Duration
            </label>
            <select
              id={durationId}
              className="admin-select"
              value={duration}
              disabled={busy}
              onChange={(event) => setDuration(Number(event.target.value))}
            >
              {durations.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <TextField
          id={codeId}
          label={codeLabel}
          leadingIcon="key"
          value={code}
          placeholder="6-digit code or recovery code"
          autoComplete="one-time-code"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={24}
          hint={
            codeHint ??
            (codeRequired
              ? 'Required for this action. A recovery code works once.'
              : 'Only needed if you have not confirmed MFA in the last 5 minutes.')
          }
          disabled={busy}
          onChange={(event) => {
            setCode(event.target.value)
            if (error) setError(null)
          }}
        />
        {error ? (
          <p className="admin-form__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog__footer">
          <button type="button" className="btn ghost" onClick={handleClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn main" disabled={busy} aria-busy={busy || undefined}>
            {busy ? 'Working\u2026' : confirmLabel}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
