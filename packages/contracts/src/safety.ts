import { z } from 'zod'

/**
 * Reporting, evidence, owner review and footer feedback contract
 * (Phase 15, P15.01-P15.04).
 *
 * One vocabulary for both intake surfaces:
 *  - `reportCreateRequestSchema` is what the Report window sends from a room
 *    (POST /api/reports). The reporter and the target are bound on the server
 *    from the authenticated session plus the live room record; the body only
 *    names the room, the target reference the caller can already see, the
 *    category, the reason, the messages the caller ticked as evidence and
 *    whether they also want to block the person.
 *  - `feedbackCreateRequestSchema` is what the private feedback form sends
 *    (POST /api/feedback). Feedback is stored privately, reviewed by the
 *    owner account and never published as a testimonial.
 *  - The `owner*` schemas are the owner-only review records: queue lists,
 *    details with evidence, and the explicit status transitions.
 *
 * Nobody but the owner review service ever reads reports, evidence, feedback
 * or reporter identities; the public receipt carries only an opaque report ID
 * and the status.
 */

// ---------------------------------------------------------------------------
// Report categories, statuses and transitions
// ---------------------------------------------------------------------------

export const REPORT_CATEGORIES = [
  'HARASSMENT',
  'ABUSIVE_LANGUAGE',
  'BULLYING',
  'HATE_SPEECH',
  'SEXUAL_MISCONDUCT',
  'SPAM',
  'IMPERSONATION',
  'THREATS',
  'INAPPROPRIATE_BEHAVIOR',
  'OTHER',
] as const
export type ReportCategory = (typeof REPORT_CATEGORIES)[number]
export const reportCategorySchema = z.enum(REPORT_CATEGORIES)

/** Display labels in the Report window (reference 26) and owner queues. */
export const REPORT_CATEGORY_LABELS: Readonly<Record<ReportCategory, string>> = {
  HARASSMENT: 'Harassment',
  ABUSIVE_LANGUAGE: 'Abusive Language',
  BULLYING: 'Bullying',
  HATE_SPEECH: 'Hate Speech',
  SEXUAL_MISCONDUCT: 'Sexual Misconduct',
  SPAM: 'Spam',
  IMPERSONATION: 'Impersonation',
  THREATS: 'Threats',
  INAPPROPRIATE_BEHAVIOR: 'Inappropriate Behavior',
  OTHER: 'Other',
}

export const REPORT_STATUSES = ['PENDING', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED'] as const
export type ReportStatus = (typeof REPORT_STATUSES)[number]
export const reportStatusSchema = z.enum(REPORT_STATUSES)

export const REPORT_STATUS_LABELS: Readonly<Record<ReportStatus, string>> = {
  PENDING: 'Pending',
  UNDER_REVIEW: 'Under Review',
  RESOLVED: 'Resolved',
  DISMISSED: 'Dismissed',
}

/**
 * Owner review state machine (P15.03). Records are created as PENDING and
 * move forward only:
 *   PENDING      -> UNDER_REVIEW | DISMISSED
 *   UNDER_REVIEW -> RESOLVED | DISMISSED
 *   RESOLVED / DISMISSED are terminal.
 */
export const REPORT_TRANSITIONS: Readonly<Record<ReportStatus, readonly ReportStatus[]>> = {
  PENDING: ['UNDER_REVIEW', 'DISMISSED'],
  UNDER_REVIEW: ['RESOLVED', 'DISMISSED'],
  RESOLVED: [],
  DISMISSED: [],
}

export function canTransitionReport(from: ReportStatus, to: ReportStatus): boolean {
  return REPORT_TRANSITIONS[from].includes(to)
}

// ---------------------------------------------------------------------------
// Feedback categories, statuses and transitions
// ---------------------------------------------------------------------------

export const FEEDBACK_CATEGORIES = [
  'GENERAL_FEEDBACK',
  'BUG_REPORT',
  'FEATURE_REQUEST',
  'UI_UX',
  'MATCHMAKING',
  'GAMES',
  'SAFETY_MODERATION',
  'OTHER',
] as const
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number]
export const feedbackCategorySchema = z.enum(FEEDBACK_CATEGORIES)

