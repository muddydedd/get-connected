import {
  ADMIN_API_LIMIT,
  ADMIN_COOKIE,
  ADMIN_LOGIN_FAILURE,
  ADMIN_LOGIN_IP_LIMIT,
  ADMIN_LOGIN_MAX_FAILURES,
  ADMIN_LOCKOUT_SECONDS,
  ADMIN_RATE_LIMIT_MESSAGE,
  ADMIN_REAUTH_LIMIT,
  ADMIN_REAUTH_MESSAGE,
  ADMIN_REAUTH_SECONDS,
  ADMIN_SESSION_SECONDS,
  ADMIN_TOUCH_INTERVAL_SECONDS,
  ADMIN_WINDOW_SECONDS,
  ApiError,
  ERROR_CODES,
  liveKeys,
  normalizeHandle,
  normalizeRecoveryCode,
  type AccountStatus,
  type AdminAuditEntry,
  type AdminFeedbackDetail,
  type AdminFeedbackList,
  type AdminFeedbackRow,
  type AdminFeedbackTab,
  type AdminModerationEntry,
  type AdminOwner,
  type AdminPenaltyDetail,
  type AdminPenaltyList,
  type AdminPenaltyRow,
  type AdminReportDetail,
  type AdminReportList,
  type AdminReportRow,
  type AdminReportTab,
  type AdminRevealResponse,
  type AdminSessionResponse,
  type AdminUpdateEvent,
  type AdminUserActionRequest,
  type AdminUserActionResponse,
  type AdminUserDetail,
  type AdminUserList,
  type AdminUserSummary,
  type FeedbackCategory,
  type ReportStatus,
} from '@getconnected/contracts'
import {
  adminRepository,
  authRepository,
  cleanupRepository,
  generateRecoveryCodes,
  hashSecret,
  ownerAdminRepository,
  safetyRepository,
  verifySecret,
  type AdminAuditRecord,
  type AdminFeedbackRecord,
  type AdminModerationEntryRecord,
  type AdminPenaltyAppealRecord,
  type AdminPenaltyDetailRecord,
  type AdminPenaltyRecord,
  type AdminReportDetailRecord,
  type AdminReportRecord,
  type AdminUserRecord,
  type PrismaClient,
} from '@getconnected/db'
import { parseCookies } from '../auth/cookies.js'
import { serializeCookie } from '../auth/cookies.js'
import type { AuthService } from '../auth/service.js'
import { generateOpaqueToken, hmacRef, sha256Hex, userAgentLabel } from '../auth/tokens.js'
import type { LiveState } from '../live-state.js'
import { decryptTotpSecret, isTotpCodeShape, matchTotpStep } from './crypto.js'

/**
 * Owner administration service (Phase 20, P20.01-P20.05).
 *
 * The only boundary that authenticates the single owner and reads/writes
 * owner console data. It is deliberately independent from member sessions:
 * `gc_admin` is a separate HttpOnly same-site-strict cookie backed by a
 * short-lived `AdminSession` row, and every console API call resolves it
 * against the database. MFA (TOTP or a single-use recovery code) is required
 * at login and again for high-impact actions, either inside the 5-minute
 * fresh-MFA window or by supplying a fresh code with the action.
 */

export interface AdminPrincipal {
  readonly sessionId: string
  readonly userId: string
  readonly owner: AdminOwner
  readonly expiresAt: Date
  readonly reauthenticatedUntil: Date | null
}

export interface AdminLoginInput {
  handle: string
  password: string
  code: string
  address: string
  userAgent?: string | undefined
}

export interface AdminLoginResult {
  owner: AdminOwner
  expiresAt: Date
  cookie: { name: string; value: string; maxAgeSeconds: number; path: string; sameSite: 'Strict' }
  sessionId: string
}

export interface AdminServiceOptions {
  prisma: PrismaClient
  liveState: LiveState
  auth?: AuthService
  now?: () => Date
  appSecret: string
  secureCookies: boolean
  limits?: {
    loginIp?: number
    maxFailures?: number
    lockoutSeconds?: number
    reauthLimit?: number
    apiLimit?: number
    sessionSeconds?: number
    reauthSeconds?: number
  }
}

/**
 * Delete account copy in the owner console (Phase 22): confirmed deletion runs
 * immediately; the owner account itself can never be deleted.
 */
const DELETION_NOTE =
  'Permanently removes the account, profile, friendships, DMs, invitations and sessions. Reports, audit records and evidence stay without the account link.'
const OWNER_DELETION_NOTE = 'The owner account is protected from moderation and deletion.'

function iso(date: Date): string {
  return date.toISOString()
}

function isoOrNull(date: Date | null): string | null {
  return date ? date.toISOString() : null
}

