import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'
import { e2eVerificationTicket } from './helpers/verification'

/**
 * Phase 21 end-to-end checks in the real production topology (see
 * playwright.config.ts): the built web app behind the gateway, the real API
 * with its dedicated owner session, the real in-process metrics tracker and
 * the local PostgreSQL database. No fixtures are injected: every figure the
 * owner sees comes from events this spec really produces.
 *
 * Covered here, in order:
 *   1. Access matrix: anonymous visitors and signed-in members are sent to
 *      `/admin/login` from `/admin` and `/admin/analytics`, and both
 *      statistics endpoints answer 401 to their sessions.
 *   2. `/admin` live dashboard: after an owner signs in with the enrolled
 *      authenticator, a real feedback submission from a signed-in member and a
 *      real member socket connection (a fresh member opening the dashboard for
 *      the first time) move the dashboard figures. The page agrees with the
 *      owner API, the headline panels open the drill-down by keyboard (Enter)
 *      and by touch (tap), and tabs switch with the keyboard. Presence-based
 *      figures such as `onlineMembers` are lease-bound (this topology sets a
 *      4 s lease with a 20 s browser heartbeat), so they are asserted with a
 *      controlled clock in tests/integration/phase21-analytics.test.ts.
 *   3. `/admin/analytics`: reached from the owner side navigation; the four
 *      headline figures match the owner API for the default 30-day period;
 *      the period drawer applies a 7-day preset and a custom one-day range,
 *      refuses a reversed range inline, and the Data quality tab lists every
 *      source. The API returns the documented copy for invalid ranges.
 *
 * Storage rules, day boundaries, cohorts, rollups, small-group folding and
 * pruning are covered in tests/integration/phase21-analytics.test.ts.
 * Phase 20 charts and the access matrix already cover the other owner pages.
 */

const BASE_URL = process.env.E2E_ORIGIN ?? `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 3100}`
const VIEWPORT = { width: 1440, height: 960 }
const WAIT = { timeout: 20_000 }
const CSRF_HEADERS = { origin: BASE_URL, 'x-gc-client': 'web' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(120_000)

// --------------------------------------------------------------- DB helper

function findRepoRoot(): string {
  let dir = process.cwd()
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(resolve(dir, 'tests', 'e2e', 'helpers', 'owner-fixtures.mjs'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`Could not find the getconnected repository root from ${process.cwd()}`)
}

const REPO_ROOT = findRepoRoot()
const HELPER = resolve(REPO_ROOT, 'tests', 'e2e', 'helpers', 'owner-fixtures.mjs')

/** Runs the Phase 20 fixture helper in a child process (see its header). */
function runHelper<T>(command: string, payload: unknown = {}): T {
  const result = spawnSync(process.execPath, [HELPER, command], {
    cwd: REPO_ROOT,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: process.env,
    windowsHide: true,
    timeout: 60_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `owner-fixtures ${command} exited with ${result.status ?? 'null'}: ${(result.stderr || '').trim().slice(0, 1500)}`,
    )
  }
  return JSON.parse(result.stdout) as T
}

interface TotpNow {
  code: string
  remainingMs: number
}

interface Provisioned {
  ok: boolean
  secret: string | null
  recoveryCodes: string[]
  publicRef: string | null
  role: string | null
}

/** A fresh TOTP step so a code consumed earlier in the run is never replayed. */
async function freshTotp(secret: string): Promise<string> {
  let current = runHelper<TotpNow>('totp', { secret })
  if (current.remainingMs < 24_000) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, current.remainingMs + 600))
    current = runHelper<TotpNow>('totp', { secret })
  }
  return current.code
}

// ------------------------------------------------------ API payload shapes

interface OverviewPayload {
  day: string
  status: string
  live: {
    activeUsers: number
    onlineMembers: number
    onlineGuests: number
    reports: {
      receivedToday: number
      pending: number
      inReview: number
      open: number
      total: number
    }
    penalties: {
      active: number
      uniqueSanctioned: number
      permanentBans: number
      issuedToday: number
    }
    feedback: { total: number; new: number; today: number }
    messages: { perSecond: number | null; perMinute: number | null; today: number }
  }
  sources: Array<{ key: string; status: string }>
}

