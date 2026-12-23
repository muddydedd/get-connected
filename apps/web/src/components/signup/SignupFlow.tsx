'use client'

import Link from 'next/link'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import {
  passwordStrength,
  type Gender,
  type RegisterMajor,
  type RegisterResponse,
} from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { StagedLink } from '@/components/public/StagedLink'
import { Header } from '@/components/shell/Header'
import { GoogleVerify } from '@/components/signup/GoogleVerify'
import { InterestHobbyEditor } from '@/components/signup/InterestHobbyEditor'
import { SignupCombobox } from '@/components/signup/SignupCombobox'
import { SignupComplete } from '@/components/signup/SignupComplete'
import { UniversityRequestDialog } from '@/components/signup/UniversityRequestDialog'
import { TextField } from '@/components/ui/Field'
import { prefetchFor } from '@/lib/navigation'
import { readVisualQaFixture, type SignupQaFixture } from '@/lib/qa-fixture'
import {
  SIGNUP_STEP_COPY,
  SIGNUP_STEP_COUNT,
  UNIVERSITY_REQUEST_LABEL,
  ageLine,
  emptySignupDraft,
  evaluateDateOfBirth,
  formatDateOfBirth,
  mapServerIssues,
  parseDateOfBirthText,
  toRegisterRequest,
  validateCustomMajor,
  validateStep1,
  validateStep2,
  validateStep3,
  validateStep5,
  type FieldErrors,
  type MajorState,
  type SignupDraft,
  type SignupField,
  type SignupStep,
  type SignupUniversityChoice,
  type SignupVerification,
} from '@/lib/signup'
import { ApiRequestError, registerAccount } from '@/lib/signup-api'
import { useCatalogSearch, useSignupCatalogs, type SearchOption } from '@/lib/use-signup-catalog'

const SEGMENTS = [1, 2, 3, 4, 5, 6] as const
const STRENGTH_BARS = [0, 1, 2, 3] as const
const CUSTOM_MAJOR_PREFIX = 'custom:'
/**
 * Visual-QA fixture verification (isolated captures only). It is never sent to
 * the API: fixture mode never talks to the network.
 */
const QA_VERIFICATION_TICKET = 'qa-fixture-verification-ticket'
const QA_VERIFICATION_EXPIRES_AT = '2099-01-01T00:00:00.000Z'

const FOCUS_ORDER: Readonly<Record<SignupStep, readonly SignupField[]>> = {
  1: ['nickname', 'password', 'confirmPassword'],
  2: ['gender', 'dateOfBirth'],
  3: ['university', 'verification', 'major'],
  4: ['interests', 'hobbies'],
  5: ['recoveryAnswer', 'acceptedTerms'],
  6: ['form'],
}

const FOCUS_IDS: Partial<Record<SignupField, string>> = {
  nickname: 'signup-nickname',
  password: 'signup-password',
  confirmPassword: 'signup-confirm',
  gender: 'signup-gender-male',
  dateOfBirth: 'signup-dob',
  university: 'signup-university',
  verification: 'signup-verify',
  major: 'signup-major',
  recoveryAnswer: 'signup-answer',
  acceptedTerms: 'signup-terms',
}

const STEP_OF_FIELD: Partial<Record<SignupField, SignupStep>> = {
  nickname: 1,
  password: 1,
  confirmPassword: 1,
  gender: 2,
  dateOfBirth: 2,
  university: 3,
  verification: 3,
  major: 3,
  interests: 4,
  hobbies: 4,
  recoveryAnswer: 5,
  acceptedTerms: 5,
  form: 5,
}

const DOB_HINT = 'Use DD Month YYYY, for example 14 August 2003.'

interface StepErrorBag {
  readonly nickname?: string
  readonly password?: string
  readonly confirmPassword?: string
  readonly gender?: string
  readonly dateOfBirth?: string
  readonly university?: string
  readonly verification?: string
  readonly major?: string
  readonly recoveryAnswer?: string
  readonly acceptedTerms?: string
  readonly form?: string
}

function asFieldErrors(bag: StepErrorBag): FieldErrors {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(bag)) {
    if (value) next[key] = value
  }
  return next as FieldErrors
}

