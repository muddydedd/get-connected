import { randomUUID } from 'node:crypto'
import {
  CHAT_SPAM_MAX_MESSAGES,
  CHAT_SPAM_WINDOW_SECONDS,
  LIFELINES_MAX,
  LIVE_TTL_SECONDS,
  MODERATION_CATEGORIES,
  MODERATION_RULE_LABELS,
  MODERATION_RULES_VERSION,
  PENALTY_SECONDS,
  liveKeys,
  moderationDedupePrefix,
  moderationStateSchema,
  type ModerationAnalyticsMetric,
  type ModerationCategory,
  type ModerationState,
  type ModerationSurface,
  type ModerationWarning,
} from '@getconnected/contracts'
import { moderationRepository, type PenaltyRefRow, type PrismaClient } from '@getconnected/db'
import type { LiveState } from '../live-state.js'
import type { Logger } from '../logger.js'
import { classifyMessage } from './classifier.js'

/**
 * Moderation service (Phase 13, P13.01-P13.05).
 *
 * `moderateAndAuthorize` is the ONE server-side gate every chat surface goes
 * through (stranger room chat in Phase 13/14, private messages in Phase 16):
 *
 *   1. Dedupe by principal + client message id (a retry replays the first
 *      decision and never deducts a second lifeline or delivers twice).
 *   2. Spam burst check (separate from abuse: throttled, never a violation).
 *   3. Active penalty check (nothing is classified or delivered while penalized).
 *   4. Versioned classifier (English, Banglish, Bangla) on a detection copy.
 *   5. Allowed -> the ORIGINAL text is returned for delivery, untouched.
 *   6. Confirmed violation -> lifeline deducted (members: one advisory-locked
 *      PostgreSQL transaction; guests: live-state critical section under a
 *      per-principal lock). 3, 2, 1, 0 remaining; the fifth violation creates
 *      the penalty (default 600 seconds), evicts the principal and restores
 *      four lifelines after the deadline.
 *
 * Failure behaviour (P13.05): any storage/classifier error fails CLOSED. The
 * caller receives `unavailable`, nothing is delivered and no lifeline is
 * deducted. Rejected text is never stored, logged or returned to peers.
 */

export type ModerationPrincipal =
  | { readonly kind: 'member'; readonly userId: string }
  | { readonly kind: 'browser'; readonly browserRef: string | null }

/** Server-only principal reference: `m:<userId>` or `b:<browserRef>`. */
export function moderationRefOf(principal: ModerationPrincipal): string {
  if (principal.kind === 'member') return `m:${principal.userId}`
  return `b:${principal.browserRef ?? 'none'}`
}

export interface PenaltyInfo {
  readonly penaltyRef: string
  readonly expiresAt: Date
  readonly ruleCode: ModerationCategory
  readonly ruleLabel: string
}

export interface ModerationStateRecord {
  readonly status: 'clear' | 'warned' | 'penalized'
  readonly lifelinesRemaining: number
  readonly finalWarning: boolean
  readonly penalty: PenaltyInfo | null
  /** Evaluation instant (server clock). */
  readonly at: Date
}

export type ModerateOutcome =
  | {
      readonly kind: 'allowed'
      readonly text: string
      readonly sentAt: string
      readonly replayed: boolean
      readonly state: ModerationStateRecord
    }
  | {
      readonly kind: 'blocked'
      readonly ruleCode: ModerationCategory
      readonly ruleLabel: string
      readonly category: ModerationCategory
      readonly lifelinesRemaining: number
      readonly finalWarning: boolean
      readonly replayed: boolean
      readonly at: Date
      readonly state: ModerationStateRecord
    }
  | {
      readonly kind: 'penalty_applied'
      readonly ruleCode: ModerationCategory
      readonly ruleLabel: string
      readonly category: ModerationCategory
      readonly penalty: PenaltyInfo
      readonly replayed: boolean
      readonly at: Date
      readonly state: ModerationStateRecord
    }
  | {
      readonly kind: 'penalty_active'
      readonly penalty: PenaltyInfo
      readonly state: ModerationStateRecord
    }
  | { readonly kind: 'spam_throttled'; readonly retryAfterSeconds: number }
  | { readonly kind: 'unavailable' }

