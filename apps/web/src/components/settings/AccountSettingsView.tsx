'use client'

import { useRouter } from 'next/navigation'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import {
  ACCOUNT_DELETE_CONFIRMATION_MAX,
  deletionConfirmationMatches,
  type DeletionRequest,
  type SelfProfile,
} from '@getconnected/contracts'
import { PasswordField } from '@/components/auth/PasswordField'
import { PixelIcon } from '@/components/PixelIcon'
import { MemberShell } from '@/components/shell/MemberShell'
import { SettingsShell } from '@/components/shell/SettingsShell'
import { Dialog } from '@/components/ui/Dialog'
import { TextField } from '@/components/ui/Field'
import { copyText } from '@/lib/browser-files'
import { formatDateOfBirthWithAge, formatLongDate } from '@/lib/profile-format'
import {
  deleteAccountRequest,
  fetchDeletionRequest,
  updateDateOfBirthRequest,
  withdrawDeletionRequest,
} from '@/lib/profile-api'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { ApiRequestError } from '@/lib/signup-api'
import { useConnectionStore } from '@/stores/connection'
import { useProfileStore } from '@/stores/profile'
import { useSessionStore } from '@/stores/session'
import { useToast } from '@/stores/toast'
import { MemberPageStatus } from './MemberPageStatus'
import { useMemberPage } from './use-member-page'

/** Today as `YYYY-MM-DD` in the member's own timezone (upper bound for a date of birth). */
function todayIso(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

function messageOf(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    return caught.status === 0
      ? 'We couldn\u2019t reach the server. Check your connection and try again.'
      : caught.message
  }
  return fallback
}

interface DateOfBirthDialogProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly current: string
  readonly onUpdated: (profile: SelfProfile) => void
}

/** "Verify to edit": re-enter the password before changing the date of birth (reference 22). */
function DateOfBirthDialog({ open, onClose, current, onUpdated }: DateOfBirthDialogProps) {
  const { push } = useToast()
  const [password, setPassword] = useState('')
  const [dateOfBirth, setDateOfBirth] = useState('')
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [dateError, setDateError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  useEffect(() => {
    if (open) {
      setPassword('')
      setDateOfBirth('')
      setPasswordError(null)
      setDateError(null)
      setFormError(null)
    }
  }, [open])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current) return
    setFormError(null)
    let invalid = false
    if (!password) {
      setPasswordError('Enter your password to continue.')
      invalid = true
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
      setDateError('Choose your date of birth.')
      invalid = true
    } else if (dateOfBirth > todayIso()) {
      setDateError('Date of birth cannot be in the future.')
      invalid = true
    } else if (dateOfBirth === current) {
      setDateError('That is already your date of birth.')
      invalid = true
    }
    if (invalid) return
    busyRef.current = true
    setBusy(true)
    try {
      const { profile } = await updateDateOfBirthRequest({ password, dateOfBirth })
      setPassword('')
      onUpdated(profile)
      push('Date of birth updated.')
      onClose()
    } catch (caught) {
      if (caught instanceof ApiRequestError && caught.issues.length > 0) {
        for (const issue of caught.issues) {
          if (issue.path.startsWith('dateOfBirth')) setDateError(issue.message)
          else if (issue.path.startsWith('password')) setPasswordError(issue.message)
          else setFormError(issue.message)
        }
        if (caught.status === 401) setPasswordError(caught.message)
      } else if (caught instanceof ApiRequestError && caught.status === 401) {
        setPasswordError(caught.message)
      } else {
        setFormError(messageOf(caught, 'We couldn\u2019t update your date of birth right now.'))
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <ReauthDialog
      open={open}
      onClose={onClose}
      busy={busy}
      title="Verify to edit"
      description="For your safety, confirm your password before changing your date of birth."
      onSubmit={handleSubmit}
      submitLabel={busy ? 'Verifying\u2026' : 'Verify and save'}
    >
      <PasswordField
        id="account-dob-password"
        label="Your password"
        name="current-password"
        autoComplete="current-password"
        placeholder="Your password"
        maxLength={128}
        value={password}
        error={passwordError ?? undefined}
        disabled={busy}
        onChange={(event) => {
          setPassword(event.target.value)
          setPasswordError(null)
        }}
      />
      <TextField
        id="account-dob-value"
        label="Date of birth"
        type="date"
        leadingIcon="calendar"
        max={todayIso()}
        value={dateOfBirth}
        error={dateError ?? undefined}
        disabled={busy}
        onChange={(event) => {
          setDateOfBirth(event.target.value)
          setDateError(null)
        }}
      />
      {formError ? (
        <p className="field__error" role="alert">
          {formError}
        </p>
      ) : null}
    </ReauthDialog>
  )
}

interface ReauthDialogProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly busy: boolean
  readonly title: string
  readonly description: string
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void
  readonly submitLabel: string
  readonly submitVariant?: 'primary' | 'danger'
  readonly children: ReactNode
}

