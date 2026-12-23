import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'
import { e2eVerificationTicket } from './helpers/verification'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Phase 23 audit (P23.04): browser-level defensive checks in the real
 * production topology (gateway -> Next.js + API + Socket.IO, see
 * playwright.config.ts).
 *
 * 1. User-authored markup is rendered as literal text, never interpreted:
 *    a stranger-room chat message and the profile bio both travel through the
 *    real API and are checked in the real DOM (`<img onerror>`, `<b>`,
 *    `<script>` stay text, no element is injected, no handler runs).
 * 2. Origin controls: cross-site, header-less and unheadered mutations are
 *    refused, and a foreign Origin cannot open the realtime channel while the
 *    configured browser origin can.
 * 3. Secrets handling: server-only values from the root .env never appear in
 *    the public HTML or in any script the landing/login pages load, and the
 *    committed .env.example holds no real value.
 */

const BASE_URL = process.env.E2E_ORIGIN ?? `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 3100}`
const VIEWPORT = { width: 1440, height: 960 }
const WAIT = { timeout: 20_000 }
const CSRF_HEADERS = { origin: BASE_URL, 'x-gc-client': 'web' }

function repoRoot(): string {
  let dir = process.cwd()
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml'))) return dir
    dir = resolve(dir, '..')
  }
  throw new Error('repository root not found from ' + process.cwd())
}

/** Reads KEY=VALUE pairs from a dotenv file without printing any value. */
function readDotEnv(path: string): Record<string, string> {
  const result: Record<string, string> = {}
  if (!existsSync(path)) return result
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line)
    if (!match) continue
    const key = match[1] ?? ''
    let value = (match[2] ?? '').trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    result[key] = value
  }
  return result
}

function trackPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

let uniqueCounter = 0
function uniqueSuffix(): string {
  uniqueCounter += 1
  return `${Math.random().toString(36).slice(2, 5)}${uniqueCounter}`.toUpperCase().slice(0, 4)
}

interface Guest {
  context: BrowserContext
  page: Page
  nickname: string
}

async function newGuest(browser: Browser, base: string): Promise<Guest> {
  const context = await browser.newContext({ viewport: VIEWPORT })
  const nickname = `${base}${uniqueSuffix()}`.slice(0, 20)
  const created = await context.request.post(`${BASE_URL}/api/auth/guest`, {
    headers: CSRF_HEADERS,
    data: { nickname },
  })
  expect(created.status(), await created.text()).toBe(200)
  const page = await context.newPage()
  return { context, page, nickname }
}

interface Member {
  context: BrowserContext
  page: Page
  handle: string
}

