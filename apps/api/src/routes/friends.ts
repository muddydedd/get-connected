import { Router, type Request, type Response } from 'express'
import type { z } from 'zod'
import {
  ApiError,
  AUTH_WINDOW_SECONDS,
  ERROR_CODES,
  FRIEND_LOOKUP_NOT_FOUND,
  blockCreateRequestSchema,
  friendActionResponseSchema,
  friendHandleRequestSchema,
  friendLookupResponseSchema,
  friendsOverviewSchema,
  sendFriendRequestResponseSchema,
  type NotificationType,
  type ServerEnv,
} from '@getconnected/contracts'
import {
  friendsRepository,
  notificationsRepository,
  profileSettingsRepository,
  type PrismaClient,
} from '@getconnected/db'
import type { Guards } from '../auth/guards.js'
import { assertCsrf } from '../auth/http.js'
import type { AuthService } from '../auth/service.js'
import type { InviteService } from '../invites/service.js'
import type { MemberIdentity, MessagingService } from '../messaging/service.js'
import { emitToMember } from '../realtime/member-bridge.js'
import { emitBlockCreated } from '../realtime/room-separation.js'

/**
 * Friends, requests and blocking routes (Phase 10: P10.01-P10.03).
 *
 *   GET    /api/friends                         three-tab overview for the caller
 *   POST   /api/friends/lookup                  exact full-handle preview
 *   POST   /api/friends/requests                send by full handle (crossed -> accepted)
 *   POST   /api/friends/requests/:id/accept     receiver accepts
 *   POST   /api/friends/requests/:id/decline    receiver declines
 *   DELETE /api/friends/requests/:id            sender cancels an outgoing request
 *   DELETE /api/friends/:ref                    remove a friend (public ref)
 *   POST   /api/blocks                          block a member by public ref
 *   DELETE /api/blocks/:ref                     unblock a member you blocked
 *
 * Every route is member-only: guests and anonymous visitors receive
 * `403 SIGNUP_REQUIRED` from the guard (the web client turns that into the
 * signup dialog). The caller always comes from the server session, never from
 * the body. Every mutation passes the trusted-origin + CSRF gate, every
 * response is `no-store`, lookups and sends are throttled to limit account
 * enumeration, and a block is never revealed to the blocked member: lookup,
 * send and unknown targets all answer with `FRIEND_LOOKUP_NOT_FOUND`.
 */
export interface FriendsRouterOptions {
  prisma: PrismaClient
  auth: AuthService
  guards: Guards
  env: ServerEnv
  now: () => Date
  /** Phase 16: live notification push + DM access updates (optional in tests). */
  messaging?: MessagingService
  /** Phase 16: cancels open friend-room invitations on block/unfriend. */
  invites?: InviteService
}

/** Overview reads allowed per member per auth window. */
const FRIEND_READ_LIMIT = 240
/** Exact-handle lookups per member per auth window (enumeration limit). */
const FRIEND_LOOKUP_LIMIT = 30
/** Requests sent per member per auth window. */
const FRIEND_SEND_LIMIT = 30
/** Accept/decline/cancel calls per member per auth window. */
const FRIEND_RESPOND_LIMIT = 120
/** Block/unblock/remove calls per member per auth window. */
const FRIEND_GRAPH_WRITE_LIMIT = 60

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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

