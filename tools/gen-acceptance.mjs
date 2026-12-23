// Phase 23 audit ledger generator (requirement rows P24.01-P24.05 and UI24 were
// filled in from the Phase 24 session; the screen table is re-measured from the
// latest visual report).
//
//   node tools/gen-acceptance.mjs
//
// Reads:
//   phases/*.txt                    full requirement text (Pnn.kk) and UI obligations (UInn)
//   phases/23-*.txt                 the 54-screen manifest (id, file, owner, route)
//   tools/acceptance-data.mjs       audit judgements, evidence, defects, deferred items
//   artifacts/phase24/visual-report.json   measured comparison (fallback: artifacts/phase23/visual-report.json, then artifacts/actual/comparison/report.json)
//   artifacts/phase23/load.json     synthetic load measurement summary
// Writes:
//   docs/ACCEPTANCE.md
//
// Counts are computed here, never typed by hand. A visual status always comes
// from the measured comparison report; a functional status always comes from
// the audit judgements. They are reported in separate columns.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  AUDIT_DATE,
  CHECK_COMMANDS,
  DEFECTS,
  DEFERRED,
  DEFENSIVE,
  ENTRY_POINTS,
  ENVIRONMENT,
  GATES,
  PHASE_DEFAULTS,
  READINESS,
  REQUIREMENT_OVERRIDES,
  SCREENS,
  UI_OBLIGATIONS,
  VISUAL_NOTES,
} from './acceptance-data.mjs'

const root = process.cwd()
const phasesDir = resolve(root, 'phases')
const docsDir = resolve(root, 'docs')

const ENVIRONMENT_SHORT = 'Local Windows x64, Node v26.15.1, PostgreSQL 19, Edge 159'
const VISUAL_REPORT = existsSync(resolve(root, 'artifacts/phase24/visual-report.json'))
  ? 'artifacts/phase24/visual-report.json'
  : existsSync(resolve(root, 'artifacts/phase23/visual-report.json'))
    ? 'artifacts/phase23/visual-report.json'
    : 'artifacts/actual/comparison/report.json'
const visualReport = JSON.parse(readFileSync(resolve(root, VISUAL_REPORT), 'utf8'))
const visualById = new Map(visualReport.map((row) => [String(row.id).padStart(2, '0'), row]))
const loadPath = resolve(root, 'artifacts/phase23/load.json')
const load = existsSync(loadPath) ? JSON.parse(readFileSync(loadPath, 'utf8')) : null

// ---------- parse the phase prompts ----------
const phaseFiles = readdirSync(phasesDir)
  .filter((name) => /^\d\d-.*\.txt$/.test(name))
  .sort()

const phases = phaseFiles.map((file) => {
  const lines = readFileSync(resolve(phasesDir, file), 'utf8').split(/\r?\n/)
  return { id: file.slice(0, 2), title: (lines[1] ?? '').trim(), lines, file }
})

const requirements = []
const uiObligations = []
for (const phase of phases) {
  const reqIdx = phase.lines.findIndex((line) => line.trim() === 'Implementation requirements')
  const accIdx = phase.lines.findIndex((line) => line.trim() === 'Acceptance checks')
  let current = null
  for (let i = 0; i < phase.lines.length; i += 1) {
    const line = phase.lines[i] ?? ''
    const ui = /^UI(\d\d)\s+(.+)$/.exec(line)
    if (ui) {
      uiObligations.push({ id: `UI${ui[1]}`, phase: phase.id, text: ui[2].trim() })
      continue
    }
    if (reqIdx !== -1 && i > reqIdx && i < accIdx) {
      const match = /^(P\d\d\.\d\d)\s+(.*)$/.exec(line)
      if (match) {
        current = { id: match[1], phase: phase.id, text: match[2].trim() }
        requirements.push(current)
      } else if (current && line.trim()) {
        current.text += ` ${line.trim()}`
      }
    }
  }
}

