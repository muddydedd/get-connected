import {
  buildPage,
  decodeCursor,
  DEFAULT_AVATAR_KEY,
  encodeCursor,
  isAvatarKey,
  notificationDataSchema,
  notificationTarget,
  notificationViewSchema,
  type NotificationTab,
  type NotificationType,
  type NotificationView,
} from '@getconnected/contracts'
import { DbError, classifyDatabaseError, rethrowDatabaseError } from '../errors.js'
import type { Prisma, PrismaClient } from '../generated/prisma/client.js'
import type { Db } from './accounts.js'

/**
 * Scoped member notifications repository (P16.03).
 *
 * A notification says that something happened and where to decide it. It
 * never stores or renders a message body, token or email: `data` holds only
 * scoped references (actor ref, conversation ref, invite ref ...). The
 * recipient-bound `dedupeKey` makes a repeated event (retry, duplicate accept,
 * re-emitted invite) a no-op instead of a second row.
 */

const NOTIFICATION_PAGE_MAX = 100

export interface NotificationActorRow {
  publicRef: string
  nickname: string
  tag: string
  profile: { avatarKey: string } | null
}

export interface NotificationRow {
  id: string
  publicRef: string
  userId: string
  actorId: string | null
  type: NotificationType
  title: string
  body: string | null
  data: unknown
  dedupeKey: string | null
  createdAt: Date
  readAt: Date | null
  dismissedAt: Date | null
  expiresAt: Date | null
  actor: NotificationActorRow | null
}

const notificationSelect = {
  id: true,
  publicRef: true,
  userId: true,
  actorId: true,
  type: true,
  title: true,
  body: true,
  data: true,
  dedupeKey: true,
  createdAt: true,
  readAt: true,
  dismissedAt: true,
  expiresAt: true,
  actor: {
    select: {
      publicRef: true,
      nickname: true,
      tag: true,
      profile: { select: { avatarKey: true } },
    },
  },
} as const

export interface CreateNotificationInput {
  userId: string
  actorId?: string | null
  type: NotificationType
  title: string
  body?: string | null
  data?: NotificationDataInput
  dedupeKey?: string | null
  expiresAt?: Date | null
  createdAt?: Date
}

/** Scoped references only; anything else is dropped before it reaches the row. */
export interface NotificationDataInput {
  actorRef?: string
  requestId?: string
  friendRef?: string
  conversationRef?: string
  messageRef?: string
  inviteRef?: string
  roomType?: 'duo' | 'squad'
  gameType?: 'LUDO' | 'CHESS'
  inviteStatus?: 'ACCEPTED' | 'DECLINED'
}

function cleanData(data: NotificationDataInput | undefined): Prisma.InputJsonValue | undefined {
  if (!data) return undefined
  const entries = Object.entries(data).filter(([, value]) => value !== undefined)
  return entries.length > 0 ? (Object.fromEntries(entries) as Prisma.InputJsonValue) : undefined
}

export interface CreateNotificationResult {
  created: boolean
  publicRef: string
}

/**
 * Insert one notification. With a `dedupeKey`, a repeated event returns the
 * existing row's ref and `created: false` - never a duplicate row.
 */
export async function createNotification(
  db: Db | PrismaClient,
  input: CreateNotificationInput,
): Promise<CreateNotificationResult> {
  try {
    const row = await db.notification.create({
      data: {
        userId: input.userId,
        actorId: input.actorId ?? null,
        type: input.type,
        title: input.title.slice(0, 120),
        body: input.body ? input.body.slice(0, 500) : null,
        data: cleanData(input.data),
        dedupeKey: input.dedupeKey ?? null,
        expiresAt: input.expiresAt ?? null,
        ...(input.createdAt ? { createdAt: input.createdAt } : {}),
      },
      select: { publicRef: true },
    })
    return { created: true, publicRef: row.publicRef }
  } catch (error) {
    const classified = classifyDatabaseError(error)
    if (input.dedupeKey && classified?.kind === 'UNIQUE_VIOLATION') {
      const existing = await db.notification.findUnique({
        where: { dedupeKey: input.dedupeKey },
        select: { publicRef: true },
      })
      if (existing) return { created: false, publicRef: existing.publicRef }
    }
    if (classified) throw classified
    throw error
  }
}

/** Fetch a single notification the member owns (used after create/read). */
export async function getNotificationByRef(
  db: Db,
  input: { userId: string; publicRef: string },
): Promise<NotificationRow | null> {
  return db.notification.findFirst({
    where: { publicRef: input.publicRef, userId: input.userId },
    select: notificationSelect,
  })
}

function parseData(raw: unknown): NotificationView['data'] {
  const parsed = notificationDataSchema.safeParse(raw ?? {})
  return parsed.success ? parsed.data : {}
}

/** Project a stored row to the public, preview-free notification view. */
export function toNotificationView(row: NotificationRow): NotificationView {
  const data = parseData(row.data)
  const actorKey = row.actor?.profile?.avatarKey
  return notificationViewSchema.parse({
    ref: row.publicRef,
    type: row.type,
    actor: row.actor
      ? {
          publicRef: row.actor.publicRef,
          nickname: row.actor.nickname,
          tag: row.actor.tag,
          avatarKey: isAvatarKey(actorKey) ? actorKey : DEFAULT_AVATAR_KEY,
        }
      : null,
    actionText: row.type === 'SYSTEM' ? row.title : actionFor(row.type, data),
    title: row.title,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt ? row.readAt.toISOString() : null,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    target: notificationTarget(row.type, data),
    data,
  })
}

