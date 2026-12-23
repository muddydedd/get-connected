'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { TextField } from '@/components/ui/Field'
import { createGuestRequest } from '@/lib/auth-api'
import { isImplemented } from '@/lib/navigation'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { validateNickname } from '@/lib/signup'
import { ApiRequestError } from '@/lib/signup-api'
import { useSessionStore } from '@/stores/session'
import { AuthFooter, AuthHeading, AuthShell } from './AuthShell'

/**
 * Screen 06 - `/guest` (Phase 07, P07.04).
 *
 * Only a nickname and the primary action: no university, gender, birthday or
 * other personal field, and no account is created. Submitting asks the API
 * for a random, expiring live-state guest identity delivered in a
 * browser-session HttpOnly cookie. After that the guest continues to room
 * selection when Phase 12 ships it, or to the truthful interim account view.
 */
export function GuestForm() {
  const router = useRouter()
  const setSession = useSessionStore((state) => state.setSession)
  const [mounted, setMounted] = useState(false)
  const [nickname, setNickname] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  useEffect(() => {
    const fixture = readVisualQaFixture()?.auth?.guest
    if (fixture) setNickname(fixture.nickname ?? '')
    setMounted(true)
  }, [])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingRef.current) return
    const nicknameError = validateNickname(nickname)
    setError(nicknameError)
    setFormError(null)
    if (nicknameError) return

    submittingRef.current = true
    setSubmitting(true)
    try {
      const result = await createGuestRequest(nickname.trim())
      setSession({ role: 'guest', guest: result.guest })
      router.replace(isImplemented('/rooms') ? '/rooms' : '/account')
      router.refresh()
    } catch (caught) {
      if (caught instanceof ApiRequestError) {
        if (caught.status === 0) {
          setFormError('We couldn\u2019t reach the server. Check your connection and try again.')
        } else if (caught.code === 'VALIDATION_ERROR') {
          setError('Pick a nickname between 2 and 20 characters.')
        } else {
          // Throttling (429) or an existing member session (409).
          setFormError(caught.message)
        }
      } else {
        setFormError('We couldn\u2019t start your guest session right now. Please try again.')
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <AuthShell ready={mounted}>
      <form className="signup__col" noValidate onSubmit={handleSubmit} aria-label="Pick a nickname">
        <AuthHeading
          title="Pick a nickname"
          subtitle={'This is how you\u2019ll appear to other students.'}
        />
        <div className="signup__body">
          <TextField
            id="guest-nickname"
            label="Guest nickname"
            name="nickname"
            leadingIcon="person"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="e.g. NightOwl"
            maxLength={20}
            value={nickname}
            error={error ?? undefined}
            disabled={submitting}
            onChange={(event) => {
              setNickname(event.target.value)
              setError(null)
              setFormError(null)
            }}
          />
          <div className="panel">
            <div className="u-row auth__guest-note">
              <span className="tile auth__tile">
                <PixelIcon name="ghost" size={21.6} />
              </span>
              <div className="auth__guest-copy">
                <b>One session only</b>
                <small>
                  Your nickname disappears when you leave. Sign up to add friends and unlock profile
                  effects.
                </small>
              </div>
            </div>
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
          {submitting ? 'Opening\u2026' : 'Choose a room'}
        </button>
        <AuthFooter prompt="New here?" href="/signup" linkLabel="Create an account" />
      </form>
    </AuthShell>
  )
}
