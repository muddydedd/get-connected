import type { Prisma, PrismaClient } from '../generated/prisma/client.js'
import { DbError, rethrowDatabaseError } from '../errors.js'
import type { Db } from './accounts.js'

/**
 * Moderation repository (Phase 13, P13.03-P13.05).
 *
 * Durable moderation state for members:
 *  - `penalties`      active 600-second sanctions (automated) and owner sanctions;
 *  - `moderation_events` one minimal event per confirmed violation
 *                     (LIFELINE_DEDUCTED) and per penalty (PENALTY_APPLIED),
 *                     deduplicated by `dedupe_key` = `m:<userId>:<messageId>`;
 *  - `appeals`        the caller's review request linked to the active penalty.
 *
 * A "lifeline cycle" starts when the previous penalty ended (expiry or owner
 * lift) and starts at 4 again. Inside a cycle every LIFELINE_DEDUCTED event
 * costs one lifeline; when none are left the next confirmed violation creates
 * the penalty. Nothing here stores message text: events carry only the rule
 * code, rule version, category, lifeline counts and safe channel metadata.
 *
 * Concurrency: every confirmed-violation transaction takes
 * `pg_advisory_xact_lock(hashtextextended('moderation:<userId>', 0))` so two
 * tabs sending at the same moment are serialised, and the unique dedupe key
 * is the durable backstop.
 */

export const AUTOMATED_PENALTY_REASON = 'Repeated chat rule violations'

export interface ActivePenaltyRow {
  readonly id: string
  readonly publicRef: string
  readonly expiresAt: Date
  readonly startsAt: Date
  readonly ruleCode: string | null
}

export interface ModerationSnapshotRow {
  /** Unlifted, started, unexpired penalty at `now`, if any. */
  readonly penalty: ActivePenaltyRow | null
  /** LIFELINE_DEDUCTED events inside the current cycle. */
  readonly violations: number
  /** When the previous cycle ended (penalty expiry or lift); null before any penalty. */
  readonly cycleStartedAt: Date | null
}

export interface PenaltyRefRow {
  readonly publicRef: string
  readonly expiresAt: Date
  readonly ruleCode: string | null
}

export type ViolationOutcome =
  | {
      readonly outcome: 'warning'
      readonly lifelinesBefore: number
      readonly lifelinesAfter: number
      readonly finalWarning: boolean
    }
  | {
      readonly outcome: 'penalty'
      readonly lifelinesBefore: 0
      readonly lifelinesAfter: 0
      readonly penalty: PenaltyRefRow
    }
  | {
      readonly outcome: 'duplicate'
      readonly decision: 'warning' | 'penalty'
      readonly lifelinesAfter: number
      readonly penalty: PenaltyRefRow | null
    }
  | { readonly outcome: 'penalty_active'; readonly penalty: PenaltyRefRow }

export interface ConfirmViolationInput {
  readonly userId: string
  readonly messageId: string
  readonly ruleCode: string
  readonly ruleVersion: string
  /** Safe context only: never message text. */
  readonly metadata?: Record<string, string | number | boolean | null>
  readonly maxLifelines: number
  readonly penaltySeconds: number
  readonly now: Date
}

function cycleStartOf(latest: { liftedAt: Date | null; expiresAt: Date } | null): Date | null {
  if (!latest) return null
  return latest.liftedAt ?? latest.expiresAt
}

const activePenaltySelect = {
  id: true,
  publicRef: true,
  expiresAt: true,
  startsAt: true,
  ruleCode: true,
} as const

const latestPenaltySelect = { liftedAt: true, expiresAt: true } as const

