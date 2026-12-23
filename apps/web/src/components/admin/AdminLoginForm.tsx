'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { TextField } from '@/components/ui/Field'
import { AuthHeading, AuthShell } from '@/components/auth/AuthShell'
import { PasswordField } from '@/components/auth/PasswordField'
import { adminLoginRequest, fetchAdminSession } from '@/lib/admin-api'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { ApiRequestError } from '@/lib/signup-api'

type FieldErrors = { handle?: string; password?: string; code?: string }

/**
 * Screen 31 - `/admin/login` (Phase 20, P20.01 / P20.02).
 *
 * The anonymous owner sign-in frame: Account ID, password and the
 * authenticator code from the owner's enrolled authenticator app. The
 * response only ever sets the dedicated HttpOnly `gc_admin` session cookie;
 * it never creates a member session and grants no member role. An unused
 * recovery code can be used in place of the authenticator code through the
 * quiet switch under the button (a real owner who lost the device). The
 * default resting frame - and the isolated fixture capture - is the
 * reference composition with no extra row.
 */
export function AdminLoginForm() {
  const router = useRouter()
  const [mounted, setMounted] = useState(false)
  const [qa, setQa] = useState(true)
  const [handle, setHandle] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [useRecovery, setUseRecovery] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  // Visual-QA fixture (reference 31): applied after hydration so the first
  // client render matches the server HTML.
  useEffect(() => {
    const seed = readVisualQaFixture()
    const fixture = seed?.admin?.login
    if (seed?.admin) {
      // A fixture capture never talks to the API and stays on the reference
      // resting frame (no recovery switch, no session probe).
      setQa(true)
      setHandle(fixture?.handle ?? '')
      setPassword(fixture?.password ?? '')
      setCode(fixture?.code ?? '')
      setMounted(true)
      return
    }
    setQa(false)
    setMounted(true)
    // Already signed in with a live admin session? Go straight to the console.
    let cancelled = false
    fetchAdminSession()
      .then(() => {
        if (!cancelled) router.replace('/admin')
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [router])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingRef.current) return
    const nextErrors: FieldErrors = {}
    if (!handle.trim()) nextErrors.handle = 'Enter your Account ID'
    if (!password) nextErrors.password = 'Enter your password'
    const trimmedCode = code.trim()
    if (useRecovery) {
      if (!trimmedCode) nextErrors.code = 'Enter one recovery code'
    } else if (!/^\d{6}$/.test(trimmedCode)) {
      nextErrors.code = 'Enter the 6-digit code from your authenticator app'
    }
    setFieldErrors(nextErrors)
    setFormError(null)
    if (nextErrors.handle || nextErrors.password || nextErrors.code) return

    submittingRef.current = true
    setSubmitting(true)
    try {
      await adminLoginRequest({ handle: handle.trim(), password, code: trimmedCode })
      // Neither the password nor the code stays in component memory.
      setPassword('')
      setCode('')
      router.replace('/admin')
      router.refresh()
    } catch (error) {
      if (error instanceof ApiRequestError) {
        if (error.status === 0) {
          setFormError('We couldn\u2019t reach the server. Check your connection and try again.')
        } else if (error.code === 'VALIDATION_ERROR') {
          setFormError(
            useRecovery
              ? 'Enter your Account ID, password and one recovery code.'
              : 'Enter your Account ID, password and 6-digit authenticator code.',
          )
        } else {
          // 401 generic failure, 429 throttling: the API's single message.
          setFormError(error.message)
        }
      } else {
        setFormError('We couldn\u2019t sign you in right now. Please try again.')
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <AuthShell ready={mounted}>
      <form
        className="signup__col"
        noValidate
        onSubmit={handleSubmit}
        aria-label="Owner sign-in"
        data-qa={qa ? 'fixture' : undefined}
      >
        <div className="u-row" style={{ gap: 9, color: 'var(--m)', fontSize: 14 }}>
          <PixelIcon name="ownerShield" size={17} />
          Owner access
        </div>
        <AuthHeading title="Owner sign-in" subtitle="Access is restricted to the platform owner." />
        <div className="signup__body">
          <TextField
            id="admin-handle"
            label="Account ID"
            name="handle"
            leadingIcon="idCard"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Name#TAG"
            maxLength={48}
            value={handle}
            error={fieldErrors.handle}
            disabled={submitting}
            onChange={(event) => {
              setHandle(event.target.value)
              setFieldErrors((current) => ({ ...current, handle: undefined }))
              setFormError(null)
            }}
          />
          <PasswordField
            id="admin-password"
            label="Password"
            name="password"
            autoComplete="current-password"
            placeholder="Your password"
            maxLength={128}
            value={password}
            error={fieldErrors.password}
            disabled={submitting}
            onChange={(event) => {
              setPassword(event.target.value)
              setFieldErrors((current) => ({ ...current, password: undefined }))
              setFormError(null)
            }}
          />
          {useRecovery ? (
            <TextField
              id="admin-recovery-code"
              label="Recovery code"
              name="code"
              leadingIcon="key"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              placeholder="XXXX-XXXX-XXXX"
              maxLength={24}
              value={code}
              error={fieldErrors.code}
              disabled={submitting}
              onChange={(event) => {
                setCode(event.target.value)
                setFieldErrors((current) => ({ ...current, code: undefined }))
                setFormError(null)
              }}
            />
          ) : (
            <TextField
              id="admin-code"
              label="Authenticator code"
              name="code"
              leadingIcon="ownerShield"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoCorrect="off"
              spellCheck={false}
              placeholder="6-digit code"
              maxLength={6}
              value={code}
              error={fieldErrors.code}
              disabled={submitting}
              onChange={(event) => {
                setCode(event.target.value.replace(/[^\d]/g, '').slice(0, 6))
                setFieldErrors((current) => ({ ...current, code: undefined }))
                setFormError(null)
              }}
            />
          )}
          <small>
            {useRecovery
              ? 'Enter one unused recovery code. Each code works once.'
              : 'Use your authenticator app to verify this device.'}
          </small>
        </div>
        {formError ? (
          <div className="signup__alert" role="alert">
            <small>{formError}</small>
          </div>
        ) : null}
        <button
          type="submit"
          className="btn main wide big"
          disabled={submitting}
          aria-busy={submitting || undefined}
        >
          {submitting ? 'Verifying\u2026' : 'Verify and sign in'}
        </button>
        {qa ? null : (
          <div className="auth__footer">
            <button
              type="button"
              className="auth__accent auth__switch"
              aria-pressed={useRecovery}
              disabled={submitting}
              onClick={() => {
                setUseRecovery((value) => !value)
                setCode('')
                setFieldErrors((current) => ({ ...current, code: undefined }))
                setFormError(null)
              }}
            >
              <b>{useRecovery ? 'Use an authenticator code' : 'Use a recovery code'}</b>
            </button>
          </div>
        )}
      </form>
    </AuthShell>
  )
}
