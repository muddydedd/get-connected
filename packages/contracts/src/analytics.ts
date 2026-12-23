import { z } from 'zod'
import { adminReportRowSchema } from './admin.js'
import { ROOM_TYPES } from './live-keys.js'

/**
 * Owner live statistics and analytics contracts (Phase 21, P21.01-P21.05).
 *
 * Counting rules live in `docs/METRICS.md`. In short:
 *  - every timestamp and window is computed in UTC; reporting days are
 *    Asia/Dhaka calendar days (UTC+6, no daylight saving);
 *  - every payload here is an aggregate count computed by the API from real
 *    events or live state. No message body, nickname, handle, tag or guest
 *    identity is ever part of a metrics response;
 *  - an unavailable measure is `null` (or a source with status
 *    `unavailable`), never a made-up zero.
 */

export const METRICS_TIMEZONE = 'Asia/Dhaka'
/** Asia/Dhaka is UTC+6 all year (no daylight saving). */
export const METRICS_UTC_OFFSET_MINUTES = 6 * 60
export const METRICS_OFFSET_MS = METRICS_UTC_OFFSET_MINUTES * 60_000
export const METRICS_DAY_MS = 24 * 60 * 60 * 1000

/** Raw dedupe/event rows older than this are pruned by `pruneMetricEvents`. */
export const METRICS_RETENTION_DAYS = 90
/** Breakdown groups smaller than this are folded into `Other` (suppressed). */
export const ANALYTICS_SMALL_GROUP = 5
/** Longest custom date range the analytics endpoint accepts (days, inclusive). */
export const ANALYTICS_MAX_RANGE_DAYS = 92
/**
 * Retention windows shown in the cohort table: week 0..4, where week k covers
 * days 7k+1 .. 7k+7 after the signup day (week 0 is the first week after
 * signup, the same window as the 7-day retention headline).
 */
export const ANALYTICS_COHORT_WEEKS = 4

export const ANALYTICS_PRESET_DAYS = {
  today: 1,
  '7d': 7,
  '30d': 30,
  '90d': 90,
} as const
export const ANALYTICS_PRESETS = ['today', '7d', '30d', '90d'] as const
export type AnalyticsPreset = (typeof ANALYTICS_PRESETS)[number]

/** Rolling one-second window for "Messages / sec". */
export const MESSAGE_RATE_WINDOW_MS = 1000
/** Rolling one-minute window for messages per minute. */
export const MESSAGE_RATE_MINUTE_WINDOW_MS = 60_000

/**
 * Message channels. `room_duo` / `room_squad` are accepted messages in live
 * Duo/Squad rooms (stranger matchmaking rooms and friend rooms share the same
 * ephemeral room buffer); `dm` is a durable direct message between friends.
 */
export const METRIC_MESSAGE_CHANNELS = ['room_duo', 'room_squad', 'dm'] as const
export type MetricMessageChannel = (typeof METRIC_MESSAGE_CHANNELS)[number]

export const METRIC_MESSAGE_CHANNEL_LABELS: Readonly<Record<MetricMessageChannel, string>> = {
  room_duo: 'Duo rooms',
  room_squad: 'Squad rooms',
  dm: 'Direct messages',
}

export const MATCH_WAIT_OUTCOMES = ['matched', 'abandoned'] as const
export type MatchWaitOutcome = (typeof MATCH_WAIT_OUTCOMES)[number]

export const ANALYTICS_SOURCE_KEYS = [
  'live',
  'messages',
  'activity',
  'matchmaking',
  'games',
  'reports',
  'penalties',
  'feedback',
] as const
export type AnalyticsSourceKey = (typeof ANALYTICS_SOURCE_KEYS)[number]

export const ANALYTICS_SOURCE_LABELS: Readonly<Record<AnalyticsSourceKey, string>> = {
  live: 'Live presence and rooms',
  messages: 'Accepted messages',
  activity: 'Member activity',
  matchmaking: 'Matchmaking waits',
  games: 'Game settlements',
  reports: 'Reports',
  penalties: 'Penalties',
  feedback: 'Feedback',
}

export const METRIC_ROLLUP_METRICS = [
  'active_users',
  'new_members',
  'messages',
  'matches',
  'games_settled',
  'reports_created',
  'penalties_issued',
  'feedback_created',
  'wait_matched_avg_ms',
  'wait_matched_p50_ms',
  'wait_matched_p95_ms',
] as const