function auditEntryOf(record: AdminAuditRecord): AdminAuditEntry {
  return {
    id: record.id,
    action: record.action,
    targetType: record.targetType,
    targetRef: record.targetRef,
    reason: record.reason,
    actorLabel: record.actorLabel,
    createdAt: iso(record.createdAt),
  }
}

function moderationEntryOf(record: AdminModerationEntryRecord): AdminModerationEntry {
  return {
    action: record.action,
    source: record.source,
    ruleCode: record.ruleCode,
    category: record.category,
    penaltyRef: record.penaltyRef,
    note: record.note,
    createdAt: iso(record.createdAt),
  }
}

function userSummaryOf(record: AdminUserRecord): AdminUserSummary {
  const summary: AdminUserSummary = {
    publicRef: record.publicRef,
    handle: record.handle,
    nickname: record.nickname,
    tag: record.tag,
    avatarKey: record.avatarKey,
    status: record.status,
    role: record.role,
    universityShort: record.universityShort,
    universityName: record.universityName,
    departmentShort: record.departmentShort,
    departmentName: record.departmentName,
    createdAt: iso(record.createdAt),
  }
  return summary
}

function reportRowOf(record: AdminReportRecord): AdminReportRow {
  return {
    publicRef: record.publicRef,
    status: record.status,
    category: record.category,
    reason: record.reason,
    targetKind: record.targetKind,
    targetRef: record.targetRef,
    targetProfile: record.targetProfile
      ? {
          publicRef: record.targetProfile.publicRef,
          handle: record.targetProfile.handle,
          nickname: record.targetProfile.nickname,
          tag: record.targetProfile.tag,
          avatarKey: record.targetProfile.avatarKey,
          universityShort: record.targetProfile.universityShort,
          gender: record.targetProfile.gender,
          status: record.targetProfile.status,
          role: record.targetProfile.role,
        }
      : null,
    evidenceCount: record.evidenceCount,
    reporterKind: record.reporterKind,
    reporterRef: record.reporterRef,
    createdAt: iso(record.createdAt),
    updatedAt: iso(record.updatedAt),
    reviewedAt: isoOrNull(record.reviewedAt),
    resolvedAt: isoOrNull(record.resolvedAt),
  }
}

function feedbackRowOf(record: AdminFeedbackRecord): AdminFeedbackRow {
  return {
    publicRef: record.publicRef,
    status: record.status,
    rating: record.rating,
    category: record.category,
    body: record.body,
    authorKind: record.authorKind,
    authorRef: record.authorRef,
    authorLabel: record.authorLabel,
    authorTag: record.authorTag,
    createdAt: iso(record.createdAt),
    reviewedAt: isoOrNull(record.reviewedAt),
    archivedAt: isoOrNull(record.archivedAt),
  }
}

function appealSummaryOf(record: {
  publicRef: string
  status: 'OPEN' | 'UNDER_REVIEW' | 'GRANTED' | 'DENIED'
  createdAt: Date
}): {
  publicRef: string
  status: 'OPEN' | 'UNDER_REVIEW' | 'GRANTED' | 'DENIED'
  createdAt: string
} {
  return { publicRef: record.publicRef, status: record.status, createdAt: iso(record.createdAt) }
}

function appealOf(record: AdminPenaltyAppealRecord) {
  return {
    publicRef: record.publicRef,
    penaltyRef: record.penaltyRef,
    message: record.message,
    status: record.status,
    createdAt: iso(record.createdAt),
    reviewedAt: isoOrNull(record.reviewedAt),
    resolutionNote: record.resolutionNote,
    reviewerLabel: record.reviewerLabel,
  }
}

function penaltyRowOf(record: AdminPenaltyRecord): AdminPenaltyRow {
  return {
    publicRef: record.publicRef,
    user: record.user ? userSummaryOf(record.user) : null,
    guestLabel: record.guestLabel,
    reason: record.reason,
    ruleCode: record.ruleCode,
    kind: record.kind,
    permanent: record.permanent,
    startsAt: iso(record.startsAt),
    expiresAt: iso(record.expiresAt),
    liftedAt: isoOrNull(record.liftedAt),
    liftReason: record.liftReason,
    violations: record.violations,
    appeal: record.appeal ? appealSummaryOf(record.appeal) : null,
  }
}

function penaltyDetailOf(
  record: AdminPenaltyDetailRecord,
  audit: AdminAuditRecord[],
): AdminPenaltyDetail {
  return {
    ...penaltyRowOf(record),
    appeals: record.appeals.map(appealOf),
    moderationHistory: record.moderationHistory.map(moderationEntryOf),
    auditTrail: audit.map(auditEntryOf),
    canLift: record.canLift,
  }
}