export const FEEDBACK_CATEGORY_LABELS: Readonly<Record<FeedbackCategory, string>> = {
  GENERAL_FEEDBACK: 'General Feedback',
  BUG_REPORT: 'Bug Report',
  FEATURE_REQUEST: 'Feature Request',
  UI_UX: 'UI/UX',
  MATCHMAKING: 'Matchmaking',
  GAMES: 'Games',
  SAFETY_MODERATION: 'Safety and Moderation',
  OTHER: 'Other',
}

export const FEEDBACK_STATUSES = ['NEW', 'REVIEWED', 'ARCHIVED'] as const
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number]
export const feedbackStatusSchema = z.enum(FEEDBACK_STATUSES)

export const FEEDBACK_STATUS_LABELS: Readonly<Record<FeedbackStatus, string>> = {
  NEW: 'New',
  REVIEWED: 'Reviewed',
  ARCHIVED: 'Archived',
}

/** Feedback review/archive state machine (P15.04). */
export const FEEDBACK_TRANSITIONS: Readonly<Record<FeedbackStatus, readonly FeedbackStatus[]>> = {
  NEW: ['REVIEWED', 'ARCHIVED'],
  REVIEWED: ['ARCHIVED'],
  ARCHIVED: [],
}

export function canTransitionFeedback(from: FeedbackStatus, to: FeedbackStatus): boolean {
  return FEEDBACK_TRANSITIONS[from].includes(to)
}

export interface LabeledOption<T extends string> {
  readonly value: T
  readonly label: string
}

/** Select options in reference order for the two compact windows. */
export const REPORT_CATEGORY_OPTIONS: readonly LabeledOption<ReportCategory>[] =
  REPORT_CATEGORIES.map((value) => ({ value, label: REPORT_CATEGORY_LABELS[value] }))

export const FEEDBACK_CATEGORY_OPTIONS: readonly LabeledOption<FeedbackCategory>[] =
  FEEDBACK_CATEGORIES.map((value) => ({ value, label: FEEDBACK_CATEGORY_LABELS[value] }))

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

export const REPORT_REASON_MIN_LENGTH = 1
export const REPORT_REASON_MAX_LENGTH = 2000
export const REPORT_EVIDENCE_MAX_ITEMS = 20
export const FEEDBACK_BODY_MIN_LENGTH = 1
export const FEEDBACK_BODY_MAX_LENGTH = 2000
export const FEEDBACK_NICKNAME_MAX_LENGTH = 40
export const FEEDBACK_RATING_MIN = 1
export const FEEDBACK_RATING_MAX = 5

/** Shown in the Report window under the title (reference 26). */
export const REPORT_PRIVACY_COPY =
  'Your report is private. The other person won\u2019t see who sent it.'

/** Shown in the feedback window under the title (reference 27). */
export const FEEDBACK_PRIVACY_COPY = 'Only the getconnected team will see this.'

/** Shown after a report was saved: what was kept and who can see it. */
export const REPORT_SAVED_NOTICE =
  'Only the message you selected and what you wrote are saved with this report. The other person is never told who reported them.'

/** Shown after feedback was stored privately. It is never published. */
export const FEEDBACK_SAVED_NOTICE =
  'Your feedback went straight to the getconnected team. It stays private and is never published.'

/** Copy for optional "Also block" ticks in the two windows. */
export function reportBlockLabel(nickname: string): string {
  return `Also block ${nickname}`
}

// ---------------------------------------------------------------------------
// Wire schemas
// ---------------------------------------------------------------------------

const submissionIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'submissionId must be 8-64 URL-safe characters')
const evidenceMessageIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:+-]{8,64}$/, 'messageId must be 8-64 URL-safe characters')

/** The target the caller can already see in the room: member public ref or guest id. */
export const reportTargetSchema = z
  .object({
    kind: z.enum(['member', 'guest']),
    ref: z.string().trim().min(1).max(64),
  })
  .strict()
export type ReportTarget = z.infer<typeof reportTargetSchema>