// ---------------------------------------------------------------------------
// Calendar helpers (UTC instants, Asia/Dhaka reporting days)
// ---------------------------------------------------------------------------

const DAY_LABEL_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** True for a real `YYYY-MM-DD` calendar label. */
export function isValidDayLabel(value: string): boolean {
  if (!DAY_LABEL_PATTERN.test(value)) return false
  const ms = Date.parse(`${value}T00:00:00.000Z`)
  if (Number.isNaN(ms)) return false
  return new Date(ms).toISOString().slice(0, 10) === value
}

/** Asia/Dhaka calendar day label (`YYYY-MM-DD`) of a UTC instant. */
export function dhakaDayLabel(date: Date): string {
  return new Date(date.getTime() + METRICS_OFFSET_MS).toISOString().slice(0, 10)
}

/** Asia/Dhaka hour (0-23) of a UTC instant. */
export function dhakaHour(date: Date): number {
  return new Date(date.getTime() + METRICS_OFFSET_MS).getUTCHours()
}

/** UTC instant of 00:00 on a Dhaka calendar day. */
export function dhakaDayStartUtc(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - METRICS_OFFSET_MS)
}

/** UTC instant of 24:00 (exclusive end) on a Dhaka calendar day. */
export function dhakaDayEndUtc(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + METRICS_DAY_MS - METRICS_OFFSET_MS)
}

/** Shifts a day label by whole days. */
export function addDays(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + delta * METRICS_DAY_MS)
    .toISOString()
    .slice(0, 10)
}

/** Whole days from `from` to `to` (`to` minus `from`). */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / METRICS_DAY_MS,
  )
}

/** Inclusive list of day labels from `from` to `to`. */
export function listDays(from: string, to: string): string[] {
  const days: string[] = []
  const total = daysBetween(from, to)
  for (let index = 0; index <= total; index += 1) days.push(addDays(from, index))
  return days
}

/** Monday of the Dhaka week that contains `day`. */
export function dhakaWeekStart(day: string): string {
  const weekday = new Date(`${day}T00:00:00.000Z`).getUTCDay() // 0 = Sunday
  return addDays(day, -((weekday + 6) % 7))
}

/** 12-hour clock label used on chart axes (`12 AM`, `4 AM`, ..., `8 PM`). */
export function hourLabel(hour: number): string {
  const normal = ((Math.floor(hour) % 24) + 24) % 24
  const suffix = normal < 12 ? 'AM' : 'PM'
  const display = normal % 12 === 0 ? 12 : normal % 12
  return `${display} ${suffix}`
}

/**
 * Human day label for chart axes (`Nov 19`, `Dec 04`): zero-padded day, as in
 * reference 35.
 */
