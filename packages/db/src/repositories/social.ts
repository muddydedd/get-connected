import {
  buildPage,
  canonicalPairKey,
  decodeCursor,
  encodeCursor,
  paginationQuerySchema,
  type MemberSummary,
  type Page,
  type PaginationQuery,
} from '@getconnected/contracts'
import { DbError, rethrowDatabaseError } from '../errors.js'
import type { PrismaClient } from '../generated/prisma/client.js'
import { memberSummaryOf, type Db } from './accounts.js'

/**
 * Social graph repository: friend requests, friendships and blocks (P02.02).
 *
 * Database guarantees that back these functions (phase_02 migration):
 *  - one friendship per unordered pair  (unique friendships.pair_key, user_one_id < user_two_id)
 *  - one PENDING request per pair       (unique friend_requests.pending_key, non-NULL only while PENDING)
 *  - no self links                      (check constraints on both tables and on blocks)
 * The functions below add friendly DbErrors before the raw constraints fire;
 * the constraints still win under concurrency.
 */

export interface FriendRequestRef {
  id: string
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED'
}

async function blockedBetween(db: Db, first: string, second: string): Promise<boolean> {
  const row = await db.block.findFirst({
    where: {
      OR: [
        { blockerId: first, blockedId: second },
        { blockerId: second, blockedId: first },
      ],
    },
    select: { id: true },
  })
  return row !== null
}

