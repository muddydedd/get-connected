import {
  expect,
  request as playwrightRequest,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test'
import { e2eVerificationTicket } from './helpers/verification'

/**
 * Phase 22 (P22.03 / P22.04) end-to-end checks against the built product in
 * the production topology (gateway -> Next.js + API + PostgreSQL).
 *
 * Covered here:
 *   1. Route coverage: every public route and every member route lays out
 *      without horizontal overflow at 360, 390, 430, 768 and 1440 px, with no
 *      page errors. The landing header/footer call to action targets are real
 *      routes (no staged notice).
 *   2. All four themes hold at phone, tablet and desktop widths.
 *   3. Keyboard and screen-reader behaviour: skip link, phone navigation sheet
 *      as a focus trap (Tab and Shift+Tab cycle inside, Escape closes and
 *      returns focus), footer dialogs, and labelled sign-in fields.
 *   4. Reduced motion, 200% zoom, large text, Bangla sample text, long
 *      account IDs and missing rooms at phone width.
 *   5. Loading, error (500), empty, offline, permission-denied and 404 states.
 *   6. Live regions stay restrained (no nested regions, none on the landing
 *      page, bounded on member pages).
 *
 * Product states only: no fixture object is injected. The single member
 * account is created through the public registration API and signed in with
 * the normal login endpoint, so the browser carries a real session cookie.
 */

const BASE_URL = process.env.E2E_ORIGIN ?? `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 3100}`
const CSRF_HEADERS = { origin: BASE_URL, 'x-gc-client': 'web' }

const BREAKPOINTS = [
  { name: 'phone 360', width: 360, height: 800 },
  { name: 'phone 390', width: 390, height: 844 },
  { name: 'phone 430', width: 430, height: 900 },
  { name: 'tablet 768', width: 768, height: 1024 },
  { name: 'desktop 1440', width: 1440, height: 960 },
] as const

const PUBLIC_ROUTES = [
  '/',
  '/guidelines',
  '/privacy',
  '/terms',
  '/safety',
  '/feedback',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/offline',
] as const

const MEMBER_ROUTES = [
  '/dashboard',
  '/rooms',
  '/games',
  '/friends',
  '/messages',
  '/notifications',
  '/matchmaking',
  '/penalty',
  '/settings/profile',
  '/settings/interests',
  '/settings/appearance',
  '/settings/account',
  '/settings/privacy',
  '/settings/security',
] as const

const THEMES = [
  { key: 'CRIMSON_NIGHT', label: 'Crimson Night', bodyBg: 'rgb(16, 16, 19)' },
  { key: 'SAKURA_PINK', label: 'Sakura Pink', bodyBg: 'rgb(255, 248, 250)' },
  { key: 'MONOCHROME', label: 'Monochrome', bodyBg: 'rgb(16, 16, 19)' },
  { key: 'PURE_LIGHT', label: 'Pure Light', bodyBg: 'rgb(251, 250, 249)' },
] as const

test.describe.configure({ mode: 'serial' })
test.setTimeout(120_000)

// ------------------------------------------------------------- shared fixture

interface MemberSession {
  storageState: Awaited<ReturnType<BrowserContext['storageState']>>
  publicRef: string
  handle: string
}

let member: MemberSession

async function registerMember(): Promise<MemberSession> {
  const suffix = Math.random().toString(36).slice(2, 7)
  const nickname = `Resp${suffix}`.slice(0, 20)
  const password = `MuddyPass1${suffix}`
  const api = await playwrightRequest.newContext({ baseURL: BASE_URL })
  try {
    const registered = await api.post('/api/auth/register', {
      headers: CSRF_HEADERS,
      data: {
        nickname,
        password,
        gender: 'MALE',
        dateOfBirth: '2003-08-14',
        universitySlug: 'brac-university',
        major: { kind: 'catalog', slug: 'cse' },
        interests: ['gaming', 'music', 'anime'],
        hobbies: ['#Gardening'],
        recoveryAnswer: 'Biryani',
        acceptedTerms: true,
        verificationTicket: e2eVerificationTicket('brac-university'),
      },
    })
    expect(registered.status(), await registered.text()).toBe(201)
    const body = (await registered.json()) as {
      account: { publicRef: string; handle: string }
    }
    const login = await api.post('/api/auth/login', {
      headers: CSRF_HEADERS,
      data: { handle: body.account.handle, password, rememberMe: false },
    })
    expect(login.status(), await login.text()).toBe(200)
    return {
      storageState: await api.storageState(),
      publicRef: body.account.publicRef,
      handle: body.account.handle,
    }
  } finally {
    await api.dispose()
  }
}

test.beforeAll(async () => {
  member = await registerMember()
})

/** Diagnostic horizontal-overflow probe for the document. */
async function overflowReport(page: Page): Promise<{
  scrollWidth: number
  clientWidth: number
  offenders: string[]
}> {
  return page.evaluate(() => {
    const doc = document.documentElement
    const client = doc.clientWidth
    const offenders: string[] = []
    if (doc.scrollWidth > client + 1) {
      for (const element of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
        const style = getComputedStyle(element)
        if (style.display === 'none' || style.visibility === 'hidden') continue
        const rect = element.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) continue
        if (rect.right > client + 1 && rect.left >= -1) {
          // Content inside a deliberate horizontal scroller or clipper does
          // not widen the page.
          let ancestor = element.parentElement
          let contained = false
          while (ancestor && ancestor !== document.body) {
            const ancestorStyle = getComputedStyle(ancestor)
            if (/(auto|scroll|hidden|clip)/.test(ancestorStyle.overflowX)) {
              contained = true
              break
            }
            ancestor = ancestor.parentElement
          }
          if (!contained) {
            const cls = typeof element.className === 'string' ? element.className.slice(0, 40) : ''
            offenders.push(
              `${element.tagName.toLowerCase()}.${cls} right=${Math.round(rect.right)}`,
            )
          }
        }
      }
    }
    return { scrollWidth: doc.scrollWidth, clientWidth: client, offenders: offenders.slice(0, 6) }
  })
}

