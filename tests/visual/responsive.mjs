#!/usr/bin/env node
/* global window, document, getComputedStyle */
// Phase 22 responsive captures (UI22 / P22.04).
//
// Captures representative REAL app screens at phone, tablet and desktop
// widths. This is NOT the reference comparison harness: the reference
// screenshots and `design/qa/compare.cjs` stay separate (tests/visual/capture.mjs
// + artifacts/actual). These captures are device evidence for the inferred
// breakpoints and live under artifacts/phase22/responsive/.
//
// Usage (product must be running, e.g. artifacts/tmp/start-cap.ps1):
//   node tests/visual/responsive.mjs
//   node tests/visual/responsive.mjs --base-url http://127.0.0.1:3100 --ids 01,13,52
//   node tests/visual/responsive.mjs --viewports 360x800,768x1024,1440x960
//
// Options:
//   --out <dir>         output directory (default artifacts/phase22/responsive)
//   --base-url <url>    origin (default VISUAL_BASE_URL, then http://127.0.0.1:3100)
//   --ids <a,b,c>       screen ids from design/screens.json
//   --viewports <w>x<h,...>
//   --dpr <n>           device scale factor (default 1.5)
//   --channel <name>    browser channel (default msedge)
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
    // The app reports configuration errors itself.
  }
}

const DEFAULT_IDS = [
  '01', // landing
  '03', // login
  '07', // rooms
  '09', // duo room (chat + participants)
  '11', // ludo board
  '12', // chess board
  '13', // member dashboard
  '18', // private messages
  '27', // feedback form
  '28', // community guidelines (finalised copy)
  '29', // privacy policy (finalised copy)
  '33', // owner user directory
  '38', // 404
  '39', // offline
  '45', // Sakura profile, desktop reference
  '49', // guest signup prompt over a room
  '52', // phone profile (reference exactness lives in artifacts/actual)
  '53', // phone profile
  '54', // avatar gallery dialog
]
const DEFAULT_VIEWPORTS = ['360x800', '390x844', '430x900', '768x1024', '1440x960']

