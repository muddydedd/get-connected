import { randomUUID } from 'node:crypto'
import express, { type Express, type NextFunction, type Request, type Response } from 'express'
import {
  ApiError,
  ERROR_CODES,
  errorBody,
  livenessSchema,
  readinessSchema,
  type Readiness,
  type ServerEnv,
} from '@getconnected/contracts'
import { pingDatabase, type PrismaClient } from '@getconnected/db'
import { createAdminService, type AdminService } from './admin/service.js'
import { createAnalyticsService, type AnalyticsService } from './analytics/service.js'
import type { MessageRate } from './analytics/tracker.js'
import { createGuards } from './auth/guards.js'
import { createAuthService, type AuthService } from './auth/service.js'
import { toApiError } from './db-errors.js'
import type { LiveState } from './live-state.js'
import type { Logger } from './logger.js'
import { createModerationService, type ModerationService } from './moderation/service.js'
import { createInviteService, type InviteService } from './invites/service.js'
import { createMessagingService, type MessagingService } from './messaging/service.js'
import { createAdminRouter } from './routes/admin.js'
import { createAuthRouter } from './routes/auth.js'
import { createCatalogRouter } from './routes/catalog.js'
import { createFriendsRouter } from './routes/friends.js'
import { createGamesRouter } from './routes/games.js'
import type { GameAdapterRegistry } from './games/adapter.js'
import { createDefaultGameAdapterRegistry } from './games/registry.js'
import { createInvitesRouter } from './routes/invites.js'
import { createMessagesRouter } from './routes/messages.js'
import { createModerationRouter } from './routes/moderation.js'
import { createNotificationsRouter } from './routes/notifications.js'
import { createProfileRouter } from './routes/profile.js'
import { createSafetyRouter } from './routes/safety.js'

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId: string
    }
  }
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/

export interface AppDependencies {
  env: ServerEnv
  logger: Logger
  prisma: PrismaClient
  liveState: LiveState
  /** Overridable clock for deterministic tests. */
  now?: () => Date
  startedAt?: number
  /** Shared auth service (server.ts also hands it to the socket guard). */
  auth?: AuthService
  /** Phase 20 owner administration service (shared with the socket layer). */
  admin?: AdminService
  /** Phase 21 owner live statistics and analytics (defaults to a real-state service). */
  analytics?: AnalyticsService
  /** Phase 21 in-process message-rate tracker (the same one the socket layer records into). */
  metrics?: { rate(): MessageRate }
  /** Shared moderation service (server.ts also hands it to the socket gate). */
  moderation?: ModerationService
  /** Phase 16 direct messages + notification fan-out (shared with the socket layer). */
  messaging?: MessagingService
  /** Phase 16 friend-room invitations (shared with the socket layer). */
  invites?: InviteService
  /** Phase 17 game adapters (defaults from env: no playable game in production yet). */
  gameAdapters?: GameAdapterRegistry
}

async function timed(check: () => Promise<void>): Promise<{ ok: boolean; latencyMs: number }> {
  const started = performance.now()
  try {
    await check()
    return { ok: true, latencyMs: Math.round(performance.now() - started) }
  } catch {
    return { ok: false, latencyMs: Math.round(performance.now() - started) }
  }
}

/**
 * Builds the Express application without listening, so integration tests can
 * mount it directly and the server entry point stays small.
 */