interface AnalyticsPayload {
  range: { preset: string; from: string; to: string; days: number; timezone: string }
  headline: {
    dailyActive: number
    newMembers: number
    avgWaitMs: number | null
    sevenDayRetentionPct: number | null
  }
  retention: {
    sevenDayPct: number | null
    thirtyDayPct: number | null
    cohorts: Array<{ cohort: string; size: number }>
  }
  sources: Array<{ key: string; status: string }>
}

interface FeedbackReceipt {
  publicRef?: string
  duplicate?: boolean
}

async function jsonOf<T>(response: APIResponse): Promise<T> {
  return (await response.json()) as T
}

async function getOverview(request: APIRequestContext): Promise<OverviewPayload> {
  const response = await request.get(`${BASE_URL}/api/admin/overview`)
  expect(response.status(), await response.text()).toBe(200)
  return jsonOf<OverviewPayload>(response)
}

async function getAnalytics(request: APIRequestContext, query: string): Promise<AnalyticsPayload> {
  const response = await request.get(`${BASE_URL}/api/admin/analytics${query}`)
  expect(response.status(), await response.text()).toBe(200)
  return jsonOf<AnalyticsPayload>(response)
}

// ------------------------------------------------- display-format mirrors

const COUNT = new Intl.NumberFormat('en-US')
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/** Same rules as apps/web/src/lib/analytics-chart.ts (kept local on purpose). */
function formatCount(value: number): string {
  return COUNT.format(Math.round(value))
}

function formatPercent(pct: number | null): string {
  if (pct === null) return '\u2014'
  const rounded = Math.round(pct * 10) / 10
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`
}

function formatWait(ms: number | null): string {
  if (ms === null) return '\u2014'
  const value = Math.max(0, Math.round(ms))
  if (value < 1000) return `${value} ms`
  if (value < 60_000) return `${(value / 1000).toFixed(1)} s`
  const totalSeconds = Math.round(value / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${String(seconds).padStart(2, '0')} s`
}

/** Asia/Dhaka reporting day label of an instant (UTC+6, no DST). */
function dhakaDay(ms: number = Date.now()): string {
  return new Date(ms + DHAKA_OFFSET_MS).toISOString().slice(0, 10)
}

function addDays(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + delta * DAY_MS).toISOString().slice(0, 10)
}