async function settled(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined)
  await page.waitForTimeout(120)
}

async function contextAt(
  browser: Browser,
  width: number,
  height: number,
  options: { signedIn?: boolean; reducedMotion?: 'reduce' | 'no-preference' } = {},
): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width, height },
    ...(options.signedIn ? { storageState: member.storageState } : {}),
    ...(options.reducedMotion ? { reducedMotion: options.reducedMotion } : {}),
  })
}

// ------------------------------------------------------- 1. route coverage

for (const bp of BREAKPOINTS) {
  test(`public routes lay out without horizontal overflow at ${bp.name} (${bp.width}px)`, async ({
    browser,
  }) => {
    const context = await contextAt(browser, bp.width, bp.height)
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    for (const route of PUBLIC_ROUTES) {
      const response = await page.goto(route, { waitUntil: 'domcontentloaded' })
      expect(response?.status(), route).toBe(200)
      await expect(page.locator('main').first(), route).toBeVisible()
      await expect(page.locator('h1, h2').first(), route).toBeVisible()
      await settled(page)
      const report = await overflowReport(page)
      expect(
        report.scrollWidth,
        `${route} @ ${bp.width}px overflows by ${report.scrollWidth - report.clientWidth}px: ${report.offenders.join(' | ')}`,
      ).toBeLessThanOrEqual(report.clientWidth + 1)
    }
    // The unknown route answers 404 with the custom screen, still without overflow.
    const missing = await page.goto('/no-such-page-22', { waitUntil: 'domcontentloaded' })
    expect(missing?.status()).toBe(404)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await settled(page)
    const missingReport = await overflowReport(page)
    expect(missingReport.scrollWidth).toBeLessThanOrEqual(missingReport.clientWidth + 1)
    expect(pageErrors).toEqual([])
    await context.close()
  })
}

for (const bp of BREAKPOINTS) {
  test(`member routes lay out without horizontal overflow at ${bp.name} (${bp.width}px)`, async ({
    browser,
  }) => {
    const context = await contextAt(browser, bp.width, bp.height, { signedIn: true })
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    const routes = [...MEMBER_ROUTES, `/profile/${member.publicRef}`]
    for (const route of routes) {
      const response = await page.goto(route, { waitUntil: 'domcontentloaded' })
      expect(response?.status(), route).toBe(200)
      await expect(page.locator('main').first(), route).toBeVisible()
      await settled(page)
      const report = await overflowReport(page)
      expect(
        report.scrollWidth,
        `${route} @ ${bp.width}px overflows by ${report.scrollWidth - report.clientWidth}px: ${report.offenders.join(' | ')}`,
      ).toBeLessThanOrEqual(report.clientWidth + 1)
    }
    expect(pageErrors).toEqual([])
    await context.close()
  })
}

