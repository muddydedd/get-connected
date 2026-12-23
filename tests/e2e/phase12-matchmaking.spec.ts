import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'

/**
 * Phase 12 end-to-end checks in the real production topology (see
 * playwright.config.ts): the real gateway, the real built Next.js app and the
 * real built API with its Socket.IO server and in-process matchmaking worker
 * (MATCH_TICK_MS = 150 ms). No network fakes: every queue entry, match and
 * cancellation here is made by the real server.
 *
 * One-time guests are used as the real principals so this browser spec leaves
 * no rows in the database (guests live only in the live state). The member
 * path, rooms, blocks, revocation and analytics deltas are covered against a
 * throw-away database in tests/integration/matchmaking.test.ts and the
 * deterministic fairness/race matrix in apps/api/src/matchmaking/*.test.ts.
 *
 * Covered here (browser-level acceptance):
 *   - the chooser (07) has exactly two selectable rows, Duo (2 people: Chat,
 *     Chess and Ludo) then Squad (4 people: Chat and Ludo), with the approved
 *     decorative avatar groups and no claim that anyone is waiting;
 *   - an anonymous visit to /rooms or /matchmaking goes to /guest, and the
 *     guest form's "Choose a room" lands on the real chooser;
 *   - picking Duo opens the real search: frozen-style ring + motif, status
 *     line "Duo room · mm:ss" with a ticking real clock, Cancel immediately
 *     dismisses and returns to the chooser;
 *   - two real guests are matched into one room, both see "You're in a room."
 *     with two real member chips and the same room link;
 *   - one guest alone waits honestly (no fake participant), the other tab of
 *     the same guest sees the shared search, and cancelling there closes the
 *     search in the first tab too.
 */

const BASE_URL = process.env.E2E_ORIGIN ?? `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 3100}`
const VIEWPORT = { width: 1440, height: 960 }
const WAIT = { timeout: 20_000 }

function trackPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

/**
 * Creates a real one-time guest through the API on the gateway origin so the
 * context carries the real HttpOnly guest cookie. Three guests are created in
 * this file, well under the per-IP guest-create window limit.
 */
async function newGuest(
  browser: Browser,
  nickname: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: VIEWPORT })
  const created = await context.request.post(`${BASE_URL}/api/auth/guest`, {
    headers: { origin: BASE_URL, 'x-gc-client': 'web' },
    data: { nickname },
  })
  expect(created.status(), await created.text()).toBe(200)
  const page = await context.newPage()
  return { context, page }
}

/** Room link href while matched (unique per room, shared by both members). */
async function roomHref(page: Page): Promise<string> {
  const open = page.getByRole('link', { name: 'Open room' })
  await expect(open).toBeVisible(WAIT)
  return (await open.getAttribute('href')) ?? ''
}

