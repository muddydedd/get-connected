import {
  MESSAGE_RATE_MINUTE_WINDOW_MS,
  MESSAGE_RATE_WINDOW_MS,
  dhakaDayLabel,
  dhakaHour,
  type MatchWaitOutcome,
  type MetricMessageChannel,
  type RoomType,
} from '@getconnected/contracts'
import { metricsRepository, type PrismaClient } from '@getconnected/db'
import type { Logger } from '../logger.js'

/**
 * In-process metrics tracker (Phase 21, P21.02/P21.03).
 *
 * Records ACCEPTED events for the durable metrics tables and keeps the rolling
 * accepted-message rate that feeds "Messages / sec" and messages per minute:
 *
 *  - the rate is a ring of acceptance timestamps trimmed against the server
 *    clock, so it decays to 0 on its own once the window passes; no timer or
 *    decrement call is needed and a quiet server always reads zero;
 *  - persistence runs in the background and never blocks or fails message
 *    delivery: a database error is logged as a warning (the dashboard then
 *    under-counts that write, never double-counts it);
 *  - member activity is written at most once per member per Dhaka hour: the
 *    (day, hour, member) row is the dedupe grain, so extra tabs, heartbeats
 *    and reconnects inside the same hour cost nothing and count once;
 *  - no message body, nickname, handle or guest identity is ever passed in.
 *
 * The rolling rate is per API process (docs/METRICS.md "Deduplication
 * limits"): with several API processes each one carries its own ring and the
 * overview reports the process that served the request.
 */

export interface MetricsTrackerOptions {
  prisma: PrismaClient
  logger: Logger
  /** Server clock (UTC instants); injectable for tests. */
  now?: () => Date
}

export interface RecordedMessage {
  channel: MetricMessageChannel
  /** Internal room id or conversation id (never leaves the server). */
  subjectId: string
  /** Client message id: the idempotency key of that room/conversation. */
  messageId: string
}

export interface RecordedWaitSample {
  roomType: RoomType
  outcome: MatchWaitOutcome
  waitMs: number
}

export interface MessageRate {
  perSecond: number
  perMinute: number
}

export interface MetricsTracker {
  /** Records one accepted, delivered message (ring buffer + durable row). */
  recordMessage(message: RecordedMessage): void
  /** Records one finished queue wait (matched or abandoned). */
  recordWaitSample(sample: RecordedWaitSample): void
  /** Marks a registered member active; writes at most once per Dhaka hour. */
  memberActive(userId: string, at?: Date): void
  /** Rolling accepted-message counts at the current server time (decays to 0). */
  rate(): MessageRate
  /** Background writes that have not settled yet (tests, graceful shutdown). */
  pendingCount(): number
  /** Resolves once every background write queued so far has settled. */
  flush(): Promise<void>
}

/** Hard cap on the ring so a burst cannot grow memory without bound. */
const MAX_RING = 20_000
/** Hard cap on the per-hour activity memo before it is cleared. */
const MAX_ACTIVITY_KEYS = 50_000

function errorSummary(error: unknown): { name: string; message: string } | 'unknown' {
  return error instanceof Error ? { name: error.name, message: error.message } : 'unknown'
}

export function createMetricsTracker(options: MetricsTrackerOptions): MetricsTracker {
  const { prisma, logger } = options
  const now = options.now ?? (() => new Date())

  /** Acceptance timestamps (ms) of delivered messages, ascending. */
  const accepted: number[] = []
  const pending = new Set<Promise<void>>()
  let activityKeys = new Set<string>()
  let activityDay = ''

  function track(task: Promise<unknown>): void {
    const settled: Promise<void> = task
      .then(
        () => undefined,
        (error: unknown) => {
          logger.warn('metrics write failed', { error: errorSummary(error) })
        },
      )
      .finally(() => {
        pending.delete(settled)
      })
    pending.add(settled)
  }

  function trim(nowMs: number): void {
    const cutoff = nowMs - MESSAGE_RATE_MINUTE_WINDOW_MS
    let drop = 0
    while (drop < accepted.length) {
      const value = accepted[drop] as number
      if (value > cutoff && accepted.length - drop <= MAX_RING) break
      drop += 1
    }
    if (drop > 0) accepted.splice(0, drop)
  }

  function countSince(nowMs: number, windowMs: number): number {
    const cutoff = nowMs - windowMs
    let count = 0
    for (let index = accepted.length - 1; index >= 0; index -= 1) {
      const value = accepted[index] as number
      // A timestamp slightly ahead of now (clock step backwards) still counts.
      if (value <= cutoff) break
      count += 1
    }
    return count
  }

  function recordMessage(message: RecordedMessage): void {
    const at = now()
    accepted.push(at.getTime())
    trim(at.getTime())
    track(
      metricsRepository.recordMetricMessage(prisma, {
        channel: message.channel,
        subjectId: message.subjectId,
        messageId: message.messageId,
        at,
      }),
    )
  }

  function recordWaitSample(sample: RecordedWaitSample): void {
    const at = now()
    track(
      metricsRepository.recordMatchWaitSample(prisma, {
        roomType: sample.roomType,
        outcome: sample.outcome,
        waitMs: sample.waitMs,
        at,
      }),
    )
  }

  function memberActive(userId: string, at?: Date): void {
    if (userId.length === 0) return
    const when = at ?? now()
    const day = dhakaDayLabel(when)
    if (day !== activityDay || activityKeys.size >= MAX_ACTIVITY_KEYS) {
      activityDay = day
      activityKeys = new Set<string>()
    }
    const key = `${hourKey(dhakaHour(when))}:${userId}`
    if (activityKeys.has(key)) return
    activityKeys.add(key)
    track(metricsRepository.recordMemberActivity(prisma, { userId, at: when }))
  }

  function rate(): MessageRate {
    const nowMs = now().getTime()
    trim(nowMs)
    return {
      perSecond: countSince(nowMs, MESSAGE_RATE_WINDOW_MS),
      perMinute: countSince(nowMs, MESSAGE_RATE_MINUTE_WINDOW_MS),
    }
  }

  async function flush(): Promise<void> {
    while (pending.size > 0) {
      await Promise.allSettled([...pending])
    }
  }

  return {
    recordMessage,
    recordWaitSample,
    memberActive,
    rate,
    pendingCount: () => pending.size,
    flush,
  }
}

function hourKey(hour: number): string {
  return String(hour).padStart(2, '0')
}
