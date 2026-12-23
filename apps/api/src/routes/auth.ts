import { Router, type Request, type Response } from 'express'
import type { z } from 'zod'
import {
  ApiError,
  AUTH_WINDOW_SECONDS,
  ERROR_CODES,
  GENERIC_RECOVERY_FAILURE,
  GOOGLE_VERIFY_IP_LIMIT,
  GUEST_COOKIE,
  RESET_COOKIE,
  RESET_COOKIE_PATH,
  SESSION_COOKIE,
  SIGNUP_MIN_AGE_DEFAULT,
  assessDateOfBirth,
  emailAddressDomain,
  emailDomainMatches,
  guestCreateRequestSchema,
  loginRequestSchema,
  loginResponseSchema,
  logoutResponseSchema,
  recoveryVerifyRequestSchema,
  recoveryVerifyResponseSchema,
  regenerateRecoveryCodesRequestSchema,
  registerRequestSchema,
  resetPasswordRequestSchema,
  resetPasswordResponseSchema,
  studentVerificationRequestSchema,
  studentVerificationResponseSchema,
  type ServerEnv,
} from '@getconnected/contracts'
import {
  DbError,
  registrationRepository,
  universityEmailDomains,
  type PrismaClient,
} from '@getconnected/db'
import { parseCookies } from '../auth/cookies.js'
import {
  GoogleTokenError,
  createStudentVerification,
  type StudentVerification,
  type VerifiedGoogleIdentity,
} from '../auth/google.js'
import type { Guards } from '../auth/guards.js'
import { assertCsrf } from '../auth/http.js'
import type { AuthService, CookieSpec } from '../auth/service.js'
import { clientAddress, hmacRef } from '../auth/tokens.js'
import type { LiveState } from '../live-state.js'
import { createGuestBlockStore } from '../social/guest-blocks.js'

/**
 * Authentication routes (Phase 06 registration + Phase 07 login, recovery and
 * one-time guests + Google student-email verification).
 *
 *   POST   /api/auth/google                   -> 200 StudentVerificationResponse (verification ticket)
 *   POST   /api/auth/register                 -> 201 RegisterResponse (no session)
 *   POST   /api/auth/login                    -> 200 LoginResponse + session cookie
 *   POST   /api/auth/logout                   -> 200 { ok: true }
 *   GET    /api/auth/session                  -> 200 SessionState (no-store)
 *   POST   /api/auth/recovery/verify          -> 200 + one-use reset cookie
 *   POST   /api/auth/reset-password           -> 200 { reset: true }
 *   POST   /api/auth/recovery-codes/regenerate -> 200 fresh codes (member + password)
 *   POST   /api/auth/guest                    -> 200 GuestCreateResponse + guest cookie
 *   DELETE /api/auth/guest                    -> 200 { ok: true } (end session)
 *
 * Every state-changing call passes the trusted-origin + CSRF gate. Request
 * bodies, passwords, recovery answers, codes, ID tokens and tickets are never
 * logged. Registration requires a valid verification ticket from
 * `POST /api/auth/google` for the same university (fail closed).
 */
export interface AuthRouterOptions {
  prisma: PrismaClient
  auth: AuthService
  guards: Guards
  env: ServerEnv
  /** Clock used for the server-side age check. */
  now: () => Date
  /** Minimum age from SIGNUP_MIN_AGE_YEARS (default 16, provisional). */
  minAgeYears?: number
  /** Live state holding temporary guest-browser blocks (cleared on guest session end). */
  liveState?: LiveState
  /** Student-email verifier; defaults to one built from env + the clock. */
  verification?: StudentVerification
}

function issuesOf(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) {
  return issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }))
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown, message: string): T {
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, message, {
      issues: issuesOf(parsed.error.issues),
    })
  }
  return parsed.data
}

function noStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store')
  res.vary('Cookie')
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const { prisma, auth, guards, env } = options
  const router = Router()
  const minAgeYears = options.minAgeYears ?? SIGNUP_MIN_AGE_DEFAULT
  const verification = options.verification ?? createStudentVerification({ env, now: options.now })
  // Temporary guest-browser block lists (P10.04) live beside the guest
  // identity; when that identity ends this browser's list is cleared.
  const guestBlocks = options.liveState ? createGuestBlockStore(options.liveState) : null

  function verificationRequired(message: string): ApiError {
    return new ApiError(400, ERROR_CODES.VERIFICATION_REQUIRED, message, {
      issues: [{ path: 'verificationTicket', message }],
    })
  }

  // Trusted-origin + CSRF gate for every state-changing auth request.
  router.use((req, _res, next) => {
    assertCsrf(req, env)
    next()
  })

  // ------------------------------------------------------------------ Phase 06

  // Post-handoff owner feature: prove control of a university email address
  // with Google before an account can be created. The browser posts the Google
  // Identity Services ID token; the server verifies it, checks that its email
  // domain is allow-listed for the selected university and returns a
  // short-lived ticket that /register requires.
  router.post('/google', async (req, res) => {
    const body = parseBody(
      studentVerificationRequestSchema,
      req.body,
      'Verification details are not valid',
    )
    if (!verification.configured) {
      throw new ApiError(
        503,
        ERROR_CODES.GOOGLE_NOT_CONFIGURED,
        'Student email verification is not available right now. Please try again later.',
      )
    }
    const ipRef = hmacRef(env.APP_SECRET, `ip:${clientAddress(req)}`)
    await auth.throttle('google-verify-ip', ipRef, GOOGLE_VERIFY_IP_LIMIT, AUTH_WINDOW_SECONDS)

    const university = await prisma.university.findFirst({
      where: { slug: body.universitySlug, isActive: true },
      select: { slug: true, name: true, shortName: true },
    })
    if (!university) {
      throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Verification details are not valid', {
        issues: [{ path: 'universitySlug', message: 'Select a valid university' }],
      })
    }

    let identity: VerifiedGoogleIdentity
    try {
      identity = await verification.verifyCredential(body.credential)
    } catch (error) {
      if (error instanceof GoogleTokenError) {
        throw new ApiError(
          401,
          ERROR_CODES.GOOGLE_TOKEN_INVALID,
          'Google sign-in could not be verified. Please try again.',
        )
      }
      throw error
    }

    const allowedDomains = universityEmailDomains(university.slug)
    const emailDomain = emailAddressDomain(identity.email)
    const domainAccepted =
      emailDomain !== null &&
      allowedDomains.some((allowed) => emailDomainMatches(emailDomain, allowed))
    if (!domainAccepted) {
      const message =
        allowedDomains.length === 0
          ? `We don\u2019t have a recognised student-email domain for ${university.name} yet, so accounts for it can\u2019t be created right now.`
          : `That Google account is not a ${university.name} email address. Use your university Google account (for example, name@${allowedDomains[0]}).`
      throw new ApiError(422, ERROR_CODES.UNIVERSITY_EMAIL_MISMATCH, message, {
        reason: allowedDomains.length === 0 ? 'unlisted' : 'mismatch',
        domains: allowedDomains,
      })
    }

    const existing = await prisma.user.findFirst({
      where: { OR: [{ email: identity.email }, { googleSubjectId: identity.sub }] },
      select: { id: true },
    })
    if (existing) {
      throw new ApiError(
        409,
        ERROR_CODES.ACCOUNT_EXISTS,
        registrationRepository.ACCOUNT_EXISTS_MESSAGE,
      )
    }

    const issued = verification.issueTicket({
      email: identity.email,
      googleSubjectId: identity.sub,
      universitySlug: university.slug,
    })
    noStore(res)
    res.status(200).json(
      studentVerificationResponseSchema.parse({
        ticket: issued.ticket,
        email: identity.email,
        university,
        expiresAt: issued.expiresAt.toISOString(),
      }),
    )
  })

  router.post('/register', async (req, res) => {
    const parsed = registerRequestSchema.safeParse(req.body)
    if (!parsed.success) {
      throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Registration details are not valid', {
        issues: issuesOf(parsed.error.issues),
      })
    }

    const now = options.now()
    const assessment = assessDateOfBirth(parsed.data.dateOfBirth, now, minAgeYears)
    if (!assessment.ok) {
      throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Registration details are not valid', {
        issues: [{ path: 'dateOfBirth', message: assessment.message }],
      })
    }

    // Registration is impossible without a valid, unexpired Google
    // verification ticket for the university selected in this request.
    const { verificationTicket, ...details } = parsed.data
    const claims = verification.verifyTicket(verificationTicket)
    if (!claims) {
      throw verificationRequired(
        'Verify your student email with Google before creating an account.',
      )
    }
    if (claims.universitySlug !== details.universitySlug) {
      throw verificationRequired(
        'Your student email was verified for a different university. Verify again for the university you selected.',
      )
    }
    if (!verification.emailMatchesUniversity(claims.email, details.universitySlug)) {
      throw verificationRequired(
        'Your verified email no longer matches this university. Verify your student email again.',
      )
    }

    // Pass the raw body (minus the ticket): the repository re-validates with
    // the same schema, whose output is transformed (hobbies) and so is not
    // itself valid input.
    const rawDetails: Record<string, unknown> = { ...(req.body as Record<string, unknown>) }
    delete rawDetails['verificationTicket']
    try {
      const result = await registrationRepository.registerAccount(prisma, rawDetails, {
        now,
        minAgeYears,
        verified: {
          email: claims.email,
          googleSubjectId: claims.googleSubjectId,
          emailVerifiedAt: new Date(claims.issuedAt * 1000),
        },
      })
      res.status(201).json(result)
    } catch (error) {
      if (
        error instanceof DbError &&
        error.kind === 'CONFLICT' &&
        registrationRepository.isStudentIdentityConstraint(error.constraint)
      ) {
        throw new ApiError(
          409,
          ERROR_CODES.ACCOUNT_EXISTS,
          registrationRepository.ACCOUNT_EXISTS_MESSAGE,
        )
      }
      throw error
    }
  })

  // ------------------------------------------------------------------ Phase 07
  // P07.01 - login, logout and the session projection.

  router.post('/login', async (req, res) => {
    const body = parseBody(loginRequestSchema, req.body, 'Login details are not valid')
    const cookies = parseCookies(req.header('cookie'))
    const result = await auth.login({
      handle: body.handle,
      password: body.password,
      rememberMe: body.rememberMe,
      address: clientAddress(req),
      userAgent: req.header('user-agent'),
    })

    // Signing in ends any guest identity of this browser: a guest session is
    // never silently retained across sign-in.
    const guestId = cookies[GUEST_COOKIE]
    if (guestId) {
      await auth.endGuest(guestId)
      if (guestBlocks && req.browserRef) await guestBlocks.clear(req.browserRef)
    }

    noStore(res)
    guards.appendCookies(res, [
      result.cookie,
      auth.clearCookie(GUEST_COOKIE),
      auth.clearCookie(RESET_COOKIE, RESET_COOKIE_PATH, 'Strict'),
    ])
    res.status(200).json(
      loginResponseSchema.parse({
        user: result.user,
        expiresAt: result.expiresAt.toISOString(),
        rememberMe: body.rememberMe,
      }),
    )
  })

  router.post('/logout', async (req, res) => {
    const cookies = parseCookies(req.header('cookie'))
    await auth.logout(cookies[SESSION_COOKIE])
    noStore(res)
    guards.appendCookies(res, [auth.clearCookie(SESSION_COOKIE)])
    res.status(200).json(logoutResponseSchema.parse({ ok: true }))
  })

  router.get('/session', (req, res) => {
    noStore(res)
    res.status(200).json(auth.sessionState(req.principal ?? { kind: 'anonymous' }))
  })

  // P07.02 - identity verification for recovery (four details, no takeover).

  router.post('/recovery/verify', async (req, res) => {
    const body = parseBody(recoveryVerifyRequestSchema, req.body, 'Recovery details are not valid')
    const result = await auth.verifyRecovery({
      handle: body.handle,
      dateOfBirth: body.dateOfBirth,
      universitySlug: body.universitySlug,
      recoveryAnswer: body.recoveryAnswer,
      address: clientAddress(req),
    })
    if (!result.ok) {
      throw new ApiError(401, ERROR_CODES.UNAUTHORIZED, GENERIC_RECOVERY_FAILURE)
    }
    noStore(res)
    guards.appendCookies(res, [result.cookie])
    res.status(200).json(
      recoveryVerifyResponseSchema.parse({
        verified: true,
        expiresAt: result.expiresAt.toISOString(),
      }),
    )
  })

  // P07.03 - exchange the one-use reset session + an unused recovery code for
  // a new password. The service consumes the code, updates the password hash,
  // revokes every session, invalidates all remaining codes and bumps the
  // account's reset epoch so other outstanding reset sessions die too.

  router.post('/reset-password', async (req, res) => {
    const body = parseBody(resetPasswordRequestSchema, req.body, 'Reset details are not valid')
    const cookies = parseCookies(req.header('cookie'))
    await auth.resetPassword({
      resetToken: cookies[RESET_COOKIE],
      code: body.code,
      password: body.password,
      address: clientAddress(req),
    })
    noStore(res)
    guards.appendCookies(res, [
      auth.clearCookie(RESET_COOKIE, RESET_COOKIE_PATH, 'Strict'),
      auth.clearCookie(SESSION_COOKIE),
    ])
    res.status(200).json(resetPasswordResponseSchema.parse({ reset: true }))
  })

  // P07.03 - reissue recovery codes after reauthentication (member only).

  router.post('/recovery-codes/regenerate', guards.requireMember(), async (req, res) => {
    const principal = req.principal
    if (principal?.kind !== 'member') {
      throw new ApiError(403, ERROR_CODES.SIGNUP_REQUIRED, 'Create an account to use this feature.')
    }
    const body = parseBody(
      regenerateRecoveryCodesRequestSchema,
      req.body,
      'Enter your password to continue',
    )
    const result = await auth.regenerateRecoveryCodes({
      userId: principal.userId,
      password: body.password,
    })
    noStore(res)
    res.status(200).json(result)
  })

  // P07.04 - one-time guest identity (live state only, never a database row).

  router.post('/guest', async (req, res) => {
    const principal = req.principal ?? { kind: 'anonymous' }
    if (principal.kind === 'member') {
      throw new ApiError(409, ERROR_CODES.CONFLICT, 'You are already signed in.')
    }
    const body = parseBody(guestCreateRequestSchema, req.body, 'Guest nickname is not valid')
    const cookies = parseCookies(req.header('cookie'))
    const previousGuestId = cookies[GUEST_COOKIE]
    if (previousGuestId) await auth.endGuest(previousGuestId)
    const result = await auth.createGuest({
      nickname: body.nickname,
      address: clientAddress(req),
      ...(req.browserRef ? { browserRef: req.browserRef } : {}),
    })
    noStore(res)
    guards.appendCookies(res, [result.cookie])
    res.status(200).json({ guest: result.guest })
  })

  // End session: removes only the guest identity key. Browser-keyed penalty
  // enforcement records are intentionally left in place.
  router.delete('/guest', async (req, res) => {
    const cookies = parseCookies(req.header('cookie'))
    const guestId = cookies[GUEST_COOKIE]
    await auth.endGuest(guestId)
    // The guest's temporary block list belongs to that guest session: ending
    // the session clears it (browser-keyed penalty records stay in place).
    if (guestId && guestBlocks && req.browserRef) await guestBlocks.clear(req.browserRef)
    noStore(res)
    guards.appendCookies(res, [auth.clearCookie(GUEST_COOKIE)])
    res.status(200).json({ ok: true })
  })

  return router
}

/** Re-exported for route tests that build cookie specs directly. */
export type { CookieSpec }
export type { Request }
