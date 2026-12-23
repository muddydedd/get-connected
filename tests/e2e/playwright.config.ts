import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.E2E_WEB_PORT ?? 3100)
const webPort = 3000
const gatewayPort = port
const apiUrl = process.env.E2E_API_URL ?? 'http://127.0.0.1:4000'
const origin = `http://127.0.0.1:${gatewayPort}`

/**
 * End-to-end smoke against the built apps in the real production topology
 * (Phase 11): gateway (:3100) -> Next.js (:3000) for pages, and gateway ->
 * API (:4000) for `/api/*` AND `/socket.io` (HTTP polling + WebSocket
 * upgrades). The browser therefore always talks to its own origin, exactly
 * like production; a standalone `next start` has no upgrade proxy and cannot
 * carry the realtime channel. The gateway idempotently forwards
 * `x-forwarded-host`, which the API trusts for loopback peers, so HTTP
 * requests from the gateway origin pass the CSRF origin check; the socket
 * server additionally allowlists the gateway origin via
 * `SOCKET_ALLOWED_ORIGINS`.
 *
 * The browser is the installed Microsoft Edge (same engine family as the
 * reference renders), so no browser download is needed on this machine.
 * Everything is started from built output (`pnpm build` first).
 */
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  timeout: 30_000,
  fullyParallel: false,
  // One worker by default. All specs share ONE real API process, and several
  // assert server-global state: the site-wide "N online" presence count
  // (phase 11) and the single Duo/Squad matchmaking queues where "nobody else
  // is queued" is part of the expectation (phases 12 and 13). Parallel spec
  // files would queue against each other's guests and count each other's
  // sockets. Override with E2E_WORKERS when running files that do not share
  // global state.
  workers: Number(process.env.E2E_WORKERS ?? 1),
  reporter: [['list']],
  use: {
    baseURL: origin,
    channel: process.env.E2E_BROWSER_CHANNEL ?? 'msedge',
    headless: true,
    trace: 'off',
  },
  projects: [
    {
      name: 'desktop-edge',
      use: { ...devices['Desktop Chrome'], channel: process.env.E2E_BROWSER_CHANNEL ?? 'msedge' },
    },
  ],
  webServer: [
    // API: `/api/auth/session` (SessionBoot), the `/api/*` routes and the
    // Socket.IO server. Presence leases use short timers so the realtime
    // spec can observe expiry and grace behaviour in seconds, not minutes.
    {
      command: 'node apps/api/dist/server.js',
      url: `${apiUrl}/api/health/live`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      cwd: '../..',
      env: {
        SOCKET_ALLOWED_ORIGINS: origin,
        PRESENCE_LEASE_SECONDS: process.env.E2E_PRESENCE_LEASE_SECONDS ?? '4',
        PRESENCE_GRACE_SECONDS: process.env.E2E_PRESENCE_GRACE_SECONDS ?? '1',
        // Phase 12: a fast matchmaking tick so real queue -> match and
        // cancel flows finish in under a second in the browser specs.
        MATCH_TICK_MS: process.env.E2E_MATCH_TICK_MS ?? '150',
        // Phase 18-19: both real adapters (Ludo for Duo/Squad, Chess for Duo)
        // are registered in every environment; no test-only game adapter is
        // enabled in the E2E topology.
        // Post-handoff owner feature: a placeholder Google web client ID so
        // the API reports student-email verification as configured. Browser
        // specs intercept POST /api/auth/google with a fixture response, and
        // no real Google token ever reaches this process.
        GOOGLE_CLIENT_ID:
          process.env.E2E_GOOGLE_CLIENT_ID ??
          '123456789012-e2etestclient.apps.googleusercontent.com',
      },
    },
    // Web: the built Next.js production server, pages only.
    {
      command: `pnpm --filter @getconnected/web exec next start -p ${webPort} -H 127.0.0.1`,
      url: `http://127.0.0.1:${webPort}/`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      cwd: '../..',
      env: {
        // Read at request time by /signup. Browser specs stub the Google
        // Identity Services script and /api/auth/google (tests/e2e/helpers/google.ts).
        GOOGLE_CLIENT_ID:
          process.env.E2E_GOOGLE_CLIENT_ID ??
          '123456789012-e2etestclient.apps.googleusercontent.com',
      },
    },
    // Gateway: same-origin entry point. Readiness requires both upstreams.
    {
      command: 'node apps/gateway/dist/server.js',
      url: `${origin}/__gateway/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      cwd: '../..',
      env: {
        GATEWAY_PORT: String(gatewayPort),
        GATEWAY_HOST: '127.0.0.1',
        WEB_PORT: String(webPort),
        API_INTERNAL_URL: apiUrl,
      },
    },
  ],
})
