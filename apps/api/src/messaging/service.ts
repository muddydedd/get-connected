import {
  type DmConversationSummary,
  type DmMessage,
  type NotificationData,
  type NotificationType,
  type NotificationView,
  canonicalPairKey,
  DEFAULT_AVATAR_KEY,
  isAvatarKey,
} from '@getconnected/contracts'
import { messagingRepository, notificationsRepository, type PrismaClient } from '@getconnected/db'
import type { Logger } from '../logger.js'
import { emitToMember } from '../realtime/member-bridge.js'

/**
 * Private messages + scoped notifications service (Phase 16, P16.01-P16.03).
 *
 * Owns every durable side effect of a direct message after moderation and
 * authorization have passed in the transport:
 *  - persist the message (idempotent per clientMessageId) and bump the
 *    conversation;
 *  - push `dm:message` to the sockets of BOTH participants (the sender's
 *    other devices get the echo with `mine: true`, the friend receives
 *    `mine: false`), and only for those two members;
 *  - push a fresh personalized inbox row (`dm:conversation`) to both;
 *  - raise at most one unread MESSAGE notification per conversation for the
 *    recipient (scoped refs only, never a message preview) and keep the
 *    recipient's unread notification count in sync on every device;
 *  - advance read cursors and dismiss the conversation's MESSAGE
 *    notifications once read.
 *
 * The service never logs message bodies and never includes them in a
 * notification.
 */

export interface MemberIdentity {
  readonly userId: string
  readonly publicRef: string
}

export interface MessagingServiceDeps {
  prisma: PrismaClient
  logger: Logger
  now: () => Date
  /**
   * Phase 21: called once when a NEW direct message is stored and delivered
   * (never for an idempotent retry of an already stored client message id,
   * never for a rejected/blocked message). Receives internal references and
   * the client message id only: no body, nickname or handle. Must not throw.
   */
  onMessageAccepted?: (input: {
    conversationId: string
    conversationRef: string
    messageId: string
    messageRef: string
    senderId: string
    at: Date
  }) => void
}

export interface PushNotificationInput {
  recipient: MemberIdentity
  actorId?: string | null
  type: NotificationType
  title: string
  body?: string | null
  data?: NotificationData
  dedupeKey?: string | null
  expiresAt?: Date | null
}

export type DeliverDmOutcome =
  | { readonly ok: true; readonly message: DmMessage; readonly conversationRef: string }
  | { readonly ok: false; readonly code: 'CONVERSATION_UNAVAILABLE' }

export function memberBadgeOf(row: {
  publicRef: string
  nickname: string
  tag: string
  profile: { avatarKey: string } | null
}) {
  const avatarKey = row.profile?.avatarKey
  return {
    publicRef: row.publicRef,
    nickname: row.nickname,
    tag: row.tag,
    avatarKey: isAvatarKey(avatarKey) ? avatarKey : DEFAULT_AVATAR_KEY,
  }
}

