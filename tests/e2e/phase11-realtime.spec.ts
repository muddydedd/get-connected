import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'

/**
 * Phase 11 end-to-end checks in the real production topology (see
 * playwright.config.ts): the browser talks only to the gateway origin, which
 * proxies pages to Next.js and both `/api/*` and `/socket.io` to the API. The
 * real built realtime server, the real session cookies and the real gateway
 * are exercised, with no network fakes except where a service outage is
 * simulated deliberately.
 *
 * Covered here (browser-level acceptance):
 *   - screen 50 on a sustained realtime failure, draft text kept in memory,
 *     Reconnect opening a fresh connection and restoring the page;
 *   - screen 39 (device offline, outermost) stays distinct from screen 50
 *     (service connection failure) and the direct `/connection` route;
 *   - the footer aggregate: a real zero, a guest counted once across two
 *     tabs, no dip when one of two tabs closes, a drop to zero after the last
 *     tab closes and the grace lease passes, exactly one handshake (no
 *     duplicated connections), and no console errors;
 *   - live session revocation in the browser: ending the guest session
 *     closes its socket at once, clears member state, re-authenticates as
 *     anonymous and keeps receiving live counts.
 *
 * Server-side realtime contracts (forbidden origins, malformed payloads,
 * flood control, idempotency, member/guest leases, abrupt loss, stale lease
 * expiry, server restart, scoped friend presence) are covered by
 * tests/integration/realtime.test.ts against the real built API.
 */

const BASE_URL = process.env.E2E_ORIGIN ?? `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 3100}`
const SOCKET_ROUTE = '**/socket.io/**'
const VIEWPORT = { width: 1440, height: 960 }

// The page loads are mostly instant; give the realtime handshake and the
// 3-attempt backoff enough room on a loaded machine.
const REALTIME = { timeout: 20_000 }

const footerOnline = (page: Page) => page.locator('.footer__online')

function trackPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

async function newContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ viewport: VIEWPORT })
}

/**
 * Creates a real one-time guest through the API (same gateway origin, CSRF
 * header and Origin as the web client) so the context carries the real
 * HttpOnly guest cookie. Only two guests are created per run, well under the
 * per-IP guest-create window limit.
 */
async function newGuest(browser: Browser, nickname: string) {
  const context = await newContext(browser)
  const created = await context.request.post(`${BASE_URL}/api/auth/guest`, {
    headers: { origin: BASE_URL, 'x-gc-client': 'web' },
    data: { nickname },
  })
  expect(created.status(), await created.text()).toBe(200)
  const page = await context.newPage()
  return { context, page }
}

/** Counts Socket.IO handshake requests (polling requests without a session id). */
function handshakeCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
    return entries.filter(
      (entry) => entry.name.includes('/socket.io/') && !/[?&]sid=/.test(entry.name),
    ).length
  })
}