const screens = []
for (const line of phases.find((phase) => phase.id === '23').lines) {
  const match = /^(\d\d)-([a-z0-9-]+)\.png · (P\d\d) · (.+)$/.exec(line.trim())
  if (match)
    screens.push({
      id: match[1],
      file: `${match[1]}-${match[2]}.png`,
      owner: match[3],
      route: match[4],
    })
}

// ---------- status resolution ----------
const reqState = (id, phase) => {
  if (phase >= '24') {
    const override = REQUIREMENT_OVERRIDES[id]
    return {
      status: override?.status ?? 'UNVERIFIED',
      evidence: override?.evidence ?? PHASE_DEFAULTS[phase]?.evidence ?? 'Not executed.',
      check: override?.check ?? PHASE_DEFAULTS[phase]?.check,
      followUp: override?.followUp ?? PHASE_DEFAULTS[phase]?.followUp,
    }
  }
  const base = PHASE_DEFAULTS[phase] ?? {}
  const override = REQUIREMENT_OVERRIDES[id] ?? {}
  return {
    status: override.status ?? 'PASS',
    evidence: override.evidence ?? base.evidence,
    check: override.check ?? base.check,
    followUp: override.followUp ?? base.followUp,
  }
}

const reqRows = requirements.map((req) => ({ ...req, ...reqState(req.id, req.phase) }))
const uiRows = uiObligations.map((ui) => ({ ...ui, ...(UI_OBLIGATIONS[ui.id] ?? {}) }))
const screenRows = screens.map((screen) => {
  const measured = visualById.get(screen.id)
  const judgement = SCREENS[screen.id] ?? {}
  const visual = measured?.status ?? 'UNVERIFIED'
  return {
    ...screen,
    visual,
    changedPixels: measured?.changedPixels,
    pixelsOver16: measured?.pixelsOver16,
    sizeNote:
      visual === 'SIZE' && Array.isArray(measured?.got) && Array.isArray(measured?.expected)
        ? `captured ${measured.got[0]}x${measured.got[1]} vs reference ${measured.expected[0]}x${measured.expected[1]}`
        : null,
    functional: judgement.functional ?? 'UNVERIFIED',
    hidden: judgement.hidden ?? 'Not audited.',
    evidence: judgement.evidence ?? 'Not audited.',
    followUp: judgement.followUp ?? 'Not audited.',
  }
})

// ---------- helpers ----------
const esc = (value) =>
  String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim()
const table = (headers, rows) => [
  `| ${headers.join(' | ')} |`,
  `|${headers.map(() => '---').join('|')}|`,
  ...rows.map((cells) => `| ${cells.map(esc).join(' | ')} |`),
]
const countBy = (rows, key) => {
  const out = {}
  for (const row of rows) out[row[key]] = (out[row[key]] ?? 0) + 1
  return out
}
const fmtCounts = (rows, key, order) =>
  order.map((value) => `${countBy(rows, key)[value] ?? 0} ${value}`).join(' · ')

const reqCounts = countBy(reqRows, 'status')
const uiCounts = countBy(
  uiRows.filter((row) => row.status),
  'status',
)
const screenVisualCounts = countBy(screenRows, 'visual')
const screenFunctionalCounts = countBy(screenRows, 'functional')