function actionFor(type: NotificationType, data: NotificationView['data']): string {
  switch (type) {
    case 'FRIEND_REQUEST':
      return 'sent you a friend request'
    case 'FRIEND_ACCEPTED':
      return 'accepted your request'
    case 'MESSAGE':
      return 'sent you a message'
    case 'ROOM_INVITE': {
      const label = data.roomType === 'squad' ? 'Squad room' : 'Duo room'
      if (data.inviteStatus === 'ACCEPTED') return `accepted your ${label} invitation`
      if (data.inviteStatus === 'DECLINED') return `declined your ${label} invitation`
      return `invited you to a ${label}`
    }
    case 'GAME_INVITE': {
      const game = data.gameType === 'CHESS' ? 'Chess' : 'Ludo'
      if (data.inviteStatus === 'ACCEPTED') return `accepted your ${game} invitation`
      if (data.inviteStatus === 'DECLINED') return `declined your ${game} invitation`
      return `invited you to play ${game}`
    }
    case 'REPORT_UPDATE':
      return 'updated your report'
    case 'MODERATION':
      return 'sent you a moderation notice'
    case 'SYSTEM':
      return 'sent you a notice'
  }
}

function liveWhere(userId: string, now: Date): Prisma.NotificationWhereInput {
  return {
    userId,
    dismissedAt: null,
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  }
}

/** Unread, undismissed, unexpired notifications for one member. */
export async function countUnreadNotifications(
  db: Db,
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  return db.notification.count({ where: { ...liveWhere(userId, now), readAt: null } })
}

export interface ListNotificationsInput {
  userId: string
  tab: NotificationTab
  limit?: number
  cursor?: string | null
}

export interface NotificationPage {
  items: NotificationRow[]
  nextCursor: string | null
  unreadCount: number
}

function decodeNotificationCursor(cursor: string): { createdAt: Date; id: string } {
  const decoded = decodeCursor(cursor)
  if (!decoded || decoded.key.length !== 2)
    throw new DbError('CONFLICT', 'Invalid pagination cursor')
  const [createdAtIso, id] = decoded.key as [string, string]
  const createdAt = new Date(createdAtIso)
  if (Number.isNaN(createdAt.getTime())) throw new DbError('CONFLICT', 'Invalid pagination cursor')
  return { createdAt, id }
}

/** Newest-first keyset page of the member's notifications, All or Unread tab. */
export async function listNotifications(
  db: Db,
  input: ListNotificationsInput,
  now: Date = new Date(),
): Promise<NotificationPage> {
  const limit = Math.min(Math.max(1, input.limit ?? 30), NOTIFICATION_PAGE_MAX)
  const filters: Prisma.NotificationWhereInput[] = [liveWhere(input.userId, now)]
  if (input.tab === 'unread') filters.push({ readAt: null })
  if (input.cursor) {
    const { createdAt, id } = decodeNotificationCursor(input.cursor)
    filters.push({ OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }] })
  }
  const [rows, unreadCount] = await Promise.all([
    db.notification.findMany({
      where: { AND: filters },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: { ...notificationSelect, id: true },
    }),
    countUnreadNotifications(db, input.userId, now),
  ])
  const page = buildPage(rows, limit, (row) =>
    encodeCursor([row.createdAt.toISOString(), row.id], 'desc'),
  )
  return { items: page.items, nextCursor: page.nextCursor, unreadCount }
}

/**
 * Mark one notification read. Re-reading is idempotent: the first read time is
 * kept. Returns null when the row does not belong to the member or is gone.
 */
export async function markNotificationRead(
  db: Db,
  input: { userId: string; publicRef: string },
  now: Date = new Date(),
): Promise<NotificationRow | null> {
  const existing = await db.notification.findFirst({
    where: { publicRef: input.publicRef, userId: input.userId, dismissedAt: null },
    select: { id: true, readAt: true },
  })
  if (!existing) return null
  if (existing.readAt === null) {
    await db.notification.updateMany({
      where: { id: existing.id, readAt: null },
      data: { readAt: now },
    })
  }
  return getNotificationByRef(db, { userId: input.userId, publicRef: input.publicRef })
}

/** Mark every live unread notification of one member read. Returns rows updated. */
export async function markAllNotificationsRead(
  db: Db,
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  const result = await db.notification.updateMany({
    where: { ...liveWhere(userId, now), readAt: null },
    data: { readAt: now },
  })
  return result.count
}

/** Dismiss one notification (removed from All and Unread). */
export async function dismissNotification(
  db: Db,
  input: { userId: string; publicRef: string },
  now: Date = new Date(),
): Promise<boolean> {
  const result = await db.notification.updateMany({
    where: { publicRef: input.publicRef, userId: input.userId, dismissedAt: null },
    data: { dismissedAt: now },
  })
  return result.count > 0
}

/**
 * Dismiss the "sent you a message" notifications for one conversation once
 * the recipient has read it, so the next unread message can raise a fresh one.
 */
export async function dismissMessageNotificationsForConversation(
  db: Db,
  input: { userId: string; conversationRef: string },
  now: Date = new Date(),
): Promise<number> {
  const result = await db.notification.updateMany({
    where: {
      userId: input.userId,
      type: 'MESSAGE',
      dismissedAt: null,
      data: { path: ['conversationRef'], equals: input.conversationRef },
    },
    data: { dismissedAt: now, readAt: now },
  })
  return result.count
}

/**
 * Map a repository failure to the stable DbError kinds the API understands.
 * Kept for symmetry with the other repositories.
 */
export function rethrowNotificationError(error: unknown): never {
  rethrowDatabaseError(error)
}
