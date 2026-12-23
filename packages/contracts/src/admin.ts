import { z } from 'zod'
import { FEEDBACK_CATEGORIES, REPORT_CATEGORIES, REPORT_STATUSES } from './safety.js'

/**
 * Owner-only administration contracts (Phase 20, P20.01-P20.05).
 *
 * Shared by the API, the web admin pages and the provisioning CLI. Every
 * response schema here describes an owner-session payload: nothing in this
 * file may carry passwords, hashes, session tokens, recovery answers, owner
 * recovery codes or MFA secrets.
 */

// ---------------------------------------------------------------------------
// Dedicated admin session
// ---------------------------------------------------------------------------

/** Opaque admin session token (HttpOnly cookie, distinct from `gc_session`). */
export const ADMIN_COOKIE = 'gc_admin'
/** Absolute lifetime of one owner admin session (short-lived: 30 minutes). */
export const ADMIN_SESSION_SECONDS = 30 * 60
/** High-impact actions must have been confirmed by MFA within this window. */
export const ADMIN_REAUTH_SECONDS = 5 * 60
/** lastUsedAt is refreshed at most this often (seconds). */
export const ADMIN_TOUCH_INTERVAL_SECONDS = 60

/** Failed owner sign-ins per Account ID before a temporary lockout. */
export const ADMIN_LOGIN_MAX_FAILURES = 5
/** Lockout duration after the failure limit is reached (15 minutes). */
export const ADMIN_LOCKOUT_SECONDS = 15 * 60
/** Owner sign-in attempts per client address inside one window. */
export const ADMIN_LOGIN_IP_LIMIT = 20
/** MFA challenges (reauth / sensitive reveals) per admin session per window. */
export const ADMIN_REAUTH_LIMIT = 10
/** General owner console API calls per admin session per minute. */
export const ADMIN_API_LIMIT = 240
/** Throttling window for owner administration (seconds). */
export const ADMIN_WINDOW_SECONDS = 15 * 60

export const ADMIN_CODE_LENGTH = 6
export const ADMIN_RECOVERY_CODE_COUNT = 10
export const ADMIN_TOTP_PERIOD_SECONDS = 30
export const ADMIN_TOTP_ISSUER = 'getconnected'

/** Stable generic failure copy: wrong handle, password or code look identical. */
export const ADMIN_LOGIN_FAILURE = 'Account ID, password or authenticator code is incorrect.'
export const ADMIN_RATE_LIMIT_MESSAGE =
  'Too many owner sign-in attempts. Please wait a few minutes and try again.'
export const ADMIN_REAUTH_MESSAGE =
  'Confirm this action with a current authenticator code or recovery code.'
/**
 * The one 401 that means the admin session itself is missing, expired or
 * revoked. A wrong authenticator/recovery code is also a 401, so the console
 * tells the two apart by this message and keeps the action dialog open.
 */
export const ADMIN_SESSION_REQUIRED_MESSAGE = 'Owner sign-in is required.'

/** Sanction durations offered by the console (seconds). */
export const ADMIN_SUSPEND_SECONDS = [15 * 60, 60 * 60, 6 * 60 * 60, 24 * 60 * 60] as const
export const ADMIN_BAN_SECONDS = [24 * 60 * 60, 7 * 24 * 60 * 60, 30 * 24 * 60 * 60] as const

/** Penalty rule codes that carry owner account sanctions (chat penalties use moderation categories). */
export const OWNER_SANCTION_RULES = {
  SUSPENSION: 'OWNER_SUSPENSION',
  BAN_TIMED: 'OWNER_BAN_TIMED',
  BAN_PERMANENT: 'OWNER_BAN_PERMANENT',
} as const

export const ADMIN_PENALTY_KINDS = [
  'chat',
  'suspension',
  'ban_timed',
  'ban_permanent',
  'other',
] as const
export type AdminPenaltyKind = (typeof ADMIN_PENALTY_KINDS)[number]

const isoDateSchema = z.string().min(1).max(40)
const codeSchema = z.string().trim().min(6).max(24)

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