export async function sendFriendRequest(
  prisma: PrismaClient,
  input: { senderId: string; receiverId: string },
): Promise<FriendRequestRef> {
  if (input.senderId === input.receiverId) throw new DbError('CONFLICT', 'You cannot add yourself')
  const pairKey = canonicalPairKey(input.senderId, input.receiverId)

  try {
    return await prisma.$transaction(async (tx) => {
      const friendship = await tx.friendship.findUnique({
        where: { pairKey },
        select: { id: true },
      })
      if (friendship) throw new DbError('CONFLICT', 'You are already friends')
      if (await blockedBetween(tx, input.senderId, input.receiverId))
        throw new DbError('CONFLICT', 'Interaction is blocked')
      const pending = await tx.friendRequest.findUnique({
        where: { pendingKey: pairKey },
        select: { id: true },
      })
      if (pending)
        throw new DbError('CONFLICT', 'A friend request is already pending for this pair')

      const created = await tx.friendRequest.create({
        data: {
          senderId: input.senderId,
          receiverId: input.receiverId,
          pairKey,
          pendingKey: pairKey,
          status: 'PENDING',
        },
        select: { id: true, status: true },
      })
      return created
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/**
 * Accept or reject a pending request. Only the receiver may respond, and the
 * PENDING check is repeated inside the UPDATE so a double response (or two
 * concurrent responses) cannot both succeed. Accepting creates the friendship
 * in the same transaction.
 */
export async function respondFriendRequest(
  prisma: PrismaClient,
  input: { requestId: string; receiverId: string; accept: boolean },
): Promise<{ status: 'ACCEPTED' | 'REJECTED'; friendshipId: string | null }> {
  try {
    return await prisma.$transaction(async (tx) => {
      const request = await tx.friendRequest.findUnique({
        where: { id: input.requestId },
        select: { id: true, senderId: true, receiverId: true, status: true },
      })
      if (!request || request.receiverId !== input.receiverId)
        throw new DbError('NOT_FOUND', 'Friend request not found')
      if (request.status !== 'PENDING')
        throw new DbError('CONFLICT', 'Friend request is no longer pending')

      const status = input.accept ? 'ACCEPTED' : 'REJECTED'
      const updated = await tx.friendRequest.updateMany({
        where: { id: request.id, status: 'PENDING' },
        data: { status, pendingKey: null, respondedAt: new Date() },
      })
      if (updated.count !== 1) throw new DbError('CONFLICT', 'Friend request is no longer pending')

      if (!input.accept) return { status, friendshipId: null }

      const pairKey = canonicalPairKey(request.senderId, request.receiverId)
      const [userOneId, userTwoId] = pairKey.split(':') as [string, string]
      const friendship = await tx.friendship.create({
        data: { userOneId, userTwoId, pairKey },
        select: { id: true },
      })
      return { status, friendshipId: friendship.id }
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export async function cancelFriendRequest(
  prisma: PrismaClient,
  input: { requestId: string; senderId: string },
): Promise<boolean> {
  const updated = await prisma.friendRequest.updateMany({
    where: { id: input.requestId, senderId: input.senderId, status: 'PENDING' },
    data: { status: 'CANCELLED', pendingKey: null, respondedAt: new Date() },
  })
  return updated.count === 1
}

export async function removeFriend(
  prisma: Db,
  input: { userId: string; otherUserId: string },
): Promise<boolean> {
  if (input.userId === input.otherUserId) return false
  const pairKey = canonicalPairKey(input.userId, input.otherUserId)
  const deleted = await prisma.friendship.deleteMany({ where: { pairKey } })
  return deleted.count === 1
}

/**
 * Block a member. In one transaction: upsert the directed block, remove any
 * friendship between the pair and cancel pending requests in either direction.
 * Existing blocks are kept (idempotent).
 */
export async function blockUser(
  prisma: PrismaClient,
  input: { blockerId: string; blockedId: string },
): Promise<{ id: string }> {
  if (input.blockerId === input.blockedId)
    throw new DbError('CONFLICT', 'You cannot block yourself')
  const pairKey = canonicalPairKey(input.blockerId, input.blockedId)

  try {
    return await prisma.$transaction(async (tx) => {
      const block = await tx.block.upsert({
        where: { blockerId_blockedId: { blockerId: input.blockerId, blockedId: input.blockedId } },
        create: { blockerId: input.blockerId, blockedId: input.blockedId },
        update: {},
        select: { id: true },
      })
      await tx.friendship.deleteMany({ where: { pairKey } })
      await tx.friendRequest.updateMany({
        where: { pairKey, status: 'PENDING' },
        data: { status: 'CANCELLED', pendingKey: null, respondedAt: new Date() },
      })
      return block
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export async function unblockUser(
  prisma: Db,
  input: { blockerId: string; blockedId: string },
): Promise<boolean> {
  const deleted = await prisma.block.deleteMany({
    where: { blockerId: input.blockerId, blockedId: input.blockedId },
  })
  return deleted.count === 1
}

export async function isBlockedEitherWay(
  prisma: Db,
  first: string,
  second: string,
): Promise<boolean> {
  return blockedBetween(prisma, first, second)
}

/**
 * Friends of a member, newest friendship first, keyset-paginated on
 * (created_at, id). The cursor is the opaque token from @getconnected/contracts.
 */
export async function listFriends(
  prisma: Db,
  userId: string,
  query: Partial<PaginationQuery> = {},
): Promise<Page<MemberSummary>> {
  const { limit, cursor } = paginationQuerySchema.parse(query)
  let cursorFilter: Record<string, unknown> = {}
  if (cursor) {
    const decoded = decodeCursor(cursor)
    if (!decoded || decoded.key.length !== 2)
      throw new DbError('CONFLICT', 'Invalid pagination cursor')
    const [createdAtIso, id] = decoded.key as [string, string]
    const createdAt = new Date(createdAtIso)
    if (Number.isNaN(createdAt.getTime()))
      throw new DbError('CONFLICT', 'Invalid pagination cursor')
    cursorFilter = {
      OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }],
    }
  }

  const rows = await prisma.friendship.findMany({
    where: { AND: [{ OR: [{ userOneId: userId }, { userTwoId: userId }] }, cursorFilter] },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    select: {
      id: true,
      createdAt: true,
      userOneId: true,
      userOne: {
        select: {
          publicRef: true,
          nickname: true,
          tag: true,
          profile: { select: { avatarKey: true } },
        },
      },
      userTwo: {
        select: {
          publicRef: true,
          nickname: true,
          tag: true,
          profile: { select: { avatarKey: true } },
        },
      },
    },
  })

  const page = buildPage(rows, limit, (row) =>
    encodeCursor([row.createdAt.toISOString(), row.id], 'desc'),
  )
  return {
    items: page.items.map((row) =>
      memberSummaryOf(row.userOneId === userId ? row.userTwo : row.userOne),
    ),
    nextCursor: page.nextCursor,
  }
}