/** One message the reporter explicitly ticked as evidence. */
export const reportEvidenceRefSchema = z.object({ messageId: evidenceMessageIdSchema }).strict()
export type ReportEvidenceRef = z.infer<typeof reportEvidenceRefSchema>

/**
 * POST /api/reports body (strict). `submissionId` is stable across retries of
 * the same dialog so the server can replay the first receipt instead of
 * storing a second report.
 */
export const reportCreateRequestSchema = z
  .object({
    submissionId: submissionIdSchema,
    roomId: z.string().trim().min(1).max(64),
    target: reportTargetSchema,
    category: reportCategorySchema,
    reason: z
      .string()
      .trim()
      .min(REPORT_REASON_MIN_LENGTH, 'Tell us what happened so the team can review it')
      .max(REPORT_REASON_MAX_LENGTH, 'Keep the description under 2000 characters'),
    evidence: z
      .array(reportEvidenceRefSchema)
      .max(REPORT_EVIDENCE_MAX_ITEMS)
      .refine(
        (items) => new Set(items.map((item) => item.messageId)).size === items.length,
        'Each message can be attached only once',
      )
      .default([]),
    block: z.boolean().default(false),
  })
  .strict()
export type ReportCreateRequest = z.infer<typeof reportCreateRequestSchema>

/** Public receipt of an accepted report: opaque ID, status, no reporter data. */
export const reportReceiptSchema = z
  .object({
    publicRef: z.string().uuid(),
    status: reportStatusSchema,
    category: reportCategorySchema,
    evidenceCount: z.number().int().nonnegative(),
    createdAt: z.string().min(1).max(40),
    /** True when this was a retry or repeat that replayed the first report. */
    duplicate: z.boolean(),
    /**
     * True when the optional immediate block was recorded with this report
     * (member-to-member account block, or guest-browser block of a member).
     * Always false when `duplicate` is true: the original submission already
     * applied whatever block it carried.
     */
    blocked: z.boolean(),
  })
  .strict()
export type ReportReceipt = z.infer<typeof reportReceiptSchema>

/** POST /api/feedback body (strict). Nickname is optional and trimmed. */
export const feedbackCreateRequestSchema = z
  .object({
    submissionId: submissionIdSchema,
    nickname: z
      .string()
      .trim()
      .max(FEEDBACK_NICKNAME_MAX_LENGTH, 'Keep the nickname under 40 characters')
      .optional(),
    rating: z
      .number()
      .int('Choose a whole star rating')
      .min(FEEDBACK_RATING_MIN, 'Choose between 1 and 5 stars')
      .max(FEEDBACK_RATING_MAX, 'Choose between 1 and 5 stars'),
    category: feedbackCategorySchema,
    body: z
      .string()
      .trim()
      .min(FEEDBACK_BODY_MIN_LENGTH, 'Write a little about your experience first')
      .max(FEEDBACK_BODY_MAX_LENGTH, 'Keep the feedback under 2000 characters'),
  })
  .strict()
export type FeedbackCreateRequest = z.infer<typeof feedbackCreateRequestSchema>

/** Public receipt of stored feedback: opaque ID, status and the chosen stars. */
export const feedbackReceiptSchema = z
  .object({
    publicRef: z.string().uuid(),
    status: feedbackStatusSchema,
    rating: z.number().int().min(FEEDBACK_RATING_MIN).max(FEEDBACK_RATING_MAX),
    category: feedbackCategorySchema,
    createdAt: z.string().min(1).max(40),
    duplicate: z.boolean(),
  })
  .strict()
export type FeedbackReceipt = z.infer<typeof feedbackReceiptSchema>

/** POST /api/safety/guest-block body: a guest browser blocks a member. */
export const guestBlockRequestSchema = z.object({ ref: z.string().trim().min(1).max(64) }).strict()
export type GuestBlockRequest = z.infer<typeof guestBlockRequestSchema>

export const guestBlockResponseSchema = z
  .object({ blocked: z.literal(true), publicRef: z.string().min(1).max(64) })
  .strict()
export type GuestBlockResponse = z.infer<typeof guestBlockResponseSchema>

// ---------------------------------------------------------------------------
// Owner-only review records (never returned by any public route)
// ---------------------------------------------------------------------------