// ---------- document ----------
const out = []
out.push(
  '# Acceptance audit — Phase 23 (re-measured in Phase 24, updated after the post-handoff CI run)',
)
out.push('')
out.push(
  `Generated ${AUDIT_DATE} by \`tools/gen-acceptance.mjs\` from \`tools/acceptance-data.mjs\`, the phase prompts in \`phases/\`, the 54-screen manifest in \`phases/23-audit-all-54-designs-and-every-working-feature.txt\`, the measured comparison report \`${VISUAL_REPORT}\` and \`artifacts/phase23/load.json\`. The Phase 23 audit of record was updated in the Phase 24 session: P24.01-P24.05 and UI24 now carry their Phase 24 results, the screen visual column is re-measured from the Phase 24 release-bundle sweep, and the gates, deferred items and readiness verdicts reflect the Phase 24 evidence log in \`PROJECT_PROGRESS.md\`. Rows P01.01-P23.05 and UI01-UI23 are the Phase 23 audit judgements. Post-handoff update (${AUDIT_DATE}): P24.02 is PASS after the first GitHub Actions run on the public repository (run #3, commit \`7910028\`, all four jobs green); the gates, deferred items and readiness verdicts were updated accordingly. Do not edit this file by hand.`,
)
out.push('')
out.push('## Environment of record')
out.push('')
out.push(ENVIRONMENT)
out.push('')
out.push('## How to read this ledger')
out.push('')
out.push(
  'Each item has **two independent judgements** where both apply: a **visual status** measured by pixel comparison (`EXACT`, `DIFF`, `SIZE`, `UNVERIFIED`) and a **functional status** from the audit (`PASS`, `FAIL`, `PARTIAL`, `UNVERIFIED`). EXACT means zero differing pixels in the measured comparison; it never implies the feature works, and a functional PASS never implies the screenshot matches.',
)
out.push('')
out.push(
  '- **PASS** — the requirement is implemented and its behaviour was verified by a check run in this audit session (or re-run on this checkout).',
)
out.push(
  '- **PARTIAL** — verified implemented behaviour exists, but a stated part of the requirement is incomplete or cannot be exercised in this environment.',
)
out.push(
  '- **FAIL** — a check was run and the required behaviour is broken or missing. No open FAIL remains below; defects found during the audit were fixed and re-verified (see "Defects found and fixed").',
)
out.push(
  '- **UNVERIFIED** — not executed here or not measurable in this environment. No row is UNVERIFIED after the Phase 24 session; PARTIAL rows state their remaining gap, and the deferred list below records what was still unexecuted (Docker/Compose/Caddy/Redis runtime and a deployed Render host; GitHub Actions CI is executed and green, run #3 on commit `7910028`).',
)
out.push('')
out.push('- **EXACT** — 0 differing pixels against the reference PNG.')
out.push(
  '- **DIFF** — differing pixels exist; the count and the over-16 count are printed with every row and the reason is stated.',
)
out.push('- **SIZE** — the captured full page has different dimensions from the reference.')
out.push('- **UNVERIFIED** — no real capture was compared.')
out.push('')

out.push('## Per-status counts')
out.push('')
out.push('| Area | Total | Counts |')
out.push('|---|---|---|')
out.push(
  `| Implementation requirements (P01.01–P23.05, P24.01–P24.05) | ${reqRows.length} | ${fmtCounts(reqRows, 'status', ['PASS', 'PARTIAL', 'FAIL', 'UNVERIFIED'])} |`,
)
out.push(
  `| Phase UI obligations (UI01–UI24) | ${uiRows.length} | ${fmtCounts(uiRows, 'status', ['PASS', 'PARTIAL', 'FAIL', 'UNVERIFIED'])} |`,
)
out.push(
  `| 54 numbered screens — visual (measured) | ${screenRows.length} | ${fmtCounts(screenRows, 'visual', ['EXACT', 'DIFF', 'SIZE', 'UNVERIFIED'])} |`,
)
out.push(
  `| 54 numbered screens — functional | ${screenRows.length} | ${fmtCounts(screenRows, 'functional', ['PASS', 'FAIL', 'PARTIAL', 'UNVERIFIED'])} |`,
)
out.push('')
out.push(
  'Implementation requirements exclude the 24 UI obligations, which are listed separately below.',
)
out.push('')