export const adminLoginRequestSchema = z
  .object({
    handle: z.string().trim().min(3).max(32),
    password: z.string().min(1).max(256),
    code: codeSchema,
  })
  .strict()
export type AdminLoginRequest = z.infer<typeof adminLoginRequestSchema>

export const adminOwnerSchema = z
  .object({
    handle: z.string().min(3).max(32),
    nickname: z.string().min(1).max(40),
    tag: z.string().min(4).max(4),
    avatarKey: z.string().min(1).max(16),
  })
  .strict()
export type AdminOwner = z.infer<typeof adminOwnerSchema>

export const adminLoginResponseSchema = z
  .object({
    owner: adminOwnerSchema,
    expiresAt: isoDateSchema,
  })
  .strict()
export type AdminLoginResponse = z.infer<typeof adminLoginResponseSchema>

export const adminSessionResponseSchema = z
  .object({
    owner: adminOwnerSchema,
    expiresAt: isoDateSchema,
    /** Null until MFA has been re-confirmed inside the current window. */
    reauthenticatedUntil: isoDateSchema.nullable(),
    recoveryCodesRemaining: z.number().int().nonnegative(),
  })
  .strict()
export type AdminSessionResponse = z.infer<typeof adminSessionResponseSchema>

export const adminLogoutResponseSchema = z.object({ ok: z.literal(true) }).strict()

export const adminReauthRequestSchema = z.object({ code: codeSchema }).strict()

export const adminReauthResponseSchema = z.object({ reauthenticatedUntil: isoDateSchema }).strict()
export type AdminReauthResponse = z.infer<typeof adminReauthResponseSchema>

// ---------------------------------------------------------------------------
// Audit trail (redacted projection: no payloads, no secrets)
// ---------------------------------------------------------------------------

export const adminAuditEntrySchema = z
  .object({
    id: z.string().uuid(),
    action: z.string().min(1).max(64),
    targetType: z.string().min(1).max(32).nullable(),
    targetRef: z.string().min(1).max(128).nullable(),
    reason: z.string().max(500).nullable(),
    actorLabel: z.string().max(64).nullable(),
    createdAt: isoDateSchema,
  })
  .strict()
export type AdminAuditEntry = z.infer<typeof adminAuditEntrySchema>

// ---------------------------------------------------------------------------
// User directory, detail and actions
// ---------------------------------------------------------------------------

export const ADMIN_USER_STATUSES = ['ACTIVE', 'SUSPENDED', 'BANNED'] as const
export type AdminUserStatus = (typeof ADMIN_USER_STATUSES)[number]

export const ADMIN_REPORT_TABS = ['all', 'pending', 'in_review', 'resolved', 'dismissed'] as const
export type AdminReportTab = (typeof ADMIN_REPORT_TABS)[number]

export const ADMIN_FEEDBACK_TABS = ['inbox', 'reviewed', 'archived'] as const
export type AdminFeedbackTab = (typeof ADMIN_FEEDBACK_TABS)[number]

export const ADMIN_PENALTY_TABS = ['active', 'appeals', 'history'] as const
export type AdminPenaltyTab = (typeof ADMIN_PENALTY_TABS)[number]

const cursorQuerySchema = z.string().min(1).max(256)
const limitQuerySchema = z.coerce.number().int().min(1).max(50)

export const adminUserSummarySchema = z
  .object({
    publicRef: z.string().uuid(),
    handle: z.string().min(3).max(32),
    nickname: z.string().min(1).max(40),
    tag: z.string().length(4),
    avatarKey: z.string().min(1).max(16),
    status: z.enum(ADMIN_USER_STATUSES),
    role: z.enum(['member', 'owner']),
    universityShort: z.string().max(24).nullable(),
    universityName: z.string().max(160).nullable(),
    departmentShort: z.string().max(24).nullable(),
    departmentName: z.string().max(160).nullable(),
    createdAt: isoDateSchema,
  })
  .strict()
