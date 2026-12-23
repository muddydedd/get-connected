import type { Request } from 'express'
import { ApiError, CLIENT_HEADER, CLIENT_HEADER_VALUE, ERROR_CODES } from '@getconnected/contracts'
import type { ServerEnv } from '@getconnected/contracts'

/**
 * Trusted-origin and CSRF checks for the auth surface (Phase 07: P07.01).
 *
 * Browsers always attach `Origin` (or at least `Referer`) to cross-site and
 * same-site `POST`/`DELETE` requests. State-changing auth calls must:
 *   1. come from an origin the deployment trusts (`WEB_ORIGIN`,
 *      `NEXT_PUBLIC_APP_ORIGIN`, or - only when the direct TCP peer is a
 *      loopback proxy such as the Next dev proxy - the forwarded web host);
 *   2. carry the custom `x-gc-client: web` header, which an HTML form or a
 *      simple cross-site request cannot set without a CORS preflight (the API
 *      never grants CORS to other origins).
 *
 * Combined with SameSite cookies this blocks login/guest/reset CSRF.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1' ||
    address.startsWith('127.')
  )
}

function normalizeOrigin(value: string | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin
  } catch {
    return null
  }
}

/** All browser origins allowed to make state-changing auth calls. */
export function trustedOrigins(req: Request, env: ServerEnv): Set<string> {
  const origins = new Set<string>()
  for (const value of [env.WEB_ORIGIN, env.NEXT_PUBLIC_APP_ORIGIN]) {
    const origin = normalizeOrigin(value)
    if (origin) origins.add(origin)
  }
  // Loopback proxy in front of the API (Next's /api/[...path] handler): the
  // original browser-facing host arrives as X-Forwarded-Host. Only honoured
  // when the direct TCP peer is loopback, so remote clients cannot spoof it.
  if (isLoopbackAddress(req.socket.remoteAddress)) {
    const forwardedHost = req.header('x-forwarded-host')?.split(',')[0]?.trim()
    const host = forwardedHost || req.header('host')
    const proto = req.protocol === 'https' ? 'https' : 'http'
    const origin = normalizeOrigin(host ? `${proto}://${host}` : undefined)
    if (origin) origins.add(origin)
  }
  return origins
}

/** Origin of the caller: `Origin` header, else derived from `Referer`. */
export function requestOrigin(req: Request): string | null {
  const origin = normalizeOrigin(req.header('origin'))
  if (origin) return origin
  const referer = req.header('referer')
  if (!referer) return null
  return normalizeOrigin(referer)
}

/**
 * Throws 403 FORBIDDEN unless the request is a trusted, CSRF-safe auth call.
 * Call only for state-changing methods (see `assertCsrf`).
 */
export function assertTrustedOrigin(req: Request, env: ServerEnv): string {
  const origin = requestOrigin(req)
  if (!origin || !trustedOrigins(req, env).has(origin)) {
    throw new ApiError(403, ERROR_CODES.FORBIDDEN, 'Request origin is not allowed.')
  }
  return origin
}

/** Full CSRF gate for state-changing auth requests. Safe methods pass. */
export function assertCsrf(req: Request, env: ServerEnv): void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return
  if (req.header(CLIENT_HEADER) !== CLIENT_HEADER_VALUE) {
    throw new ApiError(403, ERROR_CODES.FORBIDDEN, 'Request is missing the client header.')
  }
  assertTrustedOrigin(req, env)
}
