import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { ApiError, ERROR_CODES } from '@getconnected/contracts'
import { parseCookies } from './cookies.js'
import type { AuthService, CookieSpec, Principal } from './service.js'

/**
 * Role guards for HTTP routes (Phase 07: P07.05).
 *
 * `attach()` resolves the caller once per `/api` request and stores the
 * principal on `req.principal`; it also applies session-token rotation and
 * stale-cookie cleanup and marks authenticated responses as non-cacheable.
 *
 * Access roles:
 *   anonymous  - no member session and no guest identity
 *   guest      - temporary guest identity from live state
 *   member     - signed-in account (includes owners)
 *   owner      - signed-in account with the OWNER role
 *
 * Guests and anonymous visitors hitting an account-only route receive
 * `403 SIGNUP_REQUIRED`, which the web client turns into the signup-benefits
 * dialog (screen 49).
 */

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      principal: Principal
      /**
       * Opaque browser reference for short-lived guest/anonymous moderation
       * enforcement (Phase 13, P13.05). Derived from the random `gc_browser`
       * cookie; never from nickname, guest id or member session.
       */
      browserRef: string
    }
  }
}

export type AccessRole = 'anonymous' | 'guest' | 'member' | 'owner'

export const SIGNUP_REQUIRED_MESSAGE = 'Create an account to use this feature.'
export const SIGN_IN_REQUIRED_MESSAGE = 'Sign in to continue.'

function principalAllows(principal: Principal, role: AccessRole): boolean {
  switch (role) {
    case 'anonymous':
      return principal.kind === 'anonymous'
    case 'guest':
      return principal.kind === 'guest'
    case 'member':
      return principal.kind === 'member'
    case 'owner':
      return principal.kind === 'member' && principal.user.role === 'owner'
  }
}

export function createGuards(auth: AuthService) {
  function appendCookies(res: Response, cookies: readonly CookieSpec[]): void {
    for (const spec of cookies) res.append('Set-Cookie', auth.serialize(spec))
  }

  /** Resolve the caller for every /api request. Never rejects the request on a bad cookie. */
  function attach(): RequestHandler {
    return (req, res, next) => {
      const parsedCookies = parseCookies(req.header('cookie'))
      // Issue/resolve the anonymous browser reference before anything else so
      // guest creation and moderation routes always see the same pseudonym.
      const browser = auth.browser(parsedCookies)
      req.browserRef = browser.browserRef
      if (browser.cookie) appendCookies(res, [browser.cookie])
      auth
        .resolve(parsedCookies)
        .then(({ principal, cookies }) => {
          req.principal = principal
          appendCookies(res, cookies)
          // Moderation state is per-caller even for anonymous browsers; other
          // anonymous responses keep their existing cache headers.
          if (principal.kind !== 'anonymous' || req.originalUrl.startsWith('/api/moderation')) {
            res.setHeader('Cache-Control', 'no-store')
            res.vary('Cookie')
          }
          next()
        })
        .catch(next)
    }
  }

  /** Require one of the listed access roles. */
  function requireAccess(...roles: AccessRole[]): RequestHandler {
    return (req: Request, _res: Response, next: NextFunction) => {
      const principal = req.principal ?? { kind: 'anonymous' as const }
      if (roles.some((role) => principalAllows(principal, role))) {
        next()
        return
      }
      // Anonymous visitors and guests are pointed at signup / guest entry.
      if (principal.kind === 'anonymous') {
        const wantsGuest =
          roles.includes('guest') && !roles.includes('member') && !roles.includes('owner')
        throw new ApiError(
          403,
          ERROR_CODES.SIGNUP_REQUIRED,
          wantsGuest ? 'Start a guest session to continue.' : SIGNUP_REQUIRED_MESSAGE,
        )
      }
      if (principal.kind === 'guest') {
        throw new ApiError(403, ERROR_CODES.SIGNUP_REQUIRED, SIGNUP_REQUIRED_MESSAGE)
      }
      // Signed-in member without the required role (e.g. an owner-only route).
      throw new ApiError(403, ERROR_CODES.FORBIDDEN, 'You do not have access to this area.')
    }
  }

  return {
    attach,
    requireAccess,
    requireMember: () => requireAccess('member', 'owner'),
    requireOwner: () => requireAccess('owner'),
    requireGuest: () => requireAccess('guest'),
    requireAnonymous: () => requireAccess('anonymous'),
    appendCookies,
  }
}

export type Guards = ReturnType<typeof createGuards>