async function newMember(browser: Browser, base: string): Promise<Member> {
  const context = await browser.newContext({ viewport: VIEWPORT })
  const nickname = `${base}${uniqueSuffix()}`.slice(0, 20)
  const password = `MuddyPass1${uniqueSuffix()}`
  const registered = await context.request.post(`${BASE_URL}/api/auth/register`, {
    headers: CSRF_HEADERS,
    data: {
      nickname,
      password,
      gender: 'FEMALE',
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
  const registeredBody = (await registered.json()) as { account: { handle: string } }
  const login = await context.request.post(`${BASE_URL}/api/auth/login`, {
    headers: CSRF_HEADERS,
    data: { handle: registeredBody.account.handle, password, rememberMe: false },
  })
  expect(login.status(), await login.text()).toBe(200)
  const page = await context.newPage()
  return { context, page, handle: registeredBody.account.handle }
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

/** Reads the marker the injected payloads would set if any handler ran. */
function xssMarker(page: Page): Promise<unknown> {
  return page.evaluate(() => (globalThis as Record<string, unknown>)['__gcXss'] ?? null)
}

test.describe('Phase 23 - audit defensive checks (P23.04)', () => {
  test.use({ viewport: VIEWPORT })

  test('user-authored markup in chat and profile bio renders as literal text and never executes', async ({
    browser,
  }) => {
    test.setTimeout(150_000)
    const payload =
      '<img src=x onerror="window.__gcXss=1"> <b>literal bold</b> <script>window.__gcXss=2</script>'
    const guestA = await newGuest(browser, 'Safe')
    const guestB = await newGuest(browser, 'Peer')
    const member = await newMember(browser, 'Bio')
    const errors = [
      ...trackPageErrors(guestA.page),
      ...trackPageErrors(guestB.page),
      ...trackPageErrors(member.page),
    ]
    try {
      // ---- Real Duo room between two guests through the chooser + queue.
      const [hrefA, hrefB] = await Promise.all([
        joinRoom(guestA.page, 'duo'),
        joinRoom(guestB.page, 'duo'),
      ])
      expect(hrefA).toBe(hrefB)
      await guestA.page.getByRole('link', { name: 'Open room' }).click()
      await expect(guestA.page).toHaveURL(new RegExp(`${hrefA}$`), WAIT)
      await expect(
        guestA.page.locator('[data-room-live="true"][data-room-state="open"]'),
      ).toBeVisible(WAIT)
      await openRoom(guestB.page, hrefA)

      await sendMessage(guestA.page, payload)
      const peerMessage = logOf(guestB.page).locator('.room-live__msg')
      const ownMessage = logOf(guestA.page).locator('.room-live__msg')
      await expect(peerMessage).toHaveCount(1, WAIT)
      await expect(ownMessage).toHaveCount(1, WAIT)
      for (const page of [guestA.page, guestB.page]) {
        const message = logOf(page).locator('.room-live__msg')
        // The exact characters arrive as text on both sides.
        await expect(message).toContainText('<img src=x onerror="window.__gcXss=1">')
        await expect(message).toContainText('<b>literal bold</b>')
        await expect(message).toContainText('<script>window.__gcXss=2</script>')
        // Nothing was parsed into elements and no handler ran.
        await expect(page.locator('.room-live__msg img, .room-live__msg script')).toHaveCount(0)
        await expect(page.locator('.room-live__msg b')).toHaveCount(0)
        expect(await xssMarker(page)).toBeNull()
      }

      // ---- Profile bio through the real settings form and profile page.
      await member.page.goto('/settings/profile')
      const bio = member.page.locator('#profile-bio')
      await expect(bio).toBeVisible(WAIT)
      await expect(bio).toHaveValue('')
      await bio.fill(payload)
      await member.page.getByRole('button', { name: 'Save changes' }).click()
      await expect(member.page.getByText('Profile updated.')).toBeVisible(WAIT)
      await member.page.goto(`/profile/${encodeURIComponent(member.handle)}`)
      const card = member.page.locator('.profileCard[data-ready="true"]')
      await expect(card).toBeVisible(WAIT)
      const bioText = card.locator('.profile-bio')
      await expect(bioText).toContainText('<img src=x onerror="window.__gcXss=1">')
      await expect(bioText).toContainText('<script>window.__gcXss=2</script>')
      await expect(card.locator('img[src="x"], script')).toHaveCount(0)
      await expect(card.locator('b')).toHaveCount(0)
      expect(await xssMarker(member.page)).toBeNull()

      expect(errors).toEqual([])
    } finally {
      await closeAll(guestA.context, guestB.context, member.context)
    }
  })

  test('origin controls refuse cross-site, header-less and unheadered mutations and foreign realtime origins', async ({
    browser,
  }) => {
    const member = await newMember(browser, 'Origin')
    const handle = member.handle
    const password = 'never-matches-1'
    try {
      // 1. Cross-site Origin on a state-changing request: refused before auth.
      const evil = await member.context.request.post(`${BASE_URL}/api/auth/login`, {
        headers: { origin: 'https://evil.example', 'x-gc-client': 'web' },
        data: { handle, password, rememberMe: false },
      })
      expect(evil.status()).toBeGreaterThanOrEqual(400)
      expect(evil.status()).toBeLessThan(500)
      expect((await member.context.cookies(BASE_URL)).map((cookie) => cookie.name)).toContain(
        'gc_session',
      )

      // 2. Same-origin but without the client header: refused.
      const headerless = await member.context.request.post(`${BASE_URL}/api/auth/login`, {
        headers: { origin: BASE_URL },
        data: { handle, password, rememberMe: false },
      })
      expect(headerless.status()).toBeGreaterThanOrEqual(400)
      expect(headerless.status()).toBeLessThan(500)

      // 3. No Origin at all: refused.
      const unheadered = await member.context.request.post(`${BASE_URL}/api/auth/login`, {
        headers: { 'x-gc-client': 'web' },
        data: { handle, password, rememberMe: false },
      })
      expect(unheadered.status()).toBeGreaterThanOrEqual(400)
      expect(unheadered.status()).toBeLessThan(500)

      // 4. Realtime channel: foreign Origin refused on the polling handshake,
      //    configured origin accepted.
      const foreignPoll = await member.context.request.get(
        `${BASE_URL}/socket.io/?EIO=4&transport=polling`,
        { headers: { origin: 'https://evil.example' } },
      )
      expect(foreignPoll.status()).toBeGreaterThanOrEqual(400)
      const allowedPoll = await member.context.request.get(
        `${BASE_URL}/socket.io/?EIO=4&transport=polling`,
        { headers: { origin: BASE_URL } },
      )
      expect(allowedPoll.status()).toBe(200)
      expect((await allowedPoll.text()).startsWith('0{')).toBe(true)
    } finally {
      await closeAll(member.context)
    }
  })

  test('server-only secrets never reach the public HTML or any loaded script, and .env.example holds placeholders', async ({
    browser,
  }) => {
    const root = repoRoot()
    const realEnv = readDotEnv(resolve(root, '.env'))
    const exampleEnv = readDotEnv(resolve(root, '.env.example'))
    expect(Object.keys(exampleEnv).length).toBeGreaterThan(10)

    // Every secret-bearing value committed in .env.example must be an obvious
    // placeholder (a loopback local-development URL, "change me", "replace",
    // "example", ...). A local .env copied from the example is allowed to keep
    // those local placeholders; what must never happen is a real credential
    // sitting in the committed example.
    const sensitiveKey = /(SECRET|PASSWORD|DATABASE_URL|REDIS_URL|OWNER_|TOKEN|KEY)/i
    const placeholderValue =
      /change[_-]?me|replace|example|placeholder|local[_-]?(dev|redis)|your[_-]/i
    let checkedPlaceholders = 0
    for (const [key, value] of Object.entries(exampleEnv)) {
      if (!sensitiveKey.test(key) || value.length < 8) continue
      checkedPlaceholders += 1
      expect(
        placeholderValue.test(value),
        `.env.example ${key} is not an obvious placeholder`,
      ).toBe(true)
    }
    expect(checkedPlaceholders).toBeGreaterThanOrEqual(3)

    // Values that exist only on the server side: every secret-bearing entry of
    // the local .env plus the password embedded in a connection URL. Strings
    // that are literally the committed placeholder text of .env.example are
    // skipped: they are public by definition (the shared env schema even
    // denylists them in the browser bundle), whereas anything the operator
    // filled in for this deployment must never reach a public page or script.
    // APP_SECRET must be a 32+ character value in every working configuration.
    const exampleText = readFileSync(resolve(root, '.env.example'), 'utf8')
    const appSecret = realEnv['APP_SECRET'] ?? ''
    expect(appSecret.length).toBeGreaterThanOrEqual(32)
    const secrets: Array<{ key: string; value: string }> = []
    for (const [key, value] of Object.entries(realEnv)) {
      if (!/(SECRET|PASSWORD|DATABASE_URL|REDIS_URL|OWNER_|TOKEN|KEY)/i.test(key)) continue
      if (value.length >= 12 && !exampleText.includes(value)) {
        secrets.push({ key, value })
      }
      const embedded = /^[a-z][a-z0-9+.-]*:\/\/[^:/@]+:([^@]+)@/i.exec(value)?.[1]
      const password = embedded ? decodeURIComponent(embedded) : ''
      if (password.length >= 8 && !exampleText.includes(password)) {
        secrets.push({ key: `${key} password`, value: password })
      }
    }
    if (appSecret !== (exampleEnv['APP_SECRET'] ?? '')) {
      // A locally chosen signing key is always in the scanned set.
      expect(secrets.some((entry) => entry.value === appSecret)).toBe(true)
    }

    const context = await browser.newContext({ viewport: VIEWPORT })
    try {
      const page = await context.newPage()
      const scriptUrls = new Set<string>()
      for (const path of ['/', '/login']) {
        await page.goto(path, { waitUntil: 'domcontentloaded' })
        const html = await page.content()
        const inlineScripts = await page
          .locator('script:not([src])')
          .allTextContents()
          .catch(() => [] as string[])
        for (const secret of secrets) {
          expect(html.includes(secret.value), `${secret.key} leaked in ${path} HTML`).toBe(false)
          for (const inline of inlineScripts) {
            expect(inline.includes(secret.value), `${secret.key} leaked in inline script`).toBe(
              false,
            )
          }
        }
        const sources = await page
          .locator('script[src]')
          .evaluateAll((nodes) => nodes.map((node) => (node as HTMLScriptElement).src))
        for (const source of sources) {
          if (source.startsWith(BASE_URL)) scriptUrls.add(source)
        }
      }
      expect(scriptUrls.size).toBeGreaterThan(0)
      for (const url of scriptUrls) {
        const response = await context.request.get(url)
        expect(response.status(), url).toBe(200)
        const body = await response.text()
        for (const secret of secrets) {
          expect(body.includes(secret.value), `${secret.key} leaked in ${url}`).toBe(false)
        }
      }
    } finally {
      await closeAll(context)
    }
  })
})
