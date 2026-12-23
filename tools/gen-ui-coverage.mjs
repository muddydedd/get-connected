#!/usr/bin/env node
// Generates the initial docs/UI-COVERAGE.md ledger from design/screens.json
// (UI01). Run once at Phase 01; later phases edit their rows directly.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const screens = JSON.parse(readFileSync(resolve(repoRoot, 'design/screens.json'), 'utf8'))

function roleFromState(state) {
  const text = state.toLowerCase()
  if (text.includes('owner')) return 'Owner (admin)'
  if (text.includes('guest')) return 'Guest'
  if (text.includes('anonymous') || (text.includes('step 1') && false)) return 'Anonymous'
  if (
    text.includes('member') ||
    text.includes('self-view') ||
    text.includes('muddy') ||
    text.includes('nonfriend')
  )
    return 'Member'
  if (text.includes('offline') || text.includes('server unavailable') || text.includes('network'))
    return 'Any (boundary state)'
  if (text.includes('unknown route')) return 'Any'
  return 'See owner phase'
}

function escapeCell(value) {
  return String(value).replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

const rows = screens.map((screen) => {
  const isPhone = screen.dpr === 3
  const test = `tests/visual/scenarios.mjs → '${screen.id}' (not registered yet)`
  return [
    `| ${escapeCell(screen.id)} | \`${escapeCell(screen.file)}\` | ${escapeCell(screen.owner)} | \`${escapeCell(screen.route)}\` | ${escapeCell(screen.state)} | ${escapeCell(roleFromState(screen.state))} | pending (owner phase ${escapeCell(screen.owner)}) | ${isPhone ? '430×900 @3× (phone, no emulation)' : '1440×960 @1.5× (desktop)'} | ${escapeCell(test)} | PENDING — owned by Phase ${escapeCell(screen.owner)} | none yet |`,
  ].join(' ')
})

const header = `# UI coverage ledger

Source of truth for the 54 approved **Minimal Retro v2** reference states.
Generated at **Phase 01** from \`design/screens.json\` by \`tools/gen-ui-coverage.mjs\`;
owner phases update their own rows after capturing real product screens.

## Rules

- \`design/\` is read-only input. References are never overwritten and reference-only renders never count as product evidence.
- Desktop captures use 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3 **without** mobile emulation. Full-page heights may vary.
- Captures are taken from the **real product server** via \`tests/visual/capture.mjs\` (Edge 159 channel \`msedge\`), written to \`artifacts/actual/<PNG filename>\`, then compared with \`node design/qa/compare.cjs artifacts/actual [IDs]\`.
- Result vocabulary: **EXACT** (zero differing pixels), **DIFF** (pixels changed — investigate), **SIZE** (dimension mismatch), **UNVERIFIED** (no capture / harness smoke only). Never resize, blur, mask or rewrite fixtures to hide mismatches.
- A screen becomes \`ready\` only when its owner phase registers a scenario in \`tests/visual/scenarios.mjs\` that drives the real app to the reference state with isolated fixtures (matching copy, avatar, theme, time and data).
- Phase-specific requirements (behaviour, privacy, authorization, accessibility) take precedence over illustrative reference data; any necessary visual difference is documented in the row's notes.

## Phase 01 status

- Design kit verification (\`node tools/verify-design-kit.mjs\`): **PASS** — 54 manifest entries, 54 PNG/HTML pairs, 14 assets, 8 licence notices, 0 problems.
- Visual harness smoke (\`pnpm test:visual:smoke\`): **PASS** — captured screen 01 from the built product server at 2160×1440 device px into \`artifacts/tmp/harness-smoke\`; comparator reported \`DIFF\` as expected (the Phase 01 foundation page is not the landing reference). This is a harness proof only, **not** a product fidelity result.
- Registered scenarios: **0 / 54**. All rows below are PENDING until their owner phase.
- Result summary: EXACT 0 · DIFF 0 · SIZE 0 · UNVERIFIED 54.

## Ledger

| ID | Screen | Owner phase | Route / state | Reference state (screens.json) | Role | Fixture | Viewport | Test / scenario | Observed result | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|
${rows.join('\n')}

## Change log

| Date | Phase | Change |
|---|---|---|
| 2026-12-18 | 01 | Ledger created from the 54 manifest records; harness scaffolding and design-kit verification recorded. |
`

const outPath = resolve(repoRoot, 'docs/UI-COVERAGE.md')
const existing = existsSync(outPath) ? readFileSync(outPath, 'utf8') : ''
if (
  existing.includes('## Change log') &&
  process.argv.includes('--force') === false &&
  existing.split('\n').length > 20
) {
  console.log(
    'docs/UI-COVERAGE.md already exists; pass --force to regenerate (owner-phase edits will be lost).',
  )
  process.exit(0)
}
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, header)
console.log(`Wrote docs/UI-COVERAGE.md with ${rows.length} ledger rows.`)