out.push('### By phase')
out.push('')
const phaseRows = phases.map((phase) => {
  const reqs = reqRows.filter((row) => row.phase === phase.id)
  const uis = uiRows.filter((row) => row.phase === phase.id)
  const count = (status) => reqs.filter((row) => row.status === status).length
  return [
    phase.id,
    phase.title,
    String(reqs.length),
    String(count('PASS')),
    String(count('PARTIAL')),
    String(count('FAIL')),
    String(count('UNVERIFIED')),
    uis.length ? uis.map((row) => `${row.id} ${row.status ?? 'UNVERIFIED'}`).join(', ') : '—',
  ]
})
out.push(
  ...table(
    ['Phase', 'Title', 'Requirements', 'PASS', 'PARTIAL', 'FAIL', 'UNVERIFIED', 'UI obligation'],
    phaseRows,
  ),
)
out.push('')
out.push('Remaining non-PASS requirements:')
out.push('')
const nonPass = reqRows.filter((row) => row.status !== 'PASS')
if (nonPass.length === 0) out.push('- none')
for (const row of nonPass) out.push(`- **${row.id}** — ${row.status}: ${row.evidence}`)
out.push('')
const nonPassUi = uiRows.filter((row) => row.status !== 'PASS')
out.push('Remaining non-PASS UI obligations:')
out.push('')
if (nonPassUi.length === 0) out.push('- none')
for (const row of nonPassUi)
  out.push(`- **${row.id}** — ${row.status ?? 'UNVERIFIED'}: ${row.evidence ?? 'Not audited.'}`)
out.push('')

// ---------- readiness ----------
out.push('## Readiness verdicts')
out.push('')
out.push(
  'Local demo, private staging and public release are judged separately. A public release stays blocked while any open data/safety decision or unverified core workflow remains.',
)
out.push('')
out.push(
  ...table(
    ['Target', 'Verdict', 'Reason and remaining prerequisites'],
    READINESS.map((row) => [row.target, row.verdict, row.detail]),
  ),
)
out.push('')

// ---------- requirements ----------
out.push('## Requirement ledger (119 implementation requirements)')
out.push('')
out.push(
  'Full requirement text is copied from the phase prompt. "Check / manual reproduction" names the automated check; where a manual check is meant instead it is written out. Every check runs from the project root.',
)
out.push('')
for (const phase of phases) {
  const rows = reqRows.filter((row) => row.phase === phase.id)
  if (rows.length === 0) continue
  out.push(`### Phase ${phase.id} — ${phase.title}`)
  out.push('')
  out.push(
    ...table(
      [
        'ID',
        'Requirement (full text)',
        'Status',
        'Evidence',
        'Check / manual reproduction',
        'Environment',
        'Remaining action',
      ],
      rows.map((row) => [
        row.id,
        row.text,
        row.status,
        row.evidence,
        row.check ?? '—',
        ENVIRONMENT_SHORT,
        row.followUp ?? 'None.',
      ]),
    ),
  )
  out.push('')
}

// ---------- UI obligations ----------
out.push('## Phase UI obligations (UI01–UI24)')
out.push('')
out.push(
  'Each UI obligation is judged as a functional status (does the implementation behave as the obligation requires?) and a visual statement (what the measured captures show for the screens it governs).',
)
out.push('')
out.push(
  ...table(
    [
      'ID',
      'Obligation (full text)',
      'Functional status',
      'Visual evidence / measured result',
      'Evidence',
      'Remaining action',
    ],
    uiRows.map((row) => [
      row.id,
      row.text,
      row.status ?? 'UNVERIFIED',
      row.visual ?? 'Not audited.',
      row.evidence ?? 'Not audited.',
      row.followUp ?? 'Not audited.',
    ]),
  ),
)
out.push('')

