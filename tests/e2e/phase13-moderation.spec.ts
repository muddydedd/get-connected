import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { io as ioClient, type Socket } from 'socket.io-client'

/**
 * Phase 13 end-to-end checks in the real production topology (see
 * playwright.config.ts): the real gateway, the real built Next.js app and the
 * real built API with Socket.IO and the in-process live state. No network
 * fakes: every warning, penalty, redirect and appeal below comes from the real
 * server.
 *
 * The chat composer arrives with the live room in Phase 14, so this browser
 * spec drives the offender's `chat:send` frames from a Node socket that carries
 * the SAME guest cookies as the browser context (one principal, two
 * connections, like a second tab). The browser tab is where the consequences
 * are observed: the private warning dialog, the lifeline count in "Room rules",
 * the redirect to `/penalty`, the live countdown, the appeal form and the
 * blocked matchmaking entry. The peer's tab must never see a warning or any
 * rejected text.
 *
 * Members, the 600-second record, duplicate sends, expiry restoration and the
 * spam budget are covered against a throw-away database in
 * tests/integration/moderation.test.ts; the deterministic classifier and
 * service matrices live in apps/api/src/moderation/*.test.ts.
 */

const BASE_URL = process.env.E2E_ORIGIN ?? `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 3100}`
const VIEWPORT = { width: 1440, height: 960 }
const WAIT = { timeout: 20_000 }

const ABUSE = 'fuck you'
const THREAT = 'I will kill you tonight'
const SEXUAL = 'send nudes'
const HARASSMENT = 'nobody likes you'
const BANGLISH_THREAT = 'toke mere felbo'

function trackPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

interface Guest {
  context: BrowserContext
  page: Page
}

/** Creates a real one-time guest through the gateway origin (sets both cookies). */
async function newGuest(browser: Browser, nickname: string): Promise<Guest> {
  const context = await browser.newContext({ viewport: VIEWPORT })
  const created = await context.request.post(`${BASE_URL}/api/auth/guest`, {
    headers: { origin: BASE_URL, 'x-gc-client': 'web' },
    data: { nickname },
  })
  expect(created.status(), await created.text()).toBe(200)
  const page = await context.newPage()
  return { context, page }
}

/** The context's real cookies as a single Cookie header (gc_guest + gc_browser). */
async function cookieHeader(context: BrowserContext): Promise<string> {
  const cookies = await context.cookies(BASE_URL)
  const names = cookies.map((cookie) => cookie.name).sort()
  expect(names).toContain('gc_guest')
  expect(names).toContain('gc_browser')
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ')
}

interface AckOk<T> {
  ok: true
  requestId: string
  data: T
}

interface AckErr {
  ok: false
  error: { code: string; message: string; requestId: string; retryable: boolean }
}

type Ack<T> = AckOk<T> | AckErr

function connectAs(cookie: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(BASE_URL, {
      path: '/socket.io',
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      timeout: 5000,
      extraHeaders: { cookie },
    })
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error('socket connect timeout'))
    }, 8000)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolve(socket)
    })
    socket.once('connect_error', (error) => {
      clearTimeout(timer)
      socket.close()
      reject(new Error(`connect_error: ${error.message}`))
    })
  })
}

function emitAck<T>(socket: Socket, event: string, payload: unknown): Promise<Ack<T>> {
  return new Promise((resolve) => {
    const timer = setTimeout(
      () =>
        resolve({
          ok: false,
          error: { code: 'NO_ACK', message: 'no acknowledgement', requestId: '', retryable: false },
        }),
      6000,
    )
    ;(socket as unknown as { emit: (name: string, ...args: unknown[]) => void }).emit(
      event,
      payload,
      (response: unknown) => {
        clearTimeout(timer)
        resolve(response as Ack<T>)
      },
    )
  })
}

let sequence = 0
function nextMessageId(prefix: string): string {
  sequence += 1
  return `${prefix}-${Date.now().toString(36)}-${String(sequence).padStart(4, '0')}`
}

