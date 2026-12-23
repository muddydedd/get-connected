import { z } from 'zod'

/**
 * Cursor pagination convention (docs/CONTRACTS.md §2).
 *   request:  ?cursor=<opaque>&limit=<1..100, default 20>
 *   response: { items: [...], nextCursor: string | null }
 * The cursor is an opaque base64url JSON token; its content is not secret and
 * not trusted — callers must re-validate the decoded key parts.
 */

export const DEFAULT_PAGE_LIMIT = 20
export const MAX_PAGE_LIMIT = 100

export const paginationQuerySchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
})

export type PaginationQuery = z.infer<typeof paginationQuerySchema>

export interface CursorKey {
  /** Sort-key values, most significant first (e.g. [createdAtIso, id]). */
  readonly key: string[]
  readonly direction: 'asc' | 'desc'
}

const cursorPayloadSchema = z
  .object({
    v: z.literal(1),
    k: z.array(z.string().min(1).max(128)).min(1).max(4),
    d: z.enum(['asc', 'desc']),
  })
  .strict()

/** Encode a keyset cursor. Returns null when the key contains an empty part. */
export function encodeCursor(
  key: Array<string | number>,
  direction: 'asc' | 'desc' = 'desc',
): string | null {
  const parts = key.map((part) => String(part))
  if (
    parts.length === 0 ||
    parts.length > 4 ||
    parts.some((part) => part.length === 0 || part.length > 128)
  ) {
    return null
  }
  return Buffer.from(JSON.stringify({ v: 1, k: parts, d: direction }), 'utf8').toString('base64url')
}

/** Decode a cursor. Malformed or foreign tokens return null (caller answers 400 VALIDATION_ERROR). */
export function decodeCursor(cursor: string): CursorKey | null {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8')
    // Reject non-canonical base64url (whitespace, padding tricks, truncated input).
    if (Buffer.from(raw, 'utf8').toString('base64url') !== cursor) return null
    const parsed = cursorPayloadSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) return null
    return { key: parsed.data.k, direction: parsed.data.d }
  } catch {
    return null
  }
}

export const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  })

export interface Page<T> {
  items: T[]
  nextCursor: string | null
}

/**
 * Turn a `limit + 1` row fetch into a page. Pass rows ordered by the same key
 * the cursor encodes. `cursorOf` returns the cursor for the last returned row.
 */
export function buildPage<T>(
  rows: T[],
  limit: number,
  cursorOf: (row: T) => string | null,
): Page<T> {
  const hasMore = rows.length > limit
  const items = hasMore ? rows.slice(0, limit) : rows
  const last = items[items.length - 1]
  const nextCursor = hasMore && last !== undefined ? cursorOf(last) : null
  return { items, nextCursor }
}
