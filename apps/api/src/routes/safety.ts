import { createHash } from 'node:crypto'
import { Router, type NextFunction, type Request, type Response } from 'express'
import { z } from 'zod'
import {
  ADMIN_SESSION_REQUIRED_MESSAGE,
  ApiError,
  AUTH_WINDOW_SECONDS,
  ERROR_CODES,
  LIVE_TTL_SECONDS,
  feedbackCreateRequestSchema,
  feedbackReceiptSchema,
  guestBlockRequestSchema,
  guestBlockResponseSchema,
  liveKeys,
  ownerFeedbackListSchema,
  ownerFeedbackResponseSchema,
  ownerFeedbackTransitionRequestSchema,
  ownerQueueQuerySchema,
  ownerReportListSchema,
  ownerReportResponseSchema,
  ownerReportTransitionRequestSchema,
  reportCreateRequestSchema,
  reportReceiptSchema,
  roomMemberSchema,
  roomMessageEventSchema,
  type RoomMember,
  type ServerEnv,
} from '@getconnected/contracts'
import {
  friendsRepository,
  isGuestRef,
  messagingRepository,
  profileSettingsRepository,
  safetyRepository,
  type PrismaClient,
} from '@getconnected/db'
import type { AdminService } from '../admin/service.js'
import { parseCookies } from '../auth/cookies.js'
import type { Guards } from '../auth/guards.js'
import { assertCsrf } from '../auth/http.js'
import type { InviteService } from '../invites/service.js'
import type { LiveState } from '../live-state.js'
import type { MessagingService } from '../messaging/service.js'
import type { Logger } from '../logger.js'
import { emitBlockCreated } from '../realtime/room-separation.js'
import { createOwnerReviewService } from '../safety/owner-review.js'
import { createGuestBlockStore } from '../social/guest-blocks.js'

/**
 * Reporting, evidence, browser blocks and owner review routes (Phase 15).
 *
 *   POST /api/reports                          file a report about a room participant
 *   POST /api/feedback                         private footer feedback (screen 27)
 *   POST /api/safety/guest-block               guest browser blocks a member
 *   GET  /api/owner/reports[...]               owner-only review queue (P15.03)
 *   GET  /api/owner/feedback[...]              owner-only feedback queue (P15.04)
 *
 * The reporter/author always comes from the server session or opaque browser
 * reference, never from the body. Report evidence is verified against the
 * temporary room chat buffer (only messages the reporter could see, sent by
 * the reported person) and only the selected messages are copied into the
 * durable Evidence rows. Nothing here is readable by ordinary members, guests
 * or anonymous visitors.
 */
export interface SafetyRouterOptions {
  prisma: PrismaClient
  guards: Guards
  env: ServerEnv
  liveState: LiveState
  logger: Logger
  now: () => Date
  /** Phase 16: DM report context + invite/DM side effects of a report block. */
  messaging?: MessagingService
  invites?: InviteService
  /** Phase 20: legacy owner queues are gated by the dedicated admin session. */
  admin?: AdminService
}

/** Reports a single principal may file per auth window (abuse throttle). */
const REPORT_RATE_LIMIT = 10
/** Feedback submissions per principal per auth window. */
const FEEDBACK_RATE_LIMIT = 5
/** Guest browser block changes per browser reference per auth window. */
const GUEST_BLOCK_RATE_LIMIT = 60

function issuesOf(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) {
  return issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message }))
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

function sameMember(a: RoomMember, b: RoomMember): boolean {
  if (a.kind === 'member' && b.kind === 'member') return a.publicRef === b.publicRef
  if (a.kind === 'guest' && b.kind === 'guest') return a.guestId === b.guestId
  return false
}

const roomReferenceSchema = z.object({
  roomId: z.string().min(1),
  members: z.array(z.object({ principalRef: z.string().min(1), view: roomMemberSchema })),
})
const roomChatBufferSchema = z.object({ messages: z.array(roomMessageEventSchema) })