function arg(name, fallback) {
  const index = process.argv.indexOf(name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const outDir = isAbsolute(arg('--out', 'artifacts/phase22/responsive'))
  ? arg('--out', 'artifacts/phase22/responsive')
  : resolve(repoRoot, arg('--out', 'artifacts/phase22/responsive'))
if (
  outDir === resolve(repoRoot, 'design') ||
  outDir.startsWith(resolve(repoRoot, 'design') + '/')
) {
  console.error('Refusing to write captures into design/.')
  process.exit(2)
}
const baseUrl = arg('--base-url', process.env.VISUAL_BASE_URL || 'http://127.0.0.1:3100').replace(
  /\/$/,
  '',
)
const channel = arg('--channel', process.env.VISUAL_BROWSER_CHANNEL || 'msedge')
const dpr = Number(arg('--dpr', '1.5'))
const ids = arg('--ids', DEFAULT_IDS.join(','))
  .split(',')
  .map((id) => id.trim().padStart(2, '0'))
  .filter(Boolean)
const viewports = arg('--viewports', DEFAULT_VIEWPORTS.join(','))
  .split(',')
  .map((entry) => {
    const [width, height] = entry.split('x').map(Number)
    if (!width || !height) throw new Error(`Bad viewport: ${entry}`)
    return { width, height }
  })

const screens = JSON.parse(readFileSync(resolve(repoRoot, 'design/screens.json'), 'utf8'))
const wanted = ids.map((id) => {
  const screen = screens.find((entry) => entry.id === id)
  if (!screen) throw new Error(`Unknown screen id ${id}`)
  return screen
})

mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch({ channel, headless: true })
const results = []
for (const screen of wanted) {
  const plan = planFor(screen)
  for (const viewport of viewports) {
    const file = `${screen.id}-${viewport.width}.png`
    const entry = {
      id: screen.id,
      file,
      route: plan.route,
      viewport,
      dpr,
      status: 'captured',
      note: plan.note ? String(plan.note).slice(0, 140) : null,
    }
    // Phone-width contexts are touch-capable so coarse-pointer styles apply,
    // matching a real handset; tablet and desktop stay fine-pointer.
    const touch = viewport.width < 768
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: dpr,
      isMobile: false,
      hasTouch: touch,
      locale: 'en-US',
      timezoneId: 'Asia/Dhaka',
      reducedMotion: 'no-preference',
      colorScheme: 'dark',
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    try {
      if (typeof plan.prepare === 'function') await plan.prepare(page, { baseUrl, screen })
      const response = await page.goto(`${baseUrl}${plan.route}`, {
        waitUntil: 'domcontentloaded',
        timeout: 30_000,
      })
      entry.httpStatus = response?.status() ?? null
      if (plan.waitFor) await page.waitForSelector(plan.waitFor, { timeout: 15_000 })
      else await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined)
      await page.evaluate(async () => {
        await document.fonts.ready
        await Promise.all(
          Array.from(document.images, (image) =>
            image.complete ? undefined : image.decode().catch(() => undefined),
          ),
        )
      })
      await page.waitForTimeout(200)
      entry.layout = await page.evaluate(() => {
        const root = document.documentElement
        const viewportWidth = root.clientWidth
        // Elements that stick out past the viewport without being clipped by
        // an ancestor with overflow hidden/auto/scroll.
        const clipped = (element) => {
          for (let node = element.parentElement; node; node = node.parentElement) {
            const style = getComputedStyle(node)
            if (['hidden', 'auto', 'scroll', 'clip'].includes(style.overflowX)) return true
          }
          return false
        }
        const offenders = []
        for (const element of document.querySelectorAll('body *')) {
          const rect = element.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          if (rect.right > viewportWidth + 1 || rect.left < -1) {
            if (!clipped(element)) {
              offenders.push(
                `${element.tagName.toLowerCase()}.${String(element.className).split(' ')[0]} [${Math.round(rect.left)}..${Math.round(rect.right)}]`,
              )
            }
          }
        }
        return {
          viewportWidth,
          scrollWidth: root.scrollWidth,
          overflowX: root.scrollWidth - viewportWidth,
          unclippedOffenders: offenders.slice(0, 6),
          scrollHeight: root.scrollHeight,
        }
      })
      // Return to the top before capturing the whole page.
      await page.evaluate(() => window.scrollTo(0, 0))
      const target = resolve(outDir, file)
      await page.screenshot({
        path: target,
        fullPage: true,
        scale: 'device',
        animations: 'disabled',
        caret: 'hide',
      })
      entry.bytes = readFileSync(target).length
    } catch (error) {
      entry.status = 'capture_failed'
      entry.error = error instanceof Error ? error.message : String(error)
    } finally {
      if (errors.length) entry.pageErrors = errors.slice(0, 3)
      results.push(entry)
      await context.close()
    }
  }
  const done = results.filter((r) => r.id === screen.id)
  console.log(
    `${screen.id} ${plan.route} -> ${done.map((r) => `${r.viewport.width}:${r.status === 'captured' ? (r.layout?.overflowX ?? 0) + 'px-overflow' : 'FAILED'}`).join(' ')}`,
  )
}
await browser.close()

const report = {
  harness: 'tests/visual/responsive.mjs',
  capturedAt: new Date().toISOString(),
  baseUrl,
  channel,
  dpr,
  note: 'Device evidence for P22.04/UI22 inferred breakpoints. Not a reference comparison; reference rows stay in artifacts/actual/report.json.',
  captured: results.filter((r) => r.status === 'captured').length,
  failed: results.filter((r) => r.status !== 'captured').length,
  overflowing: results.filter((r) => (r.layout?.overflowX ?? 0) > 0).length,
  results,
}
writeFileSync(resolve(outDir, 'responsive-report.json'), JSON.stringify(report, null, 2))
console.log(
  `Captured ${report.captured}/${results.length}; page-level horizontal overflow in ${report.overflowing}; failed ${report.failed}.`,
)
for (const entry of results) {
  if (entry.status !== 'captured') continue
  if ((entry.layout?.overflowX ?? 0) > 0 || (entry.layout?.unclippedOffenders?.length ?? 0) > 0) {
    console.log(
      `  overflow ${entry.id} @${entry.viewport.width}: scrollWidth=${entry.layout.scrollWidth} offenders=${entry.layout.unclippedOffenders.join(' | ')}`,
    )
  }
}
if (report.failed) process.exitCode = 1
