'use client'

import { useEffect, useRef, useState } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import type { SignupUniversityChoice, SignupVerification } from '@/lib/signup'
import { ApiRequestError, verifyStudentEmail } from '@/lib/signup-api'

/**
 * Student-email verification block on signup step 3 (post-handoff owner
 * feature).
 *
 * After the member chooses a university they sign in with the Google account
 * tied to their university email address. Google Identity Services hands the
 * browser a signed ID token (`credential`); this component posts it to
 * `POST /api/auth/google`, which checks the token and the email domain and
 * returns a short-lived verification ticket. Registration is refused without
 * that ticket.
 *
 * What it proves: the person controls a Google account on the university's
 * email domain. It is not an enrolment check against university records.
 *
 * The Google script is loaded only when needed (a client ID exists, a
 * university is chosen and no verification is held yet) and never in
 * visual-QA fixture mode.
 */

interface GoogleCredentialResponse {
  credential?: string
}

interface GoogleIdConfiguration {
  client_id: string
  callback: (response: GoogleCredentialResponse) => void
  ux_mode?: 'popup' | 'redirect'
  auto_select?: boolean
  cancel_on_tap_outside?: boolean
  context?: 'signin' | 'signup' | 'use'
  itp_support?: boolean
}

interface GoogleButtonOptions {
  type?: 'standard' | 'icon'
  theme?: 'outline' | 'filled_blue' | 'filled_black'
  size?: 'large' | 'medium' | 'small'
  text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin'
  shape?: 'rectangular' | 'pill' | 'circle' | 'square'
  logo_alignment?: 'left' | 'center'
  width?: number
}

interface GoogleIdentityApi {
  initialize(config: GoogleIdConfiguration): void
  renderButton(parent: HTMLElement, options: GoogleButtonOptions): void
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleIdentityApi } }
  }
}

const GIS_SCRIPT_ID = 'getconnected-google-gis'
const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client'
const GIS_LOAD_TIMEOUT_MS = 15_000

let gisPromise: Promise<GoogleIdentityApi> | null = null

function gisApi(): GoogleIdentityApi | null {
  return typeof window === 'undefined' ? null : (window.google?.accounts?.id ?? null)
}

/** Load Google Identity Services once; a failure can be retried later. */
function loadGis(): Promise<GoogleIdentityApi> {
  const ready = gisApi()
  if (ready) return Promise.resolve(ready)
  if (gisPromise) return gisPromise
  gisPromise = new Promise<GoogleIdentityApi>((resolve, reject) => {
    const script = document.createElement('script')
    let settled = false
    let timer = 0
    const fail = () => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      script.remove()
      gisPromise = null
      reject(new Error('Google sign-in could not be loaded'))
    }
    const succeed = () => {
      const api = gisApi()
      if (!api) {
        fail()
        return
      }
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      resolve(api)
    }
    timer = window.setTimeout(fail, GIS_LOAD_TIMEOUT_MS)
    script.id = GIS_SCRIPT_ID
    script.src = GIS_SCRIPT_SRC
    script.async = true
    script.defer = true
    script.addEventListener('load', succeed, { once: true })
    script.addEventListener('error', fail, { once: true })
    document.head.appendChild(script)
    // A stub script injected by tests may already expose the API.
    if (gisApi()) succeed()
  })
  return gisPromise
}

function verificationFailureMessage(error: unknown): string {
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case 'UNIVERSITY_EMAIL_MISMATCH':
      case 'ACCOUNT_EXISTS':
        return error.message
      case 'GOOGLE_NOT_CONFIGURED':
      case 'VERIFICATION_UNAVAILABLE':
        return 'Student email verification isn\u2019t available right now. Please try again later.'
      case 'GOOGLE_TOKEN_INVALID':
        return 'Google sign-in could not be verified. Please try again.'
      case 'RATE_LIMITED':
      case 'TOO_MANY_REQUESTS':
        return 'Too many verification attempts. Wait a moment and try again.'
      default:
        if (error.status === 0) {
          return 'We couldn\u2019t reach the server. Check your connection and try again.'
        }
        if (error.status === 429) {
          return 'Too many verification attempts. Wait a moment and try again.'
        }
        if (error.status === 503) {
          return 'Student email verification isn\u2019t available right now. Please try again later.'
        }
        if (error.status === 401) return 'Google sign-in could not be verified. Please try again.'
        return 'We couldn\u2019t verify your student email right now. Please try again.'
    }
  }
  return 'We couldn\u2019t verify your student email right now. Please try again.'
}

const UNAVAILABLE_COPY =
  'Student email verification isn\u2019t available right now. Please try again later.'
const SCRIPT_FAILURE_COPY =
  'Google sign-in could not be loaded. Check your connection or any content blocker, then try again.'

export interface GoogleVerifyProps {
  /** Google OAuth web client ID from the server, or null when not configured. */
  clientId: string | null
  university: Pick<SignupUniversityChoice, 'slug' | 'name' | 'shortName'> | null
  /** Verification held for the current university, if any. */
  verification: SignupVerification | null
  /**
   * True in visual-QA fixture mode: no Google script is ever loaded. A
   * fixture-supplied `verification` shows the verified state; without one the
   * block shows a static placeholder.
   */
  fixtureMode?: boolean
  disabled?: boolean
  /** Validation or server error for this field, owned by the signup flow. */
  error?: string
  onVerified(verification: SignupVerification): void
  onReset(): void
}

