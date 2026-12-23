/**
 * Account deletion and scheduled retention cleanup (Phase 22, P22.01).
 *
 * Two operations live here so they share one retention policy and one set of
 * foreign-key rules (see docs/DATA-RETENTION.md):
 *
 *  - `deleteMemberAccount` permanently removes one member account inside a
 *    single transaction. Everything that belongs to the account goes with it
 *    through the schema's `ON DELETE CASCADE` rules (profile, settings,
 *    interests/hobbies, sessions, recovery codes, admin sessions, friendships,
 *    friend requests, blocks, direct conversations + messages + read cursors,
 *    messages the account sent in group conversations, room invitations it
 *    sent or held, appeals it filed, notifications, penalties, active-timer
 *    rows and daily activity rows). Records that must outlive the account lose
 *    the link and keep their content through `ON DELETE SET NULL`: reports
 *    (reporter and target id cleared, target type and opaque `target_ref`
 *    kept), selected evidence (kept with its report),
 *    moderation events (an event may then carry neither member nor guest
 *    reference), feedback, settled game participation (`user_id = NULL`),
 *    reviewed-by/lifted-by references and notifications addressed to other
 *    members. The append-only `admin_audit_logs`
 *    table never loses rows; a content-free `account.self_deleted` (member) or
 *    `admin.user.delete` (owner) row is appended in the same transaction. The
 *    owner account can never be deleted here.
 *
 *  - `runRetentionCleanup` applies the time limits: ended sessions/admin
 *    sessions (30 d), used recovery codes (90 d), withdrawn deletion requests
 *    (90 d), notifications (expired; read/dismissed 90 d; any state 180 d),
 *    expired pending invitations, evidence of reports closed 180 d ago,
 *    closed reports (24 mo), resolved appeals (24 mo), archived/reviewed
 *    feedback (24 mo), closed penalties (12 mo), moderation events not tied
 *    to a surviving penalty (24 mo) and the raw Phase 21 metric rows (90 d by
 *    default, daily rollups are kept). It only ever deletes rows older than
 *    the cut-off, is bounded, and is safe to run at any time.
 *
 * Nothing in this module is reachable from a browser without passing the
 * API's session/owner gates. Tests run against isolated databases only.
 */
import { DbError, rethrowDatabaseError } from '../errors.js'
import type { PrismaClient } from '../generated/prisma/client.js'
import { pruneMetricEvents } from './metrics.js'

const DAY_MS = 24 * 60 * 60 * 1000

function daysBefore(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS)
}

// ---------------------------------------------------------------------------
// Confirmed account deletion
// ---------------------------------------------------------------------------

export interface DeleteMemberAccountInput {
  /** Self-service deletion: the signed-in member's id. */
  userId?: string | undefined
  /** Owner-console deletion: the member's opaque public reference. */
  publicRef?: string | undefined
  /** Owner console only: the owner performing the deletion (audit actor). */
  actorUserId?: string | undefined
  /** Owner console only: the reason recorded in the audit log. */
  reason?: string | undefined
  /** Optional request id copied into the audit row. */
  requestId?: string | undefined
  now: Date
}

export interface DeleteMemberAccountResult {
  readonly targetUserId: string
  readonly targetPublicRef: string
  readonly deletedAt: string
  /** Pending invitations from other members that were cancelled because this member was the last pending invitee. */
  readonly cancelledInvites: number
  /** Direct conversations removed with the account (both sides of each DM history). */
  readonly conversationsRemoved: number
  /** Pending staged deletion requests closed as COMPLETED before the cascade removed them. */
  readonly closedDeletionRequests: number
}

/**
 * Permanently delete one member account. Refuses the owner account. Callers
 * must revoke live sessions/sockets through the auth service after this
 * commits (`notifyUserRevoked(userId, 'deleted')`).
 */
