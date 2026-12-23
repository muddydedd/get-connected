import {
  ADMIN_SESSION_REQUIRED_MESSAGE,
  adminAnalyticsSchema,
  adminAppealResolveResponseSchema,
  adminFeedbackDetailSchema,
  adminFeedbackListSchema,
  adminLoginResponseSchema,
  adminLogoutResponseSchema,
  adminOverviewSchema,
  adminPenaltyDetailSchema,
  adminPenaltyListSchema,
  adminReauthResponseSchema,
  adminReportDetailSchema,
  adminReportListSchema,
  adminRevealResponseSchema,
  adminSessionResponseSchema,
  adminUniversityOptionSchema,
  adminUserActionResponseSchema,
  adminUserDetailSchema,
  adminUserListSchema,
  type AdminAnalytics,
  type AdminAppealResolveRequest,
  type AdminAppealResolveResponse,
  type AdminFeedbackDetail,
  type AdminFeedbackList,
  type AdminFeedbackTab,
  type AdminLoginRequest,
  type AdminLoginResponse,
  type AdminOverview,
  type AdminPenaltyDetail,
  type AdminPenaltyList,
  type AdminPenaltyTab,
  type AdminReauthResponse,
  type AdminReportDetail,
  type AdminReportList,
  type AdminReportTab,
  type AdminRevealRequest,
  type AdminRevealResponse,
  type AdminSessionResponse,
  type AdminUniversityOption,
  type AdminUserActionRequest,
  type AdminUserActionResponse,
  type AdminUserDetail,
  type AdminUserList,
  type AdminUserStatus,
  type AnalyticsPreset,
  type FeedbackCategory,
} from '@getconnected/contracts'
import { request } from '@/lib/auth-api'
import { ApiRequestError, type SchemaParser } from '@/lib/signup-api'

/**
 * Owner console client (Phase 20, P20.02-P20.05).
 *
 * Every call is same-origin `/api/admin/...` with the dedicated HttpOnly
 * `gc_admin` cookie attached. State-changing calls carry the shared
 * `x-gc-client: web` header (CSRF control). The admin session is completely
 * separate from the member session: these calls never read or write
 * `gc_session`, and members/guests have no way to use them.
 *
 * Nothing here stores passwords, authenticator codes or recovery codes; a
 * code is passed straight through to the server for the single request that
 * needs it.
 */

/**
 * True only when the admin session itself is gone (missing, expired, revoked,
 * or the account is no longer an active owner): the API's 401
 * `ADMIN_SESSION_REQUIRED_MESSAGE`, which closes the console.
 *
 * A wrong authenticator/recovery code is also a 401, and a stale MFA window is
 * a 403 `REAUTH_REQUIRED`; both are action-level failures. The session stays
 * open and the dialog asks for a current code.
 */
export function isAdminSessionLostError(caught: unknown): boolean {
  return (
    caught instanceof ApiRequestError &&
    caught.status === 401 &&
    caught.code === 'UNAUTHORIZED' &&
    caught.message === ADMIN_SESSION_REQUIRED_MESSAGE
  )
}

