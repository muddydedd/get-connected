'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { TextField } from '@/components/ui/Field'
import { loginRequest } from '@/lib/auth-api'
import { isImplemented, prefetchFor } from '@/lib/navigation'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { ApiRequestError } from '@/lib/signup-api'
import { useSessionStore } from '@/stores/session'
import { AuthFooter, AuthHeading, AuthShell } from './AuthShell'
import { PasswordField } from './PasswordField'

interface LoginQa {
  handle?: string
  password?: string
  rememberMe?: boolean
}

/** Only same-origin paths may be used as a post-login destination. */
function safeNext(raw: string | null): string | null {
  if (!raw) return null
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return null
  if (raw.startsWith('/login') || raw.startsWith('/api/')) return null
  return raw
}

/**
 * Screen 03 - `/login` (Phase 07, P07.01).
 *
 * Case-insensitive complete `Name#TAG` + password, Remember me, password
 * visibility, the forgot-password link and the way to create an account.
 * Failures show the server's single generic message (unknown handle, wrong
 * password and throttled accounts are indistinguishable). On success the
 * server has already rotated in a fresh session cookie and ended any guest
 * identity; the store is updated and the member continues to the interim
 * account view (or a safe `?next=` destination).
 */
export function LoginForm() {
  const router = useRouter()
  const setSession = useSessionStore((state) => state.setSession)
  const [mounted, setMounted] = useState(false)
  const [qa, setQa] = useState<LoginQa | null>(null)
  const [handle, setHandle] = useState('')
  const [password, setPassword] = useState('')
  const [rememberMe, setRememberMe] = useState(true)
  const [fieldErrors, setFieldErrors] = useState<{ handle?: string; password?: string }>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  // Visual-QA fixture (reference 03): applied after hydration so the first
  // client render matches the server HTML.
  useEffect(() => {
    const fixture = readVisualQaFixture()?.auth?.login
    if (fixture) {
      setHandle(fixture.handle ?? '')
      setPassword(fixture.password ?? '')
      setRememberMe(fixture.rememberMe ?? true)
      setQa(fixture)
    }
    // Outcomes reported by the flows that hand back to this screen. The
    // resting form (reference 03, no query string) shows none of these.
    const params = new URLSearchParams(window.location.search)
    if (params.get('reset') === '1') {
      setNotice('Password reset. Log in with your new password.')
    } else if (params.get('logged-out') === '1') {
      setNotice('You have been logged out.')
    }
    setMounted(true)
  }, [])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingRef.current) return
    const nextErrors: { handle?: string; password?: string } = {}
    if (!handle.trim()) nextErrors.handle = 'Enter your Account ID'
    if (!password) nextErrors.password = 'Enter your password'
    setFieldErrors(nextErrors)
    setFormError(null)
    if (nextErrors.handle || nextErrors.password) return

    submittingRef.current = true
    setSubmitting(true)
    try {
      const result = await loginRequest({
        handle: handle.trim(),
        password,
        rememberMe,
      })
      // The password is no longer needed in component memory.
      setPassword('')
      // The login response already ended any guest identity server-side, so
      // no guest room can survive sign-in; the store now reflects a member.
      setSession({ role: 'member', user: result.user })
      const next = safeNext(new URLSearchParams(window.location.search).get('next'))
      router.replace(next ?? (isImplemented('/dashboard') ? '/dashboard' : '/account'))
      router.refresh()
    } catch (error) {
      if (error instanceof ApiRequestError) {
        if (error.status === 0) {
          setFormError('We couldn\u2019t reach the server. Check your connection and try again.')
        } else if (error.code === 'VALIDATION_ERROR') {
          setFormError('Enter your Account ID and password.')
        } else {
          // 401 generic failure, 429 throttling: show the API's own message.
          setFormError(error.message)
        }
      } else {
        setFormError('We couldn\u2019t log you in right now. Please try again.')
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
        aria-label="Log in"
        data-qa={qa ? 'fixture' : undefined}
      >
        <AuthHeading title="Welcome back" subtitle="Log in to find your friends and join a room." />
        {notice ? (
          <div className="signup__alert auth__notice" role="status">
            <small>{notice}</small>
          </div>
        ) : null}
        <div className="signup__body">
          <TextField
            id="login-handle"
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
            id="login-password"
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
          <div className="auth__row">
            <button
              type="button"
              role="checkbox"
              aria-checked={rememberMe}
              className="auth__remember"
              disabled={submitting}
              onClick={() => setRememberMe((value) => !value)}
            >
              <span className="auth__tick" aria-hidden="true">
                <PixelIcon name={rememberMe ? 'checkboxCheck' : 'checkbox'} size={18} />
              </span>
              <small>Remember me</small>
            </button>
            <Link
              className="auth__accent"
              href="/forgot-password"
              prefetch={prefetchFor('/forgot-password')}
            >
              <b>Forgot password?</b>
            </Link>
          </div>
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
          {submitting ? 'Logging in\u2026' : 'Log in'}
        </button>
        <AuthFooter prompt="New here?" href="/signup" linkLabel="Create an account" />
      </form>
    </AuthShell>
  )
}
