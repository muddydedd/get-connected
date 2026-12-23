'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import type { SecurityResponse, SecuritySummary, SessionSummary } from '@getconnected/contracts'
import { PasswordField } from '@/components/auth/PasswordField'
import { PixelIcon } from '@/components/PixelIcon'
import { MemberShell } from '@/components/shell/MemberShell'
import { SettingsShell } from '@/components/shell/SettingsShell'
import { Dialog } from '@/components/ui/Dialog'
import { TextField } from '@/components/ui/Field'
import { regenerateRecoveryCodesRequest } from '@/lib/auth-api'
import { copyText, downloadTextFile } from '@/lib/browser-files'
import { describePasswordAge, describeSessionLine } from '@/lib/profile-format'
import {
  changePasswordRequest,
  fetchSecurityRequest,
  revokeSessionRequest,
  updateRecoveryAnswerRequest,
} from '@/lib/profile-api'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { ApiRequestError } from '@/lib/signup-api'
import { useToast } from '@/stores/toast'
import { MemberPageStatus } from './MemberPageStatus'
import { useMemberPage } from './use-member-page'

function messageOf(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    return caught.status === 0
      ? 'We couldn\u2019t reach the server. Check your connection and try again.'
      : caught.message
  }
  return fallback
}

interface SecurityDialogProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly busy: boolean
  readonly title: string
  readonly description: string
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void
  readonly submitLabel: string
  readonly children: ReactNode
}

function SecurityDialog({
  open,
  onClose,
  busy,
  title,
  description,
  onSubmit,
  submitLabel,
  children,
}: SecurityDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!busy) onClose()
      }}
      title={title}
      description={description}
      chromeLabel="security"
      chromeIcon="lock"
    >
      <form className="account__form settings-dialog" noValidate onSubmit={onSubmit}>
        {children}
        <div className="u-row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn main" disabled={busy} aria-busy={busy || undefined}>
            {submitLabel}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function formatCodesFile(handle: string, codes: readonly string[]): string {
  return [
    'getconnected - new recovery codes',
    `Account: ${handle}`,
    '',
    'These codes replace every earlier recovery code. Each new code works once and lets you reset your password.',
    '',
    ...codes.map((code) => `  ${code}`),
    '',
    'They are shown only now and cannot be viewed again. Keep them somewhere private.',
    'getconnected will never ask you for a recovery code by message, email or phone.',
    '',
  ].join('\n')
}

interface ChangePasswordDialogProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly onChanged: (result: { passwordChangedAt: string; revokedOtherSessions: number }) => void
}