export type AdminUserSummary = z.infer<typeof adminUserSummarySchema>

export const adminUserListQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(80).optional(),
    university: z.string().trim().min(1).max(80).optional(),
    status: z.enum(ADMIN_USER_STATUSES).optional(),
    cursor: cursorQuerySchema.optional(),
    limit: limitQuerySchema.optional(),
  })
  .strict()

export const adminUserListSchema = z
  .object({
    items: z.array(adminUserSummarySchema).max(50),
    nextCursor: z.string().max(256).nullable(),
  })
  .strict()
export type AdminUserList = z.infer<typeof adminUserListSchema>

export const adminUniversityOptionSchema = z
  .object({
    slug: z.string().min(1).max(80),
    shortName: z.string().max(24),
    name: z.string().max(160),
  })
  .strict()
export type AdminUniversityOption = z.infer<typeof adminUniversityOptionSchema>

export const adminModerationEntrySchema = z
  .object({
    action: z.string().min(1).max(40),
    source: z.enum(['AUTOMATED', 'OWNER', 'SYSTEM']),
    ruleCode: z.string().max(64).nullable(),
    category: z.string().max(32).nullable(),
    penaltyRef: z.string().uuid().nullable(),
    note: z.string().max(500).nullable(),
    createdAt: isoDateSchema,
  })
  .strict()
export type AdminModerationEntry = z.infer<typeof adminModerationEntrySchema>

export const adminActivePenaltySchema = z
  .object({
    publicRef: z.string().uuid(),
    reason: z.string().max(200),
    ruleCode: z.string().max(64).nullable(),
    startsAt: isoDateSchema,
    expiresAt: isoDateSchema,
    kind: z.enum(ADMIN_PENALTY_KINDS),
    permanent: z.boolean(),
    appealStatus: z.enum(['OPEN', 'UNDER_REVIEW', 'GRANTED', 'DENIED']).nullable(),
  })
  .strict()
export type AdminActivePenalty = z.infer<typeof adminActivePenaltySchema>

export const adminMaskedFieldSchema = z
  .object({ masked: z.string().min(1).max(40), revealed: z.literal(false) })
  .strict()

export const adminUserDetailSchema = z
  .object({
    user: adminUserSummarySchema,
    /** Sensitive personal fields are masked by default; reveal is audited. */
    personal: z
      .object({
        dateOfBirth: adminMaskedFieldSchema,
        gender: adminMaskedFieldSchema,
      })
      .strict(),
    bio: z.string().max(400).nullable(),
    profileCreatedAt: isoDateSchema.nullable(),
    interests: z.array(z.object({ slug: z.string(), label: z.string() }).strict()).max(40),
    hobbies: z
      .array(z.object({ slug: z.string(), label: z.string(), tag: z.string() }).strict())
      .max(40),
    activePenalty: adminActivePenaltySchema.nullable(),
    moderationHistory: z.array(adminModerationEntrySchema).max(100),
    reportsAgainstCount: z.number().int().nonnegative(),
    deletionRequest: z
      .object({
        status: z.enum(['PENDING', 'WITHDRAWN', 'COMPLETED']),
        requestedAt: isoDateSchema,
      })
      .strict()
      .nullable(),
    auditTrail: z.array(adminAuditEntrySchema).max(50),
    /**
     * Confirmed deletion (Phase 22): available for member accounts, never for
     * the owner. 
ote is the explanation shown under the action button.
     */
    deletion: z.object({ available: z.boolean(), note: z.string().max(240) }).strict(),
  })
  .strict()
export type AdminUserDetail = z.infer<typeof adminUserDetailSchema>

export const adminRevealRequestSchema = z
  .object({
    field: z.enum(['dateOfBirth', 'gender']),
    reason: z.string().trim().min(8).max(500),
    code: codeSchema,
  })
  .strict()
export type AdminRevealRequest = z.infer<typeof adminRevealRequestSchema>
export const adminRevealResponseSchema = z
  .object({ field: z.enum(['dateOfBirth', 'gender']), value: z.string().min(1).max(40) })
  .strict()
