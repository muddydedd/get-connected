import {
  AUTH_IP_LIMIT,
  AUTH_LOCKOUT_SECONDS,
  AUTH_MAX_FAILURES,
  AUTH_RATE_LIMIT_MESSAGE,
  AUTH_WINDOW_SECONDS,
  BROWSER_COOKIE,
  BROWSER_COOKIE_MAX_AGE_SECONDS,
  ApiError,
  ERROR_CODES,
  GENERIC_LOGIN_FAILURE,
  GENERIC_RESET_FAILURE,
  GUEST_COOKIE,
  GUEST_CREATE_IP_LIMIT,
  GUEST_SESSION_HARD_CAP_SECONDS,
  LIVE_TTL_SECONDS,
  RECOVERY_IP_LIMIT,
  RECOVERY_REISSUE_LIMIT,
  RESET_COOKIE,
  RESET_COOKIE_PATH,
  RESET_MAX_CODE_ATTEMPTS,
  RESET_SESSION_SECONDS,
  SESSION_COOKIE,
  SESSION_REMEMBER_SECONDS,
  SESSION_ROTATE_AFTER_SECONDS,
  SESSION_STANDARD_SECONDS,
  formatFullHandle,
  liveKeys,
  normalizeHandle,
  normalizeRecoveryAnswer,
  normalizeRecoveryCode,
  type GuestPublic,
  type SessionState,
  type SessionUser,
} from '@getconnected/contracts'
import {
  accountRepository,
  authRepository,
  ownerAdminRepository,
  classifyDatabaseError,
  generateRecoveryCodes,
  hashSecret,
  verifySecret,
  type PrismaClient,
} from '@getconnected/db'
import type { LiveState } from '../live-state.js'
import { serializeCookie } from './cookies.js'
import { generateOpaqueToken, hmacRef, sha256Hex, userAgentLabel } from './tokens.js'

/**
 * Authentication service (Phase 07: P07.01-P07.05).
 *
 * - Member sessions: opaque 256-bit tokens. PostgreSQL stores only the
 *   SHA-256 hash; the raw token lives in an HttpOnly SameSite cookie. Sessions
 *   rotate their token after a quiet period, expire at an explicit server
 *   timestamp and are revoked on logout, password reset or account disable.
 * - Recovery: the four profile details plus an unused recovery code from
 *   Phase 06. Five consecutive mismatches lock the submitted Account ID for a
 *   window; every failure returns the same generic error.
 * - Reset: a successful verification is exchanged for a short-lived, one-use
 *   reset session in live state (hashed token). The reset itself is a single
 *   transaction (consume code, change password, revoke sessions, invalidate
 *   remaining codes) followed by an epoch bump that kills every other reset
 *   session of the account.
 * - Guests: random guest id in live state with a sliding TTL capped by a hard
 *   limit and a browser-session cookie. No database row is ever written.
 */

export const RESET_EXPIRED_MESSAGE =
  'Your reset session has expired. Start again from Forgot password.'

export interface CookieSpec {
  readonly name: string
  readonly value: string
  readonly maxAgeSeconds?: number
  readonly path?: string
  readonly sameSite?: 'Lax' | 'Strict'
}

export type Principal =
  | { readonly kind: 'anonymous' }
  | {
      readonly kind: 'guest'
      readonly guestId: string
      readonly nickname: string
      readonly expiresAt: Date
    }
  | {
      readonly kind: 'member'
      readonly sessionId: string
      readonly userId: string
      readonly user: SessionUser
      readonly expiresAt: Date
    }

export interface AuthServiceOptions {
  prisma: PrismaClient
  liveState: LiveState
  now: () => Date
  appSecret: string
  /** Secure cookie attribute: true in production (HTTPS only). */
  secureCookies: boolean
  /** Session lifetime for Remember Me=false (seconds); overridable in tests. */
  standardSessionSeconds?: number
  /** Session lifetime for Remember Me=true (seconds); overridable in tests. */
  rememberSessionSeconds?: number
  /** Throttling overrides; production uses the contract defaults. */
  limits?: {
    loginIp?: number
    recoveryIp?: number
    guestCreateIp?: number
    resetIp?: number
    reissue?: number
    maxFailures?: number
    lockoutSeconds?: number
  }
}

