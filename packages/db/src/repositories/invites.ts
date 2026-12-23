import {
  canonicalPairKey,
  INVITE_SEATS_FOR_ROOM,
  INVITE_TTL_SECONDS,
  type GameType,
  type InviteIntent,
  type InviteSeatStatus,
  type InviteStatus,
  type RoomType,
} from '@getconnected/contracts'
import { DbError, isUniqueViolation, rethrowDatabaseError } from '../errors.js'
import type { PrismaClient } from '../generated/prisma/client.js'
import type { Db } from './accounts.js'

/**
 * Friend-room invitations repository (P16.04/P16.05).
 *
 * One `room_invites` row per invitation plus one `room_invite_seats` row per
 * invited friend. Duo needs exactly 1 seat, Squad exactly 3, so a COMPLETED
 * invite always describes exactly 2 or 4 consenting members (the inviter and
 * every invited friend accepted). Nobody is ever added to a private room
 * without accepting the invitation first.
 *
 * Concurrency: every state transition locks the invite row (`SELECT ... FOR
 * UPDATE`) inside its transaction, so two friends accepting the last two seats
 * at the same moment are serialised - exactly one sees `completedNow: true`
 * and creates the live room. `pendingKey` (unique while PENDING) gives each
 * member at most one open outgoing invitation.
 */

export interface InviteMemberRow {
  id: string
  publicRef: string
  nickname: string
  tag: string
  profile: { avatarKey: string } | null
}

export interface InviteSeatRow {
  inviteeId: string
  status: InviteSeatStatus
  respondedAt: Date | null
  invitee: InviteMemberRow
}

export interface InviteRow {
  id: string
  publicRef: string
  inviterId: string
  roomType: RoomType
  intent: InviteIntent
  gameType: GameType | null
  status: InviteStatus
  conversationRef: string | null
  roomId: string | null
  expiresAt: Date
  resolvedAt: Date | null
  createdAt: Date
  inviter: InviteMemberRow
  seats: InviteSeatRow[]
}

const inviteMemberSelect = {
  id: true,
  publicRef: true,
  nickname: true,
  tag: true,
  profile: { select: { avatarKey: true } },
} as const

const inviteInclude = {
  inviter: { select: inviteMemberSelect },
  seats: {
    select: {
      inviteeId: true,
      status: true,
      respondedAt: true,
      invitee: { select: inviteMemberSelect },
    },
    orderBy: { createdAt: 'asc' as const },
  },
} as const

interface RawInvite {
  id: string
  publicRef: string
  inviterId: string
  roomType: string
  intent: InviteIntent
  gameType: string | null
  status: InviteStatus
  conversationRef: string | null
  roomId: string | null
  expiresAt: Date
  resolvedAt: Date | null
  createdAt: Date
  inviter: InviteMemberRow
  seats: InviteSeatRow[]
}

function toInviteRow(row: RawInvite): InviteRow {
  return {
    id: row.id,
    publicRef: row.publicRef,
    inviterId: row.inviterId,
    roomType: row.roomType === 'squad' ? 'squad' : 'duo',
    intent: row.intent,
    gameType: row.gameType === 'CHESS' || row.gameType === 'LUDO' ? row.gameType : null,
    status: row.status,
    conversationRef: row.conversationRef,
    roomId: row.roomId,
    expiresAt: row.expiresAt,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
    inviter: row.inviter,
    seats: row.seats,
  }
}

export interface CreateInviteInput {
  inviterId: string
  inviteeIds: readonly string[]
  roomType: RoomType
  intent?: InviteIntent
  gameType?: GameType | null
  conversationRef?: string | null
}

export interface CreateInviteResult {
  invite: InviteRow
  /** Invites this new one superseded because they had already expired. */
  expired: InviteRow[]
}

/**
 * Create a PENDING invitation after checking that every invitee is an active,
 * accepted, unblocked friend. Expired invitations of the inviter are resolved
 * first so they can never block a fresh one.
 */
