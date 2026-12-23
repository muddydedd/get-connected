// @vitest-environment jsdom
import * as React from 'react'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEntryStore } from '@/stores/entry'
import { useGateStore } from '@/stores/gate'
import { useSessionStore } from '@/stores/session'
import { useToastStore } from '@/stores/toast'
import { AccountView } from './AccountView'
import { ForgotPasswordForm } from './ForgotPasswordForm'
import { GuestForm } from './GuestForm'
import { LoginForm } from './LoginForm'
import { ResetPasswordForm } from './ResetPasswordForm'
import { SessionBoot } from './SessionBoot'
import { useAccountGate } from './use-account-gate'

/**
 * Phase 07 unit checks for the auth screens (references 03-06 and 49).
 *
 * The browser talks to `/api/auth/*` on its own origin; here `fetch` is
 * stubbed at that boundary so each form's payload, CSRF header, error
 * mapping, store update and routing decision can be asserted without a
 * server. Real HTTP behaviour (cookies, throttling, revocation, concurrency)
 * lives in tests/integration/auth.test.ts and tests/e2e/phase07-auth.spec.ts.
 */

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/',
}))

const MEMBER = {
  publicRef: '8f6c2a6e-2f0d-4a4e-9a0b-1b3c7d9e0f12',
  nickname: 'Muddy',
  tag: '4Y22',
  handle: 'Muddy#4Y22',
  avatarKey: 'av-04',
  role: 'member' as const,
}

const LOGIN_OK = {
  user: MEMBER,
  expiresAt: '2026-09-14T06:00:00.000Z',
  rememberMe: true,
}

const GENERIC_LOGIN = 'Incorrect Account ID or password.'

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function errorBody(code: string, message: string) {
  return { error: { code, message } }
}

type Reply = (url: string, init: RequestInit) => Response

function stubFetch(reply: Reply) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const requestInit = init ?? {}
    calls.push({ url, init: requestInit })
    return reply(url, requestInit)
  })
  vi.stubGlobal('fetch', mock)
  return { mock, calls }
}

function bodyOf(call: { init: RequestInit }): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>
}

function reset() {
  cleanup()
  delete window.__GC_QA__
  window.history.replaceState(null, '', '/')
  router.push.mockReset()
  router.replace.mockReset()
  router.refresh.mockReset()
  useSessionStore.setState({ session: { role: 'anonymous' }, status: 'idle' })
  useGateStore.setState({ open: false, feature: null })
  useEntryStore.getState().setRole('anonymous')
  useToastStore.setState({ toasts: [] })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
}

beforeEach(reset)
afterEach(reset)

// ---------------------------------------------------------------------------
// Session store
// ---------------------------------------------------------------------------

describe('session store', () => {
  it('mirrors the server role into the entry slot and falls back to anonymous', async () => {
    stubFetch(() => json(200, { role: 'member', user: MEMBER }))
    await act(async () => {
      await useSessionStore.getState().hydrate()
    })
    expect(useSessionStore.getState().session).toEqual({ role: 'member', user: MEMBER })
    expect(useEntryStore.getState().role).toBe('member')

    stubFetch(() => json(200, { ok: true }))
    await act(async () => {
      await useSessionStore.getState().signOut()
    })
    expect(useSessionStore.getState().session).toEqual({ role: 'anonymous' })
    expect(useEntryStore.getState().role).toBe('anonymous')
  })

  it('treats an unreachable session endpoint as signed out', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await act(async () => {
      await useSessionStore.getState().hydrate()
    })
    expect(useSessionStore.getState().status).toBe('ready')
    expect(useSessionStore.getState().session).toEqual({ role: 'anonymous' })
  })

  it('uses a visual-QA fixture without calling the API', async () => {
    const { mock } = stubFetch(() => json(500, {}))
    window.__GC_QA__ = { auth: { role: 'guest', guest: { nickname: 'NightOwl' } } }
    await act(async () => {
      await useSessionStore.getState().hydrate()
    })
    expect(mock).not.toHaveBeenCalled()
    const session = useSessionStore.getState().session
    expect(session.role).toBe('guest')
    expect(useEntryStore.getState().role).toBe('guest')
  })

  it('ends a guest session with DELETE /api/auth/guest', async () => {
    useSessionStore.getState().setSession({
      role: 'guest',
      guest: { nickname: 'NightOwl', expiresAt: '2026-08-14T08:00:00.000Z' },
    })
    const { calls } = stubFetch(() => json(200, { ok: true }))
    await act(async () => {
      await useSessionStore.getState().endGuest()
    })
    expect(calls[0]?.url).toBe('/api/auth/guest')
    expect(calls[0]?.init.method).toBe('DELETE')
    expect(useSessionStore.getState().session).toEqual({ role: 'anonymous' })
  })
})