export function createMessagingService(deps: MessagingServiceDeps) {
  const { prisma, logger } = deps
  const now = deps.now

  // ------------------------------------------------------------ notifications

  /** Recompute and push the recipient's unread notification count. */
  async function pushUnreadCount(recipient: MemberIdentity): Promise<number> {
    const unreadCount = await notificationsRepository.countUnreadNotifications(
      prisma,
      recipient.userId,
      now(),
    )
    emitToMember(recipient.publicRef, 'notification:changed', { unreadCount })
    return unreadCount
  }

  /**
   * Create one scoped notification (deduplicated by `dedupeKey`), push it to
   * the recipient's own sockets and refresh their unread count. Returns the
   * new view, or null when the event was a duplicate.
   */
  async function pushNotification(input: PushNotificationInput): Promise<NotificationView | null> {
    const created = await notificationsRepository.createNotification(prisma, {
      userId: input.recipient.userId,
      actorId: input.actorId ?? null,
      type: input.type,
      title: input.title,
      body: input.body ?? null,
      data: input.data,
      dedupeKey: input.dedupeKey ?? null,
      expiresAt: input.expiresAt ?? null,
      createdAt: now(),
    })
    if (!created.created) return null
    const row = await notificationsRepository.getNotificationByRef(prisma, {
      userId: input.recipient.userId,
      publicRef: created.publicRef,
    })
    if (!row) return null
    const view = notificationsRepository.toNotificationView(row)
    emitToMember(input.recipient.publicRef, 'notification:new', view)
    await pushUnreadCount(input.recipient)
    return view
  }

  /** Mark one notification read (idempotent) and refresh the caller's count. */
  async function readNotification(
    recipient: MemberIdentity,
    notificationRef: string,
  ): Promise<NotificationView | null> {
    const row = await notificationsRepository.markNotificationRead(
      prisma,
      { userId: recipient.userId, publicRef: notificationRef },
      now(),
    )
    if (!row) return null
    await pushUnreadCount(recipient)
    return notificationsRepository.toNotificationView(row)
  }

  /** Mark every live unread notification read. */
  async function readAllNotifications(
    recipient: MemberIdentity,
  ): Promise<{ updated: number; unreadCount: number }> {
    const updated = await notificationsRepository.markAllNotificationsRead(
      prisma,
      recipient.userId,
      now(),
    )
    const unreadCount = await pushUnreadCount(recipient)
    return { updated, unreadCount }
  }

  /** Dismiss one notification and refresh the caller's count. */
  async function dismissNotification(
    recipient: MemberIdentity,
    notificationRef: string,
  ): Promise<boolean> {
    const dismissed = await notificationsRepository.dismissNotification(
      prisma,
      { userId: recipient.userId, publicRef: notificationRef },
      now(),
    )
    if (dismissed) await pushUnreadCount(recipient)
    return dismissed
  }

  // -------------------------------------------------------------- conversations

  /** Push the caller's personalized inbox row to their own sockets. */
  async function publishConversation(recipient: MemberIdentity, conversationRef: string) {
    const summary = await messagingRepository.getConversationSummaryForMember(
      prisma,
      { conversationRef, userId: recipient.userId },
      now(),
    )
    if (summary) emitToMember(recipient.publicRef, 'dm:conversation', { conversation: summary })
    return summary
  }

  /** Push a fresh inbox row to both participants (after a new message). */
  async function publishConversationToBoth(
    conversationRef: string,
    first: MemberIdentity,
    second: MemberIdentity,
  ): Promise<void> {
    await Promise.all([
      publishConversation(first, conversationRef),
      publishConversation(second, conversationRef),
    ])
  }

  /**
   * Open (or reuse) the DIRECT conversation with one accepted, unblocked
   * friend. Returns null when the target is not an eligible friend - whether
   * because no friendship exists or because either side blocked the other,
   * so a block is never distinguishable from "not friends".
   */
  async function openConversation(
    caller: MemberIdentity,
    memberRef: string,
  ): Promise<DmConversationSummary | null> {
    const target = await prisma.user.findUnique({
      where: { publicRef: memberRef },
      select: { id: true, publicRef: true, status: true },
    })
    if (!target || target.status !== 'ACTIVE' || target.id === caller.userId) return null
    const [friends, blocked] = await Promise.all([
      prisma.friendship.findFirst({
        where: { pairKey: canonicalPairKey(caller.userId, target.id) },
        select: { id: true },
      }),
      prisma.block.findFirst({
        where: {
          OR: [
            { blockerId: caller.userId, blockedId: target.id },
            { blockerId: target.id, blockedId: caller.userId },
          ],
        },
        select: { id: true },
      }),
    ])
    if (!friends || blocked) return null
    const conversation = await messagingRepository.getOrCreateDirectConversation(
      prisma,
      caller.userId,
      target.id,
    )
    return messagingRepository.getConversationSummaryForMember(
      prisma,
      { conversationRef: conversation.publicRef, userId: caller.userId },
      now(),
    )
  }

  /** The caller's inbox: newest activity first, with the total unread count. */
  async function listInbox(
    caller: MemberIdentity,
  ): Promise<{ conversations: DmConversationSummary[]; unreadTotal: number }> {
    const conversations = await messagingRepository.listConversationSummaries(
      prisma,
      caller.userId,
      now(),
    )
    const unreadTotal = conversations.reduce((sum, row) => sum + row.unreadCount, 0)
    return { conversations, unreadTotal }
  }

  /**
   * Advance the caller's read cursor in one conversation they belong to and
   * dismiss that conversation's "sent you a message" notifications. Returns
   * null when the caller is not one of the two participants.
   */
  async function markConversationRead(input: {
    caller: MemberIdentity
    conversationRef: string
    lastReadMessageRef?: string
  }): Promise<{ readAt: string; unreadCount: number } | null> {
    const access = await messagingRepository.conversationAccess(prisma, {
      conversationRef: input.conversationRef,
      userId: input.caller.userId,
    })
    if (!access) return null
    let lastReadMessageId: string | null = null
    if (input.lastReadMessageRef) {
      const message = await prisma.message.findFirst({
        where: { publicRef: input.lastReadMessageRef, conversationId: access.conversationId },
        select: { id: true },
      })
      if (message) lastReadMessageId = message.id
    }
    const readAt = await messagingRepository.markRead(
      prisma,
      {
        conversationId: access.conversationId,
        userId: input.caller.userId,
        lastReadMessageId,
      },
      now(),
    )
    await notificationsRepository.dismissMessageNotificationsForConversation(
      prisma,
      { userId: input.caller.userId, conversationRef: access.conversationRef },
      now(),
    )
    const summary = await publishConversation(input.caller, access.conversationRef)
    await pushUnreadCount(input.caller)
    return { readAt: readAt.toISOString(), unreadCount: summary?.unreadCount ?? 0 }
  }

  /**
   * Persist and fan out one authorized, moderated direct message. Every send
   * re-checks durable access: only accepted, unblocked, active friends can
   * exchange new messages; otherwise `CONVERSATION_UNAVAILABLE`.
   */
  async function deliverDirectMessage(input: {
    sender: MemberIdentity
    conversationRef: string
    body: string
    clientMessageId: string
  }): Promise<DeliverDmOutcome> {
    const access = await messagingRepository.conversationAccess(prisma, {
      conversationRef: input.conversationRef,
      userId: input.sender.userId,
    })
    if (!access || !access.canSend) return { ok: false, code: 'CONVERSATION_UNAVAILABLE' }

    const { message: stored, created } = await messagingRepository.sendMessage(prisma, {
      conversationId: access.conversationId,
      senderId: input.sender.userId,
      body: input.body,
      clientMessageId: input.clientMessageId,
    })

    const other: MemberIdentity = {
      userId: access.otherUserId,
      publicRef: access.otherPublicRef,
    }
    const mine = messagingRepository.toDmMessage(
      stored,
      access.conversationRef,
      input.sender.publicRef,
    )
    if (!created) {
      // Idempotent retry of a stored clientMessageId: acknowledge the stored
      // message to the retrying sender, but never push `dm:message`, bump the
      // inbox again or raise another notification.
      return { ok: true, message: mine, conversationRef: access.conversationRef }
    }
    const theirs = messagingRepository.toDmMessage(stored, access.conversationRef, other.publicRef)
    emitToMember(input.sender.publicRef, 'dm:message', {
      conversationRef: access.conversationRef,
      message: mine,
    })

    // One unread "sent you a message" notification per conversation: scoped
    // refs only, no preview. A retry of the same client message (same stored
    // messageRef) is deduplicated by the recipient-bound dedupe key.
    //
    // This runs BEFORE the recipient's `dm:message`: a recipient who is
    // looking at the open conversation acknowledges the message immediately
    // (`dm:read`), and that acknowledgement has to find the notice so it can
    // dismiss it. Otherwise a member reading a live message would be left
    // with an unread "sent you a message" row for a message they just read.
    try {
      const existing = await prisma.notification.findFirst({
        where: {
          userId: other.userId,
          type: 'MESSAGE',
          dismissedAt: null,
          readAt: null,
          data: { path: ['conversationRef'], equals: access.conversationRef },
        },
        select: { id: true },
      })
      if (!existing) {
        const senderRow = await prisma.user.findUnique({
          where: { id: input.sender.userId },
          select: { nickname: true },
        })
        const nickname = senderRow?.nickname ?? 'A friend'
        await pushNotification({
          recipient: other,
          actorId: input.sender.userId,
          type: 'MESSAGE',
          title: `${nickname} sent you a message`,
          body: 'Open Messages to reply.',
          data: {
            actorRef: input.sender.publicRef,
            conversationRef: access.conversationRef,
            messageRef: stored.publicRef,
          },
          dedupeKey: `message:${access.conversationRef}:${other.userId}:${stored.publicRef}`,
        })
      }
    } catch (error) {
      // Notification fan-out never fails a delivered message.
      logger.warn('message notification failed', {
        error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
      })
    }

    await publishConversationToBoth(access.conversationRef, input.sender, other)
    emitToMember(other.publicRef, 'dm:message', {
      conversationRef: access.conversationRef,
      message: theirs,
    })

    // Phase 21: one accepted direct message for the owner analytics counters.
    // Only reached for a newly created row (retries returned above).
    try {
      deps.onMessageAccepted?.({
        conversationId: access.conversationId,
        conversationRef: access.conversationRef,
        messageId: input.clientMessageId,
        messageRef: stored.publicRef,
        senderId: input.sender.userId,
        at: new Date(stored.createdAt),
      })
    } catch (error) {
      logger.warn('message accepted hook failed', {
        error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
      })
    }

    return { ok: true, message: mine, conversationRef: access.conversationRef }
  }

  /**
   * Tell both sides of a conversation that the ability to send may have
   * changed (friend removed, block added, invite accepted...). Emits only the
   * neutral inbox row (`canSend`), so a block is never revealed to the person
   * who was blocked.
   */
  async function publishAccessChangeForPair(
    first: MemberIdentity,
    second: MemberIdentity,
  ): Promise<void> {
    const conversation = await prisma.conversation.findUnique({
      where: { pairKey: canonicalPairKey(first.userId, second.userId) },
      select: { publicRef: true },
    })
    if (!conversation) return
    await publishConversationToBoth(conversation.publicRef, first, second)
  }

  /** Resolve a member identity (id + publicRef) from an internal user id. */
  async function identityOf(userId: string): Promise<MemberIdentity | null> {
    const row = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, publicRef: true },
    })
    return row ? { userId: row.id, publicRef: row.publicRef } : null
  }

  return {
    pushNotification,
    pushUnreadCount,
    readNotification,
    readAllNotifications,
    dismissNotification,
    publishConversation,
    publishConversationToBoth,
    publishAccessChangeForPair,
    openConversation,
    listInbox,
    markConversationRead,
    deliverDirectMessage,
    identityOf,
  }
}

export type MessagingService = ReturnType<typeof createMessagingService>
