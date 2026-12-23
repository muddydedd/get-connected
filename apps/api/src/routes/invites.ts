import { Router, type Request, type Response } from 'express'
import {
  ApiError,
  AUTH_WINDOW_SECONDS,
  ERROR_CODES,
  inviteCreateRequestSchema,
  inviteResponseSchema,
  invitesOverviewSchema,
  type ServerEnv,
} from '@getconnected/contracts'
import type { PrismaClient } from '@getconnected/db'
import type { Guards } from '../auth/guards.js'
import { assertCsrf } from '../auth/http.js'
import type { AuthService } from '../auth/service.js'
import type { InviteService } from '../invites/service.js'
import type { MemberIdentity } from '../messaging/service.js'

/**
 * Friend-room invitation routes (Phase 16, P16.04/P16.05).
 *
 *   GET    /api/invites                 the caller's open incoming + outgoing invites
 *   GET    /api/invites/:ref            one invitation the caller takes part in
 *   POST   /api/invites                 invite 1 (Duo) or 3 (Squad) accepted friends
 *   POST   /api/invites/:ref/accept     accept a seat (last seat forms the room)
 *   POST   /api/invites/:ref/decline    decline a seat (closes the invitation)
 *   DELETE /api/invites/:ref            inviter cancels a pending invitation
 *
 * Member-only, CSRF protected, `no-store`, throttled. Every response is the
 * caller's personalized view; live `invite:update` pushes keep every
 * participant's dialog in sync on all their devices.
 */
export interface InvitesRouterOptions {
  prisma: PrismaClient
  auth: AuthService
  guards: Guards
  env: ServerEnv
  now: () => Date
  invites: InviteService
}

const INVITE_READ_LIMIT = 300
const INVITE_CREATE_LIMIT = 30
const INVITE_RESPOND_LIMIT = 120
const INVITE_NOT_FOUND = 'Invitation not found'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function issuesOf(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) {
  return issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message }))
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

export function createInvitesRouter(options: InvitesRouterOptions): Router {
  const { auth, guards, env, invites } = options
  const router = Router()

  router.use('/invites', (req, _res, next) => {
    assertCsrf(req, env)
    next()
  })

  function member(req: Request): MemberPrincipal {
    const principal = req.principal
    if (!principal || principal.kind !== 'member') {
      throw new ApiError(403, ERROR_CODES.SIGNUP_REQUIRED, 'Create an account to use this feature.')
    }
    return principal as MemberPrincipal
  }

  function callerOf(principal: MemberPrincipal): MemberIdentity {
    return { userId: principal.userId, publicRef: principal.user.publicRef }
  }

  function inviteRefOf(req: Request): string {
    const ref = req.params.ref
    if (typeof ref !== 'string' || !UUID_PATTERN.test(ref)) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, INVITE_NOT_FOUND)
    }
    return ref
  }

  router.get('/invites', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle('invites:read', principal.userId, INVITE_READ_LIMIT, AUTH_WINDOW_SECONDS)
    const overview = await invites.list(callerOf(principal))
    noStore(res)
    res.status(200).json(invitesOverviewSchema.parse(overview))
  })

  router.get('/invites/:ref', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle('invites:read', principal.userId, INVITE_READ_LIMIT, AUTH_WINDOW_SECONDS)
    const invite = await invites.getForMember(callerOf(principal), inviteRefOf(req))
    if (!invite) throw new ApiError(404, ERROR_CODES.NOT_FOUND, INVITE_NOT_FOUND)
    noStore(res)
    res.status(200).json(inviteResponseSchema.parse({ invite }))
  })

  router.post('/invites', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'invites:create',
      principal.userId,
      INVITE_CREATE_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const parsed = inviteCreateRequestSchema.safeParse(req.body)
    if (!parsed.success) {
      throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Choose friends to invite.', {
        issues: issuesOf(parsed.error.issues),
      })
    }
    const result = await invites.create(callerOf(principal), parsed.data)
    noStore(res)
    res.status(200).json(inviteResponseSchema.parse(result))
  })

  router.post('/invites/:ref/accept', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'invites:respond',
      principal.userId,
      INVITE_RESPOND_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const result = await invites.respond(callerOf(principal), inviteRefOf(req), 'ACCEPT')
    noStore(res)
    res.status(200).json(inviteResponseSchema.parse(result))
  })

  router.post('/invites/:ref/decline', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'invites:respond',
      principal.userId,
      INVITE_RESPOND_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const result = await invites.respond(callerOf(principal), inviteRefOf(req), 'DECLINE')
    noStore(res)
    res.status(200).json(inviteResponseSchema.parse(result))
  })

  router.delete('/invites/:ref', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'invites:respond',
      principal.userId,
      INVITE_RESPOND_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const result = await invites.cancel(callerOf(principal), inviteRefOf(req))
    noStore(res)
    res.status(200).json(inviteResponseSchema.parse(result))
  })

  return router
}