export interface LoginResult {
  readonly ok: true
  readonly user: SessionUser
  readonly expiresAt: Date
  readonly cookie: CookieSpec
}

/**
 * Revocation notice for live connections (Phase 11). The auth service emits
 * one whenever it ends a session, resets a password (all sessions of the
 * account) or ends a guest identity; the socket layer disconnects matching
 * sockets immediately so a revoked or ended credential can never ride a
 * reconnect back into presence or later realtime features.
 */
export type AuthRevocationEvent =
  | {
      readonly kind: 'session'
      readonly sessionId: string
      readonly userId: string
      readonly reason: 'logout'
    }
  | {
      readonly kind: 'user'
      readonly userId: string
      readonly reason: 'password_reset' | 'suspended' | 'banned' | 'deleted'
    }
  | { readonly kind: 'guest'; readonly guestId: string; readonly reason: 'guest_ended' }

interface GuestRecord {
  readonly nickname: string
  readonly createdAt: number
  readonly lastSeenAt: number
  /**
   * Opaque HMAC browser reference captured when the guest identity was
   * created (Phase 13, P13.05). Used only to check browser-keyed moderation
   * eligibility for matchmaking; never derived from nickname or guest id.
   */
  readonly browserRef?: string
}

function parseGuestRecord(raw: string): GuestRecord | null {
  try {
    const value = JSON.parse(raw) as Partial<GuestRecord>
    if (
      typeof value.nickname !== 'string' ||
      typeof value.createdAt !== 'number' ||
      typeof value.lastSeenAt !== 'number'
    ) {
      return null
    }
    return {
      nickname: value.nickname,
      createdAt: value.createdAt,
      lastSeenAt: value.lastSeenAt,
      ...(typeof value.browserRef === 'string' ? { browserRef: value.browserRef } : {}),
    }
  } catch {
    return null
  }
}

/** Shape of the random browser token accepted from the `gc_browser` cookie. */
const BROWSER_TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/

function sessionUserOf(account: {
  publicRef: string
  nickname: string
  tag: string
  role: string
  avatarKey: string
}): SessionUser {
  return {
    publicRef: account.publicRef,
    nickname: account.nickname,
    tag: account.tag,
    handle: formatFullHandle(account.nickname, account.tag),
    avatarKey: account.avatarKey,
    role: account.role === 'OWNER' ? 'owner' : 'member',
  }
}

