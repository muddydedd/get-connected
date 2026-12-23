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
 * Phase 17 end-to-end checks in the real production topology (see
 * playwright.config.ts): real gateway, real built Next.js app, real built API
 * with Socket.IO and the in-process live state. The E2E API registers only the
 * real adapters: real Ludo for Duo and Squad (Phase 18) and real Chess for Duo
 * (Phase 19); no test-only adapter is enabled in this topology. Nothing is
 * faked in the browser: every invitation, consent, move, result, rematch and
 * mute below is computed by the real server.
 *
 * - Duo: "Ready for a game?" overlay reaches the invitee with every panel
 *   closed and Accept focused; Escape dismisses it locally while the games
 *   drawer keeps Accept / Decline; a decline is announced to the inviter; a
 *   fresh Chess invitation is accepted and starts a real game beside the chat
 *   (Blitz 5 min by default); the players play Scholar's mate by clicking
 *   squares, the winner is settled once, and a rematch needs both to agree on
 *   a new clock before a fresh board starts.
 * - Squad: Chess is Duo-only in the picker (the server refuses it too); a Ludo
 *   invitation reaches all four seats and starts only after everyone accepts.
 * - Sound: silent before a user gesture, unlocks on click, plays each message
 *   once, M mutes everything and a category mute persists across a reload.
 * - The public Games view lists the real catalogue (Ludo, Chess) for guests
 *   and members and starts nothing outside a room.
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
async function newGuest(browser: Browser, base: string): Promise<Guest> {
  const context = await browser.newContext({ viewport: VIEWPORT })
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

function inviteOverlay(page: Page): Locator {
  return page.locator('.game-invite-overlay[role="alertdialog"]')
}

function stageOf(page: Page): Locator {
  return page.locator('.game-stage')
}

async function openGamePicker(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Open the game picker' }).click()
  const dialog = page.getByRole('dialog', { name: 'Games in this room' })
  await expect(dialog).toBeVisible(WAIT)
  return dialog
}

async function closePanel(page: Page): Promise<void> {
  await page
    .getByRole('dialog', { name: 'Games in this room' })
    .getByRole('button', { name: 'Close panel' })
    .click()
  await expect(page.getByRole('dialog', { name: 'Games in this room' })).toHaveCount(0)
}

interface AudioSpy {
  contexts: number
  oscillators: number
  resumes: number
}

/**
 * Plays one real Chess move in the room stage by clicking squares: waits for
 * the origin square to be offered as movable, selects it, checks that the
 * destination is a legal target, clicks it, and waits for the server-accepted
 * position to replace the old one. "Accepted" means either the piece has left
 * the origin square (continuing play) or that square is gone altogether -
 * when a move ends the game the room stage swaps the whole board for the
 * result panel (up to the last move every scripted move vacates its origin).
 */
async function playBoardMove(board: Locator, from: string, to: string): Promise<void> {
  const fromCell = board.locator(`[data-square="${from}"]`)
  const toCell = board.locator(`[data-square="${to}"]`)
  await expect(fromCell).toHaveAttribute('data-movable', 'true', WAIT)
  await fromCell.click()
  await expect(fromCell).toHaveAttribute('data-selected', 'true', WAIT)
  await expect(toCell).toHaveAttribute('data-target', /^(move|capture)$/, WAIT)
  await toCell.click({ timeout: 10_000 })
  await expect
    .poll(async () => {
      // The board was replaced by the finished-game result: the move landed.
      if ((await fromCell.count()) === 0) return null
      // A short per-read timeout keeps a vanishing board from stalling the poll.
      return fromCell.getAttribute('data-piece', { timeout: 1000 }).catch(() => 'pending')
    }, WAIT)
    .toBeNull()
}
/** Installed before any page script: records every Web Audio call on the page. */
function installAudioSpy(): void {
  const spy: AudioSpy = { contexts: 0, oscillators: 0, resumes: 0 }
  class FakeParam {
    value = 0
    setValueAtTime(): void {}
    exponentialRampToValueAtTime(): void {}
    linearRampToValueAtTime(): void {}
    cancelScheduledValues(): void {}
  }
  class FakeNode {
    connect(): void {}
    disconnect(): void {}
  }
  class FakeGain extends FakeNode {
    gain = new FakeParam()
  }
  class FakeOscillator extends FakeNode {
    type = 'sine'
    frequency = new FakeParam()
    start(): void {}
    stop(): void {}
  }
  class FakeAudioContext {
    state: AudioContextState = 'suspended'
    currentTime = 0
    destination = new FakeNode()
    constructor() {
      spy.contexts += 1
    }
    resume(): Promise<void> {
      spy.resumes += 1
      this.state = 'running'
      return Promise.resolve()
    }
    close(): Promise<void> {
      return Promise.resolve()
    }
    createOscillator(): FakeOscillator {
      spy.oscillators += 1
      return new FakeOscillator()
    }
    createGain(): FakeGain {
      return new FakeGain()
    }
  }
  ;(window as unknown as { __audioSpy: AudioSpy }).__audioSpy = spy
  Object.defineProperty(window, 'AudioContext', {
    value: FakeAudioContext,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(window, 'webkitAudioContext', {
    value: FakeAudioContext,
    configurable: true,
    writable: true,
  })
}

function readAudioSpy(page: Page): Promise<AudioSpy> {
  return page.evaluate(() => {
    const holder = window as unknown as {
      __audioSpy: { contexts: number; oscillators: number; resumes: number }
    }
    return {
      contexts: holder.__audioSpy.contexts,
      oscillators: holder.__audioSpy.oscillators,
      resumes: holder.__audioSpy.resumes,
    }
  })
}

function readStoredSound(page: Page): Promise<{ global?: boolean; muted?: string[] } | null> {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem('gc:sound:prefs')
    return raw ? (JSON.parse(raw) as { global?: boolean; muted?: string[] }) : null
  })
}

test.describe('Phase 17 shared multiplayer runtime and sound', () => {
  test('Duo: the invitation overlay, a decline announced to the inviter, an accepted Chess invitation played to a settled win, and a unanimous rematch', async ({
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
      await openRoom(nadia.page, hrefN)
      await openRoom(rafi.page, hrefN)

      // ---- Resting room: no overlay, no drawer, no game surface.
      for (const page of [nadia.page, rafi.page]) {
        await expect(inviteOverlay(page)).toHaveCount(0)
        await expect(stageOf(page)).toHaveCount(0)
        await expect(page.locator('dialog[open]')).toHaveCount(0)
        await expect(composerOf(page)).toBeVisible()
      }

      // ---- Nadia opens the gamepad: both real Duo games (Ludo and Chess) are
      //      allowed and ready; Ludo is invited first and declined, then Chess
      //      is invited and accepted.
      await openGamePicker(nadia.page)
      const picker = nadia.page.locator('[data-game-picker="true"]')
      await expect(picker.locator('.room-games__row')).toHaveCount(2)
      const chessRow = picker.locator('.room-games__row[data-game="chess"]')
      const ludoRow = picker.locator('.room-games__row[data-game="ludo"]')
      await expect(chessRow).toHaveAttribute('data-allowed', 'true')
      await expect(chessRow).toContainText('Duo game \u00b7 2 players')
      await expect(chessRow.getByRole('button', { name: 'Invite the room to Chess' })).toBeEnabled(
        WAIT,
      )

      await ludoRow.getByRole('button', { name: 'Invite the room to Ludo' }).click()
      const lobby = nadia.page.locator('[data-game-lobby="START"]')
      await expect(lobby).toBeVisible(WAIT)
      await expect(lobby).toContainText(`${nadia.nickname} invited you to play Ludo.`)
      await expect(lobby).toContainText(`Waiting for ${rafi.nickname} to accept.`)
      await expect(lobby).toContainText('Invitation expires in')
      await expect(lobby.locator('.game-seats__row')).toHaveCount(2)
      await expect(lobby.locator('.game-seats__row[data-state="accepted"]')).toHaveCount(1)
      await expect(lobby.locator('.game-seats__row[data-state="waiting"]')).toHaveCount(1)
      await expect(lobby.getByRole('button', { name: 'Cancel invitation' })).toBeVisible()
      await expect(inviteOverlay(nadia.page)).toHaveCount(0)

      // ---- Rafi, with every drawer closed, gets the "Ready for a game?"
      //      overlay: reference 51 composition, Accept focused.
      const overlay = inviteOverlay(rafi.page)
      await expect(overlay).toBeVisible(WAIT)
      await expect(overlay).toHaveAttribute('data-game-invite', 'live')
      await expect(overlay.getByRole('heading', { name: 'Ready for a game?' })).toBeVisible()
      await expect(overlay).toContainText(`${nadia.nickname} invited you to play Ludo.`)
      const acceptOnOverlay = overlay.getByRole('button', { name: 'Accept invitation' })
      await expect(acceptOnOverlay).toBeFocused(WAIT)
      await expect(rafi.page.locator('[data-room-live="true"]')).toHaveAttribute(
        'data-game-invite',
        'true',
      )
      await expect(inviteOverlay(nadia.page)).toHaveCount(0)
      // The chat column stays usable underneath while the invitation waits.
      await expect(logOf(rafi.page)).toHaveCount(1)

      // ---- Escape dismisses the overlay locally; the invitation stays alive
      //      and the games drawer keeps the same decision.
      await rafi.page.keyboard.press('Escape')
      await expect(inviteOverlay(rafi.page)).toHaveCount(0)
      await expect(rafi.page.locator('[data-room-live="true"]')).not.toHaveAttribute(
        'data-game-invite',
        'true',
      )
      await openGamePicker(rafi.page)
      const rafiPanel = rafi.page.locator('[data-room-games][data-game-phase="inviting"]')
      await expect(rafiPanel).toBeVisible(WAIT)
      await expect(rafiPanel).toContainText(`${nadia.nickname} invited you to play Ludo.`)
      await expect(rafiPanel.getByRole('button', { name: 'Accept', exact: true })).toBeVisible()
      const decline = rafiPanel.getByRole('button', { name: 'Decline', exact: true })

      // ---- Rafi declines: the invitation closes and Nadia is told.
      await decline.click()
      await expect(rafi.page.locator('[data-game-phase="inviting"]')).toHaveCount(0, WAIT)
      const rafiIdle = rafi.page.locator('[data-room-games][data-game-phase="idle"]')
      await expect(rafiIdle).toBeVisible(WAIT)
      await expect(rafiIdle.locator('.room-games__row[data-game="chess"] button')).toBeVisible()
      await expect(rafiIdle.locator('.room-games__row')).toHaveCount(2)
      await expect(
        nadia.page
          .getByRole('dialog', { name: 'Games in this room' })
          .locator('[data-game-phase="idle"]'),
      ).toBeVisible(WAIT)
      const nadiaIdle = nadia.page.locator('[data-room-games][data-game-phase="idle"]')
      await expect(nadiaIdle).toContainText(
        `${rafi.nickname} declined the last invitation. You can invite again.`,
      )
      await expect(nadiaIdle.locator('.room-games__row[data-game="ludo"] button')).toBeEnabled()
      await closePanel(rafi.page)
      await expect(stageOf(rafi.page)).toHaveCount(0)

      // ---- Nadia invites Chess with the default Blitz 5 min clock (the clock
      //      picker sits in the Duo panel); Rafi accepts straight from the overlay.
      await expect(
        nadia.page.locator(
          '[data-game-picker] [data-chess-clockpick="true"] [data-preset="blitz"]',
        ),
      ).toHaveAttribute('data-selected', 'true')
      await nadiaIdle.getByRole('button', { name: 'Invite the room to Chess' }).click()
      await expect(inviteOverlay(rafi.page)).toBeVisible(WAIT)
      await expect(inviteOverlay(rafi.page)).toContainText(
        `${nadia.nickname} invited you to play Chess.`,
      )
      const chessLobby = nadia.page.locator('[data-game-lobby="START"]')
      await expect(chessLobby).toContainText(`Waiting for ${rafi.nickname} to accept.`)
      await expect(chessLobby.locator('[data-chess-lobby-clock]')).toHaveText(
        'Time control: Blitz  /  5 min',
      )
      await inviteOverlay(rafi.page).getByRole('button', { name: 'Accept invitation' }).click()

      // ---- Both tabs now hold the same active Chess game beside the chat.
      for (const page of [nadia.page, rafi.page]) {
        await expect(stageOf(page)).toBeVisible(WAIT)
        await expect(stageOf(page)).toHaveAttribute('data-game-type', 'CHESS')
        await expect(stageOf(page)).toHaveAttribute('data-game-stage', 'active')
        await expect(page.locator('[data-room-live="true"]')).toHaveAttribute(
          'data-game-active',
          'true',
        )
        await expect(inviteOverlay(page)).toHaveCount(0)
        await expect(stageOf(page).locator('.game-seats__row')).toHaveCount(2)
        await expect(stageOf(page).locator('[data-chess-room-board="true"]')).toHaveCount(1)
        await expect(stageOf(page).locator('.chess-cell[data-square]')).toHaveCount(64)
        await expect(stageOf(page).locator('.chess-cell[data-piece]')).toHaveCount(32)
      }
      // The chat column is still on screen beside the board on a 1440px window.
      await expect(nadia.page.locator('.room-live__wrap > .room-live__chat')).toBeVisible()
      await expect(rafi.page.locator('.room-live__wrap > .room-live__chat')).toBeVisible()

      // ---- Real Chess: colours are the server's choice (seat 0 in the room's
      //      join order plays White), so read White/Black from the boards the
      //      server drives instead of assuming the inviter plays White.
      const nadiaBoard = stageOf(nadia.page).locator('.chess-board[data-chess-board="true"]')
      const rafiBoard = stageOf(rafi.page).locator('.chess-board[data-chess-board="true"]')
      await expect(nadiaBoard).toHaveAttribute('data-orientation', /^(w|b)$/, WAIT)
      await expect(rafiBoard).toHaveAttribute('data-orientation', /^(w|b)$/, WAIT)
      const nadiaStartsWhite = (await nadiaBoard.getAttribute('data-orientation')) === 'w'
      const white = nadiaStartsWhite
        ? { page: nadia.page, board: nadiaBoard, who: nadia }
        : { page: rafi.page, board: rafiBoard, who: rafi }
      const black = nadiaStartsWhite
        ? { page: rafi.page, board: rafiBoard, who: rafi }
        : { page: nadia.page, board: nadiaBoard, who: nadia }

      // White has the opening moves (ten movable pieces - eight pawns and two
      // knights - covering the twenty legal opening moves); Black waits.
      await expect(white.board).toHaveAttribute('data-orientation', 'w')
      await expect(black.board).toHaveAttribute('data-orientation', 'b')
      await expect(white.board.locator('[data-square="e2"]')).toHaveAttribute(
        'data-movable',
        'true',
        WAIT,
      )
      await expect(white.board.locator('[data-movable="true"]')).toHaveCount(10)
      await expect(black.board.locator('[data-movable="true"]')).toHaveCount(0)
      await expect(stageOf(white.page).locator('.game-panel__turn')).toHaveText('Your turn.')
      await expect(stageOf(black.page).locator('.game-panel__turn')).toHaveText(
        `Waiting for ${white.who.nickname}\u2026`,
      )
      await expect(
        stageOf(nadia.page).getByRole('button', { name: 'Return to chat' }),
      ).toBeVisible()
      await expect(stageOf(nadia.page).locator('.game-resign')).toBeVisible()
      // Each seat also gets the link to the dedicated board screen (/room/:id/chess).
      await expect(stageOf(nadia.page).locator('[data-chess-open-board="true"]')).toHaveAttribute(
        'href',
        `${hrefN}/chess`,
      )
      await expect(stageOf(rafi.page).locator('[data-chess-open-board="true"]')).toHaveAttribute(
        'href',
        `${hrefR}/chess`,
      )

      // ---- One active game per room: the picker is replaced by the running
      //      game while it is live - no second invitation can be sent.
      await nadia.page.getByRole('button', { name: 'Open the game picker' }).click()
      const activePanel = nadia.page.getByRole('dialog', { name: 'Games in this room' })
      await expect(activePanel).toBeVisible(WAIT)
      await expect(activePanel.locator('[data-room-games][data-game-phase="active"]')).toBeVisible(
        WAIT,
      )
      await expect(activePanel.locator('[data-game-picker="true"]')).toHaveCount(0)
      await expect(activePanel.getByRole('button', { name: /^Invite the room to/ })).toHaveCount(0)
      await closePanel(nadia.page)

      // ---- Scholar's mate played by clicking squares in the room stage:
      //      1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#
      await playBoardMove(white.board, 'e2', 'e4')
      await expect(stageOf(black.page).locator('.game-panel__turn')).toHaveText('Your turn.')
      await expect(stageOf(white.page).locator('.game-panel__turn')).toHaveText(
        `Waiting for ${black.who.nickname}\u2026`,
      )
      await playBoardMove(black.board, 'e7', 'e5')
      await playBoardMove(white.board, 'f1', 'c4')
      await playBoardMove(black.board, 'b8', 'c6')
      await playBoardMove(white.board, 'd1', 'h5')
      await playBoardMove(black.board, 'g8', 'f6')
      await expect(white.board.locator('[data-square="c4"]')).toHaveAttribute('data-piece', 'wb')
      await playBoardMove(white.board, 'h5', 'f7')

      // ---- Result: the real server settled once; the winner and loser see their
      //      own headline and the same standings, and both boards freeze at the mate.
      for (const page of [nadia.page, rafi.page]) {
        await expect(stageOf(page)).toHaveAttribute('data-game-stage', 'finished', WAIT)
        await expect(page.locator('.game-result')).toHaveAttribute('data-game-result', 'FINISHED')
        await expect(page.locator('.game-result__reason')).toHaveText('checkmate')
        await expect(page.locator('.game-result__standing')).toHaveCount(2)
        await expect(page.locator('.game-result__settle')).toHaveText(
          'Result saved to your record once.',
        )
      }
      await expect(white.page.locator('.game-result')).toHaveAttribute('data-self-won', 'true')
      await expect(white.page.locator('.game-result__headline')).toHaveText('You won!')
      await expect(black.page.locator('.game-result')).toHaveAttribute('data-self-won', 'false')
      await expect(black.page.locator('.game-result__headline')).toHaveText(
        `${white.who.nickname} won.`,
      )
      await expect(white.page.locator('.game-result__standing[data-outcome="WIN"]')).toContainText(
        `${white.who.nickname} (you)`,
      )
      await expect(white.page.locator('.game-result__standing[data-outcome="LOSS"]')).toContainText(
        black.who.nickname,
      )
      await expect(black.page.locator('.game-result__standing[data-outcome="WIN"]')).toContainText(
        white.who.nickname,
      )
      await expect(
        black.page.locator('.game-result__standing[data-outcome="WIN"]'),
      ).not.toContainText('(you)')
      // A finished game in the room stage replaces the board with the result:
      // neither seat can move anything any more (the frozen final position is
      // what the dedicated board screen at /room/:id/chess keeps showing).
      for (const page of [nadia.page, rafi.page]) {
        await expect(page.locator('.game-stage .chess-board[data-chess-board="true"]')).toHaveCount(
          0,
        )
        await expect(page.locator('.game-stage [data-movable="true"]')).toHaveCount(0)
        await expect(page.locator('.game-stage [data-chess-open-board="true"]')).toHaveAttribute(
          'href',
          /\/chess$/,
        )
      }

      // ---- Rematch needs both to agree again: the runner-up asks with a clock
      //      of their choosing (Rapid 10 min), the winner accepts the same clock.
      const rematchPicker = black.page.locator('.game-result [data-chess-clockpick="true"]')
      await expect(rematchPicker).toBeVisible()
      await expect(rematchPicker.locator('[data-preset="blitz"]')).toHaveAttribute(
        'data-selected',
        'true',
      )
      await rematchPicker.locator('[data-preset="rapid"]').click()
      await expect(rematchPicker.locator('[data-preset="rapid"]')).toHaveAttribute(
        'data-selected',
        'true',
      )
      await stageOf(black.page)
        .locator('.game-result')
        .getByRole('button', { name: 'Rematch' })
        .click()
      for (const page of [nadia.page, rafi.page]) {
        const rematch = page.locator('[data-game-lobby="REMATCH"]')
        await expect(rematch).toBeVisible(WAIT)
        await expect(rematch).toContainText(`${black.who.nickname} wants a rematch of Chess.`)
        await expect(rematch.locator('[data-chess-lobby-clock]')).toHaveText(
          'Time control: Rapid  /  10 min',
        )
        await expect(stageOf(page)).toHaveAttribute('data-game-stage', 'inviting')
      }
      await expect(
        stageOf(white.page).getByRole('button', { name: 'Accept rematch' }),
      ).toBeVisible()
      await expect(
        stageOf(black.page).getByRole('button', { name: 'Cancel rematch' }),
      ).toBeVisible()
      // One vote alone did not restart anything: the asker has no board.
      await expect(black.page.locator('[data-chess-room-board]')).toHaveCount(0)
      await stageOf(white.page).getByRole('button', { name: 'Accept rematch' }).click()
      for (const page of [nadia.page, rafi.page]) {
        await expect(stageOf(page)).toHaveAttribute('data-game-stage', 'active', WAIT)
        await expect(page.locator('[data-game-lobby="REMATCH"]')).toHaveCount(0)
        await expect(page.locator('.game-result')).toHaveCount(0)
      }
      // A fresh game with the new clock and the same colours: White moves first again.
      await expect(white.board).toHaveAttribute('data-orientation', 'w')
      await expect(black.board).toHaveAttribute('data-orientation', 'b')
      await expect(white.board.locator('[data-movable="true"]')).toHaveCount(10)
      await expect(black.board.locator('[data-movable="true"]')).toHaveCount(0)
      await expect(stageOf(white.page).locator('.game-panel__turn')).toHaveText('Your turn.')
      await expect(stageOf(black.page).locator('.game-panel__turn')).toHaveText(
        `Waiting for ${white.who.nickname}\u2026`,
      )
      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, rafi.context)
    }
  })

  test('Squad: Chess is Duo-only in the picker, a Ludo invitation reaches all four seats and starts only after everyone accepts', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const nadia = await newMember(browser, 'Nadia', 'FEMALE')
    const rafi = await newGuest(browser, 'Rafi')
    const tisha = await newGuest(browser, 'Tisha')
    const arif = await newGuest(browser, 'Arif')
    const clients = [nadia, rafi, tisha, arif]
    const errors = clients.flatMap((client) => trackPageErrors(client.page))
    try {
      const hrefs = await Promise.all(clients.map((client) => joinRoom(client.page, 'squad')))
      const href = hrefs[0] ?? ''
      expect(href).toMatch(/^\/room\/[^/]+$/)
      for (const other of hrefs) expect(other).toBe(href)
      await Promise.all(clients.map((client) => openRoom(client.page, href)))
      await expect(nadia.page.locator('.room-live__id')).toContainText('Squad')

      // ---- Picker: Ludo is allowed and ready; Chess can never start in a Squad.
      await openGamePicker(nadia.page)
      const picker = nadia.page.locator('[data-game-picker="true"]')
      const chessRow = picker.locator('.room-games__row[data-game="chess"]')
      await expect(chessRow).toHaveAttribute('data-allowed', 'false')
      await expect(chessRow).toContainText('Duo room only')
      await expect(chessRow.locator('.tag')).toHaveText('Duo only')
      await expect(chessRow.locator('button')).toHaveCount(0)
      const ludoRow = picker.locator('.room-games__row[data-game="ludo"]')
      await expect(ludoRow).toHaveAttribute('data-allowed', 'true')
      await expect(ludoRow).toContainText('Squad game \u00b7 4 players')
      await expect(ludoRow.getByRole('button', { name: 'Invite the room to Ludo' })).toBeEnabled(
        WAIT,
      )

      // ---- Nadia invites the room: three seats still have to agree.
      await ludoRow.getByRole('button', { name: 'Invite the room to Ludo' }).click()
      const lobby = nadia.page.locator('[data-game-lobby="START"]')
      await expect(lobby).toBeVisible(WAIT)
      await expect(lobby).toContainText(`${nadia.nickname} invited the room to play Ludo.`)
      await expect(lobby.locator('.game-seats__row')).toHaveCount(4)
      await expect(lobby.locator('.game-seats__row[data-state="accepted"]')).toHaveCount(1)
      await expect(lobby.locator('.game-seats__row[data-state="waiting"]')).toHaveCount(3)
      await expect(lobby.locator('.game-lobby__wait')).toContainText(
        'to accept. Starting needs every player to agree.',
      )
      for (const name of [nadia.nickname, rafi.nickname, tisha.nickname, arif.nickname]) {
        await expect(lobby.locator('.game-seats__row').filter({ hasText: name })).toHaveCount(1)
      }
      await expect(inviteOverlay(nadia.page)).toHaveCount(0)

      // ---- Each of the three invitees gets the overlay; nobody starts yet.
      for (const guest of [rafi, tisha, arif]) {
        const overlay = inviteOverlay(guest.page)
        await expect(overlay).toBeVisible(WAIT)
        await expect(overlay).toContainText(`${nadia.nickname} invited you to play Ludo.`)
        await expect(overlay.getByRole('button', { name: 'Accept invitation' })).toBeFocused(WAIT)
        await expect(stageOf(guest.page)).toHaveCount(0)
      }
      await rafi.page.getByRole('button', { name: 'Accept invitation' }).click()
      await expect(inviteOverlay(rafi.page)).toHaveCount(0, WAIT)
      await expect(lobby.locator('.game-seats__row[data-state="accepted"]')).toHaveCount(2)
      await expect(lobby.locator('.game-lobby__wait')).toContainText('to accept.')
      // Two of four in: still no board anywhere.
      for (const client of clients) await expect(stageOf(client.page)).toHaveCount(0)

      await tisha.page.getByRole('button', { name: 'Accept invitation' }).click()
      await expect(lobby.locator('.game-seats__row[data-state="accepted"]')).toHaveCount(3, WAIT)
      await expect(stageOf(nadia.page)).toHaveCount(0)

      // ---- The last accept flips the whole room into the active Ludo game.
      await arif.page.getByRole('button', { name: 'Accept invitation' }).click()
      for (const client of clients) {
        await expect(stageOf(client.page)).toHaveAttribute('data-game-stage', 'active', WAIT)
        await expect(stageOf(client.page)).toHaveAttribute('data-game-type', 'LUDO')
        await expect(stageOf(client.page).locator('.game-seats__row')).toHaveCount(4)
        await expect(inviteOverlay(client.page)).toHaveCount(0)
      }
      // ---- Exactly one of the four seats holds the turn. The server picks
      //      the starting seat; that player gets three move buttons, everyone
      //      else waits with none and sees "Waiting for <name>...".
      const hasMoves = async (client: { page: Page }): Promise<boolean> =>
        (await client.page.getByRole('group', { name: 'Your moves' }).count()) > 0
      const holders = async (pool: readonly { page: Page }[]): Promise<number> => {
        let count = 0
        for (const client of pool) if (await hasMoves(client)) count += 1
        return count
      }
      await expect.poll(() => holders(clients), WAIT).toBe(1)
      let current: (typeof clients)[number] | null = null
      for (const client of clients) if (await hasMoves(client)) current = client
      expect(current).not.toBeNull()
      if (!current) throw new Error('no seat holds the turn')
      for (const other of clients.filter((client) => client !== current)) {
        await expect(other.page.getByRole('group', { name: 'Your moves' })).toHaveCount(0)
        await expect(stageOf(other.page).locator('.game-panel__turn')).toHaveText(
          `Waiting for ${current.nickname}\u2026`,
        )
      }
      await expect(stageOf(current.page).locator('.game-panel__turn')).toHaveText('Your turn.')
      await expect(
        current.page.getByRole('group', { name: 'Your moves' }).getByRole('button'),
      ).toHaveText(['Roll dice'])

      // ---- Real Ludo (Phase 18): the holder rolls the server's crypto die.
      //      A six offers base-entry moves and keeps the turn for an extra
      //      roll; 1-5 with every token in base has no legal move and passes
      //      the turn clockwise. Play until a different seat holds the turn.
      const mover = current
      const moveButtons = (client: { page: Page }): Promise<string[]> =>
        client.page.getByRole('group', { name: 'Your moves' }).getByRole('button').allInnerTexts()
      for (let step = 0; step < 16; step += 1) {
        const labels = await moveButtons(mover)
        if (labels.length === 0) break
        const before = labels.join('|')
        const group = mover.page.getByRole('group', { name: 'Your moves' })
        if (labels.includes('Roll dice')) {
          await group.getByRole('button', { name: 'Roll dice' }).click()
        } else {
          // Every move button is labelled "Move (Token N)" for a legal token.
          expect(labels.every((label) => /^Move \(Token [1-4]\)$/.test(label))).toBe(true)
          await group.getByRole('button').first().click()
        }
        await expect.poll(async () => (await moveButtons(mover)).join('|'), WAIT).not.toBe(before)
      }
      const waiting = clients.filter((client) => client !== mover)
      await expect.poll(() => holders(waiting), WAIT).toBe(1)
      await expect(hasMoves(mover)).resolves.toBe(false)
      let next: (typeof clients)[number] | null = null
      for (const client of waiting) if (await hasMoves(client)) next = client
      expect(next).not.toBeNull()
      if (next) {
        await expect(stageOf(next.page).locator('.game-panel__turn')).toHaveText('Your turn.')
        await expect(
          next.page.getByRole('group', { name: 'Your moves' }).getByRole('button'),
        ).toHaveText(['Roll dice'])
        for (const other of clients.filter((client) => client !== next)) {
          await expect(other.page.getByRole('group', { name: 'Your moves' })).toHaveCount(0)
          await expect(stageOf(other.page).locator('.game-panel__turn')).toHaveText(
            `Waiting for ${next.nickname}\u2026`,
          )
        }
        expect(next).not.toBe(mover)
      }

      // ---- Chat stays usable beside the board while the game runs.
      const chatter = arif === current ? rafi : arif
      const reader = tisha === current || tisha === chatter ? nadia : tisha
      await sendMessage(chatter.page, 'Good luck everyone.')
      await expect(logOf(reader.page).locator('.room-live__msg')).toHaveCount(1, WAIT)
      await expect(logOf(reader.page).locator('.room-live__bubble')).toHaveText(
        'Good luck everyone.',
      )
      expect(errors).toEqual([])
    } finally {
      await closeAll(...clients.map((client) => client.context))
    }
  })

  test('Sound: silent before a gesture, unlocks on click, plays each message once, M mutes everything and a category mute persists', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const nadia = await newMember(browser, 'Nadia', 'FEMALE')
    const rafi = await newMember(browser, 'Rafi', 'MALE')
    await nadia.context.addInitScript(installAudioSpy)
    await rafi.context.addInitScript(installAudioSpy)
    const errors = [...trackPageErrors(nadia.page), ...trackPageErrors(rafi.page)]
    try {
      const [hrefN, hrefR] = await Promise.all([
        joinRoom(nadia.page, 'duo'),
        joinRoom(rafi.page, 'duo'),
      ])
      expect(hrefR).toBe(hrefN)
      // Both rooms are loaded by a full navigation: each document starts
      // locked, with no AudioContext created even though the queue clicks
      // happened in the previous document (match-found cue included).
      await openRoom(nadia.page, hrefN)
      await expect(composerOf(nadia.page)).toBeEnabled(WAIT)
      expect(await readAudioSpy(nadia.page)).toEqual({ contexts: 0, oscillators: 0, resumes: 0 })
      await openRoom(rafi.page, hrefN)
      await expect(composerOf(rafi.page)).toBeEnabled(WAIT)
      expect(await readAudioSpy(rafi.page)).toEqual({ contexts: 0, oscillators: 0, resumes: 0 })

      // ---- Message 1 arrives while locked: shown on screen, no audio at all.
      await sendMessage(nadia.page, 'Hello from the other room.')
      await expect(
        logOf(rafi.page)
          .locator('.room-live__bubble')
          .filter({ hasText: 'Hello from the other room.' }),
      ).toHaveCount(1, WAIT)
      await rafi.page.waitForTimeout(500)
      expect(await readAudioSpy(rafi.page)).toEqual({ contexts: 0, oscillators: 0, resumes: 0 })
      // Nadia's click on the composer was her gesture: her page is unlocked
      // and the message cue recipe (two notes) played for her own send path.
      expect((await readAudioSpy(nadia.page)).contexts).toBe(1)

      // ---- A real click is the gesture that unlocks: context created, resumed.
      await logOf(rafi.page).click()
      await expect.poll(async () => (await readAudioSpy(rafi.page)).contexts, WAIT).toBe(1)
      expect((await readAudioSpy(rafi.page)).resumes).toBeGreaterThanOrEqual(1)
      expect((await readAudioSpy(rafi.page)).oscillators).toBe(0)

      // ---- Message 2 plays the two-note message cue exactly once.
      await sendMessage(nadia.page, 'Just finished Haikyu, it was great.')
      await expect(
        logOf(rafi.page)
          .locator('.room-live__bubble')
          .filter({ hasText: 'Just finished Haikyu, it was great.' }),
      ).toHaveCount(1, WAIT)
      await expect.poll(async () => (await readAudioSpy(rafi.page)).oscillators, WAIT).toBe(2)
      await rafi.page.waitForTimeout(600)
      expect((await readAudioSpy(rafi.page)).oscillators).toBe(2)

      // ---- M (the keyboard shortcut) mutes everything: header agrees and
      //      the next message is silent.
      await rafi.page.keyboard.press('M')
      await expect(rafi.page.locator('.room-soundbtn')).toHaveAttribute('aria-pressed', 'false')
      await expect(rafi.page.locator('.room-soundbtn')).toContainText('Muted')
      expect((await readStoredSound(rafi.page))?.global).toBe(false)
      expect(await rafi.page.evaluate(() => window.localStorage.getItem('gc:room:sound'))).toBe(
        'off',
      )
      await sendMessage(nadia.page, 'The soundtrack is so good.')
      await expect(
        logOf(rafi.page)
          .locator('.room-live__bubble')
          .filter({ hasText: 'The soundtrack is so good.' }),
      ).toHaveCount(1, WAIT)
      await rafi.page.waitForTimeout(500)
      expect((await readAudioSpy(rafi.page)).oscillators).toBe(2)

      // ---- M again turns sound back on: the next message rings.
      await rafi.page.keyboard.press('M')
      await expect(rafi.page.locator('.room-soundbtn')).toHaveAttribute('aria-pressed', 'true')
      expect((await readStoredSound(rafi.page))?.global).toBe(true)
      await sendMessage(nadia.page, 'Lunch at the cafeteria was nice today.')
      await expect(
        logOf(rafi.page)
          .locator('.room-live__bubble')
          .filter({ hasText: 'Lunch at the cafeteria was nice today.' }),
      ).toHaveCount(1, WAIT)
      await expect.poll(async () => (await readAudioSpy(rafi.page)).oscillators, WAIT).toBe(4)

      // ---- Sound preferences: nine categories, all On; mute only "Messages".
      const trigger = rafi.page.getByRole('button', { name: 'More room options' })
      await trigger.click()
      const menu = rafi.page.getByRole('menu', { name: 'Room options' })
      await expect(menu).toBeVisible(WAIT)
      await menu.getByRole('menuitem', { name: 'Sound preferences' }).click()
      const sound = rafi.page.getByRole('dialog', { name: 'Sound preferences' })
      await expect(sound).toBeVisible(WAIT)
      const rows = sound.locator('.sound-cats__row')
      await expect(rows).toHaveCount(9)
      await expect(rows.locator('.sound-cat__state')).toHaveText(Array<string>(9).fill('On'))
      const messageRow = sound.locator('.sound-cats__row[data-sound-category="message"]')
      await messageRow.locator('.sound-cat').click()
      await expect(messageRow.locator('input')).not.toBeChecked()
      await expect(messageRow.locator('.sound-cat__state')).toHaveText('Muted')
      await expect(
        sound.locator('.sound-cats__row[data-sound-category="notification"] .sound-cat__state'),
      ).toHaveText('On')
      await expect(sound.getByRole('checkbox', { name: /Room sounds/ })).toBeChecked()
      expect((await readStoredSound(rafi.page))?.muted).toEqual(['message'])
      await rafi.page.keyboard.press('Escape')
      await expect(sound).toHaveCount(0)

      // ---- Message 5 is shown on screen but its category is muted now.
      await sendMessage(nadia.page, 'See you at the library after class.')
      await expect(
        logOf(rafi.page)
          .locator('.room-live__bubble')
          .filter({ hasText: 'See you at the library after class.' }),
      ).toHaveCount(1, WAIT)
      await rafi.page.waitForTimeout(500)
      const finalSpy = await readAudioSpy(rafi.page)
      expect(finalSpy.contexts).toBe(1)
      expect(finalSpy.oscillators).toBe(4)
      expect(finalSpy.resumes).toBeGreaterThanOrEqual(1)
      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, rafi.context)
    }
  })

  test('The public Games view lists the real catalogue for guests and members and starts nothing outside a room', async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const nadia = await newMember(browser, 'Nadia', 'FEMALE')
    const anonContext = await browser.newContext({ viewport: VIEWPORT })
    const anonPage = await anonContext.newPage()
    const errors = [...trackPageErrors(nadia.page), ...trackPageErrors(anonPage)]
    try {
      // ---- Anonymous visitor: public shell, catalogue from GET /api/games.
      await anonPage.goto('/games')
      const anonView = anonPage.locator('.games-view[data-games-view="true"]')
      await expect(anonView).toBeVisible(WAIT)
      await expect(anonView).toHaveAttribute('data-session-role', 'anonymous')
      const anonCards = anonView.locator('.games-card')
      await expect(anonCards).toHaveCount(2, WAIT)
      const ludo = anonView.locator('.games-card[data-game="ludo"]')
      const chess = anonView.locator('.games-card[data-game="chess"]')
      await expect(ludo.locator('h2')).toHaveText('Ludo')
      await expect(ludo).toContainText('2-4 players')
      await expect(ludo).toContainText('Starts in Duo or Squad rooms')
      await expect(ludo).toContainText('Race four tokens home.')
      await expect(chess.locator('h2')).toHaveText('Chess')
      await expect(chess).toContainText('2 players')
      await expect(chess).toContainText('Starts in Duo rooms only')
      // The E2E server registers the real adapters (Phase 18 Ludo, Phase 19
      // Chess), so both report ready here; the "Not open yet" state is covered
      // by unit tests.
      await expect(ludo).toHaveAttribute('data-ready', 'true')
      await expect(chess).toHaveAttribute('data-ready', 'true')
      await expect(ludo.locator('.tag')).toHaveText('Ready')
      // Nothing on this page starts a game: the calls to action lead to an
      // account or a guest session.
      await expect(anonView.getByRole('link', { name: 'Play as a guest' })).toHaveAttribute(
        'href',
        '/guest',
      )
      await expect(anonView.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
        'href',
        '/signup',
      )
      await expect(anonView.getByRole('button', { name: /Invite|Play|Start/ })).toHaveCount(0)
      await expect(anonView.locator('.games-view__steps li')).toHaveCount(3)

      // ---- Member: member shell with the Games rail item current.
      await nadia.page.goto('/games')
      const memberView = nadia.page.locator('.games-view[data-games-view="true"]')
      await expect(memberView).toBeVisible(WAIT)
      await expect(memberView).toHaveAttribute('data-session-role', 'member')
      await expect(memberView.locator('.games-card')).toHaveCount(2, WAIT)
      await expect(memberView.getByRole('link', { name: 'Find a room' })).toHaveAttribute(
        'href',
        '/rooms',
      )
      await expect(memberView.getByRole('link', { name: 'Invite a friend' })).toHaveAttribute(
        'href',
        '/messages',
      )
      await expect(
        nadia.page.locator('nav.rail').getByRole('link', { name: 'Games', exact: true }),
      ).toHaveAttribute('aria-current', 'page')
      // The catalogue answers the same for both shells.
      await expect(memberView.locator('.games-card[data-game="chess"]')).toContainText(
        'Starts in Duo rooms only',
      )
      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, anonContext)
    }
  })
})