/** Current lifeline/penalty state of one member at `now`. */
export async function getModerationSnapshot(
  prisma: Db | PrismaClient,
  userId: string,
  now: Date,
): Promise<ModerationSnapshotRow> {
  const [active, latest] = await Promise.all([
    prisma.penalty.findFirst({
      where: { userId, liftedAt: null, startsAt: { lte: now }, expiresAt: { gt: now } },
      orderBy: { expiresAt: 'desc' },
      select: activePenaltySelect,
    }),
    prisma.penalty.findFirst({
      where: { userId },
      orderBy: [{ expiresAt: 'desc' }, { createdAt: 'desc' }],
      select: latestPenaltySelect,
    }),
  ])
  const cycleStartedAt = cycleStartOf(latest)
  const violations = await prisma.moderationEvent.count({
    where: {
      targetUserId: userId,
      action: 'LIFELINE_DEDUCTED',
      ...(cycleStartedAt ? { createdAt: { gt: cycleStartedAt } } : {}),
    },
  })
  return { penalty: active ?? null, violations, cycleStartedAt }
}

function metadataValue(
  input: ConfirmViolationInput['metadata'],
): Prisma.InputJsonValue | undefined {
  if (!input) return undefined
  const entries = Object.entries(input).filter(([, value]) => value !== undefined)
  return entries.length > 0 ? (Object.fromEntries(entries) as Prisma.InputJsonObject) : undefined
}

function duplicateOutcome(existing: {
  action:
    | 'WARNING'
    | 'LIFELINE_DEDUCTED'
    | 'PENALTY_APPLIED'
    | 'PENALTY_LIFTED'
    | 'SUSPENDED'
    | 'BANNED'
    | 'UNBANNED'
    | 'RESTORED'
    | 'NOTE'
  lifelinesAfter: number | null
  penalty: { publicRef: string; expiresAt: Date; ruleCode: string | null } | null
}): ViolationOutcome {
  if (existing.action === 'PENALTY_APPLIED') {
    return {
      outcome: 'duplicate',
      decision: 'penalty',
      lifelinesAfter: 0,
      penalty: existing.penalty
        ? {
            publicRef: existing.penalty.publicRef,
            expiresAt: existing.penalty.expiresAt,
            ruleCode: existing.penalty.ruleCode,
          }
        : null,
    }
  }
  return {
    outcome: 'duplicate',
    decision: 'warning',
    lifelinesAfter: existing.lifelinesAfter ?? 0,
    penalty: null,
  }
}

/**
 * Records one confirmed violation for a member atomically. Deduplicated by
 * (userId, messageId): a retry returns the first decision unchanged.
 */
