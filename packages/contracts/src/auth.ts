import { z } from 'zod'
import { dateOnlySchema } from './dto.js'
import {
  accountTagSchema,
  formatFullHandle,
  fullHandleSchema,
  normalizeLookupKey,
} from './identity.js'
import { LIVE_TTL_SECONDS } from './live-keys.js'
import {
  PASSWORD_MAX_LENGTH,
  isValidCalendarDate,
  passwordSchema,
  recoveryAnswerSchema,
  recoveryCodeSchema,
  registerNicknameSchema,
} from './registration.js'

/**
 * Authentication, recovery and guest contracts (Phase 07: P07.01-P07.05).
 *
 * Shared by the API (cookie names, lifetimes, throttling limits, request and
 * response schemas) and the web client (validation, generic failure copy).
 * Pure: no Node or browser globals, safe to import from both runtimes.
 */

// ---------------------------------------------------------------------------
// Cookies and lifetimes
// ---------------------------------------------------------------------------

/** Opaque rotating member session token (HttpOnly cookie). */
export const SESSION_COOKIE = 'gc_session'
/** Random guest identity id (browser-session cookie, no Max-Age). */
export const GUEST_COOKIE = 'gc_guest'
/** Short-lived, single-use password reset session token (HttpOnly cookie). */
export const RESET_COOKIE = 'gc_reset'

/** Reset cookie is only sent to the auth endpoints that need it. */
export const RESET_COOKIE_PATH = '/api/auth'

/** Standard member session lifetime (12 hours, explicit server-side expiry). */
export const SESSION_STANDARD_SECONDS = 12 * 60 * 60
/** Remember Me session lifetime (30 days, explicit server-side expiry). */
export const SESSION_REMEMBER_SECONDS = 30 * 24 * 60 * 60
/** A session token rotates once it has not been used for this long. */
export const SESSION_ROTATE_AFTER_SECONDS = 15 * 60
/** Bytes of entropy in an opaque session / reset / guest token. */
export const SESSION_TOKEN_BYTES = 32

/** Short-lived reset session exchanged after identity + code-free verification. */
export const RESET_SESSION_SECONDS = 10 * 60
/** Hard cap for one guest session even with continuous activity. */
export const GUEST_SESSION_HARD_CAP_SECONDS = 12 * 60 * 60

// ---------------------------------------------------------------------------
// Throttling limits
// ---------------------------------------------------------------------------

/** Sliding-window length for authentication throttling. */
export const AUTH_WINDOW_SECONDS = LIVE_TTL_SECONDS.authWindow
/** Consecutive failures per account ID before a temporary lockout. */
export const AUTH_MAX_FAILURES = 5
/** Temporary lockout duration after the failure limit is reached. */
export const AUTH_LOCKOUT_SECONDS = AUTH_WINDOW_SECONDS
/** Failed reset-code attempts allowed inside one reset session. */
export const RESET_MAX_CODE_ATTEMPTS = 5
/** Login attempts per client address inside one window. */
export const AUTH_IP_LIMIT = 60
/** Recovery verifications per client address inside one window. */
export const RECOVERY_IP_LIMIT = 30
/** Guest identities created per client address inside one window. */
export const GUEST_CREATE_IP_LIMIT = 30
/** Recovery-code reissues per member inside one window. */
export const RECOVERY_REISSUE_LIMIT = 10
/** Google student-email verification attempts per client address inside one window. */
export const GOOGLE_VERIFY_IP_LIMIT = 30

// ---------------------------------------------------------------------------
// Generic failure copy (indistinguishable on purpose)
// ---------------------------------------------------------------------------

export const GENERIC_LOGIN_FAILURE = 'Account ID or password is incorrect.'
export const GENERIC_RECOVERY_FAILURE =
  'Those details don\u2019t match our records. Check them and try again.'
export const GENERIC_RESET_FAILURE =
  'That code could not be used. Check the code or start again from Forgot password.'
export const AUTH_RATE_LIMIT_MESSAGE = 'Too many attempts. Please wait a few minutes and try again.'

// ---------------------------------------------------------------------------
// Handle normalisation (case-insensitive complete Name#TAG)
// ---------------------------------------------------------------------------

const HANDLE_NICKNAME_PATTERN = /^[\p{L}\p{N}\p{M} _.-]+$/u