/** `22 Dec` — mirrors shortDayLabel in packages/contracts/src/analytics.ts. */
function shortDay(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`)
  const month = MONTHS[date.getUTCMonth()] ?? ''
  return `${month} ${String(date.getUTCDate()).padStart(2, '0')}`
}

// ------------------------------------------------------------ page helpers

function randomSuffix(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let out = ''
  for (let index = 0; index < 4; index += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)]
  }
  return out
}

function trackPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

/** The big figure inside a headline tile, located by its visible label. */
function tileValue(scope: Page | Locator, label: string): Locator {
  return scope.locator('.admin-tiles .admin-tile').filter({ hasText: label }).locator('h3').first()
}

/** A fact row's value inside a drill-down (`<dt>label</dt><dd>value</dd>`). */
function factValue(scope: Locator, label: string): Locator {
  return scope
    .locator('.admin-facts__row')
    .filter({ has: scope.page().locator('dt small', { hasText: label }) })
    .locator('dd')
    .first()
}

function inGroup(scope: Locator, group: string, name: string): Locator {
  return scope
    .getByRole('group', { name: group, exact: true })
    .getByRole('button', { name, exact: true })
}

// ----------------------------------------------------------- shared fixture

interface Member {
  context: BrowserContext
  page: Page
  nickname: string
  handle: string
  password: string
  publicRef: string
}

let reporter: Member
/**
 * A member who signs in through the API only and opens no page until the live
 * dashboard test: the reporter above already opened console routes in the
 * access test (which connects its socket and records activity), so only a
 * member whose first socket connection happens inside the dashboard test can
 * move `activeUsers` against a baseline taken in that test.
 */
let watcher: Member
let owner: Member
let ownerSecret = ''
let feedbackRef = ''
const extraContexts: BrowserContext[] = []

let adminCtx: BrowserContext
let adminPage: Page
const adminErrors: string[] = []

async function newMember(browser: Browser, prefix: string): Promise<Member> {
  const context = await browser.newContext({ viewport: VIEWPORT })
  const nickname = `${prefix}${randomSuffix()}`.slice(0, 20)
  const password = `MuddyPass1${randomSuffix()}`
  const registered = await context.request.post(`${BASE_URL}/api/auth/register`, {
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
  const body = await jsonOf<{ account: { publicRef: string; handle: string; nickname: string } }>(
    registered,
  )
  const login = await context.request.post(`${BASE_URL}/api/auth/login`, {
    headers: CSRF_HEADERS,
    data: { handle: body.account.handle, password, rememberMe: false },
  })
  expect(login.status(), await login.text()).toBe(200)
  return {
    context,
    page: await context.newPage(),
    nickname: body.account.nickname,
    handle: body.account.handle,
    password,
    publicRef: body.account.publicRef,
  }
}

test.beforeAll(async ({ browser }) => {
  // A real signed-in member (the only new member account besides the owner).
  reporter = await newMember(browser, 'Stat')
  extraContexts.push(reporter.context)
  watcher = await newMember(browser, 'Watch')
  extraContexts.push(watcher.context)

  // A second member account that becomes the owner through the real CLI.
  owner = await newMember(browser, 'OwnStat')
  extraContexts.push(owner.context)
  const provisioned = runHelper<Provisioned>('provision', {
    handle: owner.handle,
    password: owner.password,
  })
  expect(provisioned.ok, 'owner-cli provision should succeed').toBe(true)
  expect(provisioned.role).toBe('OWNER')
  expect(provisioned.secret).toBeTruthy()
  ownerSecret = provisioned.secret ?? ''
})

test.afterAll(async () => {
  try {
    runHelper('cleanup', {
      ownerPublicRef: owner?.publicRef,
      feedbackRef: feedbackRef || undefined,
    })
  } catch (error) {
    console.error(
      `Phase 21 cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  for (const context of extraContexts) await context.close().catch(() => undefined)
  await adminCtx?.close().catch(() => undefined)
})

// ------------------------------------------------------------------- tests

test('refuses the statistics pages and API to anonymous visitors and signed-in members', async ({
  browser,
}) => {
  // --- anonymous ---------------------------------------------------------
  const anonCtx = await browser.newContext({ viewport: VIEWPORT })
  extraContexts.push(anonCtx)
  const anonPage = await anonCtx.newPage()
  for (const path of ['/admin', '/admin/analytics']) {
    await anonPage.goto(path)
    await expect(anonPage, `anonymous ${path}`).toHaveURL(/\/admin\/login$/, WAIT)
    await expect(anonPage.locator('form[aria-label="Owner sign-in"]')).toBeVisible(WAIT)
    await expect(anonPage.locator('[data-admin-overview="ready"]')).toHaveCount(0)
    await expect(anonPage.locator('[data-admin-analytics="ready"]')).toHaveCount(0)
  }
  expect((await anonCtx.cookies()).filter((cookie) => cookie.name === 'gc_admin')).toHaveLength(0)
  for (const path of [
    '/api/admin/overview',
    '/api/admin/analytics',
    '/api/admin/analytics?preset=7d',
  ]) {
    const response = await anonCtx.request.get(`${BASE_URL}${path}`)
    expect(response.status(), `anonymous ${path}`).toBe(401)
    const text = await response.text()
    expect(text).not.toContain('onlineMembers')
    expect(text).not.toContain('dailyActive')
  }

  // --- signed-in member --------------------------------------------------
  for (const path of ['/admin', '/admin/analytics']) {
    await reporter.page.goto(path)
    await expect(reporter.page, `member ${path}`).toHaveURL(/\/admin\/login$/, WAIT)
    await expect(reporter.page.locator('form[aria-label="Owner sign-in"]')).toBeVisible(WAIT)
  }
  expect(
    (await reporter.context.cookies()).filter((cookie) => cookie.name === 'gc_admin'),
  ).toHaveLength(0)
  for (const path of ['/api/admin/overview', '/api/admin/analytics']) {
    const response = await reporter.context.request.get(`${BASE_URL}${path}`)
    expect(response.status(), `member ${path}`).toBe(401)
    expect(await response.text()).not.toContain('onlineMembers')
  }
})

