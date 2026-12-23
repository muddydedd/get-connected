import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LIVE_TTL_SECONDS, REALTIME_TELEMETRY_METRICS, liveKeys } from '@getconnected/contracts'
import { MemoryLiveState } from './live-state.js'
import { createRealtimeTelemetry, utcDay } from './telemetry.js'

describe('realtime telemetry (P11.04, aggregate non-content counters)', () => {
  let live: MemoryLiveState
  let now: Date

  beforeEach(() => {
    live = new MemoryLiveState()
    now = new Date('2026-12-21T23:59:30.000Z')
  })

  afterEach(async () => {
    await live.close()
  })

  it('stores one counter per allowlisted metric and UTC day with the telemetry TTL', async () => {
    const telemetry = createRealtimeTelemetry({ liveState: live, now: () => now })
    await telemetry.record('socket_connect')
    await telemetry.record('socket_connect')
    await telemetry.record('socket_rejected_origin')

    expect(await telemetry.read('socket_connect')).toBe(2)
    expect(await telemetry.read('socket_rejected_origin')).toBe(1)
    expect(await telemetry.read('socket_revoke')).toBe(0)
    expect(utcDay(now)).toBe('20261221')
    expect(await live.ttl(liveKeys.telemetry('socket_connect', '20261221'))).toBe(
      LIVE_TTL_SECONDS.telemetry,
    )

    // Day rollover starts a fresh bucket; the previous day stays readable.
    now = new Date('2026-12-22T00:00:05.000Z')
    await telemetry.record('socket_connect')
    expect(await telemetry.read('socket_connect')).toBe(1)
    expect(await telemetry.read('socket_connect', '20261221')).toBe(2)
  })

  it('never accepts a metric outside the allowlist and never throws when live state fails', async () => {
    const telemetry = createRealtimeTelemetry({ liveState: live, now: () => now })
    await telemetry.record('not_a_metric' as never)
    expect(await live.scan('gc:telemetry:')).toEqual([])
    expect(await telemetry.read('not_a_metric' as never)).toBe(0)

    const errors: unknown[] = []
    const broken = createRealtimeTelemetry({
      liveState: {
        ...live,
        incr: async () => {
          throw new Error('down')
        },
      } as unknown as MemoryLiveState,
      now: () => now,
      onError: (error) => errors.push(error),
    })
    await expect(broken.record('socket_connect')).resolves.toBeUndefined()
    expect(errors).toHaveLength(1)
  })

  it('documents the allowlisted metric names the socket layer records', () => {
    expect([...REALTIME_TELEMETRY_METRICS].sort()).toEqual(
      [
        'presence_updates',
        'socket_connect',
        'socket_disconnect',
        'socket_heartbeat',
        'socket_invalid_payload',
        'socket_rate_limited',
        'socket_rejected_guard',
        'socket_rejected_origin',
        'socket_revoked',
      ].sort(),
    )
    for (const metric of REALTIME_TELEMETRY_METRICS) {
      expect(liveKeys.telemetry(metric, '20261221')).toMatch(/^gc:telemetry:[a-z_]+:20261221$/)
    }
  })
})
