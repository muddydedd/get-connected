import {
  DEFAULT_AVATAR_KEY,
  FRIENDS_LIST_LIMIT,
  FRIEND_LOOKUP_NOT_FOUND,
  canonicalPairKey,
  friendLookupResponseSchema,
  friendsOverviewSchema,
  isAvatarKey,
  normalizeHandle,
  type BlockedMember,
  type FriendConnection,
  type FriendLookupResponse,
  type FriendMember,
  type FriendRequestOutcome,
  type FriendsOverview,
  type Gender,
  type IncomingFriendRequest,
  type OutgoingFriendRequest,
  type PresenceState,
  type ProfileRelationship,
} from '@getconnected/contracts'
import { DbError, isUniqueViolation, rethrowDatabaseError } from '../errors.js'
import type { PrismaClient } from '../generated/prisma/client.js'
import type { Db } from './accounts.js'

/**
 * Friends, requests and blocking repository (Phase 10: P10.01-P10.03).
 *
 * Builds on the social-graph primitives in `social.ts` and adds the pieces
 * the product needs:
 *  - exact full-handle lookup (`Nickname#TAG`, never a partial search) with
 *    the target's privacy settings applied to the result;
 *  - a deterministic crossed-invitation rule: when both members ask for each
 *    other, the second send accepts the pending request and the pair becomes
 *    friends in one transaction (concurrent duplicates converge on the same
 *    result through one retry after the unique pending key rejects the loser);
 *  - member notifications written inside the same transaction as the change
 *    they describe (`FRIEND_REQUEST`, `FRIEND_ACCEPTED`);
 *  - the three-tab overview (friends, incoming/outgoing requests, the
 *    caller's own block list) projected from public fields only.
 *
 * A block is never revealed to the blocked member: every unsuccessful lookup
 * or send (missing, inactive, non-discoverable, blocked either way) answers
 * with the same `FRIEND_LOOKUP_NOT_FOUND` message.
 */

const BLOCKED_MESSAGE = 'Interaction is blocked'
const ALREADY_FRIENDS_MESSAGE = 'You are already friends'
const ALREADY_PENDING_MESSAGE = 'A friend request is already pending for this pair'
const REQUEST_GONE_MESSAGE = 'Friend request is no longer pending'

/** Public projection of a member used by every friends view. */
const MEMBER_SELECT = {
  id: true,
  publicRef: true,
  nickname: true,
  tag: true,
  gender: true,
  status: true,
  profile: { select: { avatarKey: true } },
  settings: { select: { showPresence: true, shareCommonInterests: true, discoverable: true } },
  university: { select: { shortName: true } },
} as const

interface MemberRow {
  id: string
  publicRef: string
  nickname: string
  tag: string
  gender: Gender
  status: 'ACTIVE' | 'SUSPENDED' | 'BANNED'
  profile: { avatarKey: string } | null
  settings: { showPresence: boolean; shareCommonInterests: boolean; discoverable: boolean } | null
  university: { shortName: string } | null
}

export interface SendFriendRequestResult {
  outcome: FriendRequestOutcome
  overview: FriendsOverview
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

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

async function relationshipFor(
  db: Db,
  viewerId: string,
  targetId: string,
  isSelf: boolean,
): Promise<ProfileRelationship> {
  if (isSelf) return 'SELF'
  const pairKey = canonicalPairKey(viewerId, targetId)
  const [friendship, pending] = await Promise.all([
    db.friendship.findFirst({ where: { pairKey }, select: { id: true } }),
    db.friendRequest.findFirst({ where: { pendingKey: pairKey }, select: { senderId: true } }),
  ])
  if (friendship) return 'FRIENDS'
  if (pending) return pending.senderId === viewerId ? 'REQUEST_SENT' : 'REQUEST_RECEIVED'
  return 'NONE'
}

/** Members among `userIds` that currently hold at least one live session. */
async function onlineAmong(db: Db, userIds: readonly string[], now: Date): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const rows = await db.session.findMany({
    where: { userId: { in: [...userIds] }, revokedAt: null, expiresAt: { gt: now } },
    select: { userId: true },
    distinct: ['userId'],
  })
  return new Set(rows.map((row) => row.userId))
}