export type AdminRevealResponse = z.infer<typeof adminRevealResponseSchema>

export const ADMIN_USER_ACTIONS = [
  'WARN',
  'SUSPEND',
  'BAN_TIMED',
  'BAN_PERMANENT',
  'LIFT_PENALTY',
  'RESTORE',
  'DELETE',
  'NOTE',
] as const
export type AdminUserAction = (typeof ADMIN_USER_ACTIONS)[number]

export const adminUserActionRequestSchema = z
  .object({
    action: z.enum(ADMIN_USER_ACTIONS),
    reason: z.string().trim().min(2).max(500),
    durationSeconds: z
      .number()
      .int()
      .min(60)
      .max(10 * 365 * 24 * 60 * 60)
      .optional(),
    penaltyRef: z.string().uuid().optional(),
    note: z.string().trim().min(2).max(1000).optional(),
    /** MFA confirmation for high-impact actions (required unless reauthenticated within 5 minutes). */
    code: codeSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      (value.action === 'SUSPEND' || value.action === 'BAN_TIMED') &&
      value.durationSeconds === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['durationSeconds'],
        message: 'Choose how long this sanction lasts.',
      })
    }
    if (value.action === 'LIFT_PENALTY' && value.penaltyRef === undefined) {
      ctx.addIssue({ code: 'custom', path: ['penaltyRef'], message: 'Choose the penalty to lift.' })
    }
    if (value.action === 'NOTE' && value.note === undefined) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: 'Write the internal note.' })
    }
  })
export type AdminUserActionRequest = z.infer<typeof adminUserActionRequestSchema>

export const adminUserActionResponseSchema = z
  .object({
    /** null after DELETE: the account no longer exists. */
    user: adminUserSummarySchema.nullable(),
    /** null after DELETE. */
    status: z.enum(ADMIN_USER_STATUSES).nullable(),
    message: z.string().min(1).max(240),
  })
  .strict()
export type AdminUserActionResponse = z.infer<typeof adminUserActionResponseSchema>

// ---------------------------------------------------------------------------
// Reports queue
// ---------------------------------------------------------------------------

