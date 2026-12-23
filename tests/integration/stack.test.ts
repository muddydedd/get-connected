/**
 * Integration test for the single-origin stack:
 *   browser -> gateway (:GATEWAY_PORT) -> /api + /socket.io -> API
 *                                     -> everything else   -> web
 *
 * The API and gateway are started as real built processes. The web app is
 * replaced by a tiny stub HTTP server so the test proves routing/WebSocket
 * proxying without waiting for a Next.js production build. The real Next.js
 * web app is exercised by tests/e2e and tools/smoke.mjs.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL (DATABASE_URL in the
 * root .env or environment).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { io as ioClient } from 'socket.io-client'
import { parseServerEnv } from '@getconnected/contracts'

const repoRoot = resolve(import.meta.dirname, '../..')
const rootEnv = resolve(repoRoot, '.env')
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)

const baseEnv = parseServerEnv(process.env)

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address() as AddressInfo
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
  return port
}

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<Response> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      return await fetch(url, { signal: AbortSignal.timeout(1500) })
    } catch (error) {
      lastError = error
      await new Promise((resolveSleep) => setTimeout(resolveSleep, 200))
    }
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`)
}

function stopChild(child: ChildProcess | undefined): Promise<void> {
  return new Promise((resolveStop) => {
    if (!child || child.exitCode !== null) return resolveStop()
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolveStop()
    }, 5000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolveStop()
    })
    child.kill()
  })
}

describe('single-origin stack through the gateway', () => {
  let webStub: Server
  let apiProcess: ChildProcess | undefined
  let gatewayProcess: ChildProcess | undefined
  let gatewayUrl = ''
  let webPort = 0
  let apiPort = 0

  beforeAll(async () => {
    webPort = await freePort()
    apiPort = await freePort()
    const gatewayPort = await freePort()

    webStub = createServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<!doctype html><title>stub web</title><h1>stub web home</h1>')
        return
      }
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('stub 404')
    })
    await new Promise<void>((resolveListen) => webStub.listen(webPort, '127.0.0.1', resolveListen))

    const commonEnv = {
      ...process.env,
      NODE_ENV: 'test' as const,
      LOG_LEVEL: 'warn' as const,
      APP_SECRET: baseEnv.APP_SECRET,
      DATABASE_URL: baseEnv.DATABASE_URL,
      REDIS_URL: '',
      API_PORT: String(apiPort),
      WEB_PORT: String(webPort),
      GATEWAY_PORT: String(gatewayPort),
      WEB_ORIGIN: `http://localhost:${gatewayPort}`,
      API_INTERNAL_URL: `http://127.0.0.1:${apiPort}`,
      GATEWAY_HOST: '127.0.0.1',
    }

    apiProcess = spawn(process.execPath, ['dist/server.js'], {
      cwd: resolve(repoRoot, 'apps/api'),
      env: commonEnv,
      stdio: 'pipe',
    })
    gatewayProcess = spawn(process.execPath, ['dist/server.js'], {
      cwd: resolve(repoRoot, 'apps/gateway'),
      env: commonEnv,
      stdio: 'pipe',
    })

    gatewayUrl = `http://127.0.0.1:${gatewayPort}`

    const live = await waitForHttp(`http://127.0.0.1:${apiPort}/api/health/live`)
    expect(live.status).toBe(200)
    // The gateway has no readiness URL of its own for /api; wait for its health.
    const gatewayHealth = await waitForHttp(`${gatewayUrl}/__gateway/health`)
    expect([200, 503]).toContain(gatewayHealth.status)
  })

  afterAll(async () => {
    await Promise.all([stopChild(gatewayProcess), stopChild(apiProcess)])
    await new Promise<void>((resolveClose) => webStub.close(() => resolveClose()))
  })

  it('proxies API liveness on the browser origin', async () => {
    const response = await fetch(`${gatewayUrl}/api/health/live`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { status: string; service: string }
    expect(body).toMatchObject({ status: 'ok', service: 'api' })
  })

  it('proxies API readiness including the database check', async () => {
    const response = await fetch(`${gatewayUrl}/api/health/ready`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      status: string
      checks: { database: { ok: boolean }; liveState: { ok: boolean; driver: string } }
    }
    expect(body.status).toBe('ready')
    expect(body.checks.database.ok).toBe(true)
    expect(body.checks.liveState.driver).toBe('memory')
  })

  it('keeps error envelopes and request ids intact across the proxy', async () => {
    const response = await fetch(`${gatewayUrl}/api/no-such-route`, {
      headers: { 'x-request-id': 'integration-req-123' },
    })
    expect(response.status).toBe(404)
    const body = (await response.json()) as { error: { code: string; requestId: string } }
    expect(body.error).toMatchObject({ code: 'NOT_FOUND', requestId: 'integration-req-123' })
  })

  it('routes non-API paths to the web upstream on the same origin', async () => {
    const response = await fetch(`${gatewayUrl}/`)
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('stub web home')

    const other = await fetch(`${gatewayUrl}/some/client/route`)
    expect(other.status).toBe(404)
    expect(await other.text()).toBe('stub 404')
  })

  it('reports both upstreams through the gateway health endpoint', async () => {
    const response = await fetch(`${gatewayUrl}/__gateway/health`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      status: string
      checks: { api: { ok: boolean }; web: { ok: boolean } }
    }
    expect(body.status).toBe('ok')
    expect(body.checks.api.ok).toBe(true)
    expect(body.checks.web.ok).toBe(true)
  })

  it('upgrades Socket.IO WebSocket connections through the gateway and answers a ping', async () => {
    const socket = ioClient(gatewayUrl, {
      path: '/socket.io',
      transports: ['websocket'],
      reconnection: false,
      timeout: 5000,
    })
    try {
      await new Promise<void>((resolveConnect, rejectConnect) => {
        socket.once('connect', () => resolveConnect())
        socket.once('connect_error', (error) => rejectConnect(error))
      })
      expect(socket.connected).toBe(true)
      const sentAt = Date.now()
      const pong = await new Promise<{ sentAt: number; receivedAt: number }>(
        (resolvePong, rejectPong) => {
          socket
            .timeout(4000)
            .emit(
              'transport:ping',
              { sentAt },
              (error: Error | null, reply: { sentAt: number; receivedAt: number }) => {
                if (error) rejectPong(error)
                else resolvePong(reply)
              },
            )
        },
      )
      expect(pong.sentAt).toBe(sentAt)
      expect(pong.receivedAt).toBeGreaterThanOrEqual(sentAt)
    } finally {
      socket.close()
    }
  })
})
