import {
  buildPage,
  canonicalPairKey,
  decodeCursor,
  DEFAULT_AVATAR_KEY,
  encodeCursor,
  isAvatarKey,
  MESSAGE_PREVIEW_MAX,
  paginationQuerySchema,
  type DmConversationSummary,
  type DmLastMessage,
  type DmMessage,
  type DmParticipant,
  type Page,
  type PaginationQuery,
} from '@getconnected/contracts'
import { DbError, classifyDatabaseError, rethrowDatabaseError } from '../errors.js'
import type { PrismaClient } from '../generated/prisma/client.js'
import type { Db } from './accounts.js'

/**
 * Durable member messaging repository (P02.03 boundary).
 *
 * Only member conversations live in PostgreSQL: DIRECT conversations between
 * two members (for example friends) and GROUP friend rooms. Routine stranger
 * chat and guest identities are temporary live-state buffers and have no table
 * or repository here on purpose.
 */

export interface DirectConversationRef {
  id: string
  publicRef: string
}

/** One DIRECT conversation per unordered member pair (unique conversations.pair_key). */
export async function getOrCreateDirectConversation(
  prisma: PrismaClient,
  firstUserId: string,
  secondUserId: string,
): Promise<DirectConversationRef> {
  if (firstUserId === secondUserId)
    throw new DbError('CONFLICT', 'A conversation needs two members')
  const pairKey = canonicalPairKey(firstUserId, secondUserId)
  const [userOneId, userTwoId] = pairKey.split(':') as [string, string]

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.conversation.findUnique({
        where: { pairKey },
        select: { id: true, publicRef: true },
      })
      if (existing) return existing
      return await tx.conversation.create({
        data: {
          kind: 'DIRECT',
          pairKey,
          userOneId,
          userTwoId,
          participants: { create: [{ userId: userOneId }, { userId: userTwoId }] },
        },
        select: { id: true, publicRef: true },
      })
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export interface MessageView {
  publicRef: string
  kind: 'TEXT' | 'SYSTEM'
  body: string
  senderPublicRef: string | null
  clientMessageId: string | null
  createdAt: string
}

interface MessageRow {
  publicRef: string
  kind: 'TEXT' | 'SYSTEM'
  body: string
  clientMessageId: string | null
  createdAt: Date
  sender: { publicRef: string } | null
}

function toMessageView(row: MessageRow): MessageView {
  return {
    publicRef: row.publicRef,
    kind: row.kind,
    body: row.body,
    senderPublicRef: row.sender?.publicRef ?? null,
    clientMessageId: row.clientMessageId,
    createdAt: row.createdAt.toISOString(),
  }
}

const messageSelect = {
  publicRef: true,
  kind: true,
  body: true,
  clientMessageId: true,
  createdAt: true,
  sender: { select: { publicRef: true } },
} as const

/**
 * Append a TEXT message. When `clientMessageId` is supplied the write is
 * idempotent per (conversation, sender): a retry returns the stored message
 * instead of creating a duplicate (unique constraint backs this).
 */
export async function sendMessage(
  prisma: PrismaClient,
  input: {
    conversationId: string
    senderId: string
    body: string
    clientMessageId?: string | null
  },
): Promise<{ message: MessageView; created: boolean }> {
  const body = input.body.trim()
  if (body.length < 1 || body.length > 2000)
    throw new DbError('CHECK_VIOLATION', 'Message body must be 1-2000 characters')
  const clientMessageId = input.clientMessageId ?? null

  try {
    const row = await prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: {
          conversationId: input.conversationId,
          senderId: input.senderId,
          kind: 'TEXT',
          body,
          clientMessageId,
        },
        select: messageSelect,
      })
      // The inbox sorts by the newest activity: every accepted message bumps
      // the conversation so it floats to the top of both participants' lists.
      await tx.conversation.update({
        where: { id: input.conversationId },
        data: { updatedAt: new Date() },
      })
      return created
    })
    return { message: toMessageView(row), created: true }
  } catch (error) {
    const classified = classifyDatabaseError(error)
    if (clientMessageId && classified?.kind === 'UNIQUE_VIOLATION') {
      // A retry of the same client message id: return the stored message with
      // `created: false` so callers acknowledge it without delivering it twice.
      const existing = await prisma.message.findFirst({
        where: { conversationId: input.conversationId, senderId: input.senderId, clientMessageId },
        select: messageSelect,
      })
      if (existing) return { message: toMessageView(existing), created: false }
    }
    if (classified) throw classified
    throw error
  }
}

