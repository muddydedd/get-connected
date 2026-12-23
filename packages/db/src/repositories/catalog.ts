import {
  CATALOG_PAGE_DEFAULT_LIMIT,
  buildCatalogSearchText,
  buildPage,
  createUniversityRequestSchema,
  customMajorInputSchema,
  decodeCursor,
  encodeCursor,
  formatHobbyTag,
  normalizeCatalogTerm,
  toCatalogSlug,
  universityOptionSchema,
  universityDetailSchema,
  majorOptionSchema,
  interestOptionSchema,
  hobbyOptionSchema,
  type CatalogSearchQuery,
  type HobbyOption,
  type InterestOption,
  type InterestQuery,
  type MajorOption,
  type Page,
  type UniversityDetail,
  type UniversityOption,
  type UniversityRequestReceipt,
} from '@getconnected/contracts'
import { DbError, rethrowDatabaseError } from '../errors.js'
import type { Db } from './accounts.js'

/**
 * Read-only catalog queries and the two catalog write flows owned by Phase 03:
 * missing-university requests (stored PENDING, never auto-verified) and
 * validated custom majors (scoped to one university).
 *
 * Search uses the shared normalisation in @getconnected/contracts. Each row's
 * `search_text` is space padded and normalised, so a query term `north` is
 * matched with `contains " north"` (word-prefix). Exact name / short name /
 * alias matches rank first, then word-prefix matches. Cursor pagination keys on
 * (rank, sortOrder, id) so pages are stable for a given query.
 */

interface RankedRow {
  id: string
  sortOrder: number
  rank: number
}

