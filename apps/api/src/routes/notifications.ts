import { Router, type Request, type Response } from 'express'
import {
  ApiError,
  AUTH_WINDOW_SECONDS,
  ERROR_CODES,
  NOTIFICATION_TABS,
  notificationsListResponseSchema,
  notificationsReadAllResponseSchema,
  notificationsUnreadResponseSchema,
  notificationReadResponseSchema,
  paginationQuerySchema,
  type NotificationTab,
  type ServerEnv,
} from '@getconnected/contracts'
import { notificationsRepository, type PrismaClient } from '@getconnected/db'
import type { Guards } from '../auth/guards.js'
import { assertCsrf } from '../auth/http.js'
import type { AuthService } from '../auth/service.js'
import type { MemberIdentity, MessagingService } from '../messaging/service.js'

/**
 * Scoped notification routes (Phase 16, P16.03).
 *
 *   GET    /api/notifications                 All activity / Unread tab (paged)
 *   GET    /api/notifications/unread          unread count only
 *   POST   /api/notifications/:ref/read       mark one read (idempotent)
 *   POST   /api/notifications/read-all        mark every live unread read
 *   DELETE /api/notifications/:ref            dismiss one
 *
 * Member-only, CSRF protected, `no-store`. A notification belongs to exactly
 * one recipient: anything that is not theirs answers 404. Rows are projected
 * to preview-free views (actor badge + action phrase + scoped refs only).
 */
export interface NotificationsRouterOptions {
  prisma: PrismaClient
  auth: AuthService
  guards: Guards
  env: ServerEnv
  now: () => Date
  messaging: MessagingService
}

const NOTIFICATION_READ_LIMIT = 600
const NOTIFICATION_WRITE_LIMIT = 240
const NOTIFICATION_NOT_FOUND = 'Notification not found'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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

export function createNotificationsRouter(options: NotificationsRouterOptions): Router {
  const { prisma, auth, guards, env, messaging } = options
  const now = options.now
  const router = Router()

  router.use('/notifications', (req, _res, next) => {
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

  function notificationRefOf(req: Request): string {
    const ref = req.params.ref
    if (typeof ref !== 'string' || !UUID_PATTERN.test(ref)) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, NOTIFICATION_NOT_FOUND)
    }
    return ref
  }

  // --------------------------------------------------------------------- list

  router.get('/notifications', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'notifications:read',
      principal.userId,
      NOTIFICATION_READ_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const tabRaw = typeof req.query.tab === 'string' ? req.query.tab : 'all'
    if (!(NOTIFICATION_TABS as readonly string[]).includes(tabRaw)) {
      throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Unknown notification tab.')
    }
    const tab = tabRaw as NotificationTab
    const query = paginationQuerySchema.safeParse({
      limit: req.query.limit,
      cursor: req.query.cursor,
    })
    if (!query.success) {
      throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid page request.')
    }
    const page = await notificationsRepository.listNotifications(
      prisma,
      {
        userId: principal.userId,
        tab,
        limit: query.data.limit,
        ...(query.data.cursor ? { cursor: query.data.cursor } : {}),
      },
      now(),
    )
    noStore(res)
    res.status(200).json(
      notificationsListResponseSchema.parse({
        items: page.items.map(notificationsRepository.toNotificationView),
        nextCursor: page.nextCursor,
        unreadCount: page.unreadCount,
      }),
    )
  })

  router.get('/notifications/unread', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'notifications:read',
      principal.userId,
      NOTIFICATION_READ_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const unreadCount = await notificationsRepository.countUnreadNotifications(
      prisma,
      principal.userId,
      now(),
    )
    noStore(res)
    res.status(200).json(notificationsUnreadResponseSchema.parse({ unreadCount }))
  })

  // ------------------------------------------------------------------- mutate

  router.post('/notifications/read-all', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'notifications:write',
      principal.userId,
      NOTIFICATION_WRITE_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const result = await messaging.readAllNotifications(callerOf(principal))
    noStore(res)
    res.status(200).json(notificationsReadAllResponseSchema.parse(result))
  })

  router.post('/notifications/:ref/read', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'notifications:write',
      principal.userId,
      NOTIFICATION_WRITE_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const ref = notificationRefOf(req)
    const notification = await messaging.readNotification(callerOf(principal), ref)
    if (!notification) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, NOTIFICATION_NOT_FOUND)
    }
    const unreadCount = await notificationsRepository.countUnreadNotifications(
      prisma,
      principal.userId,
      now(),
    )
    noStore(res)
    res.status(200).json(notificationReadResponseSchema.parse({ notification, unreadCount }))
  })

  router.delete('/notifications/:ref', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'notifications:write',
      principal.userId,
      NOTIFICATION_WRITE_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const ref = notificationRefOf(req)
    const dismissed = await messaging.dismissNotification(callerOf(principal), ref)
    if (!dismissed) throw new ApiError(404, ERROR_CODES.NOT_FOUND, NOTIFICATION_NOT_FOUND)
    noStore(res)
    res.status(204).end()
  })

  return router
}
