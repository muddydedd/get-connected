'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { TextField } from '@/components/ui/Field'
import { resetPasswordRequest } from '@/lib/auth-api'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { validateConfirmPassword, validatePassword } from '@/lib/signup'
import { ApiRequestError } from '@/lib/signup-api'
import { AuthFooter, AuthHeading, AuthShell } from './AuthShell'
import { PasswordField } from './PasswordField'

const PROTECTION_NOTE =
  'Your saved details can\u2019t reset your password on their own. An unused recovery code from sign-up proves it\u2019s really you.'

/**
 * Screen 05 - `/reset-password` (Phase 07, P07.02/P07.03).
 *
 * Shown after the identity check issued the one-use reset session cookie
 * (HttpOnly, SameSite=Strict, path `/api/auth`, 10 minutes). A real reset
 * needs BOTH that session and one unused recovery code from sign-up. The
 * protection note explains why the code is required: it is always attached
 * to the code field through `aria-describedby`, and is revealed visually
 * while the field is focused or after a failed attempt, so the resting form
 * keeps the approved 05 composition.
 */
export function ResetPasswordForm() {
  const router = useRouter()
  const [mounted, setMounted] = useState(false)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [codeFocused, setCodeFocused] = useState(false)
  const [errors, setErrors] = useState<{ code?: string; password?: string; confirm?: string }>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [expired, setExpired] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  useEffect(() => {
    const fixture = readVisualQaFixture()?.auth?.reset
    if (fixture) {
      setCode(fixture.code ?? '')
      setPassword(fixture.password ?? '')
      setConfirm(fixture.confirmPassword ?? fixture.password ?? '')
    }
    setMounted(true)
  }, [])

  function clearError(field: 'code' | 'password' | 'confirm') {
    setErrors((current) => ({ ...current, [field]: undefined }))
    setFormError(null)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingRef.current) return
    const next: { code?: string; password?: string; confirm?: string } = {}
    if (!code.trim()) next.code = 'Enter one of your recovery codes'
    const passwordError = validatePassword(password)
    if (passwordError) next.password = passwordError
    const confirmError = validateConfirmPassword(password, confirm)
    if (confirmError) next.confirm = confirmError
    setErrors(next)
    setFormError(null)
    if (next.code || next.password || next.confirm) return

    submittingRef.current = true
    setSubmitting(true)
    try {
      await resetPasswordRequest({ code: code.trim(), password })
      // Secrets leave component memory; old sessions are already revoked.
      setCode('')
      setPassword('')
      setConfirm('')
      router.replace('/login?reset=1')
    } catch (error) {
      if (error instanceof ApiRequestError) {
        if (error.status === 0) {
          setFormError('We couldn\u2019t reach the server. Check your connection and try again.')
        } else if (error.code === 'VALIDATION_ERROR') {
          setFormError('Check the code and your new password, then try again.')
        } else {
          setFormError(error.message)
          if (error.message.includes('reset session has expired')) setExpired(true)
        }
      } else {
        setFormError('We couldn\u2019t reset your password right now. Please try again.')
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const noteVisible =
    codeFocused || code.trim().length > 0 || Boolean(errors.code) || Boolean(formError)

  return (
    <AuthShell ready={mounted}>
      <form
        className="signup__col"
        noValidate
        onSubmit={handleSubmit}
        aria-label="Reset your password"
      >
        <AuthHeading
          title="Reset your password"
          subtitle="Use a saved recovery code and choose a new password."
        />
        <div className="signup__body">
          <div className="auth__field-block">
            <TextField
              id="reset-code"
              label="One-time recovery code"
              name="recovery-code"
              leadingIcon="key"
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Enter your code"
              maxLength={24}
              value={code}
              error={errors.code}
              disabled={submitting}
              aria-describedby="reset-code-note"
              onChange={(event) => {
                setCode(event.target.value)
                clearError('code')
              }}
              onFocus={() => setCodeFocused(true)}
              onBlur={() => setCodeFocused(false)}
            />
            <small
              id="reset-code-note"
              className={noteVisible ? 'auth__note' : 'auth__note sr-only'}
            >
              {PROTECTION_NOTE}
            </small>
          </div>
          <PasswordField
            id="reset-password"
            label="Password"
            name="new-password"
            toggleLabel="password"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            maxLength={128}
            value={password}
            error={errors.password}
            disabled={submitting}
            onChange={(event) => {
              setPassword(event.target.value)
              clearError('password')
              clearError('confirm')
            }}
          />
          <PasswordField
            id="reset-confirm"
            label="Confirm new password"
            name="confirm-password"
            toggleLabel="confirm new password"
            autoComplete="new-password"
            placeholder="Re-enter your new password"
            maxLength={128}
            value={confirm}
            error={errors.confirm}
            disabled={submitting}
            onChange={(event) => {
              setConfirm(event.target.value)
              clearError('confirm')
            }}
          />
        </div>
        {formError ? (
          <div className="signup__alert" role="alert">
            <small>{formError}</small>
            {expired ? (
              <small>
                <Link className="auth__accent" href="/forgot-password" prefetch={false}>
                  <b>Start again from Forgot password</b>
                </Link>
              </small>
            ) : null}
          </div>
        ) : null}
        <button
          type="submit"
          className="btn main wide big"
          disabled={submitting}
          aria-busy={submitting || undefined}
        >
          {submitting ? 'Resetting\u2026' : 'Reset password'}
        </button>
        <AuthFooter prompt="Already have an account?" href="/login" linkLabel="Log in" />
      </form>
    </AuthShell>
  )
}