export function createAdminService(options: AdminServiceOptions) {
  const { prisma, liveState, appSecret, secureCookies } = options
  const now = options.now ?? (() => new Date())
  const limits = {
    loginIp: options.limits?.loginIp ?? ADMIN_LOGIN_IP_LIMIT,
    maxFailures: options.limits?.maxFailures ?? ADMIN_LOGIN_MAX_FAILURES,
    lockoutSeconds: options.limits?.lockoutSeconds ?? ADMIN_LOCKOUT_SECONDS,
    reauthLimit: options.limits?.reauthLimit ?? ADMIN_REAUTH_LIMIT,
    apiLimit: options.limits?.apiLimit ?? ADMIN_API_LIMIT,
    sessionSeconds: options.limits?.sessionSeconds ?? ADMIN_SESSION_SECONDS,
    reauthSeconds: options.limits?.reauthSeconds ?? ADMIN_REAUTH_SECONDS,
  }

  const updateListeners = new Set<(kind: AdminUpdateEvent['kind'], at: string) => void>()

  function onAdminUpdate(
    listener: (kind: AdminUpdateEvent['kind'], at: string) => void,
  ): () => void {
    updateListeners.add(listener)
    return () => updateListeners.delete(listener)
  }

  function notifyAdminUpdate(kind: AdminUpdateEvent['kind']): void {
    const at = iso(now())
    for (const listener of updateListeners) {
      try {
        listener(kind, at)
      } catch {
        // A broken realtime hint must never fail a committed admin action.
      }
    }
  }

  function serialize(spec: {
    name: string
    value: string
    maxAgeSeconds?: number
    path?: string
    sameSite?: 'Lax' | 'Strict'
  }): string {
    return serializeCookie(spec.name, spec.value, {
      httpOnly: true,
      sameSite: spec.sameSite ?? 'Strict',
      path: spec.path ?? '/',
      ...(typeof spec.maxAgeSeconds === 'number' ? { maxAgeSeconds: spec.maxAgeSeconds } : {}),
      secure: secureCookies,
    })
  }

  function clearAdminCookie(): {
    name: string
    value: string
    maxAgeSeconds: number
    path: string
    sameSite: 'Strict'
  } {
    return { name: ADMIN_COOKIE, value: '', maxAgeSeconds: 0, path: '/', sameSite: 'Strict' }
  }

  async function throttle(
    bucket: string,
    ref: string,
    limit: number,
    windowSeconds: number,
    message: string,
  ): Promise<void> {
    const key = liveKeys.rateLimit(bucket, ref)
    const count = await liveState.incr(key, windowSeconds)
    if (count > limit) {
      const ttl = await liveState.ttl(key)
      throw new ApiError(429, ERROR_CODES.RATE_LIMITED, message, {
        retryAfterSeconds: Math.max(1, ttl > 0 ? ttl : windowSeconds),
      })
    }
  }

  let dummyHash: Promise<string> | null = null
  const timingHash = (): Promise<string> => {
    dummyHash ??= hashSecret('getconnected-owner-timing-equalizer-not-a-credential')
    return dummyHash
  }

  // ------------------------------------------------------------ MFA checking

  async function verifyRecoveryCode(userId: string, code: string): Promise<boolean> {
    const normalized = normalizeRecoveryCode(code)
    if (normalized.length !== 12) {
      await verifySecret(await timingHash(), normalized)
      return false
    }
    const codes = await ownerAdminRepository.listUnusedOwnerRecoveryCodes(prisma, userId)
    if (codes.length === 0) {
      await verifySecret(await timingHash(), normalized)
      return false
    }
    const checks = await Promise.all(
      codes.map(async (candidate) => ({
        id: candidate.id,
        ok: await verifySecret(candidate.codeHash, normalized),
      })),
    )
    const matched = checks.find((check) => check.ok)
    if (!matched) return false
    return ownerAdminRepository.consumeOwnerRecoveryCode(prisma, {
      id: matched.id,
      userId,
      at: now(),
    })
  }

  /**
   * Verifies a TOTP code (replay-protected through `totpLastUsedStep`) or a
   * single-use owner recovery code for one owner account.
   */
  async function verifySecondFactor(userId: string, rawCode: string): Promise<boolean> {
    const code = rawCode.trim()
    if (isTotpCodeShape(code)) {
      const credential = await ownerAdminRepository.findOwnerCredential(prisma, userId)
      if (!credential) {
        await verifySecret(await timingHash(), code)
        return false
      }
      let secret: string
      try {
        secret = decryptTotpSecret(credential.secretCiphertext, appSecret)
      } catch {
        return false
      }
      const step = matchTotpStep(secret, code, now().getTime())
      if (step === null) return false
      return ownerAdminRepository.advanceOwnerTotpStep(prisma, userId, step)
    }
    return verifyRecoveryCode(userId, code)
  }

  async function consumeSecondFactorForAction(
    principal: AdminPrincipal,
    code: string,
  ): Promise<void> {
    const at = now()
    await throttle(
      'admin-reauth',
      principal.sessionId,
      limits.reauthLimit,
      ADMIN_WINDOW_SECONDS,
      ADMIN_RATE_LIMIT_MESSAGE,
    )
    const ok = await verifySecondFactor(principal.userId, code)
    if (!ok) {
      throw new ApiError(
        401,
        ERROR_CODES.UNAUTHORIZED,
        'Authenticator or recovery code is incorrect.',
      )
    }
    await ownerAdminRepository.markAdminSessionReauthenticated(prisma, principal.sessionId, at)
    await adminRepository.recordAuditLog(prisma, {
      actorUserId: principal.userId,
      action: 'admin.reauth',
      targetType: 'session',
      targetRef: principal.sessionId,
      reason: 'MFA confirmed',
    })
    notifyAdminUpdate('auth')
  }

  async function ensureFreshMfa(principal: AdminPrincipal, code?: string): Promise<void> {
    if (code !== undefined && code.trim().length > 0) {
      await consumeSecondFactorForAction(principal, code)
      return
    }
    const until = principal.reauthenticatedUntil
    if (until && until.getTime() > now().getTime()) return
    throw new ApiError(403, ERROR_CODES.REAUTH_REQUIRED, ADMIN_REAUTH_MESSAGE)
  }

  // ------------------------------------------------------------- sessions

  async function resolve(cookies: Record<string, string>): Promise<AdminPrincipal | null> {
    const token = cookies[ADMIN_COOKIE]
    if (!token) return null
    const row = await ownerAdminRepository.findAdminSessionByTokenHash(prisma, sha256Hex(token))
    if (!row) return null
    const current = now()
    if (
      row.revokedAt !== null ||
      row.expiresAt.getTime() <= current.getTime() ||
      row.user.role !== 'OWNER' ||
      row.user.status !== 'ACTIVE'
    ) {
      return null
    }
    const lastActivity = row.lastUsedAt ?? row.createdAt
    if (current.getTime() - lastActivity.getTime() >= ADMIN_TOUCH_INTERVAL_SECONDS * 1000) {
      await ownerAdminRepository.touchAdminSession(prisma, row.id, current)
    }
    const reauthUntil = row.reauthenticatedAt
      ? new Date(row.reauthenticatedAt.getTime() + limits.reauthSeconds * 1000)
      : null
    return {
      sessionId: row.id,
      userId: row.userId,
      owner: {
        handle: `${row.user.nickname}#${row.user.tag}`,
        nickname: row.user.nickname,
        tag: row.user.tag,
        avatarKey: row.user.avatarKey,
      },
      expiresAt: row.expiresAt,
      reauthenticatedUntil:
        reauthUntil && reauthUntil.getTime() > current.getTime() ? reauthUntil : null,
    }
  }

  async function resolveFromHeader(
    cookieHeader: string | undefined,
  ): Promise<AdminPrincipal | null> {
    return resolve(parseCookies(cookieHeader))
  }

  async function login(input: AdminLoginInput): Promise<AdminLoginResult> {
    const ipRef = hmacRef(appSecret, `admin-ip:${input.address}`)
    await throttle(
      'admin-login-ip',
      ipRef,
      limits.loginIp,
      ADMIN_WINDOW_SECONDS,
      ADMIN_RATE_LIMIT_MESSAGE,
    )
    const parsed = normalizeHandle(input.handle)
    const handleRef = hmacRef(
      appSecret,
      parsed
        ? `admin-handle:${parsed.lookup}#${parsed.tag}`
        : `admin-raw:${input.handle.trim().toLowerCase()}`,
    )
    const lockKey = liveKeys.rateLimit('admin-login-lock', handleRef)
    const failKey = liveKeys.rateLimit('admin-login-fail', handleRef)
    if ((await liveState.get(lockKey)) !== null) {
      throw new ApiError(429, ERROR_CODES.RATE_LIMITED, ADMIN_RATE_LIMIT_MESSAGE)
    }

    async function fail(): Promise<never> {
      const count = await liveState.incr(failKey, ADMIN_WINDOW_SECONDS)
      if (count >= limits.maxFailures) {
        await liveState.set(lockKey, '1', limits.lockoutSeconds)
        await liveState.del(failKey)
      }
      throw new ApiError(401, ERROR_CODES.UNAUTHORIZED, ADMIN_LOGIN_FAILURE)
    }

    if (!parsed) {
      await verifySecret(await timingHash(), input.password)
      await fail()
    }
    const valid = parsed as NonNullable<typeof parsed>
    const account = await authRepository.findLoginAccountByTag(prisma, valid.tag)
    const matchesHandle = account !== null && account.nicknameLookup === valid.lookup
    const candidateHash = matchesHandle && account ? account.passwordHash : await timingHash()
    const passwordOk = await verifySecret(candidateHash, input.password)
    let codeOk = false
    if (
      account &&
      matchesHandle &&
      passwordOk &&
      account.role === 'OWNER' &&
      account.status === 'ACTIVE'
    ) {
      codeOk = await verifySecondFactor(account.id, input.code)
    } else {
      await verifySecret(await timingHash(), input.code)
    }
    if (
      !account ||
      !matchesHandle ||
      !passwordOk ||
      account.role !== 'OWNER' ||
      account.status !== 'ACTIVE' ||
      !codeOk
    ) {
      await fail()
    }
    const ownerAccount = account as NonNullable<typeof account>

    await liveState.del(lockKey, failKey)

    const token = generateOpaqueToken()
    const expiresAt = new Date(now().getTime() + limits.sessionSeconds * 1000)
    const session = await ownerAdminRepository.createAdminSession(prisma, {
      userId: ownerAccount.id,
      tokenHash: sha256Hex(token),
      expiresAt,
      userAgentLabel: userAgentLabel(input.userAgent),
      ipHash: ipRef,
    })
    await adminRepository.recordAuditLog(prisma, {
      actorUserId: ownerAccount.id,
      action: 'admin.login',
      targetType: 'session',
      targetRef: session.id,
      reason: 'Password + MFA',
    })
    notifyAdminUpdate('auth')
    return {
      owner: {
        handle: `${ownerAccount.nickname}#${ownerAccount.tag}`,
        nickname: ownerAccount.nickname,
        tag: ownerAccount.tag,
        avatarKey: ownerAccount.avatarKey,
      },
      expiresAt: session.expiresAt,
      cookie: {
        name: ADMIN_COOKIE,
        value: token,
        maxAgeSeconds: limits.sessionSeconds,
        path: '/',
        sameSite: 'Strict',
      },
      sessionId: session.id,
    }
  }

  async function logout(cookies: Record<string, string>): Promise<void> {
    const token = cookies[ADMIN_COOKIE]
    if (!token) return
    const tokenHash = sha256Hex(token)
    const session = await ownerAdminRepository.findAdminSessionByTokenHash(prisma, tokenHash)
    const revoked = await ownerAdminRepository.revokeAdminSessionByTokenHash(
      prisma,
      tokenHash,
      'logout',
      now(),
    )
    if (revoked && session) {
      await adminRepository.recordAuditLog(prisma, {
        actorUserId: session.userId,
        action: 'admin.logout',
        targetType: 'session',
        targetRef: revoked.sessionId,
        reason: 'Owner signed out',
      })
    }
    notifyAdminUpdate('auth')
  }

  async function sessionInfo(principal: AdminPrincipal): Promise<AdminSessionResponse> {
    const remaining = await ownerAdminRepository.countUnusedOwnerRecoveryCodes(
      prisma,
      principal.userId,
    )
    return {
      owner: principal.owner,
      expiresAt: iso(principal.expiresAt),
      reauthenticatedUntil: isoOrNull(principal.reauthenticatedUntil),
      recoveryCodesRemaining: remaining,
    }
  }

  async function reauthenticate(
    principal: AdminPrincipal,
    code: string,
  ): Promise<{ reauthenticatedUntil: string }> {
    await consumeSecondFactorForAction(principal, code)
    const until = new Date(now().getTime() + limits.reauthSeconds * 1000)
    return { reauthenticatedUntil: iso(until) }
  }

  async function enforceApiLimit(principal: AdminPrincipal): Promise<void> {
    await throttle('admin-api', principal.sessionId, limits.apiLimit, 60, ADMIN_RATE_LIMIT_MESSAGE)
  }

  // ----------------------------------------------------------- user directory

  async function listUsers(query: {
    q?: string | undefined
    university?: string | undefined
    status?: AccountStatus | undefined
    cursor?: string | undefined
    limit?: number | undefined
  }): Promise<AdminUserList> {
    const page = await ownerAdminRepository.listAdminUsers(prisma, {
      ...(query.q !== undefined ? { q: query.q } : {}),
      ...(query.university !== undefined ? { university: query.university } : {}),
      ...(query.status !== undefined ? { status: query.status } : {}),
      ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
      limit: query.limit ?? 8,
    })
    return { items: page.items.map(userSummaryOf), nextCursor: page.nextCursor }
  }

  async function listUniversities(): Promise<
    Array<{ slug: string; shortName: string; name: string }>
  > {
    return ownerAdminRepository.listAdminUniversities(prisma)
  }

  async function getUserDetail(ref: string): Promise<AdminUserDetail | null> {
    let detail = await ownerAdminRepository.getAdminUserDetailByRef(prisma, ref, now())
    if (!detail) return null
    if (detail.user.role === 'member' && detail.user.status !== 'ACTIVE') {
      const restored = await ownerAdminRepository.expireTimedSanctionIfDue(
        prisma,
        detail.user.id,
        now(),
      )
      if (restored === 'ACTIVE') {
        detail = await ownerAdminRepository.getAdminUserDetailByRef(prisma, ref, now())
        if (!detail) return null
      }
    }
    const audit = await ownerAdminRepository.listAdminAuditTrail(prisma, {
      targetType: 'user',
      targetRef: ref,
      limit: 50,
    })
    const result: AdminUserDetail = {
      user: userSummaryOf(detail.user),
      personal: {
        dateOfBirth: { masked: '••••-••-••', revealed: false },
        gender: { masked: '••••', revealed: false },
      },
      bio: detail.bio,
      profileCreatedAt: isoOrNull(detail.profileCreatedAt),
      interests: detail.interests,
      hobbies: detail.hobbies,
      activePenalty: detail.activePenalty
        ? {
            publicRef: detail.activePenalty.publicRef,
            reason: detail.activePenalty.reason,
            ruleCode: detail.activePenalty.ruleCode,
            startsAt: iso(detail.activePenalty.startsAt),
            expiresAt: iso(detail.activePenalty.expiresAt),
            kind: detail.activePenalty.kind,
            permanent: detail.activePenalty.permanent,
            appealStatus: detail.activePenalty.appealStatus,
          }
        : null,
      moderationHistory: detail.moderationHistory.map(moderationEntryOf),
      reportsAgainstCount: detail.reportsAgainstCount,
      deletionRequest: detail.deletionRequest
        ? {
            status: detail.deletionRequest.status,
            requestedAt: iso(detail.deletionRequest.requestedAt),
          }
        : null,
      auditTrail: audit.map(auditEntryOf),
      deletion:
        detail.user.role === 'owner'
          ? { available: false, note: OWNER_DELETION_NOTE }
          : { available: true, note: DELETION_NOTE },
    }
    return result
  }

  async function revealPersonal(
    principal: AdminPrincipal,
    ref: string,
    body: { field: 'dateOfBirth' | 'gender'; reason: string; code?: string | undefined },
  ): Promise<AdminRevealResponse> {
    await ensureFreshMfa(principal, body.code)
    const personal = await ownerAdminRepository.getAdminUserPersonalByRef(prisma, ref)
    if (!personal) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Member not found')
    await adminRepository.recordAuditLog(prisma, {
      actorUserId: principal.userId,
      action: 'admin.user.reveal',
      targetType: 'user',
      targetRef: ref,
      reason: `${body.field}: ${body.reason}`.slice(0, 500),
    })
    return {
      field: body.field,
      value:
        body.field === 'dateOfBirth'
          ? personal.dateOfBirth
          : personal.gender === 'MALE'
            ? 'Male'
            : 'Female',
    }
  }

  async function userAction(
    principal: AdminPrincipal,
    ref: string,
    body: AdminUserActionRequest,
  ): Promise<AdminUserActionResponse> {
    const before = await getUserDetail(ref)
    if (!before) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Member not found')
    if (before.user.role === 'owner') {
      throw new ApiError(
        409,
        ERROR_CODES.OWNER_PROTECTED,
        'The owner account is protected from moderation and deletion.',
      )
    }

    if (body.action === 'DELETE') {
      // Confirmed permanent deletion (Phase 22, P22.01): MFA-confirmed, audited
      // (admin.user.delete, written inside the repository transaction), live
      // sockets evicted with reason 'deleted'. The repository refuses the owner
      // account again as a second line of defence.
      await ensureFreshMfa(principal, body.code)
      const deleted = await cleanupRepository.deleteMemberAccount(prisma, {
        publicRef: ref,
        actorUserId: principal.userId,
        reason: body.reason,
        now: now(),
      })
      options.auth?.notifyUserRevoked(deleted.targetUserId, 'deleted')
      notifyAdminUpdate('users')
      return { user: null, status: null, message: 'Account permanently deleted.' }
    }

    const highImpact =
      body.action === 'SUSPEND' ||
      body.action === 'BAN_TIMED' ||
      body.action === 'BAN_PERMANENT' ||
      body.action === 'LIFT_PENALTY' ||
      body.action === 'RESTORE'
    if (highImpact) await ensureFreshMfa(principal, body.code)

    const result = await ownerAdminRepository.applyOwnerUserAction(prisma, {
      targetPublicRef: ref,
      actorUserId: principal.userId,
      action: body.action,
      reason: body.reason,
      ...(body.durationSeconds !== undefined ? { durationSeconds: body.durationSeconds } : {}),
      ...(body.penaltyRef !== undefined ? { penaltyRef: body.penaltyRef } : {}),
      ...(body.note !== undefined ? { note: body.note } : {}),
      now: now(),
    })

    if (result.revokedMemberSessions || result.priorStatus !== result.status) {
      const reason = result.status === 'SUSPENDED' ? 'suspended' : 'banned'
      options.auth?.notifyUserRevoked(result.targetUserId, reason)
    }
    notifyAdminUpdate('users')
    if (
      body.action === 'SUSPEND' ||
      body.action === 'BAN_TIMED' ||
      body.action === 'BAN_PERMANENT' ||
      body.action === 'LIFT_PENALTY' ||
      body.action === 'RESTORE'
    ) {
      notifyAdminUpdate('penalties')
    }

    const after = await getUserDetail(ref)
    if (!after) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Member not found')
    return { user: after.user, status: after.user.status, message: result.message }
  }

  // ---------------------------------------------------------------- reports

  async function listReports(query: {
    tab?: AdminReportTab | undefined
    q?: string | undefined
    cursor?: string | undefined
    limit?: number | undefined
  }): Promise<AdminReportList> {
    const page = await ownerAdminRepository.listAdminReports(prisma, {
      ...(query.tab !== undefined ? { tab: query.tab } : {}),
      ...(query.q !== undefined ? { q: query.q } : {}),
      ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
      limit: query.limit ?? 8,
    })
    return { items: page.items.map(reportRowOf), nextCursor: page.nextCursor }
  }

  async function reportDetailOf(record: AdminReportDetailRecord): Promise<AdminReportDetail> {
    const audit = await ownerAdminRepository.listAdminAuditTrail(prisma, {
      targetType: 'report',
      targetRef: record.publicRef,
      limit: 50,
    })
    let targetSummary: AdminUserSummary | null = null
    let targetHistory: AdminModerationEntry[] = []
    if (record.targetUserId) {
      const target = await ownerAdminRepository.getAdminUserDetailByRef(
        prisma,
        record.targetProfile?.publicRef ?? '',
        now(),
      )
      if (target) targetSummary = userSummaryOf(target.user)
      const history = await ownerAdminRepository.listUserModerationHistory(
        prisma,
        record.targetUserId,
      )
      targetHistory = history.map(moderationEntryOf)
    }
    return {
      ...reportRowOf(record),
      ownerNotes: record.ownerNotes,
      evidence: record.evidence.map((item) => ({
        kind: item.kind,
        content: item.content,
        sourceRef: item.sourceRef,
        createdAt: iso(item.createdAt),
      })),
      targetSummary,
      targetHistory,
      auditTrail: audit.map(auditEntryOf),
    }
  }

  async function getReport(ref: string): Promise<AdminReportDetail | null> {
    const record = await ownerAdminRepository.getAdminReportDetail(prisma, ref)
    if (!record) return null
    return reportDetailOf(record)
  }

  async function transitionReport(
    principal: AdminPrincipal,
    ref: string,
    body: { status: 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED'; ownerNotes?: string | undefined },
  ): Promise<{ report: AdminReportDetail }> {
    await safetyRepository.transitionReport(prisma, {
      reportPublicRef: ref,
      reviewerUserId: principal.userId,
      status: body.status,
      ...(body.ownerNotes !== undefined ? { ownerNotes: body.ownerNotes } : {}),
    })
    await adminRepository.recordAuditLog(prisma, {
      actorUserId: principal.userId,
      action: 'admin.report.transition',
      targetType: 'report',
      targetRef: ref,
      reason: `Status set to ${body.status}`,
    })
    notifyAdminUpdate('reports')
    const report = await getReport(ref)
    if (!report) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Report not found')
    return { report }
  }

  // --------------------------------------------------------------- feedback

  async function listFeedback(query: {
    tab?: AdminFeedbackTab | undefined
    category?: FeedbackCategory | undefined
    rating?: number | undefined
    q?: string | undefined
    cursor?: string | undefined
    limit?: number | undefined
  }): Promise<AdminFeedbackList> {
    const page = await ownerAdminRepository.listAdminFeedback(prisma, {
      ...(query.tab !== undefined ? { tab: query.tab } : {}),
      ...(query.category !== undefined ? { category: query.category } : {}),
      ...(query.rating !== undefined ? { rating: query.rating } : {}),
      ...(query.q !== undefined ? { q: query.q } : {}),
      ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
      limit: query.limit ?? 10,
    })
    return { items: page.items.map(feedbackRowOf), nextCursor: page.nextCursor }
  }

  async function getFeedbackDetail(ref: string): Promise<AdminFeedbackDetail | null> {
    const record = await ownerAdminRepository.getAdminFeedbackDetail(prisma, ref)
    if (!record) return null
    const audit = await ownerAdminRepository.listAdminAuditTrail(prisma, {
      targetType: 'feedback',
      targetRef: ref,
      limit: 50,
    })
    return { ...feedbackRowOf(record), auditTrail: audit.map(auditEntryOf) }
  }

  async function transitionFeedback(
    principal: AdminPrincipal,
    ref: string,
    body: { status: 'REVIEWED' | 'ARCHIVED' },
  ): Promise<{ feedback: AdminFeedbackDetail }> {
    await safetyRepository.transitionFeedback(prisma, {
      feedbackPublicRef: ref,
      reviewerUserId: principal.userId,
      status: body.status,
    })
    await adminRepository.recordAuditLog(prisma, {
      actorUserId: principal.userId,
      action: 'admin.feedback.transition',
      targetType: 'feedback',
      targetRef: ref,
      reason: `Status set to ${body.status}`,
    })
    notifyAdminUpdate('feedback')
    const feedback = await getFeedbackDetail(ref)
    if (!feedback) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Feedback not found')
    return { feedback }
  }

  // ------------------------------------------------------ penalties & appeals

  async function listPenalties(query: {
    tab?: 'active' | 'appeals' | 'history' | undefined
    q?: string | undefined
    cursor?: string | undefined
    limit?: number | undefined
  }): Promise<AdminPenaltyList> {
    const page = await ownerAdminRepository.listAdminPenalties(prisma, {
      ...(query.tab !== undefined ? { tab: query.tab } : {}),
      ...(query.q !== undefined ? { q: query.q } : {}),
      ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
      limit: query.limit ?? 10,
      now: now(),
    })
    return {
      items: page.items.map(penaltyRowOf),
      nextCursor: page.nextCursor,
      appealsCount: page.appealsCount,
    }
  }

  async function getPenaltyDetail(ref: string): Promise<AdminPenaltyDetail | null> {
    const record = await ownerAdminRepository.getAdminPenaltyDetail(prisma, ref, now())
    if (!record) return null
    const audit = await ownerAdminRepository.listAdminAuditTrail(prisma, {
      targetType: 'penalty',
      targetRef: ref,
      limit: 50,
    })
    return penaltyDetailOf(record, audit)
  }

  async function liftPenalty(
    principal: AdminPrincipal,
    ref: string,
    body: { reason: string; code?: string | undefined },
  ): Promise<{ penalty: AdminPenaltyDetail; message: string }> {
    await ensureFreshMfa(principal, body.code)
    const result = await ownerAdminRepository.liftAdminPenalty(prisma, {
      penaltyPublicRef: ref,
      actorUserId: principal.userId,
      reason: body.reason,
      now: now(),
    })
    if (result.alreadyLifted) {
      throw new ApiError(409, ERROR_CODES.CONFLICT, 'That penalty has already been lifted.')
    }
    notifyAdminUpdate('penalties')
    if (result.restored) notifyAdminUpdate('users')
    const penalty = await getPenaltyDetail(ref)
    if (!penalty) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Penalty not found')
    return {
      penalty,
      message: result.restored ? 'Penalty lifted and account restored.' : 'Penalty lifted.',
    }
  }

  async function resolveAppeal(
    principal: AdminPrincipal,
    ref: string,
    body: { decision: 'GRANTED' | 'DENIED'; resolutionNote: string; code?: string | undefined },
  ): Promise<{
    appeal: ReturnType<typeof appealOf>
    penalty: AdminPenaltyRow | null
    message: string
  }> {
    await ensureFreshMfa(principal, body.code)
    const result = await ownerAdminRepository.resolveAdminAppeal(prisma, {
      appealPublicRef: ref,
      actorUserId: principal.userId,
      decision: body.decision,
      resolutionNote: body.resolutionNote,
      now: now(),
    })
    if (result.alreadyResolved) {
      throw new ApiError(409, ERROR_CODES.CONFLICT, 'That appeal has already been decided.')
    }
    notifyAdminUpdate('penalties')
    if (result.lifted) notifyAdminUpdate('users')
    const appeal = await ownerAdminRepository.getAdminAppealByRef(prisma, ref)
    if (!appeal) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Appeal not found')
    let penalty: AdminPenaltyRow | null = null
    if (result.penaltyPublicRef) {
      const detail = await getPenaltyDetail(result.penaltyPublicRef)
      if (detail) {
        const {
          appeals: _appeals,
          moderationHistory: _history,
          auditTrail: _audit,
          canLift: _canLift,
          ...row
        } = detail
        penalty = row
      }
    }
    const message =
      body.decision === 'DENIED'
        ? 'Appeal denied.'
        : result.lifted
          ? 'Appeal granted; the penalty was lifted.'
          : 'Appeal granted.'
    return { appeal: appealOf(appeal), penalty, message }
  }

  return {
    now,
    serialize,
    clearAdminCookie,
    onAdminUpdate,
    notifyAdminUpdate,
    resolve,
    resolveFromHeader,
    login,
    logout,
    sessionInfo,
    reauthenticate,
    ensureFreshMfa,
    enforceApiLimit,
    listUsers,
    listUniversities,
    getUserDetail,
    revealPersonal,
    userAction,
    listReports,
    getReport,
    transitionReport,
    listFeedback,
    getFeedbackDetail,
    transitionFeedback,
    listPenalties,
    getPenaltyDetail,
    liftPenalty,
    resolveAppeal,
  }
}

export type AdminService = ReturnType<typeof createAdminService>

export { generateRecoveryCodes, hashSecret }
export type { ReportStatus }