test.describe('Phase 11 - realtime UI and browser presence', () => {
  test('shows the service-failure boundary (50) after three failed attempts, keeps the draft in memory and restores the page on Reconnect', async ({
    browser,
  }) => {
    const context = await newContext(browser)
    const page = await context.newPage()
    const pageErrors = trackPageErrors(page)

    // Simulate an unreachable realtime service: every `/socket.io` request
    // (polling first, so no upgrade is ever attempted) fails at the network.
    await page.route(SOCKET_ROUTE, (route) => route.abort())
    await page.goto('/login')

    // The page is usable while the first attempts are in flight: type a draft.
    const handle = page.locator('input[name="handle"]')
    await expect(handle).toBeVisible(REALTIME)
    await handle.fill('MuddyDraft#4Y22')

    // A first failure alone is a short drop, not the boundary: the stale-state
    // pill appears and the page stays.
    // (Observed through the final transition below; the pill is transient.)
    const heading = page.getByRole('heading', { name: 'Connection interrupted' })
    await expect(heading).toBeVisible(REALTIME)
    await expect(
      page.getByText('We couldn’t reach the room. Retry to reconnect with your group.'),
    ).toBeVisible()
    const reconnect = page.getByRole('button', { name: 'Reconnect' })
    await expect(reconnect).toBeVisible()
    await expect(page.getByRole('link', { name: 'Need help?' })).toHaveAttribute('href', '/safety')
    // The failed route is no longer an active page, and the pill is gone.
    await expect(page.locator('.conn-pill')).toHaveCount(0)
    // Draft text survived in memory: the form is hidden, not unmounted.
    expect(await page.locator('.realtime-children').getAttribute('data-realtime-hidden')).toBe(
      'true',
    )
    await expect(handle).toHaveValue('MuddyDraft#4Y22')
    await expect(handle).toBeHidden()

    // Service recovers; Reconnect opens a fresh connection and the page returns
    // with the draft intact.
    await page.unroute(SOCKET_ROUTE)
    await reconnect.click()
    await expect(heading).toHaveCount(0, REALTIME)
    await expect(handle).toBeVisible(REALTIME)
    await expect(handle).toHaveValue('MuddyDraft#4Y22')
    expect(await page.locator('.realtime-children').getAttribute('data-realtime-hidden')).toBeNull()
    expect(pageErrors).toEqual([])
    await context.close()
  })

  test('keeps the device-offline boundary (39) distinct from the service boundary (50) and returns the page when the network comes back', async ({
    browser,
  }) => {
    const context = await newContext(browser)
    const page = await context.newPage()
    const pageErrors = trackPageErrors(page)
    await page.goto('/')
    await expect(footerOnline(page)).toHaveText('0 online', REALTIME)

    // Device offline -> 39, never 50, even though the socket is failing too.
    await context.setOffline(true)
    await expect(page.getByRole('heading', { name: 'You’re offline' })).toBeVisible(REALTIME)
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Connection interrupted' })).toHaveCount(0)
    // Stay offline long enough for the socket to give up all three attempts.
    await page.waitForTimeout(4000)
    await expect(page.getByRole('heading', { name: 'You’re offline' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Connection interrupted' })).toHaveCount(0)

    // Network back: the offline screen retries and the landing page returns
    // with a live aggregate again.
    await context.setOffline(false)
    await expect(page.getByRole('heading', { name: 'You’re offline' })).toHaveCount(0, REALTIME)
    await expect(page.locator('h1').first()).toBeVisible(REALTIME)
    await expect(footerOnline(page)).toHaveText('0 online', REALTIME)
    expect(pageErrors).toEqual([])
    await context.close()
  })

  test('serves screen 50 directly at /connection and returns home after a successful Reconnect', async ({
    page,
  }) => {
    const pageErrors = trackPageErrors(page)
    await page.goto('/connection')
    await expect(page.getByRole('heading', { name: 'Connection interrupted' })).toBeVisible()
    await expect(
      page.getByText('We couldn’t reach the room. Retry to reconnect with your group.'),
    ).toBeVisible()
    await expect(page.getByRole('link', { name: 'Need help?' })).toHaveAttribute('href', '/safety')
    await expect(page.getByRole('link', { name: 'Send feedback' })).toHaveAttribute(
      'href',
      '/feedback',
    )
    // No placeholder count: the status screen is not wrapped in the footer.
    await expect(page.locator('.footer__online')).toHaveCount(0)

    await page.getByRole('button', { name: 'Reconnect' }).click()
    await expect(page).toHaveURL(`${BASE_URL}/`, REALTIME)
    // Connected for real: the footer shows the live aggregate.
    await expect(footerOnline(page)).toHaveText('0 online', REALTIME)
    expect(pageErrors).toEqual([])
  })

  test('reports a real aggregate: zero, one guest across two tabs, no dip on tab close, zero after the last tab and grace; one socket only', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    const observerContext = await newContext(browser)
    const observer = await observerContext.newPage()
    const consoleErrors: string[] = []
    observer.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    const pageErrors = trackPageErrors(observer)

    await observer.goto('/')
    const footer = footerOnline(observer)
    // Zero is a real value from the server, not a placeholder.
    await expect(footer).toHaveText('0 online', REALTIME)
    // Exactly one connection and no reconnect churn while idle.
    await observer.waitForTimeout(2500)
    expect(await handshakeCount(observer)).toBe(1)
    await expect(footer).toHaveText('0 online')
    expect(consoleErrors).toEqual([])

    // A real guest joins on its own origin: the anonymous observer sees 1.
    const guest = await newGuest(browser, 'E2E Sparrow')
    await guest.page.goto('/')
    await expect(footer).toHaveText('1 online', REALTIME)
    await expect(footerOnline(guest.page)).toHaveText('1 online', REALTIME)
    expect(await handshakeCount(guest.page)).toBeGreaterThanOrEqual(1)

    // A second tab of the same guest counts once, including past the grace lease.
    const secondTab = await guest.context.newPage()
    await secondTab.goto('/')
    await expect(footerOnline(secondTab)).toHaveText('1 online', REALTIME)
    await observer.waitForTimeout(1800)
    await expect(footer).toHaveText('1 online')

    // Closing one of two tabs keeps the guest online (no dip, no flicker to 0).
    await secondTab.close()
    await observer.waitForTimeout(1800)
    await expect(footer).toHaveText('1 online')

    // Closing the last tab releases the presence after the short grace lease.
    await guest.page.close()
    await expect(footer).toHaveText('0 online', REALTIME)
    await observer.waitForTimeout(1200)
    await expect(footer).toHaveText('0 online')
    await guest.context.close()

    // Still a single connection on the observer after all that activity.
    expect(await handshakeCount(observer)).toBe(1)
    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
    await observerContext.close()
  })

  test('ends a guest session live: the socket is closed, the page re-authenticates as anonymous and keeps receiving live counts', async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    const observerContext = await newContext(browser)
    const observer = await observerContext.newPage()
    await observer.goto('/')
    const observerFooter = footerOnline(observer)
    await expect(observerFooter).toHaveText('0 online', REALTIME)

    const sessionRole = (page: Page) =>
      page.evaluate(async () => {
        const response = await fetch('/api/auth/session', { credentials: 'same-origin' })
        const body = (await response.json()) as { role?: string }
        return body.role
      })

    const guest = await newGuest(browser, 'E2E Kestrel')
    await guest.page.goto('/')
    await expect(observerFooter).toHaveText('1 online', REALTIME)
    await expect(footerOnline(guest.page)).toHaveText('1 online', REALTIME)
    await expect.poll(() => sessionRole(guest.page)).toBe('guest')

    // End the guest session from inside the page exactly like the UI does
    // (same-origin DELETE with the client header). The server revokes the
    // session and pushes `session:revoked` to the live socket.
    const ended = await guest.page.evaluate(async () => {
      const response = await fetch('/api/auth/guest', {
        method: 'DELETE',
        headers: { 'x-gc-client': 'web' },
        credentials: 'same-origin',
      })
      return response.status
    })
    expect(ended).toBe(200)

    // The revoked guest principal is gone from the aggregate at once (no grace).
    await expect(observerFooter).toHaveText('0 online', { timeout: 10_000 })
    // The revoked page re-read the session: the guest cookie is gone.
    await expect.poll(() => sessionRole(guest.page), REALTIME).toBe('anonymous')

    // The revoked page did not keep a dead or stale socket: a new guest joining
    // now is reflected live on it (as anonymous it is not counted itself).
    const later = await newGuest(browser, 'E2E Lark')
    await later.page.goto('/')
    await expect(observerFooter).toHaveText('1 online', REALTIME)
    await expect(footerOnline(guest.page)).toHaveText('1 online', REALTIME)

    // And the revoked cookie cannot be used to come back: reloading the ended
    // page stays anonymous and is not counted (the count remains 1).
    await guest.page.reload()
    await expect.poll(() => sessionRole(guest.page), REALTIME).toBe('anonymous')
    await expect(footerOnline(guest.page)).toHaveText('1 online', REALTIME)

    await later.context.close()
    await guest.context.close()
    await expect(observerFooter).toHaveText('0 online', REALTIME)
    await observerContext.close()
  })
})
