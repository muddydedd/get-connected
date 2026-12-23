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
 * Phase 14 end-to-end checks in the real production topology (see
 * playwright.config.ts): the real gateway, the real built Next.js app and the
 * real built API with Socket.IO and the in-process live state. Every message,
 * typing marker, room ending and block below comes from the real server and
 * crosses real browser tabs; nothing is faked or seeded.
 *
 * - Duo: a registered member and a guest exchange real messages, see the
 *   right labels (`Nadia#TAG · BRACU · F` vs `Rafi · Guest`), type, use the
 *   emoji picker, open the game picker, the overflow menu, the participant
 *   list and the participant sheet, hit the guest signup prompt on Add friend,
 *   and finally leave: the room ends for both with rematch and exit actions.
 * - Squad: two members and two guests exchange one message each in order;
 *   every tab sees the same four labelled messages; a leave ends it for all.
 * - Safety: two members add-friend, open the real Report window (Phase 15)
 *   and back out of it with focus returning to the sheet, cancel a block,
 *   then block: the room ends at once for both, the blocked member is only
 *   told the neutral "Room closed" story and never who blocked them.
 *
 * Low-level transport guarantees (four independent sockets, ordering under
 * concurrent sends, duplicate retries, reconnect gaps via room:resume, typing
 * expiry, unauthorized access, penalty eviction, reconnect timeout, block
 * separation and the no-transcript guarantee) run against a throw-away
 * database in tests/integration/chat.test.ts.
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

/** Creates a real one-time guest through the gateway origin (sets both cookies). */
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

/**
 * Creates a real member through the public register + login endpoints on the
 * gateway origin (the session cookie lands in this context). BRAC University
 * + CSE gives the compact room label `BRACU` with a real department name.
 */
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
  const registeredBody = (await registered.json()) as {
    account: { publicRef: string; handle: string; nickname: string }
  }
  const login = await context.request.post(`${BASE_URL}/api/auth/login`, {
    headers: { origin: BASE_URL, 'x-gc-client': 'web' },
    data: { handle: registeredBody.account.handle, password, rememberMe: false },
  })
  expect(login.status(), await login.text()).toBe(200)
  const cookies = await context.cookies(BASE_URL)
  expect(cookies.map((cookie) => cookie.name)).toContain('gc_session')
  const page = await context.newPage()
  const handle = registeredBody.account.handle
  return {
    context,
    page,
    nickname: registeredBody.account.nickname,
    handle,
    tag: handle.split('#')[1] ?? '',
    publicRef: registeredBody.account.publicRef,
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

/**
 * Opens the /rooms chooser and picks a room type. A fresh tab's realtime
 * socket may still be handshaking when the chooser first paints; a join made
 * before it is connected fails and the recovery sync clears the message, so
 * the chooser stays put. Like a person would, click again until it moves.
 */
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

/**
 * Waits on the search screen for a real room. Resolves with the room path
 * once the server reports `in_room`, or `null` when the screen honestly
 * falls back to idle (the queued entry was swept before it matched).
 */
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

/**
 * Joins `roomType` with one client and resolves with its room path. If the
 * search screen drops back to idle (a fresh tab's presence lease can lapse
 * while its socket settles), the client simply picks the room again.
 */
async function joinRoom(page: Page, roomType: 'duo' | 'squad'): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await pickRoom(page, roomType)
    const href = await waitForMatch(page)
    if (href) return href
    await page.waitForTimeout(300)
  }
  throw new Error(`no mat${roomType} room after 5 search attempts`)
}

/** Navigates to a room path and waits for the live open room. */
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

function headerNav(page: Page): Locator {
  return page.locator('.room-fixture__nav')
}

/** Types a draft and sends it with the real Enter key. */
async function sendMessage(page: Page, body: string): Promise<void> {
  const composer = composerOf(page)
  await expect(composer).toBeEnabled(WAIT)
  await composer.click()
  await composer.fill(body)
  await composer.press('Enter')
}

/** The single open native dialog (drawer or modal) on the page. */
function openDialog(page: Page): Locator {
  return page.locator('dialog[open]')
}

