// @vitest-environment jsdom
import * as React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegisterResponse } from '@getconnected/contracts'
import { useToastStore } from '@/stores/toast'
import type { SignupQaFixture } from '@/lib/qa-fixture'
import { GoogleVerify } from './GoogleVerify'
import { InterestHobbyEditor } from './InterestHobbyEditor'
import { SignupComplete } from './SignupComplete'
import { SignupFlow } from './SignupFlow'

const RESULT: RegisterResponse = {
  account: {
    publicRef: '8f6c2a6e-2f0d-4a4e-9a0b-1b3c7d9e0f12',
    nickname: 'Muddy',
    tag: '4Y22',
    handle: 'Muddy#4Y22',
    avatarKey: 'av-01',
    gender: 'MALE',
    university: {
      slug: 'north-south-university',
      name: 'North South University',
      shortName: 'NSU',
    },
    department: { slug: 'cse', name: 'Computer Science and Engineering', isCustom: false },
    interests: ['Gaming', 'Music'],
    hobbies: ['#Gardening'],
  },
  recoveryCodes: [
    'ABCD-EFGH-JKLM',
    'BCDE-FGHJ-KLMN',
    'CDEF-GHJK-LMNP',
    'DEFG-HJKL-MNPQ',
    'EFGH-JKLM-NPQR',
    'FGHJ-KLMN-PQRS',
    'GHJK-LMNP-QRST',
    'HJKL-MNPQ-RSTU',
  ],
}

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', {
    value,
    configurable: true,
    writable: true,
  })
}

function setQa(signup: SignupQaFixture | undefined) {
  if (signup) window.__GC_QA__ = { signup }
  else delete window.__GC_QA__
}

function reset() {
  cleanup()
  delete window.__GC_QA__
  setClipboard(undefined)
  useToastStore.setState({ toasts: [] })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
}

beforeEach(reset)
afterEach(reset)

// ---------------------------------------------------------------------------
// Step 6 - completion, one-time recovery code reveal, copy, download (P06.06)
// ---------------------------------------------------------------------------