/** Newest-first keyset pagination on (created_at, id). */
export async function listMessages(
  prisma: Db,
  conversationId: string,
  query: Partial<PaginationQuery> = {},
): Promise<Page<MessageView>> {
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
    cursorFilter = { OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }] }
  }

  const rows = await prisma.message.findMany({
    where: { AND: [{ conversationId }, cursorFilter] },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    select: { ...messageSelect, id: true },
  })

  const page = buildPage(rows, limit, (row) =>
    encodeCursor([row.createdAt.toISOString(), row.id], 'desc'),
  )
  return { items: page.items.map(toMessageView), nextCursor: page.nextCursor }
}

/** Advance the member's read cursor for a conversation. */
export async function markRead(
  prisma: Db,
  input: { conversationId: string; userId: string; lastReadMessageId?: string | null },
  now: Date = new Date(),
): Promise<Date> {
  const lastReadAt = now
  await prisma.readCursor.upsert({
    where: {
      conversationId_userId: { conversationId: input.conversationId, userId: input.userId },
    },
    create: {
      conversationId: input.conversationId,
      userId: input.userId,
      lastReadAt,
      lastReadMessageId: input.lastReadMessageId ?? null,
    },
    update: { lastReadAt, lastReadMessageId: input.lastReadMessageId ?? null },
  })
  return lastReadAt
}

// ---------------------------------------------------------------------------
// Phase 16 (P16.01/P16.02): inbox, unread counts and DM access rules
// ---------------------------------------------------------------------------

/**
 * Durable DM access for one member and one DIRECT conversation. Friends can
 * exchange messages; after an unfriend or a block either way the history stays
 * readable for the two original participants but `canSend` turns false. A
 * non-participant gets `null` (and therefore never learns the conversation
 * exists, let alone whether a block is involved).
 */
export interface DmAccess {
  conversationId: string
  conversationRef: string
  otherUserId: string
  otherPublicRef: string
  canSend: boolean
}

/** Only accepted, unblocked, active friends can exchange new direct messages. */
export async function canMembersMessage(
  db: Db,
  firstUserId: string,
  secondUserId: string,
): Promise<boolean> {
  if (firstUserId === secondUserId) return false
  const pairKey = canonicalPairKey(firstUserId, secondUserId)
  const [friendship, block] = await Promise.all([
    db.friendship.findFirst({ where: { pairKey }, select: { id: true } }),
    db.block.findFirst({
      where: {
        OR: [
          { blockerId: firstUserId, blockedId: secondUserId },
          { blockerId: secondUserId, blockedId: firstUserId },
        ],
      },
      select: { id: true },
    }),
  ])
  return friendship !== null && block === null
}

export async function conversationAccess(
  db: Db,
  input: { conversationRef?: string; conversationId?: string; userId: string },
): Promise<DmAccess | null> {
  const conversation = await db.conversation.findFirst({
    where: {
      kind: 'DIRECT',
      ...(input.conversationRef ? { publicRef: input.conversationRef } : {}),
      ...(input.conversationId ? { id: input.conversationId } : {}),
      participants: { some: { userId: input.userId } },
    },
    select: { id: true, publicRef: true, userOneId: true, userTwoId: true },
  })
  if (!conversation) return null
  const otherUserId =
    conversation.userOneId === input.userId ? conversation.userTwoId : conversation.userOneId
  if (!otherUserId) return null
  const [other, canSend] = await Promise.all([
    db.user.findUnique({ where: { id: otherUserId }, select: { publicRef: true, status: true } }),
    canMembersMessage(db, input.userId, otherUserId),
  ])
  if (!other) return null
  return {
    conversationId: conversation.id,
    conversationRef: conversation.publicRef,
    otherUserId,
    otherPublicRef: other.publicRef,
    canSend: canSend && other.status === 'ACTIVE',
  }
}