export async function confirmViolation(
  prisma: PrismaClient,
  input: ConfirmViolationInput,
): Promise<ViolationOutcome> {
  const dedupeKey = `m:${input.userId}:${input.messageId}`
  const lockKey = `moderation:${input.userId}`
  const metadata = metadataValue(input.metadata)
  try {
    return await prisma.$transaction(async (tx) => {
      // `$executeRaw`: the lock function returns `void`, which `$queryRaw`
      // cannot deserialize - it only needs to run, not return rows.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`

      const existing = await tx.moderationEvent.findUnique({
        where: { dedupeKey },
        select: {
          action: true,
          lifelinesAfter: true,
          penalty: { select: { publicRef: true, expiresAt: true, ruleCode: true } },
        },
      })
      if (existing) return duplicateOutcome(existing)

      const active = await tx.penalty.findFirst({
        where: {
          userId: input.userId,
          liftedAt: null,
          startsAt: { lte: input.now },
          expiresAt: { gt: input.now },
        },
        orderBy: { expiresAt: 'desc' },
        select: { publicRef: true, expiresAt: true, ruleCode: true },
      })
      if (active) return { outcome: 'penalty_active', penalty: active }

      const latest = await tx.penalty.findFirst({
        where: { userId: input.userId },
        orderBy: [{ expiresAt: 'desc' }, { createdAt: 'desc' }],
        select: latestPenaltySelect,
      })
      const cycleStartedAt = cycleStartOf(latest)
      const violations = await tx.moderationEvent.count({
        where: {
          targetUserId: input.userId,
          action: 'LIFELINE_DEDUCTED',
          ...(cycleStartedAt ? { createdAt: { gt: cycleStartedAt } } : {}),
        },
      })
      const lifelinesBefore = Math.max(0, input.maxLifelines - violations)

      if (lifelinesBefore > 0) {
        const lifelinesAfter = lifelinesBefore - 1
        await tx.moderationEvent.create({
          data: {
            targetUserId: input.userId,
            source: 'AUTOMATED',
            action: 'LIFELINE_DEDUCTED',
            ruleCode: input.ruleCode,
            ruleVersion: input.ruleVersion,
            category: input.ruleCode,
            lifelinesBefore,
            lifelinesAfter,
            dedupeKey,
            ...(metadata ? { metadata } : {}),
            createdAt: input.now,
          },
        })
        return {
          outcome: 'warning',
          lifelinesBefore,
          lifelinesAfter,
          finalWarning: lifelinesAfter === 0,
        }
      }

      const expiresAt = new Date(input.now.getTime() + input.penaltySeconds * 1000)
      const penalty = await tx.penalty.create({
        data: {
          userId: input.userId,
          source: 'AUTOMATED',
          reason: AUTOMATED_PENALTY_REASON,
          ruleCode: input.ruleCode,
          startsAt: input.now,
          expiresAt,
          createdAt: input.now,
        },
        select: { id: true, publicRef: true, expiresAt: true },
      })
      await tx.moderationEvent.create({
        data: {
          targetUserId: input.userId,
          source: 'AUTOMATED',
          action: 'PENALTY_APPLIED',
          ruleCode: input.ruleCode,
          ruleVersion: input.ruleVersion,
          category: input.ruleCode,
          lifelinesBefore: 0,
          lifelinesAfter: 0,
          penaltyId: penalty.id,
          dedupeKey,
          ...(metadata ? { metadata } : {}),
          createdAt: input.now,
        },
      })
      return {
        outcome: 'penalty',
        lifelinesBefore: 0,
        lifelinesAfter: 0,
        penalty: {
          publicRef: penalty.publicRef,
          expiresAt: penalty.expiresAt,
          ruleCode: input.ruleCode,
        },
      }
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export interface AppealRefRow {
  readonly publicRef: string
  readonly status: 'OPEN' | 'UNDER_REVIEW' | 'GRANTED' | 'DENIED'
  readonly createdAt: Date
}

/**
 * Records an appeal for a member (`userId`) or an opaque guest browser
 * reference (`guestRef`). Linked to the currently active penalty when there
 * is one, so the owner review screen can see what the appeal is about.
 */
export async function createAppeal(
  prisma: PrismaClient,
  input: {
    userId?: string | null
    guestRef?: string | null
    message: string
    now: Date
  },
): Promise<AppealRefRow> {
  const message = input.message.trim()
  if (message.length < 1 || message.length > 2000) {
    throw new DbError('CHECK_VIOLATION', 'Appeal message must be 1-2000 characters')
  }
  if (!input.userId && !input.guestRef) {
    throw new DbError('CHECK_VIOLATION', 'An appeal needs a member or a guest reference')
  }
  if (input.guestRef && !/^[A-Za-z0-9_-]{16,64}$/.test(input.guestRef)) {
    throw new DbError('CHECK_VIOLATION', 'guestRef must be an opaque guest reference')
  }
  const principal = input.userId ? { userId: input.userId } : { guestRef: input.guestRef }
  try {
    const active = await prisma.penalty.findFirst({
      where: {
        ...principal,
        liftedAt: null,
        startsAt: { lte: input.now },
        expiresAt: { gt: input.now },
      },
      orderBy: { expiresAt: 'desc' },
      select: { id: true },
    })
    const row = await prisma.appeal.create({
      data: {
        penaltyId: active?.id ?? null,
        userId: input.userId ?? null,
        guestRef: input.guestRef ?? null,
        message,
        status: 'OPEN',
        createdAt: input.now,
      },
      select: { publicRef: true, status: true, createdAt: true },
    })
    return row
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** Open appeals of one member, newest first (owner review in Phase 20). */
export async function listMemberAppeals(
  prisma: Db | PrismaClient,
  userId: string,
): Promise<AppealRefRow[]> {
  return prisma.appeal.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: { publicRef: true, status: true, createdAt: true },
  })
}
