import { expect, test, type Page, type Route } from '@playwright/test'
import {
  E2E_GOOGLE_CLIENT_ID,
  E2E_GOOGLE_CREDENTIAL,
  E2E_STUDENT_EMAIL,
  E2E_VERIFICATION_TICKET,
  expectVerifiedWithGoogle,
  routeGoogleSignIn,
  verifyWithGoogle,
} from './helpers/google'

/**
 * Phase 06 end-to-end checks: the six-step signup journey (references 02 and
 * 40-44; P06.01 - P06.06).
 *
 * Runs against the production build (`next start`) in the installed Edge.
 * Catalog and registration responses are fulfilled at the network boundary so
 * the spec is deterministic and never writes to the development database; the
 * real API, PostgreSQL persistence, tag collisions and hashing are covered by
 * tests/integration/registration.test.ts against an isolated database.
 *
 * Post-handoff owner feature: creating an account now requires Google
 * student-email verification on step 3. The browser spec stubs the Google
 * Identity Services script and POST /api/auth/google (tests/e2e/helpers/google.ts);
 * the real RS256/JWKS verification runs in API unit tests and
 * tests/integration/student-verification.test.ts.
 *
 * Covered here: the full 1 -> 6 journey, interest chips, typed/pasted hobby
 * hashtags and removal, skipped hobbies, inline errors on every step, the
 * server 400 issue -> field mapping, duplicate-submit guard, service error
 * alerts, backward navigation clearing the password and its visibility flag,
 * the age line recalculating at Dhaka midnight, leap-day birthdays, the
 * terms wiring, the one-time recovery code reveal with download, the
 * clipboard fallback, and the student-email verification gate (blocked without
 * verification, reset when the university changes, Google/account errors).
 */

const VIEWPORT = { width: 1440, height: 960 }
/** Fixed clock: 14 August 2026, 12:00 in Dhaka. */
const NOW = new Date('2026-08-14T06:00:00.000Z')

const UNIVERSITY = {
  slug: 'north-south-university',
  name: 'North South University',
  shortName: 'NSU',
  nameBn: null,
  label: 'North South University (NSU)',
  type: 'PRIVATE',
  city: 'Dhaka',
}
const MAJORS = [
  {
    slug: 'cse',
    name: 'Computer Science and Engineering',
    shortName: 'CSE',
    category: 'Engineering',
    label: 'Computer Science and Engineering (CSE)',
  },
  {
    slug: 'eee',
    name: 'Electrical and Electronic Engineering',
    shortName: 'EEE',
    category: 'Engineering',
    label: 'Electrical and Electronic Engineering (EEE)',
  },
  {
    slug: 'bba',
    name: 'Business Administration',
    shortName: 'BBA',
    category: 'Business',
    label: 'Business Administration (BBA)',
  },
]
const INTERESTS = [
  { slug: 'gaming', label: 'Gaming', category: 'Entertainment' },
  { slug: 'music', label: 'Music', category: 'Entertainment' },
  { slug: 'anime', label: 'Anime', category: 'Entertainment' },
  { slug: 'books', label: 'Books', category: 'Lifestyle' },
  { slug: 'cricket', label: 'Cricket', category: 'Sports' },
]
const HOBBIES = [
  { slug: 'gardening', label: '#Gardening', tag: '#Gardening', isSuggested: true },
  { slug: 'gaming', label: '#Gaming', tag: '#Gaming', isSuggested: true },
  { slug: 'reading', label: '#Reading', tag: '#Reading', isSuggested: true },
  { slug: 'coding', label: '#Coding', tag: '#Coding', isSuggested: true },
  { slug: 'cooking', label: '#Cooking', tag: '#Cooking', isSuggested: true },
]

const RECOVERY_CODES = [
  'AB2C-DE3F-GH4J',
  'KL5M-NP6Q-RS7T',
  'UV8W-XY9Z-AB2C',
  'DE3F-GH4J-KL5M',
  'NP6Q-RS7T-UV8W',
  'XY9Z-AB2C-DE3F',
  'GH4J-KL5M-NP6Q',
  'RS7T-UV8W-XY9Z',
]

function completionBody(nickname: string, tag: string) {
  return {
    account: {
      publicRef: '8f6c2a6e-2f0d-4a4e-9a0b-1b3c7d9e0f12',
      nickname,
      tag,
      handle: `${nickname}#${tag}`,
      avatarKey: 'av-01',
      gender: 'MALE',
      university: {
        slug: UNIVERSITY.slug,
        name: UNIVERSITY.name,
        shortName: UNIVERSITY.shortName,
      },
      department: {
        slug: 'cse',
        name: 'Computer Science and Engineering',
        isCustom: false,
      },
      interests: ['Gaming', 'Music'],
      hobbies: ['#Gardening'],
    },
    recoveryCodes: RECOVERY_CODES,
  }
}

function json(route: Route, status: number, body: unknown) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  })
}

/** Fulfil the catalog search endpoints used by steps 3 and 4. */
async function routeCatalog(page: Page) {
  await page.route('**/api/catalog/**', async (route) => {
    const url = new URL(route.request().url())
    const kind = url.pathname.split('/').pop()
    const items =
      kind === 'universities'
        ? [UNIVERSITY]
        : kind === 'majors'
          ? MAJORS
          : kind === 'interests'
            ? INTERESTS
            : kind === 'hobbies'
              ? HOBBIES
              : []
    await json(route, 200, { items, nextCursor: null })
  })
}

