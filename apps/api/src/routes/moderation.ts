import { Router, type Response } from 'express'
import {
  ApiError,
  AUTH_WINDOW_SECONDS,
  ERROR_CODES,
  liveKeys,
  moderationAppealRequestSchema,
  moderationAppealResponseSchema,
  type ServerEnv,
} from '@getconnected/contracts'
import { assertCsrf } from '../auth/http.js'
import type { Principal } from '../auth/service.js'
import type { LiveState } from '../live-state.js'
import {
  toModerationStatePayload,
  type ModerationPrincipal,
  type ModerationService,
} from '../moderation/service.js'

/**
 * Moderation routes (Phase 13: P13.04, P13.05).
 *
 *   GET  /api/moderation/state    the caller's own lifelines / penalty deadline
 *   POST /api/moderation/appeal   request an owner review (penalty stays active)
 *
 * Both work for members (DB-backed), guests (browser-keyed live state) and
 * anonymous browsers (clear unless their browser reference is penalized). The
 * caller always comes from the server session / browser cookie, never from
 * the body. Appeals pass the trusted-origin + CSRF gate and are throttled.
 */

export interface ModerationRouterOptions {
  service: ModerationService
  liveState: LiveState
  env: ServerEnv
}

/** Appeal submissions per principal per auth window. */
const APPEAL_LIMIT = 10

function noStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store')
  res.vary('Cookie')
}

function issuesOf(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) {
  return issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }))
}

/** Maps the request caller (resolved by guards.attach) to a moderation principal. */
export function moderationPrincipalOf(
  principal: Principal,
  browserRef: string | undefined,
): ModerationPrincipal {
  if (principal.kind === 'member') return { kind: 'member', userId: principal.userId }
  return { kind: 'browser', browserRef: browserRef ?? null }
}

export function createModerationRouter(options: ModerationRouterOptions): Router {
  const { service, liveState, env } = options
  const router = Router()

  router.get('/state', async (req, res) => {
    const principal = moderationPrincipalOf(req.principal ?? { kind: 'anonymous' }, req.browserRef)
    const state = await service.getState(principal)
    if (!state) {
      throw new ApiError(
        503,
        ERROR_CODES.SERVICE_NOT_READY,
        'Moderation is temporarily unavailable. Try again shortly.',
      )
    }
    noStore(res)
    res.status(200).json(toModerationStatePayload(state, service.penaltySeconds))
  })

  router.post('/appeal', async (req, res) => {
    assertCsrf(req, env)
    const parsed = moderationAppealRequestSchema.safeParse(req.body)
    if (!parsed.success) {
      throw new ApiError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'Tell the owner what happened in a little more detail',
        { issues: issuesOf(parsed.error.issues) },
      )
    }
    const principal = moderationPrincipalOf(req.principal ?? { kind: 'anonymous' }, req.browserRef)
    const throttleRef =
      principal.kind === 'member' ? `m:${principal.userId}` : `b:${principal.browserRef ?? 'none'}`
    const count = await liveState.incr(
      liveKeys.rateLimit('moderation-appeal', throttleRef),
      AUTH_WINDOW_SECONDS,
    )
    if (count > APPEAL_LIMIT) {
      const ttl = await liveState.ttl(liveKeys.rateLimit('moderation-appeal', throttleRef))
      throw new ApiError(
        429,
        ERROR_CODES.RATE_LIMITED,
        'Too many review requests. Try again later.',
        {
          retryAfterSeconds: Math.max(1, ttl > 0 ? ttl : AUTH_WINDOW_SECONDS),
        },
      )
    }
    try {
      const row = await service.submitAppeal({ principal, message: parsed.data.message })
      noStore(res)
      res.status(201).json(
        moderationAppealResponseSchema.parse({
          appeal: {
            publicRef: row.publicRef,
            status: row.status,
            createdAt: row.createdAt.toISOString(),
          },
        }),
      )
    } catch (error) {
      const dbCheck =
        error instanceof Error &&
        'kind' in error &&
        (error as { kind?: unknown }).kind === 'CHECK_VIOLATION'
      if (dbCheck) {
        throw new ApiError(
          400,
          ERROR_CODES.VALIDATION_ERROR,
          'Tell the owner what happened in a little more detail',
        )
      }
      throw new ApiError(
        503,
        ERROR_CODES.SERVICE_NOT_READY,
        'Reviews are temporarily unavailable. Try again shortly.',
      )
    }
  })

  return router
}