function ChangePasswordDialog({ open, onClose, onChanged }: ChangePasswordDialogProps) {
  const { push } = useToast()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [errors, setErrors] = useState<{
    current?: string
    next?: string
    confirm?: string
    form?: string
  }>({})
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  useEffect(() => {
    if (open) {
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setErrors({})
    }
  }, [open])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current) return
    const nextErrors: typeof errors = {}
    if (!currentPassword) nextErrors.current = 'Enter your current password.'
    if (!newPassword) nextErrors.next = 'Enter a new password.'
    else if (newPassword.length < 8) nextErrors.next = 'Use at least 8 characters.'
    else if (newPassword === currentPassword) {
      nextErrors.next = 'Choose a password you have not used here.'
    }
    if (!confirmPassword) nextErrors.confirm = 'Re-enter your new password.'
    else if (confirmPassword !== newPassword) nextErrors.confirm = 'Passwords do not match.'
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return

    busyRef.current = true
    setBusy(true)
    try {
      const result = await changePasswordRequest({ currentPassword, newPassword })
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      onChanged({
        passwordChangedAt: result.passwordChangedAt,
        revokedOtherSessions: result.revokedOtherSessions,
      })
      push(
        result.revokedOtherSessions > 0
          ? `Password changed. ${result.revokedOtherSessions} other ${result.revokedOtherSessions === 1 ? 'session was' : 'sessions were'} signed out.`
          : 'Password changed.',
      )
      onClose()
    } catch (caught) {
      if (caught instanceof ApiRequestError && caught.issues.length > 0) {
        const mapped: typeof errors = {}
        for (const issue of caught.issues) {
          if (issue.path.startsWith('currentPassword')) mapped.current ??= issue.message
          else if (issue.path.startsWith('newPassword')) mapped.next ??= issue.message
          else mapped.form ??= issue.message
        }
        if (caught.status === 401) mapped.current = caught.message
        setErrors(mapped)
      } else if (caught instanceof ApiRequestError && caught.status === 401) {
        setErrors({ current: caught.message })
      } else {
        setErrors({ form: messageOf(caught, 'We couldn\u2019t change your password right now.') })
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <SecurityDialog
      open={open}
      onClose={onClose}
      busy={busy}
      title="Change password"
      description="Confirm your current password, then choose a new one. Changing your password signs out every other device."
      onSubmit={handleSubmit}
      submitLabel={busy ? 'Changing\u2026' : 'Change password'}
    >
      <PasswordField
        id="security-current-password"
        label="Current password"
        name="current-password"
        autoComplete="current-password"
        placeholder="Your current password"
        maxLength={128}
        value={currentPassword}
        error={errors.current}
        disabled={busy}
        onChange={(event) => {
          setCurrentPassword(event.target.value)
          setErrors((prev) => ({ ...prev, current: undefined, form: undefined }))
        }}
      />
      <PasswordField
        id="security-new-password"
        label="New password"
        name="new-password"
        autoComplete="new-password"
        placeholder="At least 8 characters"
        maxLength={128}
        value={newPassword}
        error={errors.next}
        disabled={busy}
        onChange={(event) => {
          setNewPassword(event.target.value)
          setErrors((prev) => ({ ...prev, next: undefined, form: undefined }))
        }}
      />
      <PasswordField
        id="security-confirm-password"
        label="Confirm new password"
        name="confirm-password"
        autoComplete="new-password"
        placeholder="Repeat the new password"
        maxLength={128}
        value={confirmPassword}
        error={errors.confirm}
        disabled={busy}
        onChange={(event) => {
          setConfirmPassword(event.target.value)
          setErrors((prev) => ({ ...prev, confirm: undefined, form: undefined }))
        }}
      />
      {errors.form ? (
        <p className="field__error" role="alert">
          {errors.form}
        </p>
      ) : null}
    </SecurityDialog>
  )
}

interface AnswerDialogProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly question: string
  readonly onUpdated: () => void
}