const participantUserSelect = {
  id: true,
  publicRef: true,
  nickname: true,
  tag: true,
  gender: true,
  status: true,
  profile: { select: { avatarKey: true } },
  settings: { select: { showPresence: true } },
  university: { select: { shortName: true } },
} as const

interface ParticipantUserRow {
  id: string
  publicRef: string
  nickname: string
  tag: string
  gender: DmParticipant['gender']
  status: 'ACTIVE' | 'SUSPENDED' | 'BANNED'
  profile: { avatarKey: string } | null
  settings: { showPresence: boolean } | null
  university: { shortName: string } | null
}

function toDmParticipant(row: ParticipantUserRow, online: boolean): DmParticipant {
  const avatarKey = row.profile?.avatarKey
  const showPresence = row.settings?.showPresence ?? true
  return {
    publicRef: row.publicRef,
    nickname: row.nickname,
    tag: row.tag,
    avatarKey: isAvatarKey(avatarKey) ? avatarKey : DEFAULT_AVATAR_KEY,
    universityShortName: row.university?.shortName ?? null,
    gender: row.gender,
    online: showPresence && online,
  }
}

function previewBody(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim()
  return flat.length > MESSAGE_PREVIEW_MAX ? `${flat.slice(0, MESSAGE_PREVIEW_MAX - 1)}…` : flat
}

/**
 * Inbox rows for one member: only DIRECT conversations they take part in,
 * newest activity first. Each row carries the other participant's public
 * badge, the newest message preview, the caller's unread count and whether
 * sending is currently allowed.
 */