export function createApp(deps: AppDependencies): Express {
  const { env, logger, prisma, liveState } = deps
  const now = deps.now ?? (() => new Date())
  const startedAt = deps.startedAt ?? performance.now()

  const app = express()
  app.disable('x-powered-by')
  // The gateway runs on loopback and appends the address it saw to
  // X-Forwarded-For. On a hosted deployment (Render) that address is the
  // platform router in a private range, so trust loopback plus the private
  // ranges: the client address is the first public address from the right.
  // Public addresses are never trusted, so a client cannot spoof its own IP.
  app.set('trust proxy', 'loopback, linklocal, uniquelocal')

  app.use((req, res, next) => {
    const incoming = req.header('x-request-id')
    req.requestId = incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID()
    res.setHeader('x-request-id', req.requestId)
    next()
  })

  app.use(express.json({ limit: '256kb' }))

  const auth =
    deps.auth ??
    createAuthService({
      prisma,
      liveState,
      now,
      appSecret: env.APP_SECRET,
      secureCookies: env.NODE_ENV === 'production',
    })
  const guards = createGuards(auth)
  // Phase 20: owner-only authentication, MFA and console service. Independent
  // from member sessions (dedicated gc_admin cookie + AdminSession rows).
  const admin =
    deps.admin ??
    createAdminService({
      prisma,
      liveState,
      now,
      auth,
      appSecret: env.APP_SECRET,
      secureCookies: env.NODE_ENV === 'production',
    })

  // Resolve the caller (member session / guest identity / anonymous) once per
  // /api request; rotates session tokens, clears stale cookies and marks
  // authenticated responses as non-cacheable (P07.01, P07.04, P07.05).
  app.use('/api', guards.attach())

  app.get('/api/health/live', (req, res) => {
    const body = livenessSchema.parse({
      status: 'ok',
      service: 'api',
      uptimeSeconds: Math.round((performance.now() - startedAt) / 1000),
      requestId: req.requestId,
    })
    res.status(200).json(body)
  })

  app.get('/api/health/ready', async (_req, res) => {
    const [database, live] = await Promise.all([
      pingDatabase(prisma, 2000),
      timed(() => liveState.ping()),
    ])

    const checks: Readiness['checks'] = {
      database: database.ok
        ? { ok: true, latencyMs: database.latencyMs }
        : { ok: false, latencyMs: database.latencyMs, reason: database.reason ?? 'unavailable' },
      liveState: {
        ok: live.ok,
        latencyMs: live.latencyMs,
        driver: liveState.driver,
        ...(live.ok ? {} : { reason: 'live state unreachable' }),
      },
    }

    const ready = checks.database.ok && checks.liveState.ok
    const body = readinessSchema.parse({
      status: ready ? 'ready' : 'not_ready',
      service: 'api',
      checkedAt: now().toISOString(),
      checks,
    })
    res.status(ready ? 200 : 503).json(body)
  })

  // Phase 03 read-only catalog + missing-university request intake.
  app.use('/api/catalog', createCatalogRouter(prisma))

  // Phase 06 registration + Phase 07 login, recovery and one-time guests.
  app.use(
    '/api/auth',
    createAuthRouter({
      prisma,
      auth,
      guards,
      env,
      now,
      minAgeYears: env.SIGNUP_MIN_AGE_YEARS,
      liveState,
    }),
  )

  // Phase 08 dashboard, profiles, appearance/privacy and account settings.
  app.use(
    '/api',
    createProfileRouter({
      prisma,
      auth,
      guards,
      env,
      now,
      minAgeYears: env.SIGNUP_MIN_AGE_YEARS,
    }),
  )

  // Phase 16 private messages, notifications and friend-room invitations.
  // One messaging + invite service pair drives both HTTP and socket pushes.
  const messaging = deps.messaging ?? createMessagingService({ prisma, logger, now })
  const invites = deps.invites ?? createInviteService({ prisma, logger, now, messaging })

  // Phase 10 friends, requests and blocking (Phase 16 adds live notification
  // pushes and cancels open invitations / DM access on block and removal).
  app.use(
    '/api',
    createFriendsRouter({
      prisma,
      auth,
      guards,
      env,
      now,
      messaging,
      invites,
    }),
  )

  // Phase 16: inbox, DM history and read cursors.
  app.use('/api', createMessagesRouter({ prisma, auth, guards, env, now, messaging }))

  // Phase 16: scoped notifications (All activity / Unread, read, dismiss).
  app.use('/api', createNotificationsRouter({ prisma, auth, guards, env, now, messaging }))

  // Phase 16: friend-room invitations (Duo / Squad, accept, decline, cancel).
  app.use('/api', createInvitesRouter({ prisma, auth, guards, env, now, invites }))

  // Phase 17: public Games hub catalogue (readiness comes from the live registry).
  app.use(
    '/api',
    createGamesRouter({
      adapters: deps.gameAdapters ?? createDefaultGameAdapterRegistry(env),
      now,
    }),
  )

  // Phase 13 moderation state and appeal review requests.
  const moderation =
    deps.moderation ??
    createModerationService({
      liveState,
      prisma,
      logger,
      now,
      penaltySeconds: env.MODERATION_PENALTY_SECONDS,
    })
  app.use('/api/moderation', createModerationRouter({ service: moderation, liveState, env }))

  // Phase 15 reports, selected evidence, footer feedback and owner review queues
  // (Phase 20 re-gates the legacy /api/owner queues behind the admin session).
  app.use(
    '/api',
    createSafetyRouter({ prisma, guards, env, liveState, logger, now, messaging, invites, admin }),
  )

  // Phase 21: owner live statistics and analytics built from real live state,
  // durable event rows and source tables (no sample data, no fixtures).
  const analytics =
    deps.analytics ??
    createAnalyticsService({
      prisma,
      liveState,
      logger,
      now,
      ...(deps.metrics ? { metrics: deps.metrics } : {}),
    })

  // Phase 20: owner-only administration API (dedicated short-lived admin session).
  app.use('/api/admin', createAdminRouter({ admin, analytics, env }))

  app.use('/api', (req, _res, next) => {
    next(new ApiError(404, ERROR_CODES.NOT_FOUND, `No API route for ${req.method} ${req.path}`))
  })

  app.use((req, res, _next: NextFunction) => {
    res.status(404).json(errorBody(ERROR_CODES.NOT_FOUND, 'Not found', req.requestId))
  })

  // Central error handler. Unknown errors never leak messages or stacks.
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof ApiError) {
      res
        .status(error.status)
        .json(errorBody(error.code, error.message, req.requestId, error.details))
      return
    }
    if (error instanceof SyntaxError && 'body' in error) {
      res
        .status(400)
        .json(
          errorBody(ERROR_CODES.VALIDATION_ERROR, 'Request body is not valid JSON', req.requestId),
        )
      return
    }
    if (error instanceof Error && error.name === 'PayloadTooLargeError') {
      res
        .status(413)
        .json(errorBody(ERROR_CODES.PAYLOAD_TOO_LARGE, 'Request body is too large', req.requestId))
      return
    }
    // Repository/database integrity failures map to CONFLICT / VALIDATION_ERROR / NOT_FOUND.
    const mapped = toApiError(error)
    if (mapped) {
      res.status(mapped.status).json(errorBody(mapped.code, mapped.message, req.requestId))
      return
    }
    logger.error('unhandled request error', {
      requestId: req.requestId,
      method: req.method,
      path: req.path,
      error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
    })
    res
      .status(500)
      .json(errorBody(ERROR_CODES.INTERNAL_ERROR, 'Something went wrong', req.requestId))
  })

  logger.debug('express app configured', { webOrigin: env.WEB_ORIGIN })
  return app
}