test('landing header and footer controls point at real routes and no staged notice remains', async ({
  page,
}) => {
  await page.goto('/')
  await settled(page)
  const header = page.locator('header')
  await expect(header.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login')
  await expect(header.getByRole('link', { name: 'Sign up' })).toHaveAttribute('href', '/signup')
  const hero = page.locator('main')
  await expect(hero.getByRole('link', { name: /Start talking/ })).toHaveAttribute('href', '/guest')

  const footer = page.locator('footer')
  await expect(footer.getByRole('link', { name: 'Feedback', exact: true })).toHaveAttribute(
    'href',
    '/feedback',
  )
  for (const dialogName of ['How it works', 'Games', 'Guidelines']) {
    const trigger = footer.getByRole('button', { name: dialogName, exact: true })
    await expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
  }
  // The legal links live in the Guidelines dialog and all open real pages.
  await footer.getByRole('button', { name: 'Guidelines', exact: true }).click()
  const guidelinesDialog = page.getByRole('dialog', { name: 'Guidelines' })
  await expect(guidelinesDialog).toBeVisible()
  for (const [name, href] of [
    ['Community guidelines', '/guidelines'],
    ['Safety', '/safety'],
    ['Privacy policy', '/privacy'],
    ['Terms and conditions', '/terms'],
  ] as const) {
    // Each row is one link whose accessible name is the label plus its summary.
    await expect(guidelinesDialog.locator('a.legal-list__link', { hasText: name })).toHaveAttribute(
      'href',
      href,
    )
  }
  await expect(page.locator('[data-staged]')).toHaveCount(0)
})

// -------------------------------------------------------- 2. four themes

test('all four themes hold at phone, tablet and desktop widths', async ({ browser }) => {
  for (const theme of THEMES) {
    const context = await contextAt(browser, 1440, 960)
    const page = await context.newPage()
    await page.addInitScript((key) => {
      window.localStorage.setItem('gc.theme', key)
    }, theme.key)
    await page.goto('/')
    await settled(page)
    for (const bp of [BREAKPOINTS[0], BREAKPOINTS[3], BREAKPOINTS[4]]) {
      await page.setViewportSize({ width: bp.width, height: bp.height })
      await page.waitForTimeout(80)
      const state = await page.evaluate(() => ({
        theme: document.documentElement.getAttribute('data-theme'),
        bg: getComputedStyle(document.body).backgroundColor,
      }))
      expect(state.theme, `${theme.label} @ ${bp.width}px`).toBe(theme.key)
      expect(state.bg, `${theme.label} @ ${bp.width}px`).toBe(theme.bodyBg)
      const report = await overflowReport(page)
      expect(
        report.scrollWidth,
        `${theme.label} @ ${bp.width}px: ${report.offenders.join(' | ')}`,
      ).toBeLessThanOrEqual(report.clientWidth + 1)
    }
    await context.close()
  }
})

// --------------------------------------------- 3. keyboard / screen reader

test('phone keyboard flow: skip link, navigation sheet focus trap, Escape returns focus', async ({
  browser,
}) => {
  const context = await contextAt(browser, 360, 800, { signedIn: true })
  const page = await context.newPage()
  await page.goto('/dashboard')
  await expect(page.locator('.dash[data-ready="true"]')).toBeVisible()

  // The first tab stop is the skip link; while focused it is on screen.
  await page.keyboard.press('Tab')
  const skip = page.locator('a.skip-link')
  await expect(skip).toBeFocused()
  const skipBox = await skip.boundingBox()
  expect(skipBox?.width ?? 0).toBeGreaterThan(1)
  expect(skipBox?.height ?? 0).toBeGreaterThan(1)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#main$/)
  expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('main')

  // Open the navigation sheet from the keyboard.
  const menuButton = page.getByRole('button', { name: 'Open menu' })
  await menuButton.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Menu' })
  await expect(dialog).toBeVisible()

  // Every destination is a real link, never a staged notice button.
  await expect(dialog.locator('[data-staged]')).toHaveCount(0)
  for (const name of [
    'Dashboard',
    'Settings',
    'Rooms',
    'Games',
    'Friends',
    'Chats',
    'Notifications',
  ]) {
    await expect(dialog.getByRole('link', { name, exact: true })).toBeVisible()
  }
  await expect(dialog.getByRole('link', { name: 'Your profile' })).toBeVisible()

  // Focus is inside the sheet and stays there through forward and backward tabbing.
  const focusInside = () =>
    page.evaluate(() => {
      const open = document.querySelector('dialog[open]')
      return Boolean(open && document.activeElement && open.contains(document.activeElement))
    })
  expect(await focusInside()).toBe(true)
  let moved = 0
  let previous = await page.evaluate(() => document.activeElement?.outerHTML?.slice(0, 80) ?? '')
  for (let index = 0; index < 22; index += 1) {
    await page.keyboard.press('Tab')
    expect(await focusInside()).toBe(true)
    const current = await page.evaluate(() => document.activeElement?.outerHTML?.slice(0, 80) ?? '')
    if (current !== previous) moved += 1
    previous = current
  }
  for (let index = 0; index < 22; index += 1) {
    await page.keyboard.press('Shift+Tab')
    expect(await focusInside()).toBe(true)
  }
  expect(moved).toBeGreaterThan(2)

  // Escape closes the sheet and hands focus back to the menu button.
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(menuButton).toBeFocused()
  await context.close()
})

test('footer dialogs are keyboard-modal and labelled, and sign-in fields have accessible names', async ({
  page,
}) => {
  await page.goto('/')
  await settled(page)
  const trigger = page.getByRole('button', { name: 'How it works', exact: true })
  await trigger.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'How it works' })
  await expect(dialog).toBeVisible()
  const inside = () =>
    page.evaluate(() => {
      const open = document.querySelector('dialog[open]')
      return Boolean(open && document.activeElement && open.contains(document.activeElement))
    })
  expect(await inside()).toBe(true)
  for (let index = 0; index < 15; index += 1) {
    await page.keyboard.press('Tab')
    expect(await inside()).toBe(true)
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()

  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  await expect(page.getByLabel('Account ID')).toBeVisible()
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeEnabled()
  // Submitting an empty form explains the problem in text tied to the fields.
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  const handleField = page.getByLabel('Account ID')
  await expect(handleField).toHaveAttribute('aria-invalid', 'true')
  const describedBy = await handleField.getAttribute('aria-describedby')
  expect(describedBy).toBeTruthy()
  await expect(page.locator(`#${describedBy}`)).toBeVisible()
  // Every input has an accessible name.
  const unnamed = await page.evaluate(() => {
    const fields = Array.from(
      document.querySelectorAll<HTMLInputElement>('input:not([type="hidden"])'),
    )
    return fields.filter((field) => {
      if (field.getAttribute('aria-label')) return false
      const labelled =
        (field.id && document.querySelector(`label[for="${CSS.escape(field.id)}"]`)) ||
        field.closest('label')
      return !labelled
    }).length
  })
  expect(unnamed).toBe(0)
})