export function shortDayLabel(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`)
  const month = date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })
  return `${month} ${String(date.getUTCDate()).padStart(2, '0')}`
}

/** Rounds a percentage to one decimal (0-100); null when the base is zero. */
export function percentOf(part: number, total: number): number | null {
  if (!(total > 0)) return null
  return Math.round((part / total) * 1000) / 10
}

/**
 * Linear-interpolated percentile (p in 0..1) of an ASCENDING list, rounded to
 * whole milliseconds. `p = 0.5` is the median, `p = 0.95` the 95th percentile.
 * Null when there are no samples (unavailable, not zero).
 */
export function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null
  const rank = Math.min(1, Math.max(0, p)) * (sorted.length - 1)
  const lower = Math.floor(rank)
  const upper = Math.ceil(rank)
  const lo = sorted[lower] as number
  const hi = sorted[upper] as number
  return Math.round(lo + (hi - lo) * (rank - lower))
}

/** Rounded arithmetic mean; null when there are no values. */
export function meanOf(values: readonly number[]): number | null {
  if (values.length === 0) return null
  let sum = 0
  for (const value of values) sum += value
  return Math.round(sum / values.length)
}

// ---------------------------------------------------------------------------
// Date range selection
// ---------------------------------------------------------------------------

export interface AnalyticsRangeInput {
  readonly preset?: AnalyticsPreset | undefined
  readonly from?: string | undefined
  readonly to?: string | undefined
}

export interface ResolvedAnalyticsRange {
  readonly preset: AnalyticsPreset | 'custom'
  readonly from: string
  readonly to: string
  readonly days: number
  readonly timezone: typeof METRICS_TIMEZONE
}

/**
 * Resolves the requested reporting period against `now` (UTC instant):
 *  - no `from`/`to`: the preset (default `30d`), ending on today in Dhaka;
 *  - `from` and `to` (either one alone is rejected): an inclusive custom range
 *    of at most 92 days that ends no later than today in Dhaka.
 * Throws `RangeError` with owner-readable copy when the input is invalid.
 */
export function resolveAnalyticsRange(
  input: AnalyticsRangeInput,
  now: Date,
): ResolvedAnalyticsRange {
  const today = dhakaDayLabel(now)
  const hasFrom = typeof input.from === 'string' && input.from.length > 0
  const hasTo = typeof input.to === 'string' && input.to.length > 0

  if (hasFrom || hasTo) {
    if (!hasFrom || !hasTo) {
      throw new RangeError('Choose both a start date and an end date.')
    }
    const from = input.from as string
    const to = input.to as string
    if (!isValidDayLabel(from) || !isValidDayLabel(to)) {
      throw new RangeError('Dates must be real calendar days (YYYY-MM-DD).')
    }
    if (from > to) throw new RangeError('The start date must be on or before the end date.')
    if (to > today) throw new RangeError('The end date cannot be in the future.')
    const days = daysBetween(from, to) + 1
    if (days > ANALYTICS_MAX_RANGE_DAYS) {
      throw new RangeError(`Choose a range of ${ANALYTICS_MAX_RANGE_DAYS} days or fewer.`)
    }
    return { preset: 'custom', from, to, days, timezone: METRICS_TIMEZONE }
  }

  const preset: AnalyticsPreset = input.preset ?? '30d'
  const span = ANALYTICS_PRESET_DAYS[preset]
  if (span === undefined) throw new RangeError('Choose a supported date range.')
  return {
    preset,
    from: addDays(today, -(span - 1)),
    to: today,
    days: span,
    timezone: METRICS_TIMEZONE,
  }
}

// ---------------------------------------------------------------------------
// Query + response schemas
// ---------------------------------------------------------------------------

export const analyticsQuerySchema = z
  .object({
    preset: z.enum(ANALYTICS_PRESETS).optional(),
    from: z.string().trim().max(10).optional(),
    to: z.string().trim().max(10).optional(),
  })
  .strict()
export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>

const isoDateSchema = z.string().min(1).max(40)
const dayLabelSchema = z.string().regex(DAY_LABEL_PATTERN)
const countSchema = z.number().int().nonnegative()
const nullableMsSchema = z.number().int().nonnegative().nullable()
const nullablePctSchema = z.number().min(0).max(100).nullable()

export const analyticsSourceStatusSchema = z
  .object({
    key: z.enum(ANALYTICS_SOURCE_KEYS),
    label: z.string().min(1).max(60),
    status: z.enum(['ok', 'unavailable']),
    updatedAt: isoDateSchema.nullable(),
  })
  .strict()
export type AnalyticsSourceStatus = z.infer<typeof analyticsSourceStatusSchema>

export const analyticsChannelCountSchema = z
  .object({
    channel: z.enum(METRIC_MESSAGE_CHANNELS),
    messages: countSchema,
  })
  .strict()
export type AnalyticsChannelCount = z.infer<typeof analyticsChannelCountSchema>

// ---------------------------------------------------------------------------
// Screen 32: /admin live overview
// ---------------------------------------------------------------------------

export const adminOverviewSchema = z
  .object({
    generatedAt: isoDateSchema,
    /** Asia/Dhaka calendar day the "today" figures belong to. */
    day: dayLabelSchema,
    timezone: z.literal(METRICS_TIMEZONE),
    status: z.enum(['live', 'degraded']),
    live: z
      .object({
        /** Distinct registered members with recorded activity today. */
        activeUsers: countSchema,
        /** Distinct registered members holding a live presence lease now. */
        onlineMembers: countSchema,
        /** Distinct guests holding a live presence lease now. */
        onlineGuests: countSchema,
        /** Registered member accounts (the owner account is not a member). */
        totalAccounts: countSchema,
        activeRooms: z
          .object({ duo: countSchema, squad: countSchema, total: countSchema })
          .strict(),
        waiting: z
          .object({
            total: countSchema,
            duo: countSchema,
            squad: countSchema,
            /** Mean time the users still queued have been waiting so far. */
            averageWaitMs: nullableMsSchema,
            /** Longest current wait (time waiting for enough users). */
            oldestWaitMs: nullableMsSchema,
          })
          .strict(),
        messages: z
          .object({
            /** Rolling 1 s / 60 s accepted-message counts; null when the live tracker is unavailable. */
            perSecond: countSchema.nullable(),
            perMinute: countSchema.nullable(),
            today: countSchema,
            byChannel: z.array(analyticsChannelCountSchema).max(METRIC_MESSAGE_CHANNELS.length),
          })
          .strict(),
        reports: z
          .object({
            receivedToday: countSchema,
            pending: countSchema,
            inReview: countSchema,
            open: countSchema,
            total: countSchema,
          })
          .strict(),
        penalties: z
          .object({
            active: countSchema,
            uniqueSanctioned: countSchema,
            permanentBans: countSchema,
            issuedToday: countSchema,
          })
          .strict(),
        games: z.object({ inProgress: countSchema, settledToday: countSchema }).strict(),
        feedback: z.object({ total: countSchema, new: countSchema, today: countSchema }).strict(),
        matchmaking: z
          .object({
            matchedToday: countSchema,
            abandonedToday: countSchema,
            completionRatePct: nullablePctSchema,
            averageWaitMs: nullableMsSchema,
            p50WaitMs: nullableMsSchema,
            p95WaitMs: nullableMsSchema,
          })
          .strict(),
      })
      .strict(),
    /** Distinct active members for each of the 24 Asia/Dhaka hours today. */
    activeUsersByHour: z.array(countSchema).length(24),
    latestReports: z.array(adminReportRowSchema).max(10),
    sources: z.array(analyticsSourceStatusSchema),
  })
  .strict()
export type AdminOverview = z.infer<typeof adminOverviewSchema>

// ---------------------------------------------------------------------------
// Screen 35: /admin/analytics
// ---------------------------------------------------------------------------

export const analyticsBreakdownSchema = z
  .object({
    label: z.string().min(1).max(80),
    users: countSchema,
    pct: z.number().min(0).max(100),
    /** True for the folded `Other` row that hides groups below the threshold. */
    suppressed: z.boolean(),
  })
  .strict()
export type AnalyticsBreakdown = z.infer<typeof analyticsBreakdownSchema>

export const analyticsDailyPointSchema = z
  .object({
    day: dayLabelSchema,
    activeUsers: countSchema,
    newMembers: countSchema,
    messages: countSchema,
    matches: countSchema,
    gamesSettled: countSchema,
    reports: countSchema,
    penalties: countSchema,
    feedback: countSchema,
  })
  .strict()
export type AnalyticsDailyPoint = z.infer<typeof analyticsDailyPointSchema>

export const analyticsWaitStatsSchema = z
  .object({
    matched: countSchema,
    abandoned: countSchema,
    completionRatePct: nullablePctSchema,
    averageWaitMs: nullableMsSchema,
    p50WaitMs: nullableMsSchema,
    p95WaitMs: nullableMsSchema,
    sharePct: z.number().min(0).max(100),
  })
  .strict()
export type AnalyticsWaitStats = z.infer<typeof analyticsWaitStatsSchema>

export const analyticsGameRowSchema = z
  .object({
    gameType: z.string().min(2).max(16),
    settled: countSchema,
    players: countSchema,
    sharePct: z.number().min(0).max(100),
  })
  .strict()
export type AnalyticsGameRow = z.infer<typeof analyticsGameRowSchema>

export const analyticsLabelCountSchema = z
  .object({ label: z.string().min(1).max(80), count: countSchema })
  .strict()
export type AnalyticsLabelCount = z.infer<typeof analyticsLabelCountSchema>

export const analyticsCohortWeekSchema = z
  .object({
    /** 0..4: week k covers days 7k+1 .. 7k+7 after the member's signup day. */
    week: countSchema,
    /** Members of the cohort active on at least one day inside that week. */
    retained: countSchema,
    /** Null while that week has not finished yet (immature cohort). */
    pct: z.number().min(0).max(100).nullable(),
  })
  .strict()

export const analyticsCohortSchema = z
  .object({
    /** Monday (Asia/Dhaka) of the signup week. */
    cohort: dayLabelSchema,
    size: countSchema,
    weeks: z.array(analyticsCohortWeekSchema).max(ANALYTICS_COHORT_WEEKS + 1),
  })
  .strict()

export const adminAnalyticsSchema = z
  .object({
    generatedAt: isoDateSchema,
    rollupsUpdatedAt: isoDateSchema,
    range: z
      .object({
        preset: z.enum([...ANALYTICS_PRESETS, 'custom'] as const),
        from: dayLabelSchema,
        to: dayLabelSchema,
        days: z.number().int().positive().max(ANALYTICS_MAX_RANGE_DAYS),
        timezone: z.literal(METRICS_TIMEZONE),
      })
      .strict(),
    headline: z
      .object({
        /** Mean of the daily active member counts across the range (rounded). */
        dailyActive: countSchema,
        newMembers: countSchema,
        /** Average wait of matched queues in the range; null when no sample. */
        avgWaitMs: nullableMsSchema,
        /** Share of members who signed up in range and were active on days 1-7. */
        sevenDayRetentionPct: nullablePctSchema,
      })
      .strict(),
    totals: z
      .object({
        /** Trailing 7 days ending on the range end (distinct active members). */
        wau: countSchema,
        /** Trailing 30 days ending on the range end (distinct active members). */
        mau: countSchema,
        messages: countSchema,
        matches: countSchema,
        gamesSettled: countSchema,
        reports: countSchema,
        penalties: countSchema,
        feedback: countSchema,
      })
      .strict(),
    daily: z.array(analyticsDailyPointSchema).max(ANALYTICS_MAX_RANGE_DAYS),
    /** One point per day: distinct active members in the 7 days ending that day. */
    weeklyActive: z
      .array(z.object({ day: dayLabelSchema, value: countSchema }).strict())
      .max(ANALYTICS_MAX_RANGE_DAYS),
    /** Distinct active members per Asia/Dhaka hour across the range. */
    peakHours: z
      .array(
        z
          .object({ hour: countSchema.max(23), label: z.string(), activeUsers: countSchema })
          .strict(),
      )
      .length(24),
    interests: z.array(analyticsBreakdownSchema).max(12),
    hobbies: z.array(analyticsBreakdownSchema).max(12),
    universities: z.array(analyticsBreakdownSchema).max(12),
    departments: z.array(analyticsBreakdownSchema).max(12),
    smallGroupThreshold: z.number().int().positive(),
    matchmaking: z
      .object({
        matched: countSchema,
        abandoned: countSchema,
        completionRatePct: nullablePctSchema,
        averageWaitMs: nullableMsSchema,
        p50WaitMs: nullableMsSchema,
        p95WaitMs: nullableMsSchema,
        byRoomType: z
          .array(analyticsWaitStatsSchema.extend({ roomType: z.enum(ROOM_TYPES) }).strict())
          .max(ROOM_TYPES.length),
        /** Live queue age right now: waiting for enough users, not match wait. */
        liveWaiting: z
          .object({
            total: countSchema,
            averageWaitMs: nullableMsSchema,
            oldestWaitMs: nullableMsSchema,
          })
          .strict(),
      })
      .strict(),
    games: z.array(analyticsGameRowSchema).max(8),
    reports: z
      .object({
        total: countSchema,
        pending: countSchema,
        inReview: countSchema,
        resolved: countSchema,
        dismissed: countSchema,
        byCategory: z.array(analyticsLabelCountSchema).max(16),
      })
      .strict(),
    penalties: z
      .object({
        issued: countSchema,
        activeNow: countSchema,
        uniqueSanctioned: countSchema,
        permanentBans: countSchema,
        lifted: countSchema,
        byKind: z.array(analyticsLabelCountSchema).max(8),
      })
      .strict(),
    feedback: z
      .object({
        total: countSchema,
        new: countSchema,
        reviewed: countSchema,
        archived: countSchema,
        averageRating: z.number().min(0).max(5).nullable(),
        ratingsCount: countSchema,
        byCategory: z.array(analyticsLabelCountSchema).max(16),
      })
      .strict(),
    retention: z
      .object({
        sevenDayPct: nullablePctSchema,
        thirtyDayPct: nullablePctSchema,
        cohorts: z.array(analyticsCohortSchema).max(24),
      })
      .strict(),
    /** Profile connections, friends, games played and wins vs source records. */
    reconciliation: z
      .object({
        friendships: countSchema,
        profileConnections: countSchema,
        expectedProfileConnections: countSchema,
        profileGamesPlayed: countSchema,
        sourceGamesPlayed: countSchema,
        profileWins: countSchema,
        sourceWins: countSchema,
        mismatches: countSchema,
        ok: z.boolean(),
      })
      .strict(),
    sources: z.array(analyticsSourceStatusSchema),
  })
  .strict()
export type AdminAnalytics = z.infer<typeof adminAnalyticsSchema>