function parseJson<T>(schema: z.ZodType<T>, raw: string | null): T | null {
  if (raw === null) return null
  try {
    const parsed = schema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function createSafetyRouter(options: SafetyRouterOptions): Router {
  const { prisma, env, liveState, logger } = options
  const now = options.now
  const router = Router()
  const guestBlocks = createGuestBlockStore(liveState)
  const ownerReview = createOwnerReviewService({ prisma })

  // Phase 20: the P15 owner queues remain for continuity but no longer accept
  // an ordinary member session with role OWNER; only a live gc_admin session
  // (password + MFA backed) may read or transition them.
  const requireAdminSession = async (req: Request, res: Response, next: NextFunction) => {
    const principal = options.admin
      ? await options.admin.resolve(parseCookies(req.headers.cookie))
      : null
    if (!principal) {
      throw new ApiError(401, ERROR_CODES.UNAUTHORIZED, ADMIN_SESSION_REQUIRED_MESSAGE)
    }
    res.locals.ownerAdmin = principal
    next()
  }
  const ownerUserId = (res: Response): string =>
    (res.locals.ownerAdmin as { userId: string }).userId

  // Trusted-origin + CSRF gate for every state-changing call below (safe
  // methods pass straight through inside assertCsrf).
  router.use(['/reports', '/feedback', '/safety', '/owner'], (req, _res, next) => {
    assertCsrf(req, env)
    next()
  })

  async function throttle(
    bucket: string,
    ref: string,
    limit: number,
    message: string,
  ): Promise<void> {
    const key = liveKeys.rateLimit(bucket, ref)
    const count = await liveState.incr(key, AUTH_WINDOW_SECONDS)
    if (count > limit) {
      const ttl = await liveState.ttl(key)
      throw new ApiError(429, ERROR_CODES.RATE_LIMITED, message, {
        retryAfterSeconds: Math.max(1, ttl > 0 ? ttl : AUTH_WINDOW_SECONDS),
      })
    }
  }

  // ------------------------------------------------------------------ Reports

  router.post('/reports', async (req, res) => {
    const principal = req.principal ?? { kind: 'anonymous' as const }
    if (principal.kind === 'anonymous') {
      throw new ApiError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Join a room as a guest or sign in to report someone.',
      )
    }
    const body = parseBody(
      reportCreateRequestSchema,
      req.body,
      'Check the report form and try again.',
    )

    // Reporter identity comes only from the authenticated context.
    const reporterRef =
      principal.kind === 'member' ? `m:${principal.userId}` : `b:${req.browserRef}`
    const principalRef =
      principal.kind === 'member' ? `m:${principal.userId}` : `g:${principal.guestId}`
    if (principal.kind === 'guest' && !isGuestRef(req.browserRef)) {
      throw new ApiError(403, ERROR_CODES.FORBIDDEN, 'Start a guest session to send a report.')
    }

    await throttle(
      'report',
      reporterRef,
      REPORT_RATE_LIMIT,
      'You have sent several reports already. Please try again a little later.',
    )

    // Idempotent retry of the same dialog submission replays the first receipt.
    const dedupeKey = `r:${reporterRef}:${body.submissionId}`
    const replay = await safetyRepository.findReportByDedupeKey(prisma, dedupeKey)
    if (replay) {
      noStore(res)
      res.status(200).json(
        reportReceiptSchema.parse({
          publicRef: replay.publicRef,
          status: replay.status,
          category: replay.category,
          evidenceCount: replay.evidenceCount,
          createdAt: replay.createdAt.toISOString(),
          duplicate: true,
          blocked: false,
        }),
      )
      return
    }

    // Locate the room the report is filed from: the live room record, or the
    // short-lived recent-room reference once the room has closed.
    let room = parseJson(roomReferenceSchema, await liveState.get(liveKeys.room(body.roomId)))
    if (!room) {
      const recent = parseJson(
        roomReferenceSchema,
        await liveState.get(liveKeys.recentRoom(principalRef)),
      )
      if (recent && recent.roomId === body.roomId) room = recent
    }
    // Phase 16: a member can also report the other participant of a DIRECT
    // conversation they belong to (`roomId` = conversation public ref). The
    // same report pipeline, owner queue, dedupe and block rules apply.
    let dmContext: { conversationId: string; otherUserId: string } | null = null
    if (!room && principal.kind === 'member') {
      const access = await messagingRepository.conversationAccess(prisma, {
        conversationRef: body.roomId,
        userId: principal.userId,
      })
      if (access) {
        dmContext = {
          conversationId: access.conversationId,
          otherUserId: access.otherUserId,
        }
      }
    }
    if (!room && !dmContext) {
      throw new ApiError(
        404,
        ERROR_CODES.NOT_FOUND,
        'That room is no longer available to report from.',
        { reason: 'ROOM_UNAVAILABLE' },
      )
    }
    let targetView: RoomMember
    if (dmContext) {
      if (body.target.kind !== 'member') {
        throw new ApiError(403, ERROR_CODES.FORBIDDEN, 'That person is not in this conversation.', {
          reason: 'TARGET_NOT_ELIGIBLE',
        })
      }
      const other = await prisma.user.findUnique({
        where: { id: dmContext.otherUserId },
        select: {
          id: true,
          publicRef: true,
          nickname: true,
          tag: true,
          profile: { select: { avatarKey: true } },
        },
      })
      if (!other || other.publicRef !== body.target.ref) {
        throw new ApiError(403, ERROR_CODES.FORBIDDEN, 'That person is not in this conversation.', {
          reason: 'TARGET_NOT_ELIGIBLE',
        })
      }
      targetView = {
        kind: 'member',
        publicRef: other.publicRef,
        nickname: other.nickname,
        avatarKey: other.profile?.avatarKey ?? 'av-01',
        tag: other.tag,
        university: null,
        gender: null,
      }
    } else {
      const liveRoom = room!
      if (!liveRoom.members.some((member) => member.principalRef === principalRef)) {
        throw new ApiError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Only someone who was in that room can report from it.',
          { reason: 'NOT_A_PARTICIPANT' },
        )
      }
      const target = liveRoom.members.find(
        (member) =>
          member.principalRef !== principalRef &&
          member.view.kind === body.target.kind &&
          (member.view.kind === 'member'
            ? member.view.publicRef === body.target.ref
            : member.view.guestId === body.target.ref),
      )
      if (!target) {
        throw new ApiError(403, ERROR_CODES.FORBIDDEN, 'That person is not in this room.', {
          reason: 'TARGET_NOT_ELIGIBLE',
        })
      }
      targetView = target.view
    }

    // Duplicate submission guard: one open report per reporter/target pair
    // within the short recent-room window, even with a fresh submission id.
    const pairKey = liveKeys.rateLimit(
      'report-pair',
      `${reporterRef}|${body.target.kind}:${body.target.ref}`,
    )
    const claimed = await liveState.setIfAbsent(pairKey, body.roomId, LIVE_TTL_SECONDS.recentRoom)
    if (!claimed) {
      throw new ApiError(
        409,
        ERROR_CODES.DUPLICATE_SUBMISSION,
        'You already reported this person recently. The team has your earlier report.',
      )
    }

    try {
      // Evidence verification (P15.02): every selected message must still be
      // in the temporary room buffer and must have been sent by the reported
      // person, so a reporter can never attach someone else's words.
      const evidence: Array<{ kind: 'MESSAGE_REF'; content: string; sourceRef: string }> = []
      if (body.evidence.length > 0 && dmContext) {
        // Durable conversation evidence: only messages the other participant
        // actually sent in THIS conversation can be attached.
        const invalidIds: string[] = []
        for (const item of body.evidence) {
          const message = await prisma.message.findFirst({
            where: {
              publicRef: item.messageId,
              conversationId: dmContext.conversationId,
              senderId: dmContext.otherUserId,
              kind: 'TEXT',
            },
            select: { publicRef: true, body: true },
          })
          if (!message) {
            invalidIds.push(item.messageId)
            continue
          }
          evidence.push({
            kind: 'MESSAGE_REF',
            content: message.body,
            sourceRef: `msg:${message.publicRef}`,
          })
        }
        if (invalidIds.length > 0) {
          throw new ApiError(
            400,
            ERROR_CODES.EVIDENCE_INVALID,
            'Only messages from the person you are reporting, still visible in this conversation, can be added as evidence.',
            { reason: 'EVIDENCE_INVALID', messageIds: invalidIds },
          )
        }
      } else if (body.evidence.length > 0) {
        const buffer = parseJson(
          roomChatBufferSchema,
          await liveState.get(liveKeys.roomChat(body.roomId)),
        )
        if (!buffer) {
          throw new ApiError(
            410,
            ERROR_CODES.EVIDENCE_EXPIRED,
            'The chat from that room is no longer available. You can still send the report without the message.',
            { reason: 'EVIDENCE_EXPIRED' },
          )
        }
        const invalidIds: string[] = []
        for (const item of body.evidence) {
          const message = buffer.messages.find((entry) => entry.messageId === item.messageId)
          if (!message || !sameMember(message.sender, targetView)) {
            invalidIds.push(item.messageId)
            continue
          }
          evidence.push({
            kind: 'MESSAGE_REF',
            content: message.body,
            sourceRef: `msg:${message.messageId}`,
          })
        }
        if (invalidIds.length > 0) {
          throw new ApiError(
            400,
            ERROR_CODES.EVIDENCE_INVALID,
            'Only messages from the person you are reporting, still visible in this room, can be added as evidence.',
            { reason: 'EVIDENCE_INVALID', messageIds: invalidIds },
          )
        }
      }

      // Bind the durable target identity: members by internal user id resolved
      // from their public ref; guests only by their opaque guest id.
      let targetUserId: string | null = dmContext ? dmContext.otherUserId : null
      if (!dmContext && targetView.kind === 'member') {
        const account = await profileSettingsRepository.resolveProfileRef(
          prisma,
          targetView.publicRef,
        )
        if (!account) {
          throw new ApiError(409, ERROR_CODES.CONFLICT, 'That account is no longer available.')
        }
        targetUserId = account.id
      }

      let saved: safetyRepository.ReportRef
      try {
        saved = await safetyRepository.createReport(prisma, {
          reporterUserId: principal.kind === 'member' ? principal.userId : null,
          reporterGuestRef: principal.kind === 'guest' ? req.browserRef : null,
          targetType: targetView.kind === 'member' ? 'MEMBER' : 'GUEST',
          targetUserId,
          targetGuestRef: targetView.kind === 'guest' ? targetView.guestId : null,
          targetRef: targetView.kind === 'member' ? targetView.publicRef : targetView.guestId,
          category: body.category,
          description: body.reason,
          evidence,
          roomRef: body.roomId,
          dedupeKey,
        })
      } catch (error) {
        // Concurrent retry of the same submission: replay the stored report.
        if (
          error instanceof Error &&
          'kind' in error &&
          (error as { kind?: unknown }).kind === 'UNIQUE_VIOLATION'
        ) {
          const existing = await safetyRepository.findReportByDedupeKey(prisma, dedupeKey)
          if (existing) {
            noStore(res)
            res.status(200).json(
              reportReceiptSchema.parse({
                publicRef: existing.publicRef,
                status: existing.status,
                category: existing.category,
                evidenceCount: existing.evidenceCount,
                createdAt: existing.createdAt.toISOString(),
                duplicate: true,
                blocked: false,
              }),
            )
            return
          }
        }
        throw error
      }

      // Optional immediate block (P15.01/P15.03). Accounts are blocked through
      // the durable block table (which also separates them from any live room);
      // a guest browser blocks a member in its live-state list. Guests cannot
      // be blocked persistently: the room simply ends when the reporter leaves.
      let blocked = false
      if (body.block) {
        try {
          if (principal.kind === 'member' && targetView.kind === 'member' && targetUserId) {
            await friendsRepository.blockMember(
              prisma,
              { blockerId: principal.userId, blockedId: targetUserId },
              now(),
            )
            // Phase 16: a block filed from a report also closes open invites
            // between the pair and flips both DM rows to read-only.
            await options.invites?.cancelForPair(principal.userId, targetUserId)
            await options.messaging?.publishAccessChangeForPair(
              { userId: principal.userId, publicRef: principal.user.publicRef },
              { userId: targetUserId, publicRef: targetView.publicRef },
            )
            emitBlockCreated({
              blocker: { userId: principal.userId, publicRef: principal.user.publicRef },
              blocked: { userId: targetUserId, publicRef: targetView.publicRef },
            })
            blocked = true
          } else if (principal.kind === 'guest' && targetView.kind === 'member') {
            await guestBlocks.add(req.browserRef, targetView.publicRef)
            blocked = true
          }
        } catch (error) {
          logger.warn('report block failed', {
            requestId: req.requestId,
            error:
              error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
          })
        }
      }

      noStore(res)
      res.status(201).json(
        reportReceiptSchema.parse({
          publicRef: saved.publicRef,
          status: saved.status,
          category: saved.category,
          evidenceCount: saved.evidenceCount,
          createdAt: saved.createdAt.toISOString(),
          duplicate: false,
          blocked,
        }),
      )
    } catch (error) {
      // Nothing durable was stored: release the pair guard so the person can
      // fix the form and submit again.
      await liveState.del(pairKey).catch(() => undefined)
      throw error
    }
  })

  // ----------------------------------------------------------------- Feedback

  router.post('/feedback', async (req, res) => {
    const principal = req.principal ?? { kind: 'anonymous' as const }
    const body = parseBody(
      feedbackCreateRequestSchema,
      req.body,
      'Check the feedback form and try again.',
    )
    const authorRef =
      principal.kind === 'member'
        ? `m:${principal.userId}`
        : principal.kind === 'guest'
          ? `g:${principal.guestId}`
          : `b:${req.browserRef}`
    if (
      (principal.kind === 'guest' || principal.kind === 'anonymous') &&
      !isGuestRef(req.browserRef)
    ) {
      throw new ApiError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'This browser cannot send feedback right now.',
      )
    }

    await throttle(
      'feedback',
      authorRef,
      FEEDBACK_RATE_LIMIT,
      'You have sent several notes already. Please try again a little later.',
    )

    const dedupeKey = `f:${authorRef}:${body.submissionId}`
    const replay = await safetyRepository.findFeedbackByDedupeKey(prisma, dedupeKey)
    if (replay) {
      noStore(res)
      res.status(200).json(
        feedbackReceiptSchema.parse({
          publicRef: replay.publicRef,
          status: replay.status,
          rating: replay.rating ?? body.rating,
          category: replay.category,
          createdAt: replay.createdAt.toISOString(),
          duplicate: true,
        }),
      )
      return
    }

    // Spam protection: identical feedback text from the same author inside a
    // short window counts as the same message even with a new submission id.
    const bodyHash = createHash('sha256').update(body.body).digest('hex').slice(0, 32)
    const sameKey = liveKeys.rateLimit('feedback-same', `${authorRef}|${bodyHash}`)
    const claimed = await liveState.setIfAbsent(sameKey, '1', LIVE_TTL_SECONDS.recentRoom)
    if (!claimed) {
      throw new ApiError(
        409,
        ERROR_CODES.DUPLICATE_SUBMISSION,
        'We already received this feedback. Thank you!',
      )
    }

    try {
      let saved: safetyRepository.FeedbackRef
      try {
        saved = await safetyRepository.submitFeedback(prisma, {
          userId: principal.kind === 'member' ? principal.userId : null,
          // Guest and anonymous feedback keep only the opaque browser reference.
          guestRef: principal.kind === 'member' ? null : req.browserRef,
          nickname: body.nickname && body.nickname.length > 0 ? body.nickname : null,
          rating: body.rating,
          category: body.category,
          body: body.body,
          dedupeKey,
        })
      } catch (error) {
        if (
          error instanceof Error &&
          'kind' in error &&
          (error as { kind?: unknown }).kind === 'UNIQUE_VIOLATION'
        ) {
          const existing = await safetyRepository.findFeedbackByDedupeKey(prisma, dedupeKey)
          if (existing) {
            noStore(res)
            res.status(200).json(
              feedbackReceiptSchema.parse({
                publicRef: existing.publicRef,
                status: existing.status,
                rating: existing.rating ?? body.rating,
                category: existing.category,
                createdAt: existing.createdAt.toISOString(),
                duplicate: true,
              }),
            )
            return
          }
        }
        throw error
      }
      noStore(res)
      res.status(201).json(
        feedbackReceiptSchema.parse({
          publicRef: saved.publicRef,
          status: saved.status,
          rating: saved.rating ?? body.rating,
          category: saved.category,
          createdAt: saved.createdAt.toISOString(),
          duplicate: false,
        }),
      )
    } catch (error) {
      await liveState.del(sameKey).catch(() => undefined)
      throw error
    }
  })

  // ------------------------------------------------------- Guest browser block

  router.post('/safety/guest-block', async (req, res) => {
    const principal = req.principal ?? { kind: 'anonymous' as const }
    if (principal.kind !== 'guest') {
      throw new ApiError(
        403,
        ERROR_CODES.FORBIDDEN,
        principal.kind === 'member'
          ? 'Signed-in members block accounts from their account settings.'
          : 'Start a guest session to block someone.',
      )
    }
    await throttle(
      'guest-block',
      `b:${req.browserRef}`,
      GUEST_BLOCK_RATE_LIMIT,
      'Too many block changes. Try again later.',
    )
    const body = parseBody(guestBlockRequestSchema, req.body, 'Choose a member to block.')
    const target = await profileSettingsRepository.resolveProfileRef(prisma, body.ref)
    if (!target) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Member not found')
    await guestBlocks.add(req.browserRef, target.publicRef)
    noStore(res)
    res
      .status(200)
      .json(guestBlockResponseSchema.parse({ blocked: true, publicRef: target.publicRef }))
  })

  // ------------------------------------------------------------ Owner review

  function parseQueueQuery(req: Request) {
    // Query values arrive as strings (or arrays when repeated); only the first
    // string of each key is considered, then validated by the shared schema.
    const source: Record<string, string> = {}
    for (const key of ['status', 'category', 'limit', 'cursor'] as const) {
      const value = req.query[key]
      if (typeof value === 'string' && value.length > 0) source[key] = value
    }
    return parseBody(ownerQueueQuerySchema, source, 'Check the queue filters and try again.')
  }

  router.get('/owner/reports', requireAdminSession, async (req, res) => {
    const list = await ownerReview.listReports(parseQueueQuery(req))
    noStore(res)
    res.status(200).json(ownerReportListSchema.parse(list))
  })

  router.get('/owner/reports/:ref', requireAdminSession, async (req, res) => {
    const ref = req.params.ref
    const report = typeof ref === 'string' ? await ownerReview.getReport(ref) : null
    if (!report) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Report not found')
    noStore(res)
    res.status(200).json(ownerReportResponseSchema.parse({ report }))
  })

  router.post('/owner/reports/:ref/transition', requireAdminSession, async (req, res) => {
    const ref = req.params.ref
    if (typeof ref !== 'string' || ref.length === 0 || ref.length > 64) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Report not found')
    }
    const body = parseBody(
      ownerReportTransitionRequestSchema,
      req.body,
      'Choose a valid review status.',
    )
    const report = await ownerReview.transitionReport({
      reportPublicRef: ref,
      reviewerUserId: ownerUserId(res),
      status: body.status,
      ...(body.ownerNotes !== undefined ? { ownerNotes: body.ownerNotes } : {}),
    })
    noStore(res)
    res.status(200).json(ownerReportResponseSchema.parse({ report }))
  })

  router.get('/owner/feedback', requireAdminSession, async (req, res) => {
    const list = await ownerReview.listFeedback(parseQueueQuery(req))
    noStore(res)
    res.status(200).json(ownerFeedbackListSchema.parse(list))
  })

  router.get('/owner/feedback/:ref', requireAdminSession, async (req, res) => {
    const ref = req.params.ref
    const feedback = typeof ref === 'string' ? await ownerReview.getFeedback(ref) : null
    if (!feedback) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Feedback not found')
    noStore(res)
    res.status(200).json(ownerFeedbackResponseSchema.parse({ feedback }))
  })

  router.post('/owner/feedback/:ref/transition', requireAdminSession, async (req, res) => {
    const ref = req.params.ref
    if (typeof ref !== 'string' || ref.length === 0 || ref.length > 64) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Feedback not found')
    }
    const body = parseBody(
      ownerFeedbackTransitionRequestSchema,
      req.body,
      'Choose a valid review status.',
    )
    const feedback = await ownerReview.transitionFeedback({
      feedbackPublicRef: ref,
      reviewerUserId: ownerUserId(res),
      status: body.status,
    })
    noStore(res)
    res.status(200).json(ownerFeedbackResponseSchema.parse({ feedback }))
  })

  return router
}
