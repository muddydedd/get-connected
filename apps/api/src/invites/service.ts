import {
  ApiError,
  ERROR_CODES,
  GAME_LABELS,
  INVITE_SEATS_FOR_ROOM,
  inviteRoomLabel,
  type InviteCreateRequest,
  type InviteResponse,
  type InvitesOverview,
  type RoomInviteView,
} from '@getconnected/contracts'
import { invitesRepository, type InviteRow, type PrismaClient } from '@getconnected/db'
import { memberBadgeOf, type MemberIdentity, type MessagingService } from '../messaging/service.js'
import type { Logger } from '../logger.js'
import { emitToMember, hostPrivateRoom } from '../realtime/member-bridge.js'

/**
 * Friend-room invitations service (Phase 16, P16.04/P16.05).
 *
 * Orchestrates durable invitation state (PostgreSQL, `invitesRepository`),
 * live pushes (`invite:update` to every participant's own sockets), scoped
 * notifications and the private-room commit:
 *
 *  - Creating an invite checks accepted, unblocked friendship for every
 *    invitee (Duo: exactly 1 friend -> 2 consenting members; Squad: exactly 3
 *    friends -> 4). Each invitee gets a scoped invitation notification and
 *    the invite dialog updates live.
 *  - Accepting is serialised per invite in the repository; the caller that
 *    completes the last seat asks the matchmaking service (through
 *    `hostPrivateRoom`) to form the room under the matchmaking lock with the
 *    public eligibility, block, penalty, room capacity and "free of any other
 *    queue/room" rules. If that fails the invite resolves CANCELLED.
 *  - Declining, cancelling, expiry, a block/unfriend between any inviter and
 *    invitee, or a participant joining the public queue resolves the invite
 *    and pushes the new status to everyone involved. Expiry never touches the
 *    DM conversation: the chat stays exactly where it was.
 *  - `intent: 'GAME'` runs the identical path (with `gameType` LUDO/CHESS)
 *    and is reserved for the Phase 17 game invitations.
 */

export interface InviteServiceDeps {
  prisma: PrismaClient
  logger: Logger
  now: () => Date
  messaging: MessagingService
}

const SWEEP_INTERVAL_MS = 5000