export const adminReportRowSchema = z
  .object({
    publicRef: z.string().uuid(),
    status: z.enum(REPORT_STATUSES),
    category: z.enum(REPORT_CATEGORIES),
    reason: z.string(),
    targetKind: z.enum(['member', 'guest']),
    targetRef: z.string().max(64),
    targetProfile: z
      .object({
        publicRef: z.string().uuid().nullable(),
        handle: z.string().max(32).nullable(),
        nickname: z.string().max(40),
        tag: z.string().max(4).nullable(),
        avatarKey: z.string().max(16).nullable(),
        universityShort: z.string().max(24).nullable(),
        gender: z.enum(['M', 'F']).nullable(),
        status: z.enum(ADMIN_USER_STATUSES).nullable(),
        role: z.enum(['member', 'owner']).nullable(),
      })
      .strict()
      .nullable(),
    evidenceCount: z.number().int().nonnegative(),
    reporterKind: z.enum(['member', 'guest']).nullable(),
    reporterRef: z.string().max(64).nullable(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
    reviewedAt: isoDateSchema.nullable(),
    resolvedAt: isoDateSchema.nullable(),
  })
  .strict()
export type AdminReportRow = z.infer<typeof adminReportRowSchema>

export const adminReportListQuerySchema = z
  .object({
    tab: z.enum(ADMIN_REPORT_TABS).optional(),
    q: z.string().trim().min(1).max(80).optional(),
    cursor: cursorQuerySchema.optional(),
    limit: limitQuerySchema.optional(),
  })
  .strict()

export const adminReportListSchema = z
  .object({
    items: z.array(adminReportRowSchema).max(50),
    nextCursor: z.string().max(256).nullable(),
  })
  .strict()
export type AdminReportList = z.infer<typeof adminReportListSchema>

export const adminReportDetailSchema = adminReportRowSchema
  .extend({
    ownerNotes: z.string().max(2000).nullable(),
    evidence: z
      .array(
        z
          .object({
            kind: z.enum(['TEXT', 'MESSAGE_REF', 'INTERACTION']),
            content: z.string(),
            sourceRef: z.string().nullable(),
            createdAt: isoDateSchema,
          })
          .strict(),
      )
      .max(40),
    targetSummary: adminUserSummarySchema.nullable(),
    targetHistory: z.array(adminModerationEntrySchema).max(100),
    auditTrail: z.array(adminAuditEntrySchema).max(50),
  })
  .strict()
export type AdminReportDetail = z.infer<typeof adminReportDetailSchema>

export const adminReportTransitionRequestSchema = z
  .object({
    status: z.enum(['UNDER_REVIEW', 'RESOLVED', 'DISMISSED']),
    ownerNotes: z.string().trim().max(2000).optional(),
  })
  .strict()
export type AdminReportTransitionRequest = z.infer<typeof adminReportTransitionRequestSchema>

// ---------------------------------------------------------------------------
// Feedback queue
// ---------------------------------------------------------------------------

export const adminFeedbackRowSchema = z
  .object({
    publicRef: z.string().uuid(),
    status: z.enum(['NEW', 'REVIEWED', 'ARCHIVED']),
    rating: z.number().int().min(1).max(5).nullable(),
    category: z.enum(FEEDBACK_CATEGORIES),
    body: z.string(),
    authorKind: z.enum(['member', 'guest']).nullable(),
    authorRef: z.string().max(64).nullable(),
    authorLabel: z.string().min(1).max(40),
    authorTag: z.string().max(4).nullable(),
    createdAt: isoDateSchema,
    reviewedAt: isoDateSchema.nullable(),
    archivedAt: isoDateSchema.nullable(),
  })
  .strict()
export type AdminFeedbackRow = z.infer<typeof adminFeedbackRowSchema>

export const adminFeedbackQuerySchema = z
  .object({
    tab: z.enum(ADMIN_FEEDBACK_TABS).optional(),
    category: z.enum(FEEDBACK_CATEGORIES).optional(),
    rating: z.coerce.number().int().min(1).max(5).optional(),
    q: z.string().trim().min(1).max(80).optional(),
    cursor: cursorQuerySchema.optional(),
    limit: limitQuerySchema.optional(),
  })
  .strict()

export const adminFeedbackListSchema = z
  .object({
    items: z.array(adminFeedbackRowSchema).max(50),
    nextCursor: z.string().max(256).nullable(),
  })
  .strict()
export type AdminFeedbackList = z.infer<typeof adminFeedbackListSchema>

export const adminFeedbackDetailSchema = adminFeedbackRowSchema
  .extend({ auditTrail: z.array(adminAuditEntrySchema).max(50) })
  .strict()
export type AdminFeedbackDetail = z.infer<typeof adminFeedbackDetailSchema>

export const adminFeedbackTransitionRequestSchema = z
  .object({ status: z.enum(['REVIEWED', 'ARCHIVED']) })
  .strict()

// ---------------------------------------------------------------------------
// Penalties and appeals
// ---------------------------------------------------------------------------

export const adminAppealSummarySchema = z
  .object({
    publicRef: z.string().uuid(),
    status: z.enum(['OPEN', 'UNDER_REVIEW', 'GRANTED', 'DENIED']),
    createdAt: isoDateSchema,
  })
  .strict()

export const adminPenaltyRowSchema = z
  .object({
    publicRef: z.string().uuid(),
    user: adminUserSummarySchema.nullable(),
    guestLabel: z.string().max(40).nullable(),
    reason: z.string().max(200),
    ruleCode: z.string().max(64).nullable(),
    kind: z.enum(ADMIN_PENALTY_KINDS),
    permanent: z.boolean(),
    startsAt: isoDateSchema,
    expiresAt: isoDateSchema,
    liftedAt: isoDateSchema.nullable(),
    liftReason: z.string().max(200).nullable(),
    violations: z.number().int().nonnegative(),
    appeal: adminAppealSummarySchema.nullable(),
  })
  .strict()
export type AdminPenaltyRow = z.infer<typeof adminPenaltyRowSchema>

export const adminPenaltyListQuerySchema = z
  .object({
    tab: z.enum(ADMIN_PENALTY_TABS).optional(),
    q: z.string().trim().min(1).max(80).optional(),
    cursor: cursorQuerySchema.optional(),
    limit: limitQuerySchema.optional(),
  })
  .strict()

export const adminPenaltyListSchema = z
  .object({
    items: z.array(adminPenaltyRowSchema).max(50),
    nextCursor: z.string().max(256).nullable(),
    /** Appeals waiting for an owner decision (OPEN or UNDER_REVIEW). */
    appealsCount: z.number().int().nonnegative(),
  })
  .strict()
export type AdminPenaltyList = z.infer<typeof adminPenaltyListSchema>

export const adminPenaltyAppealSchema = z
  .object({
    publicRef: z.string().uuid(),
    penaltyRef: z.string().uuid().nullable(),
    message: z.string().max(2000),
    status: z.enum(['OPEN', 'UNDER_REVIEW', 'GRANTED', 'DENIED']),
    createdAt: isoDateSchema,
    reviewedAt: isoDateSchema.nullable(),
    resolutionNote: z.string().max(1000).nullable(),
    reviewerLabel: z.string().max(40).nullable(),
  })
  .strict()

export const adminPenaltyDetailSchema = adminPenaltyRowSchema
  .extend({
    appeals: z.array(adminPenaltyAppealSchema).max(20),
    moderationHistory: z.array(adminModerationEntrySchema).max(100),
    auditTrail: z.array(adminAuditEntrySchema).max(50),
    canLift: z.boolean(),
  })
  .strict()
export type AdminPenaltyDetail = z.infer<typeof adminPenaltyDetailSchema>

export const adminAppealResolveRequestSchema = z
  .object({
    decision: z.enum(['GRANTED', 'DENIED']),
    resolutionNote: z.string().trim().min(4).max(1000),
    code: codeSchema.optional(),
  })
  .strict()
export type AdminAppealResolveRequest = z.infer<typeof adminAppealResolveRequestSchema>

export const adminAppealResolveResponseSchema = z
  .object({
    appeal: adminPenaltyAppealSchema,
    penalty: adminPenaltyRowSchema.nullable(),
    message: z.string().min(1).max(240),
  })
  .strict()
export type AdminAppealResolveResponse = z.infer<typeof adminAppealResolveResponseSchema>

export const adminPenaltyLiftRequestSchema = z
  .object({ reason: z.string().trim().min(4).max(200), code: codeSchema.optional() })
  .strict()

// ---------------------------------------------------------------------------
// Live subscription (admin:subscribe / admin:update)
// ---------------------------------------------------------------------------

export const adminSubscribePayloadSchema = z
  .object({ requestId: z.string().min(8).max(64) })
  .strict()
export type AdminSubscribePayload = z.infer<typeof adminSubscribePayloadSchema>

export const adminSubscribeResultSchema = z
  .object({ subscribed: z.literal(true), at: isoDateSchema })
  .strict()
export type AdminSubscribeResult = z.infer<typeof adminSubscribeResultSchema>

/** Content-free hint: admin pages re-fetch their own authorized queues. */
export const adminUpdateEventSchema = z
  .object({
    kind: z.enum(['reports', 'feedback', 'penalties', 'users', 'auth']),
    at: isoDateSchema,
  })
  .strict()
export type AdminUpdateEvent = z.infer<typeof adminUpdateEventSchema>

export const adminHandlesQueueQuery = z
  .object({
    status: z.enum(REPORT_STATUSES).optional(),
    category: z.enum(REPORT_CATEGORIES).optional(),
    limit: limitQuerySchema.optional(),
    cursor: cursorQuerySchema.optional(),
  })
  .strict()
