import { ApiError, ERROR_CODES } from '@getconnected/contracts'
import { classifyDatabaseError, type DbErrorKind } from '@getconnected/db'

/**
 * Map repository/database integrity failures to the public API error contract
 * (docs/CONTRACTS.md §2). Unrecognised errors return null so the central error
 * handler treats them as INTERNAL_ERROR without leaking details.
 */
const KIND_TO_API: Record<
  DbErrorKind,
  { status: number; code: (typeof ERROR_CODES)[keyof typeof ERROR_CODES] }
> = {
  UNIQUE_VIOLATION: { status: 409, code: ERROR_CODES.CONFLICT },
  FOREIGN_KEY_VIOLATION: { status: 409, code: ERROR_CODES.CONFLICT },
  CONFLICT: { status: 409, code: ERROR_CODES.CONFLICT },
  CHECK_VIOLATION: { status: 400, code: ERROR_CODES.VALIDATION_ERROR },
  NOT_NULL_VIOLATION: { status: 400, code: ERROR_CODES.VALIDATION_ERROR },
  NOT_FOUND: { status: 404, code: ERROR_CODES.NOT_FOUND },
}

export function toApiError(error: unknown): ApiError | null {
  const dbError = classifyDatabaseError(error)
  if (!dbError) return null
  const mapped = KIND_TO_API[dbError.kind]
  // DbError messages are authored by our repositories and safe to show; the
  // constraint name is never included in the client-visible message.
  return new ApiError(mapped.status, mapped.code, dbError.message)
}