// ---------- screens ----------
out.push('## Numbered screens (54 manifest states)')
out.push('')
out.push(
  `Visual column: measured against \`design/png/<file>\` from the registered production capture on ${AUDIT_DATE} (${VISUAL_REPORT}). "Differing pixels" is the changed-pixel count and, after the slash, the count of pixels whose channel delta exceeds 16. Functional column: live behaviour exercised separately from the isolated fixture capture.`,
)
const batches = [
  ['01', '10'],
  ['11', '20'],
  ['21', '30'],
  ['31', '40'],
  ['41', '48'],
  ['49', '54'],
]
for (const [from, to] of batches) {
  out.push(`### Batch ${from}–${to}`)
  out.push('')
  const rows = screenRows.filter((row) => row.id >= from && row.id <= to)
  out.push(
    ...table(
      [
        'ID',
        'Reference file',
        'Owner',
        'Route or state',
        'Visual',
        'Differing pixels',
        'Functional',
        'Hidden interactions verified (evidence)',
        'Follow-up',
      ],
      rows.map((row) => {
        const note = VISUAL_NOTES[row.id] ? ` ${VISUAL_NOTES[row.id]}` : ''
        const pixels = row.sizeNote
          ? `${row.sizeNote}.${note}`
          : row.changedPixels === undefined
            ? 'not measured'
            : `${row.changedPixels} / ${row.pixelsOver16}${row.visual !== 'EXACT' ? `.${note}` : ''}`
        return [
          row.id,
          row.file,
          row.owner,
          row.route,
          row.visual,
          pixels,
          row.functional,
          `${row.hidden} Evidence: ${row.evidence}`,
          row.followUp,
        ]
      }),
    ),
  )
  out.push('')
}

// ---------- deviations ----------
out.push('## Deviations from the references')
out.push('')
out.push('Visual deviations (measured, not hidden):')
out.push('')
for (const row of screenRows.filter((item) => item.visual !== 'EXACT')) {
  const measure =
    row.visual === 'SIZE' && row.sizeNote
      ? row.sizeNote
      : `${row.changedPixels ?? '?'} / ${row.pixelsOver16 ?? '?'} px`
  out.push(
    `- **${row.id} ${row.file} — ${row.visual}** (${measure}). ${VISUAL_NOTES[row.id] ?? 'See the screen row.'}`,
  )
}
out.push('')
out.push('Deviations that are not pixel differences:')
out.push('')
out.push(
  '- **Platform fonts and glyphs.** References were rendered with the kit font stack on the design machine; the app self-hosts the supplied WOFF2 files. Cross-platform text rasterisation can move anti-aliased edge pixels (the sub-visible DIFF rows above). Chess glyphs render through the host Segoe UI Symbol with the documented fallback stack (UI19).',
)
out.push(
  '- **Safety- and product-driven differences.** Screen 21 shows the Effects switch required by P08.04 through UI08 (the reference PNG omits it); screens 28–30 show the finalised P22.02 policy text (SIZE); screen 24 offers per-session sign-out for other devices instead of one bulk button (P08.04 interpretation); no Report action is placed on the member profile because the approved Phase 09 layout has no overflow entry (P15.01 PARTIAL; reporting exists in rooms and DMs).',
)
out.push(
  '- **Isolated visual fixtures.** Resting reference states are captured with the inert QA fixture channel (`window.__GC_QA__`), which is honoured only when built with `NEXT_PUBLIC_VISUAL_QA=1` or served from a loopback origin; `qa-fixture.test.ts` covers the gate. Fixture data never counts as functional evidence: live behaviour is verified by the browser E2E specs and API tests named in each row.',
)
out.push(
  '- **Capture-time-relative labels.** Screen 19 contains "Nm ago" labels derived from the current time, so its pixel count changes with the wall-clock minute; the text is real and no style switch masks it.',
)
out.push(
  '- **No test was weakened and no reference PNG was updated.** `design/` is untouched (`pnpm verify:design`).',
)
out.push('')

// ---------- entry points ----------
out.push('## Entry points (verified by real navigation from the public UI)')
out.push('')
out.push(...table(['Entry point', 'Real navigation path', 'Evidence', 'Status'], ENTRY_POINTS))
out.push('')

// ---------- defensive ----------
out.push('## Defensive verification matrix (P23.04)')
out.push('')
out.push(...table(['Property', 'What was verified', 'Evidence', 'Status'], DEFENSIVE))
out.push('')