/** Fulfil POST /api/auth/register with 201 and count the requests. */
async function routeRegisterSuccess(page: Page, options: { nickname?: string; tag?: string } = {}) {
  const calls: Array<Record<string, unknown>> = []
  await page.route('**/api/auth/register', async (route) => {
    calls.push(route.request().postDataJSON() as Record<string, unknown>)
    await json(route, 201, completionBody(options.nickname ?? 'Muddy', options.tag ?? '4Y22'))
  })
  return calls
}

async function openSignup(page: Page, time: Date = NOW) {
  await page.clock.setFixedTime(time)
  await page.goto('/signup')
  await expect(page.locator('main.signup')).toHaveAttribute('data-ready', 'true')
}

const h2 = (page: Page) => page.locator('main.signup h2')
// Next.js renders its own route announcer with role=alert, so scope to the form.
const mainAlerts = (page: Page) => page.locator('main.signup').getByRole('alert')
const stepNow = (page: Page) => page.getByRole('progressbar', { name: 'Sign up progress' })

async function continueFrom(page: Page, name: 'Continue' | 'Create account' = 'Continue') {
  await page.getByRole('button', { name, exact: true }).click()
}

async function fillStep1(page: Page, nickname: string, password: string) {
  await page.getByLabel('Nickname or name').fill(nickname)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByLabel('Confirm password', { exact: true }).fill(password)
}

/** Step 1 -> step 2 with valid values. */
async function reachStep2(page: Page, nickname = 'Muddy') {
  await fillStep1(page, nickname, 'MuddyPass123')
  await continueFrom(page)
  await expect(h2(page)).toHaveText('About you')
}

/** Steps 2 and 3 with the catalog fixture choices; lands on step 4. */
async function reachStep4(page: Page, options: { routeGoogle?: boolean } = {}) {
  if (options.routeGoogle !== false) await routeGoogleSignIn(page)
  await page.getByRole('button', { name: 'Male', exact: true }).click()
  await page.getByLabel('Date of birth').fill('14 August 2003')
  await continueFrom(page)
  await expect(h2(page)).toHaveText('Your campus')

  const university = page.getByRole('combobox', { name: 'University' })
  await university.click()
  await university.fill('North')
  await page.getByRole('option', { name: /^North South University/ }).click()

  // Post-handoff owner feature: verify the university email with Google.
  await verifyWithGoogle(page)
  await expectVerifiedWithGoogle(page)

  const major = page.getByRole('combobox', { name: 'Department or major' })
  await major.click()
  await major.fill('Computer')
  await page.getByRole('option', { name: /Computer Science and Engineering/ }).click()
  await continueFrom(page)
  await expect(h2(page)).toHaveText('What do you love?')
}

/** Step 4 -> step 5 with chosen interests, hobbies and accepted terms. */
async function reachStep5(page: Page) {
  const interests = page.getByRole('group', { name: 'Interests' })
  await interests.getByRole('button', { name: 'Gaming' }).click()
  await interests.getByRole('button', { name: 'Music' }).click()

  const hobby = page.getByRole('combobox', { name: 'Hobbies' })
  await hobby.click()
  await hobby.fill('#Gardening')
  await page.keyboard.press('Enter')
  await hobby.fill('#Chess')
  await page.keyboard.press('Enter')
  await continueFrom(page)
  await expect(h2(page)).toHaveText('Protect your account')

  await page.getByLabel('What is your favorite food?').fill('Biryani')
  await page.getByRole('checkbox').click()
}