// ---------------------- 4. reduced motion, zoom, large text, long IDs, Bangla

test('reduced motion and 200% zoom hold on public and member pages', async ({ browser }) => {
  // 720x480 is 1440x960 viewed at 200% zoom.
  const context = await contextAt(browser, 720, 480, {
    signedIn: true,
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  for (const route of ['/', '/privacy', '/dashboard', '/messages']) {
    await page.goto(route, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('main').first(), route).toBeVisible()
    await settled(page)
    const report = await overflowReport(page)
    expect(
      report.scrollWidth,
      `${route} @ 200% zoom: ${report.offenders.join(' | ')}`,
    ).toBeLessThanOrEqual(report.clientWidth + 1)
    const motion = await page.evaluate(() => {
      const parse = (value: string) =>
        value.split(',').map((part) => parseFloat(part) * (part.includes('ms') ? 0.001 : 1))
      let maxTransition = 0
      for (const element of Array.from(
        document.querySelectorAll<HTMLElement>('a, button, .btn, .tag, .switch'),
      )) {
        const style = getComputedStyle(element)
        for (const value of [
          ...parse(style.transitionDuration),
          ...parse(style.animationDuration),
        ]) {
          maxTransition = Math.max(maxTransition, value)
        }
      }
      const running = document
        .getAnimations()
        .filter((animation) => animation.playState === 'running').length
      return { maxTransition, running }
    })
    expect(motion.maxTransition, route).toBeLessThanOrEqual(0.00002)
    expect(motion.running, route).toBe(0)
  }
  await context.close()
})

test('large text, long account IDs, a missing room and Bangla sample text do not break the phone layout', async ({
  browser,
}) => {
  const context = await contextAt(browser, 360, 800, { signedIn: true })
  const page = await context.newPage()
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))

  // Large text: double the root font size on the safety page and the landing page.
  for (const route of ['/', '/safety']) {
    await page.goto(route, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('main').first()).toBeVisible()
    await settled(page)
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await page.waitForTimeout(100)
    const report = await overflowReport(page)
    expect(
      report.scrollWidth,
      `${route} @ 200% text: ${report.offenders.join(' | ')}`,
    ).toBeLessThanOrEqual(report.clientWidth + 1)
  }

  // A very long account ID in the profile route shows the not-found state.
  const longId = 'a'.repeat(120)
  const profile = await page.goto(`/profile/${longId}`, { waitUntil: 'domcontentloaded' })
  expect(profile?.status()).toBe(200)
  await expect(page.locator('main').first()).toBeVisible()
  await settled(page)
  const profileReport = await overflowReport(page)
  expect(profileReport.scrollWidth, profileReport.offenders.join(' | ')).toBeLessThanOrEqual(
    profileReport.clientWidth + 1,
  )
  await expect(page.getByRole('heading').first()).toBeVisible()

  // A long unknown room ID shows the room's own state with a way back.
  await page.goto(`/room/${'room-'.repeat(20)}`, { waitUntil: 'domcontentloaded' })
  await expect(page.locator('main').first()).toBeVisible()
  await settled(page)
  const roomReport = await overflowReport(page)
  expect(roomReport.scrollWidth, roomReport.offenders.join(' | ')).toBeLessThanOrEqual(
    roomReport.clientWidth + 1,
  )

  // Bangla sample text in the page's own text styles: renders with a real
  // fallback font and never widens the document.
  await page.goto('/safety', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('main').first()).toBeVisible()
  await settled(page)
  const bangla = await page.evaluate(() => {
    const host = document.querySelector('main') ?? document.body
    const sample = document.createElement('p')
    sample.textContent =
      '\u09ac\u09be\u0982\u09b2\u09be\u09a6\u09c7\u09b6\u09c7\u09b0 \u09ac\u09bf\u09b6\u09cd\u09ac\u09ac\u09bf\u09a6\u09cd\u09af\u09be\u09b2\u09df \u09b6\u09bf\u0995\u09cd\u09b7\u09be\u09b0\u09cd\u09a5\u09c0\u09a6\u09c7\u09b0 \u099c\u09a8\u09cd\u09af \u09a8\u09bf\u09b0\u09be\u09aa\u09a6 \u0986\u09a1\u09cd\u09a1\u09be\u0964'
    host.appendChild(sample)
    const rect = sample.getBoundingClientRect()
    const result = {
      width: rect.width,
      height: rect.height,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    }
    sample.remove()
    return result
  })
  expect(bangla.width).toBeGreaterThan(0)
  expect(bangla.height).toBeGreaterThan(10)
  expect(bangla.overflow).toBe(false)
  expect(pageErrors).toEqual([])
  await context.close()
})

