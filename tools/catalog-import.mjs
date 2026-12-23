#!/usr/bin/env node
/**
 * University catalog importer (P03.01 / P03.02).
 *
 * Sources (only official and dated):
 *   - UGC Bangladesh university directory pages (public / private / international)
 *   - UGC ICT "Study in Bangladesh" institution listing (districts / locations)
 *
 * Usage:
 *   node tools/catalog-import.mjs             fetch live sources, refresh snapshots + manifest
 *   node tools/catalog-import.mjs --offline   rebuild the manifest from saved snapshots
 *   node tools/catalog-import.mjs --check     do not write; exit 1 if the manifest would change
 *
 * The importer never invents institutions. Missing abbreviations are derived
 * from the institution name and flagged `shortNameStatus: "derived"`; the
 * coverage report lists them as open items. Curated overrides (curated.json)
 * carry their own evidence and are limited to abbreviations/locations not
 * present in the source rows.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const catalogDir = resolve(here, '../packages/db/catalog')
export const sourcesDir = resolve(catalogDir, 'sources')

export const UGC_PAGES = [
  {
    list: 'public',
    url: 'https://www.ugc.gov.bd/universities/public-universities',
    file: 'ugc-public-universities.json',
    type: 'PUBLIC',
  },
  {
    list: 'private',
    url: 'https://www.ugc.gov.bd/universities/private-universities',
    file: 'ugc-private-universities.json',
    type: 'PRIVATE',
  },
  {
    list: 'international',
    url: 'https://www.ugc.gov.bd/universities/international-universities',
    file: 'ugc-international-universities.json',
    type: 'INTERNATIONAL',
  },
]
export const ICT_URL = 'https://ict.ugc.gov.bd/studyinbd/search_all'
export const ICT_FILE = 'ict-studyinbd.html'

/** Decode the HTML attribute JSON used by the UGC directory page. */
export function parseUgcPage(html) {
  const match = html.match(/data-page="([^"]+)"/)
  if (!match) throw new Error('UGC page has no data-page payload')
  const decoded = match[1]
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
  const payload = JSON.parse(decoded)
  const props = payload.props ?? {}
  const universities = Array.isArray(props.universities) ? props.universities : []
  return {
    profiledAt: props.last_content_update ?? null,
    universities: universities.map((row) => ({
      sourceId: `ugc-${row.id}`,
      name: String(row.name_en ?? '').trim(),
      nameBn: row.name_bn ? String(row.name_bn).trim() : null,
      sourceSlug: row.slug ?? null,
      website: row.website ? String(row.website).trim() : null,
    })),
  }
}

