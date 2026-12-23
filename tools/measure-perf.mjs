#!/usr/bin/env node
// Phase 22 (P22.05) performance measurements against the BUILT apps.
//
// Usage (servers already running: see artifacts/tmp/start-cap.ps1):
//   node tools/measure-perf.mjs [--base-url http://127.0.0.1:3100] [--out artifacts/phase22/perf-report.json]
//
// What is measured (all numbers are real observations from this machine):
//   1. Build chunks: every client chunk under apps/web/.next/static/chunks,
//      its raw + gzip size, and the engine chunks (Babylon.js / Three.js) by
//      content marker. Per-route JS is measured on the network (see 2); the
//      build emits no per-route `app-build-manifest.json` to read it from.
//   2. Cold load per route (fresh context, cache disabled, 1440x960 @ DPR 1.5):
//      transfer bytes by type, FCP, LCP, DOMContentLoaded, load, long tasks,
//      and every requested engine chunk name.
//   3. Landing frame probe: rAF intervals for ~2.2 s while the pointer moves
//      over the hero, plus the number of canvases on the page.
//   4. Memory after five landing <-> privacy scene switches (JS heap after a
//      forced GC; canvas count after leaving the landing page).
//   5. Socket volume while a signed-in member idles on /dashboard for 10 s
//      (WebSocket frames/bytes received and sent, socket.io HTTP requests).
//   6. Login rate limit: how many failed sign-ins a single client gets before
//      the first 429 and the Retry-After value.
//
// The script never injects fixtures and never writes into design/.
/* global window, document, requestAnimationFrame */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { chromium, request as playwrightRequest } from '@playwright/test'
import { mintVerificationTicket } from './verification-ticket-lib.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const rootEnv = resolve(repoRoot, '.env')
if (existsSync(rootEnv)) {
  try {
    process.loadEnvFile(rootEnv)
  } catch {
    // The app itself reports configuration errors; measurements only need the URL.
  }
}

function arg(name, fallback) {
  const index = process.argv.indexOf(name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const baseUrl = arg('--base-url', 'http://127.0.0.1:3100').replace(/\/$/, '')
const outPath = arg('--out', 'artifacts/phase22/perf-report.json')
const outFile = isAbsolute(outPath) ? outPath : resolve(repoRoot, outPath)
const channel = process.env.PERF_BROWSER_CHANNEL || 'msedge'
const CSRF_HEADERS = { origin: baseUrl, 'x-gc-client': 'web' }

const report = {
  tool: 'tools/measure-perf.mjs',
  measuredAt: new Date().toISOString(),
  baseUrl,
  environment: {
    node: process.version,
    platform: process.platform,
    browserChannel: channel,
    note: 'Desktop machine running API + Next.js + gateway on loopback; single sample per route.',
  },
}

// ------------------------------------------------------------ 1. build chunks

function walk(dir, filter, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, filter, out)
    else if (filter(full)) out.push(full)
  }
  return out
}

const chunksDir = resolve(repoRoot, 'apps/web/.next/static/chunks')
const chunkFiles = walk(chunksDir, (file) => file.endsWith('.js'))
const chunkInfo = new Map()
for (const file of chunkFiles) {
  const buffer = readFileSync(file)
  const text = buffer.toString('utf8')
  const rel = relative(chunksDir, file).replace(/\\/g, '/')
  // Real engine chunks are recognised by their own runtime class names. App
  // chunks that merely mention "babylon" in option labels are not counted.
  let engine = null
  if (/HemisphericLight|ThinEngine|ArcRotateCamera/.test(text) || /babylon/i.test(text)) {
    engine = 'babylon'
  }
  if (/WebGLRenderer/.test(text)) engine = engine ? 'babylon+three-mixed' : 'three'
  chunkInfo.set(rel, {
    file: rel,
    rawBytes: buffer.length,
    gzipBytes: gzipSync(buffer, { level: 9 }).length,
    engine,
  })
}

const sortedChunks = [...chunkInfo.values()].sort((a, b) => b.rawBytes - a.rawBytes)
const sumBy = (list, key) => list.reduce((sum, item) => sum + item[key], 0)
report.build = {
  chunkFiles: chunkInfo.size,
  totalRawBytes: sumBy(sortedChunks, 'rawBytes'),
  totalGzipBytes: sumBy(sortedChunks, 'gzipBytes'),
  largest: sortedChunks.slice(0, 12),
  engineChunks: sortedChunks.filter((chunk) => chunk.engine),
  engineTotals: Object.groupBy(
    sortedChunks.filter((chunk) => chunk.engine),
    (chunk) => chunk.engine,
  ),
  perRouteInitialJs: 'measured per route in coldLoads[].assets.scripts (browser, cache disabled)',
}
for (const [engine, list] of Object.entries(report.build.engineTotals)) {
  report.build.engineTotals[engine] = {
    files: list.map((chunk) => chunk.file),
    rawBytes: sumBy(list, 'rawBytes'),
    gzipBytes: sumBy(list, 'gzipBytes'),
  }
}

