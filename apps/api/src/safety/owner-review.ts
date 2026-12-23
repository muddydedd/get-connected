import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_STATUSES,
  REPORT_CATEGORIES,
  REPORT_STATUSES,
  type FeedbackCategory,
  type FeedbackStatus,
  type OwnerFeedback,
  type OwnerFeedbackList,
  type OwnerQueueQuery,
  type OwnerReportDetail,
  type OwnerReportList,
  type OwnerReportSummary,
  type ReportCategory,
  type ReportStatus,
} from '@getconnected/contracts'
import { DbError, safetyRepository, type PrismaClient } from '@getconnected/db'

/**
 * Internal owner review service (Phase 15, P15.03/P15.04).
 *
 * The single read/write boundary over reports, evidence, feedback and their
 * review state machines. It is never mounted on a public route: the HTTP
 * surface sits behind `guards.requireOwner()`, and ordinary members, guests and
 * anonymous visitors have no code path into this module. Reporter/author
 * references appear only in its records, never in any receipt or peer payload.
 *
 * Transitions:
 *   Report    PENDING -> UNDER_REVIEW | DISMISSED
 *             UNDER_REVIEW -> RESOLVED | DISMISSED   (RESOLVED/DISMISSED terminal)
 *   Feedback  NEW -> REVIEWED | ARCHIVED
 *             REVIEWED -> ARCHIVED                  (ARCHIVED terminal)
 */