// ------------------------- 5. loading, error, empty, offline, permissions

test('loading, error and retry states work at phone width', async ({ browser }) => {
  const context = await contextAt(browser, 360, 800, { signedIn: true })
  const page = await context.newPage()

  // Loading: hold the dashboard response back and observe the status line.
  let release: (() => void) | null = null
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/dashboard', async (route) => {
    await gate
    await route.continue()
  })
  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' })
  const loading = page.getByRole('status').filter({ hasText: 'Loading your dashboard' })
  await expect(loading).toBeVisible()
  release?.()
  await expect(page.locator('.dash[data-ready="true"]')).toBeVisible()
  await page.unroute('**/api/dashboard')

  // Error: a 500 from the API shows the error state with a working retry.
  await page.route('**/api/dashboard', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } }),
    }),
  )
  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' })
  // Scoped to the error card: Next's own route announcer is also role=alert.
  const alert = page
    .locator('[role="alert"]')
    .filter({ hasText: 'We couldn\u2019t load your dashboard right now.' })
  await expect(alert).toBeVisible()
  await expect(alert).toContainText('We couldn\u2019t load your dashboard right now.')
  const errorReport = await overflowReport(page)
  expect(errorReport.scrollWidth).toBeLessThanOrEqual(errorReport.clientWidth + 1)
  await page.unroute('**/api/dashboard')
  await alert.getByRole('button', { name: 'Try again' }).click()
  await expect(page.locator('.dash[data-ready="true"]')).toBeVisible()
  await context.close()
})

