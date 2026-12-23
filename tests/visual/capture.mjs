#!/usr/bin/env node
// Visual capture harness for getconnected (Minimal Retro v2).
//
// Captures REAL screens from the running product server with Playwright using
// the exact viewport, DPR and PNG filename from design/screens.json, then the
// supplied comparator (design/qa/compare.cjs) turns them into EXACT/DIFF/SIZE
// evidence.
//
// Usage (the product must already be running, e.g. `pnpm dev` or `pnpm start`):
//   node tests/visual/capture.mjs                        # all 54 -> artifacts/actual
//   node tests/visual/capture.mjs 01 14 45 52 53         # subset
//   node tests/visual/capture.mjs --only 01 --out artifacts/tmp/smoke
//   node tests/visual/capture.mjs --base-url http://127.0.0.1:8080 --registered
//
// Options:
//   --out <dir>        output directory (default artifacts/actual)
//   --base-url <url>   origin to capture (default VISUAL_BASE_URL, then NEXT_PUBLIC_APP_ORIGIN, then http://localhost:8080)
//   --registered       only screens whose scenario is registered as "ready"
//   --channel <name>   browser channel (default msedge; the references were rendered with Edge 159)
//   --headed           show the browser
//
// The harness NEVER writes into design/ and never labels reference-only
// renders as product tests.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { planFor } from './scenarios.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const rootEnv = resolve(repoRoot, '.env')
if (existsSync(rootEnv)) {
  try {
    process.loadEnvFile(rootEnv)
  } catch {
    // ignore a malformed .env here; the app itself reports configuration errors
  }
}

function parseArgs(argv) {
  const options = {
    out: 'artifacts/actual',
    baseUrl:
      process.env.VISUAL_BASE_URL || process.env.NEXT_PUBLIC_APP_ORIGIN || 'http://localhost:8080',
    channel: process.env.VISUAL_BROWSER_CHANNEL || 'msedge',
    registeredOnly: false,
    headed: false,
    ids: [],
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--out') options.out = argv[++i]
    else if (arg === '--base-url') options.baseUrl = argv[++i]
    else if (arg === '--channel') options.channel = argv[++i]
    else if (arg === '--registered') options.registeredOnly = true
    else if (arg === '--headed') options.headed = true
    else if (arg === '--only') options.ids.push(argv[++i])
    else if (/^\d{2}$/.test(arg)) options.ids.push(arg)
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return options
}

const options = parseArgs(process.argv.slice(2))
if (options.help) {
  console.log(
    readFileSync(fileURLToPath(import.meta.url), 'utf8')
      .split('\n')
      .slice(1, 24)
      .join('\n'),
  )
  process.exit(0)
}

const screens = JSON.parse(readFileSync(resolve(repoRoot, 'design/screens.json'), 'utf8'))
const outDir = isAbsolute(options.out) ? options.out : resolve(repoRoot, options.out)

if (outDir === resolve(repoRoot, 'design/png') || outDir.startsWith(resolve(repoRoot, 'design'))) {
  console.error('Refusing to write captures into design/. Choose another --out directory.')
  process.exit(2)
}

const wanted = screens.filter((screen) => {
  if (options.ids.length && !options.ids.includes(screen.id)) return false
  if (options.registeredOnly && planFor(screen).status !== 'ready') return false
  return true
})

if (!wanted.length) {
  console.error('No screens selected.')
  process.exit(2)
}

mkdirSync(outDir, { recursive: true })

const baseUrl = options.baseUrl.replace(/\/$/, '')
const report = []
const startedAt = new Date().toISOString()

let browser
try {
  browser = await chromium.launch({ channel: options.channel, headless: !options.headed })
} catch (error) {
  console.error(
    `Unable to launch browser channel "${options.channel}": ${error instanceof Error ? error.message : error}\n` +
      'Install Microsoft Edge 159+ or pass --channel chromium (after `npx playwright install chromium`).',
  )
  process.exit(3)
}

for (const screen of wanted) {
  const plan = planFor(screen)
  const first = screen.viewport.width
  // 52 and 53 are the only phone references; they use 430x900 at DPR 3 without mobile emulation.
  const context = await browser.newContext({
    viewport: { width: first, height: screen.viewport.height },
    deviceScaleFactor: screen.dpr,
    isMobile: false,
    locale: 'en-US',
    timezoneId: 'Asia/Dhaka',
    reducedMotion: 'no-preference',
    colorScheme: 'dark',
  })
  const page = await context.newPage()
  const consoleErrors = []
  page.on('pageerror', (error) => consoleErrors.push(String(error)))

  const url = `${baseUrl}${plan.route}`
  const entry = {
    id: screen.id,
    file: screen.file,
    status: 'captured',
    registered: plan.registered,
    scenarioStatus: plan.status,
    ownerPhase: plan.owner,
    url,
    viewport: screen.viewport,
    dpr: screen.dpr,
    capturedAt: null,
    note: plan.note,
  }

  try {
    if (typeof plan.prepare === 'function') await plan.prepare(page, { baseUrl, screen })
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
    entry.httpStatus = response?.status() ?? null
    if (plan.waitFor) await page.waitForSelector(plan.waitFor, { timeout: 15_000 })
    else await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined)

    // Runs in the browser page context, where `document` exists.
    /* global document */
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(
        Array.from(document.images, (image) =>
          image.complete ? undefined : image.decode().catch(() => undefined),
        ),
      )
      // Do NOT pre-decode CSS background artwork through `new Image()` here:
      // doing so was tried in Phase 22 and changed how Chromium later
      // rasterised sprite-sheet avatars, the theme glyph and the hero art
      // (deterministic pixel diffs on screens 01, 20, 52...). The browser
      // paints CSS backgrounds after they load, and `animations: 'disabled'`
      // plus the settle delay below proved stable across repeated captures.
    })
    await page.waitForTimeout(150)

    const target = resolve(outDir, screen.file)
    await page.screenshot({
      path: target,
      fullPage: true,
      scale: 'device',
      animations: 'disabled',
      caret: 'hide',
    })
    entry.capturedAt = new Date().toISOString()
    entry.bytes = readFileSync(target).length
  } catch (error) {
    entry.status = 'capture_failed'
    entry.error = error instanceof Error ? error.message : String(error)
  } finally {
    if (consoleErrors.length) entry.pageErrors = consoleErrors.slice(0, 3)
    report.push(entry)
    await context.close()
  }
}

await browser.close()

const summary = {
  harness: 'tests/visual/capture.mjs',
  startedAt,
  finishedAt: new Date().toISOString(),
  baseUrl,
  browserChannel: options.channel,
  outDir: options.out,
  registeredScenarios: report.filter((r) => r.registered && r.scenarioStatus === 'ready').length,
  captured: report.filter((r) => r.status === 'captured').length,
  failed: report.filter((r) => r.status === 'capture_failed').length,
  notice:
    'Screens marked registered=false or scenarioStatus!=="ready" are exploratory captures of the current app, not verified product states.',
  results: report,
}
writeFileSync(resolve(outDir, 'capture-report.json'), JSON.stringify(summary, null, 2))

console.table(
  report.map((r) => ({
    id: r.id,
    status: r.status,
    scenario: r.scenarioStatus,
    http: r.httpStatus ?? '-',
    bytes: r.bytes ?? '-',
  })),
)
console.log(`Captured ${summary.captured}/${report.length} screens into ${outDir}`)
console.log(
  'Next: node design/qa/compare.cjs ' +
    options.out +
    (options.ids.length ? ' ' + options.ids.join(' ') : ''),
)
if (summary.failed) process.exitCode = 1