export function GoogleVerify({
  clientId,
  university,
  verification,
  fixtureMode = false,
  disabled = false,
  error,
  onVerified,
  onReset,
}: GoogleVerifyProps) {
  const buttonRef = useRef<HTMLDivElement | null>(null)
  const onVerifiedRef = useRef(onVerified)
  const busyRef = useRef(false)
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'verifying'>('idle')
  const [failure, setFailure] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)

  useEffect(() => {
    onVerifiedRef.current = onVerified
  }, [onVerified])

  const universitySlug = university?.slug ?? null

  useEffect(() => {
    if (verification || fixtureMode || !clientId || !universitySlug) {
      setPhase('idle')
      setFailure(null)
      return
    }
    let cancelled = false
    setPhase('loading')
    setFailure(null)
    const slug = universitySlug

    const verify = async (credential: string | undefined) => {
      if (cancelled || busyRef.current) return
      if (!credential) {
        setFailure('Google did not return a sign-in. Please try again.')
        return
      }
      busyRef.current = true
      setPhase('verifying')
      setFailure(null)
      try {
        const result = await verifyStudentEmail({ credential, universitySlug: slug })
        if (cancelled) return
        onVerifiedRef.current({
          ticket: result.ticket,
          email: result.email,
          universitySlug: result.university.slug,
          expiresAt: result.expiresAt,
        })
      } catch (caught) {
        if (cancelled) return
        setFailure(verificationFailureMessage(caught))
      } finally {
        busyRef.current = false
        if (!cancelled) setPhase((current) => (current === 'verifying' ? 'ready' : current))
      }
    }

    loadGis()
      .then((api) => {
        if (cancelled) return
        const target = buttonRef.current
        if (!target) return
        target.replaceChildren()
        api.initialize({
          client_id: clientId,
          callback: (response) => {
            void verify(response.credential)
          },
          ux_mode: 'popup',
          auto_select: false,
          cancel_on_tap_outside: true,
          context: 'signup',
          itp_support: true,
        })
        const available = target.clientWidth || 400
        api.renderButton(target, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          text: 'continue_with',
          shape: 'rectangular',
          logo_alignment: 'center',
          width: Math.max(200, Math.min(400, Math.floor(available))),
        })
        setPhase('ready')
      })
      .catch(() => {
        if (cancelled) return
        setPhase('idle')
        setFailure(SCRIPT_FAILURE_COPY)
      })

    return () => {
      cancelled = true
      const target = buttonRef.current
      if (target) target.replaceChildren()
    }
  }, [clientId, universitySlug, verification, fixtureMode, retryToken])

  const verified = verification
  const state = verified
    ? 'done'
    : !university
      ? 'empty'
      : fixtureMode
        ? 'fixture'
        : clientId
          ? phase === 'verifying'
            ? 'verifying'
            : 'ready'
          : 'unavailable'
  const shownEmail = verified?.email ?? null
  const showNode =
    error ??
    (verified || !university || clientId || fixtureMode ? null : UNAVAILABLE_COPY) ??
    failure
  const busy = phase === 'loading' || phase === 'verifying'

  return (
    <section
      id="signup-verify"
      className="signup__verify"
      aria-labelledby="signup-verify-title"
      data-state={state}
      aria-busy={busy || undefined}
      tabIndex={-1}
    >
      <div className="signup__verify-head">
        <PixelIcon name="shield" size={19} />
        <b id="signup-verify-title">Verify your student email</b>
        {state === 'done' ? (
          <span className="signup__verify-badge" aria-hidden="true">
            <PixelIcon name="check" size={16} />
          </span>
        ) : null}
      </div>

      {state === 'done' && shownEmail ? (
        <div className="signup__verify-done">
          <span className="signup__verify-copy">
            <b>Verified with Google</b>
            <small>{shownEmail}</small>
          </span>
          {fixtureMode ? null : (
            <button
              type="button"
              className="signup__textlink signup__verify-change"
              disabled={disabled}
              onClick={() => {
                setFailure(null)
                onReset()
              }}
            >
              <span className="red">
                <small>Use a different account</small>
              </span>
            </button>
          )}
        </div>
      ) : (
        <>
          <small className="signup__verify-hint">
            {university
              ? `Sign in with the Google account for your ${university.shortName || university.name} student email. This confirms you control a university email address; it does not check your enrolment or student ID.`
              : 'Choose your university first, then verify it with your university Google account. Accounts can\u2019t be created without this step.'}
          </small>
          {university && clientId && !fixtureMode ? (
            <div
              ref={buttonRef}
              className="signup__verify-button"
              data-hidden={phase === 'verifying' ? 'true' : undefined}
              aria-hidden={phase === 'verifying' ? true : undefined}
            />
          ) : null}
          {fixtureMode && university ? (
            <div className="signup__verify-placeholder" aria-hidden="true">
              <span className="btn ghost wide" role="presentation">
                Verify with Google
              </span>
            </div>
          ) : null}
          {phase === 'verifying' ? (
            <small className="signup__verify-status" role="status">
              {'Checking your university email\u2026'}
            </small>
          ) : null}
          {!fixtureMode && failure && phase === 'idle' && university && clientId ? (
            <button
              type="button"
              className="signup__textlink signup__verify-retry"
              disabled={disabled}
              onClick={() => setRetryToken((value) => value + 1)}
            >
              <span className="red">
                <small>Try loading Google sign-in again</small>
              </span>
            </button>
          ) : null}
        </>
      )}

      {showNode ? (
        <span className="field__error signup__verify-error" role="alert">
          {showNode}
        </span>
      ) : null}
    </section>
  )
}