const isoDateSchema = z.string().min(1).max(40)

export const ownerReportEvidenceSchema = z
  .object({
    kind: z.enum(['TEXT', 'MESSAGE_REF', 'INTERACTION']),
    content: z.string(),
    sourceRef: z.string().nullable(),
    createdAt: isoDateSchema,
  })
  .strict()
export type OwnerReportEvidence = z.infer<typeof ownerReportEvidenceSchema>

export const ownerReportSummarySchema = z
  .object({
    publicRef: z.string().uuid(),
    status: reportStatusSchema,
    category: reportCategorySchema,
    reason: z.string(),
    targetKind: z.enum(['member', 'guest']),
    targetRef: z.string(),
    evidenceCount: z.number().int().nonnegative(),
    /** Reporter identity: visible to the owner review service only. */
    reporterKind: z.enum(['member', 'guest']).nullable(),
    reporterRef: z.string().max(64).nullable(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
    reviewedAt: isoDateSchema.nullable(),
    resolvedAt: isoDateSchema.nullable(),
  })
  .strict()
export type OwnerReportSummary = z.infer<typeof ownerReportSummarySchema>

export const ownerReportDetailSchema = ownerReportSummarySchema
  .extend({
    evidence: z.array(ownerReportEvidenceSchema),
    ownerNotes: z.string().nullable(),
  })
  .strict()
export type OwnerReportDetail = z.infer<typeof ownerReportDetailSchema>

export const ownerReportListSchema = z
  .object({
    items: z.array(ownerReportSummarySchema),
    nextCursor: z.string().nullable(),
  })
  .strict()
export type OwnerReportList = z.infer<typeof ownerReportListSchema>

export const ownerReportTransitionRequestSchema = z
  .object({
    status: z.enum(['UNDER_REVIEW', 'RESOLVED', 'DISMISSED']),
    ownerNotes: z.string().trim().max(2000).optional(),
  })
  .strict()
export type OwnerReportTransitionRequest = z.infer<typeof ownerReportTransitionRequestSchema>

export const ownerReportResponseSchema = z.object({ report: ownerReportDetailSchema }).strict()
export type OwnerReportResponse = z.infer<typeof ownerReportResponseSchema>

export const ownerFeedbackSchema = z
  .object({
    publicRef: z.string().uuid(),
    status: feedbackStatusSchema,
    /** Stars are required on new intake; nullable only for pre-Phase-15 rows. */
    rating: z.number().int().min(FEEDBACK_RATING_MIN).max(FEEDBACK_RATING_MAX).nullable(),
    category: feedbackCategorySchema,
    nickname: z.string().nullable(),
    body: z.string(),
    /** Author reference: visible to the owner review service only. */
    authorKind: z.enum(['member', 'guest']).nullable(),
    authorRef: z.string().max(64).nullable(),
    createdAt: isoDateSchema,
    reviewedAt: isoDateSchema.nullable(),
    archivedAt: isoDateSchema.nullable(),
  })
  .strict()
export type OwnerFeedback = z.infer<typeof ownerFeedbackSchema>

export const ownerFeedbackListSchema = z
  .object({
    items: z.array(ownerFeedbackSchema),
    nextCursor: z.string().nullable(),
  })
  .strict()
export type OwnerFeedbackList = z.infer<typeof ownerFeedbackListSchema>

export const ownerFeedbackTransitionRequestSchema = z
  .object({ status: z.enum(['REVIEWED', 'ARCHIVED']) })
  .strict()
export type OwnerFeedbackTransitionRequest = z.infer<typeof ownerFeedbackTransitionRequestSchema>

export const ownerFeedbackResponseSchema = z.object({ feedback: ownerFeedbackSchema }).strict()
export type OwnerFeedbackResponse = z.infer<typeof ownerFeedbackResponseSchema>

/** Queue filters shared by the owner review lists. */
export const ownerQueueQuerySchema = z
  .object({
    status: z.string().trim().min(1).max(32).optional(),
    category: z.string().trim().min(1).max(32).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    cursor: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
export type OwnerQueueQuery = z.infer<typeof ownerQueueQuerySchema>
