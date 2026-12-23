import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'
import { e2eVerificationTicket } from './helpers/verification'

/**
 * Phase 15 end-to-end checks in the real production topology (see
 * playwright.config.ts): real registered members, real one-time guests, real
 * live rooms, the real built web app and the real API behind the gateway.
 *
 * - Report (member): Nadia opens Rafi's participant sheet in a real Duo room,
 *   opens the Report window from the menu, checks the incoming message as
 *   evidence, hits a dropped connection on the first submit, retries with the
 *   same submission id and reads the stored receipt. The reported member is
 *   never told anything.
 * - Report (guest): a guest reports the member with evidence and the browser
 *   block; the guest block is stored, the room ends for both and the guest's
 *   confirmation stays readable over the ended room.
 * - Feedback: an anonymous visitor follows the landing footer's Feedback link
 *   to /feedback, validates the form, retries a dropped send and sees the
 *   private confirmation. Nothing is ever published back on the page.
 *
 * Storage, owner-only queues, duplicate protection, target isolation and the
 * evidence rules are covered at the API level in tests/integration/reporting.test.ts.
 */

const BASE_URL = process.env.E2E_ORIGIN ?? `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 3100}`
const VIEWPORT = { width: 1440, height: 960 }
const WAIT = { timeout: 20_000 }

function trackPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

interface Guest {
  context: BrowserContext
  page: Page
  nickname: string
}

interface Member {
  context: BrowserContext
  page: Page
  nickname: string
  handle: string
  tag: string
  publicRef: string
}

let uniqueCounter = 0
function uniqueSuffix(): string {
  uniqueCounter += 1
  return `${Math.random().toString(36).slice(2, 5)}${uniqueCounter}`.toUpperCase().slice(0, 4)
}

async function newGuest(browser: Browser, base: string): Promise<Guest> {
  const context = await browser.newContext({ viewport: VIEWPORT })
  const nickname = `${base}${uniqueSuffix()}`.slice(0, 20)
  const created = await context.request.post(`${BASE_URL}/api/auth/guest`, {
    headers: { origin: BASE_URL, 'x-gc-client': 'web' },
    data: { nickname },
  })
  expect(created.status(), await created.text()).toBe(200)
  const page = await context.newPage()
  return { context, page, nickname }
}

async function newMember(
  browser: Browser,
  base: string,
  gender: 'MALE' | 'FEMALE',
  universitySlug = 'brac-university',
): Promise<Member> {
  const context = await browser.newContext({ viewport: VIEWPORT })
  const nickname = `${base}${uniqueSuffix()}`.slice(0, 20)
  const password = `MuddyPass1${uniqueSuffix()}`
  const registered = await context.request.post(`${BASE_URL}/api/auth/register`, {
    headers: { origin: BASE_URL, 'x-gc-client': 'web' },
    data: {
      nickname,
      password,
      gender,
      dateOfBirth: '2003-08-14',
      universitySlug,
      major: { kind: 'catalog', slug: 'cse' },
      interests: ['gaming', 'music', 'anime'],
      hobbies: ['#Gardening'],
      recoveryAnswer: 'Biryani',
      acceptedTerms: true,
      verificationTicket: e2eVerificationTicket(universitySlug),
    },
  })
  expect(registered.status(), await registered.text()).toBe(201)
  const body = (await registered.json()) as {
    account: { publicRef: string; handle: string; nickname: string }
  }
  const login = await context.request.post(`${BASE_URL}/api/auth/login`, {
    headers: { origin: BASE_URL, 'x-gc-client': 'web' },
    data: { handle: body.account.handle, password, rememberMe: false },
  })
  expect(login.status(), await login.text()).toBe(200)
  const page = await context.newPage()
  const handle = body.account.handle
  return {
    context,
    page,
    nickname: body.account.nickname,
    handle,
    tag: handle.split('#')[1] ?? '',
    publicRef: body.account.publicRef,
  }
}

async function closeAll(...contexts: BrowserContext[]): Promise<void> {
  for (const context of contexts) await context.close().catch(() => undefined)
}

function headingOf(page: Page): Promise<string> {
  return page
    .locator('h1')
    .first()
    .innerText({ timeout: 2000 })
    .then((text) => text.replace(/\s+/g, ' ').trim())
    .catch(() => '')
}