/** Number of shared interests between the viewer and each target. */
async function sharedInterestCounts(
  db: Db,
  viewerId: string,
  targetIds: readonly string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  for (const id of targetIds) counts.set(id, 0)
  if (targetIds.length === 0) return counts
  const viewer = await db.userInterest.findMany({
    where: { userId: viewerId },
    select: { interestId: true },
  })
  if (viewer.length === 0) return counts
  const viewerInterests = new Set(viewer.map((row) => row.interestId))
  const rows = await db.userInterest.findMany({
    where: { userId: { in: [...targetIds] } },
    select: { userId: true, interestId: true },
  })
  for (const row of rows) {
    if (viewerInterests.has(row.interestId)) {
      counts.set(row.userId, (counts.get(row.userId) ?? 0) + 1)
    }
  }
  return counts
}

function toFriendMember(row: MemberRow, online: ReadonlySet<string>): FriendMember {
  const showPresence = row.settings?.showPresence ?? true
  const presence: PresenceState | null = showPresence
    ? online.has(row.id)
      ? 'ONLINE'
      : 'OFFLINE'
    : null
  const avatarKey = row.profile?.avatarKey
  return {
    publicRef: row.publicRef,
    nickname: row.nickname,
    tag: row.tag,
    avatarKey: isAvatarKey(avatarKey) ? avatarKey : DEFAULT_AVATAR_KEY,
    gender: row.gender,
    universityShortName: row.university?.shortName ?? null,
    presence,
  }
}

async function createFriendship(tx: Db, pairKey: string, now: Date): Promise<{ id: string }> {
  const [userOneId, userTwoId] = pairKey.split(':') as [string, string]
  return tx.friendship.create({
    data: { userOneId, userTwoId, pairKey, createdAt: now },
    select: { id: true },
  })
}

async function markRequest(
  tx: Db,
  input: { requestId: string; status: 'ACCEPTED' | 'REJECTED' | 'CANCELLED'; now: Date },
): Promise<void> {
  const updated = await tx.friendRequest.updateMany({
    where: { id: input.requestId, status: 'PENDING' },
    data: { status: input.status, pendingKey: null, respondedAt: input.now },
  })
  if (updated.count !== 1) throw new DbError('CONFLICT', REQUEST_GONE_MESSAGE)
}

// ---------------------------------------------------------------------------
// Overview (GET /api/friends)
// ---------------------------------------------------------------------------

/**
 * Everything the Friends, Requests and Blocked tabs show for one member.
 * Lists are newest first and capped at FRIENDS_LIST_LIMIT entries; counts are
 * the lengths of the returned lists. Non-active accounts disappear from the
 * friends and request lists (a blocked entry stays so it can be unblocked).
 */
