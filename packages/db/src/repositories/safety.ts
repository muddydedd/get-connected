import {
  buildPage,
  canTransitionFeedback,
  canTransitionReport,
  decodeCursor,
  encodeCursor,
  type FeedbackCategory,
  type FeedbackStatus,
  type ReportCategory,
  type ReportStatus,
} from '@getconnected/contracts'
import type { PrismaClient } from '../generated/prisma/client.js'
import { DbError, rethrowDatabaseError } from '../errors.js'
import type { Db } from './accounts.js'

/**
 * Safety repository: reports, selected evidence and feedback (P02.01, P02.04;
 * extended in Phase 15 for reporting intake and owner review).
 *
 * Guest participation is anonymous: a guest is referenced only by an opaque
 * `guestRef` (HMAC-derived, never a nickname, session id or IP). Reports and
 * feedback are stored because the guest explicitly submitted them; no other
 * guest identity or routine stranger chat reaches PostgreSQL.
 *
 * Everything here is internal: only the owner review service reads reports,
 * evidence or feedback back out.
 */

export type { FeedbackCategory, FeedbackStatus, ReportCategory, ReportStatus }

const GUEST_REF_PATTERN = /^[A-Za-z0-9_-]{16,64}$/

export function isGuestRef(value: unknown): value is string {
  return typeof value === 'string' && GUEST_REF_PATTERN.test(value)
}

function assertGuestRef(value: string | null | undefined, label: string): void {
  if (value !== null && value !== undefined && !isGuestRef(value))
    throw new DbError('CHECK_VIOLATION', `${label} must be an opaque guest reference`)
}

// ---------------------------------------------------------------------------
// Reports and evidence
// ---------------------------------------------------------------------------

export interface EvidenceInput {
  kind?: 'TEXT' | 'MESSAGE_REF' | 'INTERACTION'
  content: string
  sourceRef?: string | null
}

export interface CreateReportInput {
  reporterUserId?: string | null
  reporterGuestRef?: string | null
  targetType: 'MEMBER' | 'GUEST' | 'MESSAGE'
  targetUserId?: string | null
  targetGuestRef?: string | null
  targetRef: string
  category: ReportCategory
  description: string
  /** Only content the reporter explicitly selected. */
  evidence?: EvidenceInput[]
  /** Short-lived room context (id only, never a transcript). */
  roomRef?: string | null
  /** Reporter-bound idempotency key; one report per submission. */
  dedupeKey?: string | null
}

export interface ReportRef {
  publicRef: string
  status: ReportStatus
  category: ReportCategory
  evidenceCount: number
  createdAt: Date
}

function reportRefOf(row: {
  publicRef: string
  status: ReportStatus
  category: ReportCategory
  createdAt: Date
  _count: { evidence: number }
}): ReportRef {
  return {
    publicRef: row.publicRef,
    status: row.status,
    category: row.category,
    evidenceCount: row._count.evidence,
    createdAt: row.createdAt,
  }
}

const REPORT_REF_SELECT = {
  publicRef: true,
  status: true,
  category: true,
  createdAt: true,
  _count: { select: { evidence: true } },
} as const

