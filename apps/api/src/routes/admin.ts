import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import {
  ADMIN_SESSION_REQUIRED_MESSAGE,
  ApiError,
  ERROR_CODES,
  adminAnalyticsSchema,
  adminAppealResolveRequestSchema,
  adminAppealResolveResponseSchema,
  adminFeedbackDetailSchema,
  adminFeedbackListSchema,
  adminFeedbackQuerySchema,
  adminFeedbackTransitionRequestSchema,
  adminLoginRequestSchema,
  adminLoginResponseSchema,
  adminLogoutResponseSchema,
  adminOverviewSchema,
  adminPenaltyDetailSchema,
  adminPenaltyLiftRequestSchema,
  adminPenaltyListQuerySchema,
  adminPenaltyListSchema,
  adminReauthRequestSchema,
  adminReauthResponseSchema,
  adminReportDetailSchema,
  adminReportListQuerySchema,
  adminReportListSchema,
  adminReportTransitionRequestSchema,
  adminRevealRequestSchema,
  adminRevealResponseSchema,
  adminSessionResponseSchema,
  adminUniversityOptionSchema,
  adminUserActionRequestSchema,
  adminUserActionResponseSchema,
  adminUserDetailSchema,
  adminUserListQuerySchema,
  adminUserListSchema,
  analyticsQuerySchema,
  type ServerEnv,
} from '@getconnected/contracts'
import type { AdminPrincipal, AdminService } from '../admin/service.js'
import type { AnalyticsService } from '../analytics/service.js'
import { parseCookies } from '../auth/cookies.js'
import { assertCsrf } from '../auth/http.js'
import { clientAddress } from '../auth/tokens.js'

/**
 * Owner console API (Phase 20, P20.01-P20.05).
 *
 *   POST   /api/admin/auth/login               -> 200 AdminLoginResponse + gc_admin cookie
 *   POST   /api/admin/auth/logout              -> 200 { ok: true }
 *   GET    /api/admin/auth/session             -> 200 AdminSessionResponse
 *   POST   /api/admin/auth/reauth              -> 200 AdminReauthResponse
 *   GET    /api/admin/users                    -> 200 AdminUserList
 *   GET    /api/admin/users/universities       -> 200 AdminUniversityOption[]
 *   GET    /api/admin/users/:ref               -> 200 AdminUserDetail
 *   POST   /api/admin/users/:ref/reveal        -> 200 AdminRevealResponse (fresh MFA)
 *   POST   /api/admin/users/:ref/actions       -> 200 AdminUserActionResponse
 *   GET    /api/admin/reports                  -> 200 AdminReportList
 *   GET    /api/admin/reports/:ref             -> 200 AdminReportDetail
 *   POST   /api/admin/reports/:ref/transition  -> 200 AdminReportDetail
 *   GET    /api/admin/feedback                 -> 200 AdminFeedbackList
 *   GET    /api/admin/feedback/:ref            -> 200 AdminFeedbackDetail
 *   POST   /api/admin/feedback/:ref/transition -> 200 AdminFeedbackDetail
 *   GET    /api/admin/penalties                -> 200 AdminPenaltyList
 *   GET    /api/admin/penalties/:ref           -> 200 AdminPenaltyDetail
 *   POST   /api/admin/penalties/:ref/lift      -> 200 AdminPenaltyDetail + message (fresh MFA)
 *   POST   /api/admin/appeals/:ref/resolve     -> 200 AdminAppealResolveResponse (fresh MFA)
 *   GET    /api/admin/overview                 -> 200 AdminOverview (Phase 21 live figures)
 *   GET    /api/admin/analytics?preset|from&to -> 200 AdminAnalytics (Phase 21, Asia/Dhaka days)
 *
 * Every route resolves the dedicated `gc_admin` session against the database;
 * member sessions, guest identities and cookies-play never grant access here.
 * Request bodies are validated by the shared contracts; secrets and codes are
 * never logged.
 */
export interface AdminRouterOptions {
  admin: AdminService
  env: ServerEnv
  /** Phase 21 owner-only statistics; may be omitted by legacy router tests. */
  analytics?: AnalyticsService
}

type AdminLocals = { admin?: AdminPrincipal }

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

function refOf(req: Request, label: string): string {
  const ref = req.params.ref
  if (typeof ref !== 'string' || ref.length === 0 || ref.length > 64) {
    throw new ApiError(404, ERROR_CODES.NOT_FOUND, `${label} not found`)
  }
  return ref
}