test.describe('signup journey (P06.01 - P06.06)', () => {
  test.use({ viewport: VIEWPORT })

  test('completes all six steps from the landing page and reveals codes only on request', async ({
    page,
  }) => {
    // Clipboard falls back to execCommand when the async Clipboard API is absent.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
      const w = window as unknown as { __legacyCopied: string; __legacyAreas: number }
      w.__legacyCopied = ''
      w.__legacyAreas = 0
      document.execCommand = (command: string) => {
        // The page also holds closed-dialog textareas; the copy helper appends its own last.
        const areas = document.querySelectorAll('textarea')
        w.__legacyAreas = areas.length
        const area = areas[areas.length - 1]
        w.__legacyCopied = command === 'copy' && area ? area.value : ''
        return command === 'copy' && area !== undefined
      }
    })
    await routeCatalog(page)
    await routeGoogleSignIn(page)
    const calls = await routeRegisterSuccess(page)

    // Landing page: "Sign up" is a real link into the journey.
    await page.clock.setFixedTime(NOW)
    await page.goto('/')
    const signUpLink = page.locator('.site-head').getByRole('link', { name: 'Sign up' })
    await expect(signUpLink).toHaveAttribute('href', '/signup')
    await signUpLink.click()
    await expect(page).toHaveURL(/\/signup$/)
    await expect(page.locator('main.signup')).toHaveAttribute('data-ready', 'true')

    // Step 1 - Create your account.
    await expect(h2(page)).toHaveText('Create your account')
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '1')
    await expect(page.locator('.signup__segment[data-on="true"]')).toHaveCount(1)
    const password = page.getByLabel('Password', { exact: true })
    await expect(password).toHaveAttribute('type', 'password')
    await expect(page.getByText(/Password strength:/)).toHaveCount(0)
    await fillStep1(page, 'Muddy', 'MuddyPass123')
    await expect(page.getByText('Password strength: Good')).toBeVisible()
    await page.getByRole('button', { name: 'Show password' }).click()
    await expect(password).toHaveAttribute('type', 'text')
    await page.getByRole('button', { name: 'Hide password' }).click()
    await expect(password).toHaveAttribute('type', 'password')
    await continueFrom(page)

    // Step 2 - About you: the age line is computed live.
    await expect(h2(page)).toHaveText('About you')
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '2')
    await expect(page.locator('.signup__segment[data-on="true"]')).toHaveCount(2)
    await expect(page.locator('.signup__home')).toBeVisible()
    const male = page.getByRole('button', { name: 'Male', exact: true })
    await male.click()
    await expect(male).toHaveAttribute('aria-pressed', 'true')
    await page.getByLabel('Date of birth').fill('14 August 2003')
    await expect(page.locator('#signup-dob-line')).toHaveText('Your age \u00B7 23 years')
    await continueFrom(page)

    // Step 3 - Your campus.
    await expect(h2(page)).toHaveText('Your campus')
    const university = page.getByRole('combobox', { name: 'University' })
    await university.click()
    await university.fill('North')
    await expect(page.getByRole('option', { name: /^North South University/ })).toBeVisible()
    await page.getByRole('option', { name: /^North South University/ }).click()
    await expect(university).toHaveValue('North South University (NSU)')

    // Post-handoff owner feature: step 3 now requires Google student-email
    // verification. The verification card starts ready, the (stub) Google
    // button signs in, and the card shows the verified address.
    const verifyCard = page.locator('#signup-verify')
    await expect(verifyCard).toHaveAttribute('data-state', 'ready')
    await expect(verifyCard).toContainText('Verify your student email')
    await expect(verifyCard).toContainText('it does not check your enrolment or student ID')
    await verifyWithGoogle(page)
    await expectVerifiedWithGoogle(page)

    const major = page.getByRole('combobox', { name: 'Department or major' })
    await major.click()
    await major.fill('Computer')
    await page.getByRole('option', { name: /Computer Science and Engineering/ }).click()
    await expect(major).toHaveValue('Computer Science and Engineering')
    await continueFrom(page)

    // Step 4 - What do you love?
    await expect(h2(page)).toHaveText('What do you love?')
    const interests = page.getByRole('group', { name: 'Interests' })
    await expect(interests.getByRole('button')).toHaveCount(5)
    const gaming = interests.getByRole('button', { name: 'Gaming' })
    const music = interests.getByRole('button', { name: 'Music' })
    await gaming.click()
    await music.click()
    await expect(gaming).toHaveAttribute('aria-pressed', 'true')
    await expect(gaming).toHaveClass(/sel/)
    await expect(music).toHaveAttribute('aria-pressed', 'true')
    await gaming.click()
    await expect(gaming).toHaveAttribute('aria-pressed', 'false')
    await gaming.click()
    await interests.getByRole('button', { name: 'Anime' }).click()
    await interests.getByRole('button', { name: 'Anime' }).click() // toggled back off

    const hobby = page.getByRole('combobox', { name: 'Hobbies' })
    await hobby.click()
    await expect(page.getByRole('option', { name: '#Gardening' })).toBeVisible()
    await hobby.fill('#Gar')
    await expect(page.getByRole('option')).toHaveText(['#Gardening'])
    // Pick the autocomplete suggestion with the keyboard.
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    const chips = page.getByRole('list', { name: 'Your hobbies' })
    await expect(chips.getByRole('listitem')).toHaveText(['#Gardening \u00D7'])
    await expect(hobby).toHaveValue('')

    // Paste several hobbies at once (including a duplicate in another case).
    await hobby.focus()
    await hobby.evaluate((element, text) => {
      const data = new DataTransfer()
      data.setData('text/plain', text)
      element.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    }, '#Reading, #gardening\n#রান্না #Chess')
    await expect(chips.getByRole('listitem')).toHaveText([
      '#Gardening \u00D7',
      '#Reading \u00D7',
      '#রান্না \u00D7',
      '#Chess \u00D7',
    ])

    // Typed duplicate is reported, not added.
    await hobby.fill('#READING')
    await page.keyboard.press('Enter')
    await expect(mainAlerts(page).filter({ hasText: 'already in your hobbies' })).toBeVisible()
    await expect(chips.getByRole('listitem')).toHaveCount(4)

    // Remove one chip with its remove control; suggested hobbies exclude chosen ones.
    await page.getByRole('button', { name: 'Remove #Reading' }).click()
    await expect(chips.getByRole('listitem')).toHaveText([
      '#Gardening \u00D7',
      '#রান্না \u00D7',
      '#Chess \u00D7',
    ])
    await hobby.fill('#')
    await expect(page.getByRole('option', { name: '#Gardening' })).toHaveCount(0)
    // The open suggestion panel sits over the buttons below it; Escape dismisses it.
    await hobby.fill('')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('listbox', { name: 'Hobby suggestions' })).toHaveCount(0)
    await continueFrom(page)

    // Step 5 - Protect your account.
    await expect(h2(page)).toHaveText('Protect your account')
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '5')
    await expect(page.locator('.signup__segment[data-on="true"]')).toHaveCount(5)
    await page.getByLabel('What is your favorite food?').fill('Biryani')
    const checkbox = page.getByRole('checkbox')
    await expect(checkbox).toHaveAttribute('aria-checked', 'false')
    // Clicking the sentence text toggles acceptance as well.
    await page.locator('#signup-terms-label .signup__terms-copy').click()
    await expect(checkbox).toHaveAttribute('aria-checked', 'true')
    await checkbox.click()
    await expect(checkbox).toHaveAttribute('aria-checked', 'false')
    await checkbox.click()
    await expect(checkbox).toHaveAttribute('aria-checked', 'true')

    // Terms and privacy links are real links inside the label.
    await expect(page.locator('#signup-terms-label a').first()).toHaveAttribute('href', '/terms')
    await expect(page.locator('#signup-terms-label a').nth(1)).toHaveAttribute('href', '/privacy')

    await continueFrom(page, 'Create account')

    // Step 6 - You're all set!
    await expect(h2(page)).toHaveText('You\u2019re all set!')
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '6')
    await expect(page.getByRole('heading', { level: 3 })).toHaveText('Muddy#4Y22')
    await expect(page.getByRole('button', { name: /Back to previous step/ })).toHaveCount(0)

    // Exactly one registration request, carrying the typed values and no confirmation.
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({
      nickname: 'Muddy',
      password: 'MuddyPass123',
      gender: 'MALE',
      dateOfBirth: '2003-08-14',
      universitySlug: 'north-south-university',
      major: { kind: 'catalog', slug: 'cse' },
      // Gaming was toggled off and on again, so it follows Music in selection order.
      interests: ['music', 'gaming'],
      hobbies: ['#Gardening', '#রান্না', '#Chess'],
      recoveryAnswer: 'Biryani',
      acceptedTerms: true,
      verificationTicket: E2E_VERIFICATION_TICKET,
    })

    // Rest state: none of the one-time codes are in the document.
    const mainHtml = await page.locator('main.signup').innerHTML()
    for (const code of RECOVERY_CODES) expect(mainHtml).not.toContain(code)
    await expect(page.getByRole('region', { name: 'Your one-time recovery codes' })).toHaveCount(0)

    // Copy full ID through the legacy clipboard fallback.
    await page.getByRole('button', { name: 'Copy your full ID' }).click()
    await expect(
      page.getByRole('region', { name: 'Notifications' }).getByText('Full ID copied.'),
    ).toBeVisible()
    const legacy = await page.evaluate(() => {
      const w = window as unknown as { __legacyCopied: string; __legacyAreas: number }
      return { __legacyCopied: w.__legacyCopied, __legacyAreas: w.__legacyAreas }
    })
    expect(legacy.__legacyCopied).toBe('Muddy#4Y22')
    // The helper appended its temporary textarea as the last one and removed it again.
    expect(legacy.__legacyAreas).toBeGreaterThanOrEqual(1)
    // The temporary copy textarea is gone (the closed request dialog keeps its own field).
    await expect(page.locator('textarea[aria-hidden="true"]')).toHaveCount(0)

    // Download reveals the codes once and saves them as a text file.
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download recovery codes' }).click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toBe('getconnected-recovery-codes.txt')
    const stream = await download.createReadStream()
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk))
    const fileText = Buffer.concat(chunks).toString('utf8')
    expect(fileText).toContain('Account: Muddy#4Y22')
    for (const code of RECOVERY_CODES) expect(fileText).toContain(`  ${code}`)
    expect(fileText).toContain('Each code works once')

    const region = page.getByRole('region', { name: 'Your one-time recovery codes' })
    await expect(region).toBeVisible()
    await expect(region.getByRole('listitem')).toHaveText(RECOVERY_CODES)
    await expect(
      page.getByRole('region', { name: 'Notifications' }).getByText(/Recovery codes downloaded/),
    ).toBeVisible()

    // Phase 08 opened the member dashboard: "Open dashboard" is now a real link.
    await expect(page.getByRole('link', { name: 'Open dashboard' })).toHaveAttribute(
      'href',
      '/dashboard',
    )
    expect(await page.getByRole('button', { name: 'Open dashboard' }).count()).toBe(0)
  })

  test('back navigation clears the password and visibility without losing other fields', async ({
    page,
  }) => {
    await routeCatalog(page)
    await openSignup(page)

    // Inline errors on an empty step 1.
    await continueFrom(page)
    await expect(h2(page)).toHaveText('Create your account')
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '1')
    await expect(mainAlerts(page)).toHaveText([
      'Enter a nickname or name.',
      'Enter a password.',
      'Re-enter your password.',
    ])

    // A bad nickname and mismatched passwords are explained inline.
    await fillStep1(page, 'Muddy#4Y22', 'MuddyPass123')
    await page.getByLabel('Confirm password', { exact: true }).fill('MuddyPass124')
    await continueFrom(page)
    await expect(mainAlerts(page)).toHaveText([
      'Name must not contain #',
      'Passwords do not match.',
    ])

    // Bangla nicknames are accepted and the visibility toggle is on.
    await page.getByLabel('Nickname or name').fill('মুদ্দি')
    await page.getByLabel('Confirm password', { exact: true }).fill('MuddyPass123')
    await page.getByRole('button', { name: 'Show password' }).click()
    await page.getByRole('button', { name: 'Show confirm password' }).click()
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text')
    await continueFrom(page)
    await expect(h2(page)).toHaveText('About you')

    // Fill step 2, step 3 and come back down to step 2, then to step 1.
    await page.getByRole('button', { name: 'Female', exact: true }).click()
    await page.getByLabel('Date of birth').fill('14 August 2003')
    await continueFrom(page)
    await expect(h2(page)).toHaveText('Your campus')
    await page.getByRole('button', { name: /Back to previous step/ }).click()
    await expect(h2(page)).toHaveText('About you')
    await expect(page.getByLabel('Date of birth')).toHaveValue('14 August 2003')
    await expect(page.getByRole('button', { name: 'Female', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await page.getByRole('button', { name: /Back to previous step/ }).click()

    await expect(h2(page)).toHaveText('Create your account')
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '1')
    // The password never travels back: both fields are empty and masked again.
    const password = page.getByLabel('Password', { exact: true })
    const confirm = page.getByLabel('Confirm password', { exact: true })
    await expect(password).toHaveValue('')
    await expect(confirm).toHaveValue('')
    await expect(password).toHaveAttribute('type', 'password')
    await expect(confirm).toHaveAttribute('type', 'password')
    await expect(page.getByRole('button', { name: 'Show password' })).toBeVisible()
    await expect(page.getByText(/Password strength:/)).toHaveCount(0)
    // Everything else typed on step 1 is kept.
    await expect(page.getByLabel('Nickname or name')).toHaveValue('মুদ্দি')

    // Step 1 has no back control; step 2 is reached again with a fresh password.
    await expect(page.getByRole('button', { name: /Back to previous step/ })).toHaveCount(0)
    await expect
      .poll(async () => {
        const stored = await page.evaluate(() =>
          JSON.stringify({ ...localStorage, ...sessionStorage }),
        )
        return stored
      })
      .not.toContain('Muddy')
    await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible()
  })

  test('explains invalid dates and recalculates age at Dhaka midnight and on leap-day birthdays', async ({
    page,
  }) => {
    await routeCatalog(page)
    // 23:59 on 13 August 2026 in Dhaka (17:59 UTC).
    const beforeMidnight = new Date('2026-08-13T17:59:00.000Z')
    await openSignup(page, beforeMidnight)
    await fillStep1(page, 'Muddy', 'MuddyPass123')
    await continueFrom(page)
    await expect(h2(page)).toHaveText('About you')

    // Missing gender and date are reported inline.
    await continueFrom(page)
    await expect(mainAlerts(page)).toHaveText([
      'Choose Male or Female.',
      'Enter your date of birth.',
    ])
    await page.getByRole('button', { name: 'Male', exact: true }).click()

    const dob = page.getByLabel('Date of birth')
    const line = page.locator('#signup-dob-line')

    // Garbage and impossible dates never show an age (the message appears on blur).
    await dob.fill('yesterday')
    await dob.blur()
    await expect(line).toHaveText('Enter a real date of birth, like 14 August 2003.')
    await dob.fill('29 February 2003')
    await dob.blur()
    await expect(line).toHaveText('Enter a real date of birth, like 14 August 2003.')
    await continueFrom(page)
    await expect(mainAlerts(page)).toHaveText(['Enter a real date of birth, like 14 August 2003.'])
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '2')

    // Future dates are rejected: it is already 13 August, 23:59 in Dhaka here.
    await dob.fill('14 August 2026')
    await expect(line).toHaveText('Date of birth cannot be in the future.')
    await dob.fill('15 August 2026')
    await expect(line).toHaveText('Date of birth cannot be in the future.')
    // Today's date is a real date but nobody born today is old enough.
    await dob.fill('13 August 2026')
    await expect(line).toHaveText('You must be at least 16 years old to create an account.')

    // Born 14 August 2010: still 15 at 23:59 on 13 August in Dhaka...
    await dob.fill('14 August 2010')
    await expect(line).toHaveText('You must be at least 16 years old to create an account.')
    await continueFrom(page)
    await expect(mainAlerts(page)).toHaveText([
      'You must be at least 16 years old to create an account.',
    ])
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '2')

    // ...the age is recalculated when the clock passes midnight in Dhaka (18:00 UTC).
    await page.clock.setFixedTime(new Date('2026-08-13T18:00:00.000Z'))
    await dob.fill('14 August 2010 ')
    await expect(line).toHaveText('Your age \u00B7 16 years')
    await page.getByRole('button', { name: 'Female', exact: true }).click()
    await continueFrom(page)
    await expect(h2(page)).toHaveText('Your campus')

    // Leap-day birthday: 29 February 2008 turns 18 on 1 March 2026, not 28 February.
    await page.getByRole('button', { name: /Back to previous step/ }).click()
    await page.clock.setFixedTime(new Date('2026-02-28T06:00:00.000Z'))
    await dob.fill('29 February 2008 ')
    await expect(line).toHaveText('Your age \u00B7 17 years')
    await dob.fill('29 February 2008')
    await expect(line).toHaveText('Your age \u00B7 17 years')
    // 28 February 2026 in Dhaka: still 17 all day (the birthday is not 28 February).
    await page.clock.setFixedTime(new Date('2026-02-27T18:00:00.000Z')) // 28 Feb 00:00 in Dhaka
    await dob.fill('29 February 2008 ')
    await expect(line).toHaveText('Your age \u00B7 17 years')
    await page.clock.setFixedTime(new Date('2026-02-28T17:59:00.000Z')) // 28 Feb 23:59 in Dhaka
    await dob.fill('29 February 2008')
    await expect(line).toHaveText('Your age \u00B7 17 years')
    // 1 March 2026, 00:00 in Dhaka (18:00 UTC on 28 February): the birthday arrives.
    await page.clock.setFixedTime(new Date('2026-02-28T18:00:00.000Z'))
    await dob.fill('29 February 2008 ')
    await expect(line).toHaveText('Your age \u00B7 18 years')
  })

  test('lets the member skip interests and hobbies and reports missing step-5 input', async ({
    page,
  }) => {
    await routeCatalog(page)
    await routeGoogleSignIn(page)
    await openSignup(page)
    await reachStep2(page)
    await page.getByRole('button', { name: 'Female', exact: true }).click()
    await page.getByLabel('Date of birth').fill('14 August 2003')
    await continueFrom(page)
    await continueFrom(page) // empty step 3
    await expect(mainAlerts(page)).toHaveText([
      'Choose your university.',
      'Choose a department or major.',
    ])

    // Catalog search failure is explained and retryable, never a crash.
    let failUniversities = true
    let typedRequests = 0
    await page.route('**/api/catalog/universities**', async (route) => {
      const q = new URL(route.request().url()).searchParams.get('q') ?? ''
      if (q.toLowerCase().includes('north')) typedRequests += 1
      if (failUniversities) {
        return json(route, 500, {
          error: { code: 'INTERNAL_ERROR', message: 'Something went wrong', requestId: 'req-cat' },
        })
      }
      return json(route, 200, { items: [UNIVERSITY], nextCursor: null })
    })
    const university = page.getByRole('combobox', { name: 'University' })
    await university.click()
    await university.fill('North')
    // Wait until the debounced search for "North" itself has failed, so no
    // automatic retry is in flight when the member asks to try again.
    await expect.poll(() => typedRequests).toBeGreaterThanOrEqual(1)
    const failedPanel = mainAlerts(page).filter({ hasText: 'Couldn\u2019t load the list' })
    await expect(failedPanel).toHaveText(
      'Couldn\u2019t load the list. Check your connection and try again.',
    )
    failUniversities = false
    await page.getByRole('button', { name: 'Try again' }).click()
    await page.getByRole('option', { name: /^North South University/ }).click()
    // Post-handoff owner feature: verify the university email before continuing.
    await verifyWithGoogle(page)
    await expectVerifiedWithGoogle(page)

    // A custom major can be typed and added without picking from the catalog.
    const major = page.getByRole('combobox', { name: 'Department or major' })
    await major.click()
    await major.fill('রোবোটিক্স')
    await page.getByRole('option', { name: /রোবোটিক্স/ }).click()
    await expect(major).toHaveValue('রোবোটিক্স')
    await continueFrom(page)

    // Step 4 can be skipped entirely: both sets are allowed to be empty.
    await expect(h2(page)).toHaveText('What do you love?')
    await continueFrom(page)
    await expect(h2(page)).toHaveText('Protect your account')

    // Step 5 requires an answer and accepted terms.
    await continueFrom(page, 'Create account')
    await expect(mainAlerts(page)).toHaveText([
      'Enter your answer.',
      'You must accept the terms and privacy policy.',
    ])
    // Clicking the terms link follows it without toggling the checkbox.
    await page.locator('#signup-terms-label a').first().click()
    await expect(page).toHaveURL(/\/terms$/)
    await page.goBack()
    await expect(page.locator('main.signup')).toHaveAttribute('data-ready', 'true')
    await expect(h2(page)).toHaveText('Create your account')
  })

  test('guards against duplicate submits, survives service errors and maps server issues', async ({
    page,
  }) => {
    await routeCatalog(page)
    const calls: Array<Record<string, unknown>> = []
    let releaseFirst: (() => void) | undefined
    await page.route('**/api/auth/register', async (route) => {
      const attempt = calls.length
      calls.push(route.request().postDataJSON() as Record<string, unknown>)
      if (attempt === 0) {
        // First attempt is held open so a duplicate submit can be tried.
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
        await json(route, 500, {
          error: { code: 'INTERNAL_ERROR', message: 'Something went wrong', requestId: 'req-500' },
        })
        return
      }
      if (attempt === 1) {
        // Second attempt: the server rejects a field and the form jumps back to it.
        await json(route, 400, {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Registration details are not valid',
            requestId: 'req-400',
            details: {
              issues: [{ path: 'nickname', message: 'That nickname is not allowed.' }],
            },
          },
        })
        return
      }
      await json(route, 201, completionBody(String(calls[2]?.['nickname'] ?? 'Muddy'), '0007'))
    })

    await openSignup(page)
    await reachStep2(page)
    await reachStep4(page)
    await reachStep5(page)

    // First submit: the request is held open while the member tries to submit again.
    await continueFrom(page, 'Create account')
    await expect.poll(() => calls.length).toBe(1)
    const busy = page.getByRole('button', { name: /Creating account/ })
    await expect(busy).toBeDisabled()
    await page.getByLabel('What is your favorite food?').press('Enter')
    await page.locator('form.signup__col').evaluate((form) => {
      ;(form as HTMLFormElement).requestSubmit()
    })
    await page.waitForTimeout(250)
    expect(calls).toHaveLength(1)

    // The service answers 500: a clear alert, nothing lost, no completion view.
    releaseFirst?.()
    const alert = page.locator('.signup__alert')
    await expect(alert).toHaveText(
      'We couldn\u2019t create your account right now. Nothing was saved; please try again.',
    )
    await expect(h2(page)).toHaveText('Protect your account')
    await expect(page.getByLabel('What is your favorite food?')).toHaveValue('Biryani')
    await expect(page.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('button', { name: 'Create account' })).toBeEnabled()

    // Second submit: the API reports a field issue -> jump to step 1 with the message.
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(h2(page)).toHaveText('Create your account')
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '1')
    await expect(mainAlerts(page)).toHaveText(['That nickname is not allowed.'])
    expect(calls).toHaveLength(2)
    await expect(page.getByLabel('Nickname or name')).toHaveValue('Muddy')
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('MuddyPass123')

    // Fix the nickname and walk forward again; the third attempt succeeds with a
    // leading-zero tag rendered exactly as issued.
    await page.getByLabel('Nickname or name').fill('Muddy Two')
    await expect(mainAlerts(page)).toHaveCount(0)
    await continueFrom(page)
    await expect(h2(page)).toHaveText('About you')
    await continueFrom(page)
    await expect(h2(page)).toHaveText('Your campus')
    await expect(page.getByRole('combobox', { name: 'University' })).toHaveValue(
      'North South University (NSU)',
    )
    await continueFrom(page)
    await expect(h2(page)).toHaveText('What do you love?')
    await continueFrom(page)
    await expect(h2(page)).toHaveText('Protect your account')
    await continueFrom(page, 'Create account')
    await expect(h2(page)).toHaveText('You\u2019re all set!')
    await expect(page.getByRole('heading', { level: 3 })).toHaveText('Muddy Two#0007')
    expect(calls).toHaveLength(3)
    expect(calls[2]?.['nickname']).toBe('Muddy Two')
  })
})