test('empty states, offline handling and permission-denied states are explained', async ({
  browser,
}) => {
  const context = await contextAt(browser, 360, 800, { signedIn: true })
  const page = await context.newPage()

  // Empty content: a fresh member sees honest empty states, not an error.
  await page.goto('/friends')
  await expect(page.locator('[data-empty="friends"]')).toBeVisible()
  await page.goto('/messages')
  await settled(page)
  // At phone width the inbox becomes a chip row and its "No conversations
  // yet" line is hidden; the visible empty state is the thread placeholder.
  await expect(page.locator('[data-empty="no-conversation"]')).toBeVisible()
  await page.goto('/notifications')
  await expect(page.locator('[data-empty="notifications"]')).toBeVisible()

  // Permission denied: a member cannot open the owner console.
  await page.goto('/admin')
  await expect(page).toHaveURL(/\/admin\/login$/)
  await expect(page.locator('main').first()).toBeVisible()

  // Offline: dropping the network swaps the page for the offline screen and
  // coming back restores the live page.
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')
  await context.setOffline(true)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('You\u2019re offline')
  const offlineReport = await overflowReport(page)
  expect(offlineReport.scrollWidth).toBeLessThanOrEqual(offlineReport.clientWidth + 1)
  const help = page.getByRole('link', { name: 'Need help?' })
  await expect(help).toHaveAttribute('href', '/safety')
  await context.setOffline(false)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')
  await context.close()

  // An anonymous visitor asking for a member page is sent to sign in.
  const anonymous = await contextAt(browser, 360, 800)
  const anonPage = await anonymous.newPage()
  await anonPage.goto('/dashboard')
  await expect(anonPage).toHaveURL(/\/login/)
  await expect(anonPage.locator('main').first()).toBeVisible()
  await anonymous.close()
})

// ------------------------------------------------ 6. live-region restraint

test('live regions stay restrained: none on the landing page, never nested', async ({
  browser,
}) => {
  const context = await contextAt(browser, 360, 800, { signedIn: true })
  const page = await context.newPage()

  // Next.js mounts its own route announcer (#__next-route-announcer__,
  // aria-live="assertive") after hydration; it is framework chrome, not a
  // product live region, so it is excluded from the product count.
  const LIVE = '[aria-live]:not(#__next-route-announcer__)'
  await page.goto('/')
  await settled(page)
  expect(await page.locator(LIVE).count()).toBe(0)

  for (const route of ['/messages', '/notifications', '/dashboard', '/games']) {
    await page.goto(route, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('main').first(), route).toBeVisible()
    await settled(page)
    const regions = await page.evaluate(() => {
      const live = Array.from(
        document.querySelectorAll<HTMLElement>('[aria-live]:not(#__next-route-announcer__)'),
      )
      return {
        count: live.length,
        nested: live.filter((element) => element.parentElement?.closest('[aria-live]')).length,
        longest: Math.max(0, ...live.map((element) => (element.textContent ?? '').trim().length)),
      }
    })
    expect(regions.nested, `${route} nested live regions`).toBe(0)
    expect(regions.count, `${route} live region count`).toBeLessThanOrEqual(4)
    // A polite region should announce a status, not a whole transcript.
    expect(regions.longest, `${route} longest live announcement`).toBeLessThanOrEqual(400)
  }
  await context.close()
})