test('the live dashboard reflects real events and opens its drill-down by keyboard and touch', async ({
  browser,
}) => {
  // Touch enabled on the owner context so the same session can tap panels.
  adminCtx = await browser.newContext({ viewport: VIEWPORT, hasTouch: true })
  adminPage = await adminCtx.newPage()
  adminErrors.push(...trackPageErrors(adminPage))

  const realCode = await freshTotp(ownerSecret)
  await adminPage.goto('/admin/login')
  await expect(adminPage.getByRole('button', { name: 'Use a recovery code' })).toBeVisible(WAIT)
  await adminPage.locator('#admin-handle').fill(owner.handle)
  await adminPage.locator('#admin-password').fill(owner.password)
  await adminPage.locator('#admin-code').fill(realCode)
  await adminPage.getByRole('button', { name: 'Verify and sign in' }).click()

  await expect(adminPage).toHaveURL(/\/admin$/, WAIT)
  const view = adminPage.locator('[data-admin-overview="ready"]')
  await expect(view).toBeVisible(WAIT)
  await expect(view.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible(WAIT)
  await expect(view.locator('[role="status"]')).toContainText(/Live \u00b7 updated \d\d:\d\d/, WAIT)
  for (const label of ['Online now', 'Messages / sec', 'Open reports', 'Active penalties']) {
    await expect(tileValue(adminPage, label), `tile ${label}`).toBeVisible(WAIT)
  }
  await expect(tileValue(adminPage, 'Messages / sec')).toHaveText(/^(\u2014|[\d,]+)$/, WAIT)

  // Baseline before this test produces any event of its own.
  const baseline = await getOverview(adminCtx.request)
  expect(baseline.status).toBe('live')
  expect(baseline.sources).toHaveLength(8)
  expect(baseline.sources.every((source) => source.status === 'ok')).toBe(true)

  // --- real event 1: a feedback submission from the signed-in member's browser.
  const submissionId = `e2e-p21-${Date.now().toString(36)}-${randomSuffix()}`
  const posted = await reporter.context.request.post(`${BASE_URL}/api/feedback`, {
    headers: CSRF_HEADERS,
    data: {
      submissionId,
      nickname: reporter.nickname,
      rating: 5,
      category: 'MATCHMAKING',
      body: 'Phase 21 end-to-end feedback: the dashboard should count this once.',
    },
  })
  expect(posted.status(), await posted.text()).toBe(201)
  const receipt = await jsonOf<FeedbackReceipt>(posted)
  expect(receipt.duplicate).toBe(false)
  feedbackRef = receipt.publicRef ?? ''
  expect(feedbackRef).not.toBe('')

  // --- real event 2: the watcher opens the dashboard for the first time,
  // which connects the realtime socket; the server records the member active
  // in this Dhaka day and hour.
  await watcher.page.goto('/dashboard')
  await expect(watcher.page.locator('.dash[data-ready="true"]')).toBeVisible(WAIT)

  // onlineMembers is a short-lived presence lease (4 s in this E2E topology,
  // with a 20 s browser heartbeat), so it is exercised with a controlled clock
  // in tests/integration/phase21-analytics.test.ts. Here the durable signals
  // are asserted: the member activity day row and the feedback counters.
  let overview = await getOverview(adminCtx.request)
  const deadline = Date.now() + 15_000
  while (
    (overview.live.activeUsers < baseline.live.activeUsers + 1 ||
      overview.live.feedback.total < baseline.live.feedback.total + 1) &&
    Date.now() < deadline
  ) {
    await adminPage.waitForTimeout(300)
    overview = await getOverview(adminCtx.request)
  }
  expect(overview.live.activeUsers).toBeGreaterThanOrEqual(baseline.live.activeUsers + 1)
  expect(overview.live.feedback.total).toBe(baseline.live.feedback.total + 1)
  expect(overview.live.feedback.today).toBe(baseline.live.feedback.today + 1)
  expect(overview.live.feedback.new).toBe(baseline.live.feedback.new + 1)

  // Refresh the page snapshot and compare the rendered figures with the API.
  await adminPage.getByRole('button', { name: 'Refresh live statistics' }).click()
  await expect(tileValue(adminPage, 'Online now')).toHaveText(/^(\u2014|[\d,]+)$/, WAIT)
  await expect(tileValue(adminPage, 'Open reports')).toHaveText(
    formatCount(overview.live.reports.open),
    WAIT,
  )
  await expect(tileValue(adminPage, 'Active penalties')).toHaveText(
    formatCount(overview.live.penalties.active),
    WAIT,
  )

  // --- keyboard: Tab-reachable transparent hit layer opens the drawer on Enter.
  const reportHit = adminPage.getByRole('button', { name: 'Open details: report totals' })
  await reportHit.focus()
  await expect(reportHit).toBeFocused()
  await adminPage.keyboard.press('Enter')
  const dialog = adminPage.getByRole('dialog', { name: /^Today \u00b7 / })
  await expect(dialog).toBeVisible(WAIT)
  await expect(dialog.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible(WAIT)
  await expect(factValue(dialog, 'Received today')).toHaveText(
    formatCount(overview.live.reports.receivedToday),
    WAIT,
  )
  await expect(factValue(dialog, 'Open (pending + in review)')).toHaveText(
    formatCount(overview.live.reports.open),
    WAIT,
  )
  await expect(factValue(dialog, 'All reports')).toHaveText(
    formatCount(overview.live.reports.total),
    WAIT,
  )

  // Keyboard switches tabs inside the open drawer.
  const details = dialog.getByRole('group', { name: 'Overview details', exact: true })
  for (const tab of [
    'Live & queues',
    'Messages',
    'Active users',
    'Reports',
    'Penalties',
    'Games & feedback',
  ]) {
    await expect(details.getByRole('button', { name: tab, exact: true })).toBeVisible()
  }
  const penaltiesTab = details.getByRole('button', { name: 'Penalties', exact: true })
  await penaltiesTab.focus()
  await adminPage.keyboard.press('Enter')
  await expect(penaltiesTab).toHaveAttribute('aria-pressed', 'true')
  await expect(factValue(dialog, 'Active now')).toHaveText(
    formatCount(overview.live.penalties.active),
    WAIT,
  )
  await expect(factValue(dialog, 'Users currently penalized')).toHaveText(
    formatCount(overview.live.penalties.uniqueSanctioned),
    WAIT,
  )

  const gamesTab = details.getByRole('button', { name: 'Games & feedback', exact: true })
  await gamesTab.focus()
  await adminPage.keyboard.press('Enter')
  await expect(gamesTab).toHaveAttribute('aria-pressed', 'true')
  // Feedback section of the Games & feedback tab: total, new and today.
  await expect(factValue(dialog, 'Total feedback')).toHaveText(
    formatCount(overview.live.feedback.total),
    WAIT,
  )
  await expect(factValue(dialog, 'Received today')).toHaveText(
    formatCount(overview.live.feedback.today),
    WAIT,
  )

  // Escape closes the native dialog and focus returns to the page.
  await adminPage.keyboard.press('Escape')
  await expect(dialog).toBeHidden(WAIT)

  // --- touch: tap the Messages / sec panel opens the drawer on its tab.
  const rateHit = adminPage.getByRole('button', {
    name: 'Open details: messages per second, per minute and today',
  })
  await rateHit.tap()
  await expect(dialog).toBeVisible(WAIT)
  await expect(details.getByRole('button', { name: 'Messages', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(dialog.getByRole('heading', { name: 'Message rate', exact: true })).toBeVisible(WAIT)
  await expect(factValue(dialog, 'Per second')).toBeVisible(WAIT)
  await expect(factValue(dialog, 'Per minute')).toBeVisible(WAIT)
  await expect(factValue(dialog, 'Today')).toHaveText(
    formatCount(overview.live.messages.today),
    WAIT,
  )
  await dialog.getByRole('button', { name: 'Close panel' }).tap()
  await expect(dialog).toBeHidden(WAIT)

  expect(adminErrors).toEqual([])
})

test('analytics opens from the owner navigation and follows presets, custom dates and invalid ranges', async () => {
  // Reuse the signed-in owner session from the previous test.
  const nav = adminPage.getByRole('navigation', { name: 'Admin sections' })
  const analyticsLink = nav.getByRole('link', { name: 'Analytics', exact: true })
  await expect(analyticsLink).toBeVisible(WAIT)
  await analyticsLink.click()
  await expect(adminPage).toHaveURL(/\/admin\/analytics$/, WAIT)

  const view = adminPage.locator('[data-admin-analytics="ready"]')
  await expect(view).toBeVisible(WAIT)
  await expect(view.getByRole('heading', { name: 'Analytics', exact: true })).toBeVisible(WAIT)
  await expect(view.locator('[role="status"]')).toContainText(/Updated \d\d:\d\d/, WAIT)
  for (const label of ['Daily active', 'New members', 'Avg. wait', '7-day retention']) {
    await expect(tileValue(adminPage, label), `tile ${label}`).toBeVisible(WAIT)
  }

  const periodButton = (name: string): Locator =>
    adminPage.getByRole('button', { name: new RegExp(`^Period: ${name}\\.`) })

  // --- default period: Last 30 days, figures agree with the owner API.
  await expect(periodButton('Last 30 days')).toBeVisible(WAIT)
  const thirty = await getAnalytics(adminCtx.request, '?preset=30d')
  expect(thirty.range.preset).toBe('30d')
  expect(thirty.range.days).toBe(30)
  await expect(tileValue(adminPage, 'Daily active')).toHaveText(
    formatCount(thirty.headline.dailyActive),
    WAIT,
  )
  await expect(tileValue(adminPage, 'New members')).toHaveText(
    formatCount(thirty.headline.newMembers),
    WAIT,
  )
  await expect(tileValue(adminPage, 'Avg. wait')).toHaveText(
    formatWait(thirty.headline.avgWaitMs),
    WAIT,
  )
  await expect(tileValue(adminPage, '7-day retention')).toHaveText(
    formatPercent(thirty.headline.sevenDayRetentionPct),
    WAIT,
  )

  // --- the period drawer: keyboard opens it, presets change the range.
  const periodHit = periodButton('Last 30 days')
  await periodHit.focus()
  await adminPage.keyboard.press('Enter')
  const dialog = adminPage.getByRole('dialog', { name: /^Analytics \u00b7 / })
  await expect(dialog).toBeVisible(WAIT)
  await expect(inGroup(dialog, 'Period presets', 'Last 30 days')).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(dialog.getByText(/Reporting days follow Asia\/Dhaka \(UTC\+6\)/)).toBeVisible(WAIT)

  const weekPreset = inGroup(dialog, 'Period presets', 'Last 7 days')
  await weekPreset.focus()
  await adminPage.keyboard.press('Enter')
  await expect(periodButton('Last 7 days')).toBeVisible(WAIT)
  await expect(weekPreset).toHaveAttribute('aria-pressed', 'true')
  const week = await getAnalytics(adminCtx.request, '?preset=7d')
  expect(week.range.days).toBe(7)
  expect(week.range.to).toBe(dhakaDay())
  await expect(tileValue(adminPage, 'Daily active')).toHaveText(
    formatCount(week.headline.dailyActive),
    WAIT,
  )
  await expect(tileValue(adminPage, 'New members')).toHaveText(
    formatCount(week.headline.newMembers),
    WAIT,
  )

  // --- custom range: one Dhaka day (today).
  const today = dhakaDay()
  const expectedLabel = `${shortDay(today)} \u2013 ${shortDay(today)}`
  await dialog.getByLabel('From', { exact: true }).fill(today)
  await dialog.getByLabel('To', { exact: true }).fill(today)
  await dialog.getByRole('button', { name: 'Apply range', exact: true }).click()
  await expect(periodButton(expectedLabel)).toBeVisible(WAIT)
  const custom = await getAnalytics(adminCtx.request, `?from=${today}&to=${today}`)
  expect(custom.range).toMatchObject({ preset: 'custom', from: today, to: today, days: 1 })
  await expect(tileValue(adminPage, 'New members')).toHaveText(
    formatCount(custom.headline.newMembers),
    WAIT,
  )
  // This spec just submitted one feedback and signed up two members today.
  expect(custom.headline.newMembers).toBeGreaterThanOrEqual(1)

  // --- a reversed range is refused next to the picker; the last good period stays.
  await dialog.getByLabel('From', { exact: true }).fill(addDays(today, 1))
  await dialog.getByLabel('To', { exact: true }).fill(today)
  await dialog.getByRole('button', { name: 'Apply range', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText(
    'The start date must be on or before the end date.',
    WAIT,
  )
  await expect(periodButton(expectedLabel)).toBeVisible(WAIT)

  // --- retention tab: cohort table and headline math notes are reachable.
  const analyticsTabs = dialog.getByRole('group', { name: 'Analytics details', exact: true })
  const retentionTab = analyticsTabs.getByRole('button', { name: 'Retention', exact: true })
  await retentionTab.focus()
  await adminPage.keyboard.press('Enter')
  await expect(retentionTab).toHaveAttribute('aria-pressed', 'true')
  await expect(
    dialog.getByRole('heading', { name: 'Cohorts by signup week', exact: true }),
  ).toBeVisible(WAIT)
  const cohortRows = dialog
    .getByRole('region', {
      name: 'Member cohort retention by signup week (Monday, Asia/Dhaka)',
    })
    .locator('tbody tr')
  expect(await cohortRows.count()).toBeGreaterThanOrEqual(1)

  // --- data quality tab: every source is listed with its status.
  const qualityTab = analyticsTabs.getByRole('button', { name: 'Data quality', exact: true })
  await qualityTab.focus()
  await adminPage.keyboard.press('Enter')
  await expect(qualityTab).toHaveAttribute('aria-pressed', 'true')
  const sources = dialog.getByRole('list', { name: 'Data sources' })
  await expect(sources.locator('li')).toHaveCount(8)
  await expect(
    dialog.getByRole('heading', { name: 'Profile reconciliation', exact: true }),
  ).toBeVisible(WAIT)

  // Close the drawer with the keyboard.
  await adminPage.keyboard.press('Escape')
  await expect(dialog).toBeHidden(WAIT)

  // --- API copy for invalid ranges (server-side validation, no UI filter).
  const yesterday = addDays(today, -1)
  const invalid: Array<{ query: string; message: string }> = [
    { query: `?from=${addDays(today, -3)}`, message: 'Choose both a start date and an end date.' },
    {
      query: `?from=${today}&to=${yesterday}`,
      message: 'The start date must be on or before the end date.',
    },
    {
      query: `?from=${today}&to=${addDays(today, 1)}`,
      message: 'The end date cannot be in the future.',
    },
    {
      query: '?from=2026-02-30&to=2026-03-01',
      message: 'Dates must be real calendar days (YYYY-MM-DD).',
    },
    {
      query: `?from=${addDays(today, -92)}&to=${today}`,
      message: 'Choose a range of 92 days or fewer.',
    },
    { query: '?preset=year', message: 'Check the date range and try again.' },
    { query: '?preset=7d&extra=1', message: 'Check the date range and try again.' },
  ]
  for (const item of invalid) {
    const response = await adminCtx.request.get(`${BASE_URL}/api/admin/analytics${item.query}`)
    expect(response.status(), `${item.query}: ${await response.text()}`).toBe(400)
    const body = await jsonOf<{ error?: { code?: string; message?: string } }>(response)
    expect(body.error?.code, item.query).toBe('VALIDATION_ERROR')
    expect(body.error?.message, item.query).toBe(item.message)
  }
  // The longest accepted custom range is 92 days.
  const longest = await getAnalytics(adminCtx.request, `?from=${addDays(today, -91)}&to=${today}`)
  expect(longest.range.days).toBe(92)

  expect(adminErrors).toEqual([])
})
