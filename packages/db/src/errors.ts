/**
 * Database error classification (P02.05).
 *
 * Repositories throw `DbError` with a stable `kind`; the API maps kinds to its
 * public error codes (see apps/api/src/db-errors.ts). Raw driver messages are
 * never passed to callers — only the kind and, where useful, a constraint name.
 */

export type DbErrorKind =
  | 'UNIQUE_VIOLATION'
  | 'FOREIGN_KEY_VIOLATION'
  | 'CHECK_VIOLATION'
  | 'NOT_NULL_VIOLATION'
  | 'NOT_FOUND'
  | 'CONFLICT'

export class DbError extends Error {
  readonly kind: DbErrorKind
  /** Constraint or index name when PostgreSQL/Prisma reported one. */
  readonly constraint?: string

  constructor(kind: DbErrorKind, message: string, constraint?: string) {
    super(message)
    this.name = 'DbError'
    this.kind = kind
    this.constraint = constraint
  }
}

interface PrismaLikeError {
  code?: unknown
  meta?: Record<string, unknown> | undefined
  message?: unknown
}

function sqlStateToKind(sqlState: string): DbErrorKind | null {
  switch (sqlState) {
    case '23505':
      return 'UNIQUE_VIOLATION'
    case '23503':
      return 'FOREIGN_KEY_VIOLATION'
    case '23514':
      return 'CHECK_VIOLATION'
    case '23502':
      return 'NOT_NULL_VIOLATION'
    default:
      return null
  }
}

function uniqueConstraint(meta: Record<string, unknown> | undefined): string | undefined {
  const target = meta?.['target']
  if (Array.isArray(target)) return target.map(String).join(',')
  if (typeof target === 'string') return target
  const constraint = meta?.['constraint']
  if (typeof constraint === 'string') return constraint
  const fieldName = meta?.['field_name']
  if (typeof fieldName === 'string') return fieldName
  // Prisma 7 driver adapters report P2002 only through
  // `meta.driverAdapterError.cause` (for example
  // "Unique constraint failed on the constraint: `users_tag_key`").
  const cause = driverCause(meta)
  if (cause) {
    for (const key of ['constraint', 'index', 'fieldName', 'field_name']) {
      const value = cause[key]
      if (typeof value === 'string' && value.length > 0) return value
    }
    const text = firstString(cause['originalMessage'], cause['message'], cause['meta']) ?? ''
    const match = /constraint[:\s]+[`"']([^`"']+)[`"']/i.exec(text)
    if (match?.[1]) return match[1]
  }
  return undefined
}

/**
 * Prisma 7 driver-adapter errors carry the PostgreSQL error under
 * `meta.driverAdapterError.cause` (`originalCode`, `originalMessage`, `code`,
 * `message`) — for raw statements (P2010) as well as for model operations
 * (for example P2039 for check constraints).
 */
function driverCause(
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const adapter = meta?.['driverAdapterError']
  if (!adapter || typeof adapter !== 'object') return undefined
  const cause = (adapter as Record<string, unknown>)['cause']
  return cause && typeof cause === 'object' ? (cause as Record<string, unknown>) : undefined
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) if (typeof value === 'string' && value.length > 0) return value
  return undefined
}

/**
 * Translate a Prisma or pg driver error into a DbError, or return null when the
 * error is not a recognised integrity failure (callers rethrow it untouched).
 */
export function classifyDatabaseError(error: unknown): DbError | null {
  if (error instanceof DbError) return error
  if (!error || typeof error !== 'object') return null
  const candidate = error as PrismaLikeError
  const code = typeof candidate.code === 'string' ? candidate.code : undefined
  const meta = candidate.meta

  if (code === 'P2002') {
    return new DbError(
      'UNIQUE_VIOLATION',
      'A record with these values already exists',
      uniqueConstraint(meta),
    )
  }
  if (code === 'P2003') {
    return new DbError(
      'FOREIGN_KEY_VIOLATION',
      'A referenced record does not exist',
      uniqueConstraint(meta),
    )
  }
  if (code === 'P2025') {
    return new DbError('NOT_FOUND', 'The record was not found')
  }
  if (code === 'P2000' || code === 'P2005' || code === 'P2006') {
    return new DbError('CHECK_VIOLATION', 'A value does not fit its column')
  }

  // PostgreSQL SQLSTATE sources, in order of reliability:
  //  1. the pg driver's own error (`code` is the 5-character SQLSTATE),
  //  2. the Prisma driver-adapter cause (`originalCode` / `code`),
  //  3. `meta.code` on raw-query errors,
  //  4. the human-readable message ("Code: `23514`" / "SQLSTATE 23514").
  const cause = driverCause(meta)
  const message = String(candidate.message ?? '')
  const fromMessage = /Code:\s*`(\d{5})`|SQLSTATE\s+(\d{5})|code:\s*'(\d{5})'/i.exec(message)
  const sqlState = firstString(
    code !== undefined && /^\d{5}$/.test(code) ? code : undefined,
    cause?.['originalCode'],
    cause?.['code'],
    meta?.['code'],
    fromMessage?.[1],
    fromMessage?.[2],
    fromMessage?.[3],
  )
  if (!sqlState || !/^\d{5}$/.test(sqlState)) return null
  const kind = sqlStateToKind(sqlState)
  if (!kind) return null

  const detail =
    firstString(cause?.['originalMessage'], cause?.['message'], meta?.['message']) ?? message
  const constraint =
    /constraint "([^"]+)"/.exec(detail)?.[1] ?? /constraint[:\s]+[`']([^`']+)[`']/.exec(detail)?.[1]
  return new DbError(kind, 'Database constraint rejected the write', constraint)
}

/** Rethrow integrity failures as DbError, leaving everything else untouched. */
export function rethrowDatabaseError(error: unknown): never {
  const classified = classifyDatabaseError(error)
  if (classified) throw classified
  throw error
}

/** True when the error is a unique violation on the given constraint (or any). */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const classified = classifyDatabaseError(error)
  if (!classified || classified.kind !== 'UNIQUE_VIOLATION') return false
  if (constraint === undefined) return true
  return classified.constraint === undefined || classified.constraint.includes(constraint)
}
