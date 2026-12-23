import { cleanupRepository, type PrismaClient, type RetentionCleanupResult } from '@getconnected/db'
import type { Logger } from '../logger.js'

/**
 * Scheduled retention cleanup (Phase 22, P22.01).
 *
 * One bounded cleanup sweep per `RETENTION_SWEEP_SECONDS` (default 6 hours;
 * 0 disables the timer and leaves `runOnce` available for tests). A sweep
 * deletes only rows past the documented cut-offs (docs/DATA-RETENTION.md) and
 * never throws into the server: failures are logged with the safe
 * name/message shape and retried on the next interval. Sweeps never overlap.
 */
export interface RetentionServiceOptions {
  prisma: PrismaClient
  logger: Logger
  now: () => Date
  /** Seconds between sweeps; 0 disables the timer. */
  intervalSeconds: number
  /** Delay before the first sweep after start() (milliseconds). */
  initialDelayMs?: number
}

export interface RetentionRun {
  readonly at: string
  readonly result: RetentionCleanupResult
}

export interface RetentionService {
  start(): void
  stop(): Promise<void>
  /** Run one sweep now (manual trigger, shutdown flush or tests). Never throws. */
  runOnce(): Promise<RetentionRun | null>
  lastRun(): RetentionRun | null
}

const DEFAULT_INITIAL_DELAY_MS = 15_000

function safeError(error: unknown): { name: string; message: string } {
  return error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: 'UnknownError', message: 'unknown' }
}

export function createRetentionService(options: RetentionServiceOptions): RetentionService {
  const { prisma, logger, now } = options
  const intervalMs = Math.max(0, Math.floor(options.intervalSeconds)) * 1000
  const initialDelayMs = Math.max(0, options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS)

  let interval: ReturnType<typeof setInterval> | null = null
  let initial: ReturnType<typeof setTimeout> | null = null
  let running: Promise<RetentionRun | null> | null = null
  let stopped = false
  let last: RetentionRun | null = null

  async function sweep(): Promise<RetentionRun | null> {
    try {
      const at = now()
      const result = await cleanupRepository.runRetentionCleanup(prisma, { now: at })
      last = { at: at.toISOString(), result }
      logger.info('retention cleanup completed', {
        sessions: result.sessions,
        adminSessions: result.adminSessions,
        recoveryCodes: result.recoveryCodes,
        notifications: result.notifications,
        withdrawnDeletionRequests: result.withdrawnDeletionRequests,
        expiredInvites: result.expiredInvites,
        reportEvidence: result.reportEvidence,
        reports: result.reports,
        appeals: result.appeals,
        feedback: result.feedback,
        penalties: result.penalties,
        moderationEvents: result.moderationEvents,
        metricMessages: result.metricMessages,
        metricWaitSamples: result.metricWaitSamples,
        metricActivityDays: result.metricActivityDays,
        metricActivityHours: result.metricActivityHours,
      })
      return last
    } catch (error) {
      logger.warn('retention cleanup failed', { error: safeError(error) })
      return null
    }
  }

  function runOnce(): Promise<RetentionRun | null> {
    if (running) return running
    running = sweep().finally(() => {
      running = null
    })
    return running
  }

  function start(): void {
    if (stopped || intervalMs <= 0) return
    if (initial || interval) return
    initial = setTimeout(() => {
      initial = null
      if (!stopped) void runOnce()
    }, initialDelayMs)
    initial.unref?.()
    interval = setInterval(() => {
      if (!stopped) void runOnce()
    }, intervalMs)
    interval.unref?.()
  }

  async function stop(): Promise<void> {
    stopped = true
    if (initial) clearTimeout(initial)
    if (interval) clearInterval(interval)
    initial = null
    interval = null
    if (running) await running
  }

  return {
    start,
    stop,
    runOnce,
    lastRun: () => last,
  }
}
