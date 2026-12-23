import {
  guestCreateResponseSchema,
  loginResponseSchema,
  logoutResponseSchema,
  recoveryVerifyResponseSchema,
  regenerateRecoveryCodesResponseSchema,
  resetPasswordResponseSchema,
  sessionStateSchema,
  type GuestCreateResponse,
  type LoginRequest,
  type LoginResponse,
  type RecoveryVerifyRequest,
  type RecoveryVerifyResponse,
  type RegenerateRecoveryCodesResponse,
  type ResetPasswordRequest,
  type ResetPasswordResponse,
  type SessionState,
} from '@getconnected/contracts'
import { ApiRequestError, type SchemaParser } from '@/lib/signup-api'

/**
 * Same-origin auth client (Phase 07).
 *
 * Every call goes to `/api/auth/...` on the current origin with the HttpOnly
 * session / guest / reset cookies attached (`credentials: 'same-origin'`).
 * State-changing calls carry the `x-gc-client: web` CSRF header the API
 * requires; the browser adds `Origin` automatically. Request bodies (account
 * IDs, passwords, recovery answers, codes) are never logged or stored.
 */

const CLIENT_HEADER = { 'x-gc-client': 'web' } as const

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown
  } catch {
    return null
  }
}

function errorFromResponse(status: number, body: unknown): ApiRequestError {
  const envelope =
    body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined
  const record =
    envelope && typeof envelope === 'object' ? (envelope as Record<string, unknown>) : null
  const code = typeof record?.['code'] === 'string' ? record['code'] : 'HTTP_ERROR'
  const message =
    typeof record?.['message'] === 'string'
      ? record['message']
      : `Request failed with status ${status}`
  return new ApiRequestError(status, code, message)
}

export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/**
 * Shared same-origin JSON client (Phase 07; extended with PUT/PATCH for the
 * Phase 08 profile and settings calls). State-changing methods carry the
 * `x-gc-client: web` CSRF header; cookies stay HttpOnly and same-origin.
 */
export async function request<T>(
  url: string,
  init: { method: ApiMethod; body?: unknown; signal?: AbortSignal },
  parser: SchemaParser<T>,
): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (init.method !== 'GET') Object.assign(headers, CLIENT_HEADER)
  if (init.body !== undefined) headers['content-type'] = 'application/json'

  let response: Response
  try {
    response = await fetch(url, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: init.signal,
    })
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new ApiRequestError(0, 'NETWORK', 'The service could not be reached.')
  }

  const body = await readJson(response)
  if (!response.ok) throw errorFromResponse(response.status, body)
  const parsed = parser.safeParse(body)
  if (!parsed.success) {
    throw new ApiRequestError(502, 'BAD_RESPONSE', 'The service sent an unexpected response.')
  }
  return parsed.data
}

/** GET /api/auth/session → anonymous | guest | member (never cached). */
export function fetchSession(signal?: AbortSignal): Promise<SessionState> {
  return request('/api/auth/session', { method: 'GET', signal }, sessionStateSchema)
}

/** POST /api/auth/login (case-insensitive complete `Name#TAG` handle). */
export function loginRequest(payload: LoginRequest): Promise<LoginResponse> {
  return request('/api/auth/login', { method: 'POST', body: payload }, loginResponseSchema)
}

/** POST /api/auth/logout → revokes the server session and clears the cookie. */
export function logoutRequest(): Promise<{ ok: true }> {
  return request('/api/auth/logout', { method: 'POST' }, logoutResponseSchema)
}

/** POST /api/auth/guest → one-time live-state guest identity + cookie. */
export function createGuestRequest(nickname: string): Promise<GuestCreateResponse> {
  return request(
    '/api/auth/guest',
    { method: 'POST', body: { nickname } },
    guestCreateResponseSchema,
  )
}

/** DELETE /api/auth/guest → End session (drops only the guest identity). */
export function endGuestRequest(): Promise<{ ok: true }> {
  return request('/api/auth/guest', { method: 'DELETE' }, logoutResponseSchema)
}

/** POST /api/auth/recovery/verify → one-use reset session cookie. */
export function verifyRecoveryRequest(
  payload: RecoveryVerifyRequest,
): Promise<RecoveryVerifyResponse> {
  return request(
    '/api/auth/recovery/verify',
    { method: 'POST', body: payload },
    recoveryVerifyResponseSchema,
  )
}

/** POST /api/auth/reset-password → consumes the code, sets the new password. */
export function resetPasswordRequest(
  payload: ResetPasswordRequest,
): Promise<ResetPasswordResponse> {
  return request(
    '/api/auth/reset-password',
    { method: 'POST', body: payload },
    resetPasswordResponseSchema,
  )
}

/** POST /api/auth/recovery-codes/regenerate (member + password re-entry). */
export function regenerateRecoveryCodesRequest(
  password: string,
): Promise<RegenerateRecoveryCodesResponse> {
  return request(
    '/api/auth/recovery-codes/regenerate',
    { method: 'POST', body: { password } },
    regenerateRecoveryCodesResponseSchema,
  )
}