export interface ModerateInput {
  readonly principal: ModerationPrincipal
  readonly messageId: string
  readonly text: string
  readonly surface: ModerationSurface
  /** Room id or conversation ref (safe metadata, never message text). */
  readonly channelRef?: string
}

export interface ModerationServiceOptions {
  liveState: LiveState
  prisma: PrismaClient
  logger: Logger
  now: () => Date
  /** Penalty length in seconds (default 600; tests may lower via env). */
  penaltySeconds?: number
  maxLifelines?: number
  /** Anonymous aggregate counters (Phase 21 reporting); never includes text. */
  onAnalytics?: (metric: ModerationAnalyticsMetric) => void
}

// ---------------------------------------------------------------------------
// Stored live-state records (JSON, validated on read)
// ---------------------------------------------------------------------------

type DedupeRecord =
  | { readonly k: 'allowed'; readonly sentAt: string }
  | {
      readonly k: 'blocked'
      readonly ruleCode: ModerationCategory
      readonly lifelinesRemaining: number
      readonly finalWarning: boolean
      readonly at: string
    }
  | {
      readonly k: 'penalty'
      readonly ruleCode: ModerationCategory
      readonly penaltyRef: string
      readonly expiresAt: string
      readonly at: string
    }

interface GuestPenaltyRecord {
  readonly expiresAt: number
  readonly ruleCode: ModerationCategory
  readonly penaltyRef: string
}

interface GuestEnforcementRecord {
  readonly violations: number
}

function asCategory(value: unknown): ModerationCategory {
  return typeof value === 'string' && (MODERATION_CATEGORIES as readonly string[]).includes(value)
    ? (value as ModerationCategory)
    : 'abusive_language'
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

function parseDedupe(raw: string | null): DedupeRecord | null {
  const value = parseJson(raw) as Partial<DedupeRecord> | null
  if (!value || typeof value !== 'object') return null
  if (value.k === 'allowed' && typeof value.sentAt === 'string') {
    return { k: 'allowed', sentAt: value.sentAt }
  }
  if (
    value.k === 'blocked' &&
    typeof value.ruleCode === 'string' &&
    typeof value.lifelinesRemaining === 'number' &&
    typeof value.finalWarning === 'boolean' &&
    typeof value.at === 'string'
  ) {
    return {
      k: 'blocked',
      ruleCode: asCategory(value.ruleCode),
      lifelinesRemaining: value.lifelinesRemaining,
      finalWarning: value.finalWarning,
      at: value.at,
    }
  }
  if (
    value.k === 'penalty' &&
    typeof value.ruleCode === 'string' &&
    typeof value.penaltyRef === 'string' &&
    typeof value.expiresAt === 'string' &&
    typeof value.at === 'string'
  ) {
    return {
      k: 'penalty',
      ruleCode: asCategory(value.ruleCode),
      penaltyRef: value.penaltyRef,
      expiresAt: value.expiresAt,
      at: value.at,
    }
  }
  return null
}

function parseGuestPenalty(raw: string | null): GuestPenaltyRecord | null {
  const value = parseJson(raw) as Partial<GuestPenaltyRecord> | null
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.expiresAt !== 'number' ||
    !Number.isFinite(value.expiresAt) ||
    typeof value.penaltyRef !== 'string'
  ) {
    return null
  }
  return {
    expiresAt: value.expiresAt,
    ruleCode: asCategory(value.ruleCode),
    penaltyRef: value.penaltyRef,
  }
}

function parseEnforcement(raw: string | null): GuestEnforcementRecord | null {
  const value = parseJson(raw) as Partial<GuestEnforcementRecord> | null
  if (!value || typeof value !== 'object' || typeof value.violations !== 'number') return null
  const violations = Math.floor(value.violations)
  if (!Number.isFinite(violations) || violations < 0) return null
  return { violations }
}