export async function listFriendsOverview(
  prisma: Db,
  viewerId: string,
  now: Date = new Date(),
): Promise<FriendsOverview> {
  const [friendships, incomingRows, outgoingRows, blockRows] = await Promise.all([
    prisma.friendship.findMany({
      where: { OR: [{ userOneId: viewerId }, { userTwoId: viewerId }] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: FRIENDS_LIST_LIMIT,
      select: { createdAt: true, userOneId: true, userTwoId: true },
    }),
    prisma.friendRequest.findMany({
      where: { receiverId: viewerId, status: 'PENDING' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: FRIENDS_LIST_LIMIT,
      select: { id: true, senderId: true, createdAt: true },
    }),
    prisma.friendRequest.findMany({
      where: { senderId: viewerId, status: 'PENDING' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: FRIENDS_LIST_LIMIT,
      select: { id: true, receiverId: true, createdAt: true },
    }),
    prisma.block.findMany({
      where: { blockerId: viewerId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: FRIENDS_LIST_LIMIT,
      select: { blockedId: true, createdAt: true },
    }),
  ])

  const ids = new Set<string>()
  for (const row of friendships) ids.add(row.userOneId === viewerId ? row.userTwoId : row.userOneId)
  for (const row of incomingRows) ids.add(row.senderId)
  for (const row of outgoingRows) ids.add(row.receiverId)
  for (const row of blockRows) ids.add(row.blockedId)

  const users: MemberRow[] =
    ids.size === 0
      ? []
      : await prisma.user.findMany({
          where: { id: { in: [...ids] } },
          select: MEMBER_SELECT,
        })
  const byId = new Map(users.map((row) => [row.id, row]))
  const active = (id: string): MemberRow | null => {
    const row = byId.get(id)
    return row && row.status === 'ACTIVE' ? row : null
  }

  const friendEntries: Array<{ row: MemberRow; since: Date }> = []
  for (const friendship of friendships) {
    const row = active(
      friendship.userOneId === viewerId ? friendship.userTwoId : friendship.userOneId,
    )
    if (row) friendEntries.push({ row, since: friendship.createdAt })
  }
  const incomingEntries: Array<{ requestId: string; row: MemberRow; createdAt: Date }> = []
  for (const request of incomingRows) {
    const row = active(request.senderId)
    if (row) incomingEntries.push({ requestId: request.id, row, createdAt: request.createdAt })
  }
  const outgoingEntries: Array<{ requestId: string; row: MemberRow; createdAt: Date }> = []
  for (const request of outgoingRows) {
    const row = active(request.receiverId)
    if (row) outgoingEntries.push({ requestId: request.id, row, createdAt: request.createdAt })
  }
  const blockedEntries: Array<{ row: MemberRow; blockedAt: Date }> = []
  for (const block of blockRows) {
    const row = byId.get(block.blockedId)
    if (row) blockedEntries.push({ row, blockedAt: block.createdAt })
  }

  const visibleIds = [...friendEntries, ...incomingEntries, ...outgoingEntries].map(
    (entry) => entry.row.id,
  )
  const sharingIncoming = incomingEntries
    .filter((entry) => entry.row.settings?.shareCommonInterests ?? true)
    .map((entry) => entry.row.id)
  const [online, shared] = await Promise.all([
    onlineAmong(prisma, visibleIds, now),
    sharedInterestCounts(prisma, viewerId, sharingIncoming),
  ])

  const friends: FriendConnection[] = friendEntries.map((entry) => ({
    ...toFriendMember(entry.row, online),
    friendsSince: entry.since.toISOString(),
  }))
  const incoming: IncomingFriendRequest[] = incomingEntries.map((entry) => ({
    ...toFriendMember(entry.row, online),
    requestId: entry.requestId,
    sharedInterests:
      (entry.row.settings?.shareCommonInterests ?? true) ? (shared.get(entry.row.id) ?? 0) : null,
    createdAt: entry.createdAt.toISOString(),
  }))
  const outgoing: OutgoingFriendRequest[] = outgoingEntries.map((entry) => ({
    ...toFriendMember(entry.row, online),
    requestId: entry.requestId,
    createdAt: entry.createdAt.toISOString(),
  }))
  const blocked: BlockedMember[] = blockedEntries.map((entry) => ({
    publicRef: entry.row.publicRef,
    nickname: entry.row.nickname,
    tag: entry.row.tag,
    avatarKey: isAvatarKey(entry.row.profile?.avatarKey)
      ? entry.row.profile.avatarKey
      : DEFAULT_AVATAR_KEY,
    blockedAt: entry.blockedAt.toISOString(),
  }))

  return friendsOverviewSchema.parse({
    friends,
    incoming,
    outgoing,
    blocked,
    counts: {
      friends: friends.length,
      incoming: incoming.length,
      outgoing: outgoing.length,
      blocked: blocked.length,
    },
  })
}

// ---------------------------------------------------------------------------
// Exact full-handle lookup (POST /api/friends/lookup)
// ---------------------------------------------------------------------------

/**
 * Preview a member by their complete `Nickname#TAG` handle. Returns null for
 * every unsuccessful lookup: unknown tag, mismatched nickname, inactive
 * account, non-discoverable member or a block in either direction. The caller
 * answers all of them with the same generic message so a blocked member
 * never learns that a block exists. Looking up your own handle returns the
 * preview with relationship SELF.
 */
export async function lookupFriendByHandle(
  prisma: Db,
  viewerId: string,
  handle: string,
  now: Date = new Date(),
): Promise<FriendLookupResponse | null> {
  const parsed = normalizeHandle(handle)
  if (!parsed) return null
  const user = await prisma.user.findUnique({
    where: { tag: parsed.tag },
    select: { ...MEMBER_SELECT, nicknameLookup: true },
  })
  if (!user || user.nicknameLookup !== parsed.lookup || user.status !== 'ACTIVE') return null

  const isSelf = user.id === viewerId
  if (!isSelf) {
    if (user.settings?.discoverable === false) return null
    if (await blockedBetween(prisma, viewerId, user.id)) return null
  }

  const [relationship, online] = await Promise.all([
    relationshipFor(prisma, viewerId, user.id, isSelf),
    onlineAmong(prisma, [user.id], now),
  ])
  let sharedInterests: number | null = null
  if (!isSelf && (user.settings?.shareCommonInterests ?? true)) {
    sharedInterests = (await sharedInterestCounts(prisma, viewerId, [user.id])).get(user.id) ?? 0
  }

  return friendLookupResponseSchema.parse({
    member: toFriendMember(user, online),
    relationship,
    sharedInterests,
  })
}

// ---------------------------------------------------------------------------
// Sending requests (POST /api/friends/requests)
// ---------------------------------------------------------------------------

async function resolveSendTarget(
  prisma: Db,
  senderId: string,
  handle: string,
): Promise<{ id: string }> {
  const parsed = normalizeHandle(handle)
  if (!parsed) throw new DbError('NOT_FOUND', FRIEND_LOOKUP_NOT_FOUND)
  const user = await prisma.user.findUnique({
    where: { tag: parsed.tag },
    select: {
      id: true,
      nicknameLookup: true,
      status: true,
      settings: { select: { discoverable: true } },
    },
  })
  if (!user || user.nicknameLookup !== parsed.lookup) {
    throw new DbError('NOT_FOUND', FRIEND_LOOKUP_NOT_FOUND)
  }
  if (user.id === senderId) throw new DbError('CONFLICT', 'You cannot add yourself')
  if (user.status !== 'ACTIVE' || user.settings?.discoverable === false) {
    throw new DbError('NOT_FOUND', FRIEND_LOOKUP_NOT_FOUND)
  }
  if (await blockedBetween(prisma, senderId, user.id)) {
    throw new DbError('NOT_FOUND', FRIEND_LOOKUP_NOT_FOUND)
  }
  return user
}

/**
 * One attempt of the send flow inside a transaction.
 *
 *  - Already friends         -> CONFLICT "You are already friends"
 *  - Block in either way     -> CONFLICT "Interaction is blocked" (mapped to
 *                               the generic not-found answer by the handle flow)
 *  - Same sender pending     -> CONFLICT (duplicate prevented)
 *  - Reverse request pending -> crossed invitations: the pending request is
 *                               accepted, the friendship is created and the
 *                               original sender is notified (outcome ACCEPTED)
 *  - Otherwise               -> a new PENDING request + FRIEND_REQUEST notice
 */
async function attemptSendRequest(
  tx: Db,
  input: { senderId: string; receiverId: string },
  now: Date,
): Promise<FriendRequestOutcome> {
  const pairKey = canonicalPairKey(input.senderId, input.receiverId)
  const [friendship, block, pending, sender, receiver] = await Promise.all([
    tx.friendship.findUnique({ where: { pairKey }, select: { id: true } }),
    tx.block.findFirst({
      where: {
        OR: [
          { blockerId: input.senderId, blockedId: input.receiverId },
          { blockerId: input.receiverId, blockedId: input.senderId },
        ],
      },
      select: { id: true },
    }),
    tx.friendRequest.findUnique({
      where: { pendingKey: pairKey },
      select: { id: true, senderId: true },
    }),
    tx.user.findUnique({
      where: { id: input.senderId },
      select: { nickname: true, publicRef: true, status: true },
    }),
    tx.user.findUnique({ where: { id: input.receiverId }, select: { status: true } }),
  ])

  if (friendship) throw new DbError('CONFLICT', ALREADY_FRIENDS_MESSAGE)
  if (block) throw new DbError('CONFLICT', BLOCKED_MESSAGE)
  if (!sender || sender.status !== 'ACTIVE') {
    throw new DbError('NOT_FOUND', FRIEND_LOOKUP_NOT_FOUND)
  }
  if (!receiver || receiver.status !== 'ACTIVE') {
    throw new DbError('NOT_FOUND', FRIEND_LOOKUP_NOT_FOUND)
  }

  if (pending) {
    if (pending.senderId === input.senderId) throw new DbError('CONFLICT', ALREADY_PENDING_MESSAGE)
    // Crossed invitations: both members asked for each other. Accepting the
    // earlier request right here is the one deterministic outcome.
    await markRequest(tx, { requestId: pending.id, status: 'ACCEPTED', now })
    const created = await createFriendship(tx, pairKey, now)
    await tx.notification.create({
      data: {
        userId: pending.senderId,
        actorId: input.senderId,
        type: 'FRIEND_ACCEPTED',
        title: `${sender.nickname} accepted your friend request`,
        body: `You and ${sender.nickname} are now friends.`,
        data: {
          friendRef: sender.publicRef,
          actorRef: sender.publicRef,
          friendshipId: created.id,
        },
        dedupeKey: `friend-accepted:${created.id}:${pending.senderId}`,
      },
    })
    // The receiver's earlier "sent you a friend request" prompt is settled.
    await tx.notification.updateMany({
      where: {
        userId: input.receiverId,
        actorId: input.senderId,
        type: 'FRIEND_REQUEST',
        dismissedAt: null,
      },
      data: { dismissedAt: now, readAt: now },
    })
    return 'ACCEPTED'
  }

  const created = await tx.friendRequest.create({
    data: {
      senderId: input.senderId,
      receiverId: input.receiverId,
      pairKey,
      pendingKey: pairKey,
      status: 'PENDING',
      createdAt: now,
    },
    select: { id: true },
  })
  await tx.notification.create({
    data: {
      userId: input.receiverId,
      actorId: input.senderId,
      type: 'FRIEND_REQUEST',
      title: `${sender.nickname} sent you a friend request`,
      body: 'Open Friend requests to accept or decline it.',
      data: { requestId: created.id, actorRef: sender.publicRef },
      dedupeKey: `friend-request:${created.id}:${input.receiverId}`,
    },
  })
  return 'PENDING'
}

/**
 * Send a request from one member to another. Concurrent duplicate sends and
 * simultaneous crossed invitations are serialised by the unique `pending_key`
 * index: the losing writer retries once and the retry observes the committed
 * row (duplicate -> CONFLICT, crossed -> ACCEPTED).
 */
export async function sendFriendRequestTo(
  prisma: PrismaClient,
  input: { senderId: string; receiverId: string },
  now: Date = new Date(),
): Promise<FriendRequestOutcome> {
  if (input.senderId === input.receiverId) throw new DbError('CONFLICT', 'You cannot add yourself')
  try {
    return await prisma.$transaction((tx) => attemptSendRequest(tx, input, now))
  } catch (error) {
    if (!isUniqueViolation(error)) {
      rethrowDatabaseError(error)
    }
    try {
      return await prisma.$transaction((tx) => attemptSendRequest(tx, input, now))
    } catch (retryError) {
      rethrowDatabaseError(retryError)
    }
  }
}

/** Send a request by exact full handle; answers with the refreshed overview. */
export async function sendFriendRequestByHandle(
  prisma: PrismaClient,
  input: { senderId: string; handle: string },
  now: Date = new Date(),
): Promise<SendFriendRequestResult> {
  const target = await resolveSendTarget(prisma, input.senderId, input.handle)
  let outcome: FriendRequestOutcome
  try {
    outcome = await sendFriendRequestTo(
      prisma,
      { senderId: input.senderId, receiverId: target.id },
      now,
    )
  } catch (error) {
    // A block created between the lookup and the send must not reveal itself.
    if (
      error instanceof DbError &&
      error.kind === 'CONFLICT' &&
      error.message === BLOCKED_MESSAGE
    ) {
      throw new DbError('NOT_FOUND', FRIEND_LOOKUP_NOT_FOUND)
    }
    throw error
  }
  return { outcome, overview: await listFriendsOverview(prisma, input.senderId, now) }
}

// ---------------------------------------------------------------------------
// Responding, cancelling, removing
// ---------------------------------------------------------------------------

/** Accept a pending request. Only its receiver may accept; accepting twice fails. */
export async function acceptRequest(
  prisma: PrismaClient,
  input: { requestId: string; receiverId: string },
  now: Date = new Date(),
): Promise<FriendsOverview> {
  try {
    await prisma.$transaction(async (tx) => {
      const request = await tx.friendRequest.findUnique({
        where: { id: input.requestId },
        select: { id: true, senderId: true, receiverId: true, status: true },
      })
      if (!request || request.receiverId !== input.receiverId) {
        throw new DbError('NOT_FOUND', 'Friend request not found')
      }
      if (request.status !== 'PENDING') throw new DbError('CONFLICT', REQUEST_GONE_MESSAGE)
      await markRequest(tx, { requestId: request.id, status: 'ACCEPTED', now })
      const pairKey = canonicalPairKey(request.senderId, request.receiverId)
      const friendship = await createFriendship(tx, pairKey, now)
      const accepter = await tx.user.findUnique({
        where: { id: input.receiverId },
        select: { nickname: true, publicRef: true },
      })
      if (accepter) {
        await tx.notification.create({
          data: {
            userId: request.senderId,
            actorId: input.receiverId,
            type: 'FRIEND_ACCEPTED',
            title: `${accepter.nickname} accepted your friend request`,
            body: `You and ${accepter.nickname} are now friends.`,
            data: {
              friendRef: accepter.publicRef,
              actorRef: accepter.publicRef,
              friendshipId: friendship.id,
            },
            dedupeKey: `friend-accepted:${friendship.id}:${request.senderId}`,
          },
        })
        // Settle the accepter's "sent you a friend request" notification.
        await tx.notification.updateMany({
          where: {
            userId: input.receiverId,
            actorId: request.senderId,
            type: 'FRIEND_REQUEST',
            dismissedAt: null,
          },
          data: { dismissedAt: now, readAt: now },
        })
      }
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
  return listFriendsOverview(prisma, input.receiverId, now)
}

/** Decline a pending request. Only its receiver may decline; the sender is not notified. */
export async function declineRequest(
  prisma: PrismaClient,
  input: { requestId: string; receiverId: string },
  now: Date = new Date(),
): Promise<FriendsOverview> {
  try {
    await prisma.$transaction(async (tx) => {
      const request = await tx.friendRequest.findUnique({
        where: { id: input.requestId },
        select: { id: true, senderId: true, receiverId: true, status: true },
      })
      if (!request || request.receiverId !== input.receiverId) {
        throw new DbError('NOT_FOUND', 'Friend request not found')
      }
      if (request.status !== 'PENDING') throw new DbError('CONFLICT', REQUEST_GONE_MESSAGE)
      await markRequest(tx, { requestId: request.id, status: 'REJECTED', now })
      // Declining settles the receiver's notification for this request.
      await tx.notification.updateMany({
        where: {
          userId: input.receiverId,
          actorId: request.senderId,
          type: 'FRIEND_REQUEST',
          dismissedAt: null,
        },
        data: { dismissedAt: now, readAt: now },
      })
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
  return listFriendsOverview(prisma, input.receiverId, now)
}

/** Cancel an outgoing request. Only its sender may cancel. */
export async function cancelRequest(
  prisma: PrismaClient,
  input: { requestId: string; senderId: string },
  now: Date = new Date(),
): Promise<FriendsOverview> {
  try {
    await prisma.$transaction(async (tx) => {
      const request = await tx.friendRequest.findUnique({
        where: { id: input.requestId },
        select: { id: true, senderId: true, receiverId: true, status: true },
      })
      if (!request || request.senderId !== input.senderId) {
        throw new DbError('NOT_FOUND', 'Friend request not found')
      }
      if (request.status !== 'PENDING') throw new DbError('CONFLICT', REQUEST_GONE_MESSAGE)
      await markRequest(tx, { requestId: request.id, status: 'CANCELLED', now })
      // Cancelling withdraws the receiver's actionable notification too.
      await tx.notification.updateMany({
        where: {
          userId: request.receiverId,
          actorId: input.senderId,
          type: 'FRIEND_REQUEST',
          dismissedAt: null,
        },
        data: { dismissedAt: now },
      })
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
  return listFriendsOverview(prisma, input.senderId, now)
}

/** Remove an existing friendship (either member may). No notification is sent. */
export async function removeFriend(
  prisma: PrismaClient,
  input: { userId: string; otherUserId: string },
  now: Date = new Date(),
): Promise<FriendsOverview> {
  if (input.userId === input.otherUserId) throw new DbError('NOT_FOUND', 'Friend not found')
  const pairKey = canonicalPairKey(input.userId, input.otherUserId)
  const deleted = await prisma.friendship.deleteMany({ where: { pairKey } })
  if (deleted.count === 0) throw new DbError('NOT_FOUND', 'Friend not found')
  return listFriendsOverview(prisma, input.userId, now)
}

// ---------------------------------------------------------------------------
// Blocking
// ---------------------------------------------------------------------------

/**
 * Block a member (P10.02). One transaction: write the directed block, remove
 * any friendship between the pair, cancel pending requests in either
 * direction and dismiss stale friend notifications about the other member on
 * both sides so nobody keeps an actionable prompt. Blocking again is
 * idempotent. The blocked member is never notified.
 */
export async function blockMember(
  prisma: PrismaClient,
  input: { blockerId: string; blockedId: string },
  now: Date = new Date(),
): Promise<FriendsOverview> {
  if (input.blockerId === input.blockedId)
    throw new DbError('CONFLICT', 'You cannot block yourself')
  const pairKey = canonicalPairKey(input.blockerId, input.blockedId)
  try {
    await prisma.$transaction(async (tx) => {
      const target = await tx.user.findUnique({
        where: { id: input.blockedId },
        select: { id: true },
      })
      if (!target) throw new DbError('NOT_FOUND', 'Member not found')
      await tx.block.upsert({
        where: {
          blockerId_blockedId: { blockerId: input.blockerId, blockedId: input.blockedId },
        },
        create: { blockerId: input.blockerId, blockedId: input.blockedId, createdAt: now },
        update: {},
      })
      await tx.friendship.deleteMany({ where: { pairKey } })
      await tx.friendRequest.updateMany({
        where: { pairKey, status: 'PENDING' },
        data: { status: 'CANCELLED', pendingKey: null, respondedAt: now },
      })
      await tx.notification.updateMany({
        where: { userId: input.blockedId, actorId: input.blockerId, dismissedAt: null },
        data: { dismissedAt: now },
      })
      await tx.notification.updateMany({
        where: {
          userId: input.blockerId,
          actorId: input.blockedId,
          type: { in: ['FRIEND_REQUEST', 'FRIEND_ACCEPTED'] },
          dismissedAt: null,
        },
        data: { dismissedAt: now },
      })
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
  return listFriendsOverview(prisma, input.blockerId, now)
}

/**
 * Unblock a member you blocked. Only removes the block row: an earlier
 * friendship is NOT restored and a new request is needed to reconnect.
 */
export async function unblockMember(
  prisma: PrismaClient,
  input: { blockerId: string; blockedId: string },
  now: Date = new Date(),
): Promise<FriendsOverview> {
  const deleted = await prisma.block.deleteMany({
    where: { blockerId: input.blockerId, blockedId: input.blockedId },
  })
  if (deleted.count === 0) throw new DbError('NOT_FOUND', 'Block not found')
  return listFriendsOverview(prisma, input.blockerId, now)
}