export async function createReport(
  prisma: PrismaClient,
  input: CreateReportInput,
): Promise<ReportRef> {
  const description = input.description.trim()
  if (description.length < 1 || description.length > 2000)
    throw new DbError('CHECK_VIOLATION', 'Report description must be 1-2000 characters')
  const targetRef = input.targetRef.trim()
  if (targetRef.length < 1 || targetRef.length > 128)
    throw new DbError('CHECK_VIOLATION', 'Report target reference is required')
  assertGuestRef(input.reporterGuestRef, 'reporterGuestRef')
  assertGuestRef(input.targetGuestRef, 'targetGuestRef')
  if (!input.reporterUserId && !input.reporterGuestRef)
    throw new DbError('CHECK_VIOLATION', 'A report needs a reporter (member or guest reference)')
  const roomRef = input.roomRef?.trim() || null
  if (roomRef && roomRef.length > 64)
    throw new DbError('CHECK_VIOLATION', 'Report room reference must be at most 64 characters')
  const dedupeKey = input.dedupeKey?.trim() || null
  if (dedupeKey && (dedupeKey.length < 8 || dedupeKey.length > 160))
    throw new DbError('CHECK_VIOLATION', 'Report dedupe key must be 8-160 characters')

  const evidence = (input.evidence ?? []).map((item) => {
    const content = item.content.trim()
    if (content.length < 1 || content.length > 4000)
      throw new DbError('CHECK_VIOLATION', 'Evidence content must be 1-4000 characters')
    return {
      kind: item.kind ?? 'TEXT',
      content,
      sourceRef: item.sourceRef ?? null,
    }
  })

  try {
    return await prisma.$transaction(async (tx) => {
      const report = await tx.report.create({
        data: {
          reporterUserId: input.reporterUserId ?? null,
          reporterGuestRef: input.reporterGuestRef ?? null,
          targetType: input.targetType,
          targetUserId: input.targetUserId ?? null,
          targetGuestRef: input.targetGuestRef ?? null,
          targetRef,
          category: input.category,
          description,
          roomRef,
          dedupeKey,
          evidence: evidence.length ? { create: evidence } : undefined,
        },
        select: REPORT_REF_SELECT,
      })
      return reportRefOf(report)
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** Receipt lookup for an idempotent retry of the same submission. */
export async function findReportByDedupeKey(
  prisma: Db,
  dedupeKey: string,
): Promise<ReportRef | null> {
  const row = await prisma.report.findUnique({
    where: { dedupeKey },
    select: REPORT_REF_SELECT,
  })
  return row ? reportRefOf(row) : null
}

export interface OwnerReportSummaryRecord {
  publicRef: string
  status: ReportStatus
  category: ReportCategory
  reason: string
  targetType: 'MEMBER' | 'GUEST' | 'MESSAGE'
  targetRef: string
  reporterUserId: string | null
  reporterGuestRef: string | null
  evidenceCount: number
  createdAt: Date
  updatedAt: Date
  reviewedAt: Date | null
  resolvedAt: Date | null
}

const OWNER_REPORT_SELECT = {
  publicRef: true,
  status: true,
  category: true,
  description: true,
  targetType: true,
  targetRef: true,
  reporterUserId: true,
  reporterGuestRef: true,
  createdAt: true,
  updatedAt: true,
  reviewedAt: true,
  resolvedAt: true,
  _count: { select: { evidence: true } },
} as const

function ownerReportSummaryOf(row: {
  publicRef: string
  status: ReportStatus
  category: ReportCategory
  description: string
  targetType: 'MEMBER' | 'GUEST' | 'MESSAGE'
  targetRef: string
  reporterUserId: string | null
  reporterGuestRef: string | null
  createdAt: Date
  updatedAt: Date
  reviewedAt: Date | null
  resolvedAt: Date | null
  _count: { evidence: number }
}): OwnerReportSummaryRecord {
  return {
    publicRef: row.publicRef,
    status: row.status,
    category: row.category,
    reason: row.description,
    targetType: row.targetType,
    targetRef: row.targetRef,
    reporterUserId: row.reporterUserId,
    reporterGuestRef: row.reporterGuestRef,
    evidenceCount: row._count.evidence,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    reviewedAt: row.reviewedAt,
    resolvedAt: row.resolvedAt,
  }
}

export interface OwnerReportDetailRecord extends OwnerReportSummaryRecord {
  ownerNotes: string | null
  evidence: Array<{
    kind: 'TEXT' | 'MESSAGE_REF' | 'INTERACTION'
    content: string
    sourceRef: string | null
    createdAt: Date
  }>
}

/**
 * Owner review queue, newest first, optionally filtered by status/category.
 * Keyset pagination on (createdAt, id) via the shared cursor helpers.
 */
export async function listReports(
  prisma: Db,
  query: {
    status?: ReportStatus
    category?: ReportCategory
    limit: number
    cursor?: string | null
  },
): Promise<{ items: OwnerReportSummaryRecord[]; nextCursor: string | null }> {
  let keyset: { createdAt: Date; id: string } | null = null
  if (query.cursor) {
    const decoded = decodeCursor(query.cursor)
    const createdAt = decoded ? new Date(decoded.key[0] ?? '') : null
    const id = decoded?.key[1]
    if (!createdAt || Number.isNaN(createdAt.getTime()) || !id)
      throw new DbError('CHECK_VIOLATION', 'Invalid queue cursor')
    keyset = { createdAt, id }
  }
  const rows = await prisma.report.findMany({
    where: {
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(keyset
        ? {
            OR: [
              { createdAt: { lt: keyset.createdAt } },
              { createdAt: keyset.createdAt, id: { lt: keyset.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: { ...OWNER_REPORT_SELECT, id: true },
  })
  const page = buildPage(rows, query.limit, (row) =>
    encodeCursor([row.createdAt.toISOString(), row.id]),
  )
  return { items: page.items.map(ownerReportSummaryOf), nextCursor: page.nextCursor }
}

export async function getReportByPublicRef(
  prisma: Db,
  publicRef: string,
): Promise<OwnerReportDetailRecord | null> {
  const row = await prisma.report.findUnique({
    where: { publicRef },
    select: {
      ...OWNER_REPORT_SELECT,
      ownerNotes: true,
      evidence: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { kind: true, content: true, sourceRef: true, createdAt: true },
      },
    },
  })
  if (!row) return null
  return {
    ...ownerReportSummaryOf(row),
    ownerNotes: row.ownerNotes,
    evidence: row.evidence,
  }
}

export interface ReportTransitionResult {
  publicRef: string
  status: ReportStatus
  ownerNotes: string | null
  reviewedAt: Date | null
  resolvedAt: Date | null
}

/**
 * Owner review transition for a report, refusing any move the state machine
 * does not allow (P15.03). PENDING -> UNDER_REVIEW | DISMISSED,
 * UNDER_REVIEW -> RESOLVED | DISMISSED; RESOLVED and DISMISSED are terminal.
 */
export async function transitionReport(
  prisma: PrismaClient,
  input: {
    reportPublicRef: string
    reviewerUserId: string
    status: 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED'
    ownerNotes?: string | null
  },
): Promise<ReportTransitionResult> {
  const notes = input.ownerNotes === undefined ? undefined : input.ownerNotes?.trim() || null
  if (notes && notes.length > 2000)
    throw new DbError('CHECK_VIOLATION', 'Owner notes must be at most 2000 characters')
  try {
    return await prisma.$transaction(async (tx) => {
      const report = await tx.report.findUnique({
        where: { publicRef: input.reportPublicRef },
        select: { id: true, status: true, reviewedAt: true },
      })
      if (!report) throw new DbError('NOT_FOUND', 'Report not found')
      if (!canTransitionReport(report.status, input.status))
        throw new DbError('CONFLICT', `A ${report.status} report cannot move to ${input.status}`)
      const now = new Date()
      const terminal = input.status === 'RESOLVED' || input.status === 'DISMISSED'
      const updated = await tx.report.update({
        where: { id: report.id },
        data: {
          status: input.status,
          reviewedByUserId: input.reviewerUserId,
          reviewedAt: report.reviewedAt ?? now,
          resolvedAt: terminal ? now : null,
          ...(notes !== undefined ? { ownerNotes: notes } : {}),
        },
        select: {
          publicRef: true,
          status: true,
          ownerNotes: true,
          reviewedAt: true,
          resolvedAt: true,
        },
      })
      return updated
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/**
 * Low-level owner review write kept from Phase 02 (records who reviewed and
 * when, without transition checks). New callers use `transitionReport`.
 */
export async function reviewReport(
  prisma: PrismaClient,
  input: {
    reportPublicRef: string
    reviewerUserId: string
    status: 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED'
    ownerNotes?: string | null
  },
): Promise<{ status: string; resolvedAt: string | null }> {
  try {
    return await prisma.$transaction(async (tx) => {
      const report = await tx.report.findUnique({
        where: { publicRef: input.reportPublicRef },
        select: { id: true, reviewedAt: true },
      })
      if (!report) throw new DbError('NOT_FOUND', 'Report not found')
      const now = new Date()
      const terminal = input.status === 'RESOLVED' || input.status === 'DISMISSED'
      const updated = await tx.report.update({
        where: { id: report.id },
        data: {
          status: input.status,
          reviewedByUserId: input.reviewerUserId,
          reviewedAt: report.reviewedAt ?? now,
          resolvedAt: terminal ? now : null,
          ...(input.ownerNotes !== undefined ? { ownerNotes: input.ownerNotes } : {}),
        },
        select: { status: true, resolvedAt: true },
      })
      return { status: updated.status, resolvedAt: updated.resolvedAt?.toISOString() ?? null }
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

export interface SubmitFeedbackInput {
  userId?: string | null
  guestRef?: string | null
  nickname?: string | null
  rating?: number | null
  category?: FeedbackCategory
  body: string
  /** Author-bound idempotency key; one feedback per submission. */
  dedupeKey?: string | null
}

export interface FeedbackRef {
  publicRef: string
  status: FeedbackStatus
  rating: number | null
  category: FeedbackCategory
  createdAt: Date
}

const FEEDBACK_REF_SELECT = {
  publicRef: true,
  status: true,
  rating: true,
  category: true,
  createdAt: true,
} as const

/** Footer feedback (reference 27). Explicitly submitted, so it is durable. */
export async function submitFeedback(prisma: Db, input: SubmitFeedbackInput): Promise<FeedbackRef> {
  const body = input.body.trim()
  if (body.length < 1 || body.length > 4000)
    throw new DbError('CHECK_VIOLATION', 'Feedback body must be 1-4000 characters')
  assertGuestRef(input.guestRef, 'guestRef')
  if (input.rating !== null && input.rating !== undefined && (input.rating < 1 || input.rating > 5))
    throw new DbError('CHECK_VIOLATION', 'Rating must be between 1 and 5')
  const nickname = input.nickname?.trim() || null
  if (nickname && nickname.length > 40)
    throw new DbError('CHECK_VIOLATION', 'Nickname must be at most 40 characters')
  const dedupeKey = input.dedupeKey?.trim() || null
  if (dedupeKey && (dedupeKey.length < 8 || dedupeKey.length > 160))
    throw new DbError('CHECK_VIOLATION', 'Feedback dedupe key must be 8-160 characters')

  try {
    const row = await prisma.feedback.create({
      data: {
        userId: input.userId ?? null,
        guestRef: input.guestRef ?? null,
        nickname,
        rating: input.rating ?? null,
        category: input.category ?? 'GENERAL_FEEDBACK',
        body,
        dedupeKey,
      },
      select: FEEDBACK_REF_SELECT,
    })
    return row
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** Receipt lookup for an idempotent retry of the same feedback submission. */
export async function findFeedbackByDedupeKey(
  prisma: Db,
  dedupeKey: string,
): Promise<FeedbackRef | null> {
  return prisma.feedback.findUnique({ where: { dedupeKey }, select: FEEDBACK_REF_SELECT })
}

export interface OwnerFeedbackRecord {
  publicRef: string
  status: FeedbackStatus
  rating: number | null
  category: FeedbackCategory
  nickname: string | null
  body: string
  userId: string | null
  guestRef: string | null
  createdAt: Date
  reviewedAt: Date | null
  archivedAt: Date | null
}

const OWNER_FEEDBACK_SELECT = {
  publicRef: true,
  status: true,
  rating: true,
  category: true,
  nickname: true,
  body: true,
  userId: true,
  guestRef: true,
  createdAt: true,
  reviewedAt: true,
  archivedAt: true,
} as const

/** Owner feedback queue, newest first, optionally filtered by status/category. */
export async function listFeedback(
  prisma: Db,
  query: {
    status?: FeedbackStatus
    category?: FeedbackCategory
    limit: number
    cursor?: string | null
  },
): Promise<{ items: OwnerFeedbackRecord[]; nextCursor: string | null }> {
  let keyset: { createdAt: Date; id: string } | null = null
  if (query.cursor) {
    const decoded = decodeCursor(query.cursor)
    const createdAt = decoded ? new Date(decoded.key[0] ?? '') : null
    const id = decoded?.key[1]
    if (!createdAt || Number.isNaN(createdAt.getTime()) || !id)
      throw new DbError('CHECK_VIOLATION', 'Invalid queue cursor')
    keyset = { createdAt, id }
  }
  const rows = await prisma.feedback.findMany({
    where: {
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(keyset
        ? {
            OR: [
              { createdAt: { lt: keyset.createdAt } },
              { createdAt: keyset.createdAt, id: { lt: keyset.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: { ...OWNER_FEEDBACK_SELECT, id: true },
  })
  const page = buildPage(rows, query.limit, (row) =>
    encodeCursor([row.createdAt.toISOString(), row.id]),
  )
  return { items: page.items, nextCursor: page.nextCursor }
}

export async function getFeedbackByPublicRef(
  prisma: Db,
  publicRef: string,
): Promise<OwnerFeedbackRecord | null> {
  return prisma.feedback.findUnique({ where: { publicRef }, select: OWNER_FEEDBACK_SELECT })
}

export interface FeedbackTransitionResult {
  publicRef: string
  status: FeedbackStatus
  reviewedAt: Date | null
  archivedAt: Date | null
}

/**
 * Owner review/archive transition for feedback (P15.04):
 * NEW -> REVIEWED | ARCHIVED, REVIEWED -> ARCHIVED; ARCHIVED is terminal.
 */
export async function transitionFeedback(
  prisma: PrismaClient,
  input: {
    feedbackPublicRef: string
    reviewerUserId: string
    status: 'REVIEWED' | 'ARCHIVED'
  },
): Promise<FeedbackTransitionResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const row = await tx.feedback.findUnique({
        where: { publicRef: input.feedbackPublicRef },
        select: { id: true, status: true, reviewedAt: true },
      })
      if (!row) throw new DbError('NOT_FOUND', 'Feedback not found')
      if (!canTransitionFeedback(row.status, input.status))
        throw new DbError(
          'CONFLICT',
          `A ${row.status} feedback entry cannot move to ${input.status}`,
        )
      const now = new Date()
      const updated = await tx.feedback.update({
        where: { id: row.id },
        data: {
          status: input.status,
          reviewedByUserId: input.reviewerUserId,
          reviewedAt: row.reviewedAt ?? now,
          archivedAt: input.status === 'ARCHIVED' ? now : null,
        },
        select: { publicRef: true, status: true, reviewedAt: true, archivedAt: true },
      })
      return updated
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}