function compareRanked(a: RankedRow, b: RankedRow): number {
  if (a.rank !== b.rank) return a.rank - b.rank
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function cursorForRanked(row: RankedRow): string | null {
  return encodeCursor([row.rank, row.sortOrder, row.id], 'asc')
}

function readRankedCursor(cursor: string | undefined): RankedRow | null {
  if (!cursor) return null
  const decoded = decodeCursor(cursor)
  if (!decoded || decoded.direction !== 'asc' || decoded.key.length !== 3) {
    throw new DbError('CONFLICT', 'Invalid pagination cursor')
  }
  const [rank, sortOrder, id] = decoded.key as [string, string, string]
  const rankNumber = Number(rank)
  const orderNumber = Number(sortOrder)
  if (!Number.isInteger(rankNumber) || !Number.isInteger(orderNumber) || id.length === 0) {
    throw new DbError('CONFLICT', 'Invalid pagination cursor')
  }
  return { rank: rankNumber, sortOrder: orderNumber, id }
}

function termOf(query: CatalogSearchQuery): string | undefined {
  if (!query.q) return undefined
  const term = normalizeCatalogTerm(query.q)
  return term.length > 0 ? term : undefined
}

function limitOf(query: CatalogSearchQuery): number {
  return query.limit ?? CATALOG_PAGE_DEFAULT_LIMIT
}

/** Where-clause fragment for the space-padded word-prefix search. */
function searchWhere(term: string | undefined): { searchText?: { contains: string } } {
  return term ? { searchText: { contains: ` ${term}` } } : {}
}

function exactMatch(values: Array<string | null | undefined>, term: string): boolean {
  return values.some((value) => value != null && normalizeCatalogTerm(value) === term)
}

function prefixMatch(values: Array<string | null | undefined>, term: string): boolean {
  return values.some((value) => value != null && normalizeCatalogTerm(value).startsWith(term))
}

/** Rank a catalog row for a term: 0 exact, 1 word prefix, 2 contains only. */
function rankFor(values: Array<string | null | undefined>, term: string | undefined): number {
  if (!term) return 0
  if (exactMatch(values, term)) return 0
  if (prefixMatch(values, term)) return 1
  return 2
}

/** Paginate pre-ranked rows in memory (catalogs are small and bounded). */
function pageRanked<T extends RankedRow>(
  rows: T[],
  limit: number,
  cursor: RankedRow | null,
): Page<T> {
  const sorted = [...rows].sort(compareRanked)
  const afterCursor = cursor ? sorted.filter((row) => compareRanked(row, cursor) > 0) : sorted
  return buildPage(afterCursor, limit, (row) => cursorForRanked(row))
}

export async function searchUniversities(
  db: Db,
  query: CatalogSearchQuery,
): Promise<Page<UniversityOption>> {
  const term = termOf(query)
  const rows = await db.university.findMany({
    where: { isActive: true, ...searchWhere(term) },
    select: {
      id: true,
      slug: true,
      name: true,
      nameBn: true,
      shortName: true,
      aliases: true,
      type: true,
      city: true,
      sortOrder: true,
    },
  })
  const ranked = rows.map((row) => ({
    ...row,
    rank: rankFor([row.name, row.shortName, row.nameBn, ...row.aliases], term),
  }))
  const page = pageRanked(ranked, limitOf(query), readRankedCursor(query.cursor))
  return {
    items: page.items.map((row) =>
      universityOptionSchema.parse({
        slug: row.slug,
        name: row.name,
        shortName: row.shortName,
        nameBn: row.nameBn,
        label: `${row.name} (${row.shortName})`,
        type: row.type,
        city: row.city,
      }),
    ),
    nextCursor: page.nextCursor,
  }
}

export async function getUniversityBySlug(db: Db, slug: string): Promise<UniversityDetail | null> {
  const row = await db.university.findFirst({
    where: { slug, isActive: true },
    select: {
      slug: true,
      name: true,
      nameBn: true,
      shortName: true,
      aliases: true,
      type: true,
      city: true,
      website: true,
    },
  })
  if (!row) return null
  return universityDetailSchema.parse({
    slug: row.slug,
    name: row.name,
    shortName: row.shortName,
    nameBn: row.nameBn,
    label: `${row.name} (${row.shortName})`,
    type: row.type,
    city: row.city,
    aliases: row.aliases,
    website: row.website,
  })
}

export async function searchMajors(db: Db, query: CatalogSearchQuery): Promise<Page<MajorOption>> {
  const term = termOf(query)
  const rows = await db.subject.findMany({
    where: { isActive: true, ...searchWhere(term) },
    select: {
      id: true,
      slug: true,
      name: true,
      shortName: true,
      category: true,
      aliases: true,
      sortOrder: true,
    },
  })
  const ranked = rows.map((row) => ({
    ...row,
    rank: rankFor([row.name, row.shortName, ...row.aliases], term),
  }))
  const page = pageRanked(ranked, limitOf(query), readRankedCursor(query.cursor))
  return {
    items: page.items.map((row) =>
      majorOptionSchema.parse({
        slug: row.slug,
        name: row.name,
        shortName: row.shortName,
        category: row.category,
        label: `${row.name} (${row.shortName})`,
      }),
    ),
    nextCursor: page.nextCursor,
  }
}

export async function searchInterests(db: Db, query: InterestQuery): Promise<Page<InterestOption>> {
  const term = termOf(query)
  const category = query.category?.trim()
  const rows = await db.interest.findMany({
    where: {
      isActive: true,
      ...(category ? { category: { equals: category, mode: 'insensitive' } } : {}),
      ...searchWhere(term),
    },
    select: { id: true, slug: true, label: true, category: true, sortOrder: true },
  })
  const ranked = rows.map((row) => ({
    ...row,
    rank: 0,
    category: row.category ?? 'Other',
  }))
  const page = pageRanked(ranked, limitOf(query), readRankedCursor(query.cursor))
  return {
    items: page.items.map((row) =>
      interestOptionSchema.parse({ slug: row.slug, label: row.label, category: row.category }),
    ),
    nextCursor: page.nextCursor,
  }
}

interface HobbyCursor {
  suggestedRank: number
  label: string
  id: string
}
interface HobbySortRow {
  id: string
  label: string
  isSuggested: boolean
}
function hobbyCursorFor(row: HobbySortRow): string | null {
  return encodeCursor([row.isSuggested ? 0 : 1, row.label, row.id], 'asc')
}
function readHobbyCursor(cursor: string | undefined): HobbyCursor | null {
  if (!cursor) return null
  const decoded = decodeCursor(cursor)
  if (!decoded || decoded.direction !== 'asc' || decoded.key.length !== 3) {
    throw new DbError('CONFLICT', 'Invalid pagination cursor')
  }
  const [suggestedRank, label, id] = decoded.key as [string, string, string]
  const rankNumber = Number(suggestedRank)
  if (!label || !id || (rankNumber !== 0 && rankNumber !== 1)) {
    throw new DbError('CONFLICT', 'Invalid pagination cursor')
  }
  return { suggestedRank: rankNumber, label, id }
}
function hobbyCursorShape(row: HobbySortRow): HobbyCursor {
  return { suggestedRank: row.isSuggested ? 0 : 1, label: row.label, id: row.id }
}
function compareHobby(a: HobbySortRow, b: HobbyCursor): number {
  const rankA = a.isSuggested ? 0 : 1
  if (rankA !== b.suggestedRank) return rankA - b.suggestedRank
  if (a.label !== b.label) return a.label < b.label ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * Hobby suggestions. With no query, only seeded suggestions are returned;
 * with a query (e.g. "#Gardening", "gardening", "anime") every matching hobby
 * is returned, suggestions first. Results are bounded and cursored by (label, id).
 */
export async function searchHobbies(db: Db, query: CatalogSearchQuery): Promise<Page<HobbyOption>> {
  const term = termOf(query)
  const rows = await db.hobby.findMany({
    where: term ? { label: { contains: term, mode: 'insensitive' } } : { isSuggested: true },
    select: { id: true, slug: true, label: true, isSuggested: true },
  })
  const sorted = [...rows].sort((a, b) => compareHobby(a, hobbyCursorShape(b)))
  const cursor = readHobbyCursor(query.cursor)
  const after = cursor ? sorted.filter((row) => compareHobby(row, cursor) > 0) : sorted
  const page = buildPage(after, limitOf(query), (row) => hobbyCursorFor(row))
  return {
    items: page.items.map((row) =>
      hobbyOptionSchema.parse({
        slug: row.slug,
        label: row.label,
        tag: formatHobbyTag(row.label),
        isSuggested: row.isSuggested,
      }),
    ),
    nextCursor: page.nextCursor,
  }
}

/**
 * Store a missing-university request. Always PENDING; nothing is verified or
 * created in the universities table here.
 */
export async function createUniversityRequest(
  db: Db,
  input: unknown,
): Promise<UniversityRequestReceipt> {
  const parsed = createUniversityRequestSchema.safeParse(input)
  if (!parsed.success) {
    throw new DbError('CHECK_VIOLATION', 'University request is not valid')
  }
  try {
    const row = await db.universityRequest.create({
      data: {
        name: parsed.data.name,
        city: parsed.data.city ?? null,
        website: parsed.data.website ?? null,
        note: parsed.data.note ?? null,
        status: 'PENDING',
      },
      select: { publicRef: true, name: true, status: true, createdAt: true },
    })
    return {
      publicRef: row.publicRef,
      name: row.name,
      status: 'PENDING',
      createdAt: row.createdAt.toISOString(),
    }
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export interface CustomMajor {
  id: string
  universityId: string
  slug: string
  name: string
  isCustom: boolean
}

/**
 * Validate and resolve a custom major for one university. Idempotent on
 * (universityId, normalised slug): typing "CSE" twice returns the same row.
 * Custom majors never change the shared subjects catalog.
 */
export async function createCustomMajor(
  db: Db,
  universitySlug: string,
  input: unknown,
): Promise<CustomMajor> {
  const parsed = customMajorInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new DbError('CHECK_VIOLATION', 'Major name is not valid')
  }
  const name = parsed.data.name.replace(/\s+/g, ' ').trim()
  const slug = toCatalogSlug(name, 96)
  if (!slug) throw new DbError('CHECK_VIOLATION', 'Major name is not valid')

  const university = await db.university.findFirst({
    where: { slug: universitySlug, isActive: true },
    select: { id: true },
  })
  if (!university) throw new DbError('NOT_FOUND', 'University not found')

  try {
    const row = await db.department.upsert({
      where: { universityId_slug: { universityId: university.id, slug } },
      create: { universityId: university.id, slug, name, isCustom: true },
      update: {},
      select: { id: true, universityId: true, slug: true, name: true, isCustom: true },
    })
    return row
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/**
 * Majors attached to one university (catalog-backed rows created in the future
 * plus custom majors). Empty for most universities until verified offerings
 * are imported; this is intentional - no institution-specific offerings are
 * invented.
 */
export async function listDepartmentsForUniversity(
  db: Db,
  universitySlug: string,
): Promise<Array<{ slug: string; name: string; isCustom: boolean }>> {
  const rows = await db.department.findMany({
    where: { university: { slug: universitySlug, isActive: true } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { slug: true, name: true, isCustom: true },
  })
  return rows
}

/** Re-exported for callers that need to normalise a free-text hobby tag. */
export function normalizeHobbyTag(value: string): string {
  return normalizeCatalogTerm(value)
}

/** Re-exported so tests can assert search_text round trips with the same builder. */
export { buildCatalogSearchText }
