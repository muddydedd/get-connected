import { z } from 'zod'

/** Stable machine-readable API error codes. Add new codes here only. */
export const ERROR_CODES = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  /** A guest or anonymous visitor tried an action reserved for accounts (P07.05). */
  SIGNUP_REQUIRED: 'SIGNUP_REQUIRED',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  /** Report evidence named a message that is not a visible message from the reported person in this room (P15.02). */
  EVIDENCE_INVALID: 'EVIDENCE_INVALID',
  /** The temporary room buffer that held the selected evidence is gone; chat again to report with evidence (P15.02). */
  EVIDENCE_EXPIRED: 'EVIDENCE_EXPIRED',
  /** A report or feedback submission replayed an already accepted submission (P15.03). */
  DUPLICATE_SUBMISSION: 'DUPLICATE_SUBMISSION',
  /** An owner review transition is not allowed from the record's current status (P15.03). */
  INVALID_TRANSITION: 'INVALID_TRANSITION',
  /** A high-impact owner action needs a fresh authenticator / recovery code confirmation (P20.02). */
  REAUTH_REQUIRED: 'REAUTH_REQUIRED',
  /**
   * Retired in Phase 22 (P22.01): confirmed deletion now runs for real. Kept
   * defined so stored audit codes and older clients stay readable.
   */
  CLEANUP_NOT_READY: 'CLEANUP_NOT_READY',
  /** The owner account itself is protected from sanctions and deletion (P20.04). */
  OWNER_PROTECTED: 'OWNER_PROTECTED',
  /** Google student-email verification is not configured on this server (fail closed). */
  GOOGLE_NOT_CONFIGURED: 'GOOGLE_NOT_CONFIGURED',
  /** The Google ID token was malformed, expired, forged or not issued for this site. */
  GOOGLE_TOKEN_INVALID: 'GOOGLE_TOKEN_INVALID',
  /** The Google account's email domain does not belong to the selected university. */
  UNIVERSITY_EMAIL_MISMATCH: 'UNIVERSITY_EMAIL_MISMATCH',
  /** A member account already exists for this Google account or university email. */
  ACCOUNT_EXISTS: 'ACCOUNT_EXISTS',
  /** Registration needs a valid, unexpired student-email verification for the same university. */
  VERIFICATION_REQUIRED: 'VERIFICATION_REQUIRED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  BAD_GATEWAY: 'BAD_GATEWAY',
  SERVICE_NOT_READY: 'SERVICE_NOT_READY',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES]

export const apiErrorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
})

export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>

export class ApiError extends Error {
  readonly status: number
  readonly code: ErrorCode
  readonly details?: Record<string, unknown>

  constructor(status: number, code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export const badRequest = (message: string, details?: Record<string, unknown>): ApiError =>
  new ApiError(400, ERROR_CODES.VALIDATION_ERROR, message, details)

export const notFound = (message = 'Resource not found'): ApiError =>
  new ApiError(404, ERROR_CODES.NOT_FOUND, message)

export function errorBody(
  code: ErrorCode,
  message: string,
  requestId: string,
  details?: Record<string, unknown>,
): ApiErrorBody {
  return { error: { code, message, requestId, ...(details ? { details } : {}) } }
}