export async function deleteMemberAccount(
  prisma: PrismaClient,
  input: DeleteMemberAccountInput,
): Promise<DeleteMemberAccountResult> {
  if (!input.userId && !input.publicRef) {
    throw new DbError('CHECK_VIOLATION', 'A member id or public reference is required')
  }
  if (input.actorUserId && !input.publicRef) {
    throw new DbError(
      'CHECK_VIOLATION',
      'Owner deletion must address the member by public reference',
    )
  }
  try {
    return await prisma.$transaction(
      async (tx) => {
        const target = await tx.user.findUnique({
          where: input.actorUserId
            ? { publicRef: input.publicRef ?? '' }
            : input.userId
              ? { id: input.userId }
              : { publicRef: input.publicRef ?? '' },
          select: { id: true, publicRef: true, role: true },
        })
        if (!target) throw new DbError('NOT_FOUND', 'Member not found')
        if (target.role === 'OWNER') {
          throw new DbError(
            'CONFLICT',
            'The owner account is protected from moderation and deletion',
          )
        }

        // Invitations addressed to this member: a pending invitation whose only
        // outstanding invitees are this member is cancelled; squad invitations
        // with other pending invitees stay open and simply lose this seat.
        const inviteeInvites = await tx.roomInvite.findMany({
          where: {
            status: 'PENDING',
            inviterId: { not: target.id },
            seats: { some: { inviteeId: target.id, status: 'PENDING' } },
          },
          select: {
            id: true,
            seats: { where: { status: 'PENDING' }, select: { inviteeId: true } },
          },
        })
        const cancelIds = inviteeInvites
          .filter((invite) => invite.seats.every((seat) => seat.inviteeId === target.id))
          .map((invite) => invite.id)
        if (cancelIds.length > 0) {
          await tx.roomInvite.updateMany({
            where: { id: { in: cancelIds } },
            data: { status: 'CANCELLED', pendingKey: null, resolvedAt: input.now },
          })
        }

        const closedDeletionRequests = await tx.accountDeletionRequest.updateMany({
          where: { userId: target.id, status: 'PENDING' },
          data: { status: 'COMPLETED', resolvedAt: input.now },
        })

        const conversationsRemoved = await tx.conversation.count({
          where: { OR: [{ userOneId: target.id }, { userTwoId: target.id }] },
        })

        // Cascades + SET NULL rules do the cleanup (see the module comment).
        await tx.user.delete({ where: { id: target.id } })

        // Append-only, content-free audit record. For a self-service deletion
        // the member is gone, so the actor stays NULL and any optional note the
        // member typed is deliberately not copied into the audit log.
        if (input.actorUserId) {
          await tx.adminAuditLog.create({
            data: {
              actorUserId: input.actorUserId,
              action: 'admin.user.delete',
              targetType: 'user',
              targetRef: target.publicRef,
              reason: (input.reason?.trim() || 'Confirmed account deletion').slice(0, 500),
              requestId: input.requestId ?? null,
            },
          })
        } else {
          await tx.adminAuditLog.create({
            data: {
              actorUserId: null,
              action: 'account.self_deleted',
              targetType: 'user',
              targetRef: target.publicRef,
              reason: 'Member confirmed account deletion',
              requestId: input.requestId ?? null,
            },
          })
        }

        return {
          targetUserId: target.id,
          targetPublicRef: target.publicRef,
          deletedAt: input.now.toISOString(),
          cancelledInvites: cancelIds.length,
          conversationsRemoved,
          closedDeletionRequests: closedDeletionRequests.count,
        }
      },
      { timeout: 15_000, maxWait: 5_000 },
    )
  } catch (error) {
    rethrowDatabaseError(error)
    throw error
  }
}

// ---------------------------------------------------------------------------
// Retention cleanup
// ---------------------------------------------------------------------------

