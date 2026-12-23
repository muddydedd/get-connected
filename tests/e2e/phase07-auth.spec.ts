import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * Phase 07 end-to-end checks: login, recovery, one-time guests and the
 * guest-only signup prompt (references 03-06 and 49; P07.01 - P07.05).
 *
 * Runs against the production build (`next start`) in the installed Edge.
 * `/api/auth/*` is fulfilled at the network boundary with a small stateful
 * fake so the spec is deterministic and never touches the development
 * database. The real HTTP contract (cookies, CSRF/trusted-origin rejection,
 * throttling, expiry, concurrent resets, guest expiry, socket and API guards)
 * lives in tests/integration/auth.test.ts.
 */

const VIEWPORT = { width: 1440, height: 960 }

const MEMBER = {
  publicRef: '8f6c2a6e-2f0d-4a4e-9a0b-1b3c7d9e0f12',
  nickname: 'Muddy',
  tag: '4Y22',
  handle: 'Muddy#4Y22',
  avatarKey: 'av-04',
  role: 'member' as const,
}

const GUEST = { nickname: 'NightOwl', expiresAt: '2026-12-20T08:00:00.000Z' }

const UNIVERSITY = {
  slug: 'north-south-university',
  name: 'North South University',
  shortName: 'NSU',
  nameBn: null,
  label: 'North South University (NSU)',
  type: 'PRIVATE',
  city: 'Dhaka',
}

const GENERIC_LOGIN = 'Incorrect Account ID or password.'

type SessionState =
  | { role: 'anonymous' }
  | { role: 'guest'; guest: typeof GUEST }
  | { role: 'member'; user: typeof MEMBER }

interface Recorded {
  method: string
  path: string
  headers: Record<string, string>
  body: Record<string, unknown> | null
}

function json(route: Route, status: number, body: unknown) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  })
}

function errorBody(code: string, message: string) {
  return { error: { code, message } }
}

/** Fulfil the catalog university search used by the recovery form. */
async function routeCatalog(page: Page) {
  await page.route('**/api/catalog/**', async (route) => {
    await json(route, 200, { items: [UNIVERSITY], nextCursor: null })
  })
}

/**
 * Stateful fake of the Phase 07 auth API. Every request is recorded so tests
 * can assert payloads, CSRF headers and call counts.
 */
async function routeAuth(page: Page, initial: SessionState = { role: 'anonymous' }) {
  const calls: Recorded[] = []
  const state = { session: initial }

  await page.route('**/api/auth/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const method = request.method()
    let body: Record<string, unknown> | null
    try {
      body = (request.postDataJSON() as Record<string, unknown>) ?? null
    } catch {
      body = null
    }
    calls.push({ method, path, headers: request.headers(), body })

    if (path === '/api/auth/session' && method === 'GET') {
      return json(route, 200, state.session)
    }
    if (path === '/api/auth/login' && method === 'POST') {
      const handle = String(body?.handle ?? '').toLowerCase()
      if (handle === 'muddy#4y22' && body?.password === 'MuddyPass123') {
        state.session = { role: 'member', user: MEMBER }
        return json(route, 200, {
          user: MEMBER,
          expiresAt: '2027-01-18T06:00:00.000Z',
          rememberMe: body?.rememberMe === true,
        })
      }
      return json(route, 401, errorBody('UNAUTHORIZED', GENERIC_LOGIN))
    }
    if (path === '/api/auth/logout' && method === 'POST') {
      state.session = { role: 'anonymous' }
      return json(route, 200, { ok: true })
    }
    if (path === '/api/auth/guest' && method === 'POST') {
      if (state.session.role === 'member') {
        return json(
          route,
          409,
          errorBody('CONFLICT', 'You already have an account. Log out before joining as a guest.'),
        )
      }
      state.session = { role: 'guest', guest: { ...GUEST, nickname: String(body?.nickname ?? '') } }
      return json(route, 201, { guest: state.session.guest })
    }
    if (path === '/api/auth/guest' && method === 'DELETE') {
      if (state.session.role === 'guest') state.session = { role: 'anonymous' }
      return json(route, 200, { ok: true })
    }
    if (path === '/api/auth/recovery/verify' && method === 'POST') {
      return json(route, 200, { verified: true, expiresAt: '2026-12-19T06:10:00.000Z' })
    }
    if (path === '/api/auth/reset-password' && method === 'POST') {
      return json(route, 200, { reset: true })
    }
    return json(route, 404, errorBody('NOT_FOUND', 'Unknown endpoint'))
  })

  return { calls, state }
}

