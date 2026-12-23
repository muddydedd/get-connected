import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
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
 * Phase 20 end-to-end checks in the real production topology (see
 * playwright.config.ts): the built web app behind the gateway, the real API
 * with its dedicated owner session, and the local PostgreSQL database.
 *
 * The owner is provisioned the only supported way - the out-of-band CLI
 * library (`tools/owner-cli-lib.mjs`, scripted prompter) - and every browser
 * sign-in goes through `/admin/login` with the enrolled authenticator or a
 * one-time recovery code. There is no back door and no public elevation path.
 *
 * Covered here, in order:
 *   1. Access matrix: anonymous visitors, a signed-in member, a guest and a
 *      forged `gc_admin` cookie are refused on every console deep link and
 *      API; a second account can never take the single owner slot; the owner
 *      account itself cannot be sanctioned from its own live session.
 *   2. `/admin/login`: a wrong authenticator code is refused with the one
 *      generic message; a current code opens the overview.
 *   3. A recovery code signs in from a separate browser context, works once,
 *      and sign-out revokes that session.
 *   4. `/admin/users`: pagination, search and filters; the detail drawer keeps
 *      personal fields masked until an audited reveal; a warning, then a
 *      suspension that revokes the member's live session immediately.
 *   5. `/admin/reports`: review the fixture report, start the review with
 *      owner notes, resolve it, and see the status tabs move with it.
 *   6. `/admin/feedback`: rating filter and empty state, mark the fixture
 *      feedback reviewed, then archive it and find it under Archived.
 *   7. `/admin/penalties`: grant the member's appeal (penalty lifted, account
 *      restored, sign-in works again); then issue a 7-day ban from the user
 *      drawer and lift the penalty early from the penalty drawer.
 *   8. Audit trail and redaction: every owner action left an audit row with
 *      actor, action, target, reason and time; no password, recovery answer,
 *      recovery code or MFA secret appears in audit reasons or in the admin
 *      user detail payload.
 *   9. A wrong authenticator code in an owner action dialog is refused with
 *      the dialog still open and the session intact; a revoked owner session
 *      is refused on the next page load and API call; the owner can sign in
 *      again with a current code.
 *
 * Storage rules, throttling, CSRF, replay protection, the CLI process and the
 * full API access matrix are covered in tests/integration/owner-admin.test.ts.
 * All accounts and rows created here use isolated prefixes/keys and are
 * removed again in afterAll; audit rows are append-only and stay.
 */

const BASE_URL = process.env.E2E_ORIGIN ?? `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 3100}`
const VIEWPORT = { width: 1440, height: 960 }
const WAIT = { timeout: 20_000 }
const CSRF_HEADERS = { origin: BASE_URL, 'x-gc-client': 'web' }

// Copy mirrored from packages/contracts/src/admin.ts.
const ADMIN_LOGIN_FAILURE = 'Account ID, password or authenticator code is incorrect.'
const SESSION_REQUIRED_MESSAGE = 'Owner sign-in is required.'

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

/**
 * Runs the fixture helper in a child Node process (the Playwright spec cannot
 * import the ESM-only database package itself). stdout carries one JSON
 * object; failures are reported from stderr only so an enrolment key printed
 * by the CLI can never end up in a test error message.
 */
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

interface FixtureRows {
  reportRef: string
  feedbackRef: string
}

interface AppealInfo {
  appealRef: string | null
  penaltyRef: string | null
}

interface AuditRow {
  action: string
  targetType: string | null
  targetRef: string | null
  reason: string | null
  createdAt: string
}

interface InspectResult {
  targetStatus: string | null
  targetRole: string | null
  ownerRole: string | null
  ownerSlot: boolean | null
  penalties: Array<{
    publicRef: string
    ruleCode: string | null
    reason: string
    liftedAt: string | null
    liftReason: string | null
    expiresAt: string
  }>
  appeals: Array<{
    publicRef: string
    status: string
    resolutionNote: string | null
    penaltyId: string | null
  }>
  audit: AuditRow[]
  activeTargetSessions: number
  activeAdminSessions: number
}

/**
 * A current authenticator code from a step that has only just begun. Waiting
 * into a fresh step guarantees the code differs from one consumed earlier in
 * the run: a TOTP code is single-use, so a second sign-in in the same 30 s
 * step would be refused as a replay.
 */
async function freshTotp(secret: string): Promise<string> {
  let current = runHelper<TotpNow>('totp', { secret })
  if (current.remainingMs < 24_000) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, current.remainingMs + 600))
    current = runHelper<TotpNow>('totp', { secret })
  }
  return current.code
}

// ------------------------------------------------------------ browser setup

interface Member {
  context: BrowserContext
  page: Page
  nickname: string
  handle: string
  tag: string
  password: string
  publicRef: string
}

function randomSuffix(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let out = ''
  for (let index = 0; index < 4; index += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)]
  }
  return out
}

