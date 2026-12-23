import { Router, type Request, type Response } from 'express'
import type { z } from 'zod'
import {
  ApiError,
  AUTH_WINDOW_SECONDS,
  ERROR_CODES,
  SESSION_COOKIE,
  SIGNUP_MIN_AGE_DEFAULT,
  accountDeleteRequestSchema,
  accountDeleteResponseSchema,
  appearancePatchSchema,
  assessDateOfBirth,
  avatarUpdateRequestSchema,
  changePasswordRequestSchema,
  changePasswordResponseSchema,
  dashboardResponseSchema,
  deletionConfirmationMatches,
  deletionRequestCreateSchema,
  deletionRequestResponseSchema,
  interestsUpdateRequestSchema,
  normalizeRecoveryAnswer,
  privacyPatchSchema,
  profileEntitlementForRole,
  profileUpdateRequestSchema,
  revokeOtherSessionsResponseSchema,
  revokeSessionResponseSchema,
  selfProfileResponseSchema,
  selfSettingsResponseSchema,
  updateDateOfBirthRequestSchema,
  updateRecoveryAnswerRequestSchema,
  updateRecoveryAnswerResponseSchema,
  type ServerEnv,
} from '@getconnected/contracts'
import {
  accountRepository,
  authRepository,
  cleanupRepository,
  hashSecret,
  profileSettingsRepository,
  verifySecret,
  type PrismaClient,
} from '@getconnected/db'
import type { Guards } from '../auth/guards.js'
import { assertCsrf } from '../auth/http.js'
import type { AuthService } from '../auth/service.js'

/**
 * Profile, dashboard and account-settings routes (Phase 08: P08.01-P08.05).
 *
 *   GET    /api/dashboard                          signed-in home
 *   GET    /api/profile                            own full profile (self DTO)
 *   PATCH  /api/profile                            nickname, bio, academic, gender
 *   PUT    /api/profile/avatar                     allowlisted avatar id
 *   PUT    /api/profile/interests                  interests + hobbies (matching source)
 *   GET    /api/profile/options                    interest chips + popular hobbies
 *   GET    /api/profiles/:ref                      compact profile (+ details when allowed)
 *   PATCH  /api/settings/appearance                account theme / collection / motion
 *   PATCH  /api/settings/privacy                   age, discovery, presence, common interests
 *   GET    /api/settings/security                  security summary + active sessions
 *   POST   /api/settings/password                  reauth + change + revoke other sessions
 *   POST   /api/settings/recovery-answer           reauth + replace the answer hash
 *   POST   /api/settings/date-of-birth             reauth + change the date of birth
 *   POST   /api/settings/sessions/revoke-others    revoke every other session
 *   DELETE /api/settings/sessions/:id              revoke one owned, non-current session
 *   GET    /api/settings/account/deletion          pending staged deletion request
 *   POST   /api/settings/account/deletion          reauth + record a deletion request
 *   DELETE /api/settings/account/deletion          withdraw the pending request
 *   POST   /api/settings/account/delete            reauth + typed handle + permanent deletion (Phase 22)
 *
 * Ownership always comes from the server session (`req.principal`), never from
 * a parameter or body field. Every mutation passes the trusted-origin + CSRF
 * gate; private fields (DOB, hashes, recovery data, settings) never appear in
 * the public DTOs returned for another member.
 */
export interface ProfileRouterOptions {
  prisma: PrismaClient
  auth: AuthService
  guards: Guards
  env: ServerEnv
  now: () => Date
  minAgeYears?: number
}

/** Reauthentication attempts allowed per member per auth window (per action). */
const REAUTH_LIMIT = 10
/** Profile reads allowed per member per auth window. */
const PROFILE_READ_LIMIT = 240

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

type MemberPrincipal = {
  kind: 'member'
  sessionId: string
  userId: string
  user: {
    publicRef: string
    nickname: string
    tag: string
    handle: string
    role: 'member' | 'owner'
  }
}