function hasErrors(errors: FieldErrors): boolean {
  return Object.values(errors).some((value) => typeof value === 'string' && value.length > 0)
}

function earliestStep(errors: FieldErrors): SignupStep | null {
  let earliest: SignupStep | null = null
  for (const [field, message] of Object.entries(errors)) {
    if (!message) continue
    const step = STEP_OF_FIELD[field as SignupField]
    if (step && (earliest === null || step < earliest)) earliest = step
  }
  return earliest
}

function focusAfterPaint(id: string) {
  if (typeof window === 'undefined') return
  window.setTimeout(() => {
    const element = document.getElementById(id)
    if (element instanceof HTMLElement) element.focus()
  }, 0)
}

function scrollToTop() {
  if (typeof window !== 'undefined' && window.scrollY > 0) {
    window.scrollTo({ top: 0 })
  }
}

/** Build the draft from a visual-QA fixture (isolated captures only). */
function draftFromFixture(fixture: SignupQaFixture): SignupDraft {
  const draft = emptySignupDraft()
  draft.nickname = fixture.nickname ?? ''
  draft.password = fixture.password ?? ''
  draft.confirmPassword = fixture.confirmPassword ?? fixture.password ?? ''
  // The reference rest state has no strength meter; the meter follows real
  // typing, so a fixture-filled password is not marked as typed.
  draft.passwordTouched = false
  draft.gender = fixture.gender ?? null
  if (fixture.dateOfBirth) {
    draft.dobIso = fixture.dateOfBirth
    draft.dobInput = fixture.dateOfBirthText ?? formatDateOfBirth(fixture.dateOfBirth)
  } else if (fixture.dateOfBirthText) {
    draft.dobInput = fixture.dateOfBirthText
  }
  draft.university = fixture.university
    ? {
        slug: fixture.university.slug,
        name: fixture.university.name,
        shortName: fixture.university.shortName,
        label: fixture.university.label,
      }
    : null
  // A fixture can pre-verify the member so step 3 captures the verified state
  // without loading the Google script.
  draft.verification =
    fixture.university && fixture.verifiedEmail
      ? {
          ticket: QA_VERIFICATION_TICKET,
          email: fixture.verifiedEmail,
          universitySlug: fixture.university.slug,
          expiresAt: QA_VERIFICATION_EXPIRES_AT,
        }
      : null
  const major = fixture.major
  if (major) {
    draft.major =
      fixture.majorIsCustom || !major.slug
        ? { kind: 'custom', name: major.name }
        : { kind: 'catalog', slug: major.slug, name: major.name }
  }
  draft.interests = [...(fixture.interests ?? [])]
  draft.hobbies = (fixture.hobbies ?? []).map((hobby) => ({ key: hobby.key, tag: hobby.tag }))
  draft.recoveryAnswer = fixture.recoveryAnswer ?? ''
  draft.acceptedTerms = fixture.acceptedTerms ?? false
  return draft
}

function toRegisterMajor(major: MajorState): RegisterMajor {
  return major.kind === 'catalog'
    ? { kind: 'catalog', slug: major.slug }
    : { kind: 'custom', name: major.name }
}

/**
 * Six-step signup journey (Phase 06; references 02 and 40-44).
 *
 * State lives in React memory only: nothing is written to localStorage,
 * sessionStorage, cookies or the URL, so closing the tab discards an
 * unfinished draft. Passwords are never sent until the final "Create
 * account" step, and they are cleared from memory as soon as the account
 * exists or the member navigates back to step 1.
 *
 * Post-handoff owner feature: step 3 requires Google student-email
 * verification (`googleClientId`, read by the server page from
 * GOOGLE_CLIENT_ID) before the member can continue. The verification is tied
 * to the selected university and discarded when that selection changes.
 */
export interface SignupFlowProps {
  /** Google OAuth web client ID, or null when student verification is not configured. */
  googleClientId?: string | null
}