async function pickRoom(page: Page, roomType: 'duo' | 'squad'): Promise<void> {
  const row = page.locator(`.rooms-list .rooms-row[data-room-type="${roomType}"]`)
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await page.goto('/rooms')
    await expect(row).toBeVisible(WAIT)
    await expect(row).toBeEnabled(WAIT)
    await row.click()
    try {
      await expect(page).toHaveURL(/\/matchmaking$/, { timeout: 4000 })
      return
    } catch {
      await page.waitForTimeout(350)
    }
  }
  await expect(page).toHaveURL(/\/matchmaking$/, WAIT)
}

async function waitForMatch(page: Page): Promise<string | null> {
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    const heading = await headingOf(page)
    if (heading === "You're in a room.") {
      const open = page.getByRole('link', { name: 'Open room' })
      const href = await open.getAttribute('href', { timeout: 5000 }).catch(() => null)
      if (href && /^\/room\/[^/]+$/.test(href)) return href
    }
    if (heading === 'No search running.') return null
    await page.waitForTimeout(200)
  }
  return null
}

async function joinRoom(page: Page, roomType: 'duo' | 'squad'): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await pickRoom(page, roomType)
    const href = await waitForMatch(page)
    if (href) return href
    await page.waitForTimeout(300)
  }
  throw new Error(`no ${roomType} room after 5 search attempts`)
}

async function openRoom(page: Page, href: string): Promise<void> {
  await page.goto(href)
  await expect(page.locator('[data-room-live="true"][data-room-state="open"]')).toBeVisible({
    timeout: 25_000,
  })
}

function composerOf(page: Page): Locator {
  return page.getByRole('textbox', { name: 'Message' })
}

function logOf(page: Page): Locator {
  return page.getByRole('log', { name: 'Room messages' })
}

async function sendMessage(page: Page, body: string): Promise<void> {
  const composer = composerOf(page)
  await expect(composer).toBeEnabled(WAIT)
  await composer.click()
  await composer.fill(body)
  await composer.press('Enter')
}

/** Opens the header participant list, picks one person and returns the sheet dialog. */
async function openParticipantSheet(page: Page, handle: string): Promise<Locator> {
  await page.locator('.room-live__id').click()
  const participants = page.getByRole('dialog', { name: 'Participants' })
  await expect(participants).toBeVisible(WAIT)
  await participants.locator('.room-member').filter({ hasText: handle }).click()
  const sheet = page.getByRole('dialog', { name: handle })
  await expect(sheet).toBeVisible(WAIT)
  return sheet
}

/** Matches `a` and `b` into one fresh Duo room and opens it in both tabs. */
async function matchDuo(a: Page, b: Page): Promise<void> {
  const [hrefA, hrefB] = await Promise.all([joinRoom(a, 'duo'), joinRoom(b, 'duo')])
  expect(hrefB).toBe(hrefA)
  await openRoom(a, hrefA)
  await openRoom(b, hrefA)
}