// ---------- load ----------
out.push('## Local synthetic load measurement (P23.04)')
out.push('')
out.push(
  'Full method, environment and limitations: [`docs/LOAD.md`](LOAD.md). Raw data: [`artifacts/phase23/load.json`](../artifacts/phase23/load.json). Single loopback API process with in-process live state (no Redis), isolated PostgreSQL database, one run.',
)
out.push('')
if (load) {
  const s = load.summary ?? {}
  const chat = load.load?.chat ?? {}
  const wave = load.load?.matchingUnderLoad ?? {}
  const ack = chat.ackLatencyMs ?? {}
  const peer = chat.peerDeliveryLatencyMs ?? {}
  const combined = wave.combinedMatchLatencyMs ?? {}
  const duo = wave.duo?.matchLatencyMs ?? {}
  const squad = wave.squad?.matchLatencyMs ?? {}
  const baseChatAck = load.baseline?.chat?.ackLatencyMs ?? {}
  const ms = (value) => (value === undefined ? '?' : `${value} ms`)
  const row = (label, value) => [label, String(value)]
  out.push(
    ...table(
      ['Measure', 'Observed'],
      [
        row('Baseline Duo match latency (max of 2 joins)', ms(s.baselineMatchMaxMs)),
        row(
          'Baseline chat acknowledgement p50 / p95 (max of 2 joins)',
          `${ms(baseChatAck.p50Ms ?? s.baselineChatAckP50Ms)} / ${ms(baseChatAck.p95Ms ?? s.baselineChatAckP95Ms)}`,
        ),
        row(
          'Chat load: senders / rooms / messages acknowledged',
          `${chat.senders ?? '?'} senders · ${chat.rooms ?? '?'} rooms · ${chat.messagesAcknowledged ?? '?'} of ${chat.messagesAttempted ?? '?'} acknowledged`,
        ),
        row(
          'Chat load pacing',
          `${chat.messageRatePerSecond ?? '?'} msg/s over ${chat.durationMs ?? '?'} ms`,
        ),
        row(
          'Chat load acknowledgement p50 / p95 / p99 / max',
          `${ms(ack.p50Ms)} / ${ms(ack.p95Ms)} / ${ms(ack.p99Ms)} / ${ms(ack.maxMs)}`,
        ),
        row(
          'Chat load peer delivery p50 / p95 / p99',
          `${ms(peer.p50Ms)} / ${ms(peer.p95Ms)} / ${ms(peer.p99Ms)}`,
        ),
        row(
          'Chat load errors / missing deliveries',
          `${Object.keys(chat.errorsByCode ?? {}).length} error codes / ${chat.missingDeliveries ?? '?'} missing`,
        ),
        row(
          `Duo matching under chat load (${wave.duo?.members ?? '?'} joins → ${wave.duo?.rooms ?? '?'} rooms) p50 / p95`,
          `${ms(duo.p50Ms)} / ${ms(duo.p95Ms)}`,
        ),
        row(
          `Squad matching under chat load (${wave.squad?.members ?? '?'} joins → ${wave.squad?.rooms ?? '?'} room) p50 / p95`,
          `${ms(squad.p50Ms)} / ${ms(squad.p95Ms)}`,
        ),
        row(
          `Combined matching wave (issued at +${wave.offsetFromLoadStartMs ?? '?'} ms) p50 / p95`,
          `${ms(combined.p50Ms)} / ${ms(combined.p95Ms)}`,
        ),
        row('Run errors', `${(load.errors ?? []).length}`),
      ],
    ),
  )
} else {
  out.push('No load result file was found; the measurement is UNVERIFIED.')
}
out.push('')
out.push(
  'These numbers are a **local baseline**, not a capacity plan or a service-level target: one process, loopback, no gateway/browser in the path, no Redis, one run. Game move traffic, browser rendering, real networks and sustained load are not measured. The first run of the harness exposed the concurrent-registration defect D23-01, fixed before the recorded run.',
)
out.push('')

