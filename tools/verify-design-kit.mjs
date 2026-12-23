#!/usr/bin/env node
// UI01: verifies the read-only design kit (design/).
//   - 54 manifest entries, IDs 01..54 with unique PNG filenames
//   - every PNG exists and its real pixel size matches pngPixels
//   - every same-stem HTML reference exists (plus reference.css)
//   - every asset referenced by the HTML references exists in design/assets
//   - bundled font notices and the icon notice exist in design/licenses
// Never modifies design/. Exit code 1 on any failure.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const designDir = resolve(repoRoot, 'design')

const problems = []
const fail = (message) => problems.push(message)

function readManifest() {
  const raw = JSON.parse(readFileSync(resolve(designDir, 'screens.json'), 'utf8'))
  if (!Array.isArray(raw)) throw new Error('design/screens.json is not an array')
  return raw
}

let screens = []
try {
  screens = readManifest()
} catch (error) {
  console.error(
    `Cannot read design/screens.json: ${error instanceof Error ? error.message : error}`,
  )
  process.exit(1)
}

if (screens.length !== 54) fail(`manifest has ${screens.length} entries, expected 54`)
const ids = new Set()
const files = new Set()
const owners = new Map()

screens.forEach((screen, index) => {
  const expectedId = String(index + 1).padStart(2, '0')
  if (screen.id !== expectedId)
    fail(`entry ${index} has id "${screen.id}", expected "${expectedId}"`)
  if (ids.has(screen.id)) fail(`duplicate id ${screen.id}`)
  ids.add(screen.id)
  if (files.has(screen.file)) fail(`duplicate PNG filename ${screen.file}`)
  files.add(screen.file)

  if (!/^\d{2}-[a-z0-9-]+\.png$/.test(screen.file))
    fail(`${screen.id}: unexpected file name ${screen.file}`)
  if (!Number.isInteger(screen.viewport?.width) || !Number.isInteger(screen.viewport?.height)) {
    fail(`${screen.id}: viewport must have integer width and height`)
  }
  if (!(screen.dpr > 0)) fail(`${screen.id}: dpr missing`)
  if (!/^\d{2}$/.test(screen.owner ?? '')) fail(`${screen.id}: owner phase missing or malformed`)
  else owners.set(screen.owner, (owners.get(screen.owner) ?? 0) + 1)
  if (typeof screen.route !== 'string' || !screen.route) fail(`${screen.id}: route missing`)
  if (typeof screen.state !== 'string' || !screen.state)
    fail(`${screen.id}: state description missing`)
  if (screen.reference !== `html/${screen.file.replace(/\.png$/, '.html')}`) {
    fail(`${screen.id}: reference "${screen.reference}" is not the same-stem HTML file`)
  }

  // PNG exists and matches declared pixel size
  const pngPath = resolve(designDir, 'png', screen.file)
  if (!existsSync(pngPath)) {
    fail(`${screen.id}: missing PNG design/png/${screen.file}`)
  } else {
    const png = PNG.sync.read(readFileSync(pngPath))
    const expected = Array.isArray(screen.pngPixels) ? screen.pngPixels : []
    if (png.width !== expected[0] || png.height !== expected[1]) {
      fail(`${screen.id}: PNG is ${png.width}x${png.height}, manifest says ${expected.join('x')}`)
    }
    const expectedWidth = Math.round(screen.viewport.width * screen.dpr)
    if (png.width !== expectedWidth) {
      fail(
        `${screen.id}: PNG width ${png.width} != viewport width ${screen.viewport.width} x dpr ${screen.dpr}`,
      )
    }
  }

  // HTML reference exists
  const htmlPath = resolve(designDir, screen.reference)
  if (!existsSync(htmlPath)) fail(`${screen.id}: missing HTML reference design/${screen.reference}`)
})

// HTML directory: 54 references + reference.css, nothing unexpected
const htmlDir = resolve(designDir, 'html')
const htmlFiles = readdirSync(htmlDir)
const expectedHtml = new Set([
  ...screens.map((s) => s.file.replace(/\.png$/, '.html')),
  'reference.css',
])
for (const name of htmlFiles)
  if (!expectedHtml.has(name)) fail(`unexpected file in design/html: ${name}`)
for (const name of expectedHtml)
  if (!htmlFiles.includes(name)) fail(`missing file in design/html: ${name}`)

// Assets referenced from the HTML/CSS references and design/README.md
const assetsDir = resolve(designDir, 'assets')
const declaredAssets = new Set([
  ...readdirSync(assetsDir).filter((name) => name.endsWith('.woff2') || name.endsWith('.png')),
])
const referencedAssets = new Set()
const assetPattern = /(?:assets\/|\.\.\/assets\/)([A-Za-z0-9._-]+\.(?:png|woff2|svg))/g
for (const name of [...htmlFiles.filter((f) => f.endsWith('.html')), 'reference.css']) {
  const text = readFileSync(resolve(htmlDir, name), 'utf8')
  for (const match of text.matchAll(assetPattern)) {
    if (match[1] && !match[1].includes('$')) referencedAssets.add(match[1])
  }
}
for (const asset of referencedAssets) {
  if (!declaredAssets.has(asset)) fail(`referenced asset design/assets/${asset} is missing`)
}
for (const asset of declaredAssets) {
  if (!referencedAssets.has(asset))
    fail(`asset design/assets/${asset} is not referenced by any HTML/CSS reference`)
}

// Licenses: one notice per bundled font plus the icon set notice
const expectedFonts = [
  'dm-sans',
  'ibm-plex-mono',
  'instrument-serif',
  'jersey-10',
  'plus-jakarta-sans',
  'silkscreen',
  'space-grotesk',
]
const licensesDir = resolve(designDir, 'licenses')
const licenseFiles = existsSync(licensesDir) ? readdirSync(licensesDir) : []
for (const font of expectedFonts) {
  if (!licenseFiles.includes(`${font}.txt`))
    fail(`missing font license design/licenses/${font}.txt`)
}
if (!licenseFiles.includes('Pixelarticons.txt')) fail('missing design/licenses/Pixelarticons.txt')
for (const font of expectedFonts) {
  const hasFontFile = [...declaredAssets].some(
    (asset) => asset.startsWith(`${font}-latin-`) && asset.endsWith('.woff2'),
  )
  if (!hasFontFile) fail(`font file for ${font} is not present in design/assets`)
}

const summary = {
  manifestEntries: screens.length,
  distinctIds: ids.size,
  pngFiles: readdirSync(resolve(designDir, 'png')).length,
  htmlFiles: htmlFiles.filter((f) => f.endsWith('.html')).length,
  assets: declaredAssets.size,
  referencedAssets: referencedAssets.size,
  licenses: licenseFiles.length,
  screensByOwnerPhase: Object.fromEntries(
    [...owners.entries()].sort(([a], [b]) => a.localeCompare(b)),
  ),
  problems,
}

console.log(JSON.stringify(summary, null, 2))
if (problems.length) {
  console.error(`\nDESIGN KIT VERIFICATION FAILED (${problems.length} problems)`)
  process.exit(1)
}
console.log('\nDESIGN KIT OK: 54 manifest entries, PNG/HTML pairs, assets and licenses verified.')