function query(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

function refPath(ref: string): string {
  return encodeURIComponent(ref)
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

/** POST /api/admin/auth/login - account ID + password + authenticator/recovery code. */
export function adminLoginRequest(payload: AdminLoginRequest): Promise<AdminLoginResponse> {
  return request(
    '/api/admin/auth/login',
    { method: 'POST', body: payload },
    adminLoginResponseSchema,
  )
}

/** POST /api/admin/auth/logout - ends the admin session (never the member session). */
export function adminLogoutRequest(): Promise<{ ok: true }> {
  return request('/api/admin/auth/logout', { method: 'POST' }, adminLogoutResponseSchema)
}

/** GET /api/admin/auth/session - 200 only for a live, unrevoked owner admin session. */
export function fetchAdminSession(signal?: AbortSignal): Promise<AdminSessionResponse> {
  return request('/api/admin/auth/session', { method: 'GET', signal }, adminSessionResponseSchema)
}

/** POST /api/admin/auth/reauth - confirms MFA inside the 5-minute high-impact window. */
export function adminReauthRequest(code: string): Promise<AdminReauthResponse> {
  return request(
    '/api/admin/auth/reauth',
    { method: 'POST', body: { code } },
    adminReauthResponseSchema,
  )
}

// ---------------------------------------------------------------------------
// User directory
// ---------------------------------------------------------------------------

export interface AdminUserQuery {
  readonly q?: string
  readonly university?: string
  readonly status?: AdminUserStatus
  readonly cursor?: string | null
  readonly limit?: number
}

export function adminUsersQueryString(input: AdminUserQuery): string {
  return query({
    q: input.q?.trim() || undefined,
    university: input.university || undefined,
    status: input.status || undefined,
    cursor: input.cursor || undefined,
    limit: input.limit,
  })
}

export function fetchAdminUsers(
  input: AdminUserQuery,
  signal?: AbortSignal,
): Promise<AdminUserList> {
  return request(
    `/api/admin/users${adminUsersQueryString(input)}`,
    { method: 'GET', signal },
    adminUserListSchema,
  )
}

const adminUniversityListSchema: SchemaParser<AdminUniversityOption[]> = {
  safeParse(input) {
    if (!Array.isArray(input)) return { success: false }
    const items: AdminUniversityOption[] = []
    for (const entry of input) {
      const parsed = adminUniversityOptionSchema.safeParse(entry)
      if (!parsed.success) return { success: false }
      items.push(parsed.data)
    }
    return { success: true, data: items }
  },
}

export function fetchAdminUniversities(signal?: AbortSignal): Promise<AdminUniversityOption[]> {
  return request(
    '/api/admin/users/universities',
    { method: 'GET', signal },
    adminUniversityListSchema,
  )
}

export function fetchAdminUser(ref: string, signal?: AbortSignal): Promise<AdminUserDetail> {
  return request(
    `/api/admin/users/${refPath(ref)}`,
    { method: 'GET', signal },
    adminUserDetailSchema,
  )
}

/** POST /api/admin/users/:ref/reveal - audited reveal of one masked personal field. */
export function revealAdminPersonal(
  ref: string,
  payload: AdminRevealRequest,
): Promise<AdminRevealResponse> {
  return request(
    `/api/admin/users/${refPath(ref)}/reveal`,
    { method: 'POST', body: payload },
    adminRevealResponseSchema,
  )
}

/** POST /api/admin/users/:ref/actions - warn, sanction, lift, restore, note or confirmed delete. */
export function adminUserActionRequest(
  ref: string,
  payload: AdminUserActionRequest,
): Promise<AdminUserActionResponse> {
  return request(
    `/api/admin/users/${refPath(ref)}/actions`,
    { method: 'POST', body: payload },
    adminUserActionResponseSchema,
  )
}

// ---------------------------------------------------------------------------
// Reports queue
// ---------------------------------------------------------------------------

export interface AdminReportQuery {
  readonly tab?: AdminReportTab
  readonly q?: string
  readonly cursor?: string | null
  readonly limit?: number
}

export function adminReportsQueryString(input: AdminReportQuery): string {
  return query({
    tab: input.tab && input.tab !== 'all' ? input.tab : undefined,
    q: input.q?.trim() || undefined,
    cursor: input.cursor || undefined,
    limit: input.limit,
  })
}

export function fetchAdminReports(
  input: AdminReportQuery,
  signal?: AbortSignal,
): Promise<AdminReportList> {
  return request(
    `/api/admin/reports${adminReportsQueryString(input)}`,
    { method: 'GET', signal },
    adminReportListSchema,
  )
}

export function fetchAdminReport(ref: string, signal?: AbortSignal): Promise<AdminReportDetail> {
  return request(
    `/api/admin/reports/${refPath(ref)}`,
    { method: 'GET', signal },
    adminReportDetailSchema,
  )
}

// ---------------------------------------------------------------------------
// Live statistics and analytics (Phase 21)
// ---------------------------------------------------------------------------

export interface AdminAnalyticsQuery {
  /** Preset period; ignored when `from` and `to` are both given. */
  readonly preset?: AnalyticsPreset
  readonly from?: string
  readonly to?: string
}

export function adminAnalyticsQueryString(input: AdminAnalyticsQuery): string {
  return query({
    preset: input.preset,
    from: input.from?.trim() || undefined,
    to: input.to?.trim() || undefined,
  })
}

/** GET /api/admin/overview - owner-only live dashboard snapshot (screen 32). */
export function fetchAdminOverview(signal?: AbortSignal): Promise<AdminOverview> {
  return request('/api/admin/overview', { method: 'GET', signal }, adminOverviewSchema)
}

/** GET /api/admin/analytics - owner-only period analytics (screen 35). */
export function fetchAdminAnalytics(
  input: AdminAnalyticsQuery,
  signal?: AbortSignal,
): Promise<AdminAnalytics> {
  return request(
    `/api/admin/analytics${adminAnalyticsQueryString(input)}`,
    { method: 'GET', signal },
    adminAnalyticsSchema,
  )
}

export interface AdminReportTransition {
  readonly status: 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED'
  readonly ownerNotes?: string
}

/** POST /api/admin/reports/:ref/transition - returns the refreshed detail. */
export function transitionAdminReport(
  ref: string,
  payload: AdminReportTransition,
): Promise<AdminReportDetail> {
  return request(
    `/api/admin/reports/${refPath(ref)}/transition`,
    { method: 'POST', body: payload },
    adminReportDetailSchema,
  )
}

// ---------------------------------------------------------------------------
// Feedback queue
// ---------------------------------------------------------------------------

export interface AdminFeedbackQuery {
  readonly tab?: AdminFeedbackTab
  readonly category?: FeedbackCategory | ''
  readonly rating?: number | null
  readonly q?: string
  readonly cursor?: string | null
  readonly limit?: number
}

export function adminFeedbackQueryString(input: AdminFeedbackQuery): string {
  return query({
    tab: input.tab && input.tab !== 'inbox' ? input.tab : undefined,
    category: input.category || undefined,
    rating: typeof input.rating === 'number' ? input.rating : undefined,
    q: input.q?.trim() || undefined,
    cursor: input.cursor || undefined,
    limit: input.limit,
  })
}

export function fetchAdminFeedback(
  input: AdminFeedbackQuery,
  signal?: AbortSignal,
): Promise<AdminFeedbackList> {
  return request(
    `/api/admin/feedback${adminFeedbackQueryString(input)}`,
    { method: 'GET', signal },
    adminFeedbackListSchema,
  )
}

export function fetchAdminFeedbackDetail(
  ref: string,
  signal?: AbortSignal,
): Promise<AdminFeedbackDetail> {
  return request(
    `/api/admin/feedback/${refPath(ref)}`,
    { method: 'GET', signal },
    adminFeedbackDetailSchema,
  )
}

/** POST /api/admin/feedback/:ref/transition - REVIEWED or ARCHIVED; returns the detail. */
export function transitionAdminFeedback(
  ref: string,
  status: 'REVIEWED' | 'ARCHIVED',
): Promise<AdminFeedbackDetail> {
  return request(
    `/api/admin/feedback/${refPath(ref)}/transition`,
    { method: 'POST', body: { status } },
    adminFeedbackDetailSchema,
  )
}

// ---------------------------------------------------------------------------
// Penalties and appeals
// ---------------------------------------------------------------------------

export interface AdminPenaltyQuery {
  readonly tab?: AdminPenaltyTab
  readonly q?: string
  readonly cursor?: string | null
  readonly limit?: number
}

export function adminPenaltiesQueryString(input: AdminPenaltyQuery): string {
  return query({
    tab: input.tab || undefined,
    q: input.q?.trim() || undefined,
    cursor: input.cursor || undefined,
    limit: input.limit,
  })
}

export function fetchAdminPenalties(
  input: AdminPenaltyQuery,
  signal?: AbortSignal,
): Promise<AdminPenaltyList> {
  return request(
    `/api/admin/penalties${adminPenaltiesQueryString(input)}`,
    { method: 'GET', signal },
    adminPenaltyListSchema,
  )
}

export function fetchAdminPenalty(ref: string, signal?: AbortSignal): Promise<AdminPenaltyDetail> {
  return request(
    `/api/admin/penalties/${refPath(ref)}`,
    { method: 'GET', signal },
    adminPenaltyDetailSchema,
  )
}

export interface AdminPenaltyLiftResponse {
  readonly penalty: AdminPenaltyDetail
  readonly message: string
}

const adminPenaltyLiftResponseSchema: SchemaParser<AdminPenaltyLiftResponse> = {
  safeParse(input) {
    if (!input || typeof input !== 'object') return { success: false }
    const record = input as Record<string, unknown>
    const penalty = adminPenaltyDetailSchema.safeParse(record['penalty'])
    if (!penalty.success || typeof record['message'] !== 'string') return { success: false }
    return { success: true, data: { penalty: penalty.data, message: record['message'] } }
  },
}

/** POST /api/admin/penalties/:ref/lift - lifts an active penalty (fresh MFA required). */
export function liftAdminPenalty(
  ref: string,
  payload: { reason: string; code?: string },
): Promise<AdminPenaltyLiftResponse> {
  return request(
    `/api/admin/penalties/${refPath(ref)}/lift`,
    { method: 'POST', body: payload },
    adminPenaltyLiftResponseSchema,
  )
}

/** POST /api/admin/appeals/:ref/resolve - GRANTED lifts the linked penalty and restores. */
export function resolveAdminAppeal(
  ref: string,
  payload: AdminAppealResolveRequest,
): Promise<AdminAppealResolveResponse> {
  return request(
    `/api/admin/appeals/${refPath(ref)}/resolve`,
    { method: 'POST', body: payload },
    adminAppealResolveResponseSchema,
  )
}

// ---------------------------------------------------------------------------
// Small shared UI helpers (pure, unit-testable)
// ---------------------------------------------------------------------------

/** `09:42` under an hour, `1:02:03` under a day, `3d 04:05` beyond. */
export function formatCountdown(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  if (days > 0) return `${days}d ${String(hours).padStart(2, '0')}:${mm}`
  if (hours > 0) return `${hours}:${mm}:${ss}`
  return `${mm}:${ss}`
}

/** Queue age labels: `just now`, `N min ago`, `N hr ago`, `N days ago`. */
export function formatQueueAge(iso: string, nowMs: number): string {
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return ''
  const diff = Math.max(0, Math.floor((nowMs - then) / 1000))
  if (diff < 60) return 'just now'
  const minutes = Math.floor(diff / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} hr ago`
  const days = Math.floor(hours / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

/** Feedback age labels (reference 36 wording: `1 hours ago`, `2 hours ago`, `5 hours ago`). */
export function formatFeedbackAge(iso: string, nowMs: number): string {
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return ''
  const diff = Math.max(0, Math.floor((nowMs - then) / 1000))
  if (diff < 60) return 'just now'
  const minutes = Math.floor(diff / 60)
  if (minutes < 60) return `${minutes} minutes ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} hours ago`
  const days = Math.floor(hours / 24)
  return `${days} days ago`
}

/** `16 Dec 2026` - the directory's joined-date format. */
export function formatJoinedDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const day = date.getUTCDate()
  const month = date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })
  const year = date.getUTCFullYear()
  return `${day} ${month} ${year}`
}

/** `21 Dec 2026, 14:05` in the viewer's local time (audit/notes rows). */
export function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  'admin.login': 'Owner signed in',
  'admin.logout': 'Owner signed out',
  'admin.reauth': 'MFA re-confirmed',
  'admin.owner.provision': 'Owner provisioned',
  'admin.owner.rotate': 'Owner MFA rotated',
  'admin.user.reveal': 'Personal field revealed',
  'admin.user.warn': 'Warning issued',
  'admin.user.suspend': 'Member suspended',
  'admin.user.ban_timed': 'Timed ban issued',
  'admin.user.ban_permanent': 'Permanent ban issued',
  'admin.user.lift_penalty': 'Penalty lifted',
  'admin.user.restore': 'Member restored',
  'admin.user.note': 'Internal note added',
  'admin.user.delete': 'Member account deleted permanently',
  'account.self_deleted': 'Member deleted own account',
  'admin.report.transition': 'Report status changed',
  'admin.feedback.transition': 'Feedback status changed',
  'admin.penalty.lift': 'Penalty lifted',
  'admin.appeal.resolve': 'Appeal decided',
}

/** Human label for an audit action code; unknown codes stay verbatim. */
export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action
}

export const ADMIN_PENALTY_REASON_LABELS: Readonly<Record<string, string>> = {
  OWNER_SUSPENSION: 'Owner sanction',
  OWNER_BAN_TIMED: 'Owner sanction',
  OWNER_BAN_PERMANENT: 'Owner sanction',
}

/** Rule code / reason shown in the Reason column of the penalties queue. */
export function penaltyReasonLabel(row: { reason: string; ruleCode: string | null }): string {
  const reason = row.reason.trim()
  if (reason.length > 0) return reason
  if (row.ruleCode && ADMIN_PENALTY_REASON_LABELS[row.ruleCode]) {
    return ADMIN_PENALTY_REASON_LABELS[row.ruleCode] ?? row.ruleCode
  }
  return row.ruleCode ?? 'Rule violation'
}