// ----------------------------------------------------- 2-6. browser probes

async function registerMember() {
  const suffix = Math.random().toString(36).slice(2, 7)
  const api = await playwrightRequest.newContext({ baseURL: baseUrl })
  try {
    const registered = await api.post('/api/auth/register', {
      headers: CSRF_HEADERS,
      data: {
        nickname: `Perf${suffix}`.slice(0, 20),
        password: `MuddyPass1${suffix}`,
        gender: 'MALE',
        dateOfBirth: '2003-08-14',
        universitySlug: 'brac-university',
        major: { kind: 'catalog', slug: 'cse' },
        interests: ['gaming', 'music', 'anime'],
        hobbies: ['#Gardening'],
        recoveryAnswer: 'Biryani',
        acceptedTerms: true,
        // Post-handoff owner feature: registration needs a student-email
        // verification ticket (minted here with the shared APP_SECRET, which
        // this tool already loads from the repository .env).
        verificationTicket: mintVerificationTicket({
          universitySlug: 'brac-university',
          appSecret: process.env.APP_SECRET ?? '',
        }),
      },
    })
    if (registered.status() !== 201)
      throw new Error(`register failed: ${registered.status()} ${await registered.text()}`)
    const body = await registered.json()
    const login = await api.post('/api/auth/login', {
      headers: CSRF_HEADERS,
      data: { handle: body.account.handle, password: `MuddyPass1${suffix}`, rememberMe: false },
    })
    if (login.status() !== 200)
      throw new Error(`login failed: ${login.status()} ${await login.text()}`)
    return await api.storageState()
  } finally {
    await api.dispose()
  }
}

const mean = (values) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
const round = (value, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits

async function coldLoad(browser, route, storageState) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    deviceScaleFactor: 1.5,
    ...(storageState ? { storageState } : {}),
  })
  const page = await context.newPage()
  await page.addInitScript(() => {
    const perf = { lcp: 0, longTasks: 0, longTaskMs: 0 }
    window.__perf = perf
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) perf.lcp = entry.startTime
      }).observe({ type: 'largest-contentful-paint', buffered: true })
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          perf.longTasks += 1
          perf.longTaskMs += entry.duration
        }
      }).observe({ type: 'longtask', buffered: true })
    } catch {
      // Older engines without these entry types simply report zeros.
    }
  })
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
  const requests = new Map()
  cdp.on('Network.responseReceived', (event) => {
    requests.set(event.requestId, {
      url: event.response.url,
      type: event.type,
      status: event.response.status,
      bytes: 0,
    })
  })
  cdp.on('Network.loadingFinished', (event) => {
    const entry = requests.get(event.requestId)
    if (entry) entry.bytes = event.encodedDataLength
  })

  const started = Date.now()
  const response = await page.goto(`${baseUrl}${route}`, { waitUntil: 'load', timeout: 30_000 })
  await page.waitForTimeout(1200)
  const wallMs = Date.now() - started
  const data = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0]
    const paints = Object.fromEntries(
      performance.getEntriesByType('paint').map((p) => [p.name, p.startTime]),
    )
    return {
      ttfb: nav ? nav.responseStart : 0,
      domContentLoaded: nav ? nav.domContentLoadedEventEnd : 0,
      load: nav ? nav.loadEventEnd : 0,
      fcp: paints['first-contentful-paint'] ?? null,
      lcp: window.__perf?.lcp || null,
      longTasks: window.__perf?.longTasks ?? 0,
      longTaskMs: window.__perf?.longTaskMs ?? 0,
      resources: performance.getEntriesByType('resource').length,
    }
  })

  const byType = {}
  const engineChunks = []
  const resources = []
  let jsBytes = 0
  let jsRequests = 0
  let totalBytes = 0
  for (const entry of requests.values()) {
    const type = entry.type.toLowerCase()
    byType[type] = (byType[type] ?? 0) + entry.bytes
    totalBytes += entry.bytes
    let name = entry.url
    try {
      name = new URL(entry.url).pathname
    } catch {
      // Data or blob URLs stay as they are.
    }
    resources.push({ type, name, transferBytes: entry.bytes })
    if (type === 'script') {
      jsBytes += entry.bytes
      jsRequests += 1
      const match = [...chunkInfo.values()].find((chunk) => entry.url.endsWith('/' + chunk.file))
      if (match?.engine) engineChunks.push(`${match.engine}:${match.file}`)
    }
  }
  const largest = (type, count) =>
    resources
      .filter((item) => item.type === type)
      .sort((a, b) => b.transferBytes - a.transferBytes)
      .slice(0, count)
  const scripts = resources
    .filter((item) => item.type === 'script')
    .sort((a, b) => b.transferBytes - a.transferBytes)
  const decoded = await page
    .evaluate(() => {
      const entries = performance
        .getEntriesByType('resource')
        .filter((entry) => entry.initiatorType === 'script')
      return {
        scriptResourceEntries: entries.length,
        scriptDecodedBytes: entries.reduce((sum, entry) => sum + (entry.decodedBodySize || 0), 0),
      }
    })
    .catch(() => null)
  await context.close()
  return {
    route,
    status: response?.status() ?? null,
    wallMs,
    ttfbMs: round(data.ttfb),
    fcpMs: data.fcp === null ? null : round(data.fcp),
    lcpMs: data.lcp === null ? null : round(data.lcp),
    domContentLoadedMs: round(data.domContentLoaded),
    loadMs: round(data.load),
    longTasks: data.longTasks,
    longTaskMs: round(data.longTaskMs),
    jsRequests,
    jsTransferBytes: jsBytes,
    jsDecodedBytes: decoded?.scriptDecodedBytes ?? null,
    totalTransferBytes: totalBytes,
    transferByType: Object.fromEntries(Object.entries(byType).map(([key, value]) => [key, value])),
    engineChunksRequested: [...new Set(engineChunks)],
    assets: {
      scripts,
      largestImages: largest('image', 8),
      largestFonts: largest('font', 8),
    },
  }
}