test.describe('Phase 15 - Reporting window, guest blocks and footer feedback', () => {
  test.use({ viewport: VIEWPORT })

  test('a member reports a peer with selected evidence: validation, dropped-connection retry, stored receipt, and the peer is never told', async ({
    browser,
  }) => {
    test.setTimeout(150_000)
    const nadia = await newMember(browser, 'Nad', 'FEMALE', 'brac-university')
    const rafi = await newMember(browser, 'Raf', 'MALE', 'north-south-university')
    const errors = [...trackPageErrors(nadia.page), ...trackPageErrors(rafi.page)]
    try {
      await matchDuo(nadia.page, rafi.page)
      await sendMessage(rafi.page, 'You are so boring, leave.')
      await expect(logOf(nadia.page).locator('[data-side="in"] .room-live__bubble')).toHaveText(
        'You are so boring, leave.',
        WAIT,
      )

      // ---- Open the sheet and back out of the Report window first: closing
      // it returns to the sheet with focus on the Report button and files
      // nothing.
      const posted: Array<{ submissionId: string; [key: string]: unknown }> = []
      const blockRequests: string[] = []
      nadia.page.on('request', (request) => {
        if (request.method() === 'POST' && request.url().endsWith('/api/blocks')) {
          blockRequests.push(request.postData() ?? '')
        }
      })
      let attempts = 0
      await nadia.page.route('**/api/reports', async (route) => {
        const request = route.request()
        if (request.method() !== 'POST') return route.continue()
        attempts += 1
        posted.push(JSON.parse(request.postData() ?? '{}'))
        if (attempts === 1) return route.abort('failed')
        return route.continue()
      })

      let sheet = await openParticipantSheet(nadia.page, rafi.handle)
      const reportWindow = nadia.page.getByRole('dialog', { name: 'Report a user' })
      await sheet.getByRole('button', { name: 'Report' }).click()
      await expect(reportWindow).toBeVisible(WAIT)
      await reportWindow.getByRole('button', { name: 'Cancel' }).click()
      await expect(reportWindow).toHaveCount(0)
      sheet = nadia.page.getByRole('dialog', { name: rafi.handle })
      await expect(sheet).toBeVisible(WAIT)
      await expect(sheet.getByRole('button', { name: 'Report' })).toBeFocused()
      expect(posted).toHaveLength(0)

      // ---- Reopen: identity, categories, only the incoming message offered
      // as evidence, and a required description.
      await sheet.getByRole('button', { name: 'Report' }).click()
      await expect(reportWindow).toBeVisible(WAIT)
      await expect(reportWindow).toContainText(rafi.handle)
      await expect(reportWindow).toContainText('NSU  \u00b7  M')
      const category = reportWindow.getByRole('combobox', { name: 'Category' })
      await expect(category).toHaveValue('HARASSMENT')
      await expect(category.locator('option')).toHaveCount(10)
      await category.selectOption('BULLYING')
      await expect(reportWindow.locator('.safety-select b')).toHaveText('Bullying')

      const boxes = reportWindow.getByRole('checkbox')
      await expect(boxes).toHaveCount(2)
      await expect(boxes.nth(0)).not.toBeChecked()
      await expect(boxes.nth(1)).not.toBeChecked()
      await expect(reportWindow).toContainText('Include the selected message as evidence')
      await expect(reportWindow).toContainText(`Also block ${rafi.nickname}`)

      // Blank reason: inline error, focus on the textarea, no request.
      await reportWindow.getByRole('button', { name: 'Submit report' }).click()
      await expect(reportWindow.getByRole('alert')).toHaveText(
        'Tell us what happened so the team can review your report.',
      )
      await expect(reportWindow.getByRole('textbox', { name: 'What happened?' })).toBeFocused()
      expect(posted).toHaveLength(0)

      await reportWindow
        .locator('label.safety-check')
        .filter({ hasText: 'Include the selected message as evidence' })
        .click()
      await expect(boxes.nth(0)).toBeChecked()
      await reportWindow
        .getByRole('textbox', { name: 'What happened?' })
        .fill('They kept mocking me after I asked them to stop.')

      // ---- First submit: the connection drops. The retry reuses the same
      // submission id and the server stores the report once.
      await reportWindow.getByRole('button', { name: 'Submit report' }).click()
      await expect(reportWindow.getByRole('alert')).toContainText('couldn\u2019t reach the server')
      await expect(reportWindow.getByRole('status')).toHaveCount(0)
      await expect(reportWindow.getByRole('button', { name: 'Cancel' })).toBeEnabled()

      await reportWindow.getByRole('button', { name: 'Try again' }).click()
      const done = reportWindow.getByRole('status')
      await expect(done).toBeVisible(WAIT)
      await expect(done).toContainText('Report sent')
      await expect(done).toContainText(
        'Only the message you selected and what you wrote are saved with this report.',
      )
      await expect(done).toContainText('The other person is never told who reported them.')
      await expect(done).toContainText(/Reference [0-9a-f-]{36}/)
      await expect(done).toBeFocused()

      expect(posted).toHaveLength(2)
      const first = posted[0]
      const second = posted[1]
      expect(first?.submissionId).toBe(second?.submissionId)
      expect(typeof first?.submissionId).toBe('string')
      expect(second).toMatchObject({
        target: { kind: 'member', ref: rafi.publicRef },
        category: 'BULLYING',
        reason: 'They kept mocking me after I asked them to stop.',
        block: false,
      })
      expect(second?.evidence).toHaveLength(1)
      const evidenceRefs = second?.evidence as Array<{ messageId: string }>
      expect(evidenceRefs[0]?.messageId).toMatch(/^m-[A-Za-z0-9-]+$/)

      // No block was requested (the box was left unticked) and the room keeps
      // working for both.
      expect(blockRequests).toEqual([])

      await done.getByRole('button', { name: 'Done' }).click()
      await expect(reportWindow).toHaveCount(0)
      await expect(
        nadia.page.locator('[data-room-live="true"][data-room-state="open"]'),
      ).toBeVisible()

      // ---- Privacy: the reported member's tab shows no notice about being
      // reported and no reporter identity, and can still chat normally.
      await expect(rafi.page.locator('dialog[open]')).toHaveCount(0)
      await expect(rafi.page.getByText(/Report sent|was reported|reported you/i)).toHaveCount(0)
      await sendMessage(nadia.page, 'The soundtrack is so good.')
      await expect(logOf(rafi.page).locator('[data-side="in"] .room-live__bubble')).toHaveText(
        'The soundtrack is so good.',
        WAIT,
      )
      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, rafi.context)
    }
  })

  test('a guest reports the member with evidence and a browser block, leaves the room, and keeps the confirmation', async ({
    browser,
  }) => {
    test.setTimeout(150_000)
    const nadia = await newMember(browser, 'Nad', 'FEMALE', 'brac-university')
    const rafi = await newGuest(browser, 'Rafi')
    const errors = [...trackPageErrors(nadia.page), ...trackPageErrors(rafi.page)]
    try {
      await matchDuo(nadia.page, rafi.page)
      await sendMessage(nadia.page, 'The soundtrack is so good.')
      await expect(logOf(rafi.page).locator('[data-side="in"] .room-live__bubble')).toHaveText(
        'The soundtrack is so good.',
        WAIT,
      )

      const reportBodies: Array<Record<string, unknown>> = []
      const guestBlocks: Array<Record<string, unknown>> = []
      rafi.page.on('request', (request) => {
        if (request.method() !== 'POST') return
        if (request.url().endsWith('/api/reports')) {
          reportBodies.push(JSON.parse(request.postData() ?? '{}') as Record<string, unknown>)
        }
        if (request.url().endsWith('/api/safety/guest-block')) {
          guestBlocks.push(JSON.parse(request.postData() ?? '{}') as Record<string, unknown>)
        }
      })

      const sheet = await openParticipantSheet(rafi.page, nadia.handle)
      await sheet.getByRole('button', { name: 'Report' }).click()
      const reportWindow = rafi.page.getByRole('dialog', { name: 'Report a user' })
      await expect(reportWindow).toBeVisible(WAIT)
      await expect(reportWindow).toContainText(nadia.handle)
      await expect(reportWindow).toContainText('BRACU')

      const boxes = reportWindow.getByRole('checkbox')
      await expect(boxes).toHaveCount(2)
      await expect(reportWindow).toContainText('Include the selected message as evidence')
      await expect(reportWindow).toContainText(`Also block ${nadia.nickname}`)
      await reportWindow
        .locator('label.safety-check')
        .filter({ hasText: 'Include the selected message as evidence' })
        .click()
      await reportWindow
        .locator('label.safety-check')
        .filter({ hasText: `Also block ${nadia.nickname}` })
        .click()
      await expect(boxes.nth(0)).toBeChecked()
      await expect(boxes.nth(1)).toBeChecked()
      await reportWindow
        .getByRole('textbox', { name: 'What happened?' })
        .fill('Kept messaging me after I stopped answering.')
      await reportWindow.getByRole('button', { name: 'Submit report' }).click()

      // ---- The report is stored, then the guest browser block is stored and
      // the guest leaves: the room ends for both while the confirmation stays
      // readable in the open Report window.
      const done = reportWindow.getByRole('status')
      await expect(done).toBeVisible(WAIT)
      await expect(done).toContainText('Report sent')
      await expect(done).toContainText(
        `${nadia.nickname} is blocked for this browser. You\u2019ve left the room.`,
      )
      await expect(done).toContainText(/Reference [0-9a-f-]{36}/)

      expect(reportBodies).toHaveLength(1)
      expect(reportBodies[0]).toMatchObject({
        target: { kind: 'member', ref: nadia.publicRef },
        category: 'HARASSMENT',
        reason: 'Kept messaging me after I stopped answering.',
        block: false,
      })
      expect(reportBodies[0]?.evidence).toHaveLength(1)
      expect(guestBlocks).toEqual([{ ref: nadia.publicRef }])

      // The member's side ends neutrally and never learns who reported or
      // blocked them.
      const nadiaEnded = nadia.page.locator('[data-room-live="true"][data-room-state="ended"]')
      await expect(nadiaEnded).toBeVisible(WAIT)
      await expect(nadia.page.getByText(/Report sent|reported you|blocked by/i)).toHaveCount(0)

      await done.getByRole('button', { name: 'Done' }).click()
      await expect(reportWindow).toHaveCount(0)
      await expect(
        rafi.page.locator('[data-room-live="true"][data-room-state="ended"]'),
      ).toBeVisible(WAIT)
      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, rafi.context)
    }
  })

  test('the footer Feedback link opens the private form: validation, dropped-connection retry, confirmation and nothing published', async ({
    browser,
  }) => {
    test.setTimeout(60_000)
    const context = await browser.newContext({ viewport: VIEWPORT })
    const page = await context.newPage()
    const errors = trackPageErrors(page)
    try {
      await page.goto('/')
      const footerFeedback = page.locator('.footer').getByRole('link', { name: 'Feedback' })
      await expect(footerFeedback).toBeVisible(WAIT)
      await expect(footerFeedback).toHaveAttribute('href', '/feedback')
      await footerFeedback.click()
      await expect(page).toHaveURL(/\/feedback$/, WAIT)

      await expect(page.getByRole('heading', { name: 'Your feedback' })).toBeVisible(WAIT)
      await expect(page.getByText('Only the getconnected team will see this.')).toBeVisible()

      // ---- Five-star radiogroup, keyboard operable, and the field labels.
      const stars = page.getByRole('radio')
      await expect(stars).toHaveCount(5)
      for (const star of await stars.all())
        await expect(star).toHaveAttribute('aria-checked', 'false')
      await stars.nth(0).focus()
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      await expect(stars.nth(2)).toHaveAttribute('aria-checked', 'true')
      await stars.nth(3).click()
      await expect(stars.nth(3)).toHaveAttribute('aria-checked', 'true')
      for (const index of [0, 1, 2, 4]) {
        await expect(stars.nth(index)).toHaveAttribute('aria-checked', 'false')
      }

      const category = page.getByRole('combobox', { name: 'Category' })
      await expect(category.locator('option')).toHaveCount(8)
      const nickname = page.getByRole('textbox', { name: 'Nickname (optional)' })
      const feedback = page.getByRole('textbox', { name: 'Feedback' })
      await expect(nickname).toHaveValue('')
      await expect(feedback).toHaveValue('')

      // ---- Required note: inline error, focus on the textarea, no request.
      const posted: Array<{ submissionId: string; [key: string]: unknown }> = []
      let attempts = 0
      await page.route('**/api/feedback', async (route) => {
        const request = route.request()
        if (request.method() !== 'POST') return route.continue()
        attempts += 1
        posted.push(JSON.parse(request.postData() ?? '{}'))
        if (attempts === 1) return route.abort('failed')
        return route.continue()
      })

      const feedbackForm = page.locator('.feedback-frame')
      const formAlert = feedbackForm.getByRole('alert')
      await feedbackForm.getByRole('button', { name: 'Send feedback' }).click()
      await expect(formAlert).toHaveText('Write a short note so the team knows what you think.')
      await expect(feedback).toBeFocused()
      expect(posted).toHaveLength(0)

      await category.selectOption('MATCHMAKING')
      await expect(page.locator('.feedback-frame .safety-select b')).toHaveText('Matchmaking')
      await nickname.fill('Muddy')
      await feedback.fill('I\u2019d love to see more suggested hobbies.')

      // ---- First send drops; retry reuses the submission id and succeeds.
      await feedbackForm.getByRole('button', { name: 'Send feedback' }).click()
      await expect(formAlert).toContainText('couldn\u2019t reach the server')
      await expect(feedbackForm.getByRole('status')).toHaveCount(0)
      await feedbackForm.getByRole('button', { name: 'Try again' }).click()

      const done = feedbackForm.getByRole('status')
      await expect(done).toBeVisible(WAIT)
      await expect(done).toContainText('Feedback sent')
      await expect(done).toContainText('never published')
      await expect(done).toContainText(/Reference [0-9a-f-]{36}/)
      await expect(done).toBeFocused()

      expect(posted).toHaveLength(2)
      expect(posted[0]?.submissionId).toBe(posted[1]?.submissionId)
      expect(posted[1]).toMatchObject({
        nickname: 'Muddy',
        rating: 4,
        category: 'MATCHMAKING',
        body: 'I\u2019d love to see more suggested hobbies.',
      })

      // ---- Nothing was published: the confirmation stays private and the
      // note is not shown anywhere on the page or the landing page.
      await expect(page.locator('body')).not.toContainText('more suggested hobbies')
      await expect(page.locator('body')).not.toContainText('testimonial')
      await done.getByRole('link', { name: 'Done' }).click()
      await expect(page).toHaveURL(
        new RegExp(`${BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/$`),
        WAIT,
      )
      await expect(page.locator('body')).not.toContainText('more suggested hobbies')

      // ---- A guest cookie is never created by sending feedback.
      const cookiesBefore = await context.cookies(BASE_URL)
      expect(cookiesBefore.map((cookie) => cookie.name)).not.toContain('gc_session')
      expect(errors).toEqual([])
    } finally {
      await context.close().catch(() => undefined)
    }
  })
})