// ---------------------------------------------------------------------------
// Post-handoff owner feature: Google student-email verification on step 3
// ---------------------------------------------------------------------------

/** Step 1 -> step 3, with the university option listed but not selected yet. */
async function reachStep3(page: Page) {
  await openSignup(page)
  await reachStep2(page)
  await page.getByRole('button', { name: 'Male', exact: true }).click()
  await page.getByLabel('Date of birth').fill('14 August 2003')
  await continueFrom(page)
  await expect(h2(page)).toHaveText('Your campus')
}

/** Selects North South University and a catalog major on step 3. */
async function chooseNsuAndMajor(page: Page) {
  const university = page.getByRole('combobox', { name: 'University' })
  await university.click()
  await university.fill('North')
  await page.getByRole('option', { name: /^North South University/ }).click()
  const major = page.getByRole('combobox', { name: 'Department or major' })
  await major.click()
  await major.fill('Computer')
  await page.getByRole('option', { name: /Computer Science and Engineering/ }).click()
}

test.describe('student-email verification on step 3 (owner feature)', () => {
  test.use({ viewport: VIEWPORT })

  test('asks for the university first, then blocks Continue until Google verification succeeds', async ({
    page,
  }) => {
    await routeCatalog(page)
    const google = await routeGoogleSignIn(page)
    const calls = await routeRegisterSuccess(page)
    await reachStep3(page)

    // No university yet: the card explains the order and loads no Google script.
    const card = page.locator('#signup-verify')
    await expect(card).toHaveAttribute('data-state', 'empty')
    await expect(card).toContainText('Choose your university first')
    await expect(card).toContainText('Accounts can\u2019t be created without this step.')
    expect(google.scriptRequests()).toBe(0)

    await chooseNsuAndMajor(page)
    // Choosing a university loads the Google button (stubbed script).
    await expect(card).toHaveAttribute('data-state', 'ready')
    await expect.poll(async () => google.scriptRequests()).toBeGreaterThanOrEqual(1)
    expect(
      await page.evaluate(() => {
        const stub = (window as unknown as { __gcGoogleStub?: { config?: { client_id?: string } } })
          .__gcGoogleStub
        return stub?.config?.client_id ?? null
      }),
    ).toEqual(E2E_GOOGLE_CLIENT_ID)

    // Without verification, Continue is refused with an inline alert and no navigation.
    await continueFrom(page)
    await expect(h2(page)).toHaveText('Your campus')
    await expect(card.getByRole('alert')).toHaveText(
      'Verify your student email with Google to continue.',
    )
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '3')

    // The (stub) Google button signs in; the credential and university are posted
    // to the verification endpoint and the card shows the verified address.
    await card.getByRole('button', { name: 'Sign in with Google' }).click()
    await expectVerifiedWithGoogle(page)
    expect(google.requests).toEqual([
      { credential: E2E_GOOGLE_CREDENTIAL, universitySlug: 'north-south-university' },
    ])
    await expect(card.getByRole('alert')).toHaveCount(0)

    await continueFrom(page)
    await expect(h2(page)).toHaveText('What do you love?')
    // Still no registration request: verification happens before the account exists.
    expect(calls).toHaveLength(0)
  })

  test('discards the verification when the university is edited or a different one is chosen', async ({
    page,
  }) => {
    await routeCatalog(page)
    await routeGoogleSignIn(page)
    await reachStep3(page)
    await chooseNsuAndMajor(page)

    const card = page.locator('#signup-verify')
    await verifyWithGoogle(page)
    await expectVerifiedWithGoogle(page)

    // Editing the university text clears the selection and the verification.
    const university = page.getByRole('combobox', { name: 'University' })
    await university.click()
    await university.fill('North South')
    await expect(card).toHaveAttribute('data-state', 'empty')
    await expect(card).not.toContainText('Verified with Google')
    await expect(card).toContainText('Choose your university first')
    await continueFrom(page)
    await expect(mainAlerts(page).filter({ hasText: 'Choose your university.' })).toBeVisible()
    await expect(h2(page)).toHaveText('Your campus')

    // Selecting the university again verifies afresh: Continue stays blocked
    // until the Google button is used again for this selection.
    await page.getByRole('option', { name: /^North South University/ }).click()
    await expect(card).toHaveAttribute('data-state', 'ready')
    await expect(card).not.toContainText('Verified with Google')
    await continueFrom(page)
    await expect(card.getByRole('alert')).toHaveText(
      'Verify your student email with Google to continue.',
    )

    // "Use a different account" forgets the verification as well.
    await verifyWithGoogle(page)
    await expectVerifiedWithGoogle(page)
    await card.getByRole('button', { name: 'Use a different account' }).click()
    await expect(card).toHaveAttribute('data-state', 'ready')
    await expect(card).not.toContainText('Verified with Google')
  })

  test('shows why Google refused the account and lets the member try another Google account', async ({
    page,
  }) => {
    await routeCatalog(page)
    let reject = true
    const google = await routeGoogleSignIn(page, {
      respond: () => {
        if (!reject) return null
        return {
          status: 422,
          body: {
            error: {
              code: 'UNIVERSITY_EMAIL_MISMATCH',
              message:
                'That Google account is not a North South University email address. Use your university Google account (for example, name@northsouth.edu).',
              requestId: 'req-e2e-422',
              details: { reason: 'mismatch', domains: ['northsouth.edu'] },
            },
          },
        }
      },
    })
    await reachStep3(page)
    await chooseNsuAndMajor(page)

    const card = page.locator('#signup-verify')
    await verifyWithGoogle(page)
    await expect(card.getByRole('alert')).toHaveText(
      'That Google account is not a North South University email address. Use your university Google account (for example, name@northsouth.edu).',
    )
    // Not verified: no address shown and Continue is still refused.
    await expect(card).toHaveAttribute('data-state', 'ready')
    await expect(card).not.toContainText('Verified with Google')
    // Pressing Continue without verification replaces the Google message with
    // the plain verification prompt and stays on step 3.
    await continueFrom(page)
    await expect(card.getByRole('alert')).toHaveText(
      'Verify your student email with Google to continue.',
    )
    await expect(h2(page)).toHaveText('Your campus')

    // Retrying with a matching Google account succeeds.
    reject = false
    await card.getByRole('button', { name: 'Sign in with Google' }).click()
    await expectVerifiedWithGoogle(page)
    expect(google.requests).toHaveLength(2)
    await continueFrom(page)
    await expect(h2(page)).toHaveText('What do you love?')
  })

  test('explains a blocked Google script and offers a retry', async ({ page }) => {
    await routeCatalog(page)
    let blocked = true
    await page.route('https://accounts.google.com/gsi/client', async (route) => {
      if (blocked) {
        await route.abort('blockedbyclient')
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `window.google = { accounts: { id: {
          initialize: function (c) { this._c = c; },
          renderButton: function (parent) {
            var self = this;
            var b = document.createElement('button');
            b.type = 'button'; b.textContent = 'Sign in with Google';
            b.addEventListener('click', function () { self._c.callback({ credential: 'e2e-stub-google-id-token' }); });
            parent.replaceChildren(b);
          }
        } } };`,
      })
    })
    await page.route('**/api/auth/google', async (route) => {
      await json(route, 200, {
        ticket: E2E_VERIFICATION_TICKET,
        email: E2E_STUDENT_EMAIL,
        university: {
          slug: 'north-south-university',
          name: 'North South University',
          shortName: 'NSU',
        },
        expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      })
    })
    await reachStep3(page)
    await chooseNsuAndMajor(page)

    const card = page.locator('#signup-verify')
    await expect(card.getByRole('alert')).toHaveText(
      'Google sign-in could not be loaded. Check your connection or any content blocker, then try again.',
    )
    await continueFrom(page)
    await expect(card).toHaveAttribute('data-state', 'ready')
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '3')

    // Retry after the script becomes available: button renders and works.
    blocked = false
    await card.getByRole('button', { name: 'Try loading Google sign-in again' }).click()
    await card.getByRole('button', { name: 'Sign in with Google' }).click()
    await expectVerifiedWithGoogle(page)
  })

  test('returns to step 3 when the account already exists and makes the member verify again', async ({
    page,
  }) => {
    await routeCatalog(page)
    await routeGoogleSignIn(page)
    const calls: Array<Record<string, unknown>> = []
    const existsMessage =
      'An account already exists for this university email. Log in instead, or verify with a different university Google account.'
    await page.route('**/api/auth/register', async (route) => {
      calls.push(route.request().postDataJSON() as Record<string, unknown>)
      if (calls.length === 1) {
        await json(route, 409, {
          error: { code: 'ACCOUNT_EXISTS', message: existsMessage, requestId: 'req-409' },
        })
        return
      }
      await json(route, 201, completionBody('Muddy', '4Y22'))
    })

    await openSignup(page)
    await reachStep2(page)
    await reachStep4(page, { routeGoogle: false })
    await reachStep5(page)
    await continueFrom(page, 'Create account')

    // The server says the verified email or Google account already has an account:
    // back on step 3, verification cleared, the server message shown in the card.
    await expect(h2(page)).toHaveText('Your campus')
    await expect(stepNow(page)).toHaveAttribute('aria-valuenow', '3')
    const card = page.locator('#signup-verify')
    await expect(card.getByRole('alert')).toHaveText(existsMessage)
    await expect(card).toHaveAttribute('data-state', 'ready')
    await expect(card).not.toContainText('Verified with Google')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.['verificationTicket']).toBe(E2E_VERIFICATION_TICKET)
    // The typed details are kept.
    await expect(page.getByRole('combobox', { name: 'University' })).toHaveValue(
      'North South University (NSU)',
    )

    // Continue is blocked until the member verifies (with another Google account).
    await continueFrom(page)
    await expect(card.getByRole('alert')).toHaveText(
      'Verify your student email with Google to continue.',
    )
    await verifyWithGoogle(page)
    await expectVerifiedWithGoogle(page)
    await continueFrom(page)
    await expect(h2(page)).toHaveText('What do you love?')
    await continueFrom(page)
    await expect(h2(page)).toHaveText('Protect your account')
    await continueFrom(page, 'Create account')
    await expect(h2(page)).toHaveText('You\u2019re all set!')
    expect(calls).toHaveLength(2)
    expect(calls[1]?.['verificationTicket']).toBe(E2E_VERIFICATION_TICKET)
  })
})