/** Applied retention limits in days. Documented in docs/DATA-RETENTION.md. */
export const RETENTION_POLICY = {
  /** Ended sessions (expired or revoked) are removed 30 days after they ended. */
  endedSessionsDays: 30,
  /** Owner console sessions follow the same 30-day rule. */
  endedAdminSessionsDays: 30,
  /** Used single-use recovery codes are removed 90 days after use. */
  usedRecoveryCodesDays: 90,
  /** Withdrawn staged deletion requests are removed after 90 days. */
  withdrawnDeletionRequestsDays: 90,
  /** Read or dismissed notifications are removed 90 days after that action. */
  readNotificationsDays: 90,
  /** Any notification is removed 180 days after creation. */
  anyNotificationsDays: 180,
  /** Evidence of a closed report is removed 180 days after the report closed. */
  closedReportEvidenceDays: 180,
  /** Resolved/dismissed reports are removed 24 months after they closed. */
  closedReportsDays: 730,
  /** Resolved appeals (granted/denied) are removed 24 months after review. */
  resolvedAppealsDays: 730,
  /** Reviewed/archived feedback is removed 24 months after review/archive. */
  archivedFeedbackDays: 730,
  /** Penalties are removed 12 months after expiry or lifting. */
  closedPenaltiesDays: 365,
  /** Moderation events without a surviving penalty are removed after 24 months. */
  moderationEventsDays: 730,
} as const

export type RetentionPolicy = typeof RETENTION_POLICY

export interface RunRetentionCleanupOptions {
  now: Date
  /** Override single limits (tests, owner decision); defaults to RETENTION_POLICY. */
  policy?: Partial<RetentionPolicy> | undefined
  /** Raw metric-row retention passed to pruneMetricEvents (default 90 days). */
  metricRetentionDays?: number | undefined
}

export interface RetentionCleanupResult {
  readonly ranAt: string
  readonly sessions: number
  readonly adminSessions: number
  readonly recoveryCodes: number
  readonly notifications: number
  readonly withdrawnDeletionRequests: number
  readonly expiredInvites: number
  readonly reportEvidence: number
  readonly reports: number
  readonly appeals: number
  readonly feedback: number
  readonly penalties: number
  readonly moderationEvents: number
  readonly metricMessages: number
  readonly metricWaitSamples: number
  readonly metricActivityDays: number
  readonly metricActivityHours: number
}

/**
 * Apply the retention limits once. Every statement is a bounded DELETE/UPDATE
 * with a cut-off taken from the clock; rows newer than the cut-off are never
 * touched. Open reports, open appeals, unreviewed feedback, active penalties
 * and the append-only audit log are never pruned.
 */