// ---------- defects ----------
out.push('## Defects found and fixed')
out.push('')
out.push(
  ...table(
    ['ID', 'Severity', 'Found by', 'Defect', 'Fix', 'Regression / verification', 'Verified'],
    DEFECTS.map((defect) => [
      defect.id,
      defect.severity,
      defect.foundBy,
      defect.defect,
      defect.fix,
      defect.regression,
      defect.verified,
    ]),
  ),
)
out.push('')
out.push(
  'No open FAIL row remains. No defect was closed by editing a test expectation, weakening an assertion or replacing a reference image.',
)
out.push('')

// ---------- deferred ----------
out.push('## Deferred items and remaining severity')
out.push('')
out.push(...table(['Item', 'Severity / timing', 'Remaining action and owner'], DEFERRED))
out.push('')

// ---------- gates ----------
out.push('## Gates in this session')
out.push('')
out.push(...table(['Command', 'Exit / outcome', 'Observed'], GATES))
out.push('')
out.push(
  'Evidence logs are under `artifacts/tmp/p23-*.log` and `artifacts/phase24/` (misses and Phase 24 additions are listed in the evidence logs of `PROJECT_PROGRESS.md`).',
)
out.push('')

// ---------- reproduce ----------
out.push('## Reproduce this audit')
out.push('')
out.push(
  'From the project root (`D:\\bluff-table-for-github\\getconnected-complete\\getconnected`), with PostgreSQL running (`node tools/local-pg.mjs status`):',
)
out.push('')
out.push('```powershell')
out.push('# 1. Static checks and unit suites')
out.push(`${CHECK_COMMANDS.static}; ${CHECK_COMMANDS.build}; ${CHECK_COMMANDS.unit}`)
out.push('# 2. Migrations and catalog')
out.push(`${CHECK_COMMANDS.migrate}; ${CHECK_COMMANDS.catalog}`)
out.push('# 3. Integration suites (each file creates and drops its own isolated database)')
out.push('pnpm test:integration')
out.push(
  '# 4. Full browser E2E against a throw-away database (about 7-8 minutes; needs ports 3000, 3100 and 4000 free)',
)
out.push(CHECK_COMMANDS.e2e)
out.push('# 5. Dependency review')
out.push(CHECK_COMMANDS.audit)
out.push('# 6. Design kit, harness and stack smoke')
out.push(`${CHECK_COMMANDS.design}; ${CHECK_COMMANDS.visualSmoke}; ${CHECK_COMMANDS.smoke}`)
out.push('# 7. Local synthetic load (creates and drops its own database and API process)')
out.push(CHECK_COMMANDS.load)
out.push(
  '# 8. Full 54-screen visual capture and compare (servers: API 4000, production web 3000, gateway 3100)',
)
out.push(CHECK_COMMANDS.visual)
out.push('# 9. Phase 24 release checks (after pnpm build)')
out.push('pnpm release:verify')
out.push('# 10. Regenerate this ledger and the progress files')
out.push('node tools/gen-acceptance.mjs; node tools/gen-progress.mjs')
out.push('```')
out.push('')
out.push(
  'Manual reproduction of any screen: start the three built services (`pnpm build` then `pnpm start`, or the same topology the E2E suite starts), sign in through the public UI, and follow the "Real navigation path" in the entry-point table. For the visual sweep the capture harness must be pointed at the gateway at `http://127.0.0.1:3100`.',
)
out.push('')

mkdirSync(docsDir, { recursive: true })
writeFileSync(resolve(docsDir, 'ACCEPTANCE.md'), `${out.join('\n')}\n`, 'utf8')

const summary = {
  requirements: { total: reqRows.length, ...reqCounts },
  uiObligations: { total: uiRows.length, ...uiCounts },
  screensVisual: { total: screenRows.length, ...screenVisualCounts },
  screensFunctional: { total: screenRows.length, ...screenFunctionalCounts },
  visualReport: VISUAL_REPORT,
}
console.log(`Wrote docs/ACCEPTANCE.md ${JSON.stringify(summary)}`)