describe('SignupComplete (P06.06)', () => {
  it('shows the full ID and keeps recovery codes out of the DOM until requested', () => {
    const { container } = render(<SignupComplete result={RESULT} />)
    const heading = screen.getByRole('heading', { level: 3 })
    expect(heading.textContent).toBe('Muddy#4Y22')
    expect(heading.querySelector('.red')?.textContent).toBe('#4Y22')
    expect(screen.getByText('Save your one-time recovery codes')).toBeTruthy()
    expect(container.textContent).toContain('Keep these somewhere private.')
    expect(screen.getByRole('button', { name: /Download recovery codes/ })).toBeTruthy()

    // Rest state: no code anywhere in the markup.
    const html = container.innerHTML
    expect(html).not.toContain('ABCD-EFGH-JKLM')
    expect(html).not.toContain('HJKL-MNPQ-RSTU')
    expect(screen.queryByRole('region', { name: 'Your one-time recovery codes' })).toBeNull()
    expect(screen.queryByText('Copy codes')).toBeNull()
    expect(html).not.toContain('ABCD')
  })

  it('reveals the codes once on download and saves them as a text file', async () => {
    const user = userEvent.setup()
    const blobs: Blob[] = []
    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn((blob: Blob) => {
        blobs.push(blob)
        return 'blob:codes'
      }),
      configurable: true,
      writable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      configurable: true,
      writable: true,
    })
    let downloaded: HTMLAnchorElement | undefined
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      downloaded = document.querySelector<HTMLAnchorElement>('a[download]') ?? undefined
    })

    try {
      render(<SignupComplete result={RESULT} />)
      await user.click(screen.getByRole('button', { name: /Download recovery codes/ }))

      const region = screen.getByRole('region', { name: 'Your one-time recovery codes' })
      const items = within(region).getAllByRole('listitem')
      expect(items).toHaveLength(8)
      expect(items.map((item) => item.textContent)).toEqual(RESULT.recoveryCodes)
      expect(region.querySelector('code')?.textContent).toBe('ABCD-EFGH-JKLM')
      expect(downloaded?.download).toBe('getconnected-recovery-codes.txt')

      // The downloaded file carries every code and the save reminder.
      expect(blobs).toHaveLength(1)
      const fileText = await blobs[0]?.text()
      expect(fileText).toContain('Account: Muddy#4Y22')
      for (const code of RESULT.recoveryCodes) expect(fileText).toContain(code)
      expect(useToastStore.getState().toasts.at(-1)?.message).toContain('Recovery codes downloaded')

      // Once revealed it stays revealed; the download button does not reveal anything new.
      await user.click(screen.getByRole('button', { name: /Download recovery codes/ }))
      expect(screen.getAllByRole('region', { name: 'Your one-time recovery codes' })).toHaveLength(
        1,
      )
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        value: originalCreate,
        configurable: true,
        writable: true,
      })
      Object.defineProperty(URL, 'revokeObjectURL', {
        value: originalRevoke,
        configurable: true,
        writable: true,
      })
    }
  })

  it('copies the full ID and (after reveal) all codes to the clipboard', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText })
    render(<SignupComplete result={RESULT} />)

    await user.click(screen.getByRole('button', { name: 'Copy your full ID' }))
    expect(writeText).toHaveBeenLastCalledWith('Muddy#4Y22')
    expect(useToastStore.getState().toasts.at(-1)?.message).toBe('Full ID copied.')

    await user.click(screen.getByRole('button', { name: /Download recovery codes/ }))
    await user.click(screen.getByRole('button', { name: 'Copy codes' }))
    expect(writeText).toHaveBeenLastCalledWith(RESULT.recoveryCodes.join('\n'))
    expect(useToastStore.getState().toasts.at(-1)?.message).toBe('Recovery codes copied.')
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
  })

  it('offers a manual-copy hint when the clipboard and fallback both fail', async () => {
    const user = userEvent.setup()
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) })
    document.execCommand = vi.fn().mockReturnValue(false)
    render(<SignupComplete result={RESULT} />)

    await user.click(screen.getByRole('button', { name: 'Copy your full ID' }))
    const toast = useToastStore.getState().toasts.at(-1)
    expect(toast?.tone).toBe('danger')
    expect(toast?.message).toContain('Couldn\u2019t copy automatically')
    expect(toast?.message).not.toContain('Muddy#4Y22')
  })

  it('links "Open dashboard" to the live member dashboard once Phase 08 has opened the route', () => {
    render(<SignupComplete result={RESULT} />)
    const link = screen.getByRole('link', { name: 'Open dashboard' })
    expect(link.getAttribute('href')).toBe('/dashboard')
    expect(link.getAttribute('data-staged')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open dashboard' })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Step 4 - interest and hobby editor (P06.03)
// ---------------------------------------------------------------------------

const INTERESTS = [
  { slug: 'gaming', label: 'Gaming', category: 'Entertainment' },
  { slug: 'music', label: 'Music', category: 'Entertainment' },
  { slug: 'books', label: 'Books', category: 'Lifestyle' },
  { slug: 'cricket', label: 'Cricket', category: 'Sports' },
]
const SUGGESTIONS = [
  { slug: 'gardening', label: '#Gardening', tag: '#Gardening' },
  { slug: 'gaming', label: '#Gaming', tag: '#Gaming' },
  { slug: 'reading', label: '#Reading', tag: '#Reading' },
  { slug: 'coding', label: '#Coding', tag: '#Coding' },
  { slug: 'cooking', label: '#Cooking', tag: '#Cooking' },
]

function EditorHarness({
  initialInterests = [],
  initialHobbies = [],
  suggestions = SUGGESTIONS,
}: {
  initialInterests?: string[]
  initialHobbies?: Array<{ key: string; tag: string }>
  suggestions?: typeof SUGGESTIONS
}) {
  const [interests, setInterests] = React.useState(initialInterests)
  const [hobbies, setHobbies] = React.useState(initialHobbies)
  return (
    <InterestHobbyEditor
      interestOptions={INTERESTS}
      selectedInterests={interests}
      onInterestsChange={setInterests}
      hobbies={hobbies}
      onHobbiesChange={setHobbies}
      hobbySuggestions={suggestions}
    />
  )
}

describe('InterestHobbyEditor (P06.03)', () => {
  it('toggles multi-select interest chips with aria-pressed and allows an empty set', async () => {
    const user = userEvent.setup()
    render(<EditorHarness />)
    const group = screen.getByRole('group', { name: 'Interests' })
    const gaming = within(group).getByRole('button', { name: 'Gaming' })
    const music = within(group).getByRole('button', { name: 'Music' })
    expect(gaming.getAttribute('aria-pressed')).toBe('false')
    expect(gaming.className).toBe('tag')

    await user.click(gaming)
    await user.click(music)
    expect(gaming.getAttribute('aria-pressed')).toBe('true')
    expect(music.getAttribute('aria-pressed')).toBe('true')
    expect(gaming.className).toBe('tag sel')
    // Icons were rendered for illustrated interests.
    expect(gaming.querySelector('svg')).not.toBeNull()

    await user.click(gaming)
    expect(gaming.getAttribute('aria-pressed')).toBe('false')
    await user.click(music)
    expect(
      within(group)
        .getAllByRole('button')
        .every((b) => b.getAttribute('aria-pressed') === 'false'),
    ).toBe(true)
  })

  it('adds a typed hashtag with Enter, preserves spelling and rejects Unicode duplicates', async () => {
    const user = userEvent.setup()
    render(<EditorHarness />)
    const input = screen.getByRole('combobox', { name: 'Hobbies' })

    await user.type(input, '#Gardening{Enter}')
    expect(screen.getByRole('list', { name: 'Your hobbies' }).textContent).toContain('#Gardening')
    expect((input as HTMLInputElement).value).toBe('')

    // Same hobby in different case / full-width form is reported, not added.
    await user.type(input, '#ＧＡＲＤＥＮＩＮＧ{Enter}')
    expect(screen.getByRole('alert').textContent).toBe('#gardening is already in your hobbies.')
    expect(screen.getAllByRole('listitem')).toHaveLength(1)

    // A Bangla hobby is accepted as typed.
    await user.type(input, '#রান্না{Enter}')
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '#Gardening \u00D7',
      '#রান্না \u00D7',
    ])
  })

  it('autocompletes suggestions with keyboard or click and excludes chosen hobbies', async () => {
    const user = userEvent.setup()
    render(<EditorHarness initialHobbies={[{ key: 'gardening', tag: '#Gardening' }]} />)
    const input = screen.getByRole('combobox', { name: 'Hobbies' })
    await user.click(input)
    const options = screen.getAllByRole('option')
    expect(options.map((option) => option.textContent)).not.toContain('#Gardening')
    expect(options.length).toBeGreaterThan(0)

    await user.type(input, 'co')
    const filtered = screen.getAllByRole('option').map((option) => option.textContent)
    expect(filtered).toEqual(['#Coding', '#Cooking'])

    // Arrow down selects the first match, Enter commits the suggestion.
    await user.keyboard('{ArrowDown}{Enter}')
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '#Gardening \u00D7',
      '#Coding \u00D7',
    ])

    await user.type(input, 'read')
    await user.click(screen.getByRole('option', { name: '#Reading' }))
    expect(screen.getByText('#Reading')).toBeTruthy()
  })

  it('adds several hobbies pasted at once and removes a chip with its control', async () => {
    const user = userEvent.setup()
    render(<EditorHarness />)
    const input = screen.getByRole('combobox', { name: 'Hobbies' })
    await user.click(input)
    fireEvent.paste(input, {
      clipboardData: { getData: () => '#Reading, #Chess\n#রান্না #chess' },
    })
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '#Reading \u00D7',
      '#Chess \u00D7',
      '#রান্না \u00D7',
    ])
    // The pasted duplicate is reported once.
    expect(screen.getByRole('alert').textContent).toContain('already in your hobbies')

    await user.click(screen.getByRole('button', { name: 'Remove #Chess' }))
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '#Reading \u00D7',
      '#রান্না \u00D7',
    ])
  })

  it('ignores tokens that are not a single hashtag term', async () => {
    const user = userEvent.setup()
    render(<EditorHarness />)
    const input = screen.getByRole('combobox', { name: 'Hobbies' })
    await user.type(input, '#two words{Enter}')
    expect(screen.queryByRole('list', { name: 'Your hobbies' })).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe('A hobby is one word without spaces')
  })
})

