import { expect, type Page, type Route } from '@playwright/test'

/**
 * Google student-email verification stand-in for browser E2E specs
 * (post-handoff owner feature).
 *
 * The real Google Identity Services script cannot run unattended (it opens a
 * Google account chooser), and the E2E API has no Google client configured.
 * This helper intercepts only two browser requests:
 *
 *   - `https://accounts.google.com/gsi/client` is fulfilled with a tiny script
 *     that exposes `window.google.accounts.id.initialize/renderButton` and
 *     renders a button which, when clicked, calls the registered callback with
 *     a fake ID token (`credential`);
 *   - `POST /api/auth/google` is fulfilled with a fixture verification ticket
 *     (or whatever `respond` returns, for error-path tests).
 *
 * Everything else - the real signup page, `GoogleVerify`, `verifyStudentEmail`,
 * the ticket check in the flow and the register request body - is the shipped
 * code. The server-side RS256/JWKS checks are covered by API unit tests and
 * `tests/integration/student-verification.test.ts`.
 */

/** Must match the GOOGLE_CLIENT_ID the Playwright web server is started with. */
export const E2E_GOOGLE_CLIENT_ID = '123456789012-e2etestclient.apps.googleusercontent.com'
/** Fake ID token returned by the stub Google button. */
export const E2E_GOOGLE_CREDENTIAL = 'e2e-stub-google-id-token'
/** Fixture ticket returned by the stubbed POST /api/auth/google. */
export const E2E_VERIFICATION_TICKET = 'e2e-fixture-verification-ticket-0123456789'

export const E2E_STUDENT_EMAIL = 'student@northsouth.edu'

export interface GoogleUniversity {
  slug: string
  name: string
  shortName: string
}

export const E2E_UNIVERSITY: GoogleUniversity = {
  slug: 'north-south-university',
  name: 'North South University',
  shortName: 'NSU',
}

export interface GoogleFulfilment {
  status: number
  body: unknown
}

export interface RouteGoogleSignInOptions {
  email?: string
  university?: GoogleUniversity
  /**
   * Optional per-call override for POST /api/auth/google. Return null for the
   * default 200 ticket response.
   */
  respond?: (body: Record<string, unknown>, callIndex: number) => GoogleFulfilment | null
  /** Set to true to make the Google script request fail (content blocker). */
  blockScript?: boolean
}

export interface GoogleSignInRecorder {
  /** Bodies posted to /api/auth/google, in order. */
  requests: Array<Record<string, unknown>>
  /** Number of times the stub Google script was requested. */
  scriptRequests: () => number
}

function stubScript(credential: string): string {
  return `(function () {
  var state = { config: null, options: null, clicks: 0 };
  window.__gcGoogleStub = state;
  window.google = { accounts: { id: {
    initialize: function (config) { state.config = config; },
    renderButton: function (parent, options) {
      state.options = options;
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Sign in with Google';
      button.setAttribute('data-gc-google-button', 'true');
      button.style.cssText = 'height:44px;padding:0 18px;border:1px solid #333;background:#fff;font:inherit;cursor:pointer;';
      button.addEventListener('click', function () {
        state.clicks += 1;
        if (state.config && typeof state.config.callback === 'function') {
          state.config.callback({ credential: ${JSON.stringify(credential)} });
        }
      });
      parent.replaceChildren(button);
    }
  } } };
})();`
}

/**
 * Installs the stub Google script and the /api/auth/google fixture on `page`.
 * Register it before the member selects a university on step 3.
 */
export async function routeGoogleSignIn(
  page: Page,
  options: RouteGoogleSignInOptions = {},
): Promise<GoogleSignInRecorder> {
  const email = options.email ?? E2E_STUDENT_EMAIL
  const university = options.university ?? E2E_UNIVERSITY
  const requests: Array<Record<string, unknown>> = []
  let scriptRequests = 0

  await page.route('https://accounts.google.com/gsi/client', async (route: Route) => {
    scriptRequests += 1
    if (options.blockScript) {
      await route.abort('blockedbyclient')
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      headers: { 'cache-control': 'no-store' },
      body: stubScript(E2E_GOOGLE_CREDENTIAL),
    })
  })

  await page.route('**/api/auth/google', async (route: Route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>
    const index = requests.length
    requests.push(body)
    const override = options.respond?.(body, index) ?? null
    if (override) {
      await route.fulfill({
        status: override.status,
        contentType: 'application/json',
        body: JSON.stringify(override.body),
      })
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ticket: E2E_VERIFICATION_TICKET,
        email,
        university,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      }),
    })
  })

  return { requests, scriptRequests: () => scriptRequests }
}

/** Clicks the stub Google button on step 3 and waits for the verified state. */
export async function verifyWithGoogle(page: Page): Promise<void> {
  const section = page.locator('#signup-verify')
  await expect(section).toHaveAttribute('data-state', /^(ready|verifying)$/)
  await section.getByRole('button', { name: 'Sign in with Google' }).click()
}

/** Waits until the verification card shows the verified state. */
export async function expectVerifiedWithGoogle(
  page: Page,
  email: string = E2E_STUDENT_EMAIL,
): Promise<void> {
  const section = page.locator('#signup-verify')
  await expect(section).toHaveAttribute('data-state', 'done')
  await expect(section).toContainText('Verified with Google')
  await expect(section).toContainText(email)
}