export function createFriendsRouter(options: FriendsRouterOptions): Router {
  const { prisma, auth, guards, env, messaging, invites } = options
  const now = options.now
  const router = Router()

  // Trusted-origin + CSRF gate for every state-changing friends/blocks call.
  // Scoped to this router's prefixes so unknown /api paths still 404.
  router.use(['/friends', '/blocks'], (req, _res, next) => {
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

  function identityOfPrincipal(principal: MemberPrincipal): MemberIdentity {
    return { userId: principal.userId, publicRef: principal.user.publicRef }
  }

  /**
   * Phase 16 (P16.03): the repository writes the notification inside the same
   * transaction as the friend change. Push that stored row to the recipient's
   * live sockets and refresh their unread count; a push failure never fails
   * the HTTP response.
   */
  async function pushStoredNotification(
    recipient: MemberIdentity,
    where: { actorId: string; type: NotificationType },
  ): Promise<void> {
    if (!messaging) return
    try {
      const row = await prisma.notification.findFirst({
        where: {
          userId: recipient.userId,
          actorId: where.actorId,
          type: where.type,
          readAt: null,
          dismissedAt: null,
        },
        orderBy: { createdAt: 'desc' },
        select: { publicRef: true },
      })
      if (!row) return
      const full = await notificationsRepository.getNotificationByRef(prisma, {
        userId: recipient.userId,
        publicRef: row.publicRef,
      })
      if (!full) return
      emitToMember(
        recipient.publicRef,
        'notification:new',
        notificationsRepository.toNotificationView(full),
      )
      await messaging.pushUnreadCount(recipient)
    } catch {
      // Live push is best-effort; the notification row is already durable.
    }
  }

  // ------------------------------------------------------------------ Overview

  router.get('/friends', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle('friends:read', principal.userId, FRIEND_READ_LIMIT, AUTH_WINDOW_SECONDS)
    const overview = await friendsRepository.listFriendsOverview(prisma, principal.userId, now())
    noStore(res)
    res.status(200).json(friendsOverviewSchema.parse(overview))
  })

  // ------------------------------------------------------------------ Exact handle lookup

  router.post('/friends/lookup', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'friends:lookup',
      principal.userId,
      FRIEND_LOOKUP_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const body = parseBody(
      friendHandleRequestSchema,
      req.body,
      'Enter a full account ID like Name#TAG.',
    )
    const found = await friendsRepository.lookupFriendByHandle(
      prisma,
      principal.userId,
      body.handle,
      now(),
    )
    if (!found) throw new ApiError(404, ERROR_CODES.NOT_FOUND, FRIEND_LOOKUP_NOT_FOUND)
    noStore(res)
    res.status(200).json(friendLookupResponseSchema.parse(found))
  })

  // ------------------------------------------------------------------ Sending requests

  router.post('/friends/requests', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle('friends:send', principal.userId, FRIEND_SEND_LIMIT, AUTH_WINDOW_SECONDS)
    const body = parseBody(
      friendHandleRequestSchema,
      req.body,
      'Enter a full account ID like Name#TAG.',
    )
    const result = await friendsRepository.sendFriendRequestByHandle(
      prisma,
      { senderId: principal.userId, handle: body.handle },
      now(),
    )
    // Phase 16 (P16.03): push the stored FRIEND_REQUEST / FRIEND_ACCEPTED
    // notification (crossed invitation) live to the other member's devices.
    try {
      const target = await friendsRepository.lookupFriendByHandle(
        prisma,
        principal.userId,
        body.handle,
        now(),
      )
      if (target) {
        const resolved = await profileSettingsRepository.resolveProfileRef(
          prisma,
          target.member.publicRef,
        )
        if (resolved && resolved.id !== principal.userId) {
          await pushStoredNotification(
            { userId: resolved.id, publicRef: target.member.publicRef },
            {
              actorId: principal.userId,
              type: result.outcome === 'ACCEPTED' ? 'FRIEND_ACCEPTED' : 'FRIEND_REQUEST',
            },
          )
          if (result.outcome === 'ACCEPTED') {
            await messaging?.publishAccessChangeForPair(identityOfPrincipal(principal), {
              userId: resolved.id,
              publicRef: target.member.publicRef,
            })
          }
        }
      }
    } catch {
      // Notification fan-out never fails the stored friend request.
    }
    noStore(res)
    res.status(200).json(
      sendFriendRequestResponseSchema.parse({
        outcome: result.outcome,
        overview: result.overview,
      }),
    )
  })

  // ------------------------------------------------------------------ Responding / cancelling

  function requestIdOf(req: Request): string {
    const id = req.params.id
    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Friend request not found')
    }
    return id
  }

  router.post('/friends/requests/:id/accept', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'friends:respond',
      principal.userId,
      FRIEND_RESPOND_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const requestId = requestIdOf(req)
    const pending = await prisma.friendRequest.findUnique({
      where: { id: requestId },
      select: { senderId: true, receiverId: true, status: true },
    })
    const overview = await friendsRepository.acceptRequest(
      prisma,
      { requestId, receiverId: principal.userId },
      now(),
    )
    // Phase 16: tell the requester's live sockets, and flip any existing DM
    // row back to "can send" for the new pair of friends.
    if (pending && pending.receiverId === principal.userId) {
      try {
        const sender = await messaging?.identityOf(pending.senderId)
        if (sender) {
          await pushStoredNotification(sender, {
            actorId: principal.userId,
            type: 'FRIEND_ACCEPTED',
          })
          await messaging?.publishAccessChangeForPair(identityOfPrincipal(principal), sender)
        }
        // Accepting settled the caller's own "friend request" prompt.
        await messaging?.pushUnreadCount(identityOfPrincipal(principal)).catch(() => undefined)
      } catch {
        // Notification fan-out never fails the stored acceptance.
      }
    }
    noStore(res)
    res.status(200).json(friendActionResponseSchema.parse({ action: 'ACCEPTED', overview }))
  })

  router.post('/friends/requests/:id/decline', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'friends:respond',
      principal.userId,
      FRIEND_RESPOND_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const overview = await friendsRepository.declineRequest(
      prisma,
      { requestId: requestIdOf(req), receiverId: principal.userId },
      now(),
    )
    // Declining settles the notification: refresh the caller's unread count.
    await messaging?.pushUnreadCount(identityOfPrincipal(principal)).catch(() => undefined)
    noStore(res)
    res.status(200).json(friendActionResponseSchema.parse({ action: 'DECLINED', overview }))
  })

  router.delete('/friends/requests/:id', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'friends:respond',
      principal.userId,
      FRIEND_RESPOND_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const requestId = requestIdOf(req)
    const outgoing = await prisma.friendRequest.findUnique({
      where: { id: requestId },
      select: { receiverId: true, senderId: true },
    })
    const overview = await friendsRepository.cancelRequest(
      prisma,
      { requestId, senderId: principal.userId },
      now(),
    )
    // Withdrawing settles the receiver's actionable notification; refresh their
    // unread count on every device.
    if (outgoing && outgoing.senderId === principal.userId && messaging) {
      try {
        const receiver = await messaging.identityOf(outgoing.receiverId)
        if (receiver) await messaging.pushUnreadCount(receiver)
      } catch {
        // Count refresh is best-effort.
      }
    }
    noStore(res)
    res.status(200).json(friendActionResponseSchema.parse({ action: 'CANCELLED', overview }))
  })

  // ------------------------------------------------------------------ Removing a friend

  router.delete('/friends/:ref', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'friends:graph-write',
      principal.userId,
      FRIEND_GRAPH_WRITE_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const ref = req.params.ref
    if (typeof ref !== 'string' || ref.length === 0 || ref.length > 96) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Friend not found')
    }
    const target = await profileSettingsRepository.resolveProfileRef(prisma, ref)
    if (!target || target.id === principal.userId) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Friend not found')
    }
    const overview = await friendsRepository.removeFriend(
      prisma,
      { userId: principal.userId, otherUserId: target.id },
      now(),
    )
    // Phase 16: history stays readable for both, new messages stop, and any
    // open invitation between the pair is cancelled for everyone involved.
    await invites?.cancelForPair(principal.userId, target.id)
    await messaging?.publishAccessChangeForPair(identityOfPrincipal(principal), {
      userId: target.id,
      publicRef: target.publicRef,
    })
    noStore(res)
    res.status(200).json(friendActionResponseSchema.parse({ action: 'REMOVED', overview }))
  })

  // ------------------------------------------------------------------ Blocking

  router.post('/blocks', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'friends:graph-write',
      principal.userId,
      FRIEND_GRAPH_WRITE_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const body = parseBody(blockCreateRequestSchema, req.body, 'Choose a member to block.')
    const target = await profileSettingsRepository.resolveProfileRef(prisma, body.ref)
    if (!target) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Member not found')
    const overview = await friendsRepository.blockMember(
      prisma,
      { blockerId: principal.userId, blockedId: target.id },
      now(),
    )
    // Phase 16: a block cancels every open invitation between the pair (both
    // directions, also as one seat of a Squad invite) and flips both inbox
    // rows to the neutral read-only state - never revealing the block.
    await invites?.cancelForPair(principal.userId, target.id)
    await messaging?.publishAccessChangeForPair(identityOfPrincipal(principal), {
      userId: target.id,
      publicRef: target.publicRef,
    })
    // Phase 14, P14.05: a block immediately separates the two members. If they
    // share a live room, the socket layer ends it for everyone right away.
    emitBlockCreated({
      blocker: { userId: principal.userId, publicRef: principal.user.publicRef },
      blocked: { userId: target.id, publicRef: target.publicRef },
    })
    noStore(res)
    res.status(200).json(friendActionResponseSchema.parse({ action: 'BLOCKED', overview }))
  })

  router.delete('/blocks/:ref', guards.requireMember(), async (req, res) => {
    const principal = member(req)
    await auth.throttle(
      'friends:graph-write',
      principal.userId,
      FRIEND_GRAPH_WRITE_LIMIT,
      AUTH_WINDOW_SECONDS,
    )
    const ref = req.params.ref
    if (typeof ref !== 'string' || ref.length === 0 || ref.length > 96) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Block not found')
    }
    const target = await profileSettingsRepository.resolveProfileRef(prisma, ref)
    if (!target || target.id === principal.userId) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Block not found')
    }
    const overview = await friendsRepository.unblockMember(
      prisma,
      { blockerId: principal.userId, blockedId: target.id },
      now(),
    )
    noStore(res)
    res.status(200).json(friendActionResponseSchema.parse({ action: 'UNBLOCKED', overview }))
  })

  return router
}
