import {
  MATCH_WAIT_OUTCOMES,
  METRICS_RETENTION_DAYS,
  METRIC_MESSAGE_CHANNELS,
  dhakaDayLabel,
  dhakaHour,
  isValidDayLabel,
  type MatchWaitOutcome,
  type MetricMessageChannel,
} from '@getconnected/contracts'
import { DbError, rethrowDatabaseError } from '../errors.js'
import { Prisma } from '../generated/prisma/client.js'
import type { Db } from './accounts.js'

/**
 * Phase 21 metrics repository (docs/METRICS.md).
 *
 * Write-side helpers for the durable event rows behind owner statistics:
 *  - member activity dedupe rows (one per member per Dhaka day / hour),
 *  - accepted messages (one per channel + subject + client message id),
 *  - match wait samples (one per finished queue),
 *  - idempotent absolute daily rollups rebuilt from the event rows.
 * No function here stores a message body, nickname, handle, tag or guest
 * identity.
 */

/** UTC-midnight Date for the Asia/Dhaka calendar day an instant belongs to. */
export function metricDayDate(at: Date): Date {
  return new Date(`${dhakaDayLabel(at)}T00:00:00.000Z`)
}

/** Parses a `YYYY-MM-DD` label into the UTC-midnight Date used by `@db.Date` columns. */
export function dayDateOf(label: string): Date {
  if (!isValidDayLabel(label)) throw new DbError('CHECK_VIOLATION', 'Day must be YYYY-MM-DD')
  return new Date(`${label}T00:00:00.000Z`)
}

export interface MemberActivityInput {
  userId: string
  at: Date
}

/**
 * Records that a registered member was active at `at`. Idempotent per
 * (Dhaka day, member) and (Dhaka day, hour, member): a second tab, a
 * heartbeat or a reconnect on the same day never adds a second row, so daily
 * and hourly distinct counts stay exact.
 */