export interface NormalizedHandle {
  /** Display spelling of the nickname (trimmed, spacing collapsed). */
  readonly nickname: string
  /** Uppercase four-symbol tag. */
  readonly tag: string
  /** Lookup key (NFKC, trimmed, spaces collapsed, lower-cased). */
  readonly lookup: string
  /** Canonical display handle `Nickname#TAG`. */
  readonly handle: string
}

/**
 * Parse a complete `Name#TAG` handle case-insensitively: the nickname is
 * folded with the same lookup key used at registration and the tag is
 * upper-cased, so `muddy#4y22` finds `Muddy#4Y22`.
 */
export function normalizeHandle(input: string): NormalizedHandle | null {
  const text = input.normalize('NFKC').trim().replace(/\s+/gu, ' ')
  const separator = text.lastIndexOf('#')
  if (separator <= 0) return null
  const nickname = text.slice(0, separator).trim()
  const rawTag = text.slice(separator + 1).trim()
  if (nickname.length < 2 || nickname.length > 20) return null
  if (!HANDLE_NICKNAME_PATTERN.test(nickname)) return null
  if (!/^[A-Za-z0-9]{4}$/.test(rawTag)) return null
  const tag = rawTag.toUpperCase()
  return {
    nickname,
    tag,
    lookup: normalizeLookupKey(nickname),
    handle: formatFullHandle(nickname, tag),
  }
}

// ---------------------------------------------------------------------------
// Session projections
// ---------------------------------------------------------------------------

export const sessionUserRoleSchema = z.enum(['member', 'owner'])
export type SessionUserRole = z.infer<typeof sessionUserRoleSchema>

/** Public projection of the signed-in member. Never contains hashes or DOB. */
export const sessionUserSchema = z
  .object({
    publicRef: z.string().uuid(),
    nickname: z.string().min(2).max(20),
    tag: accountTagSchema,
    handle: fullHandleSchema,
    avatarKey: z.string().min(1).max(32),
    role: sessionUserRoleSchema,
  })
  .strict()
export type SessionUser = z.infer<typeof sessionUserSchema>

export const guestPublicSchema = z
  .object({
    nickname: z.string().min(2).max(20),
    expiresAt: z.string(),
  })
  .strict()
export type GuestPublic = z.infer<typeof guestPublicSchema>

/** Current visitor state returned by GET /api/auth/session. */
export const sessionStateSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('anonymous') }).strict(),
  z.object({ role: z.literal('guest'), guest: guestPublicSchema }).strict(),
  z.object({ role: z.literal('member'), user: sessionUserSchema }).strict(),
])
export type SessionState = z.infer<typeof sessionStateSchema>

// ---------------------------------------------------------------------------
// POST /api/auth/login
// ---------------------------------------------------------------------------

export const loginRequestSchema = z
  .object({
    handle: z.string().trim().min(3, 'Enter your Account ID').max(48, 'Account ID is too long'),
    password: z
      .string()
      .min(1, 'Enter your password')
      .max(PASSWORD_MAX_LENGTH, 'Password is too long'),
    rememberMe: z.boolean().default(false),
  })
  .strict()
export type LoginRequest = z.infer<typeof loginRequestSchema>
export type LoginRequestInput = z.input<typeof loginRequestSchema>

export const loginResponseSchema = z
  .object({
    user: sessionUserSchema,
    expiresAt: z.string(),
    rememberMe: z.boolean(),
  })
  .strict()
export type LoginResponse = z.infer<typeof loginResponseSchema>

export const logoutResponseSchema = z.object({ ok: z.literal(true) }).strict()
export type LogoutResponse = z.infer<typeof logoutResponseSchema>

// ---------------------------------------------------------------------------
// POST /api/auth/guest and DELETE /api/auth/guest
// ---------------------------------------------------------------------------

/** Guest nickname rules match account nicknames (no '#', no control chars). */
export const guestCreateRequestSchema = z.object({ nickname: registerNicknameSchema }).strict()
export type GuestCreateRequest = z.infer<typeof guestCreateRequestSchema>

export const guestCreateResponseSchema = z.object({ guest: guestPublicSchema }).strict()
export type GuestCreateResponse = z.infer<typeof guestCreateResponseSchema>