function errorSummary(error: unknown): { name: string; message: string } {
  if (error instanceof Error) return { name: error.name, message: error.message }
  return { name: 'unknown', message: 'unknown' }
}

// ---------------------------------------------------------------------------
// Payload builders shared with the socket layer
// ---------------------------------------------------------------------------

export function remainingPenaltySeconds(
  expiresAt: Date,
  nowMs: number,
  penaltySeconds: number,
): number {
  const raw = Math.ceil((expiresAt.getTime() - nowMs) / 1000)
  return Math.max(0, Math.min(penaltySeconds, raw))
}

/** Builds the strict `moderation:state` payload from an evaluated record. */
export function toModerationStatePayload(
  record: ModerationStateRecord,
  penaltySeconds: number,
): ModerationState {
  const nowMs = record.at.getTime()
  return moderationStateSchema.parse({
    status: record.status,
    lifelinesRemaining: record.lifelinesRemaining,
    finalWarning: record.finalWarning,
    penalty: record.penalty
      ? {
          expiresAt: record.penalty.expiresAt.toISOString(),
          remainingSeconds: remainingPenaltySeconds(
            record.penalty.expiresAt,
            nowMs,
            penaltySeconds,
          ),
          penaltySeconds,
          ruleCode: record.penalty.ruleCode,
          ruleLabel: record.penalty.ruleLabel,
          penaltyRef: record.penalty.penaltyRef,
        }
      : null,
    serverTime: record.at.toISOString(),
    ruleVersion: MODERATION_RULES_VERSION,
  })
}

