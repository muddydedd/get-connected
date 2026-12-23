/**
 * Phase 03 acceptance suite: Bangladesh universities, majors/subjects and
 * interests catalogs (P03.01 - P03.06, UI03).
 *
 * Runs against a real PostgreSQL server in a throw-away database created by
 * helpers/test-db.ts. The API under test is the built apps/api/dist/server.js
 * started as a child process on a free loopback port with DATABASE_URL pointed
 * at the isolated database. The development database is never touched.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL (DATABASE_URL in the
 * root .env or environment).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  accountRepository,
  catalogRepository,
  createPrismaClient,
  type PrismaClient,
} from '@getconnected/db'
import {
  buildCatalogSearchText,
  parseServerEnv,
  type HobbyOption,
  type InterestOption,
  type MajorOption,
  type Page,
  type UniversityDetail,
  type UniversityOption,
  type UniversityRequestReceipt,
} from '@getconnected/contracts'
import {
  createIsolatedDatabase,
  repoRoot,
  type CommandResult,
  type IsolatedDatabase,
} from './helpers/test-db.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

const catalogDir = resolve(repoRoot, 'packages/db/catalog')
const sourcesDir = resolve(catalogDir, 'sources')

interface ManifestUniversity {
  sourceId: string
  slug: string
  name: string
  sourceName: string
  nameBn: string | null
  shortName: string
  shortNameStatus: 'verified' | 'derived'
  aliases: string[]
  type: 'PUBLIC' | 'PRIVATE' | 'INTERNATIONAL'
  city: string | null
  website: string | null
  status: 'ACTIVE' | 'INACTIVE'
  sourceList: string
  retrievedAt: string
}
interface Manifest {
  version: number
  generatedAt: string
  sources: Array<{ id: string; url: string }>
  counts: Record<string, number>
  shortNameCollisions: Array<{ shortName: string; slugs: string[] }>
  universities: ManifestUniversity[]
}
interface Changes {
  added: Array<{ slug: string; name: string }>
  renamed: Array<{ slug: string; from: string; to: string }>
  removed: Array<{ slug: string; name: string }>
  reactivated: Array<{ slug: string; name: string }>
}
interface Importer {
  UGC_PAGES: Array<{ list: string; url: string; file: string; type: string }>
  parseUgcPage(html: string): {
    profiledAt: string | null
    universities: Array<{
      sourceId: string
      name: string
      nameBn: string | null
      sourceSlug: string | null
      website: string | null
    }>
  }
  parseIctPage(html: string): Array<{ name: string; district: string; type: string }>
  reconcileUniversities(input: {
    list: string
    type: string
    sourceUrl: string
    retrievedAt: string
    rows: Array<{
      sourceId: string
      name: string
      nameBn: string | null
      sourceSlug: string | null
      website: string | null
    }>
    previous: ManifestUniversity[]
  }): { entries: ManifestUniversity[]; changes: Changes }
  enrichUniversities(input: {
    entries: ManifestUniversity[]
    ictRows: Array<{ name: string; district: string; type: string }>
    curated: Record<string, unknown>
    sourceUrl: string
    retrievedAt: string
  }): {
    entries: ManifestUniversity[]
    shortNameCollisions: Array<{ shortName: string; slugs: string[] }>
  }
  buildManifest(input: {
    raw: Record<string, string>
    previousManifest: Manifest | null
    curated: Record<string, unknown>
    retrievedAt: string
  }): { manifest: Manifest; changes: Changes }
  diffManifests(
    a: Manifest | null,
    b: Manifest | null,
  ): {
    added: string[]
    removed: string[]
    renamed: string[]
    changed: string[]
  }
}

let importer: Importer
let manifest: Manifest
let curated: Record<string, unknown>
let rawSources: Record<string, string>

let database: IsolatedDatabase
let prisma: PrismaClient
let apiProcess: ChildProcess | undefined
let baseUrl = ''
let migrateResult: CommandResult
let seedFirst: CommandResult
let seedSecond: CommandResult

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolveListen) => probe.listen(0, '127.0.0.1', resolveListen))
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((resolveClose) => probe.close(() => resolveClose()))
  return port
}

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<Response> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      return await fetch(url, { signal: AbortSignal.timeout(1500) })
    } catch (error) {
      lastError = error
      await new Promise((resolveSleep) => setTimeout(resolveSleep, 150))
    }
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`)
}

function stopChild(child: ChildProcess | undefined): Promise<void> {
  return new Promise((resolveStop) => {
    if (!child || child.exitCode !== null) return resolveStop()
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolveStop()
    }, 5000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolveStop()
    })
    child.kill()
  })
}

async function getJson<T>(path: string): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`)
  return { status: response.status, body: (await response.json()) as T }
}

async function postJson<T>(path: string, payload: unknown): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return { status: response.status, body: (await response.json()) as T }
}

function readRawSources(): Record<string, string> {
  return {
    public: readFileSync(resolve(sourcesDir, 'ugc-public-universities.json'), 'utf8'),
    private: readFileSync(resolve(sourcesDir, 'ugc-private-universities.json'), 'utf8'),
    international: readFileSync(resolve(sourcesDir, 'ugc-international-universities.json'), 'utf8'),
    ict: readFileSync(resolve(sourcesDir, 'ict-studyinbd.html'), 'utf8'),
  }
}

beforeAll(async () => {
  importer = (await import(
    pathToFileURL(resolve(repoRoot, 'tools/catalog-import.mjs')).href
  )) as Importer
  manifest = JSON.parse(readFileSync(resolve(catalogDir, 'universities.json'), 'utf8')) as Manifest
  curated = JSON.parse(readFileSync(resolve(catalogDir, 'curated.json'), 'utf8')) as Record<
    string,
    unknown
  >
  rawSources = readRawSources()

  database = await createIsolatedDatabase()
  prisma = createPrismaClient({ connectionString: database.url, maxConnections: 6 })
  migrateResult = database.migrate()
  if (migrateResult.status !== 0) throw new Error(`migrate deploy failed:\n${migrateResult.output}`)
  seedFirst = database.seedCli()
  seedSecond = database.seedCli()
  if (seedFirst.status !== 0) throw new Error(`seed failed:\n${seedFirst.output}`)
  if (seedSecond.status !== 0) throw new Error(`second seed failed:\n${seedSecond.output}`)

  const apiPort = await freePort()
  apiProcess = spawn(process.execPath, ['dist/server.js'], {
    cwd: resolve(repoRoot, 'apps/api'),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      APP_SECRET: baseEnv.APP_SECRET,
      DATABASE_URL: database.url,
      REDIS_URL: '',
      API_PORT: String(apiPort),
      WEB_ORIGIN: 'http://localhost:8080',
    },
    stdio: 'pipe',
  })
  baseUrl = `http://127.0.0.1:${apiPort}`
  const live = await waitForHttp(`${baseUrl}/api/health/live`)
  if (live.status !== 200) throw new Error(`API did not start (HTTP ${live.status})`)
}, 180_000)

afterAll(async () => {
  await stopChild(apiProcess)
  if (prisma) await prisma.$disconnect()
  if (database) await database.drop()
})

// ---------------------------------------------------------------------------
// P03.01 / P03.02 - source manifest, repeatable import, diff, rename, collisions
// ---------------------------------------------------------------------------

describe('source manifest and repeatable import (P03.01, P03.02)', () => {
  it('records dated official sources and reconciles to the published UGC totals', () => {
    expect(manifest.sources.map((source) => source.url)).toEqual([
      'https://www.ugc.gov.bd/universities/public-universities',
      'https://www.ugc.gov.bd/universities/private-universities',
      'https://www.ugc.gov.bd/universities/international-universities',
      'https://ict.ugc.gov.bd/studyinbd/search_all',
    ])
    expect(manifest.counts).toMatchObject({
      total: 180,
      public: 61,
      private: 116,
      international: 3,
      active: 180,
      inactive: 0,
    })
    // Every entry keeps provenance.
    for (const entry of manifest.universities) {
      expect(entry.sourceId).toMatch(/^ugc-\d+$/)
      expect(entry.sourceUrl ?? entry.sourceList).toBeTruthy()
      expect(entry.retrievedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
      expect(entry.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      expect(entry.slug.length).toBeLessThanOrEqual(64)
      expect(entry.name.length).toBeLessThanOrEqual(160)
      expect(entry.shortName.length).toBeLessThanOrEqual(16)
    }
    // UGC source ids are unique; slugs are unique.
    expect(new Set(manifest.universities.map((entry) => entry.sourceId)).size).toBe(180)
    expect(new Set(manifest.universities.map((entry) => entry.slug)).size).toBe(180)
  })

  it('rebuilds the identical manifest from the saved snapshots (repeatable, no drift)', () => {
    const { manifest: rebuilt, changes } = importer.buildManifest({
      raw: rawSources,
      previousManifest: manifest,
      curated,
      retrievedAt: new Date().toISOString(),
    })
    expect(changes.added).toEqual([])
    expect(changes.renamed).toEqual([])
    expect(changes.removed).toEqual([])
    expect(rebuilt.counts).toEqual(manifest.counts)
    expect(rebuilt.universities).toEqual(manifest.universities)
    expect(importer.diffManifests(manifest, rebuilt)).toEqual({
      added: [],
      removed: [],
      renamed: [],
      changed: [],
    })
  })

  it('keeps the slug stable on a rename, records the old name as an alias, and is stable on re-import', () => {
    const prevPublic = manifest.universities.filter((entry) => entry.sourceList === 'public')
    const parsed = importer.parseUgcPage(rawSources['public'] ?? '')
    const target = parsed.universities.find((row) => row.name === 'University of Dhaka')
    expect(target).toBeDefined()
    const renamedRows = parsed.universities.map((row) =>
      row.sourceId === target?.sourceId
        ? { ...row, name: 'University of Dhaka (Renamed for Test)' }
        : row,
    )
    const first = importer.reconcileUniversities({
      list: 'public',
      type: 'PUBLIC',
      sourceUrl: 'https://www.ugc.gov.bd/universities/public-universities',
      retrievedAt: '2026-12-19T00:00:00.000Z',
      rows: renamedRows,
      previous: prevPublic,
    })
    expect(first.changes.renamed).toEqual([
      {
        slug: 'university-of-dhaka',
        from: 'University of Dhaka',
        to: 'University of Dhaka (Renamed for Test)',
      },
    ])
    expect(first.changes.added).toEqual([])
    expect(first.changes.removed).toEqual([])
    const entry = first.entries.find((item) => item.slug === 'university-of-dhaka')
    expect(entry?.name).toBe('University of Dhaka (Renamed for Test)')
    expect(entry?.aliases).toContain('University of Dhaka')
    expect(entry?.slug).toBe('university-of-dhaka')

    // Feeding the renamed source in again is not a second rename.
    const second = importer.reconcileUniversities({
      list: 'public',
      type: 'PUBLIC',
      sourceUrl: 'https://www.ugc.gov.bd/universities/public-universities',
      retrievedAt: '2026-12-20T00:00:00.000Z',
      rows: renamedRows,
      previous: first.entries,
    })
    expect(second.changes.renamed).toEqual([])
    expect(second.entries.find((item) => item.slug === 'university-of-dhaka')?.name).toBe(
      'University of Dhaka (Renamed for Test)',
    )

    // Enrichment still carries the old name as a searchable alias and keeps the curated short name.
    const enriched = importer.enrichUniversities({
      entries: first.entries,
      ictRows: importer.parseIctPage(rawSources['ict'] ?? ''),
      curated,
      sourceUrl: 'https://www.ugc.gov.bd/universities/public-universities',
      retrievedAt: '2026-12-19T00:00:00.000Z',
    })
    const enrichedDhaka = enriched.entries.find((item) => item.slug === 'university-of-dhaka')
    expect(enrichedDhaka?.name).toBe('University of Dhaka (Renamed for Test)')
    expect(enrichedDhaka?.shortName).toBe('DU')
    expect(enrichedDhaka?.aliases).toContain('University of Dhaka')
    expect(enrichedDhaka?.aliases).toContain('Dhaka University')
  })

  it('keeps an entry missing from the source as INACTIVE with its slug instead of deleting it', () => {
    const prevPublic = manifest.universities.filter((entry) => entry.sourceList === 'public')
    const parsed = importer.parseUgcPage(rawSources['public'] ?? '')
    const dropped = parsed.universities[parsed.universities.length - 1]
    expect(dropped).toBeDefined()
    const rows = parsed.universities.filter((row) => row.sourceId !== dropped?.sourceId)
    const result = importer.reconcileUniversities({
      list: 'public',
      type: 'PUBLIC',
      sourceUrl: 'https://www.ugc.gov.bd/universities/public-universities',
      retrievedAt: '2026-12-19T00:00:00.000Z',
      rows,
      previous: prevPublic,
    })
    expect(result.changes.removed).toHaveLength(1)
    const inactive = result.entries.find((entry) => entry.sourceId === dropped?.sourceId)
    expect(inactive?.status).toBe('INACTIVE')
    expect(inactive?.name).toBe(dropped?.name)
    expect(inactive?.slug).toBeTruthy()
    expect(result.entries.filter((entry) => entry.status === 'ACTIVE')).toHaveLength(60)

    // When the row returns, it is reactivated under the same slug.
    const back = importer.reconcileUniversities({
      list: 'public',
      type: 'PUBLIC',
      sourceUrl: 'https://www.ugc.gov.bd/universities/public-universities',
      retrievedAt: '2026-12-21T00:00:00.000Z',
      rows: parsed.universities,
      previous: result.entries,
    })
    expect(back.changes.reactivated).toEqual([{ slug: inactive?.slug, name: dropped?.name }])
    expect(back.changes.added).toEqual([])
  })

  it('reports duplicate short names without rewriting them or merging institutions', () => {
    const collision = manifest.shortNameCollisions.find((item) => item.shortName === 'DIU')
    expect(collision).toEqual({
      shortName: 'DIU',
      slugs: ['daffodil-international-university', 'dhaka-international-university'],
    })
    for (const group of manifest.shortNameCollisions) {
      expect(group.slugs.length).toBeGreaterThan(1)
      expect(new Set(group.slugs).size).toBe(group.slugs.length)
    }
    // Curated abbreviations from verified sources are always kept as-is.
    for (const [slug, override] of Object.entries(curated) as Array<
      [string, { shortName?: string }]
    >) {
      const entry = manifest.universities.find((item) => item.slug === slug)
      expect(entry?.shortName).toBe(override.shortName)
      expect(entry?.shortNameStatus).toBe('verified')
    }
    // Nothing in the manifest claims more verified short names than exist.
    expect(manifest.counts['withVerifiedShortName']).toBe(
      manifest.universities.filter((entry) => entry.shortNameStatus === 'verified').length,
    )
    expect(manifest.counts['withDerivedShortName']).toBe(
      manifest.universities.filter((entry) => entry.shortNameStatus === 'derived').length,
    )
  })
})

// ---------------------------------------------------------------------------
// Seed / catalog state in PostgreSQL
// ---------------------------------------------------------------------------

describe('seeded catalogs in PostgreSQL', () => {
  it('seeds the same catalog twice with identical results', async () => {
    expect(seedFirst.output).toContain('Seed complete. system_metadata rows: 2')
    expect(seedSecond.output).toContain(
      'Catalog: universities 180, majors 87, interests 37, hobbies 14',
    )
    expect(seedFirst.output).toContain(
      'Catalog: universities 180, majors 87, interests 37, hobbies 14',
    )

    expect(
      await prisma.systemMetadata.findUnique({ where: { key: 'schema_baseline' } }),
    ).toMatchObject({
      value: 'phase-03',
    })
    expect(await prisma.university.count()).toBe(180)
    expect(await prisma.university.count({ where: { type: 'PUBLIC', isActive: true } })).toBe(61)
    expect(await prisma.university.count({ where: { type: 'PRIVATE', isActive: true } })).toBe(116)
    expect(
      await prisma.university.count({ where: { type: 'INTERNATIONAL', isActive: true } }),
    ).toBe(3)
    expect(await prisma.subject.count()).toBe(87)
    expect(await prisma.interest.count()).toBe(37)
    expect(await prisma.hobby.count({ where: { isSuggested: true } })).toBe(14)
  })

  it('stores the regression institutions with stable slugs, verified short names and locations', async () => {
    const expected: Array<[string, string, string]> = [
      ['NSU', 'north-south-university', 'North South University'],
      ['BRACU', 'brac-university', 'BRAC University'],
      ['DU', 'university-of-dhaka', 'University of Dhaka'],
      [
        'BUET',
        'bangladesh-university-of-engineering-technology',
        'Bangladesh University of Engineering & Technology',
      ],
      [
        'AIUB',
        'american-international-university-bangladesh',
        'American International University-Bangladesh',
      ],
      ['IUB', 'independent-university-bangladesh', 'Independent University, Bangladesh'],
      ['EWU', 'east-west-university', 'East West University'],
      ['UIU', 'united-international-university', 'United International University'],
      ['DIU', 'daffodil-international-university', 'Daffodil International University'],
      [
        'IUBAT',
        'international-university-of-business-agriculture-technology',
        'International University of Business Agriculture & Technology',
      ],
    ]
    for (const [shortName, slug, name] of expected) {
      const row = await prisma.university.findUnique({ where: { slug } })
      expect(row, slug).toMatchObject({ shortName, name, isActive: true })
      expect(row?.city).toBeTruthy()
      expect(row?.searchText).toContain(` ${shortName.toLowerCase()} `)
    }
    // Bangla name from the UGC row (Shariatpur Agricultural University).
    const bangla = await prisma.university.findFirst({ where: { nameBn: { not: null } } })
    const manifestBn = manifest.universities.find(
      (entry) => entry.slug === 'shariatpur-agricultural-university',
    )?.nameBn
    expect(manifestBn).toBeTruthy()
    expect(bangla?.slug).toBe('shariatpur-agricultural-university')
    expect(bangla?.nameBn).toBe(manifestBn)
  })

  it('keeps a member profile intact through a catalog rename and an inactive entry', async () => {
    const temporary = await prisma.university.create({
      data: {
        slug: 'legacy-rename-test-university',
        name: 'Old Name University of Testing',
        shortName: 'ONU',
        type: 'PRIVATE',
        city: 'Dhaka',
        searchText: buildCatalogSearchText(['Old Name University of Testing', 'ONU', 'Dhaka']),
      },
    })
    const account = await accountRepository.createAccount(prisma, {
      nickname: 'Rename Tester',
      tag: 'RT01',
      passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$fixture-hash-not-a-real-password',
      gender: 'MALE',
      dateOfBirth: '2004-05-01',
      universityId: temporary.id,
    })

    // Importer-style rename: same stable key (slug), new display name, old name kept as alias.
    const oldName = temporary.name
    await prisma.university.update({
      where: { slug: temporary.slug },
      data: {
        name: 'New Name University of Testing',
        shortName: 'NNU',
        aliases: [oldName],
        searchText: buildCatalogSearchText([
          'New Name University of Testing',
          'NNU',
          oldName,
          'Dhaka',
        ]),
      },
    })

    const self = await accountRepository.getSelfProfile(prisma, account.id)
    expect(self?.universityId).toBe(temporary.id)
    expect(self?.universityShortName).toBe('NNU')
    const profile = await accountRepository.getPublicProfile(prisma, account.publicRef)
    expect(profile?.universityShortName).toBe('NNU')

    const byNew = await catalogRepository.searchUniversities(prisma, {
      q: 'New Name University',
      limit: 20,
    })
    expect(byNew.items[0]?.slug).toBe(temporary.slug)
    const byOld = await catalogRepository.searchUniversities(prisma, {
      q: 'Old Name University',
      limit: 20,
    })
    expect(byOld.items.map((item) => item.slug)).toContain(temporary.slug)

    // Deactivating the entry hides it from search but never breaks the profile reference.
    await prisma.university.update({ where: { slug: temporary.slug }, data: { isActive: false } })
    expect(await catalogRepository.getUniversityBySlug(prisma, temporary.slug)).toBeNull()
    const hidden = await catalogRepository.searchUniversities(prisma, {
      q: 'New Name University',
      limit: 20,
    })
    expect(hidden.items.map((item) => item.slug)).not.toContain(temporary.slug)
    const stillThere = await accountRepository.getPublicProfile(prisma, account.publicRef)
    expect(stillThere?.universityShortName).toBe('NNU')

    // Clean up the fixture rows so later count assertions stay exact.
    await prisma.user.delete({ where: { id: account.id } })
    await prisma.university.delete({ where: { id: temporary.id } })
  })
})

// ---------------------------------------------------------------------------
// P03.03 / P03.06 - read-only endpoints: universities
// ---------------------------------------------------------------------------

describe('GET /api/catalog/universities (P03.03, P03.06)', () => {
  it('resolves each regression institution by its short name, ranked first', async () => {
    const cases: Array<[string, string]> = [
      ['NSU', 'north-south-university'],
      ['BRACU', 'brac-university'],
      ['DU', 'university-of-dhaka'],
      ['BUET', 'bangladesh-university-of-engineering-technology'],
      ['AIUB', 'american-international-university-bangladesh'],
      ['IUB', 'independent-university-bangladesh'],
      ['EWU', 'east-west-university'],
      ['UIU', 'united-international-university'],
      ['DIU', 'daffodil-international-university'],
      ['IUBAT', 'international-university-of-business-agriculture-technology'],
    ]
    for (const [shortName, slug] of cases) {
      const { status, body } = await getJson<Page<UniversityOption>>(
        `/api/catalog/universities?q=${encodeURIComponent(shortName)}&limit=10`,
      )
      expect(status, shortName).toBe(200)
      expect(body.items[0]?.slug, shortName).toBe(slug)
      expect(body.items[0]?.shortName, shortName).toBe(shortName)
      expect(body.items[0]?.label, shortName).toBe(body.items[0]?.name + ` (${shortName})`)
    }
    // Case-insensitive: "nsu" finds the same institution as "NSU".
    const lower = await getJson<Page<UniversityOption>>('/api/catalog/universities?q=nsu')
    expect(lower.body.items[0]?.slug).toBe('north-south-university')
  })

  it('returns both institutions that share the DIU abbreviation instead of hiding one', async () => {
    const { body } = await getJson<Page<UniversityOption>>(
      '/api/catalog/universities?q=DIU&limit=10',
    )
    const slugs = body.items.map((item) => item.slug)
    expect(slugs).toContain('daffodil-international-university')
    expect(slugs).toContain('dhaka-international-university')
    // Both are exact short-name matches, so no looser match may rank above them.
    expect(body.items.slice(0, 2).every((item) => item.shortName === 'DIU')).toBe(true)
  })

  it('finds institutions by full name and by the longest official name', async () => {
    const full = await getJson<Page<UniversityOption>>(
      `/api/catalog/universities?q=${encodeURIComponent('North South University')}`,
    )
    expect(full.body.items[0]?.slug).toBe('north-south-university')

    const longest = 'Bangladesh Army International University of Science & Technology,Comilla'
    expect(longest.length).toBe(72)
    const long = await getJson<Page<UniversityOption>>(
      `/api/catalog/universities?q=${encodeURIComponent(longest)}`,
    )
    expect(long.status).toBe(200)
    expect(long.body.items[0]?.name).toBe(longest)
    expect(long.body.items[0]?.label.length).toBeGreaterThan(70)
  })

  it('searches Bangla names and aliases across both Unicode spellings of য়', async () => {
    // Same word, two Unicode spellings: precomposed U+09DF (য়) vs U+09AF + U+09BC (য + ়).
    const precomposed =
      '\u09A2\u09BE\u0995\u09BE \u09AC\u09BF\u09B6\u09CD\u09AC\u09AC\u09BF\u09A6\u09CD\u09AF\u09BE\u09B2\u09DF'
    const decomposed =
      '\u09A2\u09BE\u0995\u09BE \u09AC\u09BF\u09B6\u09CD\u09AC\u09AC\u09BF\u09A6\u09CD\u09AF\u09BE\u09B2\u09AF\u09BC'
    expect(precomposed).not.toBe(decomposed)
    for (const query of [precomposed, decomposed, 'ঢাকা']) {
      const { status, body } = await getJson<Page<UniversityOption>>(
        `/api/catalog/universities?q=${encodeURIComponent(query)}`,
      )
      expect(status, query).toBe(200)
      expect(body.items[0]?.slug, query).toBe('university-of-dhaka')
    }
    const uiu = await getJson<Page<UniversityOption>>(
      `/api/catalog/universities?q=${encodeURIComponent('ইউআইইউ')}`,
    )
    expect(uiu.body.items[0]?.slug).toBe('united-international-university')

    const shariatpur = await getJson<Page<UniversityOption>>(
      `/api/catalog/universities?q=${encodeURIComponent('শরিয়তপুর')}`,
    )
    expect(shariatpur.body.items[0]?.slug).toBe('shariatpur-agricultural-university')
    // The Bangla name returned is exactly the one published in the UGC source row.
    const manifestBn = manifest.universities.find(
      (entry) => entry.slug === 'shariatpur-agricultural-university',
    )?.nameBn
    expect(shariatpur.body.items[0]?.nameBn).toBe(manifestBn)
  })

  it('paginates with cursors through all 180 institutions without truncating', async () => {
    const first = await getJson<Page<UniversityOption>>('/api/catalog/universities?limit=50')
    expect(first.status).toBe(200)
    expect(first.body.items).toHaveLength(50)
    expect(first.body.nextCursor).toBeTruthy()

    const seen = new Set(first.body.items.map((item) => item.slug))
    let cursor = first.body.nextCursor
    let pages = 1
    while (cursor) {
      const next = await getJson<Page<UniversityOption>>(
        `/api/catalog/universities?limit=50&cursor=${encodeURIComponent(cursor)}`,
      )
      expect(next.status).toBe(200)
      for (const item of next.body.items) {
        expect(seen.has(item.slug)).toBe(false)
        seen.add(item.slug)
      }
      cursor = next.body.nextCursor
      pages += 1
    }
    expect(pages).toBe(4)
    expect(seen.size).toBe(180)

    // The default page is 20 (not truncated to the nine choices shown in the compact UI).
    const defaults = await getJson<Page<UniversityOption>>('/api/catalog/universities')
    expect(defaults.body.items).toHaveLength(20)
    expect(defaults.body.nextCursor).toBeTruthy()
  })

  it('returns a university detail by slug and 404 for missing records', async () => {
    const detail = await getJson<UniversityDetail>(
      '/api/catalog/universities/north-south-university',
    )
    expect(detail.status).toBe(200)
    expect(detail.body).toMatchObject({
      slug: 'north-south-university',
      name: 'North South University',
      shortName: 'NSU',
      label: 'North South University (NSU)',
      type: 'PRIVATE',
      city: 'Dhaka',
      website: 'https://www.northsouth.edu',
    })
    expect(detail.body.aliases).toContain('North South')

    const missing = await getJson<{ error: { code: string; requestId: string } }>(
      '/api/catalog/universities/not-a-real-university',
    )
    expect(missing.status).toBe(404)
    expect(missing.body.error.code).toBe('NOT_FOUND')
    expect(missing.body.error.requestId).toBeTruthy()

    // Existing profiles/selection never rely on short names: the slug is the stable id.
    const byShortName = await getJson<{ error: { code: string } }>('/api/catalog/universities/NSU')
    expect(byShortName.status).toBe(400)
    expect(byShortName.body.error.code).toBe('VALIDATION_ERROR')
  })

  it('rejects invalid query parameters with the structured 400 envelope', async () => {
    for (const query of ['limit=51', 'limit=0', 'limit=abc', `q=${'x'.repeat(81)}`, 'q=a&q=b']) {
      const { status, body } = await getJson<{ error: { code: string; message: string } }>(
        `/api/catalog/universities?${query}`,
      )
      expect(status, query).toBe(400)
      expect(body.error.code, query).toBe('VALIDATION_ERROR')
    }
    const badCursor = await getJson<{ error: { code: string } }>(
      '/api/catalog/universities?cursor=not-a-cursor',
    )
    expect(badCursor.status).toBe(409)
    expect(badCursor.body.error.code).toBe('CONFLICT')
  })
})

// ---------------------------------------------------------------------------
// P03.04 - majors / subjects catalog and validated custom majors
// ---------------------------------------------------------------------------

describe('GET /api/catalog/majors and custom majors (P03.04)', () => {
  it('covers every required field of study', async () => {
    const required: Array<[string, string]> = [
      ['CSE', 'cse'],
      ['EEE', 'eee'],
      ['CS', 'cs'],
      ['SWE', 'swe'],
      ['CE', 'ce'],
      ['ME', 'me'],
      ['architecture', 'arch'],
      ['textiles', 'te'],
      ['BBA', 'bba'],
      ['economics', 'economics'],
      ['English', 'english'],
      ['law', 'law'],
      ['pharmacy', 'pharmacy'],
      ['mathematics', 'math'],
      ['physics', 'physics'],
      ['chemistry', 'chemistry'],
      ['biotechnology', 'biotechnology'],
      ['microbiology', 'microbiology'],
      ['medicine', 'medicine'],
      ['accounting', 'accounting'],
      ['finance', 'finance'],
      ['marketing', 'marketing'],
      ['management', 'management'],
      ['international relations', 'ir'],
      ['psychology', 'psychology'],
      ['sociology', 'sociology'],
      ['media and communication', 'media-communication'],
      ['data science', 'ds'],
      ['artificial intelligence', 'ai'],
      ['cybersecurity', 'cybersecurity'],
    ]
    for (const [query, slug] of required) {
      const { status, body } = await getJson<Page<MajorOption>>(
        `/api/catalog/majors?q=${encodeURIComponent(query)}&limit=10`,
      )
      expect(status, query).toBe(200)
      expect(body.items[0]?.slug, query).toBe(slug)
      expect(body.items[0]?.label, query).toBe(
        body.items[0]?.name + ` (${body.items[0]?.shortName})`,
      )
    }
  })

  it('treats CSE / cse / "Computer Science and Engineering" as the same search', async () => {
    const a = await getJson<Page<MajorOption>>('/api/catalog/majors?q=CSE')
    const b = await getJson<Page<MajorOption>>('/api/catalog/majors?q=cse')
    const c = await getJson<Page<MajorOption>>(
      `/api/catalog/majors?q=${encodeURIComponent('Computer Science and Engineering')}`,
    )
    expect(a.body.items[0]?.slug).toBe('cse')
    expect(b.body.items).toEqual(a.body.items)
    expect(c.body.items[0]?.slug).toBe('cse')
  })

  it('searches Bangla subject aliases and returns no invented matches', async () => {
    const bangla = await getJson<Page<MajorOption>>(
      `/api/catalog/majors?q=${encodeURIComponent('বাংলা')}`,
    )
    expect(bangla.body.items[0]?.slug).toBe('bangla')

    const missing = await getJson<Page<MajorOption>>(
      `/api/catalog/majors?q=${encodeURIComponent('Underwater Basket Weaving')}`,
    )
    expect(missing.status).toBe(200)
    expect(missing.body.items).toEqual([])
    expect(missing.body.nextCursor).toBeNull()
  })

  it('exposes the full subject catalog across pages (no permanent truncation)', async () => {
    const first = await getJson<Page<MajorOption>>('/api/catalog/majors?limit=50')
    expect(first.body.items).toHaveLength(50)
    const second = await getJson<Page<MajorOption>>(
      `/api/catalog/majors?limit=50&cursor=${encodeURIComponent(first.body.nextCursor ?? '')}`,
    )
    expect(second.body.items.length).toBe(37)
    expect(second.body.nextCursor).toBeNull()
    const categories = new Set(
      [...first.body.items, ...second.body.items].map((item) => item.category),
    )
    expect(categories).toEqual(
      new Set([
        'Engineering & Technology',
        'Data & Computing',
        'Business & Economics',
        'Arts, Humanities & Social Sciences',
        'Science & Mathematics',
        'Health & Life Sciences',
        'Agriculture & Environment',
        'Education & Law',
        'Design & Creative Arts',
      ]),
    )
  })

  it('validates custom majors per university and never alters the shared subject catalog', async () => {
    const first = await catalogRepository.createCustomMajor(prisma, 'north-south-university', {
      name: '  Robotics   and Automation ',
    })
    expect(first).toMatchObject({
      slug: 'robotics-and-automation',
      name: 'Robotics and Automation',
      isCustom: true,
    })
    const again = await catalogRepository.createCustomMajor(prisma, 'north-south-university', {
      name: 'ROBOTICS AND AUTOMATION',
    })
    expect(again.id).toBe(first.id)

    const other = await catalogRepository.createCustomMajor(prisma, 'brac-university', {
      name: 'Robotics and Automation',
    })
    expect(other.id).not.toBe(first.id)
    expect(other.universityId).not.toBe(first.universityId)

    // Bangla custom major keeps its Unicode slug.
    const bn = await catalogRepository.createCustomMajor(prisma, 'university-of-dhaka', {
      name: 'বাংলা ভাষা ও সাহিত্য',
    })
    expect(bn.name).toBe('বাংলা ভাষা ও সাহিত্য')
    expect(bn.slug).toContain('বাংলা')

    await expect(
      catalogRepository.createCustomMajor(prisma, 'north-south-university', {
        name: '<script>alert(1)</script>',
      }),
    ).rejects.toMatchObject({ kind: 'CHECK_VIOLATION' })
    await expect(
      catalogRepository.createCustomMajor(prisma, 'north-south-university', { name: 'A' }),
    ).rejects.toMatchObject({ kind: 'CHECK_VIOLATION' })
    await expect(
      catalogRepository.createCustomMajor(prisma, 'no-such-university', { name: 'Astrobiology' }),
    ).rejects.toMatchObject({ kind: 'NOT_FOUND' })

    const departments = await catalogRepository.listDepartmentsForUniversity(
      prisma,
      'north-south-university',
    )
    expect(departments).toEqual([
      { slug: 'robotics-and-automation', name: 'Robotics and Automation', isCustom: true },
    ])
    // No institution-specific offerings were invented in the shared catalog.
    expect(await prisma.subject.count()).toBe(87)
    expect(await prisma.department.count()).toBe(3)
  })
})

// ---------------------------------------------------------------------------
// P03.05 - interests and hobbies
// ---------------------------------------------------------------------------

describe('GET /api/catalog/interests and /api/catalog/hobbies (P03.05, P03.06)', () => {
  it('returns all 37 interests across pages, including every required category', async () => {
    const page = await getJson<Page<InterestOption>>('/api/catalog/interests?limit=50')
    expect(page.status).toBe(200)
    expect(page.body.items).toHaveLength(37)
    expect(page.body.nextCursor).toBeNull()
    const slugs = new Set(page.body.items.map((item) => item.slug))
    for (const slug of [
      'academic-discussions',
      'science',
      'mathematics',
      'literature',
      'books',
      'gaming',
      'esports',
      'music',
      'k-pop',
      'movies',
      'anime',
      'manga',
      'entertainment',
      'technology',
      'programming',
      'ai',
      'photography',
      'fashion',
      'sports',
      'football',
      'cricket',
      'fitness',
      'travel',
      'food',
      'art',
      'design',
      'entrepreneurship',
      'business',
      'finance',
      'history',
      'philosophy',
      'psychology',
      'space',
      'cars',
      'motorcycles',
      'memes',
      'content-creation',
    ]) {
      expect(slugs.has(slug), slug).toBe(true)
    }
    // The twelve illustrated labels from the reference screens come first, in order.
    expect(page.body.items.slice(0, 12).map((item) => item.label)).toEqual([
      'Gaming',
      'Music',
      'Anime',
      'Photography',
      'Movies',
      'Technology',
      'Football',
      'Books',
      'Cricket',
      'Art',
      'AI',
      'Travel',
    ])
    // Expanding past the first page works: default limit 20 with a cursor.
    const defaults = await getJson<Page<InterestOption>>('/api/catalog/interests')
    expect(defaults.body.items).toHaveLength(20)
    expect(defaults.body.nextCursor).toBeTruthy()
    const rest = await getJson<Page<InterestOption>>(
      `/api/catalog/interests?cursor=${encodeURIComponent(defaults.body.nextCursor ?? '')}`,
    )
    expect(rest.body.items).toHaveLength(17)
    expect(rest.body.nextCursor).toBeNull()
  })

  it('filters interests by category and searches aliases with tag normalisation', async () => {
    const sports = await getJson<Page<InterestOption>>('/api/catalog/interests?category=sports')
    expect(sports.body.items.map((item) => item.slug).sort()).toEqual([
      'cricket',
      'fitness',
      'football',
      'sports',
    ])
    const alias = await getJson<Page<InterestOption>>('/api/catalog/interests?q=kpop')
    expect(alias.body.items[0]?.slug).toBe('k-pop')
    const tagged = await getJson<Page<InterestOption>>(
      `/api/catalog/interests?q=${encodeURIComponent('#Gaming')}`,
    )
    expect(tagged.body.items[0]?.slug).toBe('gaming')
  })

  it('offers all fourteen suggested hobbies and treats tags case-equivalently', async () => {
    const { status, body } = await getJson<Page<HobbyOption>>('/api/catalog/hobbies?limit=50')
    expect(status).toBe(200)
    expect(body.nextCursor).toBeNull()
    expect(body.items.map((item) => item.label).sort()).toEqual([
      '#Chess',
      '#Coding',
      '#Cooking',
      '#Cycling',
      '#Drawing',
      '#Football',
      '#Gaming',
      '#Gardening',
      '#Photography',
      '#Reading',
      '#Singing',
      '#Travelling',
      '#WatchingAnime',
      '#Writing',
    ])
    expect(body.items.every((item) => item.isSuggested)).toBe(true)
    for (const item of body.items) {
      // Display label keeps the reference casing (#WatchingAnime); the tag is the normalised form.
      expect(item.label.startsWith('#')).toBe(true)
      expect(item.tag).toBe(item.label.toLowerCase())
      expect(item.slug).toBe(item.tag.slice(1))
    }

    const variants = ['#Gardening', 'gardening', 'GARDENING', '  #Gardening  ']
    for (const variant of variants) {
      const found = await getJson<Page<HobbyOption>>(
        `/api/catalog/hobbies?q=${encodeURIComponent(variant)}`,
      )
      expect(found.status, variant).toBe(200)
      expect(found.body.items, variant).toHaveLength(1)
      expect(found.body.items[0]?.label, variant).toBe('#Gardening')
      expect(found.body.items[0]?.tag, variant).toBe('#gardening')
    }

    const anime = await getJson<Page<HobbyOption>>('/api/catalog/hobbies?q=anime')
    expect(anime.body.items[0]?.label).toBe('#WatchingAnime')
    expect(anime.body.items[0]?.tag).toBe('#watchinganime')

    const none = await getJson<Page<HobbyOption>>('/api/catalog/hobbies?q=zzzznothobby')
    expect(none.body.items).toEqual([])
  })

  it('offers a free-text hobby suggestion API bounded like the other catalogs', async () => {
    const limited = await getJson<Page<HobbyOption>>('/api/catalog/hobbies?limit=5')
    expect(limited.body.items).toHaveLength(5)
    expect(limited.body.nextCursor).toBeTruthy()
    const second = await getJson<Page<HobbyOption>>(
      `/api/catalog/hobbies?limit=5&cursor=${encodeURIComponent(limited.body.nextCursor ?? '')}`,
    )
    expect(second.body.items).toHaveLength(5)
    const bad = await getJson<{ error: { code: string } }>('/api/catalog/hobbies?limit=500')
    expect(bad.status).toBe(400)
  })
})

// ---------------------------------------------------------------------------
// P03.03 - missing-university requests are stored PENDING and never auto-verified
// ---------------------------------------------------------------------------

describe('POST /api/catalog/university-requests (P03.03)', () => {
  it('stores a missing-university request as PENDING without creating a university', async () => {
    const before = await prisma.university.count()
    const created = await postJson<UniversityRequestReceipt>('/api/catalog/university-requests', {
      name: '  Imaginary Institute of Technology  ',
      city: 'Sylhet',
      website: 'imaginary.edu.bd',
      note: 'Not listed in the UGC directory yet.',
    })
    expect(created.status).toBe(201)
    expect(created.body).toMatchObject({
      name: 'Imaginary Institute of Technology',
      status: 'PENDING',
    })
    expect(created.body.publicRef).toMatch(/^[0-9a-f-]{36}$/)
    expect(new Date(created.body.createdAt).toString()).not.toBe('Invalid Date')

    const row = await prisma.universityRequest.findUnique({
      where: { publicRef: created.body.publicRef },
    })
    expect(row).toMatchObject({
      name: 'Imaginary Institute of Technology',
      city: 'Sylhet',
      website: 'imaginary.edu.bd',
      status: 'PENDING',
      reviewedAt: null,
    })
    // The request never touches the searchable catalog.
    expect(await prisma.university.count()).toBe(before)
    const search = await getJson<Page<UniversityOption>>('/api/catalog/universities?q=Imaginary')
    expect(search.body.items).toEqual([])
  })

  it('rejects invalid requests with 400 and never persists them', async () => {
    const before = await prisma.universityRequest.count()
    const invalid: unknown[] = [
      {},
      { name: 'X' },
      { name: 'Valid Name', website: 'javascript:alert(1)' },
      { name: 'Valid Name', extra: 'not allowed' },
      { name: 'a'.repeat(161) },
      { name: 'Valid Name', note: 'n'.repeat(501) },
    ]
    for (const payload of invalid) {
      const response = await postJson<{ error: { code: string } }>(
        '/api/catalog/university-requests',
        payload,
      )
      expect(response.status, JSON.stringify(payload)).toBe(400)
      expect(response.body.error.code).toBe('VALIDATION_ERROR')
    }
    const malformed = await fetch(`${baseUrl}/api/catalog/university-requests`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"name": ',
    })
    expect(malformed.status).toBe(400)
    expect(await prisma.universityRequest.count()).toBe(before)
  })

  it('exposes no endpoint that approves a request (review is a later owner-only phase)', async () => {
    const response = await fetch(`${baseUrl}/api/catalog/university-requests/anything/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(response.status).toBe(404)
    const body = (await response.json()) as { error: { code: string } }
    expect(body.error.code).toBe('NOT_FOUND')
  })
})

// ---------------------------------------------------------------------------
// Cross-cutting: validation and error envelopes on the catalog router
// ---------------------------------------------------------------------------

describe('catalog router error handling', () => {
  it('answers 404 for unknown catalog routes and 400 for an over-long query', async () => {
    const unknown = await getJson<{ error: { code: string; requestId: string } }>(
      '/api/catalog/does-not-exist',
    )
    expect(unknown.status).toBe(404)
    expect(unknown.body.error.code).toBe('NOT_FOUND')
    expect(unknown.body.error.requestId).toBeTruthy()

    const tooLong = await getJson<{ error: { code: string } }>(
      `/api/catalog/majors?q=${'x'.repeat(81)}`,
    )
    expect(tooLong.status).toBe(400)
    expect(tooLong.body.error.code).toBe('VALIDATION_ERROR')
  })

  it('keeps search results within the requested limit for every catalog', async () => {
    const paths = [
      '/api/catalog/universities?limit=3',
      '/api/catalog/majors?limit=3',
      '/api/catalog/interests?limit=3',
      '/api/catalog/hobbies?limit=3',
    ]
    for (const path of paths) {
      const { status, body } = await getJson<Page<unknown>>(path)
      expect(status, path).toBe(200)
      expect(body.items.length, path).toBe(3)
      expect(body.nextCursor, path).toBeTruthy()
    }
  })
})