/** Shared reauthentication dialog shell (native modal through the UI Dialog). */
function ReauthDialog({
  open,
  onClose,
  busy,
  title,
  description,
  onSubmit,
  submitLabel,
  submitVariant = 'primary',
  children,
}: ReauthDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!busy) onClose()
      }}
      title={title}
      description={description}
      chromeLabel="account"
      chromeIcon="lock"
    >
      <form className="account__form settings-dialog" noValidate onSubmit={onSubmit}>
        {children}
        <div className="u-row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            className={submitVariant === 'danger' ? 'btn main settings-danger' : 'btn main'}
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {submitLabel}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

interface DeleteDialogProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly accountId: string
  readonly onDeleted: () => void
}

/**
 * "Delete account" (reference 22, completed in Phase 22 / P22.01): permanent,
 * immediate removal after re-entering the password and typing the account ID.
 * The server deletes the account, revokes every session and evicts live
 * sockets; the dialog only reports success once that has been confirmed.
 */
function DeleteAccountDialog({ open, onClose, accountId, onDeleted }: DeleteDialogProps) {
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [reason, setReason] = useState('')
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  useEffect(() => {
    if (open) {
      setPassword('')
      setConfirmation('')
      setReason('')
      setPasswordError(null)
      setConfirmError(null)
      setFormError(null)
    }
  }, [open])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current) return
    setFormError(null)
    let invalid = false
    if (!password) {
      setPasswordError('Enter your password to continue.')
      invalid = true
    }
    if (!deletionConfirmationMatches(accountId, confirmation)) {
      setConfirmError(`Type ${accountId} exactly to confirm.`)
      invalid = true
    }
    if (invalid) return
    busyRef.current = true
    setBusy(true)
    try {
      const trimmed = reason.trim()
      await deleteAccountRequest({
        password,
        confirmation: confirmation.trim(),
        ...(trimmed ? { reason: trimmed } : {}),
      })
      setPassword('')
      setConfirmation('')
      setReason('')
      onClose()
      onDeleted()
    } catch (caught) {
      if (caught instanceof ApiRequestError && caught.status === 401) {
        setPasswordError(caught.message)
      } else if (caught instanceof ApiRequestError && caught.issues.length > 0) {
        for (const issue of caught.issues) {
          if (issue.path.startsWith('confirmation')) setConfirmError(issue.message)
          else if (issue.path.startsWith('password')) setPasswordError(issue.message)
          else setFormError(issue.message)
        }
      } else {
        setFormError(messageOf(caught, 'We couldn\u2019t delete your account right now.'))
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <ReauthDialog
      open={open}
      onClose={onClose}
      busy={busy}
      title="Delete account"
      description="This permanently removes your profile, friendships, direct messages, invitations and sessions, and signs you out everywhere. Reports, evidence and audit records that mention you stay, without your account link. This cannot be undone."
      onSubmit={handleSubmit}
      submitLabel={busy ? 'Deleting\u2026' : 'Delete account permanently'}
      submitVariant="danger"
    >
      <PasswordField
        id="account-delete-password"
        label="Your password"
        name="current-password"
        autoComplete="current-password"
        placeholder="Your password"
        maxLength={128}
        value={password}
        error={passwordError ?? undefined}
        disabled={busy}
        onChange={(event) => {
          setPassword(event.target.value)
          setPasswordError(null)
        }}
      />
      <TextField
        id="account-delete-confirmation"
        label={`Type ${accountId} to confirm`}
        placeholder={accountId}
        maxLength={ACCOUNT_DELETE_CONFIRMATION_MAX}
        value={confirmation}
        error={confirmError ?? undefined}
        disabled={busy}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        onChange={(event) => {
          setConfirmation(event.target.value)
          setConfirmError(null)
        }}
      />
      <TextField
        id="account-delete-reason"
        label="Reason (optional)"
        placeholder="Tell us what went wrong, if you like"
        maxLength={300}
        value={reason}
        disabled={busy}
        autoComplete="off"
        onChange={(event) => setReason(event.target.value)}
      />
      {formError ? (
        <p className="field__error" role="alert">
          {formError}
        </p>
      ) : null}
    </ReauthDialog>
  )
}

