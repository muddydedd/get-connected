#!/usr/bin/env node
// Full-stack smoke test against BUILT artifacts:
//   gateway (:8080 default) -> API + web (Next.js production server)
// Proves the acceptance checks for Phase 01 end to end, then stops every
// process it started. Intended for CI and local verification after `pnpm build`.
//
//   node tools/smoke.mjs
//
// Requires a reachable PostgreSQL (docker compose up -d, or `pnpm local:pg`).
// Redis is optional locally (in-process fallback) unless REDIS_URL is set.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const rootEnv = resolve(repoRoot, '.env')
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolvePort(port))
    })
  })
}

async function waitFor(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'manual' })
      if (response.status < 500) return response
      last = new Error(`HTTP ${response.status}`)
    } catch (error) {
      last = error
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}: ${String(last)}`)
}

function killTree(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    child.kill('SIGTERM')
  }
}

const checks = []
function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const [apiPort, webPort, gatewayPort] = [await freePort(), await freePort(), await freePort()]
// The API/gateway run with the local NODE_ENV (production mode enforces Redis,
// https origin and non-example secrets). Next.js runs its production server.
const commonEnv = {
  ...process.env,
  NODE_ENV: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  API_PORT: String(apiPort),
  WEB_PORT: String(webPort),
  GATEWAY_PORT: String(gatewayPort),
  WEB_ORIGIN: `http://localhost:${gatewayPort}`,
  API_INTERNAL_URL: `http://127.0.0.1:${apiPort}`,
  NEXT_PUBLIC_APP_ORIGIN: `http://localhost:${gatewayPort}`,
  GATEWAY_HOST: '127.0.0.1',
}
const webEnv = { ...commonEnv, NODE_ENV: 'production' }

const children = []
try {
  if (
    !existsSync(resolve(repoRoot, 'apps/api/dist/server.js')) ||
    !existsSync(resolve(repoRoot, 'apps/gateway/dist/server.js'))
  ) {
    throw new Error('Build first: pnpm build')
  }
  children.push(
    spawn(process.execPath, ['dist/server.js'], {
      cwd: resolve(repoRoot, 'apps/api'),
      env: commonEnv,
      stdio: 'ignore',
    }),
  )
  children.push(
    spawn(process.execPath, ['dist/server.js'], {
      cwd: resolve(repoRoot, 'apps/gateway'),
      env: commonEnv,
      stdio: 'ignore',
    }),
  )
  children.push(
    spawn(
      process.execPath,
      [
        resolve(repoRoot, 'apps/web/node_modules/next/dist/bin/next'),
        'start',
        '-p',
        String(webPort),
        '-H',
        '127.0.0.1',
      ],
      { cwd: resolve(repoRoot, 'apps/web'), env: webEnv, stdio: 'ignore' },
    ),
  )

  const origin = `http://127.0.0.1:${gatewayPort}`
  await waitFor(`http://127.0.0.1:${apiPort}/api/health/live`)
  await waitFor(`http://127.0.0.1:${webPort}/`)

  const live = await (await waitFor(`${origin}/api/health/live`)).json()
  check('gateway proxies GET /api/health/live', live.status === 'ok' && live.service === 'api')

  const readyResponse = await fetch(`${origin}/api/health/ready`)
  const ready = await readyResponse.json()
  check(
    'GET /api/health/ready reports ready with real dependency status',
    readyResponse.status === 200 && ready.status === 'ready' && ready.checks.database.ok === true,
    `HTTP ${readyResponse.status} driver=${ready.checks?.liveState?.driver} db=${ready.checks?.database?.ok} (${ready.checks?.database?.latencyMs}ms) live=${ready.checks?.liveState?.ok} ${ready.checks?.liveState?.reason ?? ''}`,
  )

  const home = await fetch(`${origin}/`)
  const html = await home.text()
  check(
    'gateway serves the web app on the same origin',
    home.status === 200 && html.includes('getconnected'),
  )

  const gatewayHealth = await (await fetch(`${origin}/__gateway/health`)).json()
  check('gateway health reports api + web upstreams', gatewayHealth.status === 'ok')

  const notFound = await fetch(`${origin}/api/nope`)
  const notFoundBody = await notFound.json()
  check(
    'unknown API route returns the error envelope',
    notFound.status === 404 && notFoundBody.error?.code === 'NOT_FOUND',
  )

  const page404 = await fetch(`${origin}/missing-page-xyz`)
  check('unknown web route returns HTTP 404', page404.status === 404)
} catch (error) {
  check(
    'stack smoke completed without exceptions',
    false,
    error instanceof Error ? error.message : String(error),
  )
} finally {
  for (const child of children) killTree(child)
}

const failed = checks.filter((c) => !c.ok)
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
process.exit(failed.length ? 1 : 0)
