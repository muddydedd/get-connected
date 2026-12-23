import {
  LIVE_TTL_SECONDS,
  REALTIME_TELEMETRY_METRICS,
  liveKeys,
  type RealtimeTelemetryMetric,
} from '@getconnected/contracts'
import type { LiveState } from './live-state.js'

/**
 * Aggregate, non-content realtime telemetry (Phase 11, P11.04; reported by the
 * owner analytics in Phase 21).
 *
 * One counter per allowlisted metric and UTC day under
 * `gc:telemetry:<metric>:<yyyymmdd>`. Nothing here carries payloads, user
 * ids, nicknames, IP addresses, rooms or messages - only event counts.
 * Writes are best-effort: a telemetry failure never affects the socket path.
 */
export interface RealtimeTelemetry {
  record(metric: RealtimeTelemetryMetric): Promise<void>
  read(metric: RealtimeTelemetryMetric, day?: string): Promise<number>
}

const ALLOWED = new Set<string>(REALTIME_TELEMETRY_METRICS)

export function utcDay(date: Date): string {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

export function createRealtimeTelemetry(options: {
  liveState: LiveState
  now: () => Date
  onError?: (error: unknown) => void
}): RealtimeTelemetry {
  const { liveState, now } = options
  return {
    async record(metric) {
      if (!ALLOWED.has(metric)) return
      try {
        await liveState.incr(liveKeys.telemetry(metric, utcDay(now())), LIVE_TTL_SECONDS.telemetry)
      } catch (error) {
        options.onError?.(error)
      }
    },
    async read(metric, day) {
      if (!ALLOWED.has(metric)) return 0
      const raw = await liveState.get(liveKeys.telemetry(metric, day ?? utcDay(now())))
      const value = Number.parseInt(raw ?? '0', 10)
      return Number.isFinite(value) && value > 0 ? value : 0
    },
  }
}