export function createInviteService(deps: InviteServiceDeps) {
  const { prisma, logger, messaging } = deps
  const now = deps.now
  let timer: NodeJS.Timeout | null = null
  let sweeping = false

  function toView(invite: InviteRow, viewer: MemberIdentity): RoomInviteView {
    const isInviter = invite.inviterId === viewer.userId
    const mySeat = invite.seats.find((seat) => seat.inviteeId === viewer.userId)
    const pending = invite.status === 'PENDING'
    return {
      ref: invite.publicRef,
      roomType: invite.roomType,
      intent: invite.intent,
      gameType: invite.gameType,
      status: invite.status,
      inviter: memberBadgeOf(invite.inviter),
      seats: invite.seats.map((seat) => ({
        member: memberBadgeOf(seat.invitee),
        status: seat.status,
        respondedAt: seat.respondedAt ? seat.respondedAt.toISOString() : null,
        mine: seat.inviteeId === viewer.userId,
      })),
      myRole: isInviter ? 'inviter' : 'invitee',
      mySeatStatus: mySeat ? mySeat.status : null,
      waitingCount: pending ? invite.seats.filter((seat) => seat.status === 'PENDING').length : 0,
      canRespond:
        pending && mySeat?.status === 'PENDING' && invite.expiresAt.getTime() > now().getTime(),
      canCancel: pending && isInviter,
      expiresAt: invite.expiresAt.toISOString(),
      createdAt: invite.createdAt.toISOString(),
      resolvedAt: invite.resolvedAt ? invite.resolvedAt.toISOString() : null,
      roomId: invite.roomId,
      conversationRef: invite.conversationRef,
    }
  }

  /** Push the personalized invite view to the inviter and every invited friend. */
  function broadcast(invite: InviteRow): void {
    emitToMember(
      invite.inviter.publicRef,
      'invite:update',
      toView(invite, {
        userId: invite.inviterId,
        publicRef: invite.inviter.publicRef,
      }),
    )
    for (const seat of invite.seats) {
      emitToMember(
        seat.invitee.publicRef,
        'invite:update',
        toView(invite, {
          userId: seat.inviteeId,
          publicRef: seat.invitee.publicRef,
        }),
      )
    }
  }

  function inviteTitle(
    kind: 'ROOM_INVITE' | 'GAME_INVITE',
    invite: Pick<InviteRow, 'roomType' | 'gameType'>,
    actorName: string,
    verb: 'invited' | 'declined' | 'accepted',
  ): string {
    if (kind === 'GAME_INVITE') {
      const game = GAME_LABELS[invite.gameType ?? 'LUDO']
      if (verb === 'invited') return `${actorName} invited you to play ${game}`
      return `${actorName} ${verb} your ${game} invitation`
    }
    const room = inviteRoomLabel(invite.roomType)
    if (verb === 'invited') return `${actorName} invited you to a ${room}`
    return `${actorName} ${verb} your ${room} invitation`
  }

  async function nicknameOf(userId: string): Promise<string> {
    const row = await prisma.user.findUnique({ where: { id: userId }, select: { nickname: true } })
    return row?.nickname ?? 'A friend'
  }

  // ------------------------------------------------------------------ create

  async function create(
    actor: MemberIdentity,
    input: InviteCreateRequest,
  ): Promise<InviteResponse> {
    const invitees = await prisma.user.findMany({
      where: { publicRef: { in: [...input.inviteeRefs] } },
      select: { id: true, publicRef: true },
    })
    if (invitees.length !== INVITE_SEATS_FOR_ROOM[input.roomType]) {
      throw new ApiError(
        404,
        ERROR_CODES.NOT_FOUND,
        'One of the invited friends could not be found.',
      )
    }
    const inviteeIds = invitees.map((row) => row.id)
    const { invite, expired } = await invitesRepository.createInvite(
      prisma,
      {
        inviterId: actor.userId,
        inviteeIds,
        roomType: input.roomType,
        intent: input.intent ?? 'ROOM',
        gameType: input.gameType ?? null,
        conversationRef: input.conversationRef ?? null,
      },
      now(),
    )
    for (const stale of expired) broadcast(stale)

    const kind = invite.intent === 'GAME' ? 'GAME_INVITE' : 'ROOM_INVITE'
    const inviterName = invite.inviter.nickname
    for (const seat of invite.seats) {
      try {
        await messaging.pushNotification({
          recipient: { userId: seat.inviteeId, publicRef: seat.invitee.publicRef },
          actorId: invite.inviterId,
          type: kind,
          title: inviteTitle(kind, invite, inviterName, 'invited'),
          body: 'Open the invitation to accept or decline.',
          data: {
            inviteRef: invite.publicRef,
            actorRef: invite.inviter.publicRef,
            roomType: invite.roomType,
            ...(invite.gameType ? { gameType: invite.gameType } : {}),
          },
          dedupeKey: `invite:${invite.publicRef}:${seat.inviteeId}`,
          expiresAt: invite.expiresAt,
        })
      } catch (error) {
        logger.warn('invite notification failed', {
          error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
        })
      }
    }
    broadcast(invite)
    return { invite: toView(invite, actor) }
  }

  // ----------------------------------------------------------------- respond

  async function respond(
    actor: MemberIdentity,
    inviteRef: string,
    decision: 'ACCEPT' | 'DECLINE',
  ): Promise<InviteResponse> {
    const result = await invitesRepository.respondToInvite(
      prisma,
      { inviteRef, inviteeId: actor.userId, decision },
      now(),
    )
    let invite = result.invite
    const kind = invite.intent === 'GAME' ? 'GAME_INVITE' : 'ROOM_INVITE'
    const actorName = await nicknameOf(actor.userId)

    if (result.completedNow) {
      // Every seat accepted: form the private room under the matchmaking lock.
      // The inviter is always seated; every accepted invitee consents too.
      const members = [
        { userId: invite.inviterId, publicRef: invite.inviter.publicRef },
        ...invite.seats
          .filter((seat) => seat.status === 'ACCEPTED')
          .map((seat) => ({ userId: seat.inviteeId, publicRef: seat.invitee.publicRef })),
      ]
      const hosted = await hostPrivateRoom(invite.roomType, members)
      if (hosted.ok) {
        await invitesRepository.setInviteRoom(prisma, {
          inviteId: invite.id,
          roomId: hosted.roomId,
        })
      } else {
        await invitesRepository.failInviteCompletion(prisma, { inviteId: invite.id }, now())
      }
      invite = (await invitesRepository.getInviteByRef(prisma, inviteRef)) ?? invite
      broadcast(invite)
      try {
        const inviterIdentity: MemberIdentity = {
          userId: invite.inviterId,
          publicRef: invite.inviter.publicRef,
        }
        if (hosted.ok) {
          await messaging.pushNotification({
            recipient: inviterIdentity,
            actorId: actor.userId,
            type: kind,
            title: inviteTitle(kind, invite, actorName, 'accepted'),
            body: 'Everyone accepted. Open the room to join your friends.',
            data: {
              inviteRef: invite.publicRef,
              actorRef: actor.publicRef,
              roomType: invite.roomType,
              ...(invite.gameType ? { gameType: invite.gameType } : {}),
              inviteStatus: 'ACCEPTED',
            },
            dedupeKey: `invite-accepted:${invite.publicRef}:${invite.inviterId}`,
          })
        } else {
          await messaging.pushNotification({
            recipient: inviterIdentity,
            actorId: null,
            type: 'SYSTEM',
            title: `Your ${inviteRoomLabel(invite.roomType)} invitation could not be started`,
            body: 'Someone was busy in another room. Send a new invitation to try again.',
            data: { inviteRef: invite.publicRef },
            dedupeKey: `invite-failed:${invite.publicRef}:${invite.inviterId}`,
          })
        }
      } catch (error) {
        logger.warn('invite decision notification failed', {
          error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
        })
      }
      return { invite: toView(invite, actor) }
    }

    if (result.expiredNow) {
      broadcast(invite)
    } else if (result.changed && decision === 'DECLINE') {
      broadcast(invite)
      try {
        await messaging.pushNotification({
          recipient: { userId: invite.inviterId, publicRef: invite.inviter.publicRef },
          actorId: actor.userId,
          type: kind,
          title: inviteTitle(kind, invite, actorName, 'declined'),
          body: 'The invitation was closed. Nobody was added to a room.',
          data: {
            inviteRef: invite.publicRef,
            actorRef: actor.publicRef,
            roomType: invite.roomType,
            ...(invite.gameType ? { gameType: invite.gameType } : {}),
            inviteStatus: 'DECLINED',
          },
          dedupeKey: `invite-declined:${invite.publicRef}:${invite.inviterId}`,
        })
      } catch (error) {
        logger.warn('invite decline notification failed', {
          error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
        })
      }
    } else if (result.changed) {
      broadcast(invite)
    }
    return { invite: toView(invite, actor) }
  }

  // ------------------------------------------------------------------ cancel

  async function cancel(actor: MemberIdentity, inviteRef: string): Promise<InviteResponse> {
    const result = await invitesRepository.cancelInvite(
      prisma,
      { inviteRef, inviterId: actor.userId },
      now(),
    )
    if (result.changed || result.expiredNow) broadcast(result.invite)
    return { invite: toView(result.invite, actor) }
  }

  // -------------------------------------------------------------------- list

  async function list(actor: MemberIdentity): Promise<InvitesOverview> {
    // Opportunistically resolve anything past its expiry before listing.
    await sweepExpired()
    const { incoming, outgoing } = await invitesRepository.listOpenInvitesForMember(
      prisma,
      actor.userId,
      now(),
    )
    return {
      incoming: incoming.map((invite) => toView(invite, actor)),
      outgoing: outgoing.map((invite) => toView(invite, actor)),
    }
  }

  async function getForMember(
    actor: MemberIdentity,
    inviteRef: string,
  ): Promise<RoomInviteView | null> {
    const invite = await invitesRepository.getInviteByRef(prisma, inviteRef)
    if (!invite) return null
    const isParticipant =
      invite.inviterId === actor.userId ||
      invite.seats.some((seat) => seat.inviteeId === actor.userId)
    if (!isParticipant) return null
    return toView(invite, actor)
  }

  // ------------------------------------------------------------ side effects

  /** Resolve due invitations (expiry) and push the new status to participants. */
  async function sweepExpired(): Promise<number> {
    const expired = await invitesRepository.expireDueInvites(prisma, now())
    for (const invite of expired) broadcast(invite)
    return expired.length
  }

  /** A block or an unfriend between two members cancels their open invites. */
  async function cancelForPair(firstUserId: string, secondUserId: string): Promise<number> {
    const rows = await invitesRepository.cancelPendingInvitesForPair(
      prisma,
      { firstUserId, secondUserId },
      now(),
    )
    for (const invite of rows) broadcast(invite)
    return rows.length
  }

  /** A member joining the public queue gives up invites they sent or accepted. */
  async function cancelForBusyMember(userId: string): Promise<number> {
    const rows = await invitesRepository.cancelOpenInvitesForBusyMember(prisma, { userId }, now())
    for (const invite of rows) broadcast(invite)
    return rows.length
  }

  function start(): void {
    if (timer) return
    timer = setInterval(() => {
      if (sweeping) return
      sweeping = true
      void sweepExpired()
        .catch((error: unknown) => {
          logger.warn('invite expiry sweep failed', {
            error:
              error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
          })
        })
        .finally(() => {
          sweeping = false
        })
    }, SWEEP_INTERVAL_MS)
    timer.unref?.()
  }

  async function stop(): Promise<void> {
    if (timer) clearInterval(timer)
    timer = null
  }

  return {
    create,
    respond,
    cancel,
    list,
    getForMember,
    sweepExpired,
    cancelForPair,
    cancelForBusyMember,
    start,
    stop,
  }
}

export type InviteService = ReturnType<typeof createInviteService>
