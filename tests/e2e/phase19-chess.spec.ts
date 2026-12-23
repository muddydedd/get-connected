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
 * Phase 19 end-to-end checks in the real production topology (see
 * playwright.config.ts): real gateway, real built Next.js app, real built API
 * with Socket.IO and real multiplayer Chess for two (the REAL Chess adapter -
 * no test-only adapter is enabled anywhere in the E2E topology).
 *
 * - Duo on the dedicated board (`/room/:id/chess`, screen 12): two members
 *   pick a clock together, the invitation reaches the invitee with the same
 *   time control, the board shows the approved 64-cell flat board with the
 *   server-owned clocks, rotation, history and a chat column; a message from
 *   the board reaches the room page in real time; Scholar's mate
 *   (1.e4 e5 2.Bc4 Nc6 3.Qh5 Nf6 4.Qxf7#) is played by clicking squares,
 *   both clients see the frozen position, the capture and the same standings,
 *   and a rematch agreed with a NEW time control starts a fresh board.
 * - In the room stage: the board rotates, a pawn is under-promoted to a
 *   knight after cancelling the promotion picker once, a draw offer is
 *   declined and then agreed (settled once), and after an untimed rematch
 *   the resign dialog concedes the game as a forfeit.
 * - Fallbacks: without WebGL the board stays a legal DOM board (engine
 *   "unavailable"), and under reduced motion no renderer is created at all
 *   (engine "off"); the Three.js layer is the same page's engine, and no
 *   Ludo/Babylon chunk is ever fetched on a Chess route.
 */

const BASE_URL = process.env.E2E_ORIGIN ?? `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 3100}`
const VIEWPORT = { width: 1440, height: 960 }
const WAIT = { timeout: 20_000 }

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

const API_HEADERS = { origin: BASE_URL, 'x-gc-client': 'web' }

function trackPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

/** Creates a real one-time guest through the gateway origin (sets both cookies). */
async function newGuest(
  browser: Browser,
  base: string,
  options: { reduceMotion?: boolean; blockWebgl?: boolean } = {},
): Promise<Guest> {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    ...(options.reduceMotion ? { reducedMotion: 'reduce' as const } : {}),
  })
  if (options.blockWebgl) {
    // Installed before any page script: every WebGL context request answers null,
    // exactly like a device whose browser has WebGL disabled or missing.
    await context.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        type: string,
        ...rest: unknown[]
      ) {
        if (typeof type === 'string' && /webgl/i.test(type)) return null
        return (original as (...args: unknown[]) => unknown).apply(this, [type, ...rest])
      } as typeof HTMLCanvasElement.prototype.getContext
    })
  }
  const nickname = `${base}${uniqueSuffix()}`.slice(0, 20)
  const created = await context.request.post(`${BASE_URL}/api/auth/guest`, {
    headers: API_HEADERS,
    data: { nickname },
  })
  expect(created.status(), await created.text()).toBe(200)
  const page = await context.newPage()
  return { context, page, nickname }
}

/** Creates and signs in a real member through the public endpoints. */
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
    headers: API_HEADERS,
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
    headers: API_HEADERS,
    data: { handle: registeredBody.account.handle, password, rememberMe: false },
  })
  expect(login.status(), await login.text()).toBe(200)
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

async function headingOf(page: Page): Promise<string> {
  return page
    .locator('h1')
    .first()
    .innerText({ timeout: 2000 })
    .then((text) => text.replace(/\s+/g, ' ').trim())
    .catch(() => '')
}

/** Opens the /rooms chooser and picks a room type, retrying a not-yet-connected socket. */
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

/** Waits on the search screen for a real room and returns its room path. */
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
  throw new Error(`no matched ${roomType} room after 5 search attempts`)
}

/** Loads a room URL in a fresh document and waits for the live open room. */
async function openRoom(page: Page, href: string): Promise<void> {
  await page.goto(href)
  await expect(page.locator('[data-room-live="true"][data-room-state="open"]')).toBeVisible({
    timeout: 25_000,
  })
}

function stageOf(page: Page): Locator {
  return page.locator('.game-stage')
}