export function createAdminRouter(options: AdminRouterOptions): Router {
  const { admin, env, analytics } = options
  const router = Router()

  // Trusted origin + CSRF for every state-changing admin call; safe methods pass.
  router.use((req, _res, next) => {
    assertCsrf(req, env)
    next()
  })
  router.use((_req, res, next) => {
    noStore(res)
    next()
  })

  const requireAdmin = async (req: Request, res: Response): Promise<AdminPrincipal> => {
    const principal = await admin.resolve(parseCookies(req.headers.cookie))
    if (!principal) {
      throw new ApiError(401, ERROR_CODES.UNAUTHORIZED, ADMIN_SESSION_REQUIRED_MESSAGE)
    }
    await admin.enforceApiLimit(principal)
    ;(res.locals as AdminLocals).admin = principal
    return principal
  }

  // ------------------------------------------------------------------- auth

  router.post('/auth/login', async (req, res) => {
    const body = parseBody(adminLoginRequestSchema, req.body, 'Enter your owner credentials.')
    const result = await admin.login({
      handle: body.handle,
      password: body.password,
      code: body.code,
      address: clientAddress(req),
      userAgent: req.header('user-agent'),
    })
    res.append('Set-Cookie', admin.serialize(result.cookie))
    res.status(200).json(
      adminLoginResponseSchema.parse({
        owner: result.owner,
        expiresAt: result.expiresAt.toISOString(),
      }),
    )
  })

  router.post('/auth/logout', async (req, res) => {
    await admin.logout(parseCookies(req.headers.cookie))
    res.append('Set-Cookie', admin.serialize(admin.clearAdminCookie()))
    res.status(200).json(adminLogoutResponseSchema.parse({ ok: true }))
  })

  router.get('/auth/session', async (req, res) => {
    const principal = await requireAdmin(req, res)
    res.status(200).json(adminSessionResponseSchema.parse(await admin.sessionInfo(principal)))
  })

  router.post('/auth/reauth', async (req, res) => {
    const principal = await requireAdmin(req, res)
    const body = parseBody(
      adminReauthRequestSchema,
      req.body,
      'Enter a current authenticator code.',
    )
    res
      .status(200)
      .json(adminReauthResponseSchema.parse(await admin.reauthenticate(principal, body.code)))
  })

  // ------------------------------------------------------------------ users

  router.get('/users', async (req, res) => {
    await requireAdmin(req, res)
    const query = parseQuery(
      req,
      adminUserListQuerySchema,
      'Check the directory filters and try again.',
    )
    res.status(200).json(adminUserListSchema.parse(await admin.listUsers(query)))
  })

  router.get('/users/universities', async (req, res) => {
    await requireAdmin(req, res)
    res.status(200).json(
      z
        .array(adminUniversityOptionSchema)
        .max(200)
        .parse(await admin.listUniversities()),
    )
  })

  router.get('/users/:ref', async (req, res) => {
    await requireAdmin(req, res)
    const detail = await admin.getUserDetail(refOf(req, 'Member'))
    if (!detail) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Member not found')
    res.status(200).json(adminUserDetailSchema.parse(detail))
  })

  router.post('/users/:ref/reveal', async (req, res) => {
    const principal = await requireAdmin(req, res)
    const body = parseBody(
      adminRevealRequestSchema,
      req.body,
      'Confirm the reveal with a reason and code.',
    )
    const result = await admin.revealPersonal(principal, refOf(req, 'Member'), body)
    res.status(200).json(adminRevealResponseSchema.parse(result))
  })

  router.post('/users/:ref/actions', async (req, res) => {
    const principal = await requireAdmin(req, res)
    const body = parseBody(
      adminUserActionRequestSchema,
      req.body,
      'Check the moderation action details.',
    )
    const result = await admin.userAction(principal, refOf(req, 'Member'), body)
    res.status(200).json(adminUserActionResponseSchema.parse(result))
  })

  // ---------------------------------------------------------------- reports

  router.get('/reports', async (req, res) => {
    await requireAdmin(req, res)
    const query = parseQuery(
      req,
      adminReportListQuerySchema,
      'Check the report filters and try again.',
    )
    res.status(200).json(adminReportListSchema.parse(await admin.listReports(query)))
  })

  router.get('/reports/:ref', async (req, res) => {
    await requireAdmin(req, res)
    const detail = await admin.getReport(refOf(req, 'Report'))
    if (!detail) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Report not found')
    res.status(200).json(adminReportDetailSchema.parse(detail))
  })

  router.post('/reports/:ref/transition', async (req, res) => {
    const principal = await requireAdmin(req, res)
    const body = parseBody(
      adminReportTransitionRequestSchema,
      req.body,
      'Choose a valid review status.',
    )
    const result = await admin.transitionReport(principal, refOf(req, 'Report'), body)
    res.status(200).json(adminReportDetailSchema.parse(result.report))
  })

  // --------------------------------------------------------------- feedback

  router.get('/feedback', async (req, res) => {
    await requireAdmin(req, res)
    const query = parseQuery(
      req,
      adminFeedbackQuerySchema,
      'Check the feedback filters and try again.',
    )
    res.status(200).json(adminFeedbackListSchema.parse(await admin.listFeedback(query)))
  })

  router.get('/feedback/:ref', async (req, res) => {
    await requireAdmin(req, res)
    const detail = await admin.getFeedbackDetail(refOf(req, 'Feedback'))
    if (!detail) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Feedback not found')
    res.status(200).json(adminFeedbackDetailSchema.parse(detail))
  })

  router.post('/feedback/:ref/transition', async (req, res) => {
    const principal = await requireAdmin(req, res)
    const body = parseBody(
      adminFeedbackTransitionRequestSchema,
      req.body,
      'Choose a valid feedback status.',
    )
    const result = await admin.transitionFeedback(principal, refOf(req, 'Feedback'), body)
    res.status(200).json(adminFeedbackDetailSchema.parse(result.feedback))
  })

  // ------------------------------------------------------ penalties & appeals

  router.get('/penalties', async (req, res) => {
    await requireAdmin(req, res)
    const query = parseQuery(
      req,
      adminPenaltyListQuerySchema,
      'Check the penalty filters and try again.',
    )
    res.status(200).json(adminPenaltyListSchema.parse(await admin.listPenalties(query)))
  })

  router.get('/penalties/:ref', async (req, res) => {
    await requireAdmin(req, res)
    const detail = await admin.getPenaltyDetail(refOf(req, 'Penalty'))
    if (!detail) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Penalty not found')
    res.status(200).json(adminPenaltyDetailSchema.parse(detail))
  })

  router.post('/penalties/:ref/lift', async (req, res) => {
    const principal = await requireAdmin(req, res)
    const body = parseBody(
      adminPenaltyLiftRequestSchema,
      req.body,
      'Give a reason to lift this penalty.',
    )
    const result = await admin.liftPenalty(principal, refOf(req, 'Penalty'), body)
    res.status(200).json({
      penalty: adminPenaltyDetailSchema.parse(result.penalty),
      message: result.message,
    })
  })

  router.post('/appeals/:ref/resolve', async (req, res) => {
    const principal = await requireAdmin(req, res)
    const body = parseBody(
      adminAppealResolveRequestSchema,
      req.body,
      'Choose a decision and write a short resolution note.',
    )
    const result = await admin.resolveAppeal(principal, refOf(req, 'Appeal'), body)
    res.status(200).json(adminAppealResolveResponseSchema.parse(result))
  })

  // ------------------------------------------- live statistics & analytics (P21)

  const requireAnalytics = (): AnalyticsService => {
    if (!analytics) {
      throw new ApiError(503, ERROR_CODES.SERVICE_NOT_READY, 'Statistics are not available yet.')
    }
    return analytics
  }

  router.get('/overview', async (req, res) => {
    await requireAdmin(req, res)
    const payload = await requireAnalytics().overview()
    res.status(200).json(adminOverviewSchema.parse(payload))
  })

  router.get('/analytics', async (req, res) => {
    await requireAdmin(req, res)
    const service = requireAnalytics()
    // The range schema is strict: unknown keys and repeated keys are refused
    // rather than silently ignored, so a typo cannot widen the range asked for.
    const allowedKeys = new Set(['preset', 'from', 'to'])
    const rawQuery = req.query as Record<string, unknown>
    for (const key of Object.keys(rawQuery)) {
      if (!allowedKeys.has(key) || typeof rawQuery[key] !== 'string') {
        throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Check the date range and try again.')
      }
    }
    const query = parseQuery(req, analyticsQuerySchema, 'Check the date range and try again.')
    try {
      const payload = await service.analytics(query)
      res.status(200).json(adminAnalyticsSchema.parse(payload))
    } catch (error) {
      // Invalid range copy from resolveAnalyticsRange is an owner-fixable 400.
      if (error instanceof RangeError) {
        throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, error.message)
      }
      throw error
    }
  })

  return router
}

/** Copies only known query keys as strings, then validates with the shared schema. */
function parseQuery<T>(req: Request, schema: z.ZodType<T>, message: string): T {
  const source: Record<string, string> = {}
  const raw = req.query as Record<string, unknown>
  const keys = [
    'q',
    'university',
    'status',
    'tab',
    'category',
    'rating',
    'limit',
    'cursor',
    // Phase 21 analytics range (Asia/Dhaka day labels or a preset).
    'preset',
    'from',
    'to',
  ]
  for (const key of keys) {
    const value = raw[key]
    if (typeof value === 'string' && value.length > 0) source[key] = value
  }
  const parsed = schema.safeParse(source)
  if (!parsed.success) {
    throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, message, {
      issues: issuesOf(parsed.error.issues),
    })
  }
  return parsed.data
}