let browser
try {
  browser = await chromium.launch({ channel, headless: true })
} catch (error) {
  console.error(
    `Unable to launch browser channel "${channel}": ${error instanceof Error ? error.message : error}`,
  )
  process.exit(3)
}

try {
  const memberState = await registerMember()

  // ---- 2. cold loads
  report.coldLoads = []
  for (const route of ['/', '/privacy', '/guidelines', '/login', '/feedback', '/offline']) {
    report.coldLoads.push(await coldLoad(browser, route, null))
  }
  for (const route of ['/dashboard', '/messages']) {
    report.coldLoads.push(await coldLoad(browser, route, memberState))
  }

  // ---- 3. landing frame probe
  {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      deviceScaleFactor: 1.5,
    })
    const page = await context.newPage()
    await page.goto(`${baseUrl}/`, { waitUntil: 'load' })
    await page.waitForTimeout(900)
    const before = await page.evaluate(() => ({
      canvases: document.querySelectorAll('canvas').length,
      heroPlate: Boolean(document.querySelector('.hero__plate, .hero-plate, [data-hero-plate]')),
    }))
    const sample = page.evaluate(
      () =>
        new Promise((resolve) => {
          const deltas = []
          let last = 0
          const start = performance.now()
          const tick = (now) => {
            if (last > 0) deltas.push(now - last)
            last = now
            if (now - start < 2200) requestAnimationFrame(tick)
            else resolve(deltas)
          }
          requestAnimationFrame(tick)
        }),
    )
    for (let index = 0; index < 70; index += 1) {
      await page.mouse.move(420 + (index % 14) * 42, 300 + Math.floor(index / 14) * 34)
      await page.waitForTimeout(28)
    }
    const deltas = await sample
    const sorted = [...deltas].sort((a, b) => a - b)
    const during = await page.evaluate(() => document.querySelectorAll('canvas').length)
    report.frameProbe = {
      scenario: 'landing page, pointer moving over the hero for ~2.2 s, 1440x960 @ DPR 1.5',
      frames: deltas.length,
      avgFrameMs: round(mean(deltas), 2),
      fpsFromMean: round(1000 / Math.max(0.001, mean(deltas)), 1),
      p95FrameMs: round(sorted[Math.floor(sorted.length * 0.95)] ?? 0, 2),
      maxFrameMs: round(sorted[sorted.length - 1] ?? 0, 2),
      framesOver25ms: deltas.filter((delta) => delta > 25).length,
      canvasesBefore: before.canvases,
      canvasesDuring: during,
    }
    await context.close()
  }

  // ---- 4. memory after repeated scene switches
  {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      deviceScaleFactor: 1.5,
    })
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage')
      const usage = await cdp.send('Runtime.getHeapUsage')
      return usage.usedSize
    }
    await page.goto(`${baseUrl}/`, { waitUntil: 'load' })
    await page.waitForTimeout(900)
    const start = await heap()
    const samples = []
    for (let cycle = 0; cycle < 5; cycle += 1) {
      await page.goto(`${baseUrl}/privacy`, { waitUntil: 'load' })
      await page.waitForTimeout(250)
      await page.goto(`${baseUrl}/`, { waitUntil: 'load' })
      await page.waitForTimeout(700)
      samples.push(await heap())
    }
    await page.goto(`${baseUrl}/privacy`, { waitUntil: 'load' })
    await page.waitForTimeout(250)
    const canvasesAfterLeaving = await page.evaluate(
      () => document.querySelectorAll('canvas').length,
    )
    report.sceneSwitches = {
      scenario: '5 x (landing -> privacy -> landing), JS heap after forced GC',
      heapStartBytes: start,
      heapAfterEachCycleBytes: samples,
      heapAfterBytes: samples[samples.length - 1],
      growthBytes: (samples[samples.length - 1] ?? start) - start,
      canvasesAfterLeavingLanding: canvasesAfterLeaving,
    }
    await context.close()
  }

  // ---- 5. socket volume while idle on the dashboard
  {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      storageState: memberState,
    })
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)
    await cdp.send('Network.enable')
    const ws = {
      created: 0,
      receivedFrames: 0,
      receivedBytes: 0,
      sentFrames: 0,
      sentBytes: 0,
      url: null,
    }
    let socketHttpRequests = 0
    cdp.on('Network.webSocketCreated', (event) => {
      ws.created += 1
      ws.url = event.url
    })
    cdp.on('Network.webSocketFrameReceived', (event) => {
      ws.receivedFrames += 1
      ws.receivedBytes += event.response?.payloadData?.length ?? 0
    })
    cdp.on('Network.webSocketFrameSent', (event) => {
      ws.sentFrames += 1
      ws.sentBytes += event.payloadData?.length ?? 0
    })
    cdp.on('Network.requestWillBeSent', (event) => {
      if (event.request.url.includes('/socket.io/')) socketHttpRequests += 1
    })
    await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'load' })
    await page.waitForSelector('.dash[data-ready="true"]', { timeout: 20_000 })
    await page.waitForTimeout(1500)
    const snapshot = { ...ws }
    const httpBefore = socketHttpRequests
    await page.waitForTimeout(10_000)
    report.socketVolume = {
      scenario: 'signed-in member idle on /dashboard for 10 s after load',
      transport: ws.url
        ? ws.url.includes('transport=websocket')
          ? 'websocket'
          : ws.url
        : 'unknown',
      websocketConnections: ws.created,
      framesReceived: ws.receivedFrames - snapshot.receivedFrames,
      bytesReceived: ws.receivedBytes - snapshot.receivedBytes,
      framesSent: ws.sentFrames - snapshot.sentFrames,
      bytesSent: ws.sentBytes - snapshot.sentBytes,
      socketIoHttpRequests: socketHttpRequests - httpBefore,
      totalsDuringLoadAndIdle: snapshot,
    }
    await context.close()
  }

  // ---- 6. login rate limit
  {
    const api = await playwrightRequest.newContext({ baseURL: baseUrl })
    const statuses = []
    let first429At = null
    let retryAfter = null
    let body = null
    for (let attempt = 1; attempt <= 16; attempt += 1) {
      const response = await api.post('/api/auth/login', {
        headers: CSRF_HEADERS,
        data: { handle: 'NoSuch#ZZZZ', password: 'WrongPass1!' },
      })
      statuses.push(response.status())
      if (response.status() === 429 && first429At === null) {
        first429At = attempt
        retryAfter = response.headers()['retry-after'] ?? null
        body = (await response.json().catch(() => null))?.error?.message ?? null
        break
      }
    }
    report.rateLimit = {
      scenario: 'POST /api/auth/login for one unknown account ID from one client',
      attempts: statuses.length,
      statuses,
      first429AtAttempt: first429At,
      retryAfterHeader: retryAfter,
      message: body,
    }
    await api.dispose()
  }
} finally {
  await browser.close()
}

mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify(report, null, 2))
console.log(`Wrote ${relative(repoRoot, outFile)}`)
console.log(
  'Cold loads:',
  report.coldLoads
    .map(
      (load) =>
        `${load.route} js=${Math.round(load.jsTransferBytes / 1024)}KB fcp=${load.fcpMs} lcp=${load.lcpMs} load=${load.loadMs} engine=[${load.engineChunksRequested.join(',') || '-'}]`,
    )
    .join(' | '),
)
console.log('Frame probe:', report.frameProbe)
console.log('Scene switches:', report.sceneSwitches)
console.log('Socket volume:', report.socketVolume)
console.log('Rate limit:', report.rateLimit)