/** Parse the UGC ICT listing table and return name/district/type rows. */
export function parseIctPage(html) {
  const rows = [...html.matchAll(/<tr>([\s\S]*?)<\\\/tr>/g)].map((m) => m[1])
  const out = []
  for (const row of rows) {
    const cells = [...row.matchAll(/<td>([\s\S]*?)<\\\/td>/g)].map((m) =>
      m[1]
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&#039;/g, "'")
        .replace(/\\u00a0/g, ' ')
        .replace(/\\n/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    if (cells.length >= 5 && /^\d+$/.test(cells[0])) {
      out.push({ name: cells[2], district: titleCase(cells[3]), type: cells[4] })
    }
  }
  return out
}

function titleCase(value) {
  return value
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .replace(/\bDHAKA\b/i, 'Dhaka')
}

const NAME_STOPWORDS = new Set(['of', 'and', 'the', 'for', 'in', 'a', 'an', '&'])

/** Normalise an institution name for cross-source matching. */
export function matchName(value) {
  return value
    .normalize('NFKC')
    .replace(/\\u00a0/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\buniversit(y|ies)\b\.?/gi, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
}

/** Strip a trailing parenthetical abbreviation from an official name. */
export function splitParenthetical(name) {
  const matches = [...name.matchAll(/\(([A-Za-z0-9&.\- ]{2,14})\)/g)]
  const last = matches[matches.length - 1]
  const candidate = last?.[1]?.trim().toUpperCase() ?? null
  // Only treat it as an abbreviation when it is all-caps letters/digits and
  // not a descriptive parenthetical such as "(BUBT)" location names.
  const isAbbreviation = candidate && /^[A-Z][A-Z0-9&.-]{1,13}$/.test(candidate)
  if (!isAbbreviation) return { cleanName: name, abbrev: null }
  const cleanName = name
    .replace(last[0], ' ')
    .replace(/\s+,/g, ',')
    .replace(/,\s*,/g, ',')
    .replace(/\s+/g, ' ')
    .replace(/,\s*$/, '')
    .trim()
  return { cleanName, abbrev: candidate }
}

/** Derive initials for institutions without a sourced abbreviation. */
export function deriveShortName(cleanName) {
  let working = cleanName.split(',')[0]
  const ofMatch = working.match(/^University of (.+)$/i)
  if (ofMatch) working = `${ofMatch[1]} University`
  const words = working.split(/\s+/)
  let letters = ''
  for (const word of words) {
    const bare = word.replace(/[^A-Za-z0-9]/g, '')
    if (!bare || NAME_STOPWORDS.has(bare.toLowerCase())) continue
    letters += bare[0].toUpperCase()
  }
  if (letters.length < 2)
    letters = working
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 3)
      .toUpperCase()
  return letters.slice(0, 8)
}

/** Normalise a source website value into a usable absolute URL. */
export function normalizeWebsite(value) {
  if (!value) return null
  let site = value.trim().replace(/\s+/g, '').replace(/\.+$/, '')
  if (!site) return null
  if (!/^https?:\/\//i.test(site)) site = `https://${site}`
  try {
    const url = new URL(site)
    return `${url.protocol}//${url.hostname}${url.pathname === '/' ? '' : url.pathname}`
  } catch {
    return null
  }
}

export function slugify(value) {
  return value
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')
}

/**
 * Reconcile dated UGC source rows with the previous manifest.
 *
 * - Same sourceId: slug stays stable even when the official name changes (a
 *   rename keeps the old name as an alias and is reported).
 * - Entries missing from the new source are kept in the manifest as
 *   `status: "INACTIVE"` so existing profiles keep resolving them.
 * - New source entries get a slug from the official name, with a suffix when
 *   it collides with an existing slug.
 * - Duplicate abbreviations are reported, not silently rewritten.
 */
export function reconcileUniversities({ list, type, sourceUrl, retrievedAt, rows, previous = [] }) {
  const prevBySource = new Map(previous.map((entry) => [entry.sourceId, entry]))
  const prevBySlug = new Map(previous.map((entry) => [entry.slug, entry]))
  const usedSlugs = new Set(previous.map((entry) => entry.slug))
  const seenSource = new Set()
  const changes = { added: [], renamed: [], removed: [], reactivated: [] }
  const next = []

  for (const row of rows) {
    if (!row.sourceId || !row.name) continue
    seenSource.add(row.sourceId)
    const old = prevBySource.get(row.sourceId)
    let slug = old?.slug
    if (!slug) {
      const base = slugify(row.sourceSlug || row.name)
      slug = base
      let n = 2
      while (usedSlugs.has(slug)) slug = `${base}-${n++}`
      usedSlugs.add(slug)
      changes.added.push({ slug, name: row.name })
    }
    if (old && old.status === 'INACTIVE') changes.reactivated.push({ slug, name: row.name })
    const aliases = new Set(old?.aliases ?? [])
    // Compare against the previous *source* name, not the cleaned display
    // name, so stripping a parenthetical abbreviation is not misread as a rename.
    const previousSourceName = old?.sourceName ?? old?.name
    if (old && previousSourceName !== row.name) {
      aliases.add(old.name)
      changes.renamed.push({ slug, from: old.name, to: row.name })
    }
    next.push({
      ...(old ?? {}),
      sourceId: row.sourceId,
      slug,
      name: row.name,
      nameBn: row.nameBn ?? old?.nameBn ?? null,
      sourceName: row.name,
      sourceSlug: row.sourceSlug ?? old?.sourceSlug ?? null,
      website: row.website ?? old?.website ?? null,
      aliases: [...aliases],
      type,
      recognitionStatus: 'RECOGNISED',
      status: 'ACTIVE',
      sourceUrl,
      sourceList: list,
      retrievedAt,
      recognitionRetrievedAt: retrievedAt,
    })
  }

  for (const old of previous) {
    if (seenSource.has(old.sourceId)) continue
    changes.removed.push({ slug: old.slug, name: old.name })
    next.push({
      ...old,
      status: 'INACTIVE',
      aliases: [...new Set([...(old.aliases ?? []), old.name])],
      inactiveSince: retrievedAt,
    })
  }

  // Carry forward any previously known non-source facts from the old manifest.
  for (const entry of next) {
    const old = prevBySource.get(entry.sourceId) ?? prevBySlug.get(entry.slug)
    if (!old) continue
    for (const key of [
      'nameBn',
      'shortName',
      'shortNameStatus',
      'shortNameEvidence',
      'aliasEvidence',
      'aliases',
      'city',
      'citySource',
      'website',
    ]) {
      if (key === 'aliases') continue
      if (entry[key] === undefined || entry[key] === null) entry[key] = old[key]
    }
    if (old.aliases || old.name) {
      const merged = new Set([...(old.aliases ?? []), ...(entry.aliases ?? [])])
      if (old.name && old.name !== entry.name) merged.add(old.name)
      entry.aliases = [...merged]
    }
  }

  return { entries: next, changes }
}

/** Apply curated facts and source-derived facts to reconciled entries. */
export function enrichUniversities({
  entries,
  ictRows = [],
  curated = {},
  sourceUrl,
  retrievedAt,
}) {
  const ictByNorm = new Map()
  for (const row of ictRows) {
    const key = matchName(row.name)
    if (key && !ictByNorm.has(key)) ictByNorm.set(key, row)
  }
  const shortNames = new Map()
  const out = entries.map((entry) => {
    const override = curated[entry.slug] ?? {}
    const { cleanName, abbrev } = splitParenthetical(entry.name)
    const name = override.name ?? cleanName
    const ict = ictByNorm.get(matchName(entry.name)) ?? ictByNorm.get(matchName(name))

    let shortName = override.shortName ?? abbrev ?? null
    let shortNameStatus = override.shortName ? 'verified' : abbrev ? 'verified' : 'derived'
    let shortNameEvidence = override.shortName
      ? override.shortNameEvidence
      : abbrev
        ? `UGC official name "${entry.name}"`
        : 'Derived from the official institution name; no abbreviation in the UGC row'
    if (!shortName) shortName = deriveShortName(name)

    const aliases = new Set([...(entry.aliases ?? []), ...(override.aliases ?? [])])
    if (name !== entry.name) aliases.add(entry.name)
    // Aliases equal to the display name or short name add no value.
    for (const value of [name, shortName]) aliases.delete(value)
    if (entry.nameBn) aliases.delete(entry.nameBn)

    const city = override.city ?? entry.city ?? ict?.district ?? null
    const citySource =
      override.city || entry.city
        ? (override.citySource ?? entry.citySource ?? 'curated')
        : ict
          ? ICT_URL
          : null

    const website = normalizeWebsite(entry.website) ?? override.website ?? null
    const next = {
      sourceId: entry.sourceId,
      slug: entry.slug,
      name,
      sourceName: entry.sourceName ?? entry.name,
      nameBn: entry.nameBn ?? null,
      shortName,
      shortNameStatus,
      shortNameEvidence,
      aliases: [...aliases].sort((a, b) => a.localeCompare(b)),
      aliasEvidence: override.aliasEvidence ?? entry.aliasEvidence ?? null,
      type: entry.type,
      city,
      citySource,
      website,
      recognitionStatus:
        entry.status === 'ACTIVE' ? entry.recognitionStatus : entry.recognitionStatus,
      status: entry.status,
      sourceUrl: entry.sourceUrl ?? sourceUrl,
      sourceList: entry.sourceList,
      retrievedAt: entry.retrievedAt ?? retrievedAt,
      ...(entry.inactiveSince ? { inactiveSince: entry.inactiveSince } : {}),
    }
    shortNames.set(shortName, [...(shortNames.get(shortName) ?? []), next.slug])
    return next
  })

  const shortNameCollisions = [...shortNames.entries()]
    .filter(([, slugs]) => slugs.length > 1)
    .map(([shortName, slugs]) => ({ shortName, slugs: [...slugs].sort() }))
    .sort((a, b) => a.shortName.localeCompare(b.shortName))

  return { entries: out, shortNameCollisions }
}

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return fallback
  }
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: { 'user-agent': 'getconnected-catalog-importer/1.0 (+local build)' },
    signal: AbortSignal.timeout(45_000),
  })
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`)
  return response.text()
}

export async function loadSources({ offline }) {
  const raw = {}
  for (const page of UGC_PAGES) {
    raw[page.list] = offline ? null : await fetchText(page.url)
  }
  raw.ict = offline ? null : await fetchText(ICT_URL)
  if (offline) {
    for (const page of UGC_PAGES)
      raw[page.list] = readFileSync(resolve(sourcesDir, page.file), 'utf8')
    raw.ict = readFileSync(resolve(sourcesDir, ICT_FILE), 'utf8')
  }
  return raw
}

export function buildManifest({ raw, previousManifest, curated, retrievedAt }) {
  const ictRows = parseIctPage(raw.ict)
  let entries = []
  let allChanges = { added: [], renamed: [], removed: [], reactivated: [] }
  for (const page of UGC_PAGES) {
    const parsed = parseUgcPage(raw[page.list])
    const prevForList = (previousManifest?.universities ?? []).filter(
      (u) => u.sourceList === page.list,
    )
    const rec = reconcileUniversities({
      list: page.list,
      type: page.type,
      sourceUrl: page.url,
      retrievedAt: parsed.profiledAt ?? retrievedAt,
      rows: parsed.universities,
      previous: prevForList,
    })
    allChanges = {
      added: [...allChanges.added, ...rec.changes.added],
      renamed: [...allChanges.renamed, ...rec.changes.renamed],
      removed: [...allChanges.removed, ...rec.changes.removed],
      reactivated: [...allChanges.reactivated, ...rec.changes.reactivated],
    }
    entries = [...entries, ...rec.entries]
  }
  const enriched = enrichUniversities({
    entries,
    ictRows,
    curated,
    sourceUrl: UGC_PAGES.map((p) => p.url).join(' ; '),
    retrievedAt,
  })
  const sorted = [...enriched.entries].sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name, 'en') : typeOrder(a.type) - typeOrder(b.type),
  )
  return {
    manifest: {
      version: 1,
      generatedAt: retrievedAt,
      sources: [
        ...UGC_PAGES.map((p) => ({ id: p.file.replace('.json', ''), url: p.url, list: p.list })),
        {
          id: 'ict-studyinbd',
          url: ICT_URL,
          note: 'Locations for institutions listed for international applicants',
        },
      ],
      counts: countManifest(sorted),
      shortNameCollisions: enriched.shortNameCollisions,
      universities: sorted,
    },
    changes: allChanges,
    ictRows,
  }
}

function typeOrder(type) {
  return type === 'PUBLIC' ? 0 : type === 'PRIVATE' ? 1 : 2
}

export function countManifest(universities) {
  const counts = {
    total: universities.length,
    public: 0,
    private: 0,
    international: 0,
    active: 0,
    inactive: 0,
    withVerifiedShortName: 0,
    withDerivedShortName: 0,
    withCity: 0,
    withBanglaName: 0,
    withWebsite: 0,
  }
  for (const u of universities) {
    if (u.type === 'PUBLIC') counts.public += 1
    else if (u.type === 'PRIVATE') counts.private += 1
    else if (u.type === 'INTERNATIONAL') counts.international += 1
    if (u.status === 'ACTIVE') counts.active += 1
    else counts.inactive += 1
    if (u.shortNameStatus === 'verified') counts.withVerifiedShortName += 1
    else counts.withDerivedShortName += 1
    if (u.city) counts.withCity += 1
    if (u.nameBn) counts.withBanglaName += 1
    if (u.website) counts.withWebsite += 1
  }
  return counts
}

/** Human-readable diff between two manifest versions. */
export function diffManifests(previous, next) {
  const prevBySlug = new Map((previous?.universities ?? []).map((u) => [u.slug, u]))
  const nextBySlug = new Map((next?.universities ?? []).map((u) => [u.slug, u]))
  const added = []
  const removed = []
  const renamed = []
  const changed = []
  for (const [slug, u] of nextBySlug) {
    const p = prevBySlug.get(slug)
    if (!p) {
      added.push(`${slug} (${u.name})`)
      continue
    }
    if (p.name !== u.name) renamed.push(`${slug}: ${p.name} -> ${u.name}`)
    for (const key of ['shortName', 'type', 'city', 'nameBn', 'website', 'status']) {
      if ((p[key] ?? null) !== (u[key] ?? null))
        changed.push(`${slug}.${key}: ${p[key] ?? 'null'} -> ${u[key] ?? 'null'}`)
    }
  }
  for (const slug of prevBySlug.keys()) if (!nextBySlug.has(slug)) removed.push(slug)
  return { added, removed, renamed, changed }
}

export function manifestText(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const offline = args.has('--offline')
  const check = args.has('--check')
  const manifestPath = resolve(catalogDir, 'universities.json')
  const curated = readJson(resolve(catalogDir, 'curated.json'), {})
  const previous = readJson(manifestPath, null)
  const raw = await loadSources({ offline })
  const retrievedAt = new Date().toISOString()

  if (!check) {
    mkdirSync(sourcesDir, { recursive: true })
    for (const page of UGC_PAGES) writeFileSync(resolve(sourcesDir, page.file), raw[page.list])
    writeFileSync(resolve(sourcesDir, ICT_FILE), raw.ict)
  }

  const { manifest, changes } = buildManifest({
    raw,
    previousManifest: previous,
    curated,
    retrievedAt,
  })
  const prevStable = previous ? { ...previous, generatedAt: manifest.generatedAt } : null
  const diff = diffManifests(prevStable, manifest)
  const changed =
    !previous ||
    manifestText({ ...previous, generatedAt: manifest.generatedAt }) !== manifestText(manifest)

  console.log(
    `Sources: ${manifest.sources.length} (${offline ? 'offline snapshots' : 'fetched live'}) · institutions ${manifest.counts.total} = ${manifest.counts.public} public + ${manifest.counts.private} private + ${manifest.counts.international} international`,
  )
  console.log(
    `Coverage: city ${manifest.counts.withCity}/${manifest.counts.total} · verified short name ${manifest.counts.withVerifiedShortName} · derived ${manifest.counts.withDerivedShortName} · Bangla name ${manifest.counts.withBanglaName} · website ${manifest.counts.withWebsite}`,
  )
  console.log(
    `Reconcile: added ${changes.added.length}, renamed ${changes.renamed.length}, removed ${changes.removed.length}`,
  )
  for (const r of changes.renamed) console.log(`  rename: ${r.slug}: ${r.from} -> ${r.to}`)
  if (manifest.shortNameCollisions.length > 0) {
    console.log(
      `Duplicate short names (kept, flagged in the manifest): ${manifest.shortNameCollisions
        .map((c) => `${c.shortName}×${c.slugs.length}`)
        .join(', ')}`,
    )
  }
  if (previous && changed) {
    for (const line of diff.added) console.log(`  + ${line}`)
    for (const line of diff.removed) console.log(`  - ${line}`)
    for (const line of diff.renamed) console.log(`  ~ ${line}`)
    for (const line of diff.changed) console.log(`  ~ ${line}`)
  }

  if (check) {
    if (changed) {
      console.error(
        'DRIFT: universities.json differs from the rebuilt manifest. Run pnpm catalog:import.',
      )
      process.exit(1)
    }
    console.log('OK: manifest matches the saved sources (no drift).')
    return
  }
  writeFileSync(manifestPath, manifestText(manifest))
  console.log(
    changed
      ? `Wrote packages/db/catalog/universities.json (${manifest.counts.total} entries, generatedAt refreshed).`
      : 'Manifest unchanged.',
  )
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  main().catch((error) => {
    console.error(
      `catalog-import failed: ${error instanceof Error ? error.message : String(error)}`,
    )
    process.exit(1)
  })
}
