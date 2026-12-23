import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'

/**
 * Phase 18 end-to-end checks in the real production topology (see
 * playwright.config.ts): real gateway, real built Next.js app, real built API
 * with Socket.IO and real multiplayer Ludo for Duo and Squad (and, from Phase
 * 19, real Chess for Duo). The E2E API registers only the real adapters. Dice
 * are rolled by the server's cryptographic generator, so no test below depends on a chosen
 * die: they play whatever comes and assert the rules that hold for any roll.
 *
 * - Squad: four guests start a real Ludo game from the picker with unanimous
 *   consent; the turn holder opens /room/:id/ludo (screen 11) from the room
 *   stage, chats beside the board, rolls and moves there until the turn
 *   passes to another seat, and returns to the room with "Back to chat".
 * - Duo: two guests play the in-room board; every token rolls back to base at
 *   kick-off, the turn holder reloads (a real reconnect) and a pending roll is
 *   still waiting for them with the same legal moves; after the move the turn
 *   alternates to the other seat, which holds the only legal action.
 */

const BASE_URL = process.env.E2E_ORIGIN ?? `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 3100}`
const VIEWPORT = { width: 1440, height: 960 }
const WAIT = { timeout: 20_000 }

interface Guest {
  context: BrowserContext
  page: Page
  nickname: string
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

function movesGroup(page: Page): Locator {
  return page.getByRole('group', { name: 'Your moves' })
}

type TurnState = 'roll' | 'move' | 'waiting' | 'busy'

/** Reads the in-room stage of one client: Roll dice, token moves, waiting or busy. */
async function inRoomState(page: Page): Promise<TurnState> {
  const group = movesGroup(page)
  if ((await group.count()) === 0) return 'waiting'
  const buttons = group.getByRole('button')
  const count = await buttons.count()
  if (count === 0) return 'waiting'
  if (await buttons.first().isDisabled()) return 'busy'
  const roll = group.getByRole('button', { name: 'Roll dice' })
  return (await roll.count()) > 0 ? 'roll' : 'move'
}

/** Labels of the in-room move buttons (Move (Token N)), in DOM order. */
async function moveLabels(page: Page): Promise<string[]> {
  return movesGroup(page).getByRole('button').allInnerTexts()
}

/**
 * After clicking Roll dice the same seat is never back at "Roll dice": a six
 * (or any roll with a movable token) shows token moves, otherwise the turn
 * passes and the controls disappear. Poll until that settled state arrives.
 */
async function afterInRoomRoll(page: Page): Promise<'move' | 'waiting'> {
  await page.waitForTimeout(80)
  await expect
    .poll(async () => {
      const state = await inRoomState(page)
      return state === 'move' || state === 'waiting' ? state : 'in-flight'
    }, WAIT)
    .not.toBe('in-flight')
  const state = await inRoomState(page)
  return state === 'move' ? 'move' : 'waiting'
}

/**
 * After clicking a token move the mover either earns another roll (a six was
 * waiting) or the turn passes; a settled state is "roll" or "waiting".
 */
async function afterInRoomMove(page: Page): Promise<'roll' | 'waiting'> {
  await page.waitForTimeout(80)
  await expect
    .poll(async () => {
      const state = await inRoomState(page)
      return state === 'roll' || state === 'waiting' ? state : 'in-flight'
    }, WAIT)
    .not.toBe('in-flight')
  const state = await inRoomState(page)
  return state === 'roll' ? 'roll' : 'waiting'
}

async function holders(pool: readonly { page: Page }[]): Promise<number> {
  let count = 0
  for (const client of pool) if ((await movesGroup(client.page).count()) > 0) count += 1
  return count
}

// ---------------------------------------------------------------------------
// Board route helpers (screen 11, /room/:id/ludo)
// ---------------------------------------------------------------------------

type BoardState = 'roll' | 'move' | 'passed' | 'busy'

/** Reads the live board-route controls for the viewer's own seat. */
async function boardState(page: Page): Promise<BoardState> {
  const self = page.locator('[data-ludo-turn][data-self="true"]')
  if ((await self.count()) === 0) return 'passed'
  const roll = page.locator('[data-ludo-roll]')
  if ((await roll.count()) > 0) return (await roll.isEnabled()) ? 'roll' : 'busy'
  const moves = page.locator('[data-ludo-move]')
  if ((await moves.count()) > 0) return (await moves.first().isEnabled()) ? 'move' : 'busy'
  return 'passed'
}

/**
 * Plays the viewer's whole turn on the live board (rolls, and moves whenever a
 * roll offers a token) until the turn passes to another seat. Random dice may
 * grant extra rolls on a six or capture, so the loop simply follows whatever
 * controls the board offers.
 */
async function takeBoardTurn(page: Page): Promise<void> {
  for (let step = 0; step < 24; step += 1) {
    const state = await boardState(page)
    if (state === 'passed') return
    if (state === 'busy') {
      await page.waitForTimeout(120)
      continue
    }
    if (state === 'roll') {
      await page.locator('[data-ludo-roll]').click()
    } else {
      await page.locator('[data-ludo-move]').first().click()
    }
    await page.waitForTimeout(80)
    await expect
      .poll(async () => {
        const now = await boardState(page)
        // In-flight: the control we just clicked is disabled, or the old
        // control is still showing before the server's answer arrives.
        if (now === 'busy' || now === state) return 'in-flight'
        return now
      }, WAIT)
      .not.toBe('in-flight')
  }
  throw new Error('the live board turn never passed to another seat')
}

test.describe('Phase 18 real multiplayer Ludo', () => {
  test('Squad: four seats play real Ludo, the holder opens the live board at screen 11, chats beside it, plays a turn and returns to the room', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const clients = await Promise.all([
      newGuest(browser, 'Nadia'),
      newGuest(browser, 'Rafi'),
      newGuest(browser, 'Tisha'),
      newGuest(browser, 'Arif'),
    ])
    const errors = clients.flatMap((client) => trackPageErrors(client.page))
    try {
      const hrefs = await Promise.all(clients.map((client) => joinRoom(client.page, 'squad')))
      const href = hrefs[0] ?? ''
      expect(href).toMatch(/^\/room\/[^/]+$/)
      for (const other of hrefs) expect(other).toBe(href)
      await Promise.all(clients.map((client) => openRoom(client.page, href)))

      // ---- Invite from the picker; every seat has to accept before the real
      //      Ludo game starts.
      const inviter = clients[0]!
      await inviter.page.getByRole('button', { name: 'Open the game picker' }).click()
      const picker = inviter.page.getByRole('dialog', { name: 'Games in this room' })
      await expect(picker).toBeVisible(WAIT)
      const ludoRow = picker.locator('.room-games__row[data-game="ludo"]')
      await expect(ludoRow).toHaveAttribute('data-allowed', 'true')
      await ludoRow.getByRole('button', { name: 'Invite the room to Ludo' }).click()
      const lobby = inviter.page.locator('[data-game-lobby="START"]')
      await expect(lobby).toBeVisible(WAIT)
      await expect(lobby.locator('.game-seats__row')).toHaveCount(4)

      for (const guest of clients.slice(1)) {
        const overlay = inviteOverlay(guest.page)
        await expect(overlay).toBeVisible(WAIT)
        await expect(overlay).toContainText(`${inviter.nickname} invited you to play Ludo.`)
        await guest.page.getByRole('button', { name: 'Accept invitation' }).click()
        await expect(inviteOverlay(guest.page)).toHaveCount(0, WAIT)
      }
      for (const client of clients) {
        await expect(stageOf(client.page)).toHaveAttribute('data-game-stage', 'active', WAIT)
        await expect(stageOf(client.page)).toHaveAttribute('data-game-type', 'LUDO')
        await expect(stageOf(client.page).locator('.game-seats__row')).toHaveCount(4)
      }

      // ---- Exactly one seat holds the turn with the real dice.
      await expect.poll(() => holders(clients), WAIT).toBe(1)
      let holder: Guest | null = null
      for (const client of clients) {
        if ((await movesGroup(client.page).count()) > 0) holder = client
      }
      expect(holder).not.toBeNull()
      if (!holder) throw new Error('no seat holds the Ludo turn')
      const others = clients.filter((client) => client !== holder)
      for (const other of others) {
        await expect(movesGroup(other.page)).toHaveCount(0)
        await expect(stageOf(other.page).locator('.game-panel__turn')).toHaveText(
          `Waiting for ${holder.nickname}\u2026`,
        )
      }
      await expect(stageOf(holder.page).locator('.game-panel__turn')).toHaveText('Your turn.')
      await expect(movesGroup(holder.page).getByRole('button')).toHaveText(['Roll dice'])
      // The in-room board is the approved DOM Ludo board with four seats/colours.
      const roomBoard = stageOf(holder.page).locator('.game-board[data-game-board="LUDO"]')
      await expect(roomBoard.locator('.ludo-board[data-seats="4"]')).toHaveCount(1)
      await expect(roomBoard.locator('.ludo-base[data-active="true"]')).toHaveCount(4)
      await expect(roomBoard.locator('.ludo-token')).toHaveCount(16)
      // Every seat gets the link to the dedicated board screen; it points at /ludo.
      for (const client of clients) {
        const link = stageOf(client.page).locator('[data-ludo-open-board]')
        await expect(link).toHaveAttribute('href', `${href}/ludo`)
      }

      // ---- The holder opens the live board screen 11.
      await stageOf(holder.page).locator('[data-ludo-open-board]').click()
      await expect(holder.page).toHaveURL(
        new RegExp(`${href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/ludo$`),
        WAIT,
      )
      const live = holder.page.locator('.ludo-fixture[data-ludo-live="true"]')
      await expect(live).toBeVisible({ timeout: 25_000 })
      await expect(live).toHaveAttribute('data-ludo-state', 'active', WAIT)
      await expect(live).toHaveAttribute('data-ludo-phase', 'active', WAIT)
      await expect
        .poll(async () => live.getAttribute('data-ludo-engine'), WAIT)
        .toMatch(/^(on|unavailable)$/)
      // Screen 11 structure: approved 15x15 board, four seat labels, turn strip,
      // roll action, sound toggle, chat column next to the board, Back to chat.
      const board = holder.page.locator('.ludo-board[data-ludo-board="true"]')
      await expect(board).toHaveAttribute('data-seats', '4')
      await expect(board.locator('.ludo-cell[data-cell]')).toHaveCount(225)
      await expect(board.locator('.ludo-cell[data-star]')).toHaveCount(4)
      await expect(board.locator('.ludo-base[data-active="true"]')).toHaveCount(4)
      await expect(board.locator('.ludo-token')).toHaveCount(16)
      const seatLabels = holder.page.locator('.ludo-seats .ludo-seat')
      await expect(seatLabels).toHaveCount(4)
      for (const client of clients) {
        // The viewer's own seat reads "You"; the other three show their nicknames.
        const expected = client === holder ? 'You' : client.nickname
        await expect(seatLabels.filter({ hasText: expected })).toHaveCount(1)
      }
      await expect(holder.page.locator('.ludo-seats .ludo-seat[data-turn="true"]')).toHaveCount(1)
      await expect(holder.page.locator('.ludo-seat[data-turn="true"]')).toContainText('You')
      const turnStrip = holder.page.locator('.ludo-turn[data-ludo-turn]')
      await expect(turnStrip).toHaveAttribute('data-self', 'true')
      await expect(turnStrip).toContainText('Your turn')
      await expect(holder.page.locator('[data-ludo-roll]')).toBeEnabled(WAIT)
      await expect(holder.page.locator('.ludo-soundbtn')).toBeVisible()
      await expect(holder.page.locator('.ludo-chat[data-ludo-chat]')).toBeVisible()
      await expect(holder.page.locator('.ludo-side__titles h2')).toHaveText('Ludo')
      // The chat column sits to the right of the board, both inside the frame.
      const boardBox = await board.boundingBox()
      const chatBox = await holder.page.locator('.ludo-chat[data-ludo-chat]').boundingBox()
      expect(boardBox).not.toBeNull()
      expect(chatBox).not.toBeNull()
      if (boardBox && chatBox) {
        expect(chatBox.x).toBeGreaterThan(boardBox.x + boardBox.width - 1)
      }

      // ---- Chat from the board screen reaches a room page in real time.
      const reader = others[0]!
      const composer = holder.page.locator('.ludo-composer input')
      await expect(composer).toBeEnabled(WAIT)
      await composer.fill('Good luck from the board.')
      await composer.press('Enter')
      const readerBubble = reader.page
        .getByRole('log', { name: 'Room messages' })
        .locator('.room-live__bubble')
      await expect(readerBubble).toHaveText('Good luck from the board.', WAIT)
      await expect(holder.page.locator('.ludo-chat__log')).toContainText(
        'Good luck from the board.',
      )

      // ---- Play one complete turn on the live board with the real crypto die.
      await expect.poll(() => boardState(holder.page), WAIT).toBe('roll')
      await takeBoardTurn(holder.page)
      // The turn passed to another seat: the board now waits, and exactly one
      // of the other three room pages holds the only legal moves.
      await expect(turnStrip).not.toHaveAttribute('data-self', 'true')
      await expect(holder.page.locator('[data-ludo-roll]')).toHaveCount(0)
      await expect
        .poll(async () => (await turnStrip.innerText()).includes('Waiting for'), WAIT)
        .toBe(true)
      await expect.poll(() => holders(others), WAIT).toBe(1)
      let next: Guest | null = null
      for (const client of others) if ((await movesGroup(client.page).count()) > 0) next = client
      expect(next).not.toBeNull()
      if (next) {
        await expect(stageOf(next.page).locator('.game-panel__turn')).toHaveText('Your turn.')
        await expect(movesGroup(next.page).getByRole('button')).toHaveText(['Roll dice'])
        await expect(turnStrip).toContainText(`Waiting for ${next.nickname}`)
        // The two remaining room pages wait for the new holder; the old holder
        // is on the board screen (checked above through the turn strip).
        for (const other of clients.filter((client) => client !== next && client !== holder)) {
          await expect(stageOf(other.page).locator('.game-panel__turn')).toHaveText(
            `Waiting for ${next.nickname}\u2026`,
          )
        }
        // The old holder is on the board screen and no longer holds a turn.
        expect(next).not.toBe(holder)
      }

      // ---- Back to chat returns the holder to the room, where the game is
      //      still active and the new holder is the one to act.
      await holder.page.getByRole('link', { name: 'Back to chat' }).click()
      await expect(holder.page).toHaveURL(
        new RegExp(`${href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
        WAIT,
      )
      await openRoom(holder.page, href)
      await expect(stageOf(holder.page)).toHaveAttribute('data-game-stage', 'active', WAIT)
      await expect(stageOf(holder.page)).toHaveAttribute('data-game-type', 'LUDO')
      await expect(movesGroup(holder.page)).toHaveCount(0, WAIT)
      await expect.poll(() => holders(clients), WAIT).toBe(1)
      await expect(stageOf(holder.page).locator('.game-panel__turn')).toHaveText(
        `Waiting for ${next?.nickname ?? ''}\u2026`,
      )
      expect(errors).toEqual([])
    } finally {
      await closeAll(...clients.map((client) => client.context))
    }
  })

  test('Duo: two seats play the real board, a reload keeps the pending roll and its moves, and the turn alternates', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const nadia = await newGuest(browser, 'Nadia')
    const rafi = await newGuest(browser, 'Rafi')
    const clients = [nadia, rafi]
    const errors = clients.flatMap((client) => trackPageErrors(client.page))
    try {
      const [hrefA, hrefB] = await Promise.all(
        clients.map((client) => joinRoom(client.page, 'duo')),
      )
      expect(hrefA).toMatch(/^\/room\/[^/]+$/)
      expect(hrefB).toBe(hrefA)
      const href = hrefA ?? ''
      await Promise.all(clients.map((client) => openRoom(client.page, href)))

      // ---- Unanimous consent starts real Ludo in the Duo room.
      await nadia.page.getByRole('button', { name: 'Open the game picker' }).click()
      const picker = nadia.page.getByRole('dialog', { name: 'Games in this room' })
      await expect(picker).toBeVisible(WAIT)
      await picker
        .locator('.room-games__row[data-game="ludo"]')
        .getByRole('button', { name: 'Invite the room to Ludo' })
        .click()
      const overlay = inviteOverlay(rafi.page)
      await expect(overlay).toBeVisible(WAIT)
      await rafi.page.getByRole('button', { name: 'Accept invitation' }).click()
      await expect(inviteOverlay(rafi.page)).toHaveCount(0, WAIT)
      for (const client of clients) {
        await expect(stageOf(client.page)).toHaveAttribute('data-game-stage', 'active', WAIT)
        await expect(stageOf(client.page)).toHaveAttribute('data-game-type', 'LUDO')
        await expect(stageOf(client.page).locator('.game-seats__row')).toHaveCount(2)
      }

      // ---- The Duo board reuses the approved board with two active seats.
      await expect.poll(() => holders(clients), WAIT).toBe(1)
      const firstHolder = async (): Promise<Guest> => {
        for (const client of clients) {
          if ((await movesGroup(client.page).count()) > 0) return client
        }
        throw new Error('no Duo seat holds the turn')
      }
      let holder = await firstHolder()
      let other = clients.find((client) => client !== holder)!
      const firstBoard = stageOf(holder.page).locator('.game-board[data-game-board="LUDO"]')
      await expect(firstBoard.locator('.ludo-board[data-seats="2"]')).toHaveCount(1)
      await expect(firstBoard.locator('.ludo-base[data-active="true"]')).toHaveCount(2)
      await expect(firstBoard.locator('.ludo-base--idle')).toHaveCount(2)
      await expect(firstBoard.locator('.ludo-token')).toHaveCount(8)
      await expect(movesGroup(holder.page).getByRole('button')).toHaveText(['Roll dice'])
      await expect(stageOf(holder.page).locator('.game-panel__turn')).toHaveText('Your turn.')
      await expect(stageOf(other.page).locator('.game-panel__turn')).toHaveText(
        `Waiting for ${holder.nickname}\u2026`,
      )
      // The waiting seat sees the same two-seat board, read-only: no buttons.
      const waitingBoard = stageOf(other.page).locator('.game-board[data-game-board="LUDO"]')
      await expect(waitingBoard.locator('.ludo-board[data-seats="2"]')).toHaveCount(1)
      await expect(waitingBoard.locator('.ludo-base[data-active="true"]')).toHaveCount(2)
      await expect(waitingBoard.locator('button')).toHaveCount(0)

      // ---- Play real turns until a roll leaves a pending move (a six, or any
      //      roll that can move a token) with the turn still held.
      let pendingHolder: Guest | null = null
      let pendingOther: Guest | null = null
      for (let step = 0; step < 60 && !pendingHolder; step += 1) {
        const state = await inRoomState(holder.page)
        if (state === 'waiting') {
          await expect.poll(() => holders(clients), WAIT).toBe(1)
          holder = await firstHolder()
          other = clients.find((client) => client !== holder)!
          continue
        }
        if (state === 'busy') {
          await holder.page.waitForTimeout(100)
          continue
        }
        if (state === 'move') {
          // Already pending (should only happen on the first pass).
          pendingHolder = holder
          pendingOther = other
          break
        }
        await movesGroup(holder.page).getByRole('button', { name: 'Roll dice' }).click()
        const after = await afterInRoomRoll(holder.page)
        if (after === 'move') {
          pendingHolder = holder
          pendingOther = other
          break
        }
        // No legal move with this roll: the turn passed to the other seat.
        await expect.poll(() => holders(clients), WAIT).toBe(1)
        const nextHolder = await firstHolder()
        expect(nextHolder).not.toBe(holder)
        holder = nextHolder
        other = clients.find((client) => client !== holder)!
      }
      expect(pendingHolder, 'a pending roll eventually arrives').not.toBeNull()
      if (!pendingHolder || !pendingOther) throw new Error('no pending roll was reached')
      const actor = pendingHolder
      const waiter = pendingOther

      // The pending roll: token move buttons for the actor, nothing for the waiter.
      const pendingMoves = await moveLabels(actor.page)
      expect(pendingMoves.length).toBeGreaterThan(0)
      for (const label of pendingMoves) expect(label).toMatch(/^Move \(Token [1-4]\)$/)
      await expect(movesGroup(waiter.page)).toHaveCount(0)
      const turnBeforeReload = await stageOf(actor.page).locator('.game-panel__turn').innerText()
      expect(turnBeforeReload).toBe('Your turn.')
      await expect(stageOf(waiter.page).locator('.game-panel__turn')).toHaveText(
        `Waiting for ${actor.nickname}\u2026`,
      )
      const tokensBefore = await stageOf(actor.page).locator('.game-board .ludo-token').count()

      // ---- Real reconnect: the actor's whole tab reloads. The server still has
      //      the pending roll, so the same moves wait for them and the waiter
      //      still waits for the same seat.
      await actor.page.reload()
      await openRoom(actor.page, href)
      await expect(stageOf(actor.page)).toHaveAttribute('data-game-stage', 'active', WAIT)
      await expect(stageOf(actor.page)).toHaveAttribute('data-game-type', 'LUDO')
      await expect
        .poll(async () => {
          const state = await inRoomState(actor.page)
          return state === 'move' ? 'move' : 'in-flight'
        }, WAIT)
        .toBe('move')
      expect(await moveLabels(actor.page)).toEqual(pendingMoves)
      await expect(stageOf(actor.page).locator('.game-panel__turn')).toHaveText('Your turn.')
      await expect(movesGroup(actor.page).getByRole('button', { name: 'Roll dice' })).toHaveCount(0)
      expect(await stageOf(actor.page).locator('.game-board .ludo-token').count()).toBe(
        tokensBefore,
      )
      await expect(movesGroup(waiter.page)).toHaveCount(0)
      await expect(stageOf(waiter.page).locator('.game-panel__turn')).toHaveText(
        `Waiting for ${actor.nickname}\u2026`,
      )
      await expect.poll(() => holders(clients), WAIT).toBe(1)

      // ---- The preserved roll is playable: move the first legal token; a six
      //      earns another roll for the same seat, otherwise the turn passes.
      await movesGroup(actor.page).getByRole('button').first().click()
      const afterMove = await afterInRoomMove(actor.page)
      if (afterMove === 'roll') {
        await expect(movesGroup(actor.page).getByRole('button')).toHaveText(['Roll dice'])
        // Play on until the turn hands over to the other seat.
        let moved = false
        for (let step = 0; step < 30 && !moved; step += 1) {
          const state = await inRoomState(actor.page)
          if (state === 'waiting') {
            moved = true
            break
          }
          if (state === 'busy') {
            await actor.page.waitForTimeout(100)
            continue
          }
          if (state === 'roll') {
            await movesGroup(actor.page).getByRole('button', { name: 'Roll dice' }).click()
            const after = await afterInRoomRoll(actor.page)
            if (after === 'waiting') moved = true
          } else {
            await movesGroup(actor.page).getByRole('button').first().click()
            const after = await afterInRoomMove(actor.page)
            if (after === 'waiting') moved = true
          }
        }
        expect(moved, 'the turn eventually passes to the other seat').toBe(true)
      }
      // ---- The turn alternated: the other seat alone holds Roll dice.
      await expect.poll(() => holders(clients), WAIT).toBe(1)
      const newHolder = await firstHolder()
      expect(newHolder).toBe(waiter)
      await expect(movesGroup(waiter.page).getByRole('button')).toHaveText(['Roll dice'])
      await expect(stageOf(waiter.page).locator('.game-panel__turn')).toHaveText('Your turn.')
      await expect(movesGroup(actor.page)).toHaveCount(0)
      await expect(stageOf(actor.page).locator('.game-panel__turn')).toHaveText(
        `Waiting for ${waiter.nickname}\u2026`,
      )
      await expect(
        actor.page.locator('[data-game-board="LUDO"] .ludo-board[data-seats="2"]'),
      ).toHaveCount(1)
      expect(errors).toEqual([])
    } finally {
      await closeAll(nadia.context, rafi.context)
    }
  })
})