export async function createInvite(
  prisma: PrismaClient,
  input: CreateInviteInput,
  now: Date = new Date(),
): Promise<CreateInviteResult> {
  const intent: InviteIntent = input.intent ?? 'ROOM'
  const gameType = intent === 'GAME' ? (input.gameType ?? null) : null
  const inviteeIds = [...input.inviteeIds]
  const needed = INVITE_SEATS_FOR_ROOM[input.roomType]
  if (inviteeIds.length !== needed)
    throw new DbError(
      'CHECK_VIOLATION',
      input.roomType === 'duo'
        ? 'A Duo invite needs exactly one friend.'
        : 'A Squad invite needs exactly three friends.',
    )
  if (new Set(inviteeIds).size !== inviteeIds.length)
    throw new DbError('CHECK_VIOLATION', 'Each friend can only be invited once.')
  if (inviteeIds.includes(input.inviterId))
    throw new DbError('CHECK_VIOLATION', 'You are already in the room.')
  if (intent === 'GAME' && !gameType)
    throw new DbError('CHECK_VIOLATION', 'Choose a game for a game invitation.')
  if (intent === 'GAME' && gameType === 'CHESS' && input.roomType !== 'duo')
    throw new DbError('CHECK_VIOLATION', 'Chess is played in a Duo room.')

  try {
    return await prisma.$transaction(async (tx) => {
      // Resolve this inviter's stale invitations so the unique pending key is free.
      const stale = await tx.roomInvite.findMany({
        where: { inviterId: input.inviterId, status: 'PENDING', expiresAt: { lte: now } },
        select: { id: true },
      })
      let expired: InviteRow[] = []
      if (stale.length > 0) {
        const ids = stale.map((row) => row.id)
        await tx.roomInvite.updateMany({
          where: { id: { in: ids }, status: 'PENDING' },
          data: { status: 'EXPIRED', pendingKey: null, resolvedAt: now },
        })
        expired = (
          await tx.roomInvite.findMany({
            where: { id: { in: ids } },
            include: inviteInclude,
            orderBy: { createdAt: 'desc' },
          })
        ).map(toInviteRow)
      }

      const inviter = await tx.user.findUnique({
        where: { id: input.inviterId },
        select: { id: true, status: true },
      })
      if (!inviter || inviter.status !== 'ACTIVE')
        throw new DbError('NOT_FOUND', 'Your account cannot send invitations right now.')

      const invitees = await tx.user.findMany({
        where: { id: { in: inviteeIds } },
        select: { id: true, status: true },
      })
      if (invitees.length !== inviteeIds.length || invitees.some((row) => row.status !== 'ACTIVE'))
        throw new DbError('NOT_FOUND', 'One of the invited friends could not be found.')

      const pairs = inviteeIds.map((id) => canonicalPairKey(input.inviterId, id))
      const [friendships, blocks] = await Promise.all([
        tx.friendship.findMany({ where: { pairKey: { in: pairs } }, select: { pairKey: true } }),
        tx.block.findMany({
          where: {
            OR: [
              { blockerId: input.inviterId, blockedId: { in: inviteeIds } },
              { blockedId: input.inviterId, blockerId: { in: inviteeIds } },
            ],
          },
          select: { id: true },
        }),
      ])
      if (friendships.length !== pairs.length || blocks.length > 0)
        throw new DbError('NOT_FOUND', 'You can only invite accepted friends.')

      let conversationRef: string | null = input.conversationRef ?? null
      if (conversationRef) {
        const conversation = await tx.conversation.findFirst({
          where: {
            publicRef: conversationRef,
            kind: 'DIRECT',
            participants: { some: { userId: input.inviterId } },
          },
          select: { publicRef: true },
        })
        if (!conversation) throw new DbError('NOT_FOUND', 'Conversation not found.')
        conversationRef = conversation.publicRef
      }

      const created = await tx.roomInvite.create({
        data: {
          inviterId: input.inviterId,
          roomType: input.roomType,
          intent,
          gameType,
          status: 'PENDING',
          pendingKey: input.inviterId,
          conversationRef,
          expiresAt: new Date(now.getTime() + INVITE_TTL_SECONDS * 1000),
          createdAt: now,
          seats: { create: inviteeIds.map((inviteeId) => ({ inviteeId, createdAt: now })) },
        },
        include: inviteInclude,
      })
      return { invite: toInviteRow(created), expired }
    })
  } catch (error) {
    if (isUniqueViolation(error, 'pending_key'))
      throw new DbError('CONFLICT', 'You already have an open room invitation.')
    if (error instanceof DbError) throw error
    rethrowDatabaseError(error)
  }
}

export async function getInviteByRef(db: Db, publicRef: string): Promise<InviteRow | null> {
  const row = await db.roomInvite.findUnique({
    where: { publicRef },
    include: inviteInclude,
  })
  return row ? toInviteRow(row) : null
}

