import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RetentionCleanupResult } from '@getconnected/db'
import type { Logger } from '../logger.js'

/**
 * Unit tests for the scheduled retention cleanup service (Phase 22, P22.01).
 * The repository itself is exercised against a real PostgreSQL in
 * tests/integration/account-cleanup.test.ts; here the timer behaviour,
 * overlap guard and failure handling are checked with a stubbed repository.
 */
const { runRetentionCleanup } = vi.hoisted(() => ({ runRetentionCleanup: vi.fn() }))

vi.mock('@getconnected/db', () => ({
  cleanupRepository: {
    runRetentionCleanup: (...args: unknown[]) => runRetentionCleanup(...args),
  },
}))

const { createRetentionService } = await import('./service.js')

const AT = new Date('2026-12-22T03:00:00.000Z')

function result(at: Date): RetentionCleanupResult {
  return {
    ranAt: at.toISOString(),
    sessions: 2,
    adminSessions: 1,
    recoveryCodes: 0,
    notifications: 3,
    withdrawnDeletionRequests: 0,
    expiredInvites: 1,
    reportEvidence: 0,
    reports: 0,
    appeals: 0,
    feedback: 0,
    penalties: 0,
    moderationEvents: 0,
    metricMessages: 4,
    metricWaitSamples: 0,
    metricActivityDays: 0,
    metricActivityHours: 0,
  }
}

function fakeLogger() {
  const logger: Logger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: () => logger,
  }
  return logger
}

const prisma = { marker: 'prisma' }

function makeService(overrides: Partial<Parameters<typeof createRetentionService>[0]> = {}) {
  const logger = fakeLogger()
  const service = createRetentionService({
    prisma: prisma as never,
    logger,
    now: () => AT,
    intervalSeconds: 0,
    ...overrides,
  })
  return { service, logger }
}

beforeEach(() => {
  runRetentionCleanup.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('retention cleanup service (P22.01)', () => {
  it('runs one sweep with the injected clock, logs only counts and remembers the last run', async () => {
    const sweep = result(AT)
    runRetentionCleanup.mockResolvedValueOnce(sweep)
    const { service, logger } = makeService()

    const run = await service.runOnce()

    expect(runRetentionCleanup).toHaveBeenCalledTimes(1)
    expect(runRetentionCleanup).toHaveBeenCalledWith(prisma, { now: AT })
    expect(run).toEqual({ at: AT.toISOString(), result: sweep })
    expect(service.lastRun()).toEqual(run)
    expect(logger.info).toHaveBeenCalledWith('retention cleanup completed', {
      sessions: 2,
      adminSessions: 1,
      recoveryCodes: 0,
      notifications: 3,
      withdrawnDeletionRequests: 0,
      expiredInvites: 1,
      reportEvidence: 0,
      reports: 0,
      appeals: 0,
      feedback: 0,
      penalties: 0,
      moderationEvents: 0,
      metricMessages: 4,
      metricWaitSamples: 0,
      metricActivityDays: 0,
      metricActivityHours: 0,
    })
    // The log line never carries row contents or credentials.
    const fields = JSON.stringify(vi.mocked(logger.info).mock.calls[0]?.[1] ?? {})
    expect(fields).not.toMatch(/@|token|password|hash/i)
  })

  it('never overlaps sweeps and never throws: a failing sweep is logged safely and retried next time', async () => {
    let rejectFirst: (error: Error) => void = () => undefined
    runRetentionCleanup.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject
        }),
    )
    const { service, logger } = makeService()

    // Two concurrent callers share the one in-flight sweep.
    const first = service.runOnce()
    const second = service.runOnce()
    expect(second).toBe(first)

    rejectFirst(new Error('connection reset while deleting rows'))
    await expect(first).resolves.toBeNull()
    expect(runRetentionCleanup).toHaveBeenCalledTimes(1)
    expect(service.lastRun()).toBeNull()
    expect(logger.warn).toHaveBeenCalledWith('retention cleanup failed', {
      error: { name: 'Error', message: 'connection reset while deleting rows' },
    })

    // Rejections that are not Error objects are normalised.
    runRetentionCleanup.mockRejectedValueOnce('raw failure')
    await expect(service.runOnce()).resolves.toBeNull()
    expect(logger.warn).toHaveBeenLastCalledWith('retention cleanup failed', {
      error: { name: 'UnknownError', message: 'unknown' },
    })

    // The next sweep runs normally once the previous one has settled.
    runRetentionCleanup.mockResolvedValueOnce(result(AT))
    await expect(service.runOnce()).resolves.toMatchObject({ at: AT.toISOString() })
    expect(runRetentionCleanup).toHaveBeenCalledTimes(3)
  })

  it('schedules a delayed first sweep then repeats every interval, and stop() cancels pending timers', async () => {
    vi.useFakeTimers()
    runRetentionCleanup.mockImplementation(async () => result(AT))
    const { service } = makeService({ intervalSeconds: 60, initialDelayMs: 5_000 })

    service.start()
    service.start() // idempotent while running
    await vi.advanceTimersByTimeAsync(4_999)
    expect(runRetentionCleanup).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(runRetentionCleanup).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(runRetentionCleanup).toHaveBeenCalledTimes(2)

    await service.stop()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(runRetentionCleanup).toHaveBeenCalledTimes(2)

    // A stopped service does not restart its timers.
    service.start()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(runRetentionCleanup).toHaveBeenCalledTimes(2)
  })

  it('stays idle when the interval is zero (timer disabled) but still allows manual sweeps', async () => {
    vi.useFakeTimers()
    runRetentionCleanup.mockImplementation(async () => result(AT))
    const { service } = makeService({ intervalSeconds: 0, initialDelayMs: 10 })

    service.start()
    await vi.advanceTimersByTimeAsync(86_400_000)
    expect(runRetentionCleanup).not.toHaveBeenCalled()

    await service.runOnce()
    expect(runRetentionCleanup).toHaveBeenCalledTimes(1)
  })

  it('stop() waits for a sweep that is already running', async () => {
    let resolveSweep: (value: RetentionCleanupResult) => void = () => undefined
    runRetentionCleanup.mockImplementationOnce(
      () =>
        new Promise<RetentionCleanupResult>((resolve) => {
          resolveSweep = resolve
        }),
    )
    const { service } = makeService()
    service.start()

    const inFlight = service.runOnce()
    let stopped = false
    const stopping = service.stop().then(() => {
      stopped = true
    })
    await Promise.resolve()
    expect(stopped).toBe(false)

    resolveSweep(result(AT))
    await inFlight
    await stopping
    expect(stopped).toBe(true)
    expect(service.lastRun()?.at).toBe(AT.toISOString())
  })
})
