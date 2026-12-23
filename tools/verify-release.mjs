#!/usr/bin/env node
// Release artifact validation (Phase 24, P24.02 / UI24).
// Run after `pnpm build`:
//
//   node tools/verify-release.mjs
//
// It inspects what would actually be served to a browser and fails on any
// problem. Nothing here replaces the runtime smoke test (tools/smoke.mjs);
// it is the static half of artifact validation and runs in CI.
//
// Checks
//   1. Built artifacts exist: API, gateway, contracts, db, Prisma client, Next build.
//   2. apps/web/public/ contains ONLY the allowlisted runtime asset groups
//      (art/, fonts/, fonts/licenses/) with allowed extensions - no HTML,
//      scripts, source maps, dotfiles or env files.
//   3. Runtime font and icon licence notices are present and non-empty.
//   4. Browser-served output (public/ + .next/static/ + prerendered HTML/RSC)
//      contains no reference-kit paths, no test-harness paths, no phase
//      prompts and no old lab/QA HTML.
//   5. Server-only values from the environment or .env (when present) never
//      appear in browser-served output. Values are never printed.
//   6. The Next.js client build declares the visual-QA fixture channel only
//      with its loopback / explicit-build guard (dead on a deployed hostname).
//
// Exit code 0 = every check passed; 1 = at least one failure.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const webRoot = resolve(repoRoot, 'apps/web')
const publicDir = resolve(webRoot, 'public')
const staticDir = resolve(webRoot, '.next/static')
const nextServerApp = resolve(webRoot, '.next/server/app')

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`)
}

function walk(dir, filter = () => true) {
  if (!existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full, filter))
    else if (entry.isFile() && filter(full)) out.push(full)
  }
  return out
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

// ---------- 1. built artifacts ----------
const artifacts = [
  'packages/contracts/dist/index.js',
  'packages/db/dist/index.js',
  'packages/db/dist/generated/prisma/client.js',
  'apps/api/dist/server.js',
  'apps/gateway/dist/server.js',
  'apps/web/.next/BUILD_ID',
  'apps/web/node_modules/next/dist/bin/next',
]
const missingArtifacts = artifacts.filter((item) => !existsSync(resolve(repoRoot, item)))
check(
  'built artifacts exist (contracts, db + generated client, API, gateway, Next.js)',
  missingArtifacts.length === 0,
  missingArtifacts.length ? `missing: ${missingArtifacts.join(', ')}` : `${artifacts.length} files`,
)

// ---------- 2. public allowlist ----------
const publicFiles = walk(publicDir)
const allowedExt = new Set(['.png', '.woff2', '.txt'])
const disallowed = publicFiles.filter((file) => {
  const rel = relative(publicDir, file).replaceAll('\\', '/')
  if (rel.split('/').some((part) => part.startsWith('.'))) return true
  if (!/^(art|fonts)\//.test(rel)) return true
  return !allowedExt.has(extname(rel).toLowerCase())
})
check(
  'apps/web/public contains only allowlisted runtime artwork, fonts and licences',
  disallowed.length === 0,
  disallowed.length
    ? `unexpected: ${disallowed.map((f) => relative(publicDir, f)).join(', ')}`
    : `${publicFiles.length} files`,
)

// ---------- 3. licence notices ----------
const licenceDir = resolve(publicDir, 'fonts/licenses')
const licenceFiles = existsSync(licenceDir) ? readdirSync(licenceDir) : []
const expectedNotices = [
  'dm-sans.txt',
  'ibm-plex-mono.txt',
  'jersey-10.txt',
  'silkscreen.txt',
  'space-grotesk.txt',
  'Pixelarticons.txt',
]
const missingNotices = expectedNotices.filter(
  (name) => !licenceFiles.includes(name) || statSync(resolve(licenceDir, name)).size < 20,
)
check(
  'font and icon licence notices are bundled and non-empty',
  missingNotices.length === 0,
  missingNotices.length
    ? `missing: ${missingNotices.join(', ')}`
    : `${expectedNotices.length} notices`,
)

// ---------- 4. browser-served output is clean ----------
const staticFiles = walk(staticDir)
const prerendered = walk(nextServerApp, (file) => /\.(html|rsc|body)$/.test(file))
const servedFiles = [...staticFiles, ...prerendered]
const forbiddenMarkers = [
  'design/png',
  'design/html',
  'design/assets',
  'qa/compare',
  'All-prompts',
  'tests/visual/scenarios',
  'helpers/',
]
const markerHits = []
for (const file of servedFiles) {
  const text = readText(file)
  if (!text) continue
  for (const marker of forbiddenMarkers) {
    if (text.includes(marker)) {
      markerHits.push(`${relative(webRoot, file)} :: ${marker}`)
    }
  }
}
check(
  'browser-served output has no reference-kit, harness or prompt paths',
  markerHits.length === 0,
  markerHits.length
    ? `${markerHits.length} hit(s): ${markerHits.slice(0, 4).join(' | ')}`
    : `${staticFiles.length} static + ${prerendered.length} prerendered files scanned`,
)

const publicHtml = publicFiles.filter((file) => /\.(html?|js|mjs|map|json|env)$/i.test(file))
const strayEnv = [...publicFiles, ...staticFiles].filter((file) => /(^|[\\/])\.env/i.test(file))
check(
  'no HTML, scripts, maps, JSON or env files in public/ or .next/static/',
  publicHtml.length === 0 && strayEnv.length === 0,
  [...publicHtml, ...strayEnv].map((f) => relative(webRoot, f)).join(', '),
)

// ---------- 5. server-only values never in browser output ----------
const envPath = resolve(repoRoot, '.env')
const envValues = new Map()
function addSecret(name, value) {
  const v = value?.trim()
  if (!v || v.length < 8) return
  // Local example values are public by design and not secrets.
  if (/local_dev_only_change_me|local_redis_only_change_me|replace-with-at-least/.test(v)) return
  envValues.set(name, v)
}
if (existsSync(envPath)) {
  for (const line of readText(envPath).split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match && /SECRET|PASSWORD|DATABASE_URL|REDIS_URL|TOKEN/.test(match[1])) {
      addSecret(match[1], match[2].replace(/^["']|["']$/g, ''))
    }
  }
}
for (const key of [
  'APP_SECRET',
  'DATABASE_URL',
  'REDIS_URL',
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
]) {
  if (process.env[key]) addSecret(key, process.env[key])
}
const secretHits = []
if (envValues.size > 0) {
  for (const file of [...publicFiles, ...servedFiles]) {
    const text = readText(file)
    if (!text) continue
    for (const [name, value] of envValues) {
      if (text.includes(value)) secretHits.push(`${relative(webRoot, file)} :: ${name}`)
    }
  }
}
check(
  'server-only values never appear in browser-served output',
  secretHits.length === 0,
  secretHits.length
    ? `${secretHits.length} hit(s): ${secretHits.slice(0, 4).join(' | ')}`
    : envValues.size > 0
      ? `${envValues.size} value(s) checked against ${publicFiles.length + servedFiles.length} files (values not printed)`
      : 'no non-example server values present in env or .env; scan skipped',
)

// ---------- 6. visual-QA fixture channel guard ----------
// The channel is a client-only reader of window.__GC_QA__ that is inert unless
// the page is on a loopback origin or the bundle was built with
// NEXT_PUBLIC_VISUAL_QA=1 (apps/web/src/lib/qa-fixture.ts). It is not an
// endpoint and grants nothing on the server. This check proves the built
// client chunks still carry the guard instead of reading the global
// unconditionally on a public hostname.
const qaChunks = staticFiles.filter(
  (file) => file.endsWith('.js') && readText(file).includes('__GC_QA__'),
)
const unguarded = qaChunks.filter((file) => {
  const text = readText(file)
  const hasLoopbackGuard =
    text.includes('127.0.0.1') && (text.includes('localhost') || text.includes('::1'))
  return !hasLoopbackGuard
})
check(
  'visual-QA fixture reader is compiled only with its loopback guard',
  unguarded.length === 0,
  qaChunks.length === 0
    ? 'no __GC_QA__ reader in client chunks'
    : `${qaChunks.length} chunk(s) read __GC_QA__; ${unguarded.length} lack the loopback guard`,
)

// ---------- 7. no source maps or server-only bundles in static ----------
const maps = staticFiles.filter((file) => file.endsWith('.map'))
check('no source maps are published under .next/static', maps.length === 0, `${maps.length} map(s)`)

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} release checks passed`)
process.exit(failed.length ? 1 : 0)