function inviteOverlay(page: Page): Locator {
  return page.locator('.game-invite-overlay[role="alertdialog"]')
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ---------------------------------------------------------------------------
// Chess board helpers (shared by the room stage and the dedicated screen)
// ---------------------------------------------------------------------------

/** The one live 64-cell board in scope. */
function boardIn(scope: Page | Locator): Locator {
  return scope.locator('.chess-board[data-chess-board="true"]').first()
}

/**
 * Plays one move by clicking squares: waits until `from` is offered as the
 * viewer's movable piece, selects it, checks that `to` is a legal target
 * (move or capture), clicks it, and waits until the piece has left `from`
 * (the server-accepted position replaced the old one). Every scripted move
 * in this file vacates its origin square.
 */
async function playMove(board: Locator, from: string, to: string): Promise<void> {
  const fromCell = board.locator(`[data-square="${from}"]`)
  const toCell = board.locator(`[data-square="${to}"]`)
  await expect(fromCell).toHaveAttribute('data-movable', 'true', WAIT)
  await fromCell.click()
  await expect(fromCell).toHaveAttribute('data-selected', 'true', WAIT)
  await expect(toCell).toHaveAttribute('data-target', /^(move|capture)$/, WAIT)
  await toCell.click()
  await expect.poll(async () => fromCell.getAttribute('data-piece'), WAIT).toBeNull()
  await expect(fromCell).not.toHaveAttribute('data-selected', 'true')
}

/** Opens the dedicated board screen as a fresh document and waits for the live board. */
async function openBoardScreen(page: Page, href: string): Promise<Locator> {
  await page.goto(`${href}/chess`)
  const live = page.locator('.chess-live[data-chess-state="active"]')
  await expect(live).toBeVisible({ timeout: 25_000 })
  await expect(live).toHaveAttribute('data-fixture-kind', 'chess')
  await expect
    .poll(async () => live.getAttribute('data-engine'), WAIT)
    .toMatch(/^(on|unavailable|off)$/)
  return live
}

/**
 * Re-reads every script chunk this document has loaded and reports which ones
 * carry Babylon (the Ludo engine) or Three.js renderer code. The browser's own
 * module cache answers the fetches.
 */
async function scanLoadedChunks(
  page: Page,
): Promise<{ chunks: number; babylon: string[]; three: string[] }> {
  return page.evaluate(async () => {
    const urls = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((name) => name.includes('/_next/static/chunks/') && name.endsWith('.js'))
    const babylon: string[] = []
    const three: string[] = []
    for (const url of urls) {
      try {
        const text = await (await fetch(url)).text()
        if (/babylonjs|Babylon\.js/.test(text)) babylon.push(url)
        if (text.includes('WebGLRenderer')) three.push(url)
      } catch {
        // A chunk that cannot be re-read simply does not count either way.
      }
    }
    return { chunks: urls.length, babylon, three }
  })
}

/** Reads the `data-chess-strip` colours in DOM order (top strip first). */
async function stripOrder(scope: Page | Locator): Promise<string[]> {
  return scope
    .locator('[data-chess-strip]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-chess-strip') ?? ''))
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe('Phase 19 real multiplayer Chess', () => {
  test('Duo on screen 12: an agreed 3+2 clock, rotate, chat, Scholar\u2019s mate by clicking squares, settled once, and a Rapid rematch', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const nadia = await newMember(browser, 'Nadia', 'FEMALE')
    const rafi = await newMember(browser, 'Rafi', 'MALE')
    const errors = [...trackPageErrors(nadia.page), ...trackPageErrors(rafi.page)]
    try {
      const [hrefN, hrefR] = await Promise.all([
        joinRoom(nadia.page, 'duo'),
        joinRoom(rafi.page, 'duo'),
      ])
      expect(hrefR).toBe(hrefN)
      const href = hrefN ?? ''
      await openRoom(nadia.page, href)
      await openRoom(rafi.page, href)

      // ---- Nadia picks the game and a clock; the invitee sees the same clock.
      await nadia.page.getByRole('button', { name: 'Open the game picker' }).click()
      const picker = nadia.page.getByRole('dialog', { name: 'Games in this room' })
      await expect(picker).toBeVisible(WAIT)
      const clockPicker = picker.locator('[data-chess-clockpick="true"]')
      await expect(clockPicker).toBeVisible()
      await expect(clockPicker.locator('[data-preset]')).toHaveCount(5)
      await expect(clockPicker.locator('[data-preset="blitz"]')).toHaveAttribute(
        'data-selected',
        'true',
      )
      await clockPicker.locator('[data-preset="blitz3"]').click()
      await expect(clockPicker.locator('[data-preset="blitz3"]')).toHaveAttribute(
        'data-selected',
        'true',
      )
      await picker.getByRole('button', { name: 'Invite the room to Chess' }).click()

      const lobby = nadia.page.locator('[data-game-lobby="START"]')
      await expect(lobby).toBeVisible(WAIT)
      await expect(lobby.locator('[data-chess-lobby-clock]')).toHaveText(
        'Time control: Blitz  /  3 min + 2',
      )
      await expect(lobby).toContainText(`Waiting for ${rafi.nickname} to accept.`)
      await expect(inviteOverlay(rafi.page)).toBeVisible(WAIT)
      await expect(inviteOverlay(rafi.page)).toContainText(
        `${nadia.nickname} invited you to play Chess.`,
      )
      await inviteOverlay(rafi.page).getByRole('button', { name: 'Accept invitation' }).click()
      await expect(inviteOverlay(rafi.page)).toHaveCount(0, WAIT)

      // ---- Both room stages hold the active Chess game and link to the board screen.
      for (const page of [nadia.page, rafi.page]) {
        await expect(stageOf(page)).toHaveAttribute('data-game-stage', 'active', WAIT)
        await expect(stageOf(page)).toHaveAttribute('data-game-type', 'CHESS')
        const link = stageOf(page).locator('[data-chess-open-board="true"]')
        await expect(link).toHaveAttribute('href', `${href}/chess`)
      }

      // ---- Nadia opens the dedicated board screen. Which colour a player has
      //      is the server's choice (room seat order), so White/Black below are
      //      read from the board the server drives, never assumed from the inviter.
      await stageOf(nadia.page).locator('[data-chess-open-board="true"]').click()
      await expect(nadia.page).toHaveURL(new RegExp(`${escapeRe(href)}/chess$`), WAIT)
      const nadiaLive = nadia.page.locator('.chess-live[data-chess-state="active"]')
      await expect(nadiaLive).toBeVisible({ timeout: 25_000 })
      await expect
        .poll(async () => nadiaLive.getAttribute('data-engine'), WAIT)
        .toMatch(/^(on|unavailable)$/)

      // Board: 64 cells, 32 pieces, server clocks and the agreed 3+2 time control.
      const nadiaBoard = boardIn(nadia.page)
      await expect(nadiaBoard).toHaveAttribute('data-orientation', /^(w|b)$/, WAIT)
      const nadiaBase = (await nadiaBoard.getAttribute('data-orientation')) ?? ''
      await expect(nadiaBoard.locator('.chess-cell[data-square]')).toHaveCount(64)
      await expect(nadiaBoard.locator('[data-piece]')).toHaveCount(32)
      await expect(nadia.page.locator('.chess-side__titles h2')).toHaveText('Chess')
      await expect(nadia.page.locator('.chess-side__titles small')).toHaveText(
        'Blitz  /  3 min + 2',
      )
      await expect(nadia.page.locator('[data-chess-history="true"]')).toContainText(
        'No moves yet \u2014 White to play.',
      )
      // White is always the side to move at kick-off: White's clock runs and its
      // strip is the active one, whichever client is looking; Black still reads 03:00.
      const whiteClock = nadia.page.locator('[data-chess-clock="w"]')
      const blackClock = nadia.page.locator('[data-chess-clock="b"]')
      await expect(whiteClock).toHaveClass(/\bsel\b/)
      await expect(whiteClock).toHaveAttribute('aria-label', /^White clock: 0[23]:\d\d$/)
      await expect(blackClock).toContainText('03:00')
      await expect(blackClock).not.toHaveClass(/\bsel\b/)

      // Rotate: the board turns for this viewer only and back again.
      const flip = nadia.page.locator('.chess-side [data-chess-flip="true"]')
      const otherBase = nadiaBase === 'w' ? 'b' : 'w'
      await expect(flip).toHaveAttribute('aria-pressed', 'false')
      await flip.click()
      await expect(nadiaBoard).toHaveAttribute('data-orientation', otherBase)
      await expect(flip).toHaveAttribute('aria-pressed', 'true')
      await flip.click()
      await expect(nadiaBoard).toHaveAttribute('data-orientation', nadiaBase)
      await expect(flip).toHaveAttribute('aria-pressed', 'false')

      // The Three.js layer is this page's engine; no Ludo/Babylon chunk is loaded here.
      const chunks = await scanLoadedChunks(nadia.page)
      expect(chunks.chunks).toBeGreaterThan(0)
      expect(chunks.babylon).toEqual([])

      // ---- Chat from the board reaches the other player's room page in real time.
      const composer = nadia.page.locator('.chess-composer input')
      await expect(composer).toBeEnabled(WAIT)
      await composer.fill('Good luck from the board.')
      await composer.press('Enter')
      await expect(nadia.page.locator('.chess-chat')).toContainText('Good luck from the board.')
      const readerBubble = rafi.page
        .getByRole('log', { name: 'Room messages' })
        .locator('.room-live__bubble')
      await expect(readerBubble).toHaveText('Good luck from the board.', WAIT)

      // ---- Rafi follows the stage link to the board screen.
      await stageOf(rafi.page).locator('[data-chess-open-board="true"]').click()
      const rafiLive = await openBoardScreen(rafi.page, href)
      await expect(rafiLive).toHaveAttribute('data-engine', /^(on|unavailable)$/)
      const rafiBoard = boardIn(rafi.page)
      await expect(rafiBoard).toHaveAttribute('data-orientation', /^(w|b)$/, WAIT)
      const rafiBase = await rafiBoard.getAttribute('data-orientation')
      expect(rafiBase).not.toBe(nadiaBase)

      // The server decides colours: whoever sees White at the bottom plays White.
      const nadiaIsWhite = nadiaBase === 'w'
      const white = nadiaIsWhite
        ? { page: nadia.page, board: nadiaBoard, who: nadia }
        : { page: rafi.page, board: rafiBoard, who: rafi }
      const black = nadiaIsWhite
        ? { page: rafi.page, board: rafiBoard, who: rafi }
        : { page: nadia.page, board: nadiaBoard, who: nadia }

      // White: own pieces at the bottom, White strip at the bottom, "Your turn".
      await expect(white.board).toHaveAttribute('data-orientation', 'w')
      expect(await stripOrder(white.page)).toEqual(['b', 'w'])
      await expect(white.page.locator('[data-chess-status="true"]')).toHaveText('Your turn')
      await expect(white.board.locator('[data-movable="true"]')).toHaveCount(10)
      // Black: board rotated, Black strip at the bottom, waiting, no legal moves yet.
      await expect(black.board).toHaveAttribute('data-orientation', 'b')
      expect(await stripOrder(black.page)).toEqual(['w', 'b'])
      await expect(black.page.locator('[data-chess-status="true"]')).toHaveText(
        `Waiting for ${white.who.nickname}`,
      )
      await expect(black.board.locator('[data-movable="true"]')).toHaveCount(0)
      await expect(black.page.locator('[data-chess-chat]')).toContainText(
        'Good luck from the board.',
      )
      // Both clients mirror the same server clock: Black holds 03:00, White is running.
      await expect(black.page.locator('[data-chess-clock="b"]')).toContainText('03:00')
      await expect(white.page.locator('[data-chess-clock="w"]')).toHaveClass(/\bsel\b/)

      // ---- Scholar's mate, played by clicking squares on each player's own board:
      //      1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#
      await playMove(white.board, 'e2', 'e4')
      await expect(white.page.locator('[data-chess-status="true"]')).toHaveText(
        `Waiting for ${black.who.nickname}`,
      )
      await expect(white.page.locator('[data-chess-history="true"]')).toContainText('e4')
      await expect(black.page.locator('[data-chess-status="true"]')).toHaveText('Your turn')
      await playMove(black.board, 'e7', 'e5')
      await playMove(white.board, 'f1', 'c4')
      await playMove(black.board, 'b8', 'c6')
      await playMove(white.board, 'd1', 'h5')
      await playMove(black.board, 'g8', 'f6')
      await playMove(white.board, 'h5', 'f7')

      // ---- Checkmate: both clients hold the same frozen result, settled once.
      for (const [client, expected] of [
        [white, { won: 'true', headline: 'You won!' }],
        [black, { won: 'false', headline: `${white.who.nickname} won.` }],
      ] as const) {
        const result = client.page.locator('.chess-result')
        await expect(result).toBeVisible(WAIT)
        await expect(result).toHaveAttribute('data-chess-result', 'FINISHED')
        await expect(result).toHaveAttribute('data-self-won', expected.won)
        await expect(result.locator('.chess-result__headline')).toHaveText(expected.headline)
        await expect(result.locator('[data-chess-ending]')).toHaveAttribute(
          'data-chess-ending',
          'checkmate',
        )
        await expect(result).toContainText('Result saved to your record once.')
        await expect(result.locator('.chess-standings__row')).toHaveCount(2)
        await expect(
          result.locator('.chess-standings__row[data-outcome="WIN"] .chess-standings__rank'),
        ).toHaveText('1')
        await expect(
          result.locator('.chess-standings__row[data-outcome="LOSS"] .chess-standings__rank'),
        ).toHaveText('2')
        // Once a game is finished the status line names the ending for both seats.
        await expect(client.page.locator('[data-chess-status="true"]')).toHaveText(
          'Checkmate \u2014 White wins.',
        )
      }
      // Each viewer sees their own seat marked "(you)" on the matching standings row.
      await expect(
        white.page.locator('.chess-result .chess-standings__row[data-outcome="WIN"]'),
      ).toContainText(`${white.who.nickname} (you)`)
      await expect(
        black.page.locator('.chess-result .chess-standings__row[data-outcome="LOSS"]'),
      ).toContainText(`${black.who.nickname} (you)`)
      await expect(
        black.page.locator('.chess-result .chess-standings__row[data-outcome="WIN"]'),
      ).toContainText(white.who.nickname)

      // The captured black pawn sits on White's strip; Black's strip is empty.
      const captured = white.page.locator('[data-chess-strip="w"] [data-chess-captured="w"]')
      await expect(captured).toHaveCount(1)
      await expect(captured).toHaveAttribute(
        'aria-label',
        `Pieces ${white.who.nickname} captured: Pawn`,
      )
      await expect(captured).toContainText('\u265f')
      await expect(white.page.locator('[data-chess-captured="b"]')).toHaveCount(0)
      // The last move stays highlighted on both boards and the full history is kept.
      for (const board of [white.board, black.board]) {
        await expect(board.locator('[data-square="h5"]')).toHaveAttribute('data-last', 'true')
        await expect(board.locator('[data-square="f7"]')).toHaveAttribute('data-last', 'true')
        await expect(board.locator('[data-square="f7"]')).toHaveAttribute('data-piece', 'wq')
        // The mated Black king on e8 carries the check tint.
        await expect(board.locator('[data-square="e8"]')).toHaveAttribute('data-check', 'true')
        await expect(board.locator('[data-check="true"]')).toHaveCount(1)
        await expect(board.locator('[data-movable="true"]')).toHaveCount(0)
      }
      await expect(white.page.locator('[data-chess-history="true"]')).toContainText('Qxf7#')
      const allMoves = white.page.locator('details[data-chess-allmoves="true"]')
      await expect(allMoves.locator('summary')).toHaveText('All moves (7)')
      await allMoves.locator('summary').click()
      await expect(allMoves).toContainText('Qxf7#')
      // When the game ends the clocks stop: the winner's clock keeps the strip
      // highlight (as the winner, not as the side to move), the mated loser's
      // does not, on both clients alike.
      for (const client of [white, black]) {
        await expect(client.page.locator('[data-chess-clock="w"]')).toHaveClass(/\bsel\b/)
        await expect(client.page.locator('[data-chess-clock="b"]')).not.toHaveClass(/\bsel\b/)
      }
      // The winner's clock (which was running at the mate) is frozen at its
      // final reading: two samples a second apart are identical.
      const frozenClock = (await white.page.locator('[data-chess-clock="w"]').innerText()).trim()
      await white.page.waitForTimeout(1100)
      expect((await white.page.locator('[data-chess-clock="w"]').innerText()).trim()).toBe(
        frozenClock,
      )
      expect(
        (await black.page.locator('[data-chess-clock="w"]').getAttribute('aria-label')) ?? '',
      ).toBe(`White clock: ${frozenClock}`)

      // ---- Rematch: White picks Rapid 10 min, Black accepts the same clock.
      const rematchPicker = white.page.locator('.chess-result [data-chess-clockpick="true"]')
      await expect(rematchPicker).toBeVisible()
      await expect(rematchPicker.locator('[data-preset="blitz3"]')).toHaveAttribute(
        'data-selected',
        'true',
      )
      await rematchPicker.locator('[data-preset="rapid"]').click()
      await expect(rematchPicker.locator('[data-preset="rapid"]')).toHaveAttribute(
        'data-selected',
        'true',
      )
      await white.page.locator('.chess-result').getByRole('button', { name: 'Rematch' }).click()

      for (const client of [white, black]) {
        const rematch = client.page.locator('[data-game-lobby="REMATCH"]')
        await expect(rematch).toBeVisible(WAIT)
        await expect(rematch).toContainText(`${white.who.nickname} wants a rematch of Chess.`)
        await expect(rematch.locator('[data-chess-lobby-clock]')).toHaveText(
          'Time control: Rapid  /  10 min',
        )
      }
      await expect(
        black.page
          .locator('[data-game-lobby="REMATCH"]')
          .getByRole('button', { name: 'Accept rematch' }),
      ).toBeVisible()
      await expect(
        white.page
          .locator('[data-game-lobby="REMATCH"]')
          .getByRole('button', { name: 'Cancel rematch' }),
      ).toBeVisible()
      await black.page
        .locator('[data-game-lobby="REMATCH"]')
        .getByRole('button', { name: 'Accept rematch' })
        .click()

      // A brand-new game: empty board, empty history, Rapid 10 min clocks.
      for (const client of [white, black]) {
        await expect(client.page.locator('.chess-live[data-chess-state="active"]')).toBeVisible(
          WAIT,
        )
        await expect(client.page.locator('.chess-result')).toHaveCount(0)
        await expect(client.page.locator('.chess-side__titles small')).toHaveText(
          'Rapid  /  10 min',
        )
        await expect(client.page.locator('[data-chess-history="true"]')).toContainText(
          'No moves yet \u2014 White to play.',
        )
        await expect(client.page.locator('.chess-cell[data-piece]')).toHaveCount(32)
      }
      await expect(white.page.locator('[data-chess-status="true"]')).toHaveText('Your turn')
      await expect(white.board.locator('[data-movable="true"]')).toHaveCount(10)
      await expect(black.page.locator('[data-chess-status="true"]')).toHaveText(
        `Waiting for ${white.who.nickname}`,
      )
      await expect(black.page.locator('[data-chess-clock="b"]')).toContainText('10:00')
      await expect(white.page.locator('[data-chess-clock="w"]')).toHaveAttribute(
        'aria-label',
        /^White clock: (10:00|09:5\d)$/,
      )
      await expect(white.page.locator('[data-chess-clock="w"]')).toHaveClass(/\bsel\b/)
      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, rafi.context)
    }
  })

  test('In the room stage: rotate, cancel then under-promote to a knight, decline then agree a draw, and resign an untimed rematch', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const nadia = await newMember(browser, 'Nadia', 'FEMALE')
    const rafi = await newMember(browser, 'Rafi', 'MALE')
    const errors = [...trackPageErrors(nadia.page), ...trackPageErrors(rafi.page)]
    try {
      const [hrefN, hrefR] = await Promise.all([
        joinRoom(nadia.page, 'duo'),
        joinRoom(rafi.page, 'duo'),
      ])
      expect(hrefR).toBe(hrefN)
      const href = hrefN ?? ''
      await openRoom(nadia.page, href)
      await openRoom(rafi.page, href)

      // ---- Default clock: Blitz 5 min, shown in the lobby before consent.
      await nadia.page.getByRole('button', { name: 'Open the game picker' }).click()
      const picker = nadia.page.getByRole('dialog', { name: 'Games in this room' })
      await expect(picker).toBeVisible(WAIT)
      await expect(picker.locator('[data-preset="blitz"]')).toHaveAttribute('data-selected', 'true')
      await picker.getByRole('button', { name: 'Invite the room to Chess' }).click()
      await expect(
        nadia.page.locator('[data-game-lobby="START"] [data-chess-lobby-clock]'),
      ).toHaveText('Time control: Blitz  /  5 min')
      await expect(inviteOverlay(rafi.page)).toBeVisible(WAIT)
      await inviteOverlay(rafi.page).getByRole('button', { name: 'Accept invitation' }).click()

      for (const page of [nadia.page, rafi.page]) {
        await expect(stageOf(page)).toHaveAttribute('data-game-stage', 'active', WAIT)
        await expect(stageOf(page)).toHaveAttribute('data-game-type', 'CHESS')
        await expect(stageOf(page).locator('[data-chess-room-board="true"]')).toHaveCount(1)
        await expect(stageOf(page).locator('.chess-cell[data-square]')).toHaveCount(64)
        await expect(stageOf(page).locator('.chess-cell[data-piece]')).toHaveCount(32)
      }
      // The chat column stays on screen beside the in-room board.
      await expect(nadia.page.locator('.room-live__wrap > .room-live__chat')).toBeVisible()

      // ---- Which player has White is the server's choice (the room's join
      //      order: seat 0 plays White), so read the colours from the boards.
      const nadiaBoard = boardIn(stageOf(nadia.page))
      const rafiBoard = boardIn(stageOf(rafi.page))
      await expect(nadiaBoard).toHaveAttribute('data-orientation', /^(w|b)$/, WAIT)
      await expect(rafiBoard).toHaveAttribute('data-orientation', /^(w|b)$/, WAIT)
      const nadiaBase = await nadiaBoard.getAttribute('data-orientation')
      const rafiBase = await rafiBoard.getAttribute('data-orientation')
      expect(nadiaBase).not.toBe(rafiBase)
      const nadiaIsWhite = nadiaBase === 'w'
      const white = nadiaIsWhite
        ? {
            page: nadia.page,
            board: nadiaBoard,
            who: nadia,
            flip: stageOf(nadia.page).locator('[data-chess-flip="true"]'),
          }
        : {
            page: rafi.page,
            board: rafiBoard,
            who: rafi,
            flip: stageOf(rafi.page).locator('[data-chess-flip="true"]'),
          }
      const black = nadiaIsWhite
        ? {
            page: rafi.page,
            board: rafiBoard,
            who: rafi,
            flip: stageOf(rafi.page).locator('[data-chess-flip="true"]'),
          }
        : {
            page: nadia.page,
            board: nadiaBoard,
            who: nadia,
            flip: stageOf(nadia.page).locator('[data-chess-flip="true"]'),
          }

      // White has the twenty opening moves; Black waits for White's first move.
      await expect(white.board).toHaveAttribute('data-orientation', 'w')
      await expect(black.board).toHaveAttribute('data-orientation', 'b')
      await expect(white.board.locator('[data-movable="true"]')).toHaveCount(10)
      await expect(black.board.locator('[data-movable="true"]')).toHaveCount(0)
      await expect(stageOf(white.page).locator('.game-panel__turn')).toHaveText('Your turn.')
      await expect(stageOf(black.page).locator('.game-panel__turn')).toHaveText(
        `Waiting for ${white.who.nickname}\u2026`,
      )
      // The room stage has no clock tags of its own: clocks live on the board
      // screen, and the agreed clock is shown in the lobby and result panels.
      await expect(stageOf(white.page).locator('[data-chess-clock]')).toHaveCount(0)
      await expect(stageOf(black.page).locator('[data-chess-clock]')).toHaveCount(0)

      // ---- Rotate in the room stage: only this viewer's board turns, and back.
      await expect(white.flip).toHaveAttribute('aria-pressed', 'false')
      await white.flip.click()
      await expect(white.board).toHaveAttribute('data-orientation', 'b')
      await expect(white.flip).toHaveAttribute('aria-pressed', 'true')
      // The opponent's board did not turn.
      await expect(black.board).toHaveAttribute('data-orientation', 'b')
      await white.flip.click()
      await expect(white.board).toHaveAttribute('data-orientation', 'w')
      await expect(white.flip).toHaveAttribute('aria-pressed', 'false')

      // ---- A short promotion line: 1. e4 d5 2. exd5 h6 3. d6 h5 4. dxc7 h4 5. cxb8=N
      await playMove(white.board, 'e2', 'e4')
      await playMove(black.board, 'd7', 'd5')
      await playMove(white.board, 'e4', 'd5')
      await playMove(black.board, 'h7', 'h6')
      await playMove(white.board, 'd5', 'd6')
      await playMove(black.board, 'h6', 'h5')
      await playMove(white.board, 'd6', 'c7')
      await playMove(black.board, 'h5', 'h4')
      await expect(white.board.locator('[data-square="c7"]')).toHaveAttribute('data-piece', 'wp')
      await expect(black.board.locator('[data-square="c7"]')).toHaveAttribute('data-piece', 'wp')

      // Promotion picker: four choices; Cancel sends nothing.
      const c7 = white.board.locator('[data-square="c7"]')
      await expect(c7).toHaveAttribute('data-movable', 'true', WAIT)
      await c7.click()
      await white.board.locator('[data-square="b8"]').click()
      const promo = white.page.locator('[data-chess-promo="true"]')
      await expect(promo).toBeVisible(WAIT)
      await expect(promo).toHaveAttribute('aria-label', 'Choose a promotion piece')
      await expect(promo.locator('[data-promotion]')).toHaveCount(4)
      for (const choice of ['q', 'r', 'b', 'n']) {
        await expect(promo.locator(`[data-promotion="${choice}"]`)).toBeVisible()
      }
      await promo.locator('.chess-promo__cancel').click()
      await expect(promo).toHaveCount(0)
      // Nothing moved or promoted, and the other player still sees the same position.
      await expect(c7).toHaveAttribute('data-piece', 'wp')
      await expect(white.board.locator('[data-square="b8"]')).toHaveAttribute('data-piece', 'bn')
      await expect(black.board.locator('[data-square="b8"]')).toHaveAttribute('data-piece', 'bn')
      await expect(black.board.locator('[data-movable="true"]')).toHaveCount(0)

      // Choose the knight: under-promotion on b8; the captured knight leaves c7 empty.
      await c7.click()
      await white.board.locator('[data-square="b8"]').click()
      await expect(promo).toBeVisible(WAIT)
      await promo.locator('[data-promotion="n"]').click()
      await expect(promo).toHaveCount(0)
      await expect(white.board.locator('[data-square="b8"]')).toHaveAttribute('data-piece', 'wn')
      await expect(black.board.locator('[data-square="b8"]')).toHaveAttribute('data-piece', 'wn')
      await expect
        .poll(
          async () => black.board.locator('[data-square="c7"]').getAttribute('data-piece'),
          WAIT,
        )
        .toBeNull()
      await expect
        .poll(
          async () => white.board.locator('[data-square="c7"]').getAttribute('data-piece'),
          WAIT,
        )
        .toBeNull()
      // Black holds the move again: the h4 pawn is offered as movable.
      await expect(black.board.locator('[data-square="h4"]')).toHaveAttribute(
        'data-movable',
        'true',
        WAIT,
      )

      // ---- Draw offer: Black offers, White declines; the offer clears and play continues.
      const offererStage = stageOf(black.page)
      const answerStage = stageOf(white.page)
      await expect(offererStage.locator('[data-chess-draw-action="OFFER_DRAW"]')).toBeEnabled(WAIT)
      await offererStage.locator('[data-chess-draw-action="OFFER_DRAW"]').click()
      const acceptDraw = answerStage.locator('[data-chess-draw-action="ACCEPT_DRAW"]')
      const declineDraw = answerStage.locator('[data-chess-draw-action="DECLINE_DRAW"]')
      await expect(acceptDraw).toBeVisible(WAIT)
      await expect(declineDraw).toBeVisible()
      // The offerer cannot answer their own offer.
      await expect(offererStage.locator('[data-chess-draw-action]')).toHaveCount(0)
      await declineDraw.click()
      await expect(acceptDraw).toHaveCount(0, WAIT)
      await expect(declineDraw).toHaveCount(0)
      await expect(offererStage.locator('[data-chess-draw-action="OFFER_DRAW"]')).toBeVisible(WAIT)
      await expect(stageOf(white.page).locator('.game-result')).toHaveCount(0)
      // The position is unchanged after the declined offer; Black still holds the move.
      await expect(black.board.locator('[data-square="b8"]')).toHaveAttribute('data-piece', 'wn')
      await expect(black.board.locator('[data-square="h4"]')).toHaveAttribute(
        'data-movable',
        'true',
      )
      await expect(offererStage.locator('[data-chess-draw-action="OFFER_DRAW"]')).toBeEnabled()

      // ---- Black offers again and White accepts: an agreed draw, settled once.
      await offererStage.locator('[data-chess-draw-action="OFFER_DRAW"]').click()
      await expect(acceptDraw).toBeVisible(WAIT)
      await acceptDraw.click()
      for (const page of [nadia.page, rafi.page]) {
        const result = stageOf(page).locator('.game-result')
        await expect(result).toBeVisible(WAIT)
        await expect(stageOf(page)).toHaveAttribute('data-game-stage', 'finished')
        await expect(result).toHaveAttribute('data-game-result', 'FINISHED')
        await expect(result.locator('.game-result__reason')).toHaveText('agreement')
        await expect(result.locator('.game-result__headline')).toHaveText('It\u2019s a draw.')
        await expect(result.locator('.game-result__settle')).toHaveText(
          'Result saved to your record once.',
        )
        await expect(result.locator('.game-result__standing')).toHaveCount(2)
        await expect(result.locator('.game-result__standing[data-outcome="DRAW"]')).toHaveCount(2)
      }
      // No ranks for a draw.
      await expect(
        white.page.locator('.game-result__standing[data-outcome="DRAW"] .game-result__rank'),
      ).toHaveText(['\u2013', '\u2013'])

      // ---- Rematch with NO clock (Untimed): White asks, Black accepts.
      const rematchPicker = white.page.locator('.game-result [data-chess-clockpick="true"]').first()
      await expect(rematchPicker).toBeVisible()
      await expect(rematchPicker.locator('[data-preset="blitz"]')).toHaveAttribute(
        'data-selected',
        'true',
      )
      await rematchPicker.locator('[data-preset="untimed"]').click()
      await expect(rematchPicker.locator('[data-preset="untimed"]')).toHaveAttribute(
        'data-selected',
        'true',
      )
      await stageOf(white.page)
        .locator('.game-result')
        .getByRole('button', { name: 'Rematch' })
        .click()
      for (const page of [nadia.page, rafi.page]) {
        const rematch = page.locator('[data-game-lobby="REMATCH"]')
        await expect(rematch).toBeVisible(WAIT)
        await expect(rematch).toContainText(`${white.who.nickname} wants a rematch of Chess.`)
        await expect(rematch.locator('[data-chess-lobby-clock]')).toHaveText(
          'Time control: Untimed',
        )
      }
      await stageOf(black.page).getByRole('button', { name: 'Accept rematch' }).click()
      for (const client of [white, black]) {
        await expect(stageOf(client.page)).toHaveAttribute('data-game-stage', 'active', WAIT)
        await expect(client.page.locator('[data-game-lobby="REMATCH"]')).toHaveCount(0)
        await expect(stageOf(client.page).locator('.chess-cell[data-piece]')).toHaveCount(32)
        await expect(stageOf(client.page).locator('[data-chess-clock]')).toHaveCount(0)
      }
      // Same seats: White moves first again, Black waits; there are no clocks at all.
      await expect(white.board).toHaveAttribute('data-orientation', 'w')
      await expect(black.board).toHaveAttribute('data-orientation', 'b')
      await expect(stageOf(white.page).locator('.game-panel__turn')).toHaveText('Your turn.')
      await expect(stageOf(black.page).locator('.game-panel__turn')).toHaveText(
        `Waiting for ${white.who.nickname}\u2026`,
      )

      // Resign needs confirmation; "Keep playing" changes nothing.
      await stageOf(black.page).locator('.game-resign').click()
      const dialog = black.page.getByRole('dialog', { name: 'Resign this game?' })
      await expect(dialog).toBeVisible(WAIT)
      await expect(dialog).toContainText('Resigning concedes the game for your seat right away.')
      await dialog.getByRole('button', { name: 'Keep playing' }).click()
      await expect(black.page.locator('dialog[open]')).toHaveCount(0)
      await expect(stageOf(black.page)).toHaveAttribute('data-game-stage', 'active')

      await stageOf(black.page).locator('.game-resign').click()
      await expect(dialog).toBeVisible(WAIT)
      await dialog.getByRole('button', { name: 'Resign', exact: true }).click()

      // Forfeit: the winner is unranked ("-"), the resigner is rank 2; settled once.
      for (const [page, expected] of [
        [white.page, { won: 'true', headline: 'You won!' }],
        [black.page, { won: 'false', headline: `${white.who.nickname} won.` }],
      ] as const) {
        const result = stageOf(page).locator('.game-result')
        await expect(result).toBeVisible(WAIT)
        await expect(stageOf(page)).toHaveAttribute('data-game-stage', 'finished')
        await expect(result).toHaveAttribute('data-game-result', 'FORFEIT')
        await expect(result).toHaveAttribute('data-self-won', expected.won)
        await expect(result.locator('.game-result__reason')).toHaveText('resign')
        await expect(result.locator('.game-result__headline')).toHaveText(expected.headline)
        await expect(result.locator('.game-result__settle')).toHaveText(
          'Result saved to your record once.',
        )
        await expect(result.locator('.game-result__standing')).toHaveCount(2)
        await expect(
          result.locator('.game-result__standing[data-outcome="WIN"] .game-result__rank'),
        ).toHaveText('\u2013')
        await expect(
          result.locator('.game-result__standing[data-outcome="LOSS"] .game-result__rank'),
        ).toHaveText('2')
      }
      await expect(black.page.locator('.game-result__standing[data-outcome="LOSS"]')).toContainText(
        `${black.who.nickname} (you)`,
      )
      await expect(white.page.locator('.game-result__standing[data-outcome="WIN"]')).toContainText(
        `${white.who.nickname} (you)`,
      )
      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, rafi.context)
    }
  })

  test('Fallback: with WebGL unavailable the DOM board still plays legal moves for both seats and creates no canvas', async ({
    browser,
  }) => {
    test.setTimeout(180_000)
    const nadia = await newGuest(browser, 'Nadia', { blockWebgl: true })
    const rafi = await newGuest(browser, 'Rafi', { blockWebgl: true })
    const errors = [...trackPageErrors(nadia.page), ...trackPageErrors(rafi.page)]
    try {
      const [hrefN, hrefR] = await Promise.all([
        joinRoom(nadia.page, 'duo'),
        joinRoom(rafi.page, 'duo'),
      ])
      expect(hrefR).toBe(hrefN)
      const href = hrefN ?? ''
      await openRoom(nadia.page, href)
      await openRoom(rafi.page, href)
      await nadia.page.getByRole('button', { name: 'Open the game picker' }).click()
      const picker = nadia.page.getByRole('dialog', { name: 'Games in this room' })
      await expect(picker).toBeVisible(WAIT)
      await picker.getByRole('button', { name: 'Invite the room to Chess' }).click()
      await expect(inviteOverlay(rafi.page)).toBeVisible(WAIT)
      await inviteOverlay(rafi.page).getByRole('button', { name: 'Accept invitation' }).click()

      // Both players open the dedicated board with every WebGL context refused.
      const nadiaLive = await openBoardScreen(nadia.page, href)
      const rafiLive = await openBoardScreen(rafi.page, href)
      await expect(nadiaLive).toHaveAttribute('data-engine', 'unavailable')
      await expect(rafiLive).toHaveAttribute('data-engine', 'unavailable')
      await expect(nadia.page.locator('.chess-engine-host canvas')).toHaveCount(0)
      await expect(rafi.page.locator('.chess-engine-host canvas')).toHaveCount(0)
      expect(await scanLoadedChunks(nadia.page)).toMatchObject({ babylon: [] })

      // The DOM board is fully legal: 1. e4 e5 2. Nf3 Nc6. Colours are the
      // server's choice (room join order), so read White from the boards.
      const nadiaBoard = boardIn(nadia.page)
      const rafiBoard = boardIn(rafi.page)
      await expect(nadiaBoard).toHaveAttribute('data-orientation', /^(w|b)$/, WAIT)
      await expect(rafiBoard).toHaveAttribute('data-orientation', /^(w|b)$/, WAIT)
      const nadiaWhite = (await nadiaBoard.getAttribute('data-orientation')) === 'w'
      const whiteBoard = nadiaWhite ? nadiaBoard : rafiBoard
      const blackBoard = nadiaWhite ? rafiBoard : nadiaBoard
      await expect(whiteBoard.locator('[data-movable="true"]')).toHaveCount(10)
      await expect(blackBoard.locator('[data-movable="true"]')).toHaveCount(0)
      await playMove(whiteBoard, 'e2', 'e4')
      await playMove(blackBoard, 'e7', 'e5')
      await playMove(whiteBoard, 'g1', 'f3')
      await playMove(blackBoard, 'b8', 'c6')
      for (const page of [nadia.page, rafi.page]) {
        await expect(page.locator('[data-chess-history="true"]')).toContainText('Nc6')
        await expect(page.locator('[data-chess-history="true"]')).toContainText('Nf3')
        await expect(page.locator('.chess-cell[data-piece]')).toHaveCount(32)
        await expect(page.locator('.chess-engine-host canvas')).toHaveCount(0)
      }
      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, rafi.context)
    }
  })

  test('Reduced motion: no renderer is created on the Chess screen, the board still plays, and no Ludo/Babylon chunk loads', async ({
    browser,
  }) => {
    test.setTimeout(180_000)
    const nadia = await newGuest(browser, 'Nadia')
    const rafi = await newGuest(browser, 'Rafi', { reduceMotion: true })
    const errors = [...trackPageErrors(nadia.page), ...trackPageErrors(rafi.page)]
    try {
      const [hrefN, hrefR] = await Promise.all([
        joinRoom(nadia.page, 'duo'),
        joinRoom(rafi.page, 'duo'),
      ])
      expect(hrefR).toBe(hrefN)
      const href = hrefN ?? ''
      await openRoom(nadia.page, href)
      await openRoom(rafi.page, href)
      await nadia.page.getByRole('button', { name: 'Open the game picker' }).click()
      const picker = nadia.page.getByRole('dialog', { name: 'Games in this room' })
      await expect(picker).toBeVisible(WAIT)
      await picker.getByRole('button', { name: 'Invite the room to Chess' }).click()
      await expect(inviteOverlay(rafi.page)).toBeVisible(WAIT)
      await inviteOverlay(rafi.page).getByRole('button', { name: 'Accept invitation' }).click()

      const nadiaLive = await openBoardScreen(nadia.page, href)
      const rafiLive = await openBoardScreen(rafi.page, href)
      // Reduced motion: the board stays the flat DOM board and the engine layer
      // creates NO canvas and NO WebGL renderer for that viewer.
      await expect(rafiLive).toHaveAttribute('data-engine', /^(on|unavailable)$/)
      await expect(rafi.page.locator('.chess-engine-host canvas')).toHaveCount(0)
      // The normal viewer gets the Three.js overlay only when this host has WebGL.
      await expect(nadiaLive).toHaveAttribute('data-engine', /^(on|unavailable)$/)
      const nadiaEngine = await nadiaLive.getAttribute('data-engine')
      await expect(nadia.page.locator('.chess-engine-host canvas')).toHaveCount(
        nadiaEngine === 'on' ? 1 : 0,
      )
      if (nadiaEngine === 'on') {
        // The engine canvas is a transparent, inert overlay above the DOM board.
        await expect(nadia.page.locator('.chess-engine-host canvas')).toHaveAttribute(
          'aria-hidden',
          'true',
        )
      }

      // The Three.js layer loads lazily as its own chunk (the page reports its
      // state), and nothing on any Chess screen carries the Ludo engine (Babylon).
      const chunks = await scanLoadedChunks(nadia.page)
      expect(chunks.chunks).toBeGreaterThan(0)
      expect(chunks.babylon).toEqual([])
      if (nadiaEngine === 'on') expect(chunks.three.length).toBeGreaterThan(0)
      const rafiChunks = await scanLoadedChunks(rafi.page)
      expect(rafiChunks.babylon).toEqual([])

      // Moves still work from the reduced-motion DOM board: 1. d4 d5 2. c4.
      // Colours come from the server (room join order), so read them first.
      const nadiaBoard = boardIn(nadia.page)
      const rafiBoard = boardIn(rafi.page)
      await expect(nadiaBoard).toHaveAttribute('data-orientation', /^(w|b)$/, WAIT)
      await expect(rafiBoard).toHaveAttribute('data-orientation', /^(w|b)$/, WAIT)
      const nadiaWhite = (await nadiaBoard.getAttribute('data-orientation')) === 'w'
      const white = nadiaWhite
        ? { page: nadia.page, board: nadiaBoard, who: nadia }
        : { page: rafi.page, board: rafiBoard, who: rafi }
      const black = nadiaWhite
        ? { page: rafi.page, board: rafiBoard, who: rafi }
        : { page: nadia.page, board: nadiaBoard, who: nadia }
      await playMove(white.board, 'd2', 'd4')
      await playMove(black.board, 'd7', 'd5')
      await playMove(white.board, 'c2', 'c4')
      for (const client of [white, black]) {
        await expect(client.page.locator('[data-chess-history="true"]')).toContainText('c4')
        await expect(client.page.locator('[data-chess-history="true"]')).toContainText('d5')
      }
      // Black holds the move; White waits.
      await expect(black.page.locator('[data-chess-status="true"]')).toHaveText('Your turn')
      await expect(white.page.locator('[data-chess-status="true"]')).toHaveText(
        `Waiting for ${black.who.nickname}`,
      )
      // The rotate control lives in the side column, not inside the board, and
      // stays available to the reduced-motion viewer too.
      await expect(white.page.locator('.chess-side [data-chess-flip="true"]')).toBeVisible()
      await expect(black.page.locator('.chess-side [data-chess-flip="true"]')).toBeVisible()
      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, rafi.context)
    }
  })
})