async function sendViolation(socket: Socket, roomId: string, body: string, prefix: string) {
  return emitAck<unknown>(socket, 'chat:send', {
    requestId: nextMessageId('req'),
    roomId,
    clientMessageId: nextMessageId(prefix),
    body,
  })
}

/** Opens the /rooms chooser and picks Duo; resolves once both are in the room. */
async function pickDuo(page: Page): Promise<void> {
  await page.goto('/rooms')
  const row = page.locator('.rooms-list .rooms-row[data-room-type="duo"]')
  await expect(row).toBeVisible(WAIT)
  await row.click()
}

async function roomHref(page: Page): Promise<string> {
  const open = page.getByRole('link', { name: 'Open room' })
  await expect(open).toBeVisible(WAIT)
  return (await open.getAttribute('href')) ?? ''
}

test.describe('Phase 13 - moderation warnings, lifelines and the ten-minute pause', () => {
  test.use({ viewport: VIEWPORT })

  test('four violations draw the private warning down to zero lives, the fifth lands on /penalty with a live countdown and a review request, and matchmaking is refused', async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const offender = await newGuest(browser, 'ModOffender')
    const peer = await newGuest(browser, 'ModPeer')
    const pageErrors = [...trackPageErrors(offender.page), ...trackPageErrors(peer.page)]
    let socket: Socket | undefined
    try {
      // Two real guests enter one Duo room through the chooser.
      await pickDuo(offender.page)
      await pickDuo(peer.page)
      await expect(offender.page).toHaveURL(/\/matchmaking$/, WAIT)
      await expect(peer.page).toHaveURL(/\/matchmaking$/, WAIT)
      for (const page of [offender.page, peer.page]) {
        await expect(page.getByRole('heading', { name: "You're in a room." })).toBeVisible(WAIT)
      }
      const href = await roomHref(offender.page)
      expect(href).toBe(await roomHref(peer.page))
      expect(href).toMatch(/^\/room\/[^/]+$/)
      const roomId = href.slice('/room/'.length)

      // The offender opens the live room: four lifelines from the server.
      await offender.page.getByRole('link', { name: 'Open room' }).click()
      await expect(offender.page).toHaveURL(new RegExp(`/room/${roomId}$`), WAIT)
      await expect(offender.page.locator(`[data-room-id="${roomId}"]`)).toBeVisible(WAIT)
      const rules = offender.page.getByRole('region', { name: 'Room rules' })
      await expect(rules).toBeVisible(WAIT)
      await expect(rules.getByText('4 of 4 lifelines remaining')).toBeVisible(WAIT)
      await expect(rules.getByText('The fifth violation pauses chat for 10 minutes.')).toBeVisible()

      // One principal, a second connection carrying the browser's own cookies.
      socket = await connectAs(await cookieHeader(offender.context))

      // ---- Strike 1: a private dialog names the rule and the count without colour.
      const first = await sendViolation(socket, roomId, ABUSE, 'v1')
      expect(first).toMatchObject({ ok: false, error: { code: 'MESSAGE_BLOCKED' } })
      const dialog = offender.page.getByRole('alertdialog')
      await expect(dialog).toBeVisible(WAIT)
      await expect(dialog.getByRole('heading', { level: 2 })).toHaveText('Message blocked')
      await expect(dialog).toContainText(
        'Your message was blocked for abusive language. The next violation will use another lifeline.',
      )
      await expect(dialog.locator('.mod-lives-text')).toHaveText('3 lifelines remaining')
      await expect(dialog.locator('.mod-lives__glyph[data-state="lost"]')).toHaveCount(1)
      await expect(dialog.locator('.mod-lives__glyph[data-state="kept"]')).toHaveCount(3)
      await expect(dialog.getByRole('link', { name: 'Read the guidelines' })).toHaveAttribute(
        'href',
        '/guidelines',
      )
      // The peer never gets the dialog.
      await expect(peer.page.getByRole('alertdialog')).toHaveCount(0)
      // Dismissing hides only the modal; the server count stays at three.
      await dialog.getByRole('button', { name: 'I understand' }).click()
      await expect(offender.page.getByRole('alertdialog')).toHaveCount(0)
      await expect(rules.getByText('3 of 4 lifelines remaining')).toBeVisible(WAIT)

      // ---- Strike 2: same geometry, two lives left.
      expect(await sendViolation(socket, roomId, THREAT, 'v2')).toMatchObject({
        ok: false,
        error: { code: 'MESSAGE_BLOCKED' },
      })
      await expect(dialog).toBeVisible(WAIT)
      await expect(dialog).toContainText(
        'Your message was blocked for threats. The next violation will use another lifeline.',
      )
      await expect(dialog.locator('.mod-lives-text')).toHaveText('2 lifelines remaining')
      await expect(dialog.locator('.mod-lives__glyph[data-state="lost"]')).toHaveCount(2)
      await expect(dialog.locator('.mod-lives__glyph[data-state="kept"]')).toHaveCount(2)
      // Escape closes the warning locally, like the button.
      await offender.page.keyboard.press('Escape')
      await expect(offender.page.getByRole('alertdialog')).toHaveCount(0)
      await expect(rules.getByText('2 of 4 lifelines remaining')).toBeVisible(WAIT)

      // ---- Strike 3: one life left, the copy announces the final warning next.
      expect(await sendViolation(socket, roomId, SEXUAL, 'v3')).toMatchObject({
        ok: false,
        error: { code: 'MESSAGE_BLOCKED' },
      })
      await expect(dialog).toBeVisible(WAIT)
      await expect(dialog).toContainText(
        'Your message was blocked for sexual misconduct. The next violation will be your final warning.',
      )
      await expect(dialog.locator('.mod-lives-text')).toHaveText('1 lifeline remaining')
      await expect(dialog.locator('.mod-lives__glyph[data-state="kept"]')).toHaveCount(1)
      await dialog.getByRole('button', { name: 'I understand' }).click()
      await expect(offender.page.getByRole('alertdialog')).toHaveCount(0)
      await expect(rules.getByText('1 of 4 lifelines remaining')).toBeVisible(WAIT)

      // ---- Strike 4: the Final warning composition (reference 48), zero lives.
      expect(await sendViolation(socket, roomId, HARASSMENT, 'v4')).toMatchObject({
        ok: false,
        error: { code: 'MESSAGE_BLOCKED' },
      })
      await expect(dialog).toBeVisible(WAIT)
      await expect(dialog.getByRole('heading', { level: 2 })).toHaveText('Final warning')
      await expect(dialog).toContainText(
        'Your message was blocked for harassment. The next violation will disconnect you for 10 minutes.',
      )
      await expect(dialog.locator('.mod-lives-text')).toHaveText('0 lifelines remaining')
      await expect(dialog.locator('.mod-lives__glyph[data-state="lost"]')).toHaveCount(4)
      await expect(dialog.locator('.mod-lives__glyph[data-state="kept"]')).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: 'I understand' })).toBeFocused()
      await dialog.getByRole('button', { name: 'I understand' }).click()
      await expect(offender.page.getByRole('alertdialog')).toHaveCount(0)
      await expect(rules.getByText('0 of 4 lifelines remaining')).toBeVisible(WAIT)
      await expect(peer.page.getByRole('alertdialog')).toHaveCount(0)

      // ---- Fifth violation: the penalty lands and the room sends the caller to /penalty.
      expect(await sendViolation(socket, roomId, BANGLISH_THREAT, 'v5')).toMatchObject({
        ok: false,
        error: { code: 'PENALTY_ACTIVE' },
      })
      await expect(offender.page).toHaveURL(/\/penalty$/, WAIT)
      const frame = offender.page.locator('.penalty-frame[data-penalty-state="penalized"]')
      await expect(frame).toBeVisible(WAIT)
      await expect(frame.getByRole('heading', { level: 2 })).toHaveText('Chat paused')
      await expect(frame).toContainText(
        'You\u2019ve used all four lifelines and broken a chat rule again. You can join another room when the timer ends.',
      )
      await expect(frame.getByText('Blocked for threats.')).toBeAttached()
      const timer = frame.getByRole('timer')
      await expect(timer).toHaveAttribute('aria-label', /^09:\d\d minutes remaining$/)
      await expect(timer.getByRole('heading', { level: 1 })).toHaveText(/^09:[0-5]\d$/)
      // The countdown comes from the server deadline and really ticks down.
      const firstLabel = (await timer.getAttribute('aria-label')) ?? ''
      await expect
        .poll(async () => timer.getAttribute('aria-label'), { timeout: 6000 })
        .not.toBe(firstLabel)
      // The page keeps the rules and the review action reachable.
      await expect(frame.getByRole('link', { name: 'Review room rules' })).toHaveAttribute(
        'href',
        '/guidelines',
      )
      await expect(frame.getByRole('button', { name: 'Request a review' })).toBeVisible()

      // The peer was evicted from the abandoned Duo and sees an honest idle screen.
      await expect(peer.page.getByRole('heading', { name: 'No search running.' })).toBeVisible({
        timeout: WAIT.timeout,
      })
      await expect(peer.page.getByRole('alertdialog')).toHaveCount(0)

      // A reload keeps the pause: it is the server's state, not a client timer.
      await offender.page.reload()
      await expect(
        offender.page.locator('.penalty-frame[data-penalty-state="penalized"]'),
      ).toBeVisible(WAIT)
      await expect(offender.page.getByRole('timer')).toHaveAttribute(
        'aria-label',
        /^09:\d\d minutes remaining$/,
      )

      // A second tab of the same guest sees the same pause.
      const secondTab = await offender.context.newPage()
      const tabErrors = trackPageErrors(secondTab)
      await secondTab.goto('/room/' + roomId)
      await expect(secondTab).toHaveURL(/\/penalty$/, WAIT)
      await expect(secondTab.locator('.penalty-frame[data-penalty-state="penalized"]')).toBeVisible(
        WAIT,
      )

      // Direct room entry and matchmaking are both refused server-side.
      await offender.page.goto(`/room/${roomId}`)
      await expect(offender.page).toHaveURL(/\/penalty$/, WAIT)
      await pickDuo(offender.page)
      await expect(offender.page).toHaveURL(/\/penalty$/, WAIT)
      await expect(offender.page.getByRole('heading', { name: 'Finding a match.' })).toHaveCount(0)
      const rejoin = await emitAck<unknown>(socket, 'queue:join', {
        requestId: nextMessageId('req'),
        roomType: 'duo',
      })
      expect(rejoin).toMatchObject({ ok: false, error: { code: 'PENALTY_ACTIVE' } })

      // ---- Appeal: validated, filed for the owner, and never lifts the pause.
      const frameAgain = offender.page.locator('.penalty-frame[data-penalty-state="penalized"]')
      await expect(frameAgain).toBeVisible(WAIT)
      await frameAgain.getByRole('button', { name: 'Request a review' }).click()
      const appeal = frameAgain.getByLabel('Tell the owner what happened')
      await appeal.fill('short')
      await frameAgain.getByRole('button', { name: 'Send review request' }).click()
      await expect(frameAgain.getByRole('alert')).toHaveText(
        'Tell the owner what happened in at least 10 characters.',
      )
      const appealText = `My friend and I were joking around, please review this pause. (${Date.now()})`
      await appeal.fill(appealText)
      await frameAgain.getByRole('button', { name: 'Send review request' }).click()
      await expect(frameAgain.getByRole('status')).toHaveText(
        /^Review requested\. Reference [0-9a-f-]{36}\.$/,
      )
      await expect(frameAgain.getByLabel('Tell the owner what happened')).toHaveCount(0)
      // The pause and its countdown stay exactly where they were.
      await expect(frameAgain).toHaveAttribute('data-penalty-state', 'penalized')
      await expect(frameAgain.getByRole('timer')).toHaveAttribute(
        'aria-label',
        /^09:\d\d minutes remaining$/,
      )

      expect([...pageErrors, ...tabErrors]).toEqual([])
      await secondTab.close()
    } finally {
      socket?.disconnect()
      await offender.context.close()
      await peer.context.close()
    }
  })
})