// ---------------------------------------------------------------------------
// POST /api/auth/recovery/verify, POST /api/auth/reset-password
// ---------------------------------------------------------------------------

const recoveryUniversitySlug = z
  .string()
  .trim()
  .min(1, 'Choose your university')
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Choose your university')

export const recoveryVerifyRequestSchema = z
  .object({
    handle: z.string().trim().min(3, 'Enter your Account ID').max(48, 'Account ID is too long'),
    dateOfBirth: dateOnlySchema.refine(isValidCalendarDate, 'Enter a valid date of birth'),
    universitySlug: recoveryUniversitySlug,
    recoveryAnswer: recoveryAnswerSchema,
  })
  .strict()
export type RecoveryVerifyRequest = z.infer<typeof recoveryVerifyRequestSchema>
export type RecoveryVerifyRequestInput = z.input<typeof recoveryVerifyRequestSchema>

export const recoveryVerifyResponseSchema = z
  .object({ verified: z.literal(true), expiresAt: z.string() })
  .strict()
export type RecoveryVerifyResponse = z.infer<typeof recoveryVerifyResponseSchema>

export const resetPasswordRequestSchema = z
  .object({
    code: recoveryCodeSchema,
    password: passwordSchema,
  })
  .strict()
export type ResetPasswordRequest = z.infer<typeof resetPasswordRequestSchema>
export type ResetPasswordRequestInput = z.input<typeof resetPasswordRequestSchema>

export const resetPasswordResponseSchema = z.object({ reset: z.literal(true) }).strict()
export type ResetPasswordResponse = z.infer<typeof resetPasswordResponseSchema>

// ---------------------------------------------------------------------------
// POST /api/auth/recovery-codes/regenerate (member, reauthentication)
// ---------------------------------------------------------------------------

export const regenerateRecoveryCodesRequestSchema = z
  .object({
    password: z
      .string()
      .min(1, 'Enter your password')
      .max(PASSWORD_MAX_LENGTH, 'Password is too long'),
  })
  .strict()
export type RegenerateRecoveryCodesRequest = z.infer<typeof regenerateRecoveryCodesRequestSchema>

export const recoveryCodeListSchema = z
  .array(z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/))
  .min(1)
  .max(20)

export const regenerateRecoveryCodesResponseSchema = z
  .object({ recoveryCodes: recoveryCodeListSchema })
  .strict()
export type RegenerateRecoveryCodesResponse = z.infer<typeof regenerateRecoveryCodesResponseSchema>

// ---------------------------------------------------------------------------
// Socket guard acknowledgement
// ---------------------------------------------------------------------------

/**
 * Socket events that anonymous visitors and guests may send (Phase 07; widened
 * in Phase 11 for the transport-level presence events). Everything else is
 * account-only: guests receive SIGNUP_REQUIRED and anonymous visitors
 * UNAUTHORIZED through `guard:denied`.
 */
export const PUBLIC_SOCKET_EVENTS: readonly string[] = [
  'transport:ping',
  'presence:heartbeat',
  'presence:sync',
  // Phase 12: members and one-time guests may both queue; room:join stays account-only.
  'queue:join',
  'queue:cancel',
  'room:snapshot',
  // Phase 13: guests may chat in their room and read their own moderation state.
  'chat:send',
  'moderation:sync',
  // Phase 14: room chat, recovery, typing and the default leave for members and guests
  // (every handler still checks that the caller is a current member of that room).
  'room:send',
  'room:resume',
  'room:leave',
  'typing:start',
  'typing:stop',
  // Phase 17: both members and guests play board games inside their room (every
  // handler still proves the caller is a current member of that room).
  'game:command',
  'game:action',
  'game:sync',
]

export interface SocketDenied {
  readonly error: {
    readonly code: 'UNAUTHORIZED' | 'SIGNUP_REQUIRED'
    readonly message: string
  }
}

/** Principal attached to a socket handshake after cookie resolution. */
export type SocketPrincipal =
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'guest'; readonly guestId: string; readonly nickname: string }
  | {
      readonly kind: 'member'
      readonly userId: string
      readonly publicRef: string
      readonly role: 'member' | 'owner'
    }

/** Header the web client sends on every state-changing auth request (CSRF). */
export const CLIENT_HEADER = 'x-gc-client'
export const CLIENT_HEADER_VALUE = 'web'