export async function runRetentionCleanup(
  prisma: PrismaClient,
  options: RunRetentionCleanupOptions,
): Promise<RetentionCleanupResult> {
  const now = options.now
  const policy: RetentionPolicy = { ...RETENTION_POLICY, ...options.policy }

  const endedSessions = daysBefore(now, policy.endedSessionsDays)
  const endedAdminSessions = daysBefore(now, policy.endedAdminSessionsDays)
  const usedRecoveryCodes = daysBefore(now, policy.usedRecoveryCodesDays)
  const withdrawnDeletionRequests = daysBefore(now, policy.withdrawnDeletionRequestsDays)
  const readNotifications = daysBefore(now, policy.readNotificationsDays)
  const anyNotifications = daysBefore(now, policy.anyNotificationsDays)
  const closedReportEvidence = daysBefore(now, policy.closedReportEvidenceDays)
  const closedReports = daysBefore(now, policy.closedReportsDays)
  const resolvedAppeals = daysBefore(now, policy.resolvedAppealsDays)
  const archivedFeedback = daysBefore(now, policy.archivedFeedbackDays)
  const closedPenalties = daysBefore(now, policy.closedPenaltiesDays)
  const moderationEvents = daysBefore(now, policy.moderationEventsDays)
  const closedAt = { not: null }

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        // 1. Evidence of reports that closed long ago (cascade would also cover
        //    this when the report goes, the 180-day rule is stricter).
        const evidence = await tx.evidence.deleteMany({
          where: {
            report: {
              status: { in: ['RESOLVED', 'DISMISSED'] },
              resolvedAt: { lt: closedReportEvidence, ...closedAt },
            },
          },
        })
        // 2. Closed reports past 24 months (evidence cascades with them).
        const reports = await tx.report.deleteMany({
          where: {
            status: { in: ['RESOLVED', 'DISMISSED'] },
            resolvedAt: { lt: closedReports, ...closedAt },
          },
        })
        // 3. Resolved appeals past 24 months.
        const appeals = await tx.appeal.deleteMany({
          where: {
            status: { in: ['GRANTED', 'DENIED'] },
            reviewedAt: { lt: resolvedAppeals, ...closedAt },
          },
        })
        // 4. Moderation events past 24 months that no surviving penalty points
        //    at (an active/permanent penalty keeps its originating event).
        const events = await tx.moderationEvent.deleteMany({
          where: { createdAt: { lt: moderationEvents }, penaltyId: null },
        })
        // 5. Penalties past 12 months after expiry or lifting. Appeals and
        //    events that referenced them already had their FK set to NULL.
        const penalties = await tx.penalty.deleteMany({
          where: {
            OR: [
              { expiresAt: { lt: closedPenalties } },
              { liftedAt: { lt: closedPenalties, ...closedAt } },
            ],
          },
        })
        // 6. Reviewed or archived feedback past 24 months; NEW feedback stays
        //    until the owner reviews it.
        const feedback = await tx.feedback.deleteMany({
          where: {
            OR: [
              { status: 'ARCHIVED', archivedAt: { lt: archivedFeedback, ...closedAt } },
              { status: 'REVIEWED', reviewedAt: { lt: archivedFeedback, ...closedAt } },
            ],
          },
        })
        // 7. Notifications: expired, or read/dismissed 90 days ago, or 180 days old.
        const notifications = await tx.notification.deleteMany({
          where: {
            OR: [
              { expiresAt: { lt: now } },
              { readAt: { lt: readNotifications, ...closedAt } },
              { dismissedAt: { lt: readNotifications, ...closedAt } },
              { createdAt: { lt: anyNotifications } },
            ],
          },
        })
        // 8. Ended credentials and housekeeping rows.
        const sessions = await tx.session.deleteMany({
          where: {
            OR: [{ expiresAt: { lt: endedSessions } }, { revokedAt: { lt: endedSessions } }],
          },
        })
        const adminSessions = await tx.adminSession.deleteMany({
          where: {
            OR: [
              { expiresAt: { lt: endedAdminSessions } },
              { revokedAt: { lt: endedAdminSessions } },
            ],
          },
        })
        const recoveryCodes = await tx.recoveryCode.deleteMany({
          where: { usedAt: { lt: usedRecoveryCodes, ...closedAt } },
        })
        const withdrawal = await tx.accountDeletionRequest.deleteMany({
          where: {
            status: 'WITHDRAWN',
            resolvedAt: { lt: withdrawnDeletionRequests, ...closedAt },
          },
        })
        const expiredInvites = await tx.roomInvite.updateMany({
          where: { status: 'PENDING', expiresAt: { lt: now } },
          data: { status: 'EXPIRED', pendingKey: null, resolvedAt: now },
        })
        return {
          evidence: evidence.count,
          reports: reports.count,
          appeals: appeals.count,
          events: events.count,
          penalties: penalties.count,
          feedback: feedback.count,
          notifications: notifications.count,
          sessions: sessions.count,
          adminSessions: adminSessions.count,
          recoveryCodes: recoveryCodes.count,
          withdrawnDeletionRequests: withdrawal.count,
          expiredInvites: expiredInvites.count,
        }
      },
      { timeout: 20_000, maxWait: 5_000 },
    )

    // 9. Raw Phase 21 metric rows (dedupe rows with member ids); daily rollups
    //    are aggregate-only and stay.
    const metrics = await pruneMetricEvents(prisma, {
      now,
      ...(options.metricRetentionDays !== undefined
        ? { retentionDays: options.metricRetentionDays }
        : {}),
    })

    return {
      ranAt: now.toISOString(),
      sessions: result.sessions,
      adminSessions: result.adminSessions,
      recoveryCodes: result.recoveryCodes,
      notifications: result.notifications,
      withdrawnDeletionRequests: result.withdrawnDeletionRequests,
      expiredInvites: result.expiredInvites,
      reportEvidence: result.evidence,
      reports: result.reports,
      appeals: result.appeals,
      feedback: result.feedback,
      penalties: result.penalties,
      moderationEvents: result.events,
      metricMessages: metrics.messages,
      metricWaitSamples: metrics.waitSamples,
      metricActivityDays: metrics.activityDays,
      metricActivityHours: metrics.activityHours,
    }
  } catch (error) {
    rethrowDatabaseError(error)
    throw error
  }
}