const main = (page: Page) => page.locator('main.signup')
// Next.js renders its own route announcer with role=alert, so scope to the form.
const mainAlerts = (page: Page) => main(page).getByRole('alert')

test.use({ viewport: VIEWPORT })

test.describe('login and logout (03, P07.01)', () => {
  test('shows the reference controls and rejects wrong credentials with one generic message', async ({
    page,
  }) => {
    const api = await routeAuth(page)
    await page.goto('/login')
    await expect(main(page)).toHaveAttribute('data-ready', 'true')

    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
    const remember = page.getByRole('checkbox', { name: 'Remember me' })
    await expect(remember).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('link', { name: 'Forgot password?' })).toHaveAttribute(
      'href',
      '/forgot-password',
    )
    await expect(page.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      '/signup',
    )

    // Password visibility toggle: real state, no navigation.
    const password = page.getByLabel('Password', { exact: true })
    await expect(password).toHaveAttribute('type', 'password')
    await page.getByRole('button', { name: 'Show password' }).click()
    await expect(password).toHaveAttribute('type', 'text')
    await page.getByRole('button', { name: 'Hide password' }).click()
    await expect(password).toHaveAttribute('type', 'password')

    // Wrong password: generic failure, still signed out, same page.
    await page.getByLabel('Account ID').fill('Muddy#4Y22')
    await password.fill('wrong-password')
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(mainAlerts(page)).toHaveText(GENERIC_LOGIN)
    await expect(page).toHaveURL(/\/login$/)
    expect(api.state.session).toEqual({ role: 'anonymous' })

    // The failed attempt was a real same-origin POST carrying the CSRF client marker.
    const login = api.calls.find((call) => call.path === '/api/auth/login')
    expect(login?.method).toBe('POST')
    expect(login?.headers['x-gc-client']).toBe('web')
    expect(login?.headers.origin).toBe(new URL(page.url()).origin)
    // The client trims the handle but keeps the visitor's casing; the server
    // performs the case-insensitive lookup (covered in tests/integration/auth.test.ts).
    expect(login?.body).toEqual({
      handle: 'Muddy#4Y22',
      password: 'wrong-password',
      rememberMe: true,
    })
  })

  test('logs in with a case-insensitive Account ID, shows the real session and logs out', async ({
    page,
  }) => {
    const api = await routeAuth(page)
    // A safe `next` destination is honoured after login; without one the member
    // lands on the dashboard (covered in phase08-member.spec.ts).
    await page.goto('/login?next=/account')
    await expect(main(page)).toHaveAttribute('data-ready', 'true')

    await page.getByLabel('Account ID').fill('  muddy#4Y22 ')
    await page.getByLabel('Password', { exact: true }).fill('MuddyPass123')
    await page.getByRole('button', { name: 'Log in' }).click()

    await expect(page).toHaveURL(/\/account$/)
    await expect(page.getByRole('heading', { name: 'You\u2019re signed in' })).toBeVisible()
    await expect(page.getByText('Muddy#4Y22')).toBeVisible()
    await expect(main(page)).toHaveAttribute('data-ready', 'true')

    const login = api.calls.find((call) => call.path === '/api/auth/login')
    expect(login?.body).toEqual({
      handle: 'muddy#4Y22',
      password: 'MuddyPass123',
      rememberMe: true,
    })

    // The password never stays in the form.
    await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0)

    // Phase 08 opened the dashboard: the account view links to it directly,
    // while destinations owned by later phases stay honest staged notices.
    await expect(page.getByRole('link', { name: 'Open dashboard' })).toHaveAttribute(
      'href',
      '/dashboard',
    )
    expect(await page.getByRole('button', { name: 'Open dashboard' }).count()).toBe(0)
    // Phase 12 opened the room chooser: "Start talking" is a real link now.
    const rooms = page.getByRole('link', { name: 'Start talking' })
    await expect(rooms).toHaveAttribute('href', '/rooms')
    expect(await page.getByRole('button', { name: 'Start talking' }).count()).toBe(0)

    await page.getByRole('button', { name: 'Log out' }).click()
    await expect(page).toHaveURL(/\/login\?logged-out=1$/)
    await expect(main(page).getByRole('status')).toHaveText('You have been logged out.')
    expect(api.state.session).toEqual({ role: 'anonymous' })
    const logout = api.calls.find((call) => call.path === '/api/auth/logout')
    expect(logout?.headers['x-gc-client']).toBe('web')

    // A reload after logging out stays signed out: nothing was kept client-side.
    await page.goto('/account')
    await expect(page.getByRole('heading', { name: 'You\u2019re not signed in' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login')
    await expect(page.getByRole('link', { name: 'Continue as guest' })).toHaveAttribute(
      'href',
      '/guest',
    )
  })
})

test.describe('recovery (04, 05, P07.02 / P07.03)', () => {
  test('explains the recovery-code protection and walks forgot -> reset -> login', async ({
    page,
  }) => {
    await routeCatalog(page)
    const api = await routeAuth(page)

    await page.goto('/forgot-password')
    await expect(main(page)).toHaveAttribute('data-ready', 'true')
    await expect(page.getByRole('heading', { name: 'Find your account' })).toBeVisible()

    // The protection note is attached to the action, revealed when it is focused.
    const note = page.locator('#forgot-protection')
    await expect(note).toHaveClass(/sr-only/)
    await expect(note).toContainText('unused recovery code')
    const verify = page.getByRole('button', { name: 'Verify details' })
    await expect(verify).toHaveAttribute('aria-describedby', 'forgot-protection')
    await page.getByLabel('Account ID').focus()
    await verify.focus()
    await expect(note).not.toHaveClass(/sr-only/)
    await expect(note).toBeVisible()

    await page.getByLabel('Account ID').fill('muddy#4y22')
    await page.getByLabel('Date of birth').fill('14 August 2003')
    const university = page.getByRole('combobox', { name: 'University' })
    await university.click()
    await university.fill('North')
    await page.getByRole('option', { name: /^North South University/ }).click()
    await page.getByLabel('What is your favorite food?').fill('  Biryani ')
    await verify.click()

    await expect(page).toHaveURL(/\/reset-password$/)
    const verified = api.calls.find((call) => call.path === '/api/auth/recovery/verify')
    expect(verified?.method).toBe('POST')
    expect(verified?.headers['x-gc-client']).toBe('web')
    expect(verified?.body).toEqual({
      handle: 'muddy#4y22',
      dateOfBirth: '2003-08-14',
      universitySlug: 'north-south-university',
      recoveryAnswer: 'Biryani',
    })
    // A passed identity check never signs anybody in.
    expect(api.state.session).toEqual({ role: 'anonymous' })

    // Screen 05: the one-time code is required and its purpose is on screen.
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible()
    const code = page.getByLabel('One-time recovery code')
    const codeNote = page.locator('#reset-code-note')
    await expect(code).toHaveAttribute('aria-describedby', /reset-code-note/)
    expect(await codeNote.textContent()).toContain('An unused recovery code from sign-up proves')
    await code.focus()
    await expect(codeNote).not.toHaveClass(/sr-only/)

    // Submitting without the code cannot reach the API.
    await page.getByLabel('Password', { exact: true }).fill('NewMuddyPass1')
    await page.getByLabel('Confirm new password', { exact: true }).fill('NewMuddyPass1')
    await page.getByRole('button', { name: 'Reset password' }).click()
    await expect(main(page).getByText('Enter one of your recovery codes')).toBeVisible()
    expect(api.calls.some((call) => call.path === '/api/auth/reset-password')).toBe(false)

    await code.fill('AB2C-DE3F-GH4J')
    await page.getByRole('button', { name: 'Reset password' }).click()

    await expect(page).toHaveURL(/\/login\?reset=1$/)
    const reset = api.calls.find((call) => call.path === '/api/auth/reset-password')
    expect(reset?.body).toEqual({ code: 'AB2C-DE3F-GH4J', password: 'NewMuddyPass1' })
    await expect(main(page).getByRole('status')).toHaveText(
      'Password reset. Log in with your new password.',
    )
    // The reset leaves the visitor signed out on a clean login form.
    await expect(page.getByLabel('Account ID')).toHaveValue('')
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('')
    expect(api.state.session).toEqual({ role: 'anonymous' })
  })
})

test.describe('one-time guest (06, P07.04)', () => {
  test('asks only for a nickname, creates the guest, then ends the session', async ({ page }) => {
    const api = await routeAuth(page)
    await page.goto('/guest')
    await expect(main(page)).toHaveAttribute('data-ready', 'true')
    await expect(page.getByRole('heading', { name: 'Pick a nickname' })).toBeVisible()

    // Only a nickname: no university, birth date, gender, department or hobbies.
    await expect(main(page).locator('input')).toHaveCount(1)
    await expect(page.getByText('One session only')).toBeVisible()

    await page.getByLabel('Guest nickname').fill('  NightOwl ')
    await page.getByRole('button', { name: 'Choose a room' }).click()

    // Phase 12: the chooser is live, so a fresh guest lands on /rooms directly.
    await expect(page).toHaveURL(/\/rooms$/)
    await expect(page.getByRole('heading', { name: 'Choose a room.' })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Duo/ })).toBeVisible()
    const created = api.calls.find(
      (call) => call.path === '/api/auth/guest' && call.method === 'POST',
    )
    expect(created?.headers['x-gc-client']).toBe('web')
    expect(created?.body).toEqual({ nickname: 'NightOwl' })

    // The guest session view still reports only what the server knows.
    await page.goto('/account')
    await expect(page.getByRole('heading', { name: 'You\u2019re here as a guest' })).toBeVisible()
    await expect(page.locator('.account__card')).toContainText('NightOwl')
    // No invented profile fields: the guest card reports only what the server knows.
    await expect(page.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      '/signup',
    )
    // "Choose a room" is a real link to the live chooser now.
    const chooser = page.getByRole('link', { name: 'Choose a room' })
    await expect(chooser).toHaveAttribute('href', '/rooms')
    expect(await page.getByRole('button', { name: 'Choose a room' }).count()).toBe(0)

    await page.getByRole('button', { name: 'End session' }).click()
    await expect(main(page).getByRole('status')).toHaveText(
      'Guest session ended. Your nickname is gone.',
    )
    const ended = api.calls.find(
      (call) => call.path === '/api/auth/guest' && call.method === 'DELETE',
    )
    expect(ended?.headers['x-gc-client']).toBe('web')
    expect(api.state.session).toEqual({ role: 'anonymous' })
    await expect(page.getByRole('heading', { name: 'You\u2019re not signed in' })).toBeVisible()

    // Ended means ended: a reload stays anonymous.
    await page.reload()
    await expect(page.getByRole('heading', { name: 'You\u2019re not signed in' })).toBeVisible()
    await expect(page.locator('.account__card')).toHaveCount(0)
  })
})

