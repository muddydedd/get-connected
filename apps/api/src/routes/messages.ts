import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import {
  ApiError,
  AUTH_WINDOW_SECONDS,
  ERROR_CODES,
  dmConversationResponseSchema,
  dmConversationsResponseSchema,
  dmMessagesResponseSchema,
  dmReadResultSchema,
  dmStartRequestSchema,
  paginationQuerySchema,
  type ServerEnv,
} from '@getconnected/contracts'
import { messagingRepository, type PrismaClient } from '@getconnected/db'
import type { Guards } from '../auth/guards.js'
import { assertCsrf } from '../auth/http.js'
import type { AuthService } from '../auth/service.js'
import type { MemberIdentity, MessagingService } from '../messaging/service.js'

/**
 * Direct message routes (Phase 16, P16.01/P16.02).
 *
 *   GET  /api/conversations                    the caller's inbox + unread total
 *   POST /api/conversations                    open/reuse a DM with accepted friend
 *   GET  /api/conversations/:ref/messages      newest-first history (participants)
 *   POST /api/conversations/:ref/read          advance the caller's read cursor
 *
 * Member-only (guests and visitors get `403 SIGNUP_REQUIRED`), CSRF protected,
 * `no-store`. Every read is scoped to the two participants of the DIRECT
 * conversation: a non-participant gets the same generic 404 as a missing
 * conversation and never learns it exists. Sending messages happens over the
 * socket (`dm:send`), where the shared moderation gate runs first.
 */
export interface MessagesRouterOptions {
  prisma: PrismaClient
  auth: AuthService
  guards: Guards
  env: ServerEnv
  now: () => Date
  messaging: MessagingService
}

const CONVERSATION_READ_LIMIT = 600
const CONVERSATION_WRITE_LIMIT = 120

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CONVERSATION_NOT_FOUND = 'Conversation not found'

const readBodySchema = z.object({ lastReadMessageRef: z.string().uuid().optional() }).strict()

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

export function createMessagesRouter(options: MessagesRouterOptions): Router {
  const { prisma, auth, guards, env, messaging } = options
  const now = options.now
  const router = Router()

  router.use('/conversations', (req, _res, next) => {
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

  function conversationRefOf(req: Request): string {
    const ref = req.params.ref
    if (typeof ref !== 'string' || !UUID_PATTERN.test(ref)) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, CONVERSATION_NOT_FOUND)
    }
    return ref
  }

  // -------------------------------------------------------------------- inbox

  router.get('/conversations', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle('dm:read', principal.userId, CONVERSATION_READ_LIMIT, AUTH_WINDOW_SECONDS)
    const inbox = await messaging.listInbox(callerOf(principal))
    noStore(res)
    res.status(200).json(dmConversationsResponseSchema.parse(inbox))
  })

  router.post('/conversations', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle('dm:write', principal.userId, CONVERSATION_WRITE_LIMIT, AUTH_WINDOW_SECONDS)
    const parsed = dmStartRequestSchema.safeParse(req.body)
    if (!parsed.success) {
      throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Choose a friend to message.', {
        issues: issuesOf(parsed.error.issues),
      })
    }
    const conversation = await messaging.openConversation(
      callerOf(principal),
      parsed.data.memberRef,
    )
    if (!conversation) {
      // Same answer whether there is no friendship or a block either way.
      throw new ApiError(403, ERROR_CODES.FORBIDDEN, 'You can only message accepted friends.')
    }
    noStore(res)
    res.status(200).json(dmConversationResponseSchema.parse({ conversation }))
  })

  // ------------------------------------------------------------------ history

  router.get('/conversations/:ref/messages', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle('dm:read', principal.userId, CONVERSATION_READ_LIMIT, AUTH_WINDOW_SECONDS)
    const ref = conversationRefOf(req)
    const query = paginationQuerySchema.safeParse({
      limit: req.query.limit,
      cursor: req.query.cursor,
    })
    if (!query.success) {
      throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid page request.', {
        issues: issuesOf(query.error.issues),
      })
    }
    const access = await messagingRepository.conversationAccess(prisma, {
      conversationRef: ref,
      userId: principal.userId,
    })
    if (!access) throw new ApiError(404, ERROR_CODES.NOT_FOUND, CONVERSATION_NOT_FOUND)
    const [summary, page] = await Promise.all([
      messagingRepository.getConversationSummaryForMember(
        prisma,
        { conversationRef: ref, userId: principal.userId },
        now(),
      ),
      messagingRepository.listConversationMessages(prisma, access.conversationId, query.data),
    ])
    if (!summary) throw new ApiError(404, ERROR_CODES.NOT_FOUND, CONVERSATION_NOT_FOUND)
    noStore(res)
    res.status(200).json(
      dmMessagesResponseSchema.parse({
        conversation: summary,
        items: page.items.map((row) =>
          messagingRepository.toDmMessage(row, ref, principal.user.publicRef),
        ),
        nextCursor: page.nextCursor,
      }),
    )
  })

  // --------------------------------------------------------------- read cursor

  router.post('/conversations/:ref/read', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle('dm:write', principal.userId, CONVERSATION_WRITE_LIMIT, AUTH_WINDOW_SECONDS)
    const ref = conversationRefOf(req)
    const parsed = readBodySchema.safeParse(req.body ?? {})
    if (!parsed.success) {
      throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid read receipt.', {
        issues: issuesOf(parsed.error.issues),
      })
    }
    const result = await messaging.markConversationRead({
      caller: callerOf(principal),
      conversationRef: ref,
      ...(parsed.data.lastReadMessageRef
        ? { lastReadMessageRef: parsed.data.lastReadMessageRef }
        : {}),
    })
    if (!result) throw new ApiError(404, ERROR_CODES.NOT_FOUND, CONVERSATION_NOT_FOUND)
    noStore(res)
    res.status(200).json(dmReadResultSchema.parse({ conversationRef: ref, ...result }))
  })

  return router
}
