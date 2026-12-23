import { expect, test } from '@playwright/test'

/**
 * Phase 01 end-to-end smoke: the web app renders the landing headline,
 * description and documented metadata. Screen-level flows live in their owner
 * phases (Phase 05 owns the full landing page checks).
 */
test('home page renders the landing headline and description', async ({ page }) => {
  const response = await page.goto('/')
  expect(response?.status()).toBe(200)

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')
  await expect(page).toHaveTitle(/getconnected/)
  await expect(
    page.getByText('Chat and play with university students across Bangladesh.'),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'getconnected \u2014 home' })).toBeVisible()
})

test('unknown routes use the not-found page', async ({ page }) => {
  const response = await page.goto('/this-route-does-not-exist')
  expect(response?.status()).toBe(404)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('wandered off')
})

test('security headers are present on the web origin', async ({ request }) => {
  const response = await request.get('/')
  expect(response.headers()['x-content-type-options']).toBe('nosniff')
  expect(response.headers()['x-frame-options']).toBe('DENY')
  expect(response.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin')
  expect(response.headers()['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()')
  expect(response.headers()['x-powered-by']).toBeUndefined()
})