test.describe('Phase 14 - Duo and Squad real-time rooms', () => {
  test.use({ viewport: VIEWPORT })

  test('a member and a guest hold a real Duo conversation: labels, typing, emoji, pickers, participant sheet, guest prompt and leave', async ({
    browser,
  }) => {
    test.setTimeout(150_000)
    const nadia = await newMember(browser, 'Nadia', 'FEMALE', 'brac-university')
    const rafi = await newGuest(browser, 'Rafi')
    const errors = [...trackPageErrors(nadia.page), ...trackPageErrors(rafi.page)]
    try {
      // ---- Both clients enter the queue from the real chooser and match.
      const [hrefN, hrefR] = await Promise.all([
        joinRoom(nadia.page, 'duo'),
        joinRoom(rafi.page, 'duo'),
      ])
      expect(hrefR).toBe(hrefN)
      // Nadia follows the real "Open room" link; Rafi loads the URL directly
      // (a full page load, exercising resume-on-mount for a second client).
      await nadia.page.getByRole('link', { name: 'Open room' }).click()
      await expect(nadia.page).toHaveURL(new RegExp(`${hrefN}$`), WAIT)
      await expect(
        nadia.page.locator('[data-room-live="true"][data-room-state="open"]'),
      ).toBeVisible(WAIT)
      await openRoom(rafi.page, hrefN)

      // ---- Resting view: one column, both drawers closed, menus closed.
      for (const page of [nadia.page, rafi.page]) {
        await expect(page.locator('[data-room-composer="true"]')).toBeVisible()
        await expect(page.getByText(/Matched in a Duo room/)).toBeVisible()
        await expect(page.locator('dialog[open]')).toHaveCount(0)
        await expect(page.getByRole('menu')).toHaveCount(0)
        await expect(page.getByRole('group', { name: 'Emoji picker' })).toHaveCount(0)
        await expect(logOf(page).locator('.room-live__msg')).toHaveCount(0)
      }

      // ---- Identity labels, P14.02: member shows nickname#TAG, university
      // shorthand and gender; the guest shows only nickname + Guest.
      const nadiaHead = nadia.page.locator('.room-live__id')
      await expect(nadiaHead).toContainText(rafi.nickname)
      await expect(nadiaHead).toContainText('Guest')
      await expect(nadiaHead).not.toContainText('#')
      const rafiHead = rafi.page.locator('.room-live__id')
      await expect(rafiHead.locator('b')).toHaveText(nadia.handle)
      const rafiSub = (await rafiHead.locator('small').innerText()).replace(/\s+/g, ' ').trim()
      expect(rafiSub).toBe('BRACU \u00b7 F')

      // ---- Game picker (Phase 17): both Duo board games are offered. The E2E
      // server runs the deterministic test-only adapter, so both entries show
      // an Invite button; the real engines arrive in Phases 18-19.
      await nadia.page.getByRole('button', { name: 'Open the game picker' }).click()
      const games = nadia.page.getByRole('dialog', { name: 'Games in this room' })
      await expect(games).toBeVisible(WAIT)
      const chess = games.locator('.room-games__row[data-game="chess"]')
      await expect(chess).toContainText('Chess')
      await expect(chess).toContainText('Duo game \u00b7 2 players')
      await expect(chess.locator('button')).toHaveText('Invite')
      const ludo = games.locator('.room-games__row[data-game="ludo"]')
      await expect(ludo).toContainText('Ludo')
      await expect(ludo.locator('button')).toHaveText('Invite')
      await expect(games.locator('.room-games__row')).toHaveCount(2)
      await games.getByRole('button', { name: 'Close panel' }).click()
      await expect(openDialog(nadia.page)).toHaveCount(0)

      // ---- Overflow menu: every secondary action, keyboard operable.
      const trigger = nadia.page.getByRole('button', { name: 'More room options' })
      await trigger.focus()
      await nadia.page.keyboard.press('ArrowDown')
      const menu = nadia.page.getByRole('menu', { name: 'Room options' })
      await expect(menu).toBeVisible(WAIT)
      await expect(menu.getByRole('menuitem')).toHaveText([
        'Participants',
        'Current lives',
        'Room rules',
        'Sound preferences',
        'Games',
        'Report or block',
        'Find another room',
      ])
      // First item holds focus; arrows move through the list, Escape closes
      // and hands focus back to the trigger.
      await expect(menu.getByRole('menuitem').nth(0)).toBeFocused()
      await nadia.page.keyboard.press('ArrowDown')
      await expect(menu.getByRole('menuitem').nth(1)).toBeFocused()
      await nadia.page.keyboard.press('End')
      await expect(menu.getByRole('menuitem').nth(6)).toBeFocused()
      await nadia.page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
      await expect(trigger).toBeFocused()

      // Sound preferences: the toggle and the header button agree.
      await trigger.click()
      await menu.getByRole('menuitem', { name: 'Sound preferences' }).click()
      const sound = nadia.page.getByRole('dialog', { name: 'Sound preferences' })
      await expect(sound).toBeVisible(WAIT)
      const soundToggle = sound.getByRole('checkbox', { name: /Room sounds/ })
      const soundButton = nadia.page.locator('.room-soundbtn')
      const soundBefore = await soundToggle.isChecked()
      await expect(soundToggle).toBeChecked({ checked: soundBefore })
      await expect(soundButton).toHaveAttribute('aria-pressed', String(soundBefore))
      // The input is visually replaced by the switch track; the label toggles it.
      await sound.locator('.room-toggle').click()
      await expect(soundToggle).toBeChecked({ checked: !soundBefore, timeout: 5000 })
      await expect(soundButton).toHaveAttribute('aria-pressed', String(!soundBefore))
      await expect(sound.getByText(!soundBefore ? 'On' : 'Muted', { exact: true })).toBeVisible()
      await sound.getByRole('button', { name: 'Close panel' }).click()
      await expect(openDialog(nadia.page)).toHaveCount(0)
      // The header button toggles the same preference back (the drawer is
      // modal, so the header is only reachable while it is closed).
      await soundButton.click()
      await expect(soundButton).toHaveAttribute('aria-pressed', String(soundBefore))
      await trigger.click()
      await menu.getByRole('menuitem', { name: 'Sound preferences' }).click()
      await expect(sound).toBeVisible(WAIT)
      await expect(soundToggle).toBeChecked({ checked: soundBefore })
      await sound.getByRole('button', { name: 'Close panel' }).click()
      await expect(openDialog(nadia.page)).toHaveCount(0)

      // ---- Real message, member -> guest.
      const firstBody = 'Hello Rafi \u{1F44B}'
      await sendMessage(nadia.page, firstBody)
      const nadiaOwn = logOf(nadia.page).locator('[data-side="out"]')
      await expect(nadiaOwn).toHaveCount(1, WAIT)
      await expect(nadiaOwn.locator('.room-live__bubble')).toHaveText(firstBody)
      await expect(nadiaOwn).toHaveAttribute('data-status', 'sent')
      const rafiIncoming = logOf(rafi.page).locator('[data-side="in"]')
      await expect(rafiIncoming).toHaveCount(1, WAIT)
      await expect(rafiIncoming.locator('.room-live__bubble')).toHaveText(firstBody)
      // In a Duo the incoming bubble has no sender label line (single column).
      await expect(rafiIncoming.locator('small')).toHaveCount(0)
      await expect(rafiIncoming.locator('.room-fixture__person')).toHaveCount(0)

      // ---- Typing: start, explicit stop via clearing the draft, idle stop.
      const rafiComposer = composerOf(rafi.page)
      const typingLine = nadia.page.locator('.room-live__typing')
      await rafiComposer.click()
      await rafiComposer.fill('Hmm let me think')
      await expect(typingLine).toHaveText(`${rafi.nickname} is typing\u2026`, WAIT)
      // Never shown to the typist itself.
      await expect(rafi.page.locator('.room-live__typing')).not.toContainText('is typing')
      // Clearing the draft sends typing:stop.
      await rafiComposer.fill('')
      await expect(typingLine).not.toContainText('is typing', { timeout: 8000 })
      // Typing again without sending: the idle timer stops it (no stuck line).
      await rafiComposer.fill('thinking again')
      await expect(typingLine).toHaveText(`${rafi.nickname} is typing\u2026`, WAIT)
      await expect(typingLine).not.toContainText('is typing', { timeout: 10_000 })
      await rafiComposer.fill('')

      // ---- Emoji picker on the guest composer: insert, then send.
      await rafi.page.getByRole('button', { name: 'Add emoji' }).click()
      const emojiPicker = rafi.page.getByRole('group', { name: 'Emoji picker' })
      await expect(emojiPicker).toBeVisible(WAIT)
      await expect(emojiPicker.getByRole('button')).toHaveCount(20)
      await emojiPicker.getByRole('button', { name: 'Insert \u{1F44D}' }).click()
      await expect(rafiComposer).toHaveValue('\u{1F44D}')
      await rafi.page.getByRole('button', { name: 'Send message' }).click()
      await expect(emojiPicker).toHaveCount(0)
      const emojiOnNadia = logOf(nadia.page).locator('[data-side="in"]')
      await expect(emojiOnNadia).toHaveCount(1, WAIT)
      await expect(emojiOnNadia.locator('.room-live__bubble')).toHaveText('\u{1F44D}')
      await expect(logOf(rafi.page).locator('[data-side="out"] .room-live__bubble')).toHaveText(
        '\u{1F44D}',
      )
      // Second direction: guest -> member plain text.
      await sendMessage(rafi.page, 'Nice to meet you')
      await expect(logOf(nadia.page).locator('.room-live__bubble')).toHaveText([
        firstBody,
        '\u{1F44D}',
        'Nice to meet you',
      ])
      await expect(logOf(rafi.page).locator('.room-live__bubble')).toHaveText([
        firstBody,
        '\u{1F44D}',
        'Nice to meet you',
      ])

      // ---- Participant list from the group header (guest's view).
      await rafi.page.locator('.room-live__id').click()
      const participants = rafi.page.getByRole('dialog', { name: 'Participants' })
      await expect(participants).toBeVisible(WAIT)
      const rows = participants.locator('.room-member')
      await expect(rows).toHaveCount(2)
      const nadiaRow = rows.filter({ hasText: nadia.handle })
      await expect(nadiaRow).toContainText(`#${nadia.tag}`)
      const nadiaRowText = (await nadiaRow.innerText()).replace(/\s+/g, ' ')
      expect(nadiaRowText).toContain('Online \u00b7 BRACU \u00b7 F')
      const rafiRow = rows.filter({ hasText: rafi.nickname })
      const rafiRowText = (await rafiRow.innerText()).replace(/\s+/g, ' ')
      expect(rafiRowText).toContain('Guest')
      expect(rafiRowText).toContain('You')
      expect(rafiRowText).not.toContain('#')

      // Selecting the member exposes her full ID, academic labels and the
      // friendship/safety actions in the participant sheet (P14.02).
      await nadiaRow.click()
      const sheet = rafi.page.getByRole('dialog', { name: nadia.handle })
      await expect(sheet).toBeVisible(WAIT)
      await expect(sheet.locator('[data-participant-handle="true"]')).toHaveText(nadia.handle)
      const facts = sheet.locator('.room-sheet__facts')
      await expect(facts).toContainText('Account ID')
      await expect(facts).toContainText(nadia.handle)
      await expect(facts).toContainText('Presence')
      await expect(facts).toContainText('In this room')
      const universityRow = facts.locator('div', { hasText: 'University' })
      await expect(universityRow.locator('dd')).toHaveText('BRACU')
      const departmentRow = facts.locator('div', { hasText: 'Department' })
      await expect(departmentRow.locator('dd')).not.toHaveText('Not shared')
      await expect(departmentRow.locator('dd')).not.toBeEmpty()
      for (const name of ['View profile', 'Add friend', 'Block', 'Report', 'Next match']) {
        await expect(sheet.getByRole('button', { name })).toBeVisible()
      }

      // A guest trying a members-only action (Add friend) gets the signup
      // prompt (reference 49) instead, and stays in the room when dismissing.
      await sheet.getByRole('button', { name: 'Add friend' }).click()
      const gate = rafi.page.getByRole('dialog', { name: 'Stay in touch' })
      await expect(gate).toBeVisible(WAIT)
      await expect(gate.getByRole('link', { name: 'Create account' })).toHaveAttribute(
        'href',
        '/signup',
      )
      await gate.getByRole('button', { name: 'Continue as guest', exact: true }).click()
      await expect(gate).toHaveCount(0)
      await expect(sheet).toBeVisible()
      await sheet.getByRole('button', { name: 'Close panel' }).click()
      await expect(openDialog(rafi.page)).toHaveCount(0)

      // ---- Confirmed leave: the room ends for BOTH; nothing is replaced.
      await headerNav(rafi.page).getByRole('button', { name: 'Leave room' }).click()
      const rafiEnded = rafi.page.locator(
        '[data-room-live="true"][data-room-state="ended"][data-room-ended="left"]',
      )
      await expect(rafiEnded).toBeVisible(WAIT)
      await expect(rafiEnded.getByRole('heading', { name: 'You left the room' })).toBeVisible()
      await expect(rafiEnded.getByRole('link', { name: 'Find another room' })).toHaveAttribute(
        'href',
        '/rooms',
      )
      await expect(rafiEnded.getByRole('link', { name: 'Exit to home' })).toHaveAttribute(
        'href',
        '/',
      )
      // The transcript is not kept for the leaver.
      await expect(rafi.page.getByRole('log', { name: 'Room messages' })).toHaveCount(0)

      const nadiaEnded = nadia.page.locator(
        '[data-room-live="true"][data-room-state="ended"][data-room-ended="left"]',
      )
      await expect(nadiaEnded).toBeVisible(WAIT)
      await expect(
        nadiaEnded.getByRole('heading', { name: `${rafi.nickname} left the room` }),
      ).toBeVisible()
      await expect(nadiaEnded).toContainText('The room has ended for everyone.')
      await expect(nadiaEnded.getByRole('link', { name: 'Find another room' })).toHaveAttribute(
        'href',
        '/rooms',
      )
      await expect(nadiaEnded.getByRole('link', { name: 'Exit to home' })).toHaveAttribute(
        'href',
        '/',
      )
      await expect(nadia.page.getByRole('log', { name: 'Room messages' })).toHaveCount(0)
      // The guest never gets a rematch with the member automatically: the
      // member's snapshot is idle and nothing was queued for them.
      await expect(nadia.page.getByRole('link', { name: 'Open room' })).toHaveCount(0)

      // Rematch action works: back to the chooser for a fresh search.
      await nadiaEnded.getByRole('link', { name: 'Find another room' }).click()
      await expect(nadia.page).toHaveURL(/\/rooms$/, WAIT)

      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, rafi.context)
    }
  })

  test('a four-person Squad shares ordered labelled messages, then a leave ends it for everyone', async ({
    browser,
  }) => {
    test.setTimeout(180_000)
    const nadia = await newMember(browser, 'Nad', 'FEMALE', 'brac-university')
    const arif = await newMember(browser, 'Arf', 'MALE', 'north-south-university')
    const gOne = await newGuest(browser, 'GOne')
    const gTwo = await newGuest(browser, 'GTwo')
    const clients = [nadia, arif, gOne, gTwo]
    const errors = clients.flatMap((client) => trackPageErrors(client.page))
    try {
      // All four queue for a real Squad through the chooser.
      const hrefs = await Promise.all(clients.map((client) => joinRoom(client.page, 'squad')))
      for (const href of hrefs) expect(href).toBe(hrefs[0])
      const href = hrefs[0]!
      await Promise.all(clients.map((client) => openRoom(client.page, href)))

      // Squad header: group name, real connected count, no personal tag.
      for (const client of clients) {
        const head = client.page.locator('.room-live__id')
        await expect(head).toContainText('Squad')
        await expect(head).toContainText('4 connected')
      }

      // One real message from each of the four, in a fixed order.
      const order: Array<{ client: Member | Guest; body: string }> = [
        { client: gOne, body: 'Guest one checking in' },
        { client: arif, body: 'Arif here' },
        { client: nadia, body: 'Nadia here' },
        { client: gTwo, body: 'Last but not least' },
      ]
      for (let index = 0; index < order.length; index += 1) {
        const entry = order[index]!
        await sendMessage(entry.client.page, entry.body)
        for (const client of clients) {
          await expect(logOf(client.page).locator('.room-live__msg')).toHaveCount(index + 1, {
            timeout: 20_000,
          })
        }
      }

      // Every tab shows the same four messages in the same server order.
      const expectedBodies = order.map((entry) => entry.body)
      for (const client of clients) {
        await expect(logOf(client.page).locator('.room-live__bubble')).toHaveText(expectedBodies)
      }

      // Nadia's view: three incoming bubbles carry avatar buttons and the
      // illustrated labels (members: nickname · university · gender; guests:
      // nickname · Guest) and her own message has no label.
      const nadiaLog = logOf(nadia.page)
      const incoming = nadiaLog.locator('[data-side="in"]')
      await expect(incoming).toHaveCount(3)
      const labels = (await incoming.locator('.room-fixture__col > small').allInnerTexts()).map(
        (text) => text.replace(/\s+/g, ' ').trim(),
      )
      expect(labels[0]).toBe(`${gOne.nickname} \u00b7 Guest`)
      expect(labels[1]).toMatch(new RegExp(`^${arif.nickname} \u00b7 [A-Z0-9]+ \u00b7 M$`))
      expect(labels[2]).toBe(`${gTwo.nickname} \u00b7 Guest`)
      // Avatar + label + bubble per incoming message; the avatar opens the list.
      await expect(incoming.locator('.room-fixture__person')).toHaveCount(3)
      await incoming.first().locator('.room-fixture__person').click()
      const participants = nadia.page.getByRole('dialog', { name: 'Participants' })
      await expect(participants).toBeVisible(WAIT)
      await expect(participants.locator('.room-member')).toHaveCount(4)
      // Guests expose only nickname + Guest in the list, never a #tag.
      const guestRow = participants.locator('.room-member').filter({ hasText: gOne.nickname })
      const guestRowText = (await guestRow.innerText()).replace(/\s+/g, ' ')
      expect(guestRowText).toContain('Guest')
      expect(guestRowText).not.toContain('#')
      // The two members carry their full ID and academic subline.
      const arifRow = participants.locator('.room-member').filter({ hasText: arif.handle })
      await expect(arifRow).toContainText(`#${arif.tag}`)
      expect((await arifRow.innerText()).replace(/\s+/g, ' ')).toMatch(
        new RegExp(`Online \\u00b7 [A-Z0-9]+ \\u00b7 M`),
      )
      await expect(
        participants.locator('.room-member').filter({ hasText: nadia.handle }),
      ).toContainText('BRACU \u00b7 F')
      await participants.getByRole('button', { name: 'Close panel' }).click()
      await expect(openDialog(nadia.page)).toHaveCount(0)

      // Arif's view agrees on order and content.
      await expect(logOf(arif.page).locator('[data-side="in"]')).toHaveCount(3)
      await expect(logOf(arif.page).locator('[data-side="out"]')).toHaveCount(1)

      // ---- A guest leaves: the Squad ends for the other three right away.
      await headerNav(gOne.page).getByRole('button', { name: 'Leave room' }).click()
      const gOneEnded = gOne.page.locator(
        '[data-room-live="true"][data-room-state="ended"][data-room-ended="left"]',
      )
      await expect(gOneEnded).toBeVisible(WAIT)
      await expect(gOneEnded.getByRole('heading', { name: 'You left the room' })).toBeVisible()
      for (const client of [nadia, arif, gTwo]) {
        const ended = client.page.locator(
          '[data-room-live="true"][data-room-state="ended"][data-room-ended="left"]',
        )
        await expect(ended).toBeVisible(WAIT)
        await expect(
          ended.getByRole('heading', { name: `${gOne.nickname} left the room` }),
        ).toBeVisible()
        await expect(ended.getByRole('link', { name: 'Find another room' })).toBeVisible()
        await expect(ended.getByRole('link', { name: 'Exit to home' })).toBeVisible()
        await expect(client.page.getByRole('log', { name: 'Room messages' })).toHaveCount(0)
      }

      // ---- Fresh search after the Squad ended: Nadia and Arif queue again
      // and are matched into a NEW room with an empty stream.
      const [nextHref, nextArif] = await Promise.all([
        joinRoom(nadia.page, 'duo'),
        joinRoom(arif.page, 'duo'),
      ])
      expect(nextArif).toBe(nextHref)
      expect(nextHref).not.toBe(href)
      await openRoom(nadia.page, nextHref)
      await openRoom(arif.page, nextHref)
      await expect(logOf(nadia.page).locator('.room-live__msg')).toHaveCount(0)
      await expect(nadia.page.locator('.room-live__id b')).toHaveText(arif.handle)
      // End the fresh Duo cleanly so the shared queue stays empty.
      await headerNav(arif.page).getByRole('button', { name: 'Leave room' }).click()
      await expect(
        nadia.page.locator('[data-room-live="true"][data-room-state="ended"]'),
      ).toBeVisible(WAIT)

      expect(errors).toEqual([])
    } finally {
      await closeAll(...clients.map((client) => client.context))
    }
  })

  test('members add-friend, see the honest report dialog, cancel a block, then blocking ends the room for both without naming the blocker', async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const nadia = await newMember(browser, 'Nad', 'FEMALE', 'brac-university')
    const arif = await newMember(browser, 'Arf', 'MALE', 'north-south-university')
    const errors = [...trackPageErrors(nadia.page), ...trackPageErrors(arif.page)]
    try {
      const [hrefN, hrefA] = await Promise.all([
        joinRoom(nadia.page, 'duo'),
        joinRoom(arif.page, 'duo'),
      ])
      expect(hrefA).toBe(hrefN)
      await openRoom(nadia.page, hrefN)
      await openRoom(arif.page, hrefN)
      await sendMessage(arif.page, 'Hi Nadia')
      await expect(logOf(nadia.page).locator('[data-side="in"] .room-live__bubble')).toHaveText(
        'Hi Nadia',
        WAIT,
      )

      // Nadia opens the group header, picks Arif's row, and lands in the sheet.
      await nadia.page.locator('.room-live__id').click()
      const participants = nadia.page.getByRole('dialog', { name: 'Participants' })
      await expect(participants).toBeVisible(WAIT)
      await participants.locator('.room-member').filter({ hasText: arif.handle }).click()
      const sheet = nadia.page.getByRole('dialog', { name: arif.handle })
      await expect(sheet).toBeVisible(WAIT)
      const sheetFacts = (await sheet.locator('.room-sheet__facts').innerText()).replace(
        /\s+/g,
        ' ',
      )
      expect(sheetFacts).toContain('Account ID')
      expect(sheetFacts).toContain(arif.handle)
      expect(sheetFacts).toContain('In this room')
      await expect(sheet.getByRole('button', { name: 'View profile' })).toBeVisible()
      await expect(sheet.getByRole('button', { name: 'Next match' })).toBeVisible()

      // ---- Add friend: a real request reaches the server.
      await sheet.getByRole('button', { name: 'Add friend' }).click()
      const feedback = sheet.locator('.room-sheet__feedback')
      await expect(feedback).toHaveText(
        new RegExp(
          `^(Friend request sent to ${arif.nickname}\\.|You and ${arif.nickname} are now friends\\.)$`,
        ),
        WAIT,
      )
      await expect(feedback).toHaveAttribute('role', 'status')

      // ---- Report: the real Phase 15 Report window opens from the sheet.
      // Backing out (Cancel) files nothing and returns to the sheet with
      // focus on the Report button again; the sheet itself is unchanged.
      const reportWindow = nadia.page.getByRole('dialog', { name: 'Report a user' })
      await sheet.getByRole('button', { name: 'Report' }).click()
      await expect(reportWindow).toBeVisible(WAIT)
      await expect(reportWindow).toContainText(arif.handle)
      await expect(reportWindow).toContainText('Your report is private.')
      await expect(reportWindow.getByRole('combobox', { name: 'Category' })).toHaveValue(
        'HARASSMENT',
      )
      await reportWindow.getByRole('button', { name: 'Cancel' }).click()
      await expect(reportWindow).toHaveCount(0)
      await expect(sheet).toBeVisible(WAIT)
      await expect(sheet.getByRole('button', { name: 'Report' })).toBeFocused()

      // ---- Block: cancelling leaves the room untouched for both.
      await sheet.getByRole('button', { name: 'Block', exact: true }).click()
      const blockTitle = `Block ${arif.nickname}?`
      let confirm = nadia.page.locator('dialog[open]').filter({
        has: nadia.page.getByRole('heading', { name: blockTitle }),
      })
      await expect(confirm).toBeVisible(WAIT)
      await expect(confirm).toContainText('This room ends for everyone right away')
      await expect(confirm).toContainText(`will not be told that you blocked them`)
      await confirm.getByRole('button', { name: 'Cancel' }).click()
      await expect(confirm).toHaveCount(0)
      await nadia.page.waitForTimeout(400)
      await expect(
        nadia.page.locator('[data-room-live="true"][data-room-state="open"]'),
      ).toBeVisible()
      await expect(
        arif.page.locator('[data-room-live="true"][data-room-state="open"]'),
      ).toBeVisible()
      // The room still carries messages: Arif answers and Nadia receives it.
      await sendMessage(arif.page, 'Still here?')
      await expect(logOf(nadia.page).locator('.room-live__msg')).toHaveCount(2, WAIT)

      // ---- Confirming the block ends the shared room immediately.
      await sheet.getByRole('button', { name: 'Block', exact: true }).click()
      confirm = nadia.page.locator('dialog[open]').filter({
        has: nadia.page.getByRole('heading', { name: blockTitle }),
      })
      await expect(confirm).toBeVisible(WAIT)
      await confirm.getByRole('button', { name: 'Block', exact: true }).click()

      // The blocker sees her own action acknowledged.
      const nadiaEnded = nadia.page.locator(
        '[data-room-live="true"][data-room-state="ended"][data-room-ended="blocked"]',
      )
      await expect(nadiaEnded).toBeVisible(WAIT)
      await expect(
        nadiaEnded.getByRole('heading', { name: 'You blocked a participant' }),
      ).toBeVisible()
      await expect(nadiaEnded.getByRole('link', { name: 'Find another room' })).toHaveAttribute(
        'href',
        '/rooms',
      )
      await expect(nadia.page.getByRole('log', { name: 'Room messages' })).toHaveCount(0)

      // The blocked member gets the neutral story only: never who blocked
      // them, never their handle or nickname anywhere on the ended page.
      const arifEnded = arif.page.locator(
        '[data-room-live="true"][data-room-state="ended"][data-room-ended="blocked"]',
      )
      await expect(arifEnded).toBeVisible(WAIT)
      await expect(arifEnded.getByRole('heading', { name: 'Room closed' })).toBeVisible()
      await expect(arifEnded).toContainText(
        'The room ended because a participant blocked someone or was blocked.',
      )
      const arifEndedText = await arifEnded.innerText()
      expect(arifEndedText).not.toContain(nadia.nickname)
      expect(arifEndedText).not.toContain(nadia.handle)
      expect(arifEndedText).not.toContain(nadia.tag)
      expect(arifEndedText).not.toContain('blocked you')
      await expect(arif.page.getByRole('log', { name: 'Room messages' })).toHaveCount(0)
      // Both can start a fresh search from the ended panel.
      await expect(arifEnded.getByRole('link', { name: 'Find another room' })).toHaveAttribute(
        'href',
        '/rooms',
      )
      await expect(arifEnded.getByRole('link', { name: 'Exit to home' })).toHaveAttribute(
        'href',
        '/',
      )

      // The block is real: Arif's profile now refuses Nadia's view.
      await expect(nadia.page.getByRole('dialog')).toHaveCount(0)

      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, arif.context)
    }
  })
})