export async function recordMemberActivity(prisma: Db, input: MemberActivityInput): Promise<void> {
  const at = input.at
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
    throw new DbError('CHECK_VIOLATION', 'Activity time must be a valid Date')
  }
  const day = metricDayDate(at)
  const hour = dhakaHour(at)
  try {
    await prisma.memberActivityDay.createMany({
      data: [{ day, userId: input.userId, firstSeenAt: at }],
      skipDuplicates: true,
    })
    await prisma.memberActivityHour.createMany({
      data: [{ day, hour, userId: input.userId }],
      skipDuplicates: true,
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export interface MetricMessageInput {
  channel: MetricMessageChannel
  /** Internal room id (live rooms) or conversation id (DMs). Never sent to clients. */
  subjectId: string
  /** Client message id: the per-conversation/per-room idempotency key. */
  messageId: string
  at: Date
}

/**
 * Records one ACCEPTED, delivered message. The unique
 * (channel, subject_id, message_id) index makes retries, duplicate
 * broadcasts, extra room members and extra tabs count once. Returns true only
 * when this call created the row. Rejected or duplicate messages never reach
 * this function; if they do, the unique index ignores them.
 */
export async function recordMetricMessage(prisma: Db, input: MetricMessageInput): Promise<boolean> {
  if (!METRIC_MESSAGE_CHANNELS.includes(input.channel)) {
    throw new DbError('CHECK_VIOLATION', 'Unknown message channel')
  }
  const subjectId = input.subjectId.trim()
  const messageId = input.messageId.trim()
  if (
    subjectId.length < 1 ||
    subjectId.length > 96 ||
    messageId.length < 1 ||
    messageId.length > 96
  ) {
    throw new DbError('CHECK_VIOLATION', 'Metric message references must be 1-96 characters')
  }
  const at = input.at
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
    throw new DbError('CHECK_VIOLATION', 'Accepted time must be a valid Date')
  }
  try {
    const result = await prisma.metricMessage.createMany({
      data: [
        {
          channel: input.channel,
          subjectId,
          messageId,
          day: metricDayDate(at),
          hour: dhakaHour(at),
          acceptedAt: at,
        },
      ],
      skipDuplicates: true,
    })
    return result.count === 1
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export interface MatchWaitSampleInput {
  roomType: 'duo' | 'squad'
  outcome: MatchWaitOutcome
  waitMs: number
  at: Date
}

/** Records one finished queue wait (matched or abandoned) for avg / p50 / p95. */
export async function recordMatchWaitSample(
  prisma: Db,
  input: MatchWaitSampleInput,
): Promise<void> {
  if (input.roomType !== 'duo' && input.roomType !== 'squad') {
    throw new DbError('CHECK_VIOLATION', 'Room type must be duo or squad')
  }
  if (!MATCH_WAIT_OUTCOMES.includes(input.outcome)) {
    throw new DbError('CHECK_VIOLATION', 'Wait outcome must be matched or abandoned')
  }
  if (!Number.isFinite(input.waitMs) || input.waitMs < 0) {
    throw new DbError('CHECK_VIOLATION', 'Wait must be a non-negative number of milliseconds')
  }
  const waitMs = Math.min(2_147_483_647, Math.round(input.waitMs))
  const at = input.at
  try {
    await prisma.matchWaitSample.create({
      data: {
        roomType: input.roomType,
        outcome: input.outcome,
        waitMs,
        day: metricDayDate(at),
        hour: dhakaHour(at),
        createdAt: at,
      },
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export interface DailyRollupInput {
  day: string
  metric: string
  dimension?: string
  value: number
}

/**
 * Idempotent absolute rollup write: each (day, metric, dimension) row is set
 * to the value recomputed from the event rows, so re-running an aggregation
 * for the same day never double-counts. Bounded to the rows handed in.
 */
export async function writeDailyRollups(
  prisma: Db,
  rows: readonly DailyRollupInput[],
  updatedAt: Date,
): Promise<number> {
  if (rows.length === 0) return 0
  const tuples = rows.map((row) => {
    if (!isValidDayLabel(row.day)) throw new DbError('CHECK_VIOLATION', 'Day must be YYYY-MM-DD')
    const metric = row.metric.trim()
    if (metric.length < 1 || metric.length > 48) {
      throw new DbError('CHECK_VIOLATION', 'Rollup metric must be 1-48 characters')
    }
    const dimension = (row.dimension ?? 'all').trim() || 'all'
    if (dimension.length > 64) throw new DbError('CHECK_VIOLATION', 'Rollup dimension too long')
    if (!Number.isFinite(row.value) || row.value < 0) {
      throw new DbError('CHECK_VIOLATION', 'Rollup value must be non-negative')
    }
    const value = BigInt(Math.round(row.value))
    return Prisma.sql`(${row.day}::date, ${metric}::varchar, ${dimension}::varchar, ${value}::bigint, ${updatedAt}::timestamptz)`
  })
  try {
    // One statement for the whole batch: bounded, atomic, and idempotent —
    // an existing (day, metric, dimension) row is SET to the recomputed
    // absolute value (never incremented), so re-running a day is harmless.
    await prisma.$executeRaw`
      INSERT INTO "metric_daily_rollups" ("day", "metric", "dimension", "value", "updated_at")
      VALUES ${Prisma.join(tuples)}
      ON CONFLICT ("day", "metric", "dimension")
      DO UPDATE SET "value" = EXCLUDED."value", "updated_at" = EXCLUDED."updated_at"
    `
    return rows.length
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export interface PruneResult {
  messages: number
  waitSamples: number
  activityDays: number
  activityHours: number
}

/**
 * Retention: deletes raw event/dedupe rows older than `before` (default: 90
 * days before `now`). Daily rollups are NOT touched, so long-range analytics
 * history survives while the identifying-level rows (member ids per day/hour)
 * are bounded. Intended for the cleanup job; safe to run at any time.
 */
export async function pruneMetricEvents(
  prisma: Db,
  options: { now: Date; retentionDays?: number },
): Promise<PruneResult> {
  const retentionDays = Math.max(1, Math.floor(options.retentionDays ?? METRICS_RETENTION_DAYS))
  const before = new Date(options.now.getTime() - retentionDays * 24 * 60 * 60 * 1000)
  const dayBefore = metricDayDate(before)
  try {
    const [messages, waitSamples, activityDays, activityHours] = await prisma.$transaction([
      prisma.metricMessage.deleteMany({ where: { acceptedAt: { lt: before } } }),
      prisma.matchWaitSample.deleteMany({ where: { createdAt: { lt: before } } }),
      prisma.memberActivityDay.deleteMany({ where: { day: { lt: dayBefore } } }),
      prisma.memberActivityHour.deleteMany({ where: { day: { lt: dayBefore } } }),
    ])
    return {
      messages: messages.count,
      waitSamples: waitSamples.count,
      activityDays: activityDays.count,
      activityHours: activityHours.count,
    }
  } catch (error) {
    rethrowDatabaseError(error)
  }
}