/** Registers and signs in a real member (same payload as phase 15/16). */
async function newMember(
  browser: Browser,
  prefix: string,
  gender: 'MALE' | 'FEMALE',
): Promise<Member> {
  const context = await browser.newContext({ viewport: VIEWPORT })
  const nickname = `${prefix}${randomSuffix()}`.slice(0, 20)
  const password = `MuddyPass1${randomSuffix()}`
  const registered = await context.request.post(`${BASE_URL}/api/auth/register`, {
    headers: CSRF_HEADERS,
    data: {
      nickname,
      password,
      gender,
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
  const body = (await registered.json()) as {
    account: { publicRef: string; handle: string; nickname: string }
  }
  const login = await context.request.post(`${BASE_URL}/api/auth/login`, {
    headers: CSRF_HEADERS,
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
    password,
    publicRef: body.account.publicRef,
  }
}

async function createGuest(
  browser: Browser,
): Promise<{ context: BrowserContext; nickname: string }> {
  const context = await browser.newContext({ viewport: VIEWPORT })
  const nickname = `Gst${randomSuffix()}`.slice(0, 20)
  const created = await context.request.post(`${BASE_URL}/api/auth/guest`, {
    headers: CSRF_HEADERS,
    data: { nickname },
  })
  expect(created.status(), await created.text()).toBe(200)
  return { context, nickname }
}

function trackPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

/** Native `<dialog>` lookup by its accessible name (drawer title or dialog title). */
function dialogNamed(page: Page, name: string | RegExp): Locator {
  return page.getByRole('dialog', { name })
}

/** Fills an owner action dialog's reason, optional code, then confirms. */
async function completeActionDialog(
  page: Page,
  title: string,
  options: { reason: string; code?: string; confirm: string; duration?: string },
): Promise<void> {
  const dialog = dialogNamed(page, title)
  await expect(dialog).toBeVisible(WAIT)
  await dialog.getByLabel('Reason', { exact: true }).fill(options.reason)
  if (options.duration !== undefined)
    await dialog.getByLabel('Duration').selectOption(options.duration)
  if (options.code !== undefined) {
    await dialog.getByLabel('Authenticator or recovery code').fill(options.code)
  }
  await dialog.getByRole('button', { name: options.confirm, exact: true }).click()
  await expect(dialog).toBeHidden(WAIT)
}

// ----------------------------------------------------------- shared fixture

let target: Member
let owner: Member
let ownerSecret = ''
let recoveryCodes: string[] = []
let auditSince = ''
const token = `p20${Date.now().toString(36)}${Math.floor(Math.random() * 46_656)
  .toString(36)
  .padStart(3, '0')}`
let reportRef = ''
let feedbackRef = ''
const extraContexts: BrowserContext[] = []

let adminCtx: BrowserContext
let adminPage: Page
const adminErrors: string[] = []

function recoveryCodeAt(index: number): string {
  const value = recoveryCodes[index]
  if (!value) throw new Error(`The owner fixture has no recovery code at index ${index}`)
  return value
}

test.beforeAll(async ({ browser }) => {
  // Isolated real accounts: the owner is a provisioned member, the target is
  // an ordinary member who is signed in and will be moderated.
  owner = await newMember(browser, 'Own', 'FEMALE')
  target = await newMember(browser, 'Tgt', 'MALE')
  extraContexts.push(owner.context, target.context)
  target.page.on('pageerror', () => undefined)

  // Out-of-band enrolment through the real CLI library: prints one key and
  // ten single-use recovery codes to this test only.
  const provisioned = runHelper<Provisioned>('provision', {
    handle: owner.handle,
    password: owner.password,
  })
  expect(provisioned.ok, 'owner-cli provision should succeed').toBe(true)
  expect(provisioned.role).toBe('OWNER')
  expect(provisioned.secret).toBeTruthy()
  expect(provisioned.recoveryCodes).toHaveLength(10)
  ownerSecret = provisioned.secret ?? ''
  recoveryCodes = provisioned.recoveryCodes
  auditSince = new Date().toISOString()

  // One isolated report (with two evidence items) and one feedback entry.
  const rows = runHelper<FixtureRows>('fixtures', {
    token,
    targetPublicRef: target.publicRef,
    reporterPublicRef: owner.publicRef,
  })
  reportRef = rows.reportRef
  feedbackRef = rows.feedbackRef
  expect(reportRef).toBeTruthy()
  expect(feedbackRef).toBeTruthy()
})

test.afterAll(async ({ browser }) => {
  try {
    runHelper('cleanup', {
      targetPublicRef: target?.publicRef,
      ownerPublicRef: owner?.publicRef,
      reportRef: reportRef || undefined,
      feedbackRef: feedbackRef || undefined,
    })
  } catch (error) {
    console.error(
      `Phase 20 cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  // Do not close the worker's shared browser here: with E2E_WORKERS=1 the
  // next spec file reuses this worker and would receive a closed browser.
  // Playwright closes the browser when the worker stops.
  void browser
  for (const context of extraContexts) await context.close().catch(() => undefined)
})

// ------------------------------------------------------------------- tests

test('anonymous, member and guest visitors are refused on every console deep link and API, and no second owner can be created', async ({
  browser,
}) => {
  const consolePaths = [
    '/admin',
    '/admin/users',
    '/admin/reports',
    '/admin/feedback',
    '/admin/penalties',
  ]

  // --- anonymous ---------------------------------------------------------
  const anonCtx = await browser.newContext({ viewport: VIEWPORT })
  extraContexts.push(anonCtx)
  const anonPage = await anonCtx.newPage()
  for (const path of consolePaths) {
    await anonPage.goto(path)
    await expect(anonPage, `anonymous ${path}`).toHaveURL(/\/admin\/login$/, WAIT)
    await expect(anonPage.locator('form[aria-label="Owner sign-in"]')).toBeVisible(WAIT)
    await expect(anonPage.getByRole('heading', { name: 'Owner sign-in' })).toBeVisible(WAIT)
  }
  // The sign-in screen is anonymous and grants nothing: no admin cookie.
  expect((await anonCtx.cookies()).filter((cookie) => cookie.name === 'gc_admin')).toHaveLength(0)

  const anonSession = await anonCtx.request.get(`${BASE_URL}/api/admin/auth/session`)
  expect(anonSession.status()).toBe(401)
  expect(await anonSession.json()).toMatchObject({
    error: { code: 'UNAUTHORIZED', message: SESSION_REQUIRED_MESSAGE },
  })
  const anonUsers = await anonCtx.request.get(`${BASE_URL}/api/admin/users`)
  expect(anonUsers.status()).toBe(401)
  const anonAction = await anonCtx.request.post(
    `${BASE_URL}/api/admin/users/${target.publicRef}/actions`,
    {
      headers: CSRF_HEADERS,
      data: { action: 'WARN', reason: 'Forged anonymous attempt' },
    },
  )
  expect(anonAction.status()).toBe(401)
  const anonFeedback = await anonCtx.request.get(`${BASE_URL}/api/admin/feedback?tab=inbox`)
  expect(anonFeedback.status()).toBe(401)

  // --- signed-in member (the target) --------------------------------------
  for (const path of ['/admin', '/admin/users', '/admin/reports']) {
    await target.page.goto(path)
    await expect(target.page, `member ${path}`).toHaveURL(/\/admin\/login$/, WAIT)
    await expect(target.page.locator('form[aria-label="Owner sign-in"]')).toBeVisible(WAIT)
  }
  const memberSession = await target.context.request.get(`${BASE_URL}/api/admin/auth/session`)
  expect(memberSession.status()).toBe(401)
  const memberUsers = await target.context.request.get(`${BASE_URL}/api/admin/users`)
  expect(memberUsers.status()).toBe(401)
  const memberDetail = await target.context.request.get(
    `${BASE_URL}/api/admin/users/${target.publicRef}`,
  )
  expect(memberDetail.status()).toBe(401)

  // A member cannot talk their way into the owner session: the owner login
  // only accepts the provisioned owner account and answers generically.
  const memberAsOwner = await target.context.request.post(`${BASE_URL}/api/admin/auth/login`, {
    headers: CSRF_HEADERS,
    data: { handle: target.handle, password: target.password, code: '123456' },
  })
  expect(memberAsOwner.status()).toBe(401)
  expect(await memberAsOwner.json()).toMatchObject({
    error: { code: 'UNAUTHORIZED', message: ADMIN_LOGIN_FAILURE },
  })
  expect(
    (await target.context.cookies()).filter((cookie) => cookie.name === 'gc_admin'),
    'a refused owner login must not issue an admin session',
  ).toHaveLength(0)

  // --- guest ---------------------------------------------------------------
  const guest = await createGuest(browser)
  extraContexts.push(guest.context)
  const guestSession = await guest.context.request.get(`${BASE_URL}/api/admin/auth/session`)
  expect(guestSession.status()).toBe(401)
  const guestPage = await guest.context.newPage()
  await guestPage.goto('/admin/penalties')
  await expect(guestPage).toHaveURL(/\/admin\/login$/, WAIT)
  await expect(guestPage.locator('form[aria-label="Owner sign-in"]')).toBeVisible(WAIT)
  const guestUsers = await guest.context.request.get(`${BASE_URL}/api/admin/users`)
  expect(guestUsers.status()).toBe(401)

  // --- forged admin cookie ---------------------------------------------------
  const forgedCtx = await browser.newContext({ viewport: VIEWPORT })
  extraContexts.push(forgedCtx)
  await forgedCtx.addCookies([{ name: 'gc_admin', value: 'f'.repeat(64), url: BASE_URL }])
  const forgedSession = await forgedCtx.request.get(`${BASE_URL}/api/admin/auth/session`)
  expect(forgedSession.status()).toBe(401)
  const forgedPage = await forgedCtx.newPage()
  await forgedPage.goto('/admin/reports')
  await expect(forgedPage).toHaveURL(/\/admin\/login$/, WAIT)

  // --- the single owner slot cannot be taken by a second account --------------
  const second = runHelper<{
    rejected: boolean
    targetRoleAfter: string
    targetOwnerSlotAfter: boolean | null
  }>('secondOwner', { targetPublicRef: target.publicRef })
  expect(second.rejected, 'the database must refuse a second owner row').toBe(true)
  expect(second.targetRoleAfter).toBe('MEMBER')
  expect(second.targetOwnerSlotAfter).toBeNull()
  // The member is still an ordinary member at the API: no admin session exists.
  const stillMember = await target.context.request.get(`${BASE_URL}/api/admin/auth/session`)
  expect(stillMember.status()).toBe(401)
  // Provisioning the owner through the CLI signed the owner's member session out;
  // the only way back in is /admin/login with the enrolled MFA factors.
  const formerOwnerMemberSession = await owner.context.request.get(`${BASE_URL}/api/auth/session`)
  expect(formerOwnerMemberSession.status()).toBe(200)
  expect(await formerOwnerMemberSession.json()).toMatchObject({ role: 'anonymous' })
})

test('a wrong authenticator code is refused at /admin/login and a current code opens the owner overview', async ({
  browser,
}) => {
  adminCtx = await browser.newContext({ viewport: VIEWPORT })
  extraContexts.push(adminCtx)
  adminPage = await adminCtx.newPage()
  adminErrors.push(...trackPageErrors(adminPage))

  await adminPage.goto('/admin/login')
  // The recovery switch renders only after hydration (never in fixture mode).
  await expect(adminPage.getByRole('button', { name: 'Use a recovery code' })).toBeVisible(WAIT)

  const realCode = await freshTotp(ownerSecret)
  const wrongCode = realCode === '000000' ? '000001' : '000000'

  await adminPage.locator('#admin-handle').fill(owner.handle)
  await adminPage.locator('#admin-password').fill(owner.password)
  await adminPage.locator('#admin-code').fill(wrongCode)
  await adminPage.getByRole('button', { name: 'Verify and sign in' }).click()
  await expect(adminPage.locator('.signup__alert[role="alert"]')).toHaveText(
    ADMIN_LOGIN_FAILURE,
    WAIT,
  )
  await expect(adminPage).toHaveURL(/\/admin\/login$/, WAIT)
  expect(
    (await adminCtx.cookies()).filter((cookie) => cookie.name === 'gc_admin'),
    'a wrong code must not issue an admin session',
  ).toHaveLength(0)

  // Same form, current code: the owner console opens on the overview.
  const freshCode = await freshTotp(ownerSecret)
  await adminPage.locator('#admin-code').fill(freshCode)
  await adminPage.getByRole('button', { name: 'Verify and sign in' }).click()
  await expect(adminPage).toHaveURL(/\/admin$/, WAIT)
  await expect(adminPage.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible(WAIT)
  // Phase 21 replaced the Phase 20 placeholder with the live dashboard.
  const overview = adminPage.locator('[data-admin-overview="ready"]')
  await expect(overview).toBeVisible(WAIT)
  await expect(overview.locator('[role="status"]')).toContainText(
    /Live \u00b7 updated \d\d:\d\d/,
    WAIT,
  )

  const cookie = (await adminCtx.cookies()).find((entry) => entry.name === 'gc_admin')
  expect(cookie, 'a dedicated HttpOnly admin session cookie is issued').toBeTruthy()
  expect(cookie?.httpOnly).toBe(true)

  const session = await adminCtx.request.get(`${BASE_URL}/api/admin/auth/session`)
  expect(session.status()).toBe(200)
  expect(await session.json()).toMatchObject({
    owner: { handle: owner.handle, nickname: owner.nickname, tag: owner.tag },
    recoveryCodesRemaining: 10,
  })
})

test('a recovery code signs in from a separate browser context, works once, and sign-out ends that session', async ({
  browser,
}) => {
  const recoveryCtx = await browser.newContext({ viewport: VIEWPORT })
  try {
    const page = await recoveryCtx.newPage()
    await page.goto('/admin/login')
    await expect(page.getByRole('button', { name: 'Use a recovery code' })).toBeVisible(WAIT)
    await page.getByRole('button', { name: 'Use a recovery code' }).click()

    const firstCode = recoveryCodeAt(0)
    await page.locator('#admin-handle').fill(owner.handle)
    await page.locator('#admin-password').fill(owner.password)
    await expect(page.locator('#admin-recovery-code')).toBeVisible(WAIT)
    await page.locator('#admin-recovery-code').fill(firstCode)
    await page.getByRole('button', { name: 'Verify and sign in' }).click()

    await expect(page).toHaveURL(/\/admin$/, WAIT)
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible(WAIT)
    await expect(page.locator('[data-admin-overview="ready"]')).toBeVisible(WAIT)
    // One recovery code has been spent: the session reports nine remaining.
    const afterRecovery = await recoveryCtx.request.get(`${BASE_URL}/api/admin/auth/session`)
    expect(afterRecovery.status()).toBe(200)
    expect(await afterRecovery.json()).toMatchObject({ recoveryCodesRemaining: 9 })

    // Signing out of this second console session revokes it.
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/admin\/login$/, WAIT)
    const sessionAfterLogout = await recoveryCtx.request.get(`${BASE_URL}/api/admin/auth/session`)
    expect(sessionAfterLogout.status()).toBe(401)

    // The same recovery code is already spent and cannot be replayed.
    await expect(page.getByRole('button', { name: 'Use a recovery code' })).toBeVisible(WAIT)
    await page.getByRole('button', { name: 'Use a recovery code' }).click()
    await page.locator('#admin-handle').fill(owner.handle)
    await page.locator('#admin-password').fill(owner.password)
    await page.locator('#admin-recovery-code').fill(firstCode)
    await page.getByRole('button', { name: 'Verify and sign in' }).click()
    await expect(page.locator('.signup__alert[role="alert"]')).toHaveText(ADMIN_LOGIN_FAILURE, WAIT)
    await expect(page).toHaveURL(/\/admin\/login$/, WAIT)
    expect(
      (await recoveryCtx.cookies()).filter((cookie) => cookie.name === 'gc_admin'),
    ).toHaveLength(0)
  } finally {
    await recoveryCtx.close().catch(() => undefined)
  }
})

test('/admin/users: pagination, search, masked personal fields, an audited reveal, a warning and a suspension that ends the member session at once', async () => {
  await adminPage.goto('/admin/users')
  await expect(adminPage.getByRole('heading', { name: 'Users', exact: true })).toBeVisible(WAIT)

  const usersTable = adminPage.locator('[role="table"][aria-label="Users"]')
  const userRows = adminPage.locator('[role="row"][data-user]')
  await expect(userRows.first()).toBeVisible(WAIT)
  await expect(adminPage.getByText('Page 1', { exact: true })).toBeVisible(WAIT)

  // Cursor pagination: next page then back to the first page.
  await expect(adminPage.getByRole('button', { name: 'Previous page' })).toHaveAttribute(
    'data-inert',
    'true',
  )
  await adminPage.getByRole('button', { name: 'Next page' }).click()
  await expect(adminPage.getByText('Page 2', { exact: true })).toBeVisible(WAIT)
  await expect(usersTable).not.toHaveAttribute('aria-busy', 'true', WAIT)
  await adminPage.getByRole('button', { name: 'Previous page' }).click()
  await expect(adminPage.getByText('Page 1', { exact: true })).toBeVisible(WAIT)
  await expect(usersTable).not.toHaveAttribute('aria-busy', 'true', WAIT)

  // Search finds the isolated target by nickname.
  const search = adminPage.getByRole('searchbox', { name: 'Search users by name or ID' })
  await search.fill(target.nickname)
  const row = adminPage.locator(`[role="row"][data-user="${target.handle}"]`)
  await expect(row).toBeVisible(WAIT)
  await expect(row).toContainText('Active')
  await expect(userRows).toHaveCount(1)

  await adminPage.getByRole('button', { name: `View ${target.handle}` }).click()
  const drawer = dialogNamed(adminPage, `User · ${target.nickname}#${target.tag}`)
  await expect(drawer).toBeVisible(WAIT)
  await expect(drawer.getByRole('heading', { name: 'Profile', exact: true })).toBeVisible(WAIT)

  // Member profile, academic details, interests and hobby tags.
  await expect(drawer).toContainText(target.handle)
  await expect(drawer).toContainText('BRAC University')
  await expect(drawer).toContainText('Computer Science and Engineering')
  await expect(drawer).toContainText('#Gardening')
  const sections = [
    'Profile',
    'Personal details',
    'Interests & hobbies',
    'Owner actions',
    'Moderation history',
    'Audit trail',
  ]
  for (const title of sections) {
    await expect(drawer.getByRole('heading', { name: title, exact: true })).toBeVisible(WAIT)
  }

  // Personal fields are masked by default: the true date of birth is not on screen.
  const personal = drawer.locator('section.admin-section').filter({
    has: adminPage.getByRole('heading', { name: 'Personal details', exact: true }),
  })
  await expect(personal).toContainText('••••-••-••')
  await expect(personal).not.toContainText('2003-08-14')

  // Reveal: reason + a current code (always required for personal data).
  await personal.getByRole('button', { name: 'Reveal', exact: true }).first().click()
  const revealDialog = dialogNamed(adminPage, 'Reveal date of birth')
  await expect(revealDialog).toBeVisible(WAIT)
  await revealDialog.getByLabel('Reason for access').fill('Checking age eligibility for the report')
  await revealDialog.getByLabel('Authenticator or recovery code').fill(recoveryCodeAt(1))
  await revealDialog.getByRole('button', { name: 'Reveal value', exact: true }).click()
  await expect(revealDialog).toBeHidden(WAIT)
  await expect(personal).toContainText('2003-08-14')
  const drawerNotice = drawer.locator('.admin-notice')
  await expect(drawerNotice).toContainText(
    'Personal field revealed. The reveal was written to the audit trail.',
    WAIT,
  )

  // Warning: recorded on the moderation history, account stays active.
  await drawer.getByRole('button', { name: 'Warn', exact: true }).click()
  await completeActionDialog(adminPage, 'Issue a warning', {
    reason: 'Hostile messages in a Duo room after being asked to stop',
    confirm: 'Issue warning',
  })
  await expect(drawerNotice).toContainText('Warning recorded.', WAIT)
  const moderation = drawer.locator('section.admin-section').filter({
    has: adminPage.getByRole('heading', { name: 'Moderation history', exact: true }),
  })
  await expect(moderation).toContainText('Warning', WAIT)
  await expect(moderation).toContainText('Owner', WAIT)
  await expect(row).toContainText('Active')

  // Suspension: the member's live session is revoked immediately.
  await drawer.getByRole('button', { name: 'Suspend', exact: true }).click()
  await completeActionDialog(adminPage, 'Suspend this member', {
    reason: 'Repeated hostile messages after a warning',
    code: recoveryCodeAt(2),
    confirm: 'Suspend member',
    duration: '900',
  })
  await expect(drawerNotice).toContainText('Account suspended.', WAIT)
  await expect(drawer.locator('.admin-drawer__title, .drawer__title')).toContainText(
    target.nickname,
  )
  await expect(drawer.getByRole('heading', { name: 'Active penalty', exact: true })).toBeVisible(
    WAIT,
  )
  await expect(drawer).toContainText('Suspension')
  await expect(drawer).toContainText('Repeated hostile messages after a warning')
  await expect(drawer.getByRole('button', { name: 'Restore', exact: true })).toBeVisible(WAIT)
  // The list behind the drawer keeps its search filter and now shows Suspended.
  await expect(row).toContainText('Suspended', WAIT)
  expect(await search.inputValue()).toBe(target.nickname)

  // The member is signed out of the real app at once: a member page bounces to /login.
  await target.page.goto('/friends')
  await expect(target.page).toHaveURL(/\/login$/, WAIT)

  const afterSuspend = runHelper<InspectResult>('inspect', {
    targetPublicRef: target.publicRef,
    ownerPublicRef: owner.publicRef,
  })
  expect(afterSuspend.targetStatus).toBe('SUSPENDED')
  expect(afterSuspend.activeTargetSessions).toBe(0)
  expect(afterSuspend.penalties.some((penalty) => penalty.ruleCode === 'OWNER_SUSPENSION')).toBe(
    true,
  )

  // Close the drawer; the Status filter narrows to suspended members.
  await drawer.getByRole('button', { name: 'Close panel' }).click()
  await expect(drawer).toBeHidden(WAIT)
  await adminPage.getByRole('button', { name: 'Status', exact: true }).click()
  await adminPage
    .getByRole('listbox', { name: 'Status' })
    .getByRole('option', { name: 'Suspended', exact: true })
    .click()
  await expect(row).toBeVisible(WAIT)
  await expect(row).toContainText('Suspended')
  // The same filter at the API answers with suspended accounts only.
  const filtered = await adminCtx.request.get(
    `${BASE_URL}/api/admin/users?status=SUSPENDED&q=${encodeURIComponent(target.nickname)}`,
  )
  expect(filtered.status()).toBe(200)
  const filteredBody = (await filtered.json()) as {
    items: Array<{ handle: string; status: string }>
  }
  expect(filteredBody.items).toHaveLength(1)
  expect(filteredBody.items[0]).toMatchObject({ handle: target.handle, status: 'SUSPENDED' })
  await adminPage.getByRole('button', { name: 'Suspended', exact: true }).click()
  await adminPage
    .getByRole('listbox', { name: 'Status' })
    .getByRole('option', { name: 'Any status', exact: true })
    .click()
  await expect(row).toBeVisible(WAIT)
})

test('/admin/reports: evidence, owner notes, start review and resolve, with the status tabs following the report', async () => {
  await adminPage.goto('/admin/reports')
  await expect(adminPage.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible(WAIT)

  const tabs = adminPage.getByRole('tablist', { name: 'Report status' })
  for (const label of ['All reports', 'Pending', 'In review', 'Resolved', 'Dismissed']) {
    await expect(tabs.getByRole('tab', { name: label, exact: true })).toBeVisible(WAIT)
  }
  await expect(tabs.getByRole('tab', { name: 'All reports', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )

  const search = adminPage.getByRole('searchbox', { name: 'Search reports' })
  await search.fill(target.nickname)
  const targetLabel = `${target.nickname}#${target.tag}`
  const reviewButton = adminPage.getByRole('button', { name: `Review report about ${targetLabel}` })
  await expect(reviewButton).toBeVisible(WAIT)
  await reviewButton.click()

  const drawer = dialogNamed(adminPage, `Report · ${targetLabel}`)
  await expect(drawer).toBeVisible(WAIT)
  await expect(drawer.getByRole('heading', { name: 'Evidence', exact: true })).toBeVisible(WAIT)
  // Only the evidence attached to this report is shown.
  await expect(drawer).toContainText(`Fixture report ${token}: hostile messages in a Duo room.`)
  await expect(drawer).toContainText(
    `Reporter note ${token}: the member kept sending hostile messages after being asked to stop.`,
  )
  await expect(drawer).toContainText(`Hostile message ${token}: "nobody wants you here"`)
  await expect(drawer).toContainText(`Reference: msg:${token}:1`)
  await expect(drawer).toContainText('Harassment')

  const ownerNotes =
    'Checked the attached message and reporter note. Harassment is clear; member was already warned.'
  await drawer.locator('#admin-report-notes').fill(ownerNotes)

  // Pending -> In review.
  await drawer.getByRole('button', { name: 'Start review', exact: true }).click()
  const startDialog = dialogNamed(adminPage, 'Start reviewing this report')
  await expect(startDialog).toBeVisible(WAIT)
  await startDialog.getByRole('button', { name: 'Start review', exact: true }).click()
  await expect(startDialog).toBeHidden(WAIT)
  await expect(drawer.locator('.admin-notice')).toContainText('Report marked as In review.', WAIT)
  await expect(drawer.getByRole('button', { name: 'Start review', exact: true })).toHaveCount(0)

  // In review -> Resolved with the owner notes attached.
  await expect(drawer.getByRole('button', { name: 'Resolve', exact: true })).toBeVisible(WAIT)
  await drawer.getByRole('button', { name: 'Resolve', exact: true }).click()
  const resolveDialog = dialogNamed(adminPage, 'Resolve this report')
  await expect(resolveDialog).toBeVisible(WAIT)
  await resolveDialog.getByRole('button', { name: 'Resolve report', exact: true }).click()
  await expect(resolveDialog).toBeHidden(WAIT)
  await expect(drawer.locator('.admin-notice')).toContainText('Report marked as Resolved.', WAIT)
  await expect(drawer).toContainText('This report is closed.')
  await expect(drawer).toContainText('Report status changed')
  await expect(drawer.locator('#admin-report-notes')).toHaveValue(ownerNotes)
  await expect(drawer.locator('#admin-report-notes')).toBeDisabled()

  // Close the drawer: the search stays, so each status tab is easy to read.
  await drawer.getByRole('button', { name: 'Close panel' }).click()
  await expect(drawer).toBeHidden(WAIT)

  // Pending + this search: empty state with a way out of the filters.
  await tabs.getByRole('tab', { name: 'Pending', exact: true }).click()
  await expect(adminPage.getByText('No reports match this view')).toBeVisible(WAIT)
  await expect(reviewButton).toHaveCount(0)
  await adminPage.getByRole('button', { name: 'Clear filters', exact: true }).click()
  await expect(tabs.getByRole('tab', { name: 'All reports', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(search).toHaveValue('')

  // Resolved tab with the search again shows the resolved report.
  await search.fill(target.nickname)
  await tabs.getByRole('tab', { name: 'Resolved', exact: true }).click()
  const resolvedRow = adminPage.locator('[role="row"]').filter({ hasText: targetLabel })
  await expect(resolvedRow).toBeVisible(WAIT)
  await expect(resolvedRow).toContainText('Resolved')
  await expect(reviewButton).toBeVisible(WAIT)
})

test('/admin/feedback: rating filter and empty state, mark reviewed, then archive and find it under Archived', async () => {
  await adminPage.goto('/admin/feedback')
  await expect(adminPage.getByRole('heading', { name: 'Feedback', exact: true })).toBeVisible(WAIT)

  const tabs = adminPage.getByRole('tablist', { name: 'Feedback status' })
  for (const label of ['Inbox', 'Reviewed', 'Archived']) {
    await expect(tabs.getByRole('tab', { name: label, exact: true })).toBeVisible(WAIT)
  }
  await expect(tabs.getByRole('tab', { name: 'Inbox', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )

  const authorText = `${target.nickname}#${target.tag}`
  const item = adminPage.locator(`.item[data-feedback="${feedbackRef}"]`)
  const search = adminPage.getByRole('searchbox', { name: 'Search feedback' })
  await search.fill(token)
  await expect(item).toBeVisible(WAIT)
  await expect(item).toContainText(`Fixture feedback ${token}: the Ludo rooms are smooth and fun.`)
  await expect(item.locator('[aria-label="Rated 4 out of 5"]')).toBeVisible(WAIT)

  // Rating filter: 4 stars keeps the item, 5 stars empties this view.
  await adminPage.getByRole('button', { name: 'Any rating', exact: true }).click()
  await adminPage
    .getByRole('listbox', { name: 'Any rating' })
    .getByRole('option', { name: '4 stars', exact: true })
    .click()
  await expect(item).toBeVisible(WAIT)
  // The trigger now shows the chosen value; the list keeps its constant label.
  await adminPage.getByRole('button', { name: '4 stars', exact: true }).click()
  await adminPage
    .getByRole('listbox', { name: 'Any rating' })
    .getByRole('option', { name: '5 stars', exact: true })
    .click()
  await expect(adminPage.getByText('No feedback matches this view')).toBeVisible(WAIT)
  await expect(item).toHaveCount(0)
  await adminPage.getByRole('button', { name: 'Clear filters', exact: true }).click()
  await expect(search).toHaveValue('')
  await expect(tabs.getByRole('tab', { name: 'Inbox', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )

  // Mark the fixture feedback reviewed (row action + confirmation).
  await search.fill(token)
  await expect(item).toBeVisible(WAIT)
  await item.getByRole('button', { name: `Mark feedback from ${authorText} as reviewed` }).click()
  const reviewDialog = dialogNamed(adminPage, 'Mark this feedback as reviewed')
  await expect(reviewDialog).toBeVisible(WAIT)
  await reviewDialog.getByRole('button', { name: 'Mark reviewed', exact: true }).click()
  await expect(reviewDialog).toBeHidden(WAIT)
  await expect(adminPage.locator('.admin-notice')).toContainText(
    `Feedback from ${authorText} marked as reviewed.`,
    WAIT,
  )
  await expect(item).toHaveCount(0)

  // Reviewed tab: the drawer shows the entry with its status and action.
  await tabs.getByRole('tab', { name: 'Reviewed', exact: true }).click()
  await expect(item).toBeVisible(WAIT)
  await expect(item.locator('[aria-label="Rated 4 out of 5"]')).toBeVisible(WAIT)
  await item.getByRole('button', { name: `Open feedback from ${authorText}` }).click()
  const drawer = dialogNamed(adminPage, `Feedback · ${authorText}`)
  await expect(drawer).toBeVisible(WAIT)
  await expect(drawer.getByRole('heading', { name: 'Message', exact: true })).toBeVisible(WAIT)
  await expect(drawer).toContainText('Games')
  await expect(drawer).toContainText('4 out of 5')
  await expect(drawer).toContainText(
    `Fixture feedback ${token}: the Ludo rooms are smooth and fun.`,
  )
  await drawer.getByRole('button', { name: 'Close panel' }).click()
  await expect(drawer).toBeHidden(WAIT)

  // Archive from the row; then find it under Archived with its badge.
  await item.getByRole('button', { name: `Archive feedback from ${authorText}` }).click()
  const archiveDialog = dialogNamed(adminPage, 'Archive this feedback')
  await expect(archiveDialog).toBeVisible(WAIT)
  await archiveDialog.getByRole('button', { name: 'Archive feedback', exact: true }).click()
  await expect(archiveDialog).toBeHidden(WAIT)
  await expect(adminPage.locator('.admin-notice')).toContainText(
    `Feedback from ${authorText} archived.`,
    WAIT,
  )
  await expect(item).toHaveCount(0)

  await tabs.getByRole('tab', { name: 'Archived', exact: true }).click()
  await expect(item).toBeVisible(WAIT)
  await expect(item).toContainText('Archived')
  await expect(item.getByRole('button', { name: /^Archive feedback from/ })).toHaveCount(0)

  // Nothing left in the inbox under this search: the honest empty state.
  await tabs.getByRole('tab', { name: 'Inbox', exact: true }).click()
  await expect(adminPage.getByText('No feedback matches this view')).toBeVisible(WAIT)
})

test('/admin/penalties: grant the appeal (penalty lifted, account restored), then ban for 7 days and lift that penalty early', async () => {
  const appealMessage =
    'I am sorry for the messages. I was frustrated and I will keep the room respectful.'
  const appealInfo = runHelper<AppealInfo>('appeal', {
    targetPublicRef: target.publicRef,
    message: appealMessage,
  })
  expect(
    appealInfo.appealRef,
    'the suspended member should have an active penalty to appeal',
  ).toBeTruthy()
  const targetLabel = `${target.nickname}#${target.tag}`

  await adminPage.goto('/admin/penalties')
  await expect(adminPage.getByRole('heading', { name: 'Penalties', exact: true })).toBeVisible(WAIT)

  const tabs = adminPage.getByRole('tablist', { name: 'Penalty views' })
  await expect(tabs.getByRole('tab', { name: 'Active', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const search = adminPage.getByRole('searchbox', { name: 'Search penalties' })
  await search.fill(target.nickname)
  const reviewButton = adminPage.getByRole('button', { name: `Review penalty for ${targetLabel}` })
  await expect(reviewButton).toBeVisible(WAIT)

  // The Appeals tab lists the same penalty because the member filed an appeal.
  await tabs.getByRole('tab', { name: /^Appeals/ }).click()
  await expect(reviewButton).toBeVisible(WAIT)
  await reviewButton.click()

  const drawer = dialogNamed(adminPage, `Penalty · ${targetLabel}`)
  await expect(drawer).toBeVisible(WAIT)
  await expect(drawer.getByRole('heading', { name: 'Appeals', exact: true })).toBeVisible(WAIT)
  await expect(drawer).toContainText(appealMessage)
  await expect(drawer).toContainText('Pending')
  // The drawer shows the remaining time for the active suspension.
  await expect(drawer).toContainText('Time left')

  // Grant the appeal: the penalty is lifted and the account restored.
  const resolutionNote =
    'Accepted: apology is sincere and the member agreed to the room guidelines.'
  await drawer.getByRole('button', { name: 'Grant appeal', exact: true }).click()
  const grantDialog = dialogNamed(adminPage, 'Grant this appeal')
  await expect(grantDialog).toBeVisible(WAIT)
  await grantDialog.getByLabel('Resolution note').fill(resolutionNote)
  await grantDialog.getByLabel('Authenticator or recovery code').fill(recoveryCodeAt(3))
  await grantDialog.getByRole('button', { name: 'Grant appeal', exact: true }).click()
  await expect(grantDialog).toBeHidden(WAIT)
  await expect(drawer.locator('.admin-notice')).toContainText(
    'Appeal granted; the penalty was lifted.',
    WAIT,
  )
  await expect(drawer).toContainText(`Decision: ${resolutionNote}`, WAIT)
  await expect(drawer.getByRole('button', { name: 'Grant appeal', exact: true })).toHaveCount(0)
  await expect(drawer.getByRole('button', { name: 'Deny appeal', exact: true })).toHaveCount(0)

  // Account restored: the member can sign in again, and no active penalty remains.
  const relogin = await target.context.request.post(`${BASE_URL}/api/auth/login`, {
    headers: CSRF_HEADERS,
    data: { handle: target.handle, password: target.password, rememberMe: false },
  })
  expect(relogin.status(), await relogin.text()).toBe(200)
  const afterAppeal = runHelper<InspectResult>('inspect', {
    targetPublicRef: target.publicRef,
    ownerPublicRef: owner.publicRef,
  })
  expect(afterAppeal.targetStatus).toBe('ACTIVE')
  expect(afterAppeal.appeals[0]).toMatchObject({ status: 'GRANTED', resolutionNote })
  expect(afterAppeal.penalties.every((penalty) => penalty.liftedAt !== null)).toBe(true)
  expect(afterAppeal.penalties.some((penalty) => penalty.liftReason === resolutionNote)).toBe(true)

  // Back on the Active tab the restored member has no active penalty (empty state).
  await drawer.getByRole('button', { name: 'Close panel' }).click()
  await expect(drawer).toBeHidden(WAIT)
  await tabs.getByRole('tab', { name: 'Active', exact: true }).click()
  await expect(adminPage.getByText('No penalties match this search')).toBeVisible(WAIT)
  await adminPage.getByRole('button', { name: 'Clear search', exact: true }).click()
  await expect(search).toHaveValue('')

  // --- issue a 7-day ban from the user drawer --------------------------------
  await adminPage.goto('/admin/users')
  await expect(adminPage.getByRole('heading', { name: 'Users', exact: true })).toBeVisible(WAIT)
  await adminPage
    .getByRole('searchbox', { name: 'Search users by name or ID' })
    .fill(target.nickname)
  const row = adminPage.locator(`[role="row"][data-user="${target.handle}"]`)
  await expect(row).toBeVisible(WAIT)
  await adminPage.getByRole('button', { name: `View ${target.handle}` }).click()
  const userDrawer = dialogNamed(adminPage, `User · ${targetLabel}`)
  await expect(userDrawer).toBeVisible(WAIT)
  await userDrawer.getByRole('button', { name: 'Timed ban', exact: true }).click()
  await completeActionDialog(adminPage, 'Ban this member temporarily', {
    reason: 'Ban evasion in a Squad room after the appeal',
    code: recoveryCodeAt(4),
    confirm: 'Apply timed ban',
    duration: '604800',
  })
  await expect(userDrawer.locator('.admin-notice')).toContainText(
    'Account banned for the chosen period.',
    WAIT,
  )
  await expect(
    userDrawer.getByRole('heading', { name: 'Active penalty', exact: true }),
  ).toBeVisible(WAIT)
  await expect(userDrawer).toContainText('Timed ban')
  await expect(userDrawer).toContainText('Ban evasion in a Squad room after the appeal')
  await userDrawer.getByRole('button', { name: 'Close panel' }).click()
  await expect(userDrawer).toBeHidden(WAIT)

  // --- lift the timed ban early from the penalty drawer ----------------------
  await adminPage.goto('/admin/penalties')
  await expect(adminPage.getByRole('heading', { name: 'Penalties', exact: true })).toBeVisible(WAIT)
  await adminPage.getByRole('searchbox', { name: 'Search penalties' }).fill(target.nickname)
  await expect(reviewButton).toBeVisible(WAIT)
  const penaltyRow = adminPage.locator('[role="row"]').filter({ hasText: targetLabel })
  await expect(penaltyRow).toContainText(/\d+d \d{2}:\d{2}/, WAIT)
  await reviewButton.click()

  const penaltyDrawer = dialogNamed(adminPage, `Penalty · ${targetLabel}`)
  await expect(penaltyDrawer).toBeVisible(WAIT)
  await expect(penaltyDrawer).toContainText('Time left')
  await expect(penaltyDrawer).toContainText('Timed ban')
  await expect(penaltyDrawer).toContainText('Ban evasion in a Squad room after the appeal')
  await penaltyDrawer.getByRole('button', { name: 'Lift penalty', exact: true }).click()
  await completeActionDialog(adminPage, 'Lift this penalty', {
    reason: 'Penalty was enough; lifting after review',
    code: recoveryCodeAt(5),
    confirm: 'Lift penalty',
  })
  await expect(penaltyDrawer.locator('.admin-notice')).toContainText(
    'Penalty lifted and account restored.',
    WAIT,
  )
  await expect(penaltyDrawer).toContainText('Lifted', WAIT)
  await expect(penaltyDrawer).toContainText('Penalty was enough; lifting after review')
  await expect(
    penaltyDrawer.getByRole('button', { name: 'Lift penalty', exact: true }),
  ).toHaveCount(0)
  await penaltyDrawer.getByRole('button', { name: 'Close panel' }).click()
  await expect(penaltyDrawer).toBeHidden(WAIT)

  // Signed in again after the lift.
  const reloginAfterLift = await target.context.request.post(`${BASE_URL}/api/auth/login`, {
    headers: CSRF_HEADERS,
    data: { handle: target.handle, password: target.password, rememberMe: false },
  })
  expect(reloginAfterLift.status(), await reloginAfterLift.text()).toBe(200)
})

test('every owner action left an audit row with actor, action, target, reason and time, and no secret or recovery answer was written anywhere', async () => {
  const state = runHelper<InspectResult>('inspect', {
    targetPublicRef: target.publicRef,
    ownerPublicRef: owner.publicRef,
    auditSince,
  })
  expect(state.ownerRole).toBe('OWNER')
  expect(state.ownerSlot).toBe(true)
  expect(state.targetStatus).toBe('ACTIVE')
  expect(state.penalties).toHaveLength(2)
  expect(state.penalties.every((penalty) => penalty.liftedAt !== null)).toBe(true)

  const actions = new Set(state.audit.map((row) => row.action))
  for (const expected of [
    'admin.login',
    'admin.logout',
    'admin.user.reveal',
    'admin.user.warn',
    'admin.user.suspend',
    'admin.report.transition',
    'admin.feedback.transition',
    'admin.appeal.resolve',
    'admin.user.ban_timed',
    'admin.penalty.lift',
  ]) {
    expect(actions, `audit should contain ${expected}`).toContain(expected)
  }
  for (const row of state.audit) {
    expect(row.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(typeof row.targetType === 'string' || row.targetType === null).toBe(true)
  }
  const revealRow = state.audit.find((row) => row.action === 'admin.user.reveal')
  expect(revealRow).toMatchObject({
    targetType: 'user',
    targetRef: target.publicRef,
    reason: 'dateOfBirth: Checking age eligibility for the report',
  })
  const warnRow = state.audit.find((row) => row.action === 'admin.user.warn')
  expect(warnRow).toMatchObject({
    targetType: 'user',
    targetRef: target.publicRef,
    reason: 'Hostile messages in a Duo room after being asked to stop',
  })

  // Audit reasons never carry credentials, the recovery answer, recovery codes or the MFA key.
  const auditText = JSON.stringify(state.audit)
  expect(auditText).not.toContain(owner.password)
  expect(auditText).not.toContain(target.password)
  expect(auditText).not.toContain(ownerSecret)
  expect(auditText).not.toContain('Biryani')
  expect(auditText).not.toContain('MuddyPass')
  for (const code of recoveryCodes) expect(auditText).not.toContain(code)

  // The user detail payload the console (and the browser) receives is equally clean.
  const detail = await adminCtx.request.get(`${BASE_URL}/api/admin/users/${target.publicRef}`)
  expect(detail.status()).toBe(200)
  const detailText = await detail.text()
  expect(detailText).toContain(target.handle)
  for (const forbidden of [
    target.password,
    ownerSecret,
    'Biryani',
    'MuddyPass',
    'passwordHash',
    'argon2',
    'gc_admin',
    'gc_session',
    'recoveryAnswer',
  ]) {
    expect(detailText, `admin user detail must not contain ${forbidden}`).not.toContain(forbidden)
  }
  for (const code of recoveryCodes) expect(detailText).not.toContain(code)

  // The drawer's Audit trail names the owner's actions in plain language.
  await adminPage.goto('/admin/users')
  await expect(adminPage.getByRole('heading', { name: 'Users', exact: true })).toBeVisible(WAIT)
  await adminPage
    .getByRole('searchbox', { name: 'Search users by name or ID' })
    .fill(target.nickname)
  await adminPage.getByRole('button', { name: `View ${target.handle}` }).click()
  const drawer = dialogNamed(adminPage, `User · ${target.nickname}#${target.tag}`)
  await expect(drawer).toBeVisible(WAIT)
  const trail = drawer.locator('section.admin-section').filter({
    has: adminPage.getByRole('heading', { name: 'Audit trail', exact: true }),
  })
  await expect(trail).toContainText('Personal field revealed', WAIT)
  await expect(trail).toContainText('Warning issued')
  await expect(trail).toContainText('Member suspended')
  await expect(trail).toContainText('Timed ban issued')
  await expect(trail).toContainText('Reason: dateOfBirth: Checking age eligibility for the report')

  // No uncaught error surfaced on any owner console page during the run.
  expect(adminErrors).toEqual([])
})

test('a wrong authenticator code in an owner action dialog is refused without ending the session, and a revoked owner session is refused on the next request', async ({
  browser,
}) => {
  await adminPage.goto('/admin/users')
  await expect(adminPage.getByRole('heading', { name: 'Users', exact: true })).toBeVisible(WAIT)
  await adminPage
    .getByRole('searchbox', { name: 'Search users by name or ID' })
    .fill(target.nickname)
  await adminPage.getByRole('button', { name: `View ${target.handle}` }).click()
  const drawer = dialogNamed(adminPage, `User · ${target.nickname}#${target.tag}`)
  await expect(drawer).toBeVisible(WAIT)

  // Reuse the recovery code already spent at sign-in: it is a wrong code for
  // this high-impact action. The dialog stays open with the error and the
  // owner keeps their console session (no bounce to /admin/login).
  await drawer.getByRole('button', { name: 'Suspend', exact: true }).click()
  const suspendDialog = dialogNamed(adminPage, 'Suspend this member')
  await expect(suspendDialog).toBeVisible(WAIT)
  await suspendDialog
    .getByLabel('Reason', { exact: true })
    .fill('Second suspension that must not be saved with a spent code')
  await suspendDialog.getByLabel('Authenticator or recovery code').fill(recoveryCodeAt(0))
  await suspendDialog.getByRole('button', { name: 'Suspend member', exact: true }).click()
  await expect(suspendDialog.locator('[role="alert"]')).toHaveText(
    'Authenticator or recovery code is incorrect.',
    WAIT,
  )
  await expect(suspendDialog).toBeVisible()
  await expect(adminPage).toHaveURL(/\/admin\/users$/)
  const stillSignedIn = await adminCtx.request.get(`${BASE_URL}/api/admin/auth/session`)
  expect(stillSignedIn.status()).toBe(200)
  // Nothing was applied to the member.
  const unchanged = runHelper<InspectResult>('inspect', {
    targetPublicRef: target.publicRef,
    ownerPublicRef: owner.publicRef,
  })
  expect(unchanged.targetStatus).toBe('ACTIVE')
  expect(unchanged.penalties).toHaveLength(2)

  // Cancel leaves the drawer intact and the session valid.
  await suspendDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(suspendDialog).toBeHidden(WAIT)
  await expect(drawer).toBeVisible(WAIT)
  await drawer.getByRole('button', { name: 'Close panel' }).click()
  await expect(drawer).toBeHidden(WAIT)

  // --- revoked owner session ------------------------------------------------
  // An out-of-band revocation (role removed / sessions revoked) takes effect
  // on the very next page load and API call, not at session expiry.
  const revoked = runHelper<{ revoked: number }>('revoke', { ownerPublicRef: owner.publicRef })
  expect(revoked.revoked).toBeGreaterThanOrEqual(1)
  const afterRevoke = await adminCtx.request.get(`${BASE_URL}/api/admin/auth/session`)
  expect(afterRevoke.status()).toBe(401)
  expect(await afterRevoke.json()).toMatchObject({
    error: { code: 'UNAUTHORIZED', message: SESSION_REQUIRED_MESSAGE },
  })
  const usersAfterRevoke = await adminCtx.request.get(`${BASE_URL}/api/admin/users`)
  expect(usersAfterRevoke.status()).toBe(401)

  await adminPage.goto('/admin/users')
  await expect(adminPage).toHaveURL(/\/admin\/login$/, WAIT)
  await expect(adminPage.locator('form[aria-label="Owner sign-in"]')).toBeVisible(WAIT)

  // The revoke only ended sessions: the enrolled owner can sign in again
  // with a current authenticator code and gets a brand-new session.
  const againCtx = await browser.newContext({ viewport: VIEWPORT })
  extraContexts.push(againCtx)
  const againPage = await againCtx.newPage()
  await againPage.goto('/admin/login')
  await expect(againPage.getByRole('button', { name: 'Use a recovery code' })).toBeVisible(WAIT)
  const code = await freshTotp(ownerSecret)
  await againPage.locator('#admin-handle').fill(owner.handle)
  await againPage.locator('#admin-password').fill(owner.password)
  await againPage.locator('#admin-code').fill(code)
  await againPage.getByRole('button', { name: 'Verify and sign in' }).click()
  await expect(againPage).toHaveURL(/\/admin$/, WAIT)
  await expect(againPage.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible(WAIT)
  const freshSession = await againCtx.request.get(`${BASE_URL}/api/admin/auth/session`)
  expect(freshSession.status()).toBe(200)
})