/** Builds the private `moderation:warning` payload for a blocked message. */
export function toWarningPayload(input: {
  messageId: string
  ruleCode: ModerationCategory
  lifelinesRemaining: number
  finalWarning: boolean
  penaltySeconds: number
  at: Date
}): ModerationWarning {
  const ruleLabel = MODERATION_RULE_LABELS[input.ruleCode]
  return {
    messageId: input.messageId,
    ruleCode: input.ruleCode,
    ruleLabel,
    category: input.ruleCode,
    lifelinesRemaining: input.lifelinesRemaining,
    finalWarning: input.finalWarning,
    penaltySeconds: input.penaltySeconds,
    at: input.at.toISOString(),
  }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export function createModerationService(options: ModerationServiceOptions) {
  const { liveState, prisma, logger } = options
  const now = options.now
  const penaltySeconds = options.penaltySeconds ?? PENALTY_SECONDS
  const maxLifelines = options.maxLifelines ?? LIFELINES_MAX
  const analytics = (metric: ModerationAnalyticsMetric) => {
    try {
      options.onAnalytics?.(metric)
    } catch {
      // analytics is best-effort and must never affect moderation
    }
  }

  function penaltyInfoOf(input: {
    penaltyRef: string
    expiresAt: Date
    ruleCode: unknown
  }): PenaltyInfo {
    const ruleCode = asCategory(input.ruleCode)
    return {
      penaltyRef: input.penaltyRef,
      expiresAt: input.expiresAt,
      ruleCode,
      ruleLabel: MODERATION_RULE_LABELS[ruleCode],
    }
  }

  // ------------------------------------------------------------- read state

  async function readGuestState(browserRef: string, at: Date): Promise<ModerationStateRecord> {
    const nowMs = at.getTime()
    const penaltyKey = liveKeys.guestPenalty(browserRef)
    const penaltyRaw = await liveState.get(penaltyKey)
    const penalty = parseGuestPenalty(penaltyRaw)
    if (penalty && penalty.expiresAt > nowMs) {
      return {
        status: 'penalized',
        lifelinesRemaining: 0,
        finalWarning: true,
        penalty: penaltyInfoOf({
          penaltyRef: penalty.penaltyRef,
          expiresAt: new Date(penalty.expiresAt),
          ruleCode: penalty.ruleCode,
        }),
        at,
      }
    }
    if (penaltyRaw !== null) await liveState.del(penaltyKey)
    const enforcement = parseEnforcement(await liveState.get(liveKeys.guestEnforcement(browserRef)))
    const violations = Math.min(maxLifelines, Math.max(0, enforcement?.violations ?? 0))
    const lifelinesRemaining = maxLifelines - violations
    return {
      status: violations > 0 ? 'warned' : 'clear',
      lifelinesRemaining,
      finalWarning: lifelinesRemaining === 0,
      penalty: null,
      at,
    }
  }

  async function readMemberState(userId: string, at: Date): Promise<ModerationStateRecord> {
    const snapshot = await moderationRepository.getModerationSnapshot(prisma, userId, at)
    if (snapshot.penalty) {
      return {
        status: 'penalized',
        lifelinesRemaining: 0,
        finalWarning: true,
        penalty: penaltyInfoOf({
          penaltyRef: snapshot.penalty.publicRef,
          expiresAt: snapshot.penalty.expiresAt,
          ruleCode: snapshot.penalty.ruleCode,
        }),
        at,
      }
    }
    const violations = Math.min(maxLifelines, Math.max(0, snapshot.violations))
    const lifelinesRemaining = maxLifelines - violations
    return {
      status: violations > 0 ? 'warned' : 'clear',
      lifelinesRemaining,
      finalWarning: lifelinesRemaining === 0,
      penalty: null,
      at,
    }
  }

  async function readState(
    principal: ModerationPrincipal,
    at: Date,
  ): Promise<ModerationStateRecord> {
    if (principal.kind === 'member') return readMemberState(principal.userId, at)
    if (!principal.browserRef) {
      // No browser reference means no enforcement record can exist: the
      // caller is clear. (Chat sends never take this path: the socket layer
      // always supplies a browser ref.)
      return {
        status: 'clear',
        lifelinesRemaining: maxLifelines,
        finalWarning: false,
        penalty: null,
        at,
      }
    }
    return readGuestState(principal.browserRef, at)
  }

  /** Current moderation state; `null` when moderation storage is unavailable. */
  async function getState(
    principal: ModerationPrincipal,
    at: Date = now(),
  ): Promise<ModerationStateRecord | null> {
    try {
      return await readState(principal, at)
    } catch (error) {
      logger.warn('moderation state unavailable', { error: errorSummary(error) })
      return null
    }
  }

  /** True while the principal is inside an active penalty. Fails closed. */
  async function isPenalized(principal: ModerationPrincipal): Promise<boolean> {
    const state = await getState(principal)
    if (!state) return true
    return state.penalty !== null
  }

  // ------------------------------------------------------------- moderation

  function penaltyFromOutcome(
    penalty: PenaltyRefRow,
    fallbackRule: ModerationCategory,
  ): PenaltyInfo {
    return penaltyInfoOf({
      penaltyRef: penalty.publicRef,
      expiresAt: penalty.expiresAt,
      ruleCode: penalty.ruleCode ?? fallbackRule,
    })
  }

  function penalizedState(penalty: PenaltyInfo, at: Date): ModerationStateRecord {
    return {
      status: 'penalized',
      lifelinesRemaining: 0,
      finalWarning: true,
      penalty,
      at,
    }
  }

  async function replay(
    principal: ModerationPrincipal,
    stored: DedupeRecord,
    at: Date,
  ): Promise<ModerateOutcome> {
    const nowMs = at.getTime()
    if (stored.k === 'allowed') {
      const state = await readState(principal, at)
      return {
        kind: 'allowed',
        text: '',
        sentAt: stored.sentAt,
        replayed: true,
        state,
      }
    }
    if (stored.k === 'blocked') {
      const state = await readState(principal, at)
      return {
        kind: 'blocked',
        ruleCode: stored.ruleCode,
        ruleLabel: MODERATION_RULE_LABELS[stored.ruleCode],
        category: stored.ruleCode,
        lifelinesRemaining: stored.lifelinesRemaining,
        finalWarning: stored.finalWarning,
        replayed: true,
        at: new Date(stored.at),
        state,
      }
    }
    const expiresAtMs = Date.parse(stored.expiresAt)
    if (Number.isFinite(expiresAtMs) && expiresAtMs > nowMs) {
      const penalty = penaltyInfoOf({
        penaltyRef: stored.penaltyRef,
        expiresAt: new Date(expiresAtMs),
        ruleCode: stored.ruleCode,
      })
      return {
        kind: 'penalty_applied',
        ruleCode: stored.ruleCode,
        ruleLabel: MODERATION_RULE_LABELS[stored.ruleCode],
        category: stored.ruleCode,
        penalty,
        replayed: true,
        at: new Date(stored.at),
        state: penalizedState(penalty, at),
      }
    }
    // The original decision was a penalty that has since ended: the message
    // stays blocked, and the state reflects the fresh cycle.
    const state = await readState(principal, at)
    return {
      kind: 'blocked',
      ruleCode: stored.ruleCode,
      ruleLabel: MODERATION_RULE_LABELS[stored.ruleCode],
      category: stored.ruleCode,
      lifelinesRemaining: state.lifelinesRemaining,
      finalWarning: state.finalWarning,
      replayed: true,
      at: new Date(stored.at),
      state,
    }
  }

  async function commitGuestViolation(
    browserRef: string,
    ref: string,
    ruleCode: ModerationCategory,
    dedupeKey: string,
    at: Date,
  ): Promise<ModerateOutcome> {
    const nowMs = at.getTime()
    const enforcementKey = liveKeys.guestEnforcement(browserRef)
    const enforcement = parseEnforcement(await liveState.get(enforcementKey))
    const violations = Math.max(0, enforcement?.violations ?? 0)
    const lifelinesBefore = Math.max(0, maxLifelines - violations)

    if (lifelinesBefore > 0) {
      const lifelinesAfter = lifelinesBefore - 1
      const finalWarning = lifelinesAfter === 0
      await liveState.set(
        enforcementKey,
        JSON.stringify({ violations: violations + 1 }),
        LIVE_TTL_SECONDS.guestEnforcement,
      )
      const record: DedupeRecord = {
        k: 'blocked',
        ruleCode,
        lifelinesRemaining: lifelinesAfter,
        finalWarning,
        at: at.toISOString(),
      }
      await liveState.set(dedupeKey, JSON.stringify(record), LIVE_TTL_SECONDS.moderationDedupe)
      analytics('moderation_messages_blocked')
      const state: ModerationStateRecord = {
        status: 'warned',
        lifelinesRemaining: lifelinesAfter,
        finalWarning,
        penalty: null,
        at,
      }
      return {
        kind: 'blocked',
        ruleCode,
        ruleLabel: MODERATION_RULE_LABELS[ruleCode],
        category: ruleCode,
        lifelinesRemaining: lifelinesAfter,
        finalWarning,
        replayed: false,
        at,
        state,
      }
    }

    // Fifth confirmed violation: apply the penalty and start a fresh cycle.
    const expiresAt = new Date(nowMs + penaltySeconds * 1000)
    const penaltyRef = `gp_${randomUUID()}`
    const storedPenalty: GuestPenaltyRecord = {
      expiresAt: expiresAt.getTime(),
      ruleCode,
      penaltyRef,
    }
    await liveState.set(
      liveKeys.guestPenalty(browserRef),
      JSON.stringify(storedPenalty),
      Math.max(1, penaltySeconds),
    )
    // Clear the old cycle: lifelines reset now, and stale message ids from
    // the finished cycle must not replay as "penalized" later.
    await liveState.del(enforcementKey)
    try {
      const prefix = moderationDedupePrefix(ref)
      const stale = await liveState.scan(prefix)
      if (stale.length > 0) await liveState.del(...stale)
    } catch {
      // dedupe cleanup is best-effort; records expire on their own
    }
    const record: DedupeRecord = {
      k: 'penalty',
      ruleCode,
      penaltyRef,
      expiresAt: expiresAt.toISOString(),
      at: at.toISOString(),
    }
    await liveState.set(dedupeKey, JSON.stringify(record), LIVE_TTL_SECONDS.moderationDedupe)
    analytics('moderation_messages_blocked')
    analytics('moderation_penalties_applied')
    const penalty = penaltyInfoOf({ penaltyRef, expiresAt, ruleCode })
    return {
      kind: 'penalty_applied',
      ruleCode,
      ruleLabel: MODERATION_RULE_LABELS[ruleCode],
      category: ruleCode,
      penalty,
      replayed: false,
      at,
      state: penalizedState(penalty, at),
    }
  }

  async function commitMemberViolation(
    userId: string,
    ruleCode: ModerationCategory,
    messageId: string,
    dedupeKey: string,
    at: Date,
    channelRef: string | undefined,
  ): Promise<ModerateOutcome> {
    const outcome = await moderationRepository.confirmViolation(prisma, {
      userId,
      messageId,
      ruleCode,
      ruleVersion: MODERATION_RULES_VERSION,
      ...(channelRef ? { metadata: { channelRef } } : {}),
      maxLifelines,
      penaltySeconds,
      now: at,
    })
    const ruleLabel = MODERATION_RULE_LABELS[ruleCode]

    if (outcome.outcome === 'duplicate') {
      if (outcome.decision === 'penalty' && outcome.penalty) {
        const penalty = penaltyFromOutcome(outcome.penalty, ruleCode)
        if (penalty.expiresAt.getTime() > at.getTime()) {
          return {
            kind: 'penalty_applied',
            ruleCode,
            ruleLabel,
            category: ruleCode,
            penalty,
            replayed: true,
            at,
            state: penalizedState(penalty, at),
          }
        }
        const state = await readMemberState(userId, at)
        return {
          kind: 'blocked',
          ruleCode,
          ruleLabel,
          category: ruleCode,
          lifelinesRemaining: state.lifelinesRemaining,
          finalWarning: state.finalWarning,
          replayed: true,
          at,
          state,
        }
      }
      const lifelinesRemaining = Math.max(0, outcome.lifelinesAfter)
      const finalWarning = lifelinesRemaining === 0
      const state: ModerationStateRecord = {
        status: lifelinesRemaining === maxLifelines ? 'clear' : 'warned',
        lifelinesRemaining,
        finalWarning,
        penalty: null,
        at,
      }
      return {
        kind: 'blocked',
        ruleCode,
        ruleLabel,
        category: ruleCode,
        lifelinesRemaining,
        finalWarning,
        replayed: true,
        at,
        state,
      }
    }

    if (outcome.outcome === 'penalty_active') {
      const penalty = penaltyFromOutcome(outcome.penalty, ruleCode)
      return { kind: 'penalty_active', penalty, state: penalizedState(penalty, at) }
    }

    if (outcome.outcome === 'warning') {
      const finalWarning = outcome.finalWarning
      const record: DedupeRecord = {
        k: 'blocked',
        ruleCode,
        lifelinesRemaining: outcome.lifelinesAfter,
        finalWarning,
        at: at.toISOString(),
      }
      await liveState
        .set(dedupeKey, JSON.stringify(record), LIVE_TTL_SECONDS.moderationDedupe)
        .catch(() => undefined)
      analytics('moderation_messages_blocked')
      const state: ModerationStateRecord = {
        status: 'warned',
        lifelinesRemaining: outcome.lifelinesAfter,
        finalWarning,
        penalty: null,
        at,
      }
      return {
        kind: 'blocked',
        ruleCode,
        ruleLabel,
        category: ruleCode,
        lifelinesRemaining: outcome.lifelinesAfter,
        finalWarning,
        replayed: false,
        at,
        state,
      }
    }

    const penalty = penaltyFromOutcome(outcome.penalty, ruleCode)
    const record: DedupeRecord = {
      k: 'penalty',
      ruleCode,
      penaltyRef: penalty.penaltyRef,
      expiresAt: penalty.expiresAt.toISOString(),
      at: at.toISOString(),
    }
    await liveState
      .set(dedupeKey, JSON.stringify(record), LIVE_TTL_SECONDS.moderationDedupe)
      .catch(() => undefined)
    analytics('moderation_messages_blocked')
    analytics('moderation_penalties_applied')
    return {
      kind: 'penalty_applied',
      ruleCode,
      ruleLabel,
      category: ruleCode,
      penalty,
      replayed: false,
      at,
      state: penalizedState(penalty, at),
    }
  }

  /**
   * The single moderation gate. See the module comment for the pipeline.
   * Never throws: storage failures return `{ kind: 'unavailable' }`.
   */
  async function moderateAndAuthorize(input: ModerateInput): Promise<ModerateOutcome> {
    if (input.principal.kind === 'browser' && !input.principal.browserRef) {
      // Guests without any browser reference cannot be enforced: fail closed.
      return { kind: 'unavailable' }
    }
    const principal = input.principal
    const ref = moderationRefOf(principal)
    const at = now()
    try {
      return await liveState.withLock(
        liveKeys.moderationLock(ref),
        LIVE_TTL_SECONDS.moderationLock,
        async (): Promise<ModerateOutcome> => {
          const dedupeKey = liveKeys.moderationDedupe(ref, input.messageId)
          const stored = parseDedupe(await liveState.get(dedupeKey))
          if (stored) {
            const outcome = await replay(principal, stored, at)
            if (outcome.kind === 'allowed') return { ...outcome, text: input.text }
            return outcome
          }

          // A penalized principal is refused before any burst accounting or
          // classification, so retries during a penalty neither consume the
          // spam budget nor reach the classifier.
          const state = await readState(principal, at)
          if (state.penalty) {
            return { kind: 'penalty_active', penalty: state.penalty, state }
          }

          // Spam burst throttling: separate from confirmed abuse.
          const spamKey = liveKeys.rateLimit('chat-spam', ref)
          const count = await liveState.incr(spamKey, CHAT_SPAM_WINDOW_SECONDS)
          if (count > CHAT_SPAM_MAX_MESSAGES) {
            const ttl = await liveState.ttl(spamKey)
            return {
              kind: 'spam_throttled',
              retryAfterSeconds: Math.max(1, ttl > 0 ? ttl : CHAT_SPAM_WINDOW_SECONDS),
            }
          }

          const result = classifyMessage(input.text)
          if (!result.violation || !result.ruleCode) {
            const sentAt = at.toISOString()
            await liveState.set(
              dedupeKey,
              JSON.stringify({ k: 'allowed', sentAt } satisfies DedupeRecord),
              LIVE_TTL_SECONDS.moderationDedupe,
            )
            return { kind: 'allowed', text: input.text, sentAt, replayed: false, state }
          }

          if (principal.kind === 'member') {
            return commitMemberViolation(
              principal.userId,
              result.ruleCode,
              input.messageId,
              dedupeKey,
              at,
              input.channelRef,
            )
          }
          return commitGuestViolation(
            principal.browserRef as string,
            ref,
            result.ruleCode,
            dedupeKey,
            at,
          )
        },
      )
    } catch (error) {
      // Fail closed. The error summary contains no message text.
      logger.warn('moderation unavailable; message not delivered', { error: errorSummary(error) })
      return { kind: 'unavailable' }
    }
  }

  // --------------------------------------------------------------- appeals

  async function submitAppeal(input: {
    principal: ModerationPrincipal
    message: string
  }): Promise<{ publicRef: string; status: string; createdAt: Date }> {
    const at = now()
    if (input.principal.kind === 'member') {
      const row = await moderationRepository.createAppeal(prisma, {
        userId: input.principal.userId,
        message: input.message,
        now: at,
      })
      analytics('moderation_appeals_created')
      return row
    }
    if (!input.principal.browserRef) {
      throw new Error('Guest appeal requires a browser reference')
    }
    const row = await moderationRepository.createAppeal(prisma, {
      guestRef: input.principal.browserRef,
      message: input.message,
      now: at,
    })
    analytics('moderation_appeals_created')
    return row
  }

  return {
    penaltySeconds,
    maxLifelines,
    moderationRefOf,
    getState,
    isPenalized,
    moderateAndAuthorize,
    submitAppeal,
  }
}

export type ModerationService = ReturnType<typeof createModerationService>