export interface OwnerReviewService {
  listReports(query: OwnerQueueQuery): Promise<OwnerReportList>
  getReport(publicRef: string): Promise<OwnerReportDetail | null>
  transitionReport(input: {
    reportPublicRef: string
    reviewerUserId: string
    status: 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED'
    ownerNotes?: string | null
  }): Promise<OwnerReportDetail>
  listFeedback(query: OwnerQueueQuery): Promise<OwnerFeedbackList>
  getFeedback(publicRef: string): Promise<OwnerFeedback | null>
  transitionFeedback(input: {
    feedbackPublicRef: string
    reviewerUserId: string
    status: 'REVIEWED' | 'ARCHIVED'
  }): Promise<OwnerFeedback>
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEFAULT_LIMIT = 20

function toOwnerReportSummary(row: safetyRepository.OwnerReportSummaryRecord): OwnerReportSummary {
  const reporterKind: 'member' | 'guest' | null = row.reporterUserId
    ? 'member'
    : row.reporterGuestRef
      ? 'guest'
      : null
  return {
    publicRef: row.publicRef,
    status: row.status,
    category: row.category,
    reason: row.reason,
    targetKind: row.targetType === 'GUEST' ? 'guest' : 'member',
    targetRef: row.targetRef,
    evidenceCount: row.evidenceCount,
    reporterKind,
    reporterRef: row.reporterUserId ?? row.reporterGuestRef ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  }
}

function toOwnerReportDetail(row: safetyRepository.OwnerReportDetailRecord): OwnerReportDetail {
  return {
    ...toOwnerReportSummary(row),
    ownerNotes: row.ownerNotes,
    evidence: row.evidence.map((item) => ({
      kind: item.kind,
      content: item.content,
      sourceRef: item.sourceRef,
      createdAt: item.createdAt.toISOString(),
    })),
  }
}

function toOwnerFeedback(row: safetyRepository.OwnerFeedbackRecord): OwnerFeedback {
  return {
    publicRef: row.publicRef,
    status: row.status,
    rating: row.rating,
    category: row.category,
    nickname: row.nickname,
    body: row.body,
    authorKind: row.userId ? 'member' : row.guestRef ? 'guest' : null,
    authorRef: row.userId ?? row.guestRef ?? null,
    createdAt: row.createdAt.toISOString(),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    archivedAt: row.archivedAt?.toISOString() ?? null,
  }
}

function parseReportFilters(query: OwnerQueueQuery): {
  status?: ReportStatus
  category?: ReportCategory
  limit: number
  cursor?: string
} {
  const status = query.status as ReportStatus | undefined
  if (status !== undefined && !(REPORT_STATUSES as readonly string[]).includes(status))
    throw new DbError('CHECK_VIOLATION', 'Unknown report status filter')
  const category = query.category as ReportCategory | undefined
  if (category !== undefined && !(REPORT_CATEGORIES as readonly string[]).includes(category))
    throw new DbError('CHECK_VIOLATION', 'Unknown report category filter')
  return {
    ...(status ? { status } : {}),
    ...(category ? { category } : {}),
    limit: query.limit ?? DEFAULT_LIMIT,
    ...(query.cursor ? { cursor: query.cursor } : {}),
  }
}

function parseFeedbackFilters(query: OwnerQueueQuery): {
  status?: FeedbackStatus
  category?: FeedbackCategory
  limit: number
  cursor?: string
} {
  const status = query.status as FeedbackStatus | undefined
  if (status !== undefined && !(FEEDBACK_STATUSES as readonly string[]).includes(status))
    throw new DbError('CHECK_VIOLATION', 'Unknown feedback status filter')
  const category = query.category as FeedbackCategory | undefined
  if (category !== undefined && !(FEEDBACK_CATEGORIES as readonly string[]).includes(category))
    throw new DbError('CHECK_VIOLATION', 'Unknown feedback category filter')
  return {
    ...(status ? { status } : {}),
    ...(category ? { category } : {}),
    limit: query.limit ?? DEFAULT_LIMIT,
    ...(query.cursor ? { cursor: query.cursor } : {}),
  }
}

export function createOwnerReviewService(options: { prisma: PrismaClient }): OwnerReviewService {
  const { prisma } = options

  async function listReports(query: OwnerQueueQuery): Promise<OwnerReportList> {
    const page = await safetyRepository.listReports(prisma, parseReportFilters(query))
    return { items: page.items.map(toOwnerReportSummary), nextCursor: page.nextCursor }
  }

  async function getReport(publicRef: string): Promise<OwnerReportDetail | null> {
    if (!UUID_PATTERN.test(publicRef)) return null
    const row = await safetyRepository.getReportByPublicRef(prisma, publicRef)
    return row ? toOwnerReportDetail(row) : null
  }

  async function transitionReport(input: {
    reportPublicRef: string
    reviewerUserId: string
    status: 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED'
    ownerNotes?: string | null
  }): Promise<OwnerReportDetail> {
    if (!UUID_PATTERN.test(input.reportPublicRef))
      throw new DbError('NOT_FOUND', 'Report not found')
    await safetyRepository.transitionReport(prisma, input)
    const updated = await getReport(input.reportPublicRef)
    if (!updated) throw new DbError('NOT_FOUND', 'Report not found')
    return updated
  }

  async function listFeedback(query: OwnerQueueQuery): Promise<OwnerFeedbackList> {
    const page = await safetyRepository.listFeedback(prisma, parseFeedbackFilters(query))
    return { items: page.items.map(toOwnerFeedback), nextCursor: page.nextCursor }
  }

  async function getFeedback(publicRef: string): Promise<OwnerFeedback | null> {
    if (!UUID_PATTERN.test(publicRef)) return null
    const row = await safetyRepository.getFeedbackByPublicRef(prisma, publicRef)
    return row ? toOwnerFeedback(row) : null
  }

  async function transitionFeedback(input: {
    feedbackPublicRef: string
    reviewerUserId: string
    status: 'REVIEWED' | 'ARCHIVED'
  }): Promise<OwnerFeedback> {
    if (!UUID_PATTERN.test(input.feedbackPublicRef))
      throw new DbError('NOT_FOUND', 'Feedback not found')
    await safetyRepository.transitionFeedback(prisma, input)
    const updated = await getFeedback(input.feedbackPublicRef)
    if (!updated) throw new DbError('NOT_FOUND', 'Feedback not found')
    return updated
  }

  return {
    listReports,
    getReport,
    transitionReport,
    listFeedback,
    getFeedback,
    transitionFeedback,
  }
}