function AnswerDialog({ open, onClose, question, onUpdated }: AnswerDialogProps) {
  const { push } = useToast()
  const [password, setPassword] = useState('')
  const [answer, setAnswer] = useState('')
  const [errors, setErrors] = useState<{ password?: string; answer?: string; form?: string }>({})
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  useEffect(() => {
    if (open) {
      setPassword('')
      setAnswer('')
      setErrors({})
    }
  }, [open])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current) return
    const nextErrors: typeof errors = {}
    if (!password) nextErrors.password = 'Enter your password to continue.'
    if (answer.trim().length < 2) nextErrors.answer = 'Enter a new answer.'
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    busyRef.current = true
    setBusy(true)
    try {
      await updateRecoveryAnswerRequest({ password, answer })
      setPassword('')
      setAnswer('')
      onUpdated()
      push('Security answer updated.')
      onClose()
    } catch (caught) {
      if (caught instanceof ApiRequestError && caught.status === 401) {
        setErrors({ password: caught.message })
      } else if (caught instanceof ApiRequestError && caught.issues.length > 0) {
        const mapped: typeof errors = {}
        for (const issue of caught.issues) {
          if (issue.path.startsWith('answer')) mapped.answer ??= issue.message
          else if (issue.path.startsWith('password')) mapped.password ??= issue.message
          else mapped.form ??= issue.message
        }
        setErrors(mapped)
      } else {
        setErrors({ form: messageOf(caught, 'We couldn\u2019t update your answer right now.') })
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <SecurityDialog
      open={open}
      onClose={onClose}
      busy={busy}
      title="Update security answer"
      description="Confirm your password and give a new answer to your security question. You will need it if you ever forget your password."
      onSubmit={handleSubmit}
      submitLabel={busy ? 'Saving\u2026' : 'Update answer'}
    >
      <TextField
        id="security-question-readonly"
        label="Security question"
        leadingIcon="lock"
        value={question}
        readOnly
        disabled={busy}
      />
      <PasswordField
        id="security-answer-password"
        label="Your password"
        name="current-password"
        autoComplete="current-password"
        placeholder="Your password"
        maxLength={128}
        value={password}
        error={errors.password}
        disabled={busy}
        onChange={(event) => {
          setPassword(event.target.value)
          setErrors((prev) => ({ ...prev, password: undefined, form: undefined }))
        }}
      />
      <TextField
        id="security-answer-value"
        label="New answer"
        leadingIcon="edit"
        autoComplete="off"
        placeholder="Your new answer"
        maxLength={100}
        value={answer}
        error={errors.answer}
        disabled={busy}
        onChange={(event) => {
          setAnswer(event.target.value)
          setErrors((prev) => ({ ...prev, answer: undefined, form: undefined }))
        }}
      />
      {errors.form ? (
        <p className="field__error" role="alert">
          {errors.form}
        </p>
      ) : null}
    </SecurityDialog>
  )
}

interface RecoveryDialogProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly handle: string
  readonly onRegenerated: () => void
}

function RecoveryDialog({ open, onClose, handle, onRegenerated }: RecoveryDialogProps) {
  const { push } = useToast()
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [codes, setCodes] = useState<readonly string[] | null>(null)
  const busyRef = useRef(false)

  useEffect(() => {
    if (open) {
      setPassword('')
      setError(null)
      setCodes(null)
    }
  }, [open])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current) return
    if (!password) {
      setError('Enter your password to continue.')
      return
    }
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await regenerateRecoveryCodesRequest(password)
      setPassword('')
      setCodes(result.recoveryCodes)
      onRegenerated()
      push('New recovery codes are ready. Save them somewhere private.')
    } catch (caught) {
      setError(
        caught instanceof ApiRequestError && caught.status === 401
          ? caught.message
          : messageOf(caught, 'We couldn\u2019t generate new recovery codes right now.'),
      )
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function handleCopy() {
    if (!codes) return
    const copied = await copyText(codes.join('\n'))
    push(
      copied
        ? 'Recovery codes copied.'
        : 'Couldn\u2019t copy automatically. Select the codes instead.',
      copied ? undefined : { tone: 'danger' },
    )
  }

  function handleDownload() {
    if (!codes) return
    const { ok } = downloadTextFile(
      'getconnected-recovery-codes.txt',
      formatCodesFile(handle, codes),
    )
    push(
      ok
        ? 'Recovery codes downloaded. Keep the file somewhere private.'
        : 'The download was blocked. Copy the codes instead.',
      ok ? undefined : { tone: 'danger' },
    )
  }

  if (codes) {
    return (
      <Dialog
        open={open}
        onClose={onClose}
        title="Your new recovery codes"
        description="These codes are shown only now, and your previous codes no longer work. Save them somewhere private before you close this dialog."
        chromeLabel="security"
        chromeIcon="lock"
      >
        <div className="signup__codes" aria-label="Your new one-time recovery codes">
          <ol className="signup__codes-list">
            {codes.map((code) => (
              <li key={code}>
                <code>{code}</code>
              </li>
            ))}
          </ol>
          <div className="u-row u-wrap">
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                void handleCopy()
              }}
            >
              <PixelIcon name="copy" size={16} />
              Copy codes
            </button>
            <button type="button" className="btn ghost sm" onClick={handleDownload}>
              <PixelIcon name="download" size={16} />
              Download codes
            </button>
          </div>
        </div>
        <div className="dialog__footer">
          <button type="button" className="btn main" onClick={onClose}>
            I saved my codes
          </button>
        </div>
      </Dialog>
    )
  }

  return (
    <SecurityDialog
      open={open}
      onClose={onClose}
      busy={busy}
      title="Generate new recovery codes"
      description="New codes replace every earlier recovery code, so only the new set will work. Confirm your password to continue."
      onSubmit={handleSubmit}
      submitLabel={busy ? 'Generating\u2026' : 'Generate codes'}
    >
      <PasswordField
        id="security-recovery-password"
        label="Confirm your password"
        name="current-password"
        autoComplete="current-password"
        placeholder="Your password"
        maxLength={128}
        value={password}
        error={error ?? undefined}
        disabled={busy}
        onChange={(event) => {
          setPassword(event.target.value)
          setError(null)
        }}
      />
    </SecurityDialog>
  )
}