// ---------------------------------------------------------------------------
// SignupFlow - memory-only draft, safe back navigation, service errors
// ---------------------------------------------------------------------------

const FULL_DRAFT: SignupQaFixture = {
  step: 5,
  nickname: 'Muddy',
  password: 'MuddyPass123',
  gender: 'MALE',
  dateOfBirth: '2003-08-14',
  dateOfBirthText: '14 August 2003',
  university: {
    slug: 'north-south-university',
    name: 'North South University',
    shortName: 'NSU',
    label: 'North South University (NSU)',
  },
  major: { slug: 'cse', name: 'Computer Science and Engineering' },
  verifiedEmail: 'student@northsouth.edu',
  interests: ['gaming'],
  hobbies: [{ key: 'gardening', tag: '#Gardening' }],
  recoveryAnswer: 'Biryani',
  acceptedTerms: true,
}

function renderFlowAndWait(fixture: SignupQaFixture) {
  setQa(fixture)
  const view = render(<SignupFlow />)
  return view
}

describe('SignupFlow state handling (P06.01, P06.06)', () => {
  it('clears the password and visibility flags when navigating back to step 1', async () => {
    const user = userEvent.setup()
    renderFlowAndWait({ ...FULL_DRAFT, step: 1 })
    const main = document.querySelector('main.signup')
    await waitFor(() => expect(main?.getAttribute('data-ready')).toBe('true'))
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Create your account')

    // Reveal the password, then move on to step 2 and come back: nothing survives.
    const password = screen.getByLabelText('Password') as HTMLInputElement
    expect(password.type).toBe('password')
    expect(password.value).toBe('MuddyPass123')
    await user.click(screen.getByRole('button', { name: 'Show password' }))
    expect((screen.getByLabelText('Password') as HTMLInputElement).type).toBe('text')

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('About you')
    expect(
      screen.getByRole('progressbar', { name: 'Sign up progress' }).getAttribute('aria-valuenow'),
    ).toBe('2')

    await user.click(screen.getByRole('button', { name: /Back to previous step/ }))
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Create your account')
    expect(
      screen.getByRole('progressbar', { name: 'Sign up progress' }).getAttribute('aria-valuenow'),
    ).toBe('1')
    const passwordAfter = screen.getByLabelText('Password') as HTMLInputElement
    const confirmAfter = screen.getByLabelText('Confirm password') as HTMLInputElement
    expect(passwordAfter.value).toBe('')
    expect(confirmAfter.value).toBe('')
    expect(passwordAfter.type).toBe('password')
    expect(screen.getByRole('button', { name: 'Show password' })).toBeTruthy()
    expect(screen.queryByText(/Password strength:/)).toBeNull()
    // Other fields are kept so the member does not retype everything.
    expect((screen.getByLabelText('Nickname or name') as HTMLInputElement).value).toBe('Muddy')
  })

  it('keeps an unfinished draft out of browser storage', async () => {
    const user = userEvent.setup()
    renderFlowAndWait({ ...FULL_DRAFT, step: 2 })
    await waitFor(() =>
      expect(document.querySelector('main.signup')?.getAttribute('data-ready')).toBe('true'),
    )
    await user.type(screen.getByLabelText('Date of birth'), 'x')
    const keys = [...Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))]
    expect(keys).toEqual([])
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
    expect(stored).not.toContain('Muddy')
    expect(stored).not.toContain('Biryani')
    expect(document.cookie).not.toContain('Muddy')
  })

  it('shows inline errors instead of advancing when step 1 is invalid', async () => {
    const user = userEvent.setup()
    renderFlowAndWait({ step: 1 })
    await waitFor(() =>
      expect(document.querySelector('main.signup')?.getAttribute('data-ready')).toBe('true'),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Create your account')
    const alerts = screen.getAllByRole('alert').map((node) => node.textContent)
    expect(alerts).toEqual(
      expect.arrayContaining([
        'Enter a nickname or name.',
        'Enter a password.',
        'Re-enter your password.',
      ]),
    )
    // Strength meter is hidden until the member types a password.
    expect(screen.queryByText(/Password strength:/)).toBeNull()
    await user.type(screen.getByLabelText('Password'), 'MuddyPass123')
    expect(screen.getByText('Password strength: Good')).toBeTruthy()
    // Visibility toggle switches the input between masked and plain text.
    await user.click(screen.getByRole('button', { name: 'Show password' }))
    expect((screen.getByLabelText('Password') as HTMLInputElement).type).toBe('text')
    await user.click(screen.getByRole('button', { name: 'Hide password' }))
    expect((screen.getByLabelText('Password') as HTMLInputElement).type).toBe('password')
  })

  it('sends one registration request while a submit is in flight and shows a service error', async () => {
    const user = userEvent.setup()
    let resolveFetch: ((value: Response) => void) | undefined
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    renderFlowAndWait(FULL_DRAFT)
    await waitFor(() =>
      expect(document.querySelector('main.signup')?.getAttribute('data-ready')).toBe('true'),
    )
    const submit = screen.getByRole('button', { name: 'Create account' })
    await user.click(submit)
    // A second click / Enter while submitting must not send another request.
    await user.click(submit)
    fireEvent.submit(submit.closest('form') as HTMLFormElement)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/auth/register')
    expect(init.method).toBe('POST')
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body).toMatchObject({
      nickname: 'Muddy',
      dateOfBirth: '2003-08-14',
      universitySlug: 'north-south-university',
      major: { kind: 'catalog', slug: 'cse' },
      interests: ['gaming'],
      hobbies: ['#Gardening'],
      acceptedTerms: true,
      verificationTicket: 'qa-fixture-verification-ticket',
    })
    expect(body).not.toHaveProperty('confirmPassword')
    expect(screen.getByRole('button', { name: /Creating account/ }).hasAttribute('disabled')).toBe(
      true,
    )

    // The service reports a failure: nothing is saved and the alert explains it.
    await act(async () => {
      resolveFetch?.(
        new Response(
          JSON.stringify({
            error: { code: 'INTERNAL_ERROR', message: 'Something went wrong', requestId: 'r-1' },
          }),
          { status: 500, headers: { 'content-type': 'application/json' } },
        ),
      )
    })
    await waitFor(() => {
      const alert = document.querySelector('.signup__alert')
      expect(alert?.textContent).toBe(
        'We couldn\u2019t create your account right now. Nothing was saved; please try again.',
      )
    })
    // Still on step 5 with the button usable again; no completion screen.
    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'You\u2019re all set!' })).toBeNull()
  })

  it('moves to the success view after a 201 and clears the codes from the DOM at rest', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(RESULT), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    renderFlowAndWait(FULL_DRAFT)
    await waitFor(() =>
      expect(document.querySelector('main.signup')?.getAttribute('data-ready')).toBe('true'),
    )
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('You\u2019re all set!'),
    )
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Muddy#4Y22')
    // Codes arrive in memory but are not in the document until the member asks.
    const main = document.querySelector('main.signup')
    expect(main?.innerHTML).not.toContain('ABCD-EFGH-JKLM')
    expect(main?.textContent).not.toContain('ABCD-EFGH-JKLM')
    // No way back from the completion step.
    expect(screen.queryByRole('button', { name: /Back to previous step/ })).toBeNull()
  })

  it('jumps back to the step named by a 400 validation issue and shows it inline', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Registration details are not valid',
            requestId: 'r-2',
            details: { issues: [{ path: 'nickname', message: 'Name must not contain #' }] },
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    renderFlowAndWait(FULL_DRAFT)
    await waitFor(() =>
      expect(document.querySelector('main.signup')?.getAttribute('data-ready')).toBe('true'),
    )
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Create your account'),
    )
    expect(screen.getByRole('alert').textContent).toBe('Name must not contain #')
  })

  it('reports an unreachable service without losing the form', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    renderFlowAndWait(FULL_DRAFT)
    await waitFor(() =>
      expect(document.querySelector('main.signup')?.getAttribute('data-ready')).toBe('true'),
    )
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    await waitFor(() =>
      expect(document.querySelector('.signup__alert')?.textContent).toBe(
        'We couldn\u2019t reach the server. Check your connection and try again.',
      ),
    )
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Protect your account')
  })
})