/** Resolve every due PENDING invitation. Returns the rows that changed. */
export async function expireDueInvites(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<InviteRow[]> {
  return prisma.$transaction(async (tx) => {
    const due = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM room_invites
      WHERE status = 'PENDING' AND expires_at <= ${now}
      FOR UPDATE SKIP LOCKED
    `
    const ids = due.map((row) => row.id)
    if (ids.length === 0) return []
    await tx.roomInvite.updateMany({
      where: { id: { in: ids }, status: 'PENDING' },
      data: { status: 'EXPIRED', pendingKey: null, resolvedAt: now },
    })
    const rows = await tx.roomInvite.findMany({
      where: { id: { in: ids } },
      include: inviteInclude,
      orderBy: { createdAt: 'desc' },
    })
    return rows.map(toInviteRow)
  })
}

/**
 * Open invitations for the caller: incoming ones where their seat is still
 * waiting, and outgoing ones they sent. Expired rows are resolved on the way.
 */
export async function listOpenInvitesForMember(
  db: Db,
  userId: string,
  now: Date = new Date(),
): Promise<{ incoming: InviteRow[]; outgoing: InviteRow[] }> {
  const [incoming, outgoing] = await Promise.all([
    db.roomInvite.findMany({
      where: {
        status: 'PENDING',
        expiresAt: { gt: now },
        seats: { some: { inviteeId: userId, status: 'PENDING' } },
      },
      include: inviteInclude,
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
    db.roomInvite.findMany({
      where: { inviterId: userId, status: 'PENDING', expiresAt: { gt: now } },
      include: inviteInclude,
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
  ])
  return { incoming: incoming.map(toInviteRow), outgoing: outgoing.map(toInviteRow) }
}

export interface InviteTransitionResult {
  invite: InviteRow
  /** True when this call changed the invitation's state. */
  changed: boolean
  /** True only for the single caller that completed the last seat. */
  completedNow: boolean
  /** True when a still-pending invite was found to be past its expiry. */
  expiredNow: boolean
}

async function lockInvite(tx: Db, publicRef: string): Promise<RawInvite | null> {
  await tx.$queryRaw`SELECT id FROM room_invites WHERE public_ref = ${publicRef}::uuid FOR UPDATE`
  return tx.roomInvite.findUnique({ where: { publicRef }, include: inviteInclude })
}

/**
 * Record one invited friend's decision. Declining resolves the whole invite
 * as DECLINED (the private room forms only for exactly 2 or 4 consenting
 * members, never with a substitute stranger). Accepting the last pending seat
 * moves the invite to COMPLETED with `completedNow: true` for that caller only.
 */
export async function respondToInvite(
  prisma: PrismaClient,
  input: { inviteRef: string; inviteeId: string; decision: 'ACCEPT' | 'DECLINE' },
  now: Date = new Date(),
): Promise<InviteTransitionResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await lockInvite(tx, input.inviteRef)
      if (!locked) throw new DbError('NOT_FOUND', 'Invitation not found.')
      const invite = toInviteRow(locked)
      const seat = invite.seats.find((row) => row.inviteeId === input.inviteeId)
      if (!seat) throw new DbError('NOT_FOUND', 'Invitation not found.')

      if (invite.status !== 'PENDING') {
        return { invite, changed: false, completedNow: false, expiredNow: false }
      }
      if (invite.expiresAt.getTime() <= now.getTime()) {
        await tx.roomInvite.update({
          where: { id: invite.id },
          data: { status: 'EXPIRED', pendingKey: null, resolvedAt: now },
        })
        const after = await tx.roomInvite.findUniqueOrThrow({
          where: { id: invite.id },
          include: inviteInclude,
        })
        return { invite: toInviteRow(after), changed: false, completedNow: false, expiredNow: true }
      }
      if (seat.status !== 'PENDING') {
        return { invite, changed: false, completedNow: false, expiredNow: false }
      }

      const seatStatus: InviteSeatStatus = input.decision === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED'
      await tx.roomInviteSeat.updateMany({
        where: { inviteId: invite.id, inviteeId: input.inviteeId, status: 'PENDING' },
        data: { status: seatStatus, respondedAt: now },
      })

      const seatsAfter = invite.seats.map((row) =>
        row.inviteeId === input.inviteeId ? { ...row, status: seatStatus } : row,
      )
      let completedNow = false
      if (seatStatus === 'DECLINED') {
        await tx.roomInvite.update({
          where: { id: invite.id },
          data: { status: 'DECLINED', pendingKey: null, resolvedAt: now },
        })
      } else if (seatsAfter.every((row) => row.status === 'ACCEPTED')) {
        const guarded = await tx.roomInvite.updateMany({
          where: { id: invite.id, status: 'PENDING' },
          data: { status: 'COMPLETED', pendingKey: null, resolvedAt: now },
        })
        completedNow = guarded.count === 1
      }
      const after = await tx.roomInvite.findUniqueOrThrow({
        where: { id: invite.id },
        include: inviteInclude,
      })
      return { invite: toInviteRow(after), changed: true, completedNow, expiredNow: false }
    })
  } catch (error) {
    if (error instanceof DbError) throw error
    rethrowDatabaseError(error)
  }
}

/** Cancel a pending invitation (only its inviter may). */
export async function cancelInvite(
  prisma: PrismaClient,
  input: { inviteRef: string; inviterId: string },
  now: Date = new Date(),
): Promise<InviteTransitionResult> {
  return prisma.$transaction(async (tx) => {
    const locked = await lockInvite(tx, input.inviteRef)
    if (!locked || locked.inviterId !== input.inviterId)
      throw new DbError('NOT_FOUND', 'Invitation not found.')
    const invite = toInviteRow(locked)
    if (invite.status !== 'PENDING')
      return { invite, changed: false, completedNow: false, expiredNow: false }
    if (invite.expiresAt.getTime() <= now.getTime()) {
      await tx.roomInvite.update({
        where: { id: invite.id },
        data: { status: 'EXPIRED', pendingKey: null, resolvedAt: now },
      })
      const after = await tx.roomInvite.findUniqueOrThrow({
        where: { id: invite.id },
        include: inviteInclude,
      })
      return {
        invite: toInviteRow(after),
        changed: false,
        completedNow: false,
        expiredNow: true,
      }
    }
    await tx.roomInvite.update({
      where: { id: invite.id },
      data: { status: 'CANCELLED', pendingKey: null, resolvedAt: now },
    })
    const after = await tx.roomInvite.findUniqueOrThrow({
      where: { id: invite.id },
      include: inviteInclude,
    })
    return { invite: toInviteRow(after), changed: true, completedNow: false, expiredNow: false }
  })
}

/** Attach the live room id once the private room was created. */
export async function setInviteRoom(
  db: Db,
  input: { inviteId: string; roomId: string },
): Promise<void> {
  await db.roomInvite.updateMany({
    where: { id: input.inviteId },
    data: { roomId: input.roomId },
  })
}

/**
 * The room could not be created after the last seat accepted (for example a
 * participant is already in another room). Resolve the invite as CANCELLED so
 * nobody is left waiting on a room that will never exist.
 */
export async function failInviteCompletion(
  db: Db,
  input: { inviteId: string },
  now: Date = new Date(),
): Promise<void> {
  await db.roomInvite.updateMany({
    where: { id: input.inviteId, status: 'COMPLETED', roomId: null },
    data: { status: 'CANCELLED', resolvedAt: now },
  })
}

/**
 * Cancel pending invitations that depend on this pair staying connected: an
 * invite from `first` to `second`, or from `second` to `first` (also as one
 * seat of a Squad invite - losing one friend cancels that invitation so the
 * room is never filled with a substitute stranger).
 */
export async function cancelPendingInvitesForPair(
  prisma: PrismaClient,
  input: { firstUserId: string; secondUserId: string },
  now: Date = new Date(),
): Promise<InviteRow[]> {
  return prisma.$transaction(async (tx) => {
    const pending = await tx.roomInvite.findMany({
      where: {
        status: 'PENDING',
        OR: [
          {
            inviterId: input.firstUserId,
            seats: { some: { inviteeId: input.secondUserId } },
          },
          {
            inviterId: input.secondUserId,
            seats: { some: { inviteeId: input.firstUserId } },
          },
        ],
      },
      select: { id: true },
    })
    const ids = pending.map((row) => row.id)
    if (ids.length === 0) return []
    await tx.roomInvite.updateMany({
      where: { id: { in: ids }, status: 'PENDING' },
      data: { status: 'CANCELLED', pendingKey: null, resolvedAt: now },
    })
    const rows = await tx.roomInvite.findMany({
      where: { id: { in: ids } },
      include: inviteInclude,
      orderBy: { createdAt: 'desc' },
    })
    return rows.map(toInviteRow)
  })
}

/**
 * Cancel the pending invitations of a member who just joined a public room or
 * queue: invitations they sent, and invitations where they had already
 * accepted a seat. Pending incoming seats they never answered stay untouched
 * (accepting one later fails cleanly because they are busy with the public
 * room). This keeps public and private membership from overlapping.
 */
export async function cancelOpenInvitesForBusyMember(
  prisma: PrismaClient,
  input: { userId: string },
  now: Date = new Date(),
): Promise<InviteRow[]> {
  return prisma.$transaction(async (tx) => {
    const pending = await tx.roomInvite.findMany({
      where: {
        status: 'PENDING',
        OR: [
          { inviterId: input.userId },
          { seats: { some: { inviteeId: input.userId, status: 'ACCEPTED' } } },
        ],
      },
      select: { id: true },
    })
    const ids = pending.map((row) => row.id)
    if (ids.length === 0) return []
    await tx.roomInvite.updateMany({
      where: { id: { in: ids }, status: 'PENDING' },
      data: { status: 'CANCELLED', pendingKey: null, resolvedAt: now },
    })
    const rows = await tx.roomInvite.findMany({
      where: { id: { in: ids } },
      include: inviteInclude,
      orderBy: { createdAt: 'desc' },
    })
    return rows.map(toInviteRow)
  })
}