// ---------------------------------------------------------------------------
// Screen 03 - /login
// ---------------------------------------------------------------------------

describe('LoginForm (03)', () => {
  it('validates empty fields before contacting the API and toggles visibility', async () => {
    const user = userEvent.setup()
    const { mock } = stubFetch(() => json(200, LOGIN_OK))
    render(<LoginForm />)

    await user.click(screen.getByRole('button', { name: 'Log in' }))
    expect(screen.getByText('Enter your Account ID')).toBeTruthy()
    expect(screen.getByText('Enter your password')).toBeTruthy()
    expect(mock).not.toHaveBeenCalled()

    const password = screen.getByLabelText('Password') as HTMLInputElement
    expect(password.type).toBe('password')
    await user.click(screen.getByRole('button', { name: 'Show password' }))
    expect(password.type).toBe('text')
    expect(screen.getByRole('button', { name: 'Hide password' }).getAttribute('aria-pressed')).toBe(
      'true',
    )

    // Resting controls from the reference: Remember me (ticked), Forgot password, Create an account.
    expect(screen.getByRole('checkbox', { name: 'Remember me' }).getAttribute('aria-checked')).toBe(
      'true',
    )
    expect(screen.getByRole('link', { name: 'Forgot password?' }).getAttribute('href')).toBe(
      '/forgot-password',
    )
    expect(screen.getByRole('link', { name: 'Create an account' }).getAttribute('href')).toBe(
      '/signup',
    )
  })

  it('posts the CSRF client header, applies the session and routes to the dashboard', async () => {
    const user = userEvent.setup()
    const { calls } = stubFetch(() => json(200, LOGIN_OK))
    render(<LoginForm />)

    await user.type(screen.getByLabelText('Account ID'), '  muddy#4y22 ')
    await user.type(screen.getByLabelText('Password'), 'MuddyPass123')
    await user.click(screen.getByRole('checkbox', { name: 'Remember me' }))
    await user.click(screen.getByRole('button', { name: 'Log in' }))

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/dashboard'))
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('/api/auth/login')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.credentials).toBe('same-origin')
    expect(calls[0]?.init.headers).toMatchObject({ 'x-gc-client': 'web' })
    expect(bodyOf(calls[0]!)).toEqual({
      handle: 'muddy#4y22',
      password: 'MuddyPass123',
      rememberMe: false,
    })
    expect(useSessionStore.getState().session).toEqual({ role: 'member', user: MEMBER })
    expect(useEntryStore.getState().role).toBe('member')
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('')
  })

  it('only follows same-origin ?next= destinations', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/login?next=//evil.example')
    stubFetch(() => json(200, LOGIN_OK))
    const first = render(<LoginForm />)
    await user.type(screen.getByLabelText('Account ID'), 'Muddy#4Y22')
    await user.type(screen.getByLabelText('Password'), 'MuddyPass123')
    await user.click(screen.getByRole('button', { name: 'Log in' }))
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/dashboard'))
    first.unmount()

    router.replace.mockReset()
    window.history.replaceState(null, '', '/login?next=/forgot-password')
    stubFetch(() => json(200, LOGIN_OK))
    render(<LoginForm />)
    await user.type(screen.getByLabelText('Account ID'), 'Muddy#4Y22')
    await user.type(screen.getByLabelText('Password'), 'MuddyPass123')
    await user.click(screen.getByRole('button', { name: 'Log in' }))
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/forgot-password'))
  })

  it('shows the single generic failure from the API and keeps the visitor signed out', async () => {
    const user = userEvent.setup()
    stubFetch(() => json(401, errorBody('UNAUTHORIZED', GENERIC_LOGIN)))
    render(<LoginForm />)
    await user.type(screen.getByLabelText('Account ID'), 'Muddy#4Y22')
    await user.type(screen.getByLabelText('Password'), 'wrong-password')
    await user.click(screen.getByRole('button', { name: 'Log in' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(GENERIC_LOGIN)
    expect(router.replace).not.toHaveBeenCalled()
    expect(useSessionStore.getState().session).toEqual({ role: 'anonymous' })
  })

  it('reports an unreachable server without blaming the credentials', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    render(<LoginForm />)
    await user.type(screen.getByLabelText('Account ID'), 'Muddy#4Y22')
    await user.type(screen.getByLabelText('Password'), 'MuddyPass123')
    await user.click(screen.getByRole('button', { name: 'Log in' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('couldn\u2019t reach the server')
  })

  it('reports the outcome of the reset and logout flows via the query string', async () => {
    window.history.replaceState(null, '', '/login?reset=1')
    const first = render(<LoginForm />)
    expect((await screen.findByRole('status')).textContent).toBe(
      'Password reset. Log in with your new password.',
    )
    first.unmount()

    window.history.replaceState(null, '', '/login?logged-out=1')
    render(<LoginForm />)
    expect((await screen.findByRole('status')).textContent).toBe('You have been logged out.')
  })
})

// ---------------------------------------------------------------------------
// Screen 04 - /forgot-password
// ---------------------------------------------------------------------------

const FORGOT_FIXTURE = {
  handle: 'muddy#4y22',
  dateOfBirthText: '14 August 2003',
  university: { slug: 'north-south-university', label: 'North South University (NSU)' },
  answer: '  Biryani ',
  universityOptions: [
    { slug: 'north-south-university', label: 'North South University (NSU)', city: 'Dhaka' },
  ],
}

describe('ForgotPasswordForm (04)', () => {
  it('validates the four details before contacting the API', async () => {
    const user = userEvent.setup()
    const { mock } = stubFetch(() => json(200, { verified: true, expiresAt: 'x' }))
    render(<ForgotPasswordForm />)
    await user.click(screen.getByRole('button', { name: 'Verify details' }))
    expect(screen.getByText('Enter your Account ID')).toBeTruthy()
    expect(screen.getByText('Enter your date of birth')).toBeTruthy()
    expect(screen.getByText('Choose your university')).toBeTruthy()
    expect(screen.getByText('Enter your answer')).toBeTruthy()
    expect(mock).not.toHaveBeenCalled()
    expect(router.push).not.toHaveBeenCalled()
  })

  it('verifies the details, then moves to /reset-password', async () => {
    const user = userEvent.setup()
    window.__GC_QA__ = { auth: { forgot: FORGOT_FIXTURE } }
    const { calls } = stubFetch(() =>
      json(200, { verified: true, expiresAt: '2026-08-14T06:10:00.000Z' }),
    )
    render(<ForgotPasswordForm />)
    await screen.findByDisplayValue('muddy#4y22')
    await user.click(screen.getByRole('button', { name: 'Verify details' }))

    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/reset-password'))
    expect(calls[0]?.url).toBe('/api/auth/recovery/verify')
    expect(calls[0]?.init.headers).toMatchObject({ 'x-gc-client': 'web' })
    expect(bodyOf(calls[0]!)).toEqual({
      handle: 'muddy#4y22',
      dateOfBirth: '2003-08-14',
      universitySlug: 'north-south-university',
      recoveryAnswer: 'Biryani',
    })
    // Nothing about identity is signed in by a successful check.
    expect(useSessionStore.getState().session).toEqual({ role: 'anonymous' })
  })

  it('explains the recovery-code protection, attached to the action and revealed on focus', async () => {
    render(<ForgotPasswordForm />)
    const submit = screen.getByRole('button', { name: 'Verify details' })
    const note = document.getElementById('forgot-protection')
    expect(submit.getAttribute('aria-describedby')).toBe('forgot-protection')
    expect(note?.textContent).toContain('unused recovery code')
    expect(note?.className).toContain('sr-only')
    act(() => submit.focus())
    await waitFor(() => expect(note?.className).not.toContain('sr-only'))
  })

  it('shows the API generic mismatch and stays on the page', async () => {
    const user = userEvent.setup()
    window.__GC_QA__ = { auth: { forgot: FORGOT_FIXTURE } }
    stubFetch(() =>
      json(401, errorBody('UNAUTHORIZED', 'Those details don\u2019t match an account.')),
    )
    render(<ForgotPasswordForm />)
    await screen.findByDisplayValue('muddy#4y22')
    await user.click(screen.getByRole('button', { name: 'Verify details' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('match an account')
    expect(router.push).not.toHaveBeenCalled()
    expect(document.getElementById('forgot-protection')?.className).not.toContain('sr-only')
  })
})

// ---------------------------------------------------------------------------
// Screen 05 - /reset-password
// ---------------------------------------------------------------------------

const RESET_FIXTURE = {
  code: 'ABCD-EFGH-JKLM',
  password: 'NewMuddyPass1',
  confirmPassword: 'NewMuddyPass1',
}

describe('ResetPasswordForm (05)', () => {
  it('requires the recovery code, a valid password and a matching confirmation', async () => {
    const user = userEvent.setup()
    const { mock } = stubFetch(() => json(200, { reset: true }))
    render(<ResetPasswordForm />)
    await user.click(screen.getByRole('button', { name: 'Reset password' }))
    expect(screen.getByText('Enter one of your recovery codes')).toBeTruthy()
    expect(screen.getByText('Enter a password.')).toBeTruthy()
    expect(screen.getByText('Re-enter your password.')).toBeTruthy()
    expect(mock).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('One-time recovery code'), 'ABCD-EFGH-JKLM')
    await user.type(screen.getByLabelText('Password'), 'NewMuddyPass1')
    await user.type(screen.getByLabelText('Confirm new password'), 'NewMuddyPass2')
    await user.click(screen.getByRole('button', { name: 'Reset password' }))
    expect(screen.getByText('Passwords do not match.')).toBeTruthy()
    expect(mock).not.toHaveBeenCalled()
  })

  it('sends the code and new password, clears the fields and returns to /login?reset=1', async () => {
    const user = userEvent.setup()
    window.__GC_QA__ = { auth: { reset: RESET_FIXTURE } }
    const { calls } = stubFetch(() => json(200, { reset: true }))
    render(<ResetPasswordForm />)
    await screen.findByDisplayValue('ABCD-EFGH-JKLM')
    await user.click(screen.getByRole('button', { name: 'Reset password' }))

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login?reset=1'))
    expect(calls[0]?.url).toBe('/api/auth/reset-password')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.headers).toMatchObject({ 'x-gc-client': 'web' })
    expect(bodyOf(calls[0]!)).toEqual({ code: 'ABCD-EFGH-JKLM', password: 'NewMuddyPass1' })
    expect((screen.getByLabelText('One-time recovery code') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('')
    // A reset never leaves the visitor signed in inside the app.
    expect(useSessionStore.getState().session).toEqual({ role: 'anonymous' })
  })

  it('explains why the code is needed, always described by the code field', async () => {
    const user = userEvent.setup()
    render(<ResetPasswordForm />)
    const code = screen.getByLabelText('One-time recovery code')
    const note = document.getElementById('reset-code-note')
    expect(code.getAttribute('aria-describedby')).toBe('reset-code-note')
    expect(note?.textContent).toContain('unused recovery code from sign-up')
    expect(note?.className).toContain('sr-only')
    await user.click(code)
    await waitFor(() => expect(note?.className).not.toContain('sr-only'))
  })

  it('maps an expired reset session to a restart link', async () => {
    const user = userEvent.setup()
    window.__GC_QA__ = { auth: { reset: RESET_FIXTURE } }
    stubFetch(() =>
      json(
        401,
        errorBody(
          'UNAUTHORIZED',
          'Your reset session has expired. Start again from Forgot password.',
        ),
      ),
    )
    render(<ResetPasswordForm />)
    await screen.findByDisplayValue('ABCD-EFGH-JKLM')
    await user.click(screen.getByRole('button', { name: 'Reset password' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('reset session has expired')
    expect(
      screen.getByRole('link', { name: 'Start again from Forgot password' }).getAttribute('href'),
    ).toBe('/forgot-password')
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('shows the API message when an old or used code is rejected', async () => {
    const user = userEvent.setup()
    window.__GC_QA__ = { auth: { reset: RESET_FIXTURE } }
    stubFetch(() =>
      json(401, errorBody('UNAUTHORIZED', 'That code can\u2019t be used. Check it and try again.')),
    )
    render(<ResetPasswordForm />)
    await screen.findByDisplayValue('ABCD-EFGH-JKLM')
    await user.click(screen.getByRole('button', { name: 'Reset password' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('can\u2019t be used')
    expect(screen.queryByRole('link', { name: 'Start again from Forgot password' })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Screen 06 - /guest
// ---------------------------------------------------------------------------

describe('GuestForm (06)', () => {
  it('asks only for a nickname and validates it locally', async () => {
    const user = userEvent.setup()
    const { mock } = stubFetch(() => json(200, {}))
    const { container } = render(<GuestForm />)
    // No account fields (university, gender, birth date, ...) on this screen.
    expect(container.querySelectorAll('input')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Choose a room' }))
    expect(screen.getByText('Enter a nickname or name.')).toBeTruthy()
    await user.type(screen.getByLabelText('Guest nickname'), 'N')
    await user.click(screen.getByRole('button', { name: 'Choose a room' }))
    expect(screen.getByRole('alert').textContent).toMatch(/nickname/i)
    expect(mock).not.toHaveBeenCalled()
    // The card explains what a guest identity is (one session, no profile).
    expect(screen.getByText('One session only')).toBeTruthy()
  })

  it('creates the one-time guest identity and continues to the live room chooser', async () => {
    const user = userEvent.setup()
    const guest = { nickname: 'NightOwl', expiresAt: '2026-08-14T08:00:00.000Z' }
    const { calls } = stubFetch(() => json(201, { guest }))
    render(<GuestForm />)
    await user.type(screen.getByLabelText('Guest nickname'), '  NightOwl ')
    await user.click(screen.getByRole('button', { name: 'Choose a room' }))

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/rooms'))
    expect(calls[0]?.url).toBe('/api/auth/guest')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.credentials).toBe('same-origin')
    expect(calls[0]?.init.headers).toMatchObject({ 'x-gc-client': 'web' })
    expect(bodyOf(calls[0]!)).toEqual({ nickname: 'NightOwl' })
    expect(useSessionStore.getState().session).toEqual({ role: 'guest', guest })
    expect(useEntryStore.getState().role).toBe('guest')
  })

  it('surfaces throttling and existing-member answers from the API', async () => {
    const user = userEvent.setup()
    stubFetch(() => json(429, errorBody('RATE_LIMITED', 'Too many attempts. Try again shortly.')))
    render(<GuestForm />)
    await user.type(screen.getByLabelText('Guest nickname'), 'NightOwl')
    await user.click(screen.getByRole('button', { name: 'Choose a room' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many attempts. Try again shortly.',
    )
    expect(router.replace).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Guest signup prompt (49), account gate and session boot
// ---------------------------------------------------------------------------

function GateHarness({ feature = 'friends' }: { feature?: string }) {
  const { requireAccount } = useAccountGate()
  const [allowed, setAllowed] = React.useState(false)
  return (
    <>
      <button type="button" onClick={() => setAllowed(requireAccount(feature))}>
        Add friend
      </button>
      {allowed ? <p>Feature unlocked</p> : null}
    </>
  )
}

describe('guest signup prompt and account gate (49)', () => {
  it('lets members through without opening anything', async () => {
    const user = userEvent.setup()
    useSessionStore.getState().setSession({ role: 'member', user: MEMBER })
    render(<GateHarness />)
    await user.click(screen.getByRole('button', { name: 'Add friend' }))
    expect(screen.getByText('Feature unlocked')).toBeTruthy()
    expect(useGateStore.getState().open).toBe(false)
  })

  it('sends anonymous visitors to /login', async () => {
    const user = userEvent.setup()
    render(<GateHarness />)
    await user.click(screen.getByRole('button', { name: 'Add friend' }))
    expect(router.push).toHaveBeenCalledWith('/login')
    expect(useGateStore.getState().open).toBe(false)
    expect(screen.queryByText('Feature unlocked')).toBeNull()
  })

  it('opens the single benefits dialog for guests, with no way into the feature', async () => {
    const user = userEvent.setup()
    useSessionStore.getState().setSession({
      role: 'guest',
      guest: { nickname: 'NightOwl', expiresAt: '2026-08-14T08:00:00.000Z' },
    })
    render(
      <>
        <GateHarness />
        <SessionBoot />
      </>,
    )
    await user.click(screen.getByRole('button', { name: 'Add friend' }))
    const dialog = screen.getByRole('dialog', { name: 'Stay in touch' })
    expect(dialog.hasAttribute('open')).toBe(true)
    expect(useGateStore.getState().feature).toBe('friends')
    expect(screen.queryByText('Feature unlocked')).toBeNull()
    expect(
      within(dialog).getByText(
        'Create an account to add friends and use exclusive profile effects.',
      ),
    ).toBeTruthy()
    // Create account starts the signup journey at step 1.
    expect(within(dialog).getByRole('link', { name: 'Create account' }).getAttribute('href')).toBe(
      '/signup',
    )
    expect(within(dialog).getByRole('button', { name: 'Close and continue as guest' })).toBeTruthy()

    await user.click(within(dialog).getByRole('button', { name: 'Continue as guest' }))
    expect(useGateStore.getState().open).toBe(false)
    expect(document.querySelector('dialog[open]')).toBeNull()
    // Still a guest: nothing was unlocked, nothing was signed up.
    expect(useSessionStore.getState().session.role).toBe('guest')
  })

  it('closes the prompt when the visitor stops being a guest', async () => {
    useSessionStore.getState().setSession({
      role: 'guest',
      guest: { nickname: 'NightOwl', expiresAt: '2026-08-14T08:00:00.000Z' },
    })
    stubFetch(() => json(200, { role: 'member', user: MEMBER }))
    render(<SessionBoot />)
    act(() => {
      useGateStore.getState().openGate('friends')
    })
    expect(useGateStore.getState().open).toBe(true)
    act(() => {
      useSessionStore.getState().setSession({ role: 'member', user: MEMBER })
    })
    await waitFor(() => expect(useGateStore.getState().open).toBe(false))
  })

  it('keeps the prompt closed for non-guest roles even if something opens the gate', async () => {
    stubFetch(() => json(200, { role: 'anonymous' }))
    render(<SessionBoot />)
    act(() => {
      useGateStore.getState().openGate('games')
    })
    await waitFor(() => expect(useGateStore.getState().open).toBe(false))
    expect(screen.queryByRole('button', { name: 'Create account' })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Interim /account view
// ---------------------------------------------------------------------------

describe('AccountView (interim signed-in status)', () => {
  it('shows the real member session, reissues codes after password re-entry and logs out', async () => {
    const user = userEvent.setup()
    useSessionStore.getState().setSession({ role: 'member', user: MEMBER })
    const codes = ['WXYZ-1234-ABCD', 'QWER-5678-EFGH']
    const { calls } = stubFetch((url, init) => {
      if (url === '/api/auth/recovery-codes/regenerate' && init.method === 'POST') {
        return json(200, { recoveryCodes: codes })
      }
      if (url === '/api/auth/logout') return json(200, { ok: true })
      return json(200, { role: 'member', user: MEMBER })
    })
    render(<AccountView />)

    expect(await screen.findByRole('heading', { name: 'You\u2019re signed in' })).toBeTruthy()
    expect(screen.getByText('Muddy#4Y22')).toBeTruthy()
    // The dashboard route shipped in Phase 08, so the same control is now a
    // real link to the member home.
    const dashboard = screen.getByRole('link', { name: 'Open dashboard' })
    expect(dashboard.getAttribute('href')).toBe('/dashboard')
    expect(dashboard.getAttribute('data-staged')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open dashboard' })).toBeNull()
    expect(screen.queryByText('WXYZ-1234-ABCD')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Regenerate recovery codes' }))
    expect(screen.getByText('Enter your password to continue.')).toBeTruthy()

    await user.type(screen.getByLabelText('Confirm your password'), 'MuddyPass123')
    await user.click(screen.getByRole('button', { name: 'Regenerate recovery codes' }))
    expect(await screen.findByText('WXYZ-1234-ABCD')).toBeTruthy()
    const regenerate = calls.find((call) => call.url === '/api/auth/recovery-codes/regenerate')
    expect(regenerate?.init.headers).toMatchObject({ 'x-gc-client': 'web' })
    expect(bodyOf(regenerate!)).toEqual({ password: 'MuddyPass123' })
    // The password field is gone once the new codes are shown: nothing stays in memory.
    expect(screen.queryByLabelText('Confirm your password')).toBeNull()
    expect(
      screen.getByText('These codes are shown only now, and your previous codes no longer work.', {
        exact: false,
      }),
    ).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Log out' }))
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login?logged-out=1'))
    expect(useSessionStore.getState().session).toEqual({ role: 'anonymous' })
  })

  it('shows a guest nickname with its expiry and ends only the guest session', async () => {
    const user = userEvent.setup()
    const expiresAt = '2026-08-14T08:00:00.000Z'
    useSessionStore
      .getState()
      .setSession({ role: 'guest', guest: { nickname: 'NightOwl', expiresAt } })
    const { calls } = stubFetch(() => json(200, { ok: true }))
    render(<AccountView />)

    expect(await screen.findByRole('heading', { name: 'You\u2019re here as a guest' })).toBeTruthy()
    expect(screen.getByText('NightOwl')).toBeTruthy()
    expect(screen.getByText(/ends by/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Create an account' }).getAttribute('href')).toBe(
      '/signup',
    )

    await user.click(screen.getByRole('button', { name: 'End session' }))
    expect((await screen.findByRole('status')).textContent).toBe(
      'Guest session ended. Your nickname is gone.',
    )
    expect(
      calls.some((call) => call.url === '/api/auth/guest' && call.init.method === 'DELETE'),
    ).toBe(true)
    expect(useSessionStore.getState().session).toEqual({ role: 'anonymous' })
    expect(await screen.findByRole('heading', { name: 'You\u2019re not signed in' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Log in' }).getAttribute('href')).toBe('/login')
    expect(screen.getByRole('link', { name: 'Continue as guest' }).getAttribute('href')).toBe(
      '/guest',
    )
  })
})