export async function listConversationSummaries(
  prisma: Db,
  userId: string,
  now: Date = new Date(),
): Promise<DmConversationSummary[]> {
  const conversations = await prisma.conversation.findMany({
    where: {
      kind: 'DIRECT',
      participants: { some: { userId } },
      userOneId: { not: null },
      userTwoId: { not: null },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take: 200,
    select: { id: true, publicRef: true, userOneId: true, userTwoId: true, updatedAt: true },
  })
  if (conversations.length === 0) return []

  const otherIdOf = (row: (typeof conversations)[number]): string =>
    row.userOneId === userId ? (row.userTwoId as string) : (row.userOneId as string)
  const otherIds = [...new Set(conversations.map(otherIdOf))]
  const conversationIds = conversations.map((row) => row.id)
  const pairKeys = otherIds.map((otherId) => canonicalPairKey(userId, otherId))

  const [users, sessions, friendships, blocks, cursors, lastMessages] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: otherIds } }, select: participantUserSelect }),
    prisma.session.findMany({
      where: { userId: { in: otherIds }, revokedAt: null, expiresAt: { gt: now } },
      select: { userId: true },
      distinct: ['userId'],
    }),
    prisma.friendship.findMany({ where: { pairKey: { in: pairKeys } }, select: { pairKey: true } }),
    prisma.block.findMany({
      where: {
        OR: [
          { blockerId: userId, blockedId: { in: otherIds } },
          { blockedId: userId, blockerId: { in: otherIds } },
        ],
      },
      select: { blockerId: true, blockedId: true },
    }),
    prisma.readCursor.findMany({
      where: { userId, conversationId: { in: conversationIds } },
      select: { conversationId: true, lastReadAt: true },
    }),
    Promise.all(
      conversations.map((row) =>
        prisma.message.findFirst({
          where: { conversationId: row.id },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { body: true, kind: true, createdAt: true, senderId: true },
        }),
      ),
    ),
  ])

  const userById = new Map(users.map((row) => [row.id, row]))
  const online = new Set(sessions.map((row) => row.userId))
  const friendPairs = new Set(friendships.map((row) => row.pairKey))
  const blockedUsers = new Set<string>()
  for (const row of blocks) {
    blockedUsers.add(row.blockerId === userId ? row.blockedId : row.blockerId)
  }
  const readAtByConversation = new Map(cursors.map((row) => [row.conversationId, row.lastReadAt]))

  const unreadCounts = await Promise.all(
    conversations.map((row) => {
      const readAt = readAtByConversation.get(row.id)
      return prisma.message.count({
        where: {
          conversationId: row.id,
          senderId: { not: userId },
          ...(readAt ? { createdAt: { gt: readAt } } : {}),
        },
      })
    }),
  )

  const summaries: DmConversationSummary[] = []
  conversations.forEach((row, index) => {
    const otherId = otherIdOf(row)
    const other = userById.get(otherId)
    if (!other) return
    const last = lastMessages[index]
    const lastMessage: DmLastMessage | null = last
      ? {
          body: previewBody(last.body),
          sentAt: last.createdAt.toISOString(),
          mine: last.senderId === userId,
          kind: last.kind,
        }
      : null
    const isFriend = friendPairs.has(canonicalPairKey(userId, otherId))
    summaries.push({
      ref: row.publicRef,
      other: toDmParticipant(other, online.has(otherId)),
      lastMessage,
      unreadCount: unreadCounts[index] ?? 0,
      canSend: isFriend && !blockedUsers.has(otherId) && other.status === 'ACTIVE',
      updatedAt: row.updatedAt.toISOString(),
    })
  })
  return summaries
}

/** One inbox row, or null when the caller is not one of the two participants. */
export async function getConversationSummaryForMember(
  prisma: Db,
  input: { conversationRef: string; userId: string },
  now: Date = new Date(),
): Promise<DmConversationSummary | null> {
  const access = await conversationAccess(prisma, {
    conversationRef: input.conversationRef,
    userId: input.userId,
  })
  if (!access) return null
  const all = await listConversationSummaries(prisma, input.userId, now)
  return all.find((row) => row.ref === access.conversationRef) ?? null
}

/** Unread direct messages across every conversation the member takes part in. */
export async function countUnreadMessages(prisma: Db, userId: string): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ count: number }>>`
    SELECT count(*)::int AS count
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    LEFT JOIN read_cursors r ON r.conversation_id = c.id AND r.user_id = ${userId}::uuid
    WHERE c.kind = 'DIRECT'
      AND (c.user_one_id = ${userId}::uuid OR c.user_two_id = ${userId}::uuid)
      AND m.kind = 'TEXT'
      AND (m.sender_id IS NULL OR m.sender_id <> ${userId}::uuid)
      AND (r.last_read_at IS NULL OR m.created_at > r.last_read_at)
  `
  return rows[0]?.count ?? 0
}

/** Project a stored message for one participant (`mine` is relative to them). */
export function toDmMessage(
  row: MessageView,
  conversationRef: string,
  viewerPublicRef: string,
): DmMessage {
  return {
    ref: row.publicRef,
    conversationRef,
    kind: row.kind,
    body: row.body,
    senderRef: row.senderPublicRef,
    clientMessageId: row.clientMessageId,
    mine: row.senderPublicRef === viewerPublicRef,
    sentAt: row.createdAt,
  }
}

/** Newest-first page of stored DM rows inside one conversation. */
export async function listConversationMessages(
  prisma: Db,
  conversationId: string,
  query: Partial<PaginationQuery> = {},
): Promise<Page<MessageView>> {
  return listMessages(prisma, conversationId, query)
}