function AccountWorkspace({ self }: { self: SelfProfile }) {
  const router = useRouter()
  const { push } = useToast()
  const applyProfile = useProfileStore((state) => state.applyProfile)
  const markRevoked = useConnectionStore((state) => state.markRevoked)
  const signOut = useSessionStore((state) => state.signOut)
  const qa = useMemo(() => readVisualQaFixture(), [])

  const [request, setRequest] = useState<DeletionRequest | null>(
    qa?.member?.deletion?.request ?? null,
  )
  const [dobOpen, setDobOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [withdrawing, setWithdrawing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const signOutRef = useRef(false)

  // Reconcile the staged deletion request with the server profile.
  useEffect(() => {
    if (qa) return
    if (!self.deletionRequestedAt) {
      setRequest(null)
      return
    }
    const controller = new AbortController()
    void fetchDeletionRequest(controller.signal)
      .then((body) => {
        if (!controller.signal.aborted) setRequest(body.request)
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [qa, self.deletionRequestedAt])

  const accountId = `${self.nickname}#${self.tag}`

  async function handleCopyId() {
    const copied = await copyText(accountId)
    push(
      copied ? 'Account ID copied.' : 'Couldn\u2019t copy automatically. Select the ID instead.',
      copied ? undefined : { tone: 'danger' },
    )
  }

  async function handleSignOut() {
    if (signOutRef.current) return
    signOutRef.current = true
    setSigningOut(true)
    try {
      await signOut()
      router.replace('/login?logged-out=1')
    } catch {
      signOutRef.current = false
      setSigningOut(false)
      setActionError('We couldn\u2019t log you out. Check your connection and try again.')
    }
  }

  /** The server has deleted the account and cleared the session cookie. */
  const handleDeleted = useCallback(() => {
    markRevoked('deleted')
    push('Your account has been deleted.')
    router.replace('/')
  }, [markRevoked, push, router])

  async function handleWithdraw() {
    if (withdrawing) return
    setWithdrawing(true)
    setActionError(null)
    try {
      const body = await withdrawDeletionRequest()
      setRequest(body.request)
      applyProfile({ ...self, deletionRequestedAt: null })
      push('Deletion request withdrawn. Your account stays as it is.')
    } catch (caught) {
      setActionError(messageOf(caught, 'We couldn\u2019t withdraw your request right now.'))
    } finally {
      setWithdrawing(false)
    }
  }

  return (
    <div className="u-col settings-section" data-ready="true">
      <h2>Account</h2>
      <div className="u-col" style={{ gap: 3 }}>
        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b>Account ID</b>
            <small>{accountId}</small>
          </div>
          <div className="u-grow" />
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              void handleCopyId()
            }}
          >
            <PixelIcon name="copy" size={18} />
            Copy ID
          </button>
        </div>

        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b>Date of birth</b>
            <small>{formatDateOfBirthWithAge(self.dateOfBirth)}</small>
          </div>
          <div className="u-grow" />
          <button type="button" className="btn sm" onClick={() => setDobOpen(true)}>
            <PixelIcon name="lock" size={18} />
            Verify to edit
          </button>
        </div>

        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b>Session</b>
            <small>Sign out of getconnected on this device.</small>
          </div>
          <div className="u-grow" />
          <button
            type="button"
            className="btn sm"
            disabled={signingOut}
            aria-busy={signingOut || undefined}
            onClick={() => {
              void handleSignOut()
            }}
          >
            <PixelIcon name="logout" size={18} />
            {signingOut ? 'Logging out\u2026' : 'Log out'}
          </button>
        </div>

        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b>Delete account</b>
            {request ? (
              <small>
                {`Requested ${formatLongDate(request.requestedAt)}. You can withdraw the request, or delete the account now.`}
              </small>
            ) : (
              <small>Permanently remove your profile and connections.</small>
            )}
          </div>
          <div className="u-grow" />
          {request ? (
            <button
              type="button"
              className="btn sm"
              disabled={withdrawing}
              aria-busy={withdrawing || undefined}
              onClick={() => {
                void handleWithdraw()
              }}
            >
              {withdrawing ? 'Withdrawing\u2026' : 'Withdraw request'}
            </button>
          ) : null}
          <button type="button" className="btn sm sel" onClick={() => setDeleteOpen(true)}>
            <PixelIcon name="trash" size={18} />
            Delete account
          </button>
        </div>
      </div>

      {actionError ? (
        <p className="field__error" role="alert">
          {actionError}
        </p>
      ) : null}

      <DateOfBirthDialog
        open={dobOpen}
        onClose={() => setDobOpen(false)}
        current={self.dateOfBirth}
        onUpdated={applyProfile}
      />
      <DeleteAccountDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        accountId={accountId}
        onDeleted={handleDeleted}
      />
    </div>
  )
}

/**
 * `/settings/account` (P08.03, P08.04, UI08; reference 22; deletion completed
 * in Phase 22 / P22.01).
 *
 * Copyable full account ID, password-verified date-of-birth editing, this
 * device's sign-out and confirmed permanent account deletion (password +
 * typed account ID; a leftover staged request can still be withdrawn).
 */
export function AccountSettingsView() {
  const page = useMemberPage('account settings')

  if (page.stage !== 'ready') {
    return <MemberPageStatus kind={page.stage} feature="account settings" />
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

  return (
    <SettingsShell active="account">
      <AccountWorkspace self={page.self} />
    </SettingsShell>
  )
}
