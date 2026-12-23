'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { SignupCombobox } from '@/components/signup/SignupCombobox'
import { TextField } from '@/components/ui/Field'
import { verifyRecoveryRequest } from '@/lib/auth-api'
import { readVisualQaFixture, type AuthQaFixture } from '@/lib/qa-fixture'
import { parseDateOfBirthText } from '@/lib/signup'
import { ApiRequestError } from '@/lib/signup-api'
import { useCatalogSearch, type SearchOption } from '@/lib/use-signup-catalog'
import { AuthFooter, AuthHeading, AuthShell } from './AuthShell'

const PROTECTION_NOTE =
  'These details can\u2019t reset your password on their own. Next you\u2019ll enter an unused recovery code from sign-up, which only you hold.'

interface FieldErrors {
  handle?: string
  dateOfBirth?: string
  university?: string
  recoveryAnswer?: string
}

/**
 * Screen 04 - `/forgot-password` (Phase 07, P07.02/P07.03).
 *
 * Collects the four sign-up details: complete Account ID, date of birth,
 * university and the normalized favourite-food answer. A match only issues a
 * short-lived one-use reset session (HttpOnly, scoped to `/api/auth`); it
 * never signs the visitor in and never changes the password by itself, so
 * these four guessable answers cannot take over an account. Every mismatch
 * shows the same message.
 */
export function ForgotPasswordForm() {
  const router = useRouter()
  const [mounted, setMounted] = useState(false)
  const [qa, setQa] = useState<AuthQaFixture['forgot'] | null>(null)
  const [handle, setHandle] = useState('')
  const [dobText, setDobText] = useState('')
  const [universityQuery, setUniversityQuery] = useState('')
  const [university, setUniversity] = useState<SearchOption | null>(null)
  const [universityOpen, setUniversityOpen] = useState(false)
  const [answer, setAnswer] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [protectionVisible, setProtectionVisible] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  useEffect(() => {
    const fixture = readVisualQaFixture()?.auth?.forgot
    if (fixture) {
      setHandle(fixture.handle ?? '')
      setDobText(fixture.dateOfBirthText ?? '')
      if (fixture.university) {
        setUniversity({ value: fixture.university.slug, label: fixture.university.label })
        setUniversityQuery(fixture.university.label)
      }
      setAnswer(fixture.answer ?? '')
      setQa(fixture)
    }
    setMounted(true)
  }, [])

  const fixtureOptions = useMemo<SearchOption[] | null>(() => {
    if (!qa) return null
    const options = qa.universityOptions ?? (qa.university ? [qa.university] : [])
    return options.map((option) => {
      const city = 'city' in option ? option.city : undefined
      return {
        value: option.slug,
        label: option.label,
        ...(city ? { meta: city } : {}),
      }
    })
  }, [qa])

  const search = useCatalogSearch(
    'universities',
    universityQuery,
    mounted && !qa && universityOpen,
    fixtureOptions,
  )

  function clearError(field: keyof FieldErrors) {
    setErrors((current) => ({ ...current, [field]: undefined }))
    setFormError(null)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingRef.current) return
    const next: FieldErrors = {}
    if (!handle.trim()) next.handle = 'Enter your Account ID'
    const dateOfBirth = parseDateOfBirthText(dobText)
    if (!dobText.trim()) next.dateOfBirth = 'Enter your date of birth'
    else if (!dateOfBirth) next.dateOfBirth = 'Enter a real date of birth, like 14 August 2003.'
    if (!university) next.university = 'Choose your university'
    if (!answer.trim()) next.recoveryAnswer = 'Enter your answer'
    setErrors(next)
    setFormError(null)
    if (next.handle || next.dateOfBirth || next.university || next.recoveryAnswer) return
    if (!dateOfBirth || !university) return

    submittingRef.current = true
    setSubmitting(true)
    try {
      await verifyRecoveryRequest({
        handle: handle.trim(),
        dateOfBirth,
        universitySlug: university.value,
        recoveryAnswer: answer.trim(),
      })
      router.push('/reset-password')
    } catch (error) {
      if (error instanceof ApiRequestError) {
        if (error.status === 0) {
          setFormError('We couldn\u2019t reach the server. Check your connection and try again.')
        } else if (error.code === 'VALIDATION_ERROR') {
          setFormError('Check the details above and try again.')
        } else {
          // 401 generic mismatch and 429 throttling both come from the API.
          setFormError(error.message)
        }
      } else {
        setFormError('We couldn\u2019t check those details right now. Please try again.')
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
        aria-label="Find your account"
      >
        <AuthHeading
          title="Find your account"
          subtitle="Enter the details you used when you signed up."
        />
        <div className="signup__body">
          <TextField
            id="forgot-handle"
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
            error={errors.handle}
            disabled={submitting}
            onChange={(event) => {
              setHandle(event.target.value)
              clearError('handle')
            }}
          />
          <TextField
            id="forgot-dob"
            label="Date of birth"
            name="date-of-birth"
            leadingIcon="calendar"
            autoComplete="bday"
            placeholder="14 August 2003"
            value={dobText}
            error={errors.dateOfBirth}
            disabled={submitting}
            onChange={(event) => {
              setDobText(event.target.value)
              clearError('dateOfBirth')
            }}
          />
          <SignupCombobox
            id="forgot-university"
            label="University"
            icon="campus"
            value={universityQuery}
            onValueChange={(text) => {
              setUniversityQuery(text)
              if (university && text !== university.label) setUniversity(null)
              clearError('university')
            }}
            options={search.options}
            selectedValue={university?.value ?? null}
            onSelect={(option) => {
              setUniversity(option)
              setUniversityQuery(option.label)
              clearError('university')
            }}
            open={universityOpen}
            onOpenChange={setUniversityOpen}
            loading={search.loading}
            failed={search.error}
            onRetry={search.retry}
            emptyText="No university matches that name."
            placeholder="Start typing your university"
            error={errors.university}
            disabled={submitting}
          />
          <TextField
            id="forgot-answer"
            label="What is your favorite food?"
            name="recovery-answer"
            leadingIcon="food"
            autoComplete="off"
            placeholder="Your answer"
            maxLength={80}
            containerClassName="auth__answer-field"
            value={answer}
            error={errors.recoveryAnswer}
            disabled={submitting}
            onChange={(event) => {
              setAnswer(event.target.value)
              clearError('recoveryAnswer')
            }}
          />
        </div>
        <small
          id="forgot-protection"
          className={protectionVisible || formError ? 'auth__note' : 'auth__note sr-only'}
        >
          {PROTECTION_NOTE}
        </small>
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
          aria-describedby="forgot-protection"
          onFocus={() => setProtectionVisible(true)}
        >
          {submitting ? 'Checking\u2026' : 'Verify details'}
        </button>
        <AuthFooter prompt="Already have an account?" href="/login" linkLabel="Log in" />
      </form>
    </AuthShell>
  )
}