test.describe('guest signup prompt (49, UI07 / P07.05)', () => {
  test.use({
    viewport: VIEWPORT,
  })

  test('opens as a guest-only benefits dialog, restores focus and starts signup at /signup', async ({
    page,
  }) => {
    // Isolated chat fixture standing in for the Phase 14 room flow.
    await page.addInitScript(() => {
      ;(window as unknown as { __GC_QA__?: unknown }).__GC_QA__ = {
        auth: { role: 'guest' },
        room: { openPrompt: true },
      }
    })
    await page.goto('/room/squad')

    const dialog = page.getByRole('dialog', { name: 'Stay in touch' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toHaveAttribute('open', '')
    await expect(dialog.getByRole('heading', { name: 'Stay in touch' })).toBeVisible()
    await expect(dialog).toContainText(
      'Create an account to add friends and use exclusive profile effects.',
    )
    await expect(dialog.getByRole('link', { name: 'Create account' })).toHaveAttribute(
      'href',
      '/signup',
    )
    const stay = dialog.getByRole('button', { name: 'Continue as guest', exact: true })
    await expect(stay).toBeVisible()
    // Guest chrome label and close control.
    await expect(dialog.locator('.retrobar')).toContainText('guest')
    await expect(dialog.getByRole('button', { name: 'Close and continue as guest' })).toBeVisible()

    // Escape closes it without opening anything; the visitor is still a guest.
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page).toHaveURL(/\/room\/squad$/)

    // A restricted action on the guest (adding a friend) opens the same dialog.
    const addFriend = page.getByRole('button', { name: 'Add Rafi as a friend' })
    await addFriend.click()
    await expect(dialog).toBeVisible()

    // "Continue as guest" closes it and hands focus straight back to the trigger.
    await stay.click()
    await expect(dialog).toHaveCount(0)
    await expect(addFriend).toBeFocused()

    // Nothing was unlocked and nothing was signed up.
    await expect(page.getByText('Feature unlocked')).toHaveCount(0)

    // "Create account" starts the signup journey at step 1.
    await addFriend.click()
    await expect(dialog).toBeVisible()
    await dialog.getByRole('link', { name: 'Create account' }).click()
    await expect(page).toHaveURL(/\/signup$/)
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible()
  })

  test('anonymous visitors clicking the same restricted action are sent to /login', async ({
    page,
  }) => {
    await routeAuth(page, { role: 'anonymous' })
    await page.addInitScript(() => {
      ;(window as unknown as { __GC_QA__?: unknown }).__GC_QA__ = {
        room: { openPrompt: false },
      }
    })
    await page.goto('/room/squad')
    await expect(page.locator('.room-fixture')).toHaveAttribute('data-ready', 'true')
    await page.getByRole('button', { name: 'Add Tisha as a friend' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})

test.describe('entry routing (P07.05)', () => {
  test('the landing call to action is live and reaches /guest for anonymous visitors', async ({
    page,
  }) => {
    await routeAuth(page, { role: 'anonymous' })
    await page.goto('/')
    const cta = page.getByRole('link', { name: /Start talking/ })
    await expect(cta).toHaveAttribute('href', '/guest')
    expect(await page.getByRole('button', { name: /Start talking/ }).count()).toBe(0)
    await cta.click()
    await expect(page).toHaveURL(/\/guest$/)
    await expect(page.getByRole('heading', { name: 'Pick a nickname', exact: true })).toBeVisible()
  })

  test('a signed-in member sees the member entry link to the room chooser, not /guest', async ({
    page,
  }) => {
    await routeAuth(page, { role: 'member', user: MEMBER })
    await page.goto('/')
    // SessionBoot hydrates the real role and the call to action follows it:
    // Phase 12 opened /rooms, so a member gets the real link there.
    const link = page.getByRole('link', { name: /Start talking/ })
    await expect(link).toHaveCount(1)
    await expect(link).toHaveAttribute('href', '/rooms')
    expect(await page.getByRole('button', { name: /Start talking/ }).count()).toBe(0)
    expect(await page.locator('a[href="/guest"]', { hasText: 'Start talking' }).count()).toBe(0)
  })
})