export function SignupFlow({ googleClientId = null }: SignupFlowProps = {}) {
  const [mounted, setMounted] = useState(false)
  const [qa, setQa] = useState<SignupQaFixture | null>(null)
  const [step, setStep] = useState<SignupStep>(1)
  const [draft, setDraft] = useState<SignupDraft>(emptySignupDraft)
  const [errors, setErrors] = useState<FieldErrors>({})

  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [dobTouched, setDobTouched] = useState(false)

  const [universityQuery, setUniversityQuery] = useState('')
  const [universityOpen, setUniversityOpen] = useState(false)
  const [majorQuery, setMajorQuery] = useState('')
  const [majorOpen, setMajorOpen] = useState(false)
  const [requestOpen, setRequestOpen] = useState(false)

  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [result, setResult] = useState<RegisterResponse | null>(null)

  const visibleStep: SignupStep = step === 6 && !result ? 1 : step
  const copy = SIGNUP_STEP_COPY[visibleStep]

  // Visual-QA fixture (absent for real visitors): applied after hydration so
  // the first client render matches the server HTML.
  useEffect(() => {
    const fixture = readVisualQaFixture()?.signup
    if (fixture) {
      const next = draftFromFixture(fixture)
      setDraft(next)
      setStep(fixture.step)
      setResult(fixture.result ?? null)
      if (fixture.university) setUniversityQuery(fixture.university.label)
      if (fixture.major) setMajorQuery(fixture.major.name)
      setQa(fixture)
    }
    setMounted(true)
  }, [])

  const catalogEnabled = mounted && !qa && visibleStep >= 4
  const catalogs = useSignupCatalogs(catalogEnabled, qa)

  const fixtureUniversities = useMemo<SearchOption[] | null>(() => {
    if (!qa) return null
    return qa.university ? [{ value: qa.university.slug, label: qa.university.label }] : []
  }, [qa])

  const fixtureMajors = useMemo<SearchOption[] | null>(() => {
    if (!qa) return null
    return qa.major && qa.major.slug ? [{ value: qa.major.slug, label: qa.major.name }] : []
  }, [qa])

  const universitySearch = useCatalogSearch(
    'universities',
    universityQuery,
    mounted && !qa && universityOpen && visibleStep === 3,
    fixtureUniversities,
  )
  const majorSearch = useCatalogSearch(
    'majors',
    majorQuery,
    mounted && !qa && majorOpen && visibleStep === 3,
    fixtureMajors,
  )

  const majorOptions = useMemo<SearchOption[]>(() => {
    const base = [...majorSearch.options]
    const custom = validateCustomMajor(majorQuery)
    if (custom.ok) {
      const lowered = custom.name.toLocaleLowerCase('en-US')
      const exists = base.some((option) => option.label.toLocaleLowerCase('en-US') === lowered)
      if (!exists) {
        base.push({
          value: `${CUSTOM_MAJOR_PREFIX}${custom.name}`,
          label: custom.name,
          meta: 'Custom department or major',
        })
      }
    }
    return base
  }, [majorSearch.options, majorQuery])

  const clearError = useCallback((field: SignupField) => {
    setErrors((previous) => {
      if (!previous[field]) return previous
      const next = { ...previous }
      delete next[field]
      return next
    })
    if (field === 'form') setSubmitError(null)
  }, [])

  function advance(next: SignupStep) {
    setErrors({})
    setSubmitError(null)
    setStep(next)
    scrollToTop()
  }

  function failStep(target: SignupStep, next: FieldErrors) {
    setErrors(next)
    if (step !== target) setStep(target)
    const field = FOCUS_ORDER[target].find((candidate) => next[candidate])
    const id = field ? FOCUS_IDS[field] : undefined
    if (id) focusAfterPaint(id)
  }

  function goBack() {
    if (visibleStep <= 1 || visibleStep >= 6) return
    const previous = (visibleStep - 1) as SignupStep
    setErrors({})
    setSubmitError(null)
    setStep(previous)
    if (previous === 1) {
      // A password never travels back to step 1: the member re-enters it.
      setDraft((current) => ({
        ...current,
        password: '',
        confirmPassword: '',
        passwordTouched: false,
      }))
      setShowPassword(false)
      setShowConfirm(false)
    }
    scrollToTop()
  }

  function handleUniversityText(text: string) {
    setUniversityQuery(text)
    setDraft((current) => {
      if (!current.university || text === current.university.label) return current
      // The university changed: any student-email verification belonged to
      // the previous university and must not survive.
      return { ...current, university: null, verification: null }
    })
    clearError('university')
    clearError('verification')
  }

  function handleUniversitySelect(option: SearchOption) {
    // The combobox labels are "Name (SHORT)" and the option value is the slug.
    const match = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(option.label)
    const choice: SignupUniversityChoice = {
      slug: option.value,
      name: match ? (match[1] as string) : option.label,
      shortName: match ? (match[2] as string) : option.label,
      label: option.label,
    }
    setDraft((current) => ({
      ...current,
      university: choice,
      // Keep a verification only when it was issued for this same university.
      verification:
        current.university?.slug === choice.slug &&
        current.verification?.universitySlug === choice.slug
          ? current.verification
          : null,
    }))
    setUniversityQuery(option.label)
    clearError('university')
    clearError('verification')
  }

  const handleVerified = useCallback(
    (verification: SignupVerification) => {
      setDraft((current) =>
        current.university && current.university.slug === verification.universitySlug
          ? { ...current, verification }
          : current,
      )
      clearError('verification')
    },
    [clearError],
  )

  const handleVerificationReset = useCallback(() => {
    setDraft((current) => ({ ...current, verification: null }))
    clearError('verification')
  }, [clearError])

  function handleMajorText(text: string) {
    setMajorQuery(text)
    setDraft((current) =>
      current.major && text !== current.major.name ? { ...current, major: null } : current,
    )
    clearError('major')
  }

  function handleMajorSelect(option: SearchOption) {
    if (option.value.startsWith(CUSTOM_MAJOR_PREFIX)) {
      const name = option.value.slice(CUSTOM_MAJOR_PREFIX.length)
      setDraft((current) => ({ ...current, major: { kind: 'custom', name } }))
      setMajorQuery(name)
    } else {
      setDraft((current) => ({
        ...current,
        major: { kind: 'catalog', slug: option.value, name: option.label },
      }))
      setMajorQuery(option.label)
    }
    clearError('major')
  }

  async function createAccount() {
    if (submittingRef.current) return
    // Re-check every step with the current time: a birthday may have rolled
    // over since step 2, and the server re-checks the age anyway.
    const now = new Date()
    const step1 = asFieldErrors(validateStep1(draft))
    const step2 = asFieldErrors(
      validateStep2({ gender: draft.gender, dobInput: draft.dobInput }, now),
    )
    const step3 = asFieldErrors(
      validateStep3({
        university: draft.university,
        major: draft.major,
        majorQuery,
        verification: draft.verification,
      }),
    )
    const step5 = asFieldErrors(validateStep5(draft))
    const all: FieldErrors = { ...step1, ...step2, ...step3, ...step5 }
    setDobTouched(true)

    if (hasErrors(all)) {
      failStep(earliestStep(all) ?? 5, all)
      return
    }

    const gender = draft.gender as Gender
    const university = draft.university as SignupUniversityChoice
    const verification = draft.verification as SignupVerification
    const major = draft.major as MajorState
    const dateOfBirth = parseDateOfBirthText(draft.dobInput)
    if (!dateOfBirth) {
      failStep(2, { dateOfBirth: 'Enter a real date of birth, like 14 August 2003.' })
      return
    }

    const payload = toRegisterRequest(draft, {
      gender,
      dateOfBirth,
      universitySlug: university.slug,
      major: toRegisterMajor(major),
      verificationTicket: verification.ticket,
    })

    submittingRef.current = true
    setSubmitting(true)
    setErrors({})
    setSubmitError(null)
    try {
      const response = await registerAccount(payload)
      setResult(response)
      // The account exists: drop the secrets from component memory.
      setDraft((current) => ({
        ...current,
        password: '',
        confirmPassword: '',
        passwordTouched: false,
        recoveryAnswer: '',
      }))
      setShowPassword(false)
      setShowConfirm(false)
      setStep(6)
      scrollToTop()
    } catch (error) {
      if (error instanceof ApiRequestError) {
        if (error.code === 'ACCOUNT_EXISTS') {
          // The verified university email or Google account already has a
          // member account. Drop the verification so another Google account
          // can be used for this university.
          setDraft((current) => ({ ...current, verification: null }))
          failStep(3, { verification: error.message })
          scrollToTop()
        } else if (error.code === 'VERIFICATION_REQUIRED') {
          // The ticket expired or no longer matches (for example the member
          // waited longer than the ticket lifetime): verify again.
          setDraft((current) => ({ ...current, verification: null }))
          failStep(3, {
            verification:
              error.message ||
              'Your student email verification expired. Verify your student email again.',
          })
          scrollToTop()
        } else if (error.status === 400 && error.issues.length > 0) {
          const mapped = mapServerIssues(error.issues)
          setErrors(mapped.errors)
          if (mapped.errors.form) setSubmitError(mapped.errors.form)
          if (mapped.step < 5) {
            setDobTouched(true)
            setStep(mapped.step)
          }
        } else if (error.status === 0) {
          setSubmitError('We couldn\u2019t reach the server. Check your connection and try again.')
        } else {
          setSubmitError(
            'We couldn\u2019t create your account right now. Nothing was saved; please try again.',
          )
        }
      } else {
        setSubmitError('Something went wrong while creating your account. Please try again.')
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingRef.current) return
    if (visibleStep === 1) {
      const next = asFieldErrors(validateStep1(draft))
      if (hasErrors(next)) {
        failStep(1, next)
        return
      }
      advance(2)
      return
    }
    if (visibleStep === 2) {
      setDobTouched(true)
      const next = asFieldErrors(
        validateStep2({ gender: draft.gender, dobInput: draft.dobInput }, new Date()),
      )
      if (hasErrors(next)) {
        failStep(2, next)
        return
      }
      const iso = draft.dobIso ?? parseDateOfBirthText(draft.dobInput)
      setDraft((current) => ({ ...current, dobIso: iso }))
      advance(3)
      return
    }
    if (visibleStep === 3) {
      let major = draft.major
      if (!major) {
        const custom = validateCustomMajor(majorQuery)
        if (custom.ok) major = { kind: 'custom', name: custom.name }
      }
      const next = asFieldErrors(
        validateStep3({
          university: draft.university,
          major,
          majorQuery,
          verification: draft.verification,
        }),
      )
      if (hasErrors(next)) {
        failStep(3, next)
        return
      }
      if (major && major !== draft.major) setDraft((current) => ({ ...current, major }))
      advance(4)
      return
    }
    if (visibleStep === 4) {
      // Both sets may be empty: this step can always be skipped.
      advance(5)
      return
    }
    await createAccount()
  }

  function handleTermsTextClick(event: ReactMouseEvent<HTMLElement>) {
    const target = event.target as HTMLElement
    if (target.closest('a')) return
    setDraft((current) => ({ ...current, acceptedTerms: !current.acceptedTerms }))
    clearError('acceptedTerms')
  }

  // ------------------------------------------------------------------ steps

  const backRow =
    visibleStep > 1 && visibleStep < 6 ? (
      <div className="signup__back">
        <button type="button" className="signup__back-btn" onClick={goBack}>
          <small>
            <span className="signup__arrow" aria-hidden="true">
              {'←'}
            </span>
            {'  Back to previous step'}
          </small>
        </button>
      </div>
    ) : null

  const loginRow = (
    <div className="signup__login-row">
      <span>Already have an account?</span>
      <StagedLink className="signup__login" href="/login" staged="login">
        <b>Log in</b>
      </StagedLink>
    </div>
  )

  const passwordMeter =
    draft.passwordTouched && draft.password ? passwordStrength(draft.password) : null

  function renderStep1(): ReactNode {
    return (
      <>
        <div className="signup__group">
          <TextField
            id="signup-nickname"
            label="Nickname or name"
            name="nickname"
            leadingIcon="person"
            autoComplete="nickname"
            placeholder="Your nickname"
            maxLength={20}
            value={draft.nickname}
            error={errors.nickname}
            disabled={submitting}
            onChange={(event) => {
              const value = event.target.value
              setDraft((current) => ({ ...current, nickname: value }))
              clearError('nickname')
            }}
          />
          <TextField
            id="signup-password"
            label="Password"
            name="new-password"
            type={showPassword ? 'text' : 'password'}
            leadingIcon="lock"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            maxLength={128}
            value={draft.password}
            error={errors.password}
            disabled={submitting}
            hint={
              passwordMeter ? (
                <span className="signup__strength" data-score={passwordMeter.score}>
                  <span className="signup__strength-bars" aria-hidden="true">
                    {STRENGTH_BARS.map((index) => (
                      <span key={index} data-on={index < passwordMeter.score ? 'true' : 'false'} />
                    ))}
                  </span>
                  <span>{`Password strength: ${passwordMeter.label}`}</span>
                </span>
              ) : undefined
            }
            trailing={
              <button
                type="button"
                className="signup__eye"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((value) => !value)}
              >
                <PixelIcon name={showPassword ? 'eye' : 'eyeOff'} size={19} />
              </button>
            }
            onChange={(event) => {
              const value = event.target.value
              setDraft((current) => ({ ...current, password: value, passwordTouched: true }))
              clearError('password')
              clearError('confirmPassword')
            }}
          />
          <TextField
            id="signup-confirm"
            label="Confirm password"
            name="confirm-password"
            type={showConfirm ? 'text' : 'password'}
            leadingIcon="lock"
            autoComplete="new-password"
            placeholder="Re-enter your password"
            maxLength={128}
            value={draft.confirmPassword}
            error={errors.confirmPassword}
            disabled={submitting}
            trailing={
              <button
                type="button"
                className="signup__eye"
                aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                aria-pressed={showConfirm}
                onClick={() => setShowConfirm((value) => !value)}
              >
                <PixelIcon name={showConfirm ? 'eye' : 'eyeOff'} size={19} />
              </button>
            }
            onChange={(event) => {
              const value = event.target.value
              setDraft((current) => ({ ...current, confirmPassword: value }))
              clearError('confirmPassword')
            }}
          />
        </div>
      </>
    )
  }

  function renderStep2(): ReactNode {
    const now = new Date()
    const dobState = evaluateDateOfBirth(draft.dobInput, now)
    const typedDob = draft.dobInput.trim()
    const dobError =
      errors.dateOfBirth ??
      (dobState.iso !== null || (dobTouched && typedDob.length > 0)
        ? (dobState.error ?? undefined)
        : undefined)
    const assessment = dobState.assessment
    const dobLine = dobError
      ? dobError
      : assessment && assessment.ok
        ? ageLine(assessment.age)
        : DOB_HINT

    return (
      <>
        <div className="signup__group">
          <div className="signup__gender">
            <b id="signup-gender-label">Gender</b>
            <div className="signup__gender-grid" role="group" aria-labelledby="signup-gender-label">
              <button
                type="button"
                id="signup-gender-male"
                className={draft.gender === 'MALE' ? 'btn sel wide' : 'btn ghost wide'}
                aria-pressed={draft.gender === 'MALE'}
                disabled={submitting}
                onClick={() => {
                  setDraft((current) => ({ ...current, gender: 'MALE' }))
                  clearError('gender')
                }}
              >
                {draft.gender === 'MALE' ? <PixelIcon name="checkboxCheck" size={18} /> : null}
                Male
              </button>
              <button
                type="button"
                id="signup-gender-female"
                className={draft.gender === 'FEMALE' ? 'btn sel wide' : 'btn ghost wide'}
                aria-pressed={draft.gender === 'FEMALE'}
                disabled={submitting}
                onClick={() => {
                  setDraft((current) => ({ ...current, gender: 'FEMALE' }))
                  clearError('gender')
                }}
              >
                {draft.gender === 'FEMALE' ? <PixelIcon name="checkboxCheck" size={18} /> : null}
                Female
              </button>
            </div>
            {errors.gender ? (
              <span className="field__error" role="alert">
                {errors.gender}
              </span>
            ) : null}
          </div>
          <div className="field">
            <label className="field__label" htmlFor="signup-dob">
              Date of birth
            </label>
            <div className="input" data-invalid={dobError ? 'true' : undefined}>
              <PixelIcon name="calendar" size={19} />
              <input
                id="signup-dob"
                name="date-of-birth"
                className="input__field"
                type="text"
                inputMode="text"
                autoComplete="bday"
                placeholder="14 August 2003"
                value={draft.dobInput}
                aria-invalid={dobError ? true : undefined}
                aria-describedby="signup-dob-line"
                disabled={submitting}
                onChange={(event) => {
                  const value = event.target.value
                  setDraft((current) => ({ ...current, dobInput: value }))
                  clearError('dateOfBirth')
                  setDobTouched(false)
                }}
                onBlur={() => {
                  if (draft.dobInput.trim()) setDobTouched(true)
                }}
              />
            </div>
          </div>
          <small
            id="signup-dob-line"
            className={dobError ? 'signup__dob-line signup__dob-line--error' : 'signup__dob-line'}
            role={dobError ? 'alert' : undefined}
          >
            {dobLine}
          </small>
        </div>
      </>
    )
  }

  function renderStep3(): ReactNode {
    const trimmedUniversity = universityQuery.trim()
    return (
      <>
        <div className="signup__group">
          <SignupCombobox
            id="signup-university"
            label="University"
            icon="campus"
            placeholder="Search for your university"
            value={universityQuery}
            onValueChange={handleUniversityText}
            options={universitySearch.options}
            selectedValue={draft.university?.slug ?? null}
            onSelect={handleUniversitySelect}
            open={universityOpen}
            onOpenChange={setUniversityOpen}
            loading={universitySearch.loading}
            failed={universitySearch.error}
            onRetry={universitySearch.retry}
            emptyText={
              trimmedUniversity
                ? `No universities match \u201C${trimmedUniversity}\u201D. Use the link below to ask us to add it.`
                : 'No universities are listed yet. Use the link below to ask us to add yours.'
            }
            error={errors.university}
            disabled={submitting}
          />
          <GoogleVerify
            clientId={googleClientId}
            university={draft.university}
            verification={draft.verification}
            fixtureMode={qa !== null}
            disabled={submitting}
            error={errors.verification}
            onVerified={handleVerified}
            onReset={handleVerificationReset}
          />
          <SignupCombobox
            id="signup-major"
            label="Department or major"
            icon="books"
            placeholder="Search or type your department"
            value={majorQuery}
            onValueChange={handleMajorText}
            options={majorOptions}
            selectedValue={draft.major && draft.major.kind === 'catalog' ? draft.major.slug : null}
            onSelect={handleMajorSelect}
            open={majorOpen}
            onOpenChange={setMajorOpen}
            loading={majorSearch.loading}
            failed={majorSearch.error}
            onRetry={majorSearch.retry}
            emptyText="No departments match that search. Type at least 2 characters to add your own."
            error={errors.major}
            disabled={submitting}
          />
        </div>
        <button type="button" className="signup__request-link" onClick={() => setRequestOpen(true)}>
          <span className="red">
            <b>{UNIVERSITY_REQUEST_LABEL}</b>
          </span>
          <PixelIcon name="external" size={16} />
        </button>
      </>
    )
  }

  function renderStep4(): ReactNode {
    const catalogFailed = catalogs.status === 'error'
    return (
      <>
        <InterestHobbyEditor
          idPrefix="signup"
          interestOptions={catalogs.interestOptions}
          selectedInterests={draft.interests}
          onInterestsChange={(slugs) => {
            setDraft((current) => ({ ...current, interests: slugs }))
            clearError('interests')
          }}
          hobbies={draft.hobbies}
          onHobbiesChange={(hobbies) => {
            setDraft((current) => ({ ...current, hobbies }))
            clearError('hobbies')
          }}
          hobbySuggestions={catalogs.hobbyOptions}
          interestsLoading={catalogs.status === 'loading' || catalogs.status === 'idle'}
          interestsError={
            catalogFailed ? 'Interests and hobbies couldn\u2019t be loaded right now.' : null
          }
          onRetryInterests={catalogFailed ? catalogs.retry : undefined}
          disabled={submitting}
        />
        <small>You can skip this step and match at random.</small>
      </>
    )
  }

  function renderStep5(): ReactNode {
    return (
      <>
        <div className="signup__group">
          <TextField
            id="signup-answer"
            label="What is your favorite food?"
            name="recovery-answer"
            leadingIcon="food"
            autoComplete="off"
            placeholder="Your answer"
            maxLength={100}
            value={draft.recoveryAnswer}
            error={errors.recoveryAnswer}
            disabled={submitting}
            aria-describedby="signup-answer-hint"
            onChange={(event) => {
              const value = event.target.value
              setDraft((current) => ({ ...current, recoveryAnswer: value }))
              clearError('recoveryAnswer')
            }}
          />
          <span id="signup-answer-hint" className="sr-only">
            Not case-sensitive. Spaces at the start and end are ignored.
          </span>
          <div className="signup__terms">
            <button
              type="button"
              id="signup-terms"
              className="signup__check"
              role="checkbox"
              aria-checked={draft.acceptedTerms}
              aria-labelledby="signup-terms-label"
              disabled={submitting}
              onClick={() => {
                setDraft((current) => ({ ...current, acceptedTerms: !current.acceptedTerms }))
                clearError('acceptedTerms')
              }}
            >
              <PixelIcon name={draft.acceptedTerms ? 'checkboxCheck' : 'checkbox'} size={19} />
            </button>
            <small
              id="signup-terms-label"
              className="signup__terms-text"
              onClick={handleTermsTextClick}
            >
              <span className="signup__terms-copy" aria-hidden="true">
                I agree to the terms and privacy policy.
              </span>
              <span className="sr-only">I agree to the </span>
              <Link className="signup__terms-link signup__terms-link--terms" href="/terms">
                terms
              </Link>
              <span className="sr-only"> and </span>
              <Link className="signup__terms-link signup__terms-link--privacy" href="/privacy">
                privacy policy
              </Link>
              <span className="sr-only">.</span>
            </small>
          </div>
          {errors.acceptedTerms ? (
            <span className="field__error" role="alert">
              {errors.acceptedTerms}
            </span>
          ) : null}
        </div>
        {submitError || errors.form ? (
          <div className="signup__alert" role="alert">
            <small>{submitError ?? errors.form}</small>
          </div>
        ) : null}
      </>
    )
  }

  const progressBlock = (
    <div className="signup__progress">
      <div className="signup__meta">
        <small>Sign up</small>
        <small aria-live="polite">{`Step ${visibleStep} of ${SIGNUP_STEP_COUNT}`}</small>
      </div>
      <div
        className="signup__segments"
        role="progressbar"
        aria-label="Sign up progress"
        aria-valuemin={1}
        aria-valuemax={SIGNUP_STEP_COUNT}
        aria-valuenow={visibleStep}
        aria-valuetext={`Step ${visibleStep} of ${SIGNUP_STEP_COUNT}`}
      >
        {SEGMENTS.map((index) => (
          <span
            key={index}
            className="signup__segment"
            data-on={index <= visibleStep ? 'true' : 'false'}
          />
        ))}
      </div>
    </div>
  )

  const headingBlock = (
    <div className="signup__heading">
      <h2>{copy.title}</h2>
      <p>{copy.subtitle}</p>
    </div>
  )

  let column: ReactNode
  if (visibleStep === 6 && result) {
    column = (
      <div className="signup__col">
        {progressBlock}
        {headingBlock}
        <SignupComplete result={result} />
      </div>
    )
  } else {
    column = (
      <form
        className="signup__col"
        noValidate
        onSubmit={handleSubmit}
        aria-label={copy.title}
        data-step={visibleStep}
      >
        {progressBlock}
        {headingBlock}
        <div className="signup__body">
          {visibleStep === 1 ? renderStep1() : null}
          {visibleStep === 2 ? renderStep2() : null}
          {visibleStep === 3 ? renderStep3() : null}
          {visibleStep === 4 ? renderStep4() : null}
          {visibleStep === 5 ? renderStep5() : null}
        </div>
        {visibleStep === 5 ? (
          <button
            type="submit"
            className="btn main wide big"
            disabled={submitting}
            aria-busy={submitting || undefined}
          >
            {submitting ? 'Creating account\u2026' : 'Create account'}
          </button>
        ) : (
          <button type="submit" className="btn main wide big" disabled={submitting}>
            Continue
          </button>
        )}
        {visibleStep === 1 ? loginRow : backRow}
      </form>
    )
  }

  return (
    <>
      <Header>
        <Link className="signup__home" href="/" prefetch={prefetchFor('/')}>
          <small>Home</small>
          <PixelIcon name="external" size={16} />
        </Link>
      </Header>
      <main className="signup" data-ready={mounted ? 'true' : undefined}>
        {column}
      </main>
      <UniversityRequestDialog open={requestOpen} onClose={() => setRequestOpen(false)} />
    </>
  )
}