function SecurityWorkspace({
  data,
  handle,
  onSecurityChange,
  onSessionsChange,
  onRefresh,
}: {
  readonly data: SecurityResponse
  readonly handle: string
  readonly onSecurityChange: (security: SecuritySummary) => void
  readonly onSessionsChange: (sessions: SessionSummary[]) => void
  readonly onRefresh: () => void
}) {
  const { push } = useToast()
  const { security, sessions } = data
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [answerOpen, setAnswerOpen] = useState(false)
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  const [signingOutId, setSigningOutId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const busyRef = useRef(false)

  async function handleRevoke(session: SessionSummary) {
    if (busyRef.current) return
    busyRef.current = true
    setSigningOutId(session.id)
    setError(null)
    try {
      const result = await revokeSessionRequest(session.id)
      onSessionsChange(result.sessions)
      push(`${session.deviceLabel} signed out.`)
    } catch (caught) {
      setError(messageOf(caught, 'We couldn\u2019t sign that device out right now.'))
    } finally {
      busyRef.current = false
      setSigningOutId(null)
    }
  }

  return (
    <div className="u-col settings-section" data-ready="true">
      <h2>Security</h2>
      <div className="u-col" style={{ gap: 3 }}>
        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b>Password</b>
            <small>{describePasswordAge(security.passwordChangedAt)}</small>
          </div>
          <div className="u-grow" />
          <button type="button" className="btn sm" onClick={() => setPasswordOpen(true)}>
            <PixelIcon name="key" size={18} />
            Change password
          </button>
        </div>

        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b>Security question</b>
            <small>{security.recoveryQuestion}</small>
          </div>
          <div className="u-grow" />
          <button type="button" className="btn sm" onClick={() => setAnswerOpen(true)}>
            Update answer
          </button>
        </div>

        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b>Recovery codes</b>
            <small>Keep a backup in a private place.</small>
          </div>
          <div className="u-grow" />
          <button type="button" className="btn sm" onClick={() => setRecoveryOpen(true)}>
            <PixelIcon name="retry" size={18} />
            Generate codes
          </button>
        </div>

        <h4>Active sessions</h4>

        {sessions.length === 0 ? (
          <p className="mut">No active sessions were found for your account.</p>
        ) : (
          sessions.map((session) => {
            const isCurrent = session.isCurrent
            const pending = signingOutId === session.id
            return (
              <div className="item settings-item" key={session.id}>
                <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
                  <b>{session.deviceLabel}</b>
                  <small>{describeSessionLine(session)}</small>
                </div>
                <div className="u-grow" />
                {isCurrent ? (
                  <span className="badge settings-badge-active">Active</span>
                ) : (
                  <button
                    type="button"
                    className="btn sm"
                    disabled={pending || signingOutId !== null}
                    aria-busy={pending || undefined}
                    onClick={() => {
                      void handleRevoke(session)
                    }}
                  >
                    {pending ? 'Signing out\u2026' : 'Sign out'}
                  </button>
                )}
              </div>
            )
          })
        )}
      </div>

      {error ? (
        <p className="field__error" role="alert">
          {error}
        </p>
      ) : null}

      <ChangePasswordDialog
        open={passwordOpen}
        onClose={() => setPasswordOpen(false)}
        onChanged={(result) => {
          onSecurityChange({ ...security, passwordChangedAt: result.passwordChangedAt })
          if (result.revokedOtherSessions > 0) {
            onSessionsChange(sessions.filter((session) => session.isCurrent))
          }
          onRefresh()
        }}
      />
      <AnswerDialog
        open={answerOpen}
        onClose={() => setAnswerOpen(false)}
        question={security.recoveryQuestion}
        onUpdated={() => {
          onSecurityChange({ ...security, hasRecoveryAnswer: true })
          onRefresh()
        }}
      />
      <RecoveryDialog
        open={recoveryOpen}
        onClose={() => setRecoveryOpen(false)}
        handle={handle}
        onRegenerated={onRefresh}
      />
    </div>
  )
}

/**
 * `/settings/security` (P08.04, UI08; reference 24).
 *
 * Password change, security answer, one-time recovery codes and the real
 * active-session list. Every sensitive action asks for the password again
 * (reauthentication) and the API enforces the same rule. Session rows show
 * only what the server knows — device label and sign-in time — and never an
 * invented location.
 */
export function SecuritySettingsView() {
  const page = useMemberPage('security settings')
  const qa = useMemo(() => readVisualQaFixture(), [])
  const fixture = qa?.member?.security ?? null
  const [data, setData] = useState<SecurityResponse | null>(fixture)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    if (fixture) return
    if (page.stage !== 'ready') return
    const controller = new AbortController()
    void (async () => {
      try {
        const body = await fetchSecurityRequest(controller.signal)
        if (controller.signal.aborted) return
        setData(body)
        setLoadError(null)
      } catch (caught) {
        if (controller.signal.aborted) return
        setLoadError(messageOf(caught, 'We couldn\u2019t load your security settings right now.'))
      }
    })()
    return () => controller.abort()
  }, [page.stage, fixture, nonce])

  const refresh = useCallback(() => {
    if (fixture) return
    setNonce((value) => value + 1)
  }, [fixture])

  const setSecurity = useCallback((security: SecuritySummary) => {
    setData((current) => (current ? { ...current, security } : current))
  }, [])

  const setSessions = useCallback((sessions: SessionSummary[]) => {
    setData((current) => (current ? { ...current, sessions } : current))
  }, [])

  if (page.stage !== 'ready') {
    return <MemberPageStatus kind={page.stage} feature="security settings" />
  }

  if (!page.self) {
    return (
      <MemberShell width={920} wrapClassName="shell-wrap--settings">
        {page.profileStatus === 'error' ? (
          <div className="u-col settings-error" role="alert" data-ready="true">
            <p>We couldn&rsquo;t load your profile right now.</p>
            <button type="button" className="btn ghost" onClick={page.reloadProfile}>
              Try again
            </button>
          </div>
        ) : (
          <p role="status" className="mut">
            {'Loading your profile\u2026'}
          </p>
        )}
      </MemberShell>
    )
  }

  const handle = `${page.self.nickname}#${page.self.tag}`

  return (
    <SettingsShell active="security">
      {data ? (
        <SecurityWorkspace
          data={data}
          handle={handle}
          onSecurityChange={setSecurity}
          onSessionsChange={setSessions}
          onRefresh={refresh}
        />
      ) : loadError ? (
        <div className="u-col settings-error" role="alert" data-ready="true">
          <p>{loadError}</p>
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              setLoadError(null)
              setNonce((value) => value + 1)
            }}
          >
            Try again
          </button>
        </div>
      ) : (
        <p role="status" className="mut">
          {'Loading your security settings\u2026'}
        </p>
      )}
    </SettingsShell>
  )
}