export function createAuthService(options: AuthServiceOptions) {
  const { prisma, liveState, now, appSecret, secureCookies } = options
  const standardSeconds = options.standardSessionSeconds ?? SESSION_STANDARD_SECONDS
  const rememberSeconds = options.rememberSessionSeconds ?? SESSION_REMEMBER_SECONDS
  const limits = {
    loginIp: options.limits?.loginIp ?? AUTH_IP_LIMIT,
    recoveryIp: options.limits?.recoveryIp ?? RECOVERY_IP_LIMIT,
    guestCreateIp: options.limits?.guestCreateIp ?? GUEST_CREATE_IP_LIMIT,
    resetIp: options.limits?.resetIp ?? RECOVERY_IP_LIMIT,
    reissue: options.limits?.reissue ?? RECOVERY_REISSUE_LIMIT,
    maxFailures: options.limits?.maxFailures ?? AUTH_MAX_FAILURES,
    lockoutSeconds: options.limits?.lockoutSeconds ?? AUTH_LOCKOUT_SECONDS,
  }

  // Live revocation listeners (Phase 11). Listeners are synchronous and must
  // never throw back into the auth flow; they only schedule socket work.
  const revocationListeners = new Set<(event: AuthRevocationEvent) => void>()

  function onRevoked(listener: (event: AuthRevocationEvent) => void): () => void {
    revocationListeners.add(listener)
    return () => revocationListeners.delete(listener)
  }

  function notifyRevoked(event: AuthRevocationEvent): void {
    for (const listener of revocationListeners) {
      try {
        listener(event)
      } catch {
        // A broken listener must never fail logout/reset/end-session.
      }
    }
  }

  /**
   * Lets owner moderation or confirmed account deletion end live sockets after
   * the DB sessions were revoked (or the account row removed).
   */
  function notifyUserRevoked(userId: string, reason: 'suspended' | 'banned' | 'deleted'): void {
    notifyRevoked({ kind: 'user', userId, reason })
  }

  // Argon2id hash of a throwaway value used to equalise timing when an account
  // does not exist (unknown handle, answer, code or password).
  let dummyHash: Promise<string> | null = null
  const timingHash = (): Promise<string> => {
    dummyHash ??= hashSecret('getconnected-timing-equalizer-not-a-credential')
    return dummyHash
  }

  function serialize(spec: CookieSpec): string {
    return serializeCookie(spec.name, spec.value, {
      httpOnly: true,
      sameSite: spec.sameSite ?? 'Lax',
      path: spec.path ?? '/',
      ...(typeof spec.maxAgeSeconds === 'number' ? { maxAgeSeconds: spec.maxAgeSeconds } : {}),
      secure: secureCookies,
    })
  }

  /** Cookie spec that clears a cookie (same Path/SameSite as when it was set). */
  function clearCookie(name: string, path = '/', sameSite: 'Lax' | 'Strict' = 'Lax'): CookieSpec {
    return { name, value: '', maxAgeSeconds: 0, path, sameSite }
  }

  async function throttle(
    bucket: string,
    principalRef: string,
    limit: number,
    windowSeconds: number,
  ): Promise<void> {
    const key = liveKeys.rateLimit(bucket, principalRef)
    const count = await liveState.incr(key, windowSeconds)
    if (count > limit) {
      const ttl = await liveState.ttl(key)
      throw new ApiError(429, ERROR_CODES.RATE_LIMITED, AUTH_RATE_LIMIT_MESSAGE, {
        retryAfterSeconds: Math.max(1, ttl),
      })
    }
  }

  function sessionState(principal: Principal): SessionState {
    if (principal.kind === 'member') return { role: 'member', user: principal.user }
    if (principal.kind === 'guest') {
      return {
        role: 'guest',
        guest: { nickname: principal.nickname, expiresAt: principal.expiresAt.toISOString() },
      }
    }
    return { role: 'anonymous' }
  }

  // ------------------------------------------------------------------ resolve

  async function resolve(
    cookies: Record<string, string>,
    options: { rotate?: boolean } = {},
  ): Promise<{ principal: Principal; cookies: CookieSpec[] }> {
    const out: CookieSpec[] = []
    const mayRotate = options.rotate !== false
    const sessionToken = cookies[SESSION_COOKIE]
    if (sessionToken) {
      const session = await authRepository.findSessionByTokenHash(prisma, sha256Hex(sessionToken))
      const current = now()
      if (
        session &&
        session.revokedAt === null &&
        session.expiresAt.getTime() > current.getTime() &&
        session.user.status === 'ACTIVE'
      ) {
        const user = sessionUserOf(session.user)
        const lastActivity = session.lastUsedAt ?? session.createdAt
        // Sockets revalidate with rotate:false - they cannot deliver a rotated
        // Set-Cookie, so rotating there would invalidate the browser's cookie.
        if (
          mayRotate &&
          current.getTime() - lastActivity.getTime() >= SESSION_ROTATE_AFTER_SECONDS * 1000
        ) {
          const nextToken = generateOpaqueToken()
          try {
            await accountRepository.rotateSession(
              prisma,
              session.id,
              session.tokenHash,
              sha256Hex(nextToken),
              session.expiresAt,
            )
            // Remember Me sessions get a persistent cookie (explicit Max-Age);
            // standard sessions stay browser-session cookies.
            const persistent =
              session.expiresAt.getTime() - session.createdAt.getTime() >
              (standardSeconds + 60) * 1000
            const remaining = Math.max(
              1,
              Math.floor((session.expiresAt.getTime() - current.getTime()) / 1000),
            )
            out.push({
              name: SESSION_COOKIE,
              value: nextToken,
              ...(persistent ? { maxAgeSeconds: remaining } : {}),
            })
          } catch (error) {
            // A concurrent request rotated the token first: keep this request
            // authenticated and leave the cookie alone (the winner set it).
            if (classifyDatabaseError(error)?.kind !== 'CONFLICT') throw error
          }
        }
        return {
          principal: {
            kind: 'member',
            sessionId: session.id,
            userId: session.userId,
            user,
            expiresAt: session.expiresAt,
          },
          cookies: out,
        }
      }
      // Unknown, expired or revoked token: clear the stale cookie.
      out.push(clearCookie(SESSION_COOKIE))
    }

    const guestId = cookies[GUEST_COOKIE]
    if (guestId) {
      const key = liveKeys.guestSession(guestId)
      const raw = await liveState.get(key)
      const record = raw ? parseGuestRecord(raw) : null
      const current = now()
      if (record) {
        // Sliding window (2h after the last activity) bounded by a hard cap
        // measured from creation. Both are explicit server-clock deadlines.
        const windowEnd = record.lastSeenAt + LIVE_TTL_SECONDS.guestSession * 1000
        const hardEnd = record.createdAt + GUEST_SESSION_HARD_CAP_SECONDS * 1000
        const effectiveEnd = Math.min(windowEnd, hardEnd)
        const remaining = Math.floor((effectiveEnd - current.getTime()) / 1000)
        if (remaining > 0) {
          let deadline = effectiveEnd
          // Renew at most once a minute of activity. The renewed deadline is
          // min(new sliding window, hard cap) and the TTL always matches it.
          if (current.getTime() - record.lastSeenAt >= 60_000) {
            const lastSeenAt = current.getTime()
            deadline = Math.min(lastSeenAt + LIVE_TTL_SECONDS.guestSession * 1000, hardEnd)
            await liveState.set(
              key,
              JSON.stringify({ ...record, lastSeenAt }),
              Math.max(1, Math.floor((deadline - current.getTime()) / 1000)),
            )
          }
          return {
            principal: {
              kind: 'guest',
              guestId,
              nickname: record.nickname,
              expiresAt: new Date(deadline),
            },
            cookies: out,
          }
        }
      }
      await liveState.del(key)
      out.push(clearCookie(GUEST_COOKIE))
    }

    return { principal: { kind: 'anonymous' }, cookies: out }
  }

  // -------------------------------------------------------------------- login

  async function login(input: {
    handle: string
    password: string
    rememberMe: boolean
    address: string
    userAgent?: string | undefined
  }): Promise<LoginResult> {
    const ipRef = hmacRef(appSecret, `ip:${input.address}`)
    await throttle('login-ip', ipRef, limits.loginIp, AUTH_WINDOW_SECONDS)

    const parsed = normalizeHandle(input.handle)
    const handleRef = hmacRef(
      appSecret,
      parsed ? `handle:${parsed.lookup}#${parsed.tag}` : `raw:${input.handle.trim().toLowerCase()}`,
    )
    const lockKey = liveKeys.rateLimit('login-lock', handleRef)
    const failKey = liveKeys.rateLimit('login-fail', handleRef)
    if ((await liveState.get(lockKey)) !== null) {
      throw new ApiError(429, ERROR_CODES.RATE_LIMITED, AUTH_RATE_LIMIT_MESSAGE)
    }

    async function fail(): Promise<never> {
      const count = await liveState.incr(failKey, AUTH_WINDOW_SECONDS)
      if (count >= limits.maxFailures) {
        // Lock the Account ID for a fixed window, then start a fresh count.
        await liveState.set(lockKey, '1', limits.lockoutSeconds)
        await liveState.del(failKey)
      }
      throw new ApiError(401, ERROR_CODES.UNAUTHORIZED, GENERIC_LOGIN_FAILURE)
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
    // A timed owner sanction expires on the server clock: restore the member
    // before deciding whether the password sign-in may proceed.
    let activeStatus = account?.status ?? null
    if (
      account &&
      matchesHandle &&
      passwordOk &&
      account.role !== 'OWNER' &&
      account.status !== 'ACTIVE'
    ) {
      activeStatus = await ownerAdminRepository.expireTimedSanctionIfDue(prisma, account.id, now())
    }
    // Phase 20: the owner account never signs in through the ordinary member
    // login; owner authentication lives only on /admin/login with MFA.
    if (
      !account ||
      !matchesHandle ||
      !passwordOk ||
      activeStatus !== 'ACTIVE' ||
      account.role === 'OWNER'
    ) {
      await fail()
    }
    const signedIn = account as NonNullable<typeof account>

    await liveState.del(
      lockKey,
      failKey,
      liveKeys.rateLimit('recovery-fail', handleRef),
      liveKeys.rateLimit('recovery-lock', handleRef),
    )

    const token = generateOpaqueToken()
    const lifetimeSeconds = input.rememberMe ? rememberSeconds : standardSeconds
    const expiresAt = new Date(now().getTime() + lifetimeSeconds * 1000)
    await accountRepository.createSession(prisma, {
      userId: signedIn.id,
      tokenHash: sha256Hex(token),
      expiresAt,
      userAgentLabel: userAgentLabel(input.userAgent),
      ipHash: ipRef,
    })
    return {
      ok: true,
      user: sessionUserOf(signedIn),
      expiresAt,
      cookie: {
        name: SESSION_COOKIE,
        value: token,
        ...(input.rememberMe ? { maxAgeSeconds: lifetimeSeconds } : {}),
      },
    }
  }

  async function logout(
    sessionToken: string | undefined,
  ): Promise<{ revokedUserId: string | null }> {
    let revokedUserId: string | null = null
    if (sessionToken) {
      const session = await authRepository.findSessionByTokenHash(prisma, sha256Hex(sessionToken))
      if (session && session.revokedAt === null) {
        revokedUserId = session.userId
        await authRepository.revokeSessionById(prisma, session.id, 'logout', now())
        notifyRevoked({
          kind: 'session',
          sessionId: session.id,
          userId: session.userId,
          reason: 'logout',
        })
      }
    }
    return { revokedUserId }
  }

  // -------------------------------------------------------------------- guest

  // ------------------------------------------------- anonymous browser reference

  /**
   * Resolves or issues the random anonymous browser token used for guest
   * moderation enforcement (Phase 13, P13.05). The reference stored in live
   * state is `hmacRef(appSecret, "browser:<token>")`: a stable per-browser
   * pseudonym that is never tied to nickname, guest id or member session.
   * Returns the browser ref and, when newly issued, the cookie to set.
   */
  function browser(cookies: Record<string, string>): {
    browserRef: string
    cookie: CookieSpec | null
  } {
    const existing = cookies[BROWSER_COOKIE]
    if (existing && BROWSER_TOKEN_PATTERN.test(existing)) {
      return { browserRef: hmacRef(appSecret, `browser:${existing}`), cookie: null }
    }
    const token = generateOpaqueToken(24)
    return {
      browserRef: hmacRef(appSecret, `browser:${token}`),
      cookie: {
        name: BROWSER_COOKIE,
        value: token,
        maxAgeSeconds: BROWSER_COOKIE_MAX_AGE_SECONDS,
      },
    }
  }

  /** Browser reference captured by a guest identity, or null when unknown. */
  async function guestBrowserRef(guestId: string): Promise<string | null> {
    const raw = await liveState.get(liveKeys.guestSession(guestId))
    const record = raw ? parseGuestRecord(raw) : null
    return record?.browserRef ?? null
  }

  async function createGuest(input: {
    nickname: string
    address: string
    browserRef?: string
  }): Promise<{ guest: GuestPublic; cookie: CookieSpec }> {
    const ipRef = hmacRef(appSecret, `ip:${input.address}`)
    await throttle('guest-create-ip', ipRef, limits.guestCreateIp, AUTH_WINDOW_SECONDS)
    const guestId = generateOpaqueToken(24)
    const createdAt = now().getTime()
    const record: GuestRecord = {
      nickname: input.nickname,
      createdAt,
      lastSeenAt: createdAt,
      ...(input.browserRef ? { browserRef: input.browserRef } : {}),
    }
    await liveState.set(
      liveKeys.guestSession(guestId),
      JSON.stringify(record),
      LIVE_TTL_SECONDS.guestSession,
    )
    return {
      guest: {
        nickname: input.nickname,
        expiresAt: new Date(createdAt + LIVE_TTL_SECONDS.guestSession * 1000).toISOString(),
      },
      // No Max-Age: the browser-session cookie disappears when the browser closes.
      cookie: { name: GUEST_COOKIE, value: guestId },
    }
  }

  /**
   * End a guest session: delete ONLY the guest session key. Temporary
   * enforcement records (penalty deadline, lifelines, guest block) live under
   * separate browser-keyed keys and are deliberately left untouched.
   */
  async function endGuest(guestId: string | undefined): Promise<void> {
    if (!guestId) return
    const existed = (await liveState.get(liveKeys.guestSession(guestId))) !== null
    await liveState.del(liveKeys.guestSession(guestId))
    if (existed) notifyRevoked({ kind: 'guest', guestId, reason: 'guest_ended' })
  }

  // ----------------------------------------------------------------- recovery

  async function verifyRecovery(input: {
    handle: string
    dateOfBirth: string
    universitySlug: string
    recoveryAnswer: string
    address: string
  }): Promise<{ ok: true; expiresAt: Date; cookie: CookieSpec } | { ok: false }> {
    const ipRef = hmacRef(appSecret, `ip:${input.address}`)
    await throttle('recovery-ip', ipRef, limits.recoveryIp, AUTH_WINDOW_SECONDS)

    const parsed = normalizeHandle(input.handle)
    const handleRef = hmacRef(
      appSecret,
      parsed ? `handle:${parsed.lookup}#${parsed.tag}` : `raw:${input.handle.trim().toLowerCase()}`,
    )
    const lockKey = liveKeys.rateLimit('recovery-lock', handleRef)
    const failKey = liveKeys.rateLimit('recovery-fail', handleRef)
    // Locked, unknown and mismatched all answer the same generic failure.
    if ((await liveState.get(lockKey)) !== null) return { ok: false }

    async function fail(): Promise<{ ok: false }> {
      const count = await liveState.incr(failKey, AUTH_WINDOW_SECONDS)
      if (count >= limits.maxFailures) {
        await liveState.set(lockKey, '1', limits.lockoutSeconds)
        await liveState.del(failKey)
      }
      return { ok: false }
    }

    const found = parsed ? await authRepository.findRecoveryAccountByTag(prisma, parsed.tag) : null
    const account = found && parsed && found.nicknameLookup === parsed.lookup ? found : null
    // Always run one Argon2id verification so missing accounts cost the same.
    const answerOk = await verifySecret(
      account?.foodAnswerHash ?? (await timingHash()),
      normalizeRecoveryAnswer(input.recoveryAnswer),
    )
    const dobOk = account !== null && account.dateOfBirth === input.dateOfBirth
    const universityOk =
      account !== null &&
      account.universitySlug !== null &&
      account.universitySlug === input.universitySlug
    const active = account !== null && account.status === 'ACTIVE' && account.role !== 'OWNER'
    // Owner recovery is refused here on purpose: only the out-of-band CLI can
    // rotate or recover owner MFA; ordinary member reset never touches owners.
    if (!account || !answerOk || !dobOk || !universityOk || !active) return fail()

    await liveState.del(lockKey, failKey)

    const token = generateOpaqueToken()
    const tokenHash = sha256Hex(token)
    const epoch = (await liveState.get(liveKeys.resetEpoch(account.id))) ?? '0'
    const expiresAt = new Date(now().getTime() + RESET_SESSION_SECONDS * 1000)
    await liveState.set(
      liveKeys.resetSession(tokenHash),
      JSON.stringify({
        userId: account.id,
        epoch,
        createdAt: now().toISOString(),
        expiresAt: expiresAt.toISOString(),
      }),
      RESET_SESSION_SECONDS,
    )
    return {
      ok: true,
      expiresAt,
      cookie: {
        name: RESET_COOKIE,
        value: token,
        path: RESET_COOKIE_PATH,
        maxAgeSeconds: RESET_SESSION_SECONDS,
        sameSite: 'Strict',
      },
    }
  }

  async function resetPassword(input: {
    resetToken: string | undefined
    /** Already normalised to 12 symbols by resetPasswordRequestSchema. */
    code: string
    password: string
    address: string
  }): Promise<{ userId: string; revokedSessions: number }> {
    const ipRef = hmacRef(appSecret, `ip:${input.address}`)
    await throttle('reset-ip', ipRef, limits.resetIp, AUTH_WINDOW_SECONDS)

    const expired = () => new ApiError(401, ERROR_CODES.UNAUTHORIZED, RESET_EXPIRED_MESSAGE)
    const failed = () => new ApiError(401, ERROR_CODES.UNAUTHORIZED, GENERIC_RESET_FAILURE)
    if (!input.resetToken) throw expired()

    const tokenHash = sha256Hex(input.resetToken)
    const key = liveKeys.resetSession(tokenHash)
    const raw = await liveState.get(key)
    if (!raw) throw expired()
    let record: { userId?: unknown; epoch?: unknown; expiresAt?: unknown }
    try {
      record = JSON.parse(raw) as { userId?: unknown; epoch?: unknown; expiresAt?: unknown }
    } catch {
      await liveState.del(key)
      throw expired()
    }
    if (typeof record.userId !== 'string' || typeof record.epoch !== 'string') {
      await liveState.del(key)
      throw expired()
    }
    // Explicit expiry on the server clock, independent of live-state TTL.
    const recordExpiry = typeof record.expiresAt === 'string' ? Date.parse(record.expiresAt) : NaN
    if (!Number.isFinite(recordExpiry) || now().getTime() >= recordExpiry) {
      await liveState.del(key)
      throw expired()
    }
    const userId = record.userId
    const epochNow = (await liveState.get(liveKeys.resetEpoch(userId))) ?? '0'
    if (epochNow !== record.epoch) {
      await liveState.del(key)
      throw expired()
    }

    const failKey = liveKeys.rateLimit('reset-code-fail', tokenHash)
    const attempts = Number.parseInt((await liveState.get(failKey)) ?? '0', 10)
    if (Number.isFinite(attempts) && attempts >= RESET_MAX_CODE_ATTEMPTS) {
      await liveState.del(key)
      throw failed()
    }

    const member = await authRepository.getMemberPasswordHash(prisma, userId)
    if (!member || member.status !== 'ACTIVE' || member.role === 'OWNER') {
      await liveState.del(key)
      throw failed()
    }

    const codes = await authRepository.listUnusedRecoveryCodes(prisma, userId)
    let matchedId: string | null = null
    if (codes.length === 0) {
      await verifySecret(await timingHash(), input.code)
    } else {
      const checks = await Promise.all(
        codes.map(async (candidate) => ({
          id: candidate.id,
          ok: await verifySecret(candidate.codeHash, input.code),
        })),
      )
      matchedId = checks.find((check) => check.ok)?.id ?? null
    }

    if (!matchedId) {
      const count = await liveState.incr(failKey, RESET_SESSION_SECONDS)
      if (count >= RESET_MAX_CODE_ATTEMPTS) await liveState.del(key)
      throw failed()
    }

    const passwordHash = await hashSecret(input.password)
    try {
      const result = await authRepository.resetPasswordWithCode(prisma, {
        userId,
        recoveryCodeId: matchedId,
        passwordHash,
        now: now(),
      })
      await liveState.del(key, failKey)
      await liveState.incr(liveKeys.resetEpoch(userId), LIVE_TTL_SECONDS.resetEpoch)
      notifyRevoked({ kind: 'user', userId, reason: 'password_reset' })
      return { userId, revokedSessions: result.revokedSessions }
    } catch (error) {
      if (classifyDatabaseError(error)?.kind === 'CONFLICT') throw failed()
      throw error
    }
  }

  async function regenerateRecoveryCodes(input: {
    userId: string
    password: string
  }): Promise<{ recoveryCodes: string[] }> {
    await throttle('reissue', input.userId, limits.reissue, AUTH_WINDOW_SECONDS)
    const member = await authRepository.getMemberPasswordHash(prisma, input.userId)
    const passwordOk = await verifySecret(
      member?.passwordHash ?? (await timingHash()),
      input.password,
    )
    if (!member || !passwordOk || member.status !== 'ACTIVE' || member.role === 'OWNER') {
      throw new ApiError(401, ERROR_CODES.UNAUTHORIZED, 'Password is incorrect.')
    }
    const codes = generateRecoveryCodes()
    const hashes = await Promise.all(codes.map((code) => hashSecret(normalizeRecoveryCode(code))))
    await authRepository.replaceRecoveryCodes(prisma, input.userId, hashes)
    return { recoveryCodes: codes }
  }

  return {
    secureCookies,
    standardSeconds,
    rememberSeconds,
    serialize,
    clearCookie,
    sessionState,
    onRevoked,
    notifyUserRevoked,
    resolve,
    browser,
    guestBrowserRef,
    login,
    logout,
    createGuest,
    endGuest,
    verifyRecovery,
    resetPassword,
    regenerateRecoveryCodes,
    throttle,
  }
}

export type AuthService = ReturnType<typeof createAuthService>