export function createProfileRouter(options: ProfileRouterOptions): Router {
  const { prisma, auth, guards, env } = options
  const now = options.now
  const minAgeYears = options.minAgeYears ?? SIGNUP_MIN_AGE_DEFAULT
  const router = Router()

  // Trusted-origin + CSRF gate for every state-changing profile/settings call.
  // Scoped to this router's own prefixes so unknown /api paths still 404.
  router.use(['/profile', '/profiles/:ref', '/settings'], (req, _res, next) => {
    assertCsrf(req, env)
    next()
  })

  let dummyHash: string | undefined
  const timingHash = async (): Promise<string> => {
    dummyHash ??= await hashSecret('getconnected-timing-equalizer-not-a-credential')
    return dummyHash
  }

  function member(req: Request): MemberPrincipal {
    const principal = req.principal
    if (!principal || principal.kind !== 'member') {
      throw new ApiError(403, ERROR_CODES.SIGNUP_REQUIRED, 'Create an account to use this feature.')
    }
    return principal as MemberPrincipal
  }

  /**
   * Confirm the signed-in member's current password before a sensitive change
   * (P08.03, P08.04). Throttled per member and action; failures are uniform and
   * do not reveal whether the account exists or the password was close.
   */
  async function reauth(
    principal: MemberPrincipal,
    password: string,
    action: string,
  ): Promise<void> {
    await auth.throttle(`reauth:${action}`, principal.userId, REAUTH_LIMIT, AUTH_WINDOW_SECONDS)
    const row = await authRepository.getMemberPasswordHash(prisma, principal.userId)
    const ok = await verifySecret(row?.passwordHash ?? (await timingHash()), password)
    if (!row || !ok || row.status !== 'ACTIVE') {
      throw new ApiError(401, ERROR_CODES.UNAUTHORIZED, 'Password is incorrect.')
    }
  }

  // ------------------------------------------------------------------ Dashboard

  /** A member is online while they hold at least one live session. */
  const isOnline = async (userId: string): Promise<boolean> =>
    (await prisma.session.count({
      where: { userId, revokedAt: null, expiresAt: { gt: now() } },
      take: 1,
    })) > 0

  router.get('/dashboard', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const body = await profileSettingsRepository.getDashboard(prisma, principal.userId, isOnline)
    noStore(res)
    res.status(200).json(dashboardResponseSchema.parse(body))
  })

  // ------------------------------------------------------------------ Own profile

  router.get('/profile', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const profile = await accountRepository.getSelfProfile(prisma, principal.userId)
    if (!profile) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Account not found')
    noStore(res)
    res.status(200).json(selfProfileResponseSchema.parse({ profile }))
  })

  router.get('/profile/options', guards.requireMember(), async (_req, res) => {
    const body = await profileSettingsRepository.listProfileOptions(prisma)
    noStore(res)
    res.status(200).json(body)
  })

  router.patch('/profile', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    // Validate the raw body: the schema transforms inputs (trim, bio null).
    parseBody(profileUpdateRequestSchema, req.body, 'Profile details are not valid')
    const profile = await profileSettingsRepository.updateProfile(
      prisma,
      principal.userId,
      req.body as never,
    )
    noStore(res)
    res.status(200).json(selfProfileResponseSchema.parse({ profile }))
  })

  router.put('/profile/avatar', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const body = parseBody(avatarUpdateRequestSchema, req.body, 'Choose an avatar from the gallery')
    await accountRepository.setAvatar(prisma, principal.userId, body.avatarKey)
    const profile = await accountRepository.getSelfProfile(prisma, principal.userId)
    if (!profile) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Account not found')
    noStore(res)
    res.status(200).json(selfProfileResponseSchema.parse({ profile }))
  })

  router.put('/profile/interests', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    parseBody(interestsUpdateRequestSchema, req.body, 'Interests are not valid')
    const profile = await profileSettingsRepository.updateInterests(
      prisma,
      principal.userId,
      req.body,
    )
    noStore(res)
    res.status(200).json(selfProfileResponseSchema.parse({ profile }))
  })

  // ------------------------------------------------------------------ Another member

  /**
   * Compact profile (references 14 and 45) with authorized "More about"
   * details, the exclusive scene collection and the viewer relationship.
   * Members only (P09.01): guests and anonymous visitors get 403
   * SIGNUP_REQUIRED, so they never receive the exclusive collection or
   * effects; the repository additionally withholds both from any BASIC
   * projection (`profileEntitlementForRole`). A missing, banned,
   * non-discoverable or blocked profile is a plain 404 - the response never
   * reveals which of those applies.
   */
  router.get('/profiles/:ref', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle('profile-read', principal.userId, PROFILE_READ_LIMIT, AUTH_WINDOW_SECONDS)
    const ref = req.params.ref
    if (typeof ref !== 'string' || ref.length === 0 || ref.length > 96) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Profile not found')
    }
    const view = await profileSettingsRepository.getProfileView(
      prisma,
      ref,
      {
        viewerUserId: principal.userId,
        viewerIsOwnerAccount: principal.user.role === 'owner',
        isOnline,
        entitlement: profileEntitlementForRole(
          principal.user.role === 'owner' ? 'owner' : 'member',
        ),
      },
      now(),
    )
    if (!view) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Profile not found')
    noStore(res)
    res.status(200).json(view)
  })

  // ------------------------------------------------------------------ Appearance + privacy

  router.patch('/settings/appearance', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const body = parseBody(
      appearancePatchSchema.refine(
        (patch) => Object.keys(patch).length > 0,
        'Choose at least one appearance setting to update',
      ),
      req.body,
      'Appearance settings are not valid',
    )
    const settings = await accountRepository.updateAppearance(prisma, principal.userId, body)
    noStore(res)
    res.status(200).json(selfSettingsResponseSchema.parse({ settings }))
  })

  router.patch('/settings/privacy', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    parseBody(privacyPatchSchema, req.body, 'Privacy settings are not valid')
    const settings = await profileSettingsRepository.updatePrivacy(
      prisma,
      principal.userId,
      req.body as never,
    )
    noStore(res)
    res.status(200).json(selfSettingsResponseSchema.parse({ settings }))
  })

  // ------------------------------------------------------------------ Security

  router.get('/settings/security', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const body = await profileSettingsRepository.getSecuritySummary(
      prisma,
      principal.userId,
      principal.sessionId,
      now(),
    )
    noStore(res)
    res.status(200).json(body)
  })

  router.post('/settings/password', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const body = parseBody(changePasswordRequestSchema, req.body, 'Password details are not valid')
    await reauth(principal, body.currentPassword, 'password')
    const passwordHash = await hashSecret(body.newPassword)
    const result = await profileSettingsRepository.changePassword(
      prisma,
      principal.userId,
      passwordHash,
      now(),
      principal.sessionId,
    )
    noStore(res)
    res.status(200).json(
      changePasswordResponseSchema.parse({
        changed: true,
        revokedOtherSessions: result.revokedOtherSessions,
        passwordChangedAt: result.passwordChangedAt.toISOString(),
      }),
    )
  })

  router.post('/settings/recovery-answer', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const body = parseBody(
      updateRecoveryAnswerRequestSchema,
      req.body,
      'Recovery answer is not valid',
    )
    await reauth(principal, body.password, 'recovery-answer')
    const answerHash = await hashSecret(normalizeRecoveryAnswer(body.answer))
    await profileSettingsRepository.setRecoveryAnswerHash(prisma, principal.userId, answerHash)
    noStore(res)
    res.status(200).json(updateRecoveryAnswerResponseSchema.parse({ updated: true }))
  })

  router.post('/settings/date-of-birth', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const body = parseBody(updateDateOfBirthRequestSchema, req.body, 'Date of birth is not valid')
    // Validate the calendar date and minimum age before spending a password check.
    const assessment = assessDateOfBirth(body.dateOfBirth, now(), minAgeYears)
    if (!assessment.ok) {
      throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Date of birth is not valid', {
        issues: [{ path: 'dateOfBirth', message: assessment.message }],
      })
    }
    await reauth(principal, body.password, 'date-of-birth')
    const profile = await profileSettingsRepository.setDateOfBirth(
      prisma,
      principal.userId,
      body.dateOfBirth,
    )
    noStore(res)
    res.status(200).json(selfProfileResponseSchema.parse({ profile }))
  })

  router.post('/settings/sessions/revoke-others', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const at = now()
    const revoked = await profileSettingsRepository.revokeOtherSessions(
      prisma,
      principal.userId,
      principal.sessionId,
      at,
    )
    const sessions = await profileSettingsRepository.listActiveSessions(
      prisma,
      principal.userId,
      principal.sessionId,
      at,
    )
    noStore(res)
    res.status(200).json(revokeOtherSessionsResponseSchema.parse({ revoked, sessions }))
  })

  router.delete('/settings/sessions/:id', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const id = req.params.id
    if (
      typeof id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    ) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Session not found')
    }
    const at = now()
    const outcome = await profileSettingsRepository.revokeOwnedSession(
      prisma,
      principal.userId,
      id,
      principal.sessionId,
      at,
    )
    if (outcome === 'not_found') throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Session not found')
    if (outcome === 'current') {
      throw new ApiError(409, ERROR_CODES.CONFLICT, 'Use Log out to end the current session.')
    }
    const sessions = await profileSettingsRepository.listActiveSessions(
      prisma,
      principal.userId,
      principal.sessionId,
      at,
    )
    noStore(res)
    res.status(200).json(revokeSessionResponseSchema.parse({ revoked: true, sessions }))
  })

  // ------------------------------------------------------------------ Account deletion (staged)

  router.get('/settings/account/deletion', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const request = await profileSettingsRepository.getPendingDeletionRequest(
      prisma,
      principal.userId,
    )
    noStore(res)
    res.status(200).json(deletionRequestResponseSchema.parse({ request }))
  })

  router.post('/settings/account/deletion', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    const body = parseBody(
      deletionRequestCreateSchema,
      req.body,
      'Confirm your password to request account deletion',
    )
    await reauth(principal, body.password, 'deletion')
    const request = await profileSettingsRepository.createDeletionRequest(
      prisma,
      principal.userId,
      body.reason,
      now(),
    )
    noStore(res)
    res.status(200).json(deletionRequestResponseSchema.parse({ request }))
  })

  router.delete('/settings/account/deletion', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await profileSettingsRepository.withdrawDeletionRequest(prisma, principal.userId, now())
    noStore(res)
    res.status(200).json(deletionRequestResponseSchema.parse({ request: null }))
  })

  // Confirmed, immediate account deletion (Phase 22, P22.01). Three gates in
  // order: the owner account is refused outright, the typed confirmation must
  // equal the member's own account ID (Name#TAG, case-insensitive) and the
  // password is re-verified through the throttled `reauth` helper. The
  // repository removes the account in one transaction; live sockets are then
  // evicted through the auth revocation channel (queues/rooms are released by
  // the socket layer's revocation handler) and the browser cookie is cleared.
  router.post('/settings/account/delete', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    if (principal.user.role === 'owner') {
      throw new ApiError(
        409,
        ERROR_CODES.OWNER_PROTECTED,
        'The owner account is protected from deletion.',
      )
    }
    const body = parseBody(
      accountDeleteRequestSchema,
      req.body,
      'Confirm your password and type your account ID to delete your account',
    )
    if (!deletionConfirmationMatches(principal.user.handle, body.confirmation)) {
      throw new ApiError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'Type your account ID exactly to confirm.',
        {
          issues: [
            {
              path: 'confirmation',
              message: 'Type your account ID (Name#TAG) exactly to confirm.',
            },
          ],
        },
      )
    }
    await reauth(principal, body.password, 'delete-account')
    const result = await cleanupRepository.deleteMemberAccount(prisma, {
      userId: principal.userId,
      now: now(),
      requestId: req.requestId,
    })
    auth.notifyUserRevoked(principal.userId, 'deleted')
    guards.appendCookies(res, [auth.clearCookie(SESSION_COOKIE)])
    noStore(res)
    res
      .status(200)
      .json(accountDeleteResponseSchema.parse({ deleted: true, deletedAt: result.deletedAt }))
  })

  return router
}
