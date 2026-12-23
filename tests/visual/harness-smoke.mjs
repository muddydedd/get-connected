#!/usr/bin/env node
// Phase 01 harness smoke test.
//
// Proves the visual pipeline works end to end without pretending any product
// screen is finished:
//   1. starts the built Next.js product server on a free port
//   2. captures screen 01 through tests/visual/capture.mjs (DPR 1.5, Edge)
//   3. checks the PNG exists and has the expected device-pixel width
//   4. runs the supplied comparator against the capture and records the status
//      it reports (EXACT or DIFF - the product state is owned by the UI ledger,
//      not by this pipeline check)
//   5. proves the comparator itself detects differences: a deliberately
//      altered copy of the screen 01 reference (in artifacts/tmp, never in
//      design/) must come back as DIFF with changed pixels
//   6. cleans up the server
//
// Output goes to artifacts/tmp/harness-smoke (git-ignored), never to
// artifacts/actual, so exploratory captures cannot be mistaken for evidence.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const outRel = 'artifacts/tmp/harness-smoke'
const outAbs = resolve(repoRoot, outRel)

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
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (response.status < 500) return response
    } catch (error) {
      last = error
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}: ${String(last)}`)
}

function run(command, args, options) {
  return new Promise((resolveRun) => {
    // No shell: node.exe is a real executable on every platform and shell mode
    // would mis-quote paths such as "C:\Program Files\nodejs\node.exe".
    const child = spawn(command, args, options)
    child.on('error', () => resolveRun(1))
    child.on('exit', (code) => resolveRun(code ?? 1))
  })
}

const webEntry = resolve(repoRoot, 'apps/web/.next/BUILD_ID')
if (!existsSync(webEntry)) {
  console.error('apps/web is not built. Run `pnpm build` first.')
  process.exit(2)
}

rmSync(outAbs, { recursive: true, force: true })
mkdirSync(outAbs, { recursive: true })

const port = await freePort()
const baseUrl = `http://127.0.0.1:${port}`

const nextBin = resolve(repoRoot, 'apps/web/node_modules/next/dist/bin/next')
const server = spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
  cwd: resolve(repoRoot, 'apps/web'),
  env: { ...process.env, NODE_ENV: 'production' },
  stdio: 'pipe',
})

let exitCode = 0
try {
  const home = await waitFor(`${baseUrl}/`)
  const html = await home.text()
  if (!html.includes('getconnected')) throw new Error('Home page did not render the product name')
  console.log(`[smoke] web server answering on ${baseUrl} (HTTP ${home.status})`)

  const captureCode = await run(
    process.execPath,
    ['tests/visual/capture.mjs', '01', '--out', outRel, '--base-url', baseUrl],
    { cwd: repoRoot, stdio: 'inherit' },
  )
  if (captureCode !== 0) throw new Error(`capture.mjs exited with ${captureCode}`)

  const pngPath = resolve(outAbs, '01-landing-page.png')
  const png = PNG.sync.read(readFileSync(pngPath))
  const screen = JSON.parse(readFileSync(resolve(repoRoot, 'design/screens.json'), 'utf8')).find(
    (s) => s.id === '01',
  )
  const expectedWidth = screen.viewport.width * screen.dpr
  if (png.width !== expectedWidth) {
    throw new Error(`Expected device-pixel width ${expectedWidth}, got ${png.width}`)
  }
  console.log(
    `[smoke] captured 01-landing-page.png ${png.width}x${png.height} device px (expected width ${expectedWidth})`,
  )

  const compareCode = await run(process.execPath, ['design/qa/compare.cjs', outRel, '01'], {
    cwd: repoRoot,
    stdio: 'inherit',
  })
  const report = JSON.parse(readFileSync(resolve(outAbs, 'comparison/report.json'), 'utf8'))
  const status = report[0]?.status
  if (!['EXACT', 'DIFF'].includes(status) || (compareCode === 0) !== (status === 'EXACT')) {
    throw new Error(`Comparator returned an inconsistent result: ${status} (exit ${compareCode})`)
  }
  console.log(
    `[smoke] comparator ran on the product capture of screen 01 and reported ${status} (product fidelity is recorded in docs/UI-COVERAGE.md)`,
  )

  // Comparator self-check: alter a copy of the reference (outside design/) and
  // make sure the comparator never calls a visibly different image EXACT.
  const probeRel = `${outRel}/comparator-probe`
  const probeAbs = resolve(repoRoot, probeRel)
  mkdirSync(probeAbs, { recursive: true })
  const reference = PNG.sync.read(readFileSync(resolve(repoRoot, 'design/png/01-landing-page.png')))
  for (let y = 10; y < 10 + 12; y += 1) {
    for (let x = 10; x < 10 + 12; x += 1) {
      const offset = (reference.width * y + x) << 2
      reference.data[offset] = reference.data[offset] ^ 0xff
      reference.data[offset + 1] = reference.data[offset + 1] ^ 0xff
      reference.data[offset + 2] = reference.data[offset + 2] ^ 0xff
    }
  }
  writeFileSync(resolve(probeAbs, '01-landing-page.png'), PNG.sync.write(reference))
  const probeCode = await run(process.execPath, ['design/qa/compare.cjs', probeRel, '01'], {
    cwd: repoRoot,
    stdio: 'inherit',
  })
  const probeReport = JSON.parse(readFileSync(resolve(probeAbs, 'comparison/report.json'), 'utf8'))
  if (
    probeCode !== 1 ||
    probeReport[0]?.status !== 'DIFF' ||
    !(probeReport[0]?.changedPixels > 0)
  ) {
    throw new Error(
      `Comparator self-check failed: altered reference came back as ${probeReport[0]?.status} (exit ${probeCode}, changed ${probeReport[0]?.changedPixels})`,
    )
  }
  console.log(
    `[smoke] comparator self-check reported DIFF (${probeReport[0].changedPixels} changed pixels) for a deliberately altered reference copy`,
  )

  const captureReport = JSON.parse(readFileSync(resolve(outAbs, 'capture-report.json'), 'utf8'))
  console.log(
    `[smoke] capture-report lists ${captureReport.registeredScenarios} registered scenario(s) from the UI ledger; this harness run is not a product fidelity result`,
  )
  console.log('HARNESS SMOKE PASS')
} catch (error) {
  console.error('HARNESS SMOKE FAIL:', error instanceof Error ? error.message : error)
  exitCode = 1
} finally {
  if (server.exitCode === null) {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      server.kill('SIGTERM')
    }
  }
}
process.exit(exitCode)
