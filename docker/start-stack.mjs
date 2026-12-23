#!/usr/bin/env node
// Start the built same-origin stack in one container (Phase 24, P24.01):
//   gateway (public port from PORT / GATEWAY_PORT / 8080, host GATEWAY_HOST)
//     -> /api/* and /socket.io/* -> API  (127.0.0.1:API_PORT, default 4000)
//     -> everything else         -> web  (127.0.0.1:WEB_PORT, default 3000)
//
// Used by docker/entrypoint.sh. Requires `pnpm build` (dist/ and .next/
// must already exist). This is a long-running process manager for a
// persistent container or VM: never place the socket API on a short-lived
// serverless function runtime.
//
// Signals: SIGTERM/SIGINT are forwarded to all three children; the gateway
// stops accepting first, then the API and Next.js finish their in-flight
// requests (each has its own shutdown handling). Children still alive after
// 12 s are killed. If any child exits unexpectedly the whole stack stops so
// the platform restarts a clean container.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const webPort = process.env.WEB_PORT?.trim() || '3000'
const apiPort = process.env.API_PORT?.trim() || '4000'
const apiTarget = process.env.API_INTERNAL_URL?.trim() || `http://127.0.0.1:${apiPort}`
const webTarget = `http://127.0.0.1:${webPort}`
const apiEntry = resolve(repoRoot, 'apps/api/dist/server.js')
const gatewayEntry = resolve(repoRoot, 'apps/gateway/dist/server.js')
const nextBin = resolve(repoRoot, 'apps/web/node_modules/next/dist/bin/next')

for (const file of [
  apiEntry,
  gatewayEntry,
  nextBin,
  resolve(repoRoot, 'apps/web/.next/BUILD_ID'),
]) {
  if (!existsSync(file)) {
    console.error(`[start-stack] missing build artifact: ${file} (run "pnpm build")`)
    process.exit(1)
  }
}

/** @type {Array<{ name: string; child: import('node:child_process').ChildProcess }>} */
const running = []
let stopping = false
let exitCode = 0

function launch(name, args, cwd) {
  const child = spawn(process.execPath, args, { cwd, env: process.env, stdio: 'inherit' })
  running.push({ name, child })
  child.on('error', (error) => {
    console.error(`[start-stack] ${name} failed to start: ${error.message}`)
    void stop(1)
  })
  child.on('exit', (code, signal) => {
    if (stopping) return
    console.error(`[start-stack] ${name} exited unexpectedly (code=${code}, signal=${signal})`)
    void stop(1)
  })
  return child
}

let finished = false
async function stop(code) {
  if (finished) return
  exitCode = code
  if (stopping) return
  stopping = true
  console.log('[start-stack] stopping API, web and gateway')
  // Gateway first so new public requests stop arriving while the API and web
  // finish what they already accepted.
  for (const { child } of [...running].reverse()) {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGTERM')
      } catch {
        // already gone
      }
    }
  }
  const deadline = Date.now() + 12_000
  while (running.some((c) => c.child.exitCode === null && c.child.signalCode === null)) {
    if (Date.now() > deadline) break
    await new Promise((r) => setTimeout(r, 100))
  }
  for (const { child } of running) {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL')
      } catch {
        // already gone
      }
    }
  }
  finished = true
  process.exit(exitCode)
}

process.on('SIGINT', () => void stop(0))
process.on('SIGTERM', () => void stop(0))
process.on('SIGHUP', () => void stop(0))

async function answers(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'manual' })
    return response.status < 500
  } catch {
    return false
  }
}

// The gateway opens the public port. Start it only after the API and Next.js
// answer on loopback, so the platform's first port probe reaches a ready web
// app instead of logging a proxy error while Next.js is still booting.
async function waitForUpstreams(timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs
  let apiReady = false
  let webReady = false
  while (!stopping && !(apiReady && webReady)) {
    if (!apiReady) apiReady = await answers(`${apiTarget}/api/health/live`)
    if (!stopping && !webReady) webReady = await answers(`${webTarget}/`)
    if (apiReady && webReady) return
    if (Date.now() >= deadline) {
      console.error(
        `[start-stack] upstreams not ready after ${Math.round(timeoutMs / 1000)}s (api=${apiReady}, web=${webReady}); starting the gateway anyway`,
      )
      return
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250))
  }
}

// API and web come up behind the gateway, in that order.
launch('api', [apiEntry], resolve(repoRoot, 'apps/api'))
launch('web', [nextBin, 'start', '-p', webPort, '-H', '127.0.0.1'], resolve(repoRoot, 'apps/web'))
await waitForUpstreams()
if (!stopping) {
  // http-proxy@1.18.1 (the latest release) still calls util._extend when it
  // builds an outgoing request, which prints a DEP0060 deprecation notice on
  // Node 26 for the first proxied request. Silence only that notice so the
  // container log stays clean; every other warning and deprecation still shows.
  launch('gateway', ['--disable-warning=DEP0060', gatewayEntry], resolve(repoRoot, 'apps/gateway'))
  console.log('[start-stack] API, web and gateway started')
}
