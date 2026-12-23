import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseServerEnv, type ServerEnv } from '@getconnected/contracts'
import { createPrismaClient, type PrismaClient } from '@getconnected/db'
import { createApp } from './app.js'
import { MemoryLiveState, type LiveState } from './live-state.js'
import { createLogger } from './logger.js'

const baseSource = {
  // CI's unit-test job provides its own PostgreSQL service through DATABASE_URL;
  // a local run falls back to the embedded development database.
  DATABASE_URL:
    process.env.DATABASE_URL ??
    'postgresql://getconnected:local_dev_only_change_me@127.0.0.1:5432/getconnected',
  APP_SECRET: 'local-test-secret-that-is-long-enough-1234',
  LOG_LEVEL: 'silent',
  NODE_ENV: 'test',
}

const env: ServerEnv = parseServerEnv(baseSource)

interface Harness {
  baseUrl: string
  close: () => Promise<void>
}

async function listen(
  prisma: PrismaClient,
  liveState: LiveState,
  source: ServerEnv = env,
): Promise<Harness> {
  const app = createApp({
    env: source,
    logger: createLogger('silent'),
    prisma,
    liveState,
  })
  const server: Server = createServer(app)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      }),
  }
}

describe('API health endpoints (real PostgreSQL)', () => {
  let prisma: PrismaClient
  let harness: Harness

  beforeAll(async () => {
    prisma = createPrismaClient({ connectionString: env.DATABASE_URL, maxConnections: 2 })
    harness = await listen(prisma, new MemoryLiveState())
  })

  afterAll(async () => {
    await harness.close()
    await prisma.$disconnect()
  })

  it('GET /api/health/live returns 200 with liveness payload and request id header', async () => {
    const response = await fetch(`${harness.baseUrl}/api/health/live`, {
      headers: { 'x-request-id': 'test-request-0001' },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('x-request-id')).toBe('test-request-0001')
    expect(response.headers.get('x-powered-by')).toBeNull()
    const body = (await response.json()) as Record<string, unknown>
    expect(body).toMatchObject({ status: 'ok', service: 'api', requestId: 'test-request-0001' })
    expect(typeof body['uptimeSeconds']).toBe('number')
  })

  it('generates a request id when the incoming one is malformed', async () => {
    const response = await fetch(`${harness.baseUrl}/api/health/live`, {
      headers: { 'x-request-id': 'bad id!' },
    })
    const header = response.headers.get('x-request-id') ?? ''
    expect(header).not.toBe('bad id!')
    expect(header).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('GET /api/health/ready returns 200 ready when PostgreSQL and live state answer', async () => {
    const response = await fetch(`${harness.baseUrl}/api/health/ready`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      status: string
      checks: { database: { ok: boolean }; liveState: { ok: boolean; driver: string } }
    }
    expect(body.status).toBe('ready')
    expect(body.checks.database.ok).toBe(true)
    expect(body.checks.liveState).toMatchObject({ ok: true, driver: 'memory' })
  })

  it('changes readiness to 503 when the database dependency fails, without leaking details', async () => {
    const broken = createPrismaClient({
      // Port 1 on loopback refuses connections immediately.
      connectionString:
        'postgresql://getconnected:local_dev_only_change_me@127.0.0.1:1/getconnected',
      maxConnections: 1,
      connectionTimeoutMs: 500,
    })
    const brokenHarness = await listen(broken, new MemoryLiveState())
    try {
      const response = await fetch(`${brokenHarness.baseUrl}/api/health/ready`)
      expect(response.status).toBe(503)
      const text = await response.text()
      expect(text).not.toContain('postgresql://')
      expect(text).not.toContain('local_dev_only_change_me')
      expect(text).not.toContain('127.0.0.1')
      const body = JSON.parse(text) as {
        status: string
        checks: { database: { ok: boolean; reason?: string }; liveState: { ok: boolean } }
      }
      expect(body.status).toBe('not_ready')
      expect(body.checks.database.ok).toBe(false)
      expect(body.checks.database.reason).toBe('database unreachable')
      expect(body.checks.liveState.ok).toBe(true)
    } finally {
      await brokenHarness.close()
      await broken.$disconnect().catch(() => undefined)
    }
  })

  it('changes readiness to 503 when live state fails', async () => {
    const failingLive: LiveState = {
      driver: 'redis',
      ping: () => Promise.reject(new Error('down')),
      get: async () => null,
      set: async () => undefined,
      del: async () => undefined,
      incr: async () => 1,
      ttl: async () => -2,
      scan: async () => [],
      close: async () => undefined,
    }
    const liveHarness = await listen(prisma, failingLive)
    try {
      const response = await fetch(`${liveHarness.baseUrl}/api/health/ready`)
      expect(response.status).toBe(503)
      const body = (await response.json()) as {
        status: string
        checks: { database: { ok: boolean }; liveState: { ok: boolean; driver: string } }
      }
      expect(body.status).toBe('not_ready')
      expect(body.checks.database.ok).toBe(true)
      expect(body.checks.liveState).toMatchObject({ ok: false, driver: 'redis' })
    } finally {
      await liveHarness.close()
    }
  })

  it('returns the structured error envelope for unknown API routes', async () => {
    const missing = await fetch(`${harness.baseUrl}/api/does-not-exist`)
    expect(missing.status).toBe(404)
    const missingBody = (await missing.json()) as { error: { code: string; requestId: string } }
    expect(missingBody.error.code).toBe('NOT_FOUND')
    expect(missingBody.error.requestId).toBeTruthy()
  })

  it('returns a JSON 400 envelope for malformed JSON on an existing POST route', async () => {
    // Only GET routes exist in Phase 01, so mount a tiny echo to prove the parser path.
    const app = createApp({
      env,
      logger: createLogger('silent'),
      prisma,
      liveState: new MemoryLiveState(),
    })
    app.post('/api/_echo', (req, res) => {
      res.json({ received: req.body as unknown })
    })
    const server = createServer(app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      const response = await fetch(`http://127.0.0.1:${port}/api/_echo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"broken": ',
      })
      expect(response.status).toBe(400)
      const body = (await response.json()) as { error: { code: string } }
      expect(body.error.code).toBe('VALIDATION_ERROR')
    } finally {
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('trusts the gateway and private hosting hops, never a public client address', () => {
    // Hosted topology: client -> platform router (private) -> gateway (loopback)
    // -> API. Express walks X-Forwarded-For from the right and stops at the
    // first address this function rejects, which is the real client.
    const app = createApp({
      env,
      logger: createLogger('silent'),
      prisma,
      liveState: new MemoryLiveState(),
    })
    const trust = app.get('trust proxy fn') as (address: string, hop: number) => boolean
    expect(trust('127.0.0.1', 0)).toBe(true) // the gateway beside the API
    expect(trust('::ffff:127.0.0.1', 0)).toBe(true)
    expect(trust('10.0.0.5', 1)).toBe(true) // Render's internal router
    expect(trust('192.168.1.9', 1)).toBe(true)
    expect(trust('203.0.113.9', 1)).toBe(false) // a public client is never a proxy
    expect(trust('8.8.8.8', 2)).toBe(false)
  })
})