// ---------------------------------------------------------------------------
// SignupFlow - mandatory Google student-email verification on step 3
// (post-handoff owner feature)
// ---------------------------------------------------------------------------

describe('SignupFlow student-email verification', () => {
  async function ready() {
    await waitFor(() =>
      expect(document.querySelector('main.signup')?.getAttribute('data-ready')).toBe('true'),
    )
  }

  it('shows the verified state for the fixture email and lets step 3 continue', async () => {
    const user = userEvent.setup()
    renderFlowAndWait({ ...FULL_DRAFT, step: 3 })
    await ready()
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Your campus')
    expect(screen.getByText('Verified with Google')).toBeTruthy()
    expect(screen.getByText('student@northsouth.edu')).toBeTruthy()
    expect(document.querySelector('.signup__verify')?.getAttribute('data-state')).toBe('done')
    // Fixture mode never loads Google's script.
    expect(document.getElementById('getconnected-google-gis')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('What do you love?')
  })

  it('blocks Continue on step 3 until the student email is verified', async () => {
    const user = userEvent.setup()
    renderFlowAndWait({ ...FULL_DRAFT, step: 3, verifiedEmail: undefined })
    await ready()
    expect(screen.queryByText('Verified with Google')).toBeNull()
    expect(screen.queryByText('student@northsouth.edu')).toBeNull()
    // Fixture mode renders a deterministic placeholder instead of Google's script.
    expect(screen.getByText('Verify with Google')).toBeTruthy()
    expect(document.getElementById('getconnected-google-gis')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Your campus')
    expect(screen.getByRole('alert').textContent).toBe(
      'Verify your student email with Google to continue.',
    )
  })

  it('discards a held verification when the university changes', async () => {
    const user = userEvent.setup()
    renderFlowAndWait({ ...FULL_DRAFT, step: 3 })
    await ready()
    expect(screen.getByText('Verified with Google')).toBeTruthy()

    const university = screen.getByLabelText('University')
    await user.clear(university)
    await user.type(university, 'East West')
    expect(screen.queryByText('Verified with Google')).toBeNull()
    expect(document.querySelector('.signup__verify')?.getAttribute('data-state')).toBe('empty')

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Your campus')
    expect(screen.getAllByRole('alert').map((node) => node.textContent)).toEqual([
      'Choose your university.',
    ])
  })

  it('returns to step 3 and clears verification when the email already has an account', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'ACCOUNT_EXISTS',
            message:
              'An account already exists for this university email. Log in instead, or verify with a different university Google account.',
            requestId: 'r-3',
          },
        }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    renderFlowAndWait(FULL_DRAFT)
    await ready()
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Your campus'),
    )
    expect(screen.getByRole('alert').textContent).toBe(
      'An account already exists for this university email. Log in instead, or verify with a different university Google account.',
    )
    expect(screen.queryByText('Verified with Google')).toBeNull()
    expect(screen.queryByText('student@northsouth.edu')).toBeNull()
    // Back in the unverified fixture state, with the error still visible.
    expect(document.querySelector('.signup__verify')?.getAttribute('data-state')).toBe('fixture')
  })

  it('tells the member when verification is not configured on the server', () => {
    render(
      <GoogleVerify
        clientId={null}
        university={{
          slug: 'north-south-university',
          name: 'North South University',
          shortName: 'NSU',
        }}
        verification={null}
        onVerified={vi.fn()}
        onReset={vi.fn()}
      />,
    )
    // Fail closed: no Google script is loaded and the block says so.
    expect(document.querySelector('.signup__verify')?.getAttribute('data-state')).toBe(
      'unavailable',
    )
    expect(screen.getByRole('alert').textContent).toBe(
      'Student email verification isn\u2019t available right now. Please try again later.',
    )
    expect(document.getElementById('getconnected-google-gis')).toBeNull()
    expect(screen.queryByText('Verify with Google')).toBeNull()
  })

  it('asks for a university first when no university is selected', () => {
    render(
      <GoogleVerify
        clientId="test-client.apps.googleusercontent.com"
        university={null}
        verification={null}
        onVerified={vi.fn()}
        onReset={vi.fn()}
      />,
    )
    expect(document.querySelector('.signup__verify')?.getAttribute('data-state')).toBe('empty')
    expect(screen.getByText(/Choose your university first/)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.getElementById('getconnected-google-gis')).toBeNull()
  })
})