test.describe('Phase 12 - room selection and real matchmaking', () => {
  test.use({ viewport: VIEWPORT })

  test('anonymous visitors go to /guest; a new guest chooses a room, searches with a real ticking clock and cancels immediately', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: VIEWPORT })
    const page = await context.newPage()
    const pageErrors = trackPageErrors(page)

    // Anonymous: both matchmaking routes hand the visitor to the guest entry.
    await page.goto('/rooms')
    await expect(page).toHaveURL(/\/guest$/, WAIT)
    await page.goto('/matchmaking')
    await expect(page).toHaveURL(/\/guest$/, WAIT)

    // Guest form -> real chooser (Phase 12 opened /rooms).
    await page.getByLabel('Guest nickname').fill('ChaiSeeker')
    await page.getByRole('button', { name: 'Choose a room' }).click()
    await expect(page).toHaveURL(/\/rooms$/, WAIT)

    // Reference 07: one heading, two clean selectable rows, Duo then Squad.
    await expect(page.getByRole('heading', { name: 'Choose a room.' })).toBeVisible(WAIT)
    await expect(page.locator('.rooms-resume')).toHaveCount(0)
    const rows = page.locator('.rooms-list .rooms-row')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toHaveAttribute('data-room-type', 'duo')
    await expect(rows.nth(1)).toHaveAttribute('data-room-type', 'squad')
    await expect(rows.nth(0).locator('.rooms-row__title')).toHaveText('Duo')
    await expect(rows.nth(0).locator('small')).toHaveText('2 people · Chat, Chess and Ludo')
    await expect(rows.nth(1).locator('.rooms-row__title')).toHaveText('Squad')
    await expect(rows.nth(1).locator('small')).toHaveText('4 people · Chat and Ludo')

    // Decorative avatar groups show the group size: 2 for Duo, 4 for Squad,
    // every one in its circular ring; the page never claims anyone is waiting.
    await expect(rows.nth(0).locator('.rooms-row__avatars .av')).toHaveCount(2)
    await expect(rows.nth(1).locator('.rooms-row__avatars .av')).toHaveCount(4)
    // (The Avatar `ring` prop is a 3px box-coloured ring rendered inline.)
    await expect(rows.nth(1).locator('.rooms-row__avatars .av[style*="box-shadow"]')).toHaveCount(4)
    expect(await page.locator('.rooms-stack').innerText()).not.toMatch(/waiting|online now/i)

    // Pick Duo: the real queue:join acknowledgement opens the search screen.
    await rows.nth(0).click()
    await expect(page).toHaveURL(/\/matchmaking$/, WAIT)
    await expect(page.getByRole('heading', { name: 'Finding a match.' })).toBeVisible(WAIT)
    const plate = page.locator('.mm-plate[data-mm-state="queued"]')
    await expect(plate).toBeVisible(WAIT)
    // Ring, static motif inside the plate, and the live-only connection wave
    // kept inside the ring (never a second illustration).
    await expect(plate.locator('.mm-ring')).toHaveCount(1)
    await expect(plate.locator('.mm-ring .mm-ring__wave')).toHaveCount(1)
    await expect(plate.locator('.mm-ring__art')).toHaveCount(1)
    await expect(page.locator('.mm-ring__art')).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible()

    // Elapsed time comes from the server ticket and really advances.
    const status = page.locator('.mm-status')
    const firstStatus = (await status.innerText()).replace(/\s+/g, ' ').trim()
    expect(firstStatus).toMatch(/^Duo room [·\u00b7] 00:\d\d$/)
    await expect
      .poll(async () => (await status.innerText()).replace(/\s+/g, ' ').trim(), WAIT)
      .not.toBe(firstStatus)

    // Nobody else is queued: the screen keeps searching honestly (no fake room).
    await expect(page.getByRole('heading', { name: 'Finding a match.' })).toBeVisible()
    await expect(page.locator('.mm-members')).toHaveCount(0)

    // Cancel is immediate and lands back on the chooser with no resume notice.
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page).toHaveURL(/\/rooms$/, WAIT)
    await expect(page.getByRole('heading', { name: 'Choose a room.' })).toBeVisible(WAIT)
    await expect(page.locator('.rooms-resume')).toHaveCount(0)

    // The server has no stale entry: reopening the search screen is honestly idle.
    await page.goto('/matchmaking')
    await expect(page.getByRole('heading', { name: 'No search running.' })).toBeVisible(WAIT)
    await expect(page.getByRole('link', { name: 'Choose a room' })).toHaveAttribute(
      'href',
      '/rooms',
    )
    await expect(page.locator('.mm-plate[data-mm-state="idle"]')).toBeVisible()
    await expect(page.locator('.mm-ring__wave')).toHaveCount(0)
    expect(pageErrors).toEqual([])
    await context.close()
  })

  test('two real guests who pick Duo are matched into the same room and both see the two real participants', async ({
    browser,
  }) => {
    const first = await newGuest(browser, 'KaloChai')
    const second = await newGuest(browser, 'DoodhChai')
    const errors = [...trackPageErrors(first.page), ...trackPageErrors(second.page)]
    try {
      await first.page.goto('/rooms')
      await second.page.goto('/rooms')
      await expect(first.page.getByRole('heading', { name: 'Choose a room.' })).toBeVisible(WAIT)
      await expect(second.page.getByRole('heading', { name: 'Choose a room.' })).toBeVisible(WAIT)

      // Both pick the first row (Duo). Whichever arrives second triggers the
      // real match on the worker tick; whoever arrives first waits honestly.
      await first.page.locator('.rooms-row[data-room-type="duo"]').click()
      await second.page.locator('.rooms-row[data-room-type="duo"]').click()
      await expect(first.page).toHaveURL(/\/matchmaking$/, WAIT)
      await expect(second.page).toHaveURL(/\/matchmaking$/, WAIT)

      // Both end up in the room: heading, no searching wave, two real chips.
      for (const page of [first.page, second.page]) {
        await expect(page.getByRole('heading', { name: "You're in a room." })).toBeVisible(WAIT)
        await expect(page.locator('.mm-plate[data-mm-state="in_room"]')).toBeVisible()
        await expect(page.locator('.mm-ring__wave')).toHaveCount(0)
        await expect(page.locator('.mm-status')).toHaveText('Duo room')
        const chips = page.locator('.mm-members .mm-member')
        await expect(chips).toHaveCount(2)
        // Each guest chip shows its initial plus the real nickname from the
        // server room view (the initial is a decorative first span).
        const names = (await chips.locator('span:last-child').allInnerTexts())
          .map((text) => text.trim())
          .sort()
        expect(names).toEqual(['DoodhChai', 'KaloChai'])
        await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
      }

      // Both hold the same room link: one room, two distinct participants.
      const hrefA = await roomHref(first.page)
      const hrefB = await roomHref(second.page)
      expect(hrefA).toMatch(/^\/room\/[^/]+$/)
      expect(hrefA).toBe(hrefB)

      // A reload recovers the committed room from the server snapshot.
      await first.page.reload()
      await expect(first.page.getByRole('heading', { name: "You're in a room." })).toBeVisible(WAIT)
      await expect(first.page.locator('.mm-members .mm-member')).toHaveCount(2)
      expect(await roomHref(first.page)).toBe(hrefA)
      expect(errors).toEqual([])
    } finally {
      await first.context.close()
      await second.context.close()
    }
  })

  test('one guest waits honestly, a second tab shows the same search and cancelling there closes it in the first tab', async ({
    browser,
  }) => {
    const guest = await newGuest(browser, 'ChaTab')
    const errors = trackPageErrors(guest.page)
    try {
      // Idle first: no invented search.
      await guest.page.goto('/matchmaking')
      await expect(guest.page.getByRole('heading', { name: 'No search running.' })).toBeVisible(
        WAIT,
      )

      // Start a real Squad search from the chooser. The row only starts the
      // search once the realtime socket is connected, so retry like a person would.
      const squadRow = guest.page.locator('.rooms-row[data-room-type="squad"]')
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await guest.page.goto('/rooms')
        await expect(squadRow).toBeVisible(WAIT)
        await expect(squadRow).toBeEnabled(WAIT)
        await squadRow.click()
        try {
          await expect(guest.page).toHaveURL(/\/matchmaking$/, { timeout: 4000 })
          break
        } catch {
          await guest.page.waitForTimeout(350)
        }
      }
      await expect(guest.page).toHaveURL(/\/matchmaking$/, WAIT)
      await expect(guest.page.getByRole('heading', { name: 'Finding a match.' })).toBeVisible(WAIT)
      const status = guest.page.locator('.mm-status')
      expect((await status.innerText()).replace(/\s+/g, ' ').trim()).toMatch(
        /^Squad room [·\u00b7] 00:\d\d$/,
      )

      // Alone in the queue for a while: still searching, nobody invented.
      await guest.page.waitForTimeout(1300)
      await expect(guest.page.getByRole('heading', { name: 'Finding a match.' })).toBeVisible()
      await expect(guest.page.locator('.mm-members')).toHaveCount(0)

      // Second tab of the same guest: the chooser reports the shared search...
      const tab2 = await guest.context.newPage()
      const errors2 = trackPageErrors(tab2)
      await tab2.goto('/rooms')
      const resume = tab2.locator('.rooms-resume')
      await expect(resume).toBeVisible(WAIT)
      await expect(resume).toContainText('You\u2019re already searching for a Squad room.')
      const back = resume.getByRole('link', { name: 'Back to your search' })
      await expect(back).toHaveAttribute('href', '/matchmaking')
      await back.click()
      await expect(tab2).toHaveURL(/\/matchmaking$/, WAIT)
      await expect(tab2.getByRole('heading', { name: 'Finding a match.' })).toBeVisible(WAIT)
      expect((await tab2.locator('.mm-status').innerText()).replace(/\s+/g, ' ').trim()).toMatch(
        /^Squad room [·\u00b7] 00:\d\d$/,
      )

      // ...and leaving the queue from tab 2 closes the search for tab 1 too
      // (the search screen re-reads the server snapshot every few seconds).
      await tab2.getByRole('button', { name: 'Cancel' }).click()
      await expect(tab2).toHaveURL(/\/rooms$/, WAIT)
      await expect(tab2.locator('.rooms-resume')).toHaveCount(0)
      await expect(guest.page.getByRole('heading', { name: 'No search running.' })).toBeVisible(
        WAIT,
      )
      await expect(guest.page.getByRole('link', { name: 'Choose a room' })).toHaveAttribute(
        'href',
        '/rooms',
      )

      // And the chooser has no resume notice either: one entry, cleanly gone.
      await guest.page.goto('/rooms')
      await expect(guest.page.getByRole('heading', { name: 'Choose a room.' })).toBeVisible(WAIT)
      await expect(guest.page.locator('.rooms-resume')).toHaveCount(0)
      expect([...errors, ...errors2]).toEqual([])
    } finally {
      await guest.context.close()
    }
  })
})
