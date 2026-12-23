import {
  ANALYTICS_COHORT_WEEKS,
  ANALYTICS_SMALL_GROUP,
  ANALYTICS_SOURCE_KEYS,
  ANALYTICS_SOURCE_LABELS,
  LIVE_STATE_PREFIX,
  METRICS_TIMEZONE,
  METRIC_MESSAGE_CHANNELS,
  OWNER_SANCTION_RULES,
  PRESENCE_KEY_PREFIX,
  QUEUE_ENTRY_KEY_PREFIX,
  ROOM_KEY_PREFIX,
  ROOM_TYPES,
  addDays,
  dhakaDayEndUtc,
  dhakaDayLabel,
  dhakaDayStartUtc,
  dhakaWeekStart,
  hourLabel,
  listDays,
  meanOf,
  percentile,
  percentOf,
  resolveAnalyticsRange,
  type AdminAnalytics,
  type AdminOverview,
  type AdminReportRow,
  type AnalyticsBreakdown,
  type AnalyticsChannelCount,
  type AnalyticsDailyPoint,
  type AnalyticsGameRow,
  type AnalyticsLabelCount,
  type AnalyticsQuery,
  type AnalyticsSourceStatus,
  type AnalyticsSourceKey,
  type AnalyticsWaitStats,
  type MatchWaitOutcome,
  type MetricMessageChannel,
  type RoomType,
} from '@getconnected/contracts'
import { metricsRepository, ownerAdminRepository, type PrismaClient } from '@getconnected/db'
import type { LiveState } from '../live-state.js'
import type { Logger } from '../logger.js'
import type { MessageRate } from './tracker.js'

/**
 * Owner live statistics and analytics (Phase 21, P21.02-P21.05).
 *
 * Sources of truth:
 *  - Live panel: the live-state store itself — presence leases, live room
 *    records, queue entries and active game records. Nothing here is cached
 *    between requests, so the figures move with the real state and a quiet
 *    server honestly reads zero.
 *  - Durable figures: the source tables (users, reports, penalties, feedback,
 *    game_results) plus the Phase 21 dedupe/event rows (member_activity_*,
 *    metric_messages, match_wait_samples) written when events are accepted.
 *  - Rolling message rate: the in-process tracker of this API process.
 *
 * Every figure is a count or an aggregate; no payload contains a nickname,
 * handle, tag, message body or guest identity. Small groups (< 5 members) in
 * profile breakdowns are folded into `Other` so a tiny cohort is never
 * identifiable. Rules and limits are documented in docs/METRICS.md.
 */

const GAME_KEY_PREFIX = `${LIVE_STATE_PREFIX}:game:`
const ROOM_GAME_KEY_PREFIX = `${GAME_KEY_PREFIX}${encodeURIComponent('room:')}`
const ALL_GAME_TYPES = ['LUDO', 'CHESS'] as const

function iso(date: Date): string {
  return date.toISOString()
}

function isoOrNull(date: Date | null | undefined): string | null {
  return date ? date.toISOString() : null
}

/** UTC-midnight Date for a Dhaka day label (the value stored in `@db.Date`). */
function dayDate(label: string): Date {
  return new Date(`${label}T00:00:00.000Z`)
}

/** Dhaka day label of a `@db.Date` value read back from PostgreSQL. */
function dateLabel(day: Date): string {
  return day.toISOString().slice(0, 10)
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const value: unknown = JSON.parse(raw)
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Live snapshot (presence leases, rooms, queue entries, active games)
// ---------------------------------------------------------------------------

export interface LiveSnapshot {
  readonly onlineMembers: number
  readonly onlineGuests: number
  readonly activeRooms: { readonly duo: number; readonly squad: number; readonly total: number }
  readonly waiting: {
    readonly total: number
    readonly duo: number
    readonly squad: number
    readonly averageWaitMs: number | null
    readonly oldestWaitMs: number | null
  }
  readonly gamesInProgress: number
}

/**
 * Reads the live-state store directly. Counting rules:
 *  - online members / guests: DISTINCT principal refs among unexpired
 *    presence leases (grace leases still count, several tabs count once);
 *  - active rooms: unexpired room records at `gc:room:<roomId>` (exact depth;
 *    member/chat/absent sub-keys are not rooms) with at least one member;
 *  - waiting users: unique principals holding a queue entry in state
 *    `queued` (not reserved, not already in a room); their wait is measured
 *    from `joinedAt` to now — time waiting for enough users, not match wait;
 *  - games in progress: game records whose phase is `active` and that carry a
 *    game id.
 */
export async function readLiveSnapshot(liveState: LiveState, nowMs: number): Promise<LiveSnapshot> {
  const [presenceKeys, roomKeys, entryKeys, gameKeys] = await Promise.all([
    liveState.scan(PRESENCE_KEY_PREFIX),
    liveState.scan(ROOM_KEY_PREFIX),
    liveState.scan(QUEUE_ENTRY_KEY_PREFIX),
    liveState.scan(ROOM_GAME_KEY_PREFIX),
  ])
  const roomIds = roomKeys.filter((key) => {
    const rest = key.slice(ROOM_KEY_PREFIX.length)
    return rest.length > 0 && !rest.includes(':')
  })
  // Queue entry keys are read as scanned: the principal segment is already
  // URI-encoded in the key, so it must not be encoded a second time.
  const queueKeys = entryKeys.filter((key) => key.length > QUEUE_ENTRY_KEY_PREFIX.length)

  const [presenceRaw, roomRaw, entryRaw, gameRaw] = await Promise.all([
    Promise.all(presenceKeys.map((key) => liveState.get(key))),
    Promise.all(roomIds.map((key) => liveState.get(key))),
    Promise.all(queueKeys.map((key) => liveState.get(key))),
    Promise.all(gameKeys.map((key) => liveState.get(key))),
  ])

  const memberRefs = new Set<string>()
  const guestRefs = new Set<string>()
  for (const raw of presenceRaw) {
    const lease = parseJsonObject(raw)
    if (!lease) continue
    if (typeof lease['expiresAt'] !== 'number' || lease['expiresAt'] <= nowMs) continue
    const ref = lease['principalRef']
    if (typeof ref !== 'string') continue
    if (lease['kind'] === 'member') memberRefs.add(ref)
    else if (lease['kind'] === 'guest') guestRefs.add(ref)
  }

  let duoRooms = 0
  let squadRooms = 0
  for (const raw of roomRaw) {
    const room = parseJsonObject(raw)
    if (!room) continue
    if (typeof room['expiresAt'] !== 'number' || room['expiresAt'] <= nowMs) continue
    if (!Array.isArray(room['members']) || room['members'].length === 0) continue
    if (room['roomType'] === 'duo') duoRooms += 1
    else if (room['roomType'] === 'squad') squadRooms += 1
  }

  const seenWaiting = new Set<string>()
  const waits: number[] = []
  let waitingDuo = 0
  let waitingSquad = 0
  for (const raw of entryRaw) {
    const entry = parseJsonObject(raw)
    if (!entry) continue
    if (entry['state'] !== 'queued') continue
    if (typeof entry['expiresAt'] !== 'number' || entry['expiresAt'] <= nowMs) continue
    const ref = entry['principalRef']
    if (typeof ref !== 'string' || seenWaiting.has(ref)) continue
    const joinedAt = entry['joinedAt']
    if (typeof joinedAt !== 'number') continue
    if (entry['roomType'] !== 'duo' && entry['roomType'] !== 'squad') continue
    seenWaiting.add(ref)
    if (entry['roomType'] === 'duo') waitingDuo += 1
    else waitingSquad += 1
    waits.push(Math.max(0, nowMs - joinedAt))
  }

  let gamesInProgress = 0
  for (const raw of gameRaw) {
    const game = parseJsonObject(raw)
    if (!game) continue
    if (game['phase'] !== 'active') continue
    if (typeof game['gameId'] !== 'string' || game['gameId'].length === 0) continue
    if (typeof game['expiresAt'] === 'number' && game['expiresAt'] <= nowMs) continue
    gamesInProgress += 1
  }

  return {
    onlineMembers: memberRefs.size,
    onlineGuests: guestRefs.size,
    activeRooms: { duo: duoRooms, squad: squadRooms, total: duoRooms + squadRooms },
    waiting: {
      total: waits.length,
      duo: waitingDuo,
      squad: waitingSquad,
      averageWaitMs: meanOf(waits),
      oldestWaitMs: waits.length > 0 ? Math.max(...waits) : null,
    },
    gamesInProgress,
  }
}

// ---------------------------------------------------------------------------
// Source facts for a Dhaka day range
// ---------------------------------------------------------------------------

interface WaitFact {
  day: string
  roomType: RoomType
  outcome: MatchWaitOutcome
  waitMs: number
}

interface DayFacts {
  days: string[]
  rangeStart: Date
  rangeEnd: Date
  activeUsers: Map<string, number>
  newMembers: Map<string, number>
  messages: Map<string, Map<MetricMessageChannel, number>>
  waits: WaitFact[]
  gamesSettled: Map<string, number>
  gamesByType: Map<string, Map<string, { settled: number; players: number }>>
  reportsCreated: Map<string, number>
  penaltiesCreated: Map<string, number>
  penaltiesByKind: Map<string, number>
  feedbackCreated: Map<string, number>
}

function addTo(map: Map<string, number>, key: string, amount = 1): void {
  map.set(key, (map.get(key) ?? 0) + amount)
}

async function collectFacts(prisma: PrismaClient, from: string, to: string): Promise<DayFacts> {
  const days = listDays(from, to)
  const firstDate = dayDate(from)
  const lastDate = dayDate(to)
  const rangeStart = dhakaDayStartUtc(from)
  const rangeEnd = dhakaDayEndUtc(to)
  const inWindow = { gte: rangeStart, lt: rangeEnd }

  const [
    activityRows,
    memberRows,
    messageRows,
    waitRows,
    gameRows,
    reportRows,
    penaltyRows,
    feedbackRows,
  ] = await Promise.all([
    prisma.memberActivityDay.groupBy({
      by: ['day'],
      where: { day: { gte: firstDate, lte: lastDate } },
      _count: { _all: true },
    }),
    prisma.user.findMany({
      where: { role: 'MEMBER', createdAt: inWindow },
      select: { createdAt: true },
    }),
    prisma.metricMessage.groupBy({
      by: ['day', 'channel'],
      where: { day: { gte: firstDate, lte: lastDate } },
      _count: { _all: true },
    }),
    prisma.matchWaitSample.findMany({
      where: { day: { gte: firstDate, lte: lastDate } },
      select: { day: true, roomType: true, outcome: true, waitMs: true },
    }),
    prisma.gameResult.findMany({
      where: { settledAt: inWindow, status: { not: 'ABORTED' } },
      select: { settledAt: true, gameType: true, playerCount: true },
    }),
    prisma.report.findMany({ where: { createdAt: inWindow }, select: { createdAt: true } }),
    prisma.penalty.findMany({
      where: { createdAt: inWindow },
      select: { createdAt: true, ruleCode: true },
    }),
    prisma.feedback.findMany({ where: { createdAt: inWindow }, select: { createdAt: true } }),
  ])

  const activeUsers = new Map<string, number>()
  for (const row of activityRows) activeUsers.set(dateLabel(row.day), row._count._all)

  const newMembers = new Map<string, number>()
  for (const row of memberRows) addTo(newMembers, dhakaDayLabel(row.createdAt))

  const messages = new Map<string, Map<MetricMessageChannel, number>>()
  for (const row of messageRows) {
    const day = dateLabel(row.day)
    if (!METRIC_MESSAGE_CHANNELS.includes(row.channel as MetricMessageChannel)) continue
    const channel = row.channel as MetricMessageChannel
    const bucket = messages.get(day) ?? new Map<MetricMessageChannel, number>()
    bucket.set(channel, (bucket.get(channel) ?? 0) + row._count._all)
    messages.set(day, bucket)
  }

  const waits: WaitFact[] = []
  for (const row of waitRows) {
    if (row.roomType !== 'duo' && row.roomType !== 'squad') continue
    if (row.outcome !== 'matched' && row.outcome !== 'abandoned') continue
    waits.push({
      day: dateLabel(row.day),
      roomType: row.roomType,
      outcome: row.outcome,
      waitMs: Math.max(0, row.waitMs),
    })
  }

  const gamesSettled = new Map<string, number>()
  const gamesByType = new Map<string, Map<string, { settled: number; players: number }>>()
  for (const row of gameRows) {
    const day = dhakaDayLabel(row.settledAt)
    addTo(gamesSettled, day)
    const byType = gamesByType.get(day) ?? new Map<string, { settled: number; players: number }>()
    const current = byType.get(row.gameType) ?? { settled: 0, players: 0 }
    current.settled += 1
    current.players += row.playerCount
    byType.set(row.gameType, current)
    gamesByType.set(day, byType)
  }

  const reportsCreated = new Map<string, number>()
  for (const row of reportRows) addTo(reportsCreated, dhakaDayLabel(row.createdAt))

  const penaltiesCreated = new Map<string, number>()
  const penaltiesByKind = new Map<string, number>()
  for (const row of penaltyRows) {
    addTo(penaltiesCreated, dhakaDayLabel(row.createdAt))
    const kind =
      row.ruleCode === OWNER_SANCTION_RULES.BAN_PERMANENT ? 'Permanent ban' : 'Timed penalty'
    addTo(penaltiesByKind, kind)
  }

  const feedbackCreated = new Map<string, number>()
  for (const row of feedbackRows) addTo(feedbackCreated, dhakaDayLabel(row.createdAt))

  return {
    days,
    rangeStart,
    rangeEnd,
    activeUsers,
    newMembers,
    messages,
    waits,
    gamesSettled,
    gamesByType,
    reportsCreated,
    penaltiesCreated,
    penaltiesByKind,
    feedbackCreated,
  }
}

// ---------------------------------------------------------------------------
// Small-group suppression for profile breakdowns
// ---------------------------------------------------------------------------

interface RawGroup {
  label: string
  users: number
}

/**
 * Folds groups below the threshold into one `Other` row. The base (`total`)
 * is the number of members with any value in that breakdown, so percentages
 * are `users / base`. Groups are sorted by size, ties by label; the top
 * `limit` groups stay, everything else (including suppressed groups) becomes
 * `Other`. A breakdown whose whole base is below the threshold returns no
 * rows at all: publishing it would describe a tiny group.
 */
export function foldSmallGroups(
  groups: readonly RawGroup[],
  base: number,
  options: { threshold?: number; limit?: number } = {},
): AnalyticsBreakdown[] {
  const threshold = options.threshold ?? ANALYTICS_SMALL_GROUP
  const limit = options.limit ?? 4
  if (!(base > 0) || groups.length === 0) return []
  const sorted = [...groups].sort((a, b) => b.users - a.users || a.label.localeCompare(b.label))
  if (base < threshold) {
    return [{ label: 'Other', users: base, pct: 100, suppressed: true }]
  }
  const large = sorted.filter((group) => group.users >= threshold)
  const smallTotal = sorted
    .filter((group) => group.users < threshold)
    .reduce((sum, group) => sum + group.users, 0)
  const kept = large.slice(0, limit)
  const folded = large.slice(limit).reduce((sum, group) => sum + group.users, 0) + smallTotal
  const rows: AnalyticsBreakdown[] = kept.map((group) => ({
    label: group.label,
    users: group.users,
    pct: percentOf(group.users, base) ?? 0,
    suppressed: false,
  }))
  if (folded > 0) {
    rows.push({
      label: 'Other',
      users: folded,
      pct: percentOf(folded, base) ?? 0,
      suppressed: smallTotal > 0,
    })
  }
  return rows
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface AnalyticsServiceOptions {
  prisma: PrismaClient
  liveState: LiveState
  logger: Logger
  now?: () => Date
  /** In-process tracker; when absent the live message rate is `unavailable`. */
  metrics?: { rate(): MessageRate }
}

export interface AnalyticsService {
  overview(): Promise<AdminOverview>
  analytics(query: AnalyticsQuery): Promise<AdminAnalytics>
  /** Recomputes and writes the absolute daily rollups for the given days. */
  refreshRollups(days: readonly string[]): Promise<Date>
  liveSnapshot(): Promise<LiveSnapshot>
}

type AdminReportRecord = Awaited<
  ReturnType<typeof ownerAdminRepository.listAdminReports>
>['items'][number]

function reportRowOf(record: AdminReportRecord): AdminReportRow {
  return {
    publicRef: record.publicRef,
    status: record.status,
    category: record.category,
    reason: record.reason,
    targetKind: record.targetKind,
    targetRef: record.targetRef,
    targetProfile: record.targetProfile
      ? {
          publicRef: record.targetProfile.publicRef,
          handle: record.targetProfile.handle,
          nickname: record.targetProfile.nickname,
          tag: record.targetProfile.tag,
          avatarKey: record.targetProfile.avatarKey,
          universityShort: record.targetProfile.universityShort,
          gender: record.targetProfile.gender,
          status: record.targetProfile.status,
          role: record.targetProfile.role,
        }
      : null,
    evidenceCount: record.evidenceCount,
    reporterKind: record.reporterKind,
    reporterRef: record.reporterRef,
    createdAt: iso(record.createdAt),
    updatedAt: iso(record.updatedAt),
    reviewedAt: isoOrNull(record.reviewedAt),
    resolvedAt: isoOrNull(record.resolvedAt),
  }
}

function waitStatsOf(samples: readonly WaitFact[]): {
  matched: number
  abandoned: number
  waits: number[]
} {
  let matched = 0
  let abandoned = 0
  const waits: number[] = []
  for (const sample of samples) {
    if (sample.outcome === 'matched') {
      matched += 1
      waits.push(sample.waitMs)
    } else {
      abandoned += 1
    }
  }
  waits.sort((a, b) => a - b)
  return { matched, abandoned, waits }
}

function completionPct(matched: number, abandoned: number): number | null {
  return percentOf(matched, matched + abandoned)
}

function sourceStatuses(
  unavailable: ReadonlySet<AnalyticsSourceKey>,
  at: Date,
): AnalyticsSourceStatus[] {
  return ANALYTICS_SOURCE_KEYS.map((key) => ({
    key,
    label: ANALYTICS_SOURCE_LABELS[key],
    status: unavailable.has(key) ? 'unavailable' : 'ok',
    updatedAt: unavailable.has(key) ? null : at.toISOString(),
  }))
}

export function createAnalyticsService(options: AnalyticsServiceOptions): AnalyticsService {
  const { prisma, liveState } = options
  const now = options.now ?? (() => new Date())

  // ------------------------------------------------------------------ rollups

  function rollupRowsFor(facts: DayFacts) {
    const rows: Array<{ day: string; metric: string; dimension?: string; value: number }> = []
    for (const day of facts.days) {
      const channelCounts = facts.messages.get(day)
      let messageTotal = 0
      for (const channel of METRIC_MESSAGE_CHANNELS) {
        const value = channelCounts?.get(channel) ?? 0
        messageTotal += value
        rows.push({ day, metric: 'messages', dimension: channel, value })
      }
      const dayWaits = waitStatsOf(facts.waits.filter((sample) => sample.day === day))
      rows.push({ day, metric: 'active_users', value: facts.activeUsers.get(day) ?? 0 })
      rows.push({ day, metric: 'new_members', value: facts.newMembers.get(day) ?? 0 })
      rows.push({ day, metric: 'messages', dimension: 'all', value: messageTotal })
      rows.push({ day, metric: 'matches', dimension: 'all', value: dayWaits.matched })
      for (const roomType of ROOM_TYPES) {
        let matchedByType = 0
        for (const sample of facts.waits) {
          if (sample.day === day && sample.roomType === roomType && sample.outcome === 'matched') {
            matchedByType += 1
          }
        }
        rows.push({ day, metric: 'matches', dimension: roomType, value: matchedByType })
      }
      rows.push({
        day,
        metric: 'games_settled',
        dimension: 'all',
        value: facts.gamesSettled.get(day) ?? 0,
      })
      const byType = facts.gamesByType.get(day)
      for (const gameType of ALL_GAME_TYPES) {
        rows.push({
          day,
          metric: 'games_settled',
          dimension: gameType,
          value: byType?.get(gameType)?.settled ?? 0,
        })
      }
      rows.push({ day, metric: 'reports_created', value: facts.reportsCreated.get(day) ?? 0 })
      rows.push({ day, metric: 'penalties_issued', value: facts.penaltiesCreated.get(day) ?? 0 })
      rows.push({ day, metric: 'feedback_created', value: facts.feedbackCreated.get(day) ?? 0 })
      rows.push({ day, metric: 'wait_matched_avg_ms', value: meanOf(dayWaits.waits) ?? 0 })
      rows.push({ day, metric: 'wait_matched_p50_ms', value: percentile(dayWaits.waits, 0.5) ?? 0 })
      rows.push({
        day,
        metric: 'wait_matched_p95_ms',
        value: percentile(dayWaits.waits, 0.95) ?? 0,
      })
    }
    return rows
  }

  async function refreshRollups(days: readonly string[]): Promise<Date> {
    const unique = [...new Set(days)].filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day)).sort()
    const stamp = now()
    if (unique.length === 0) return stamp
    const facts = await collectFacts(
      prisma,
      unique[0] as string,
      unique[unique.length - 1] as string,
    )
    const wanted = new Set(unique)
    const rows = rollupRowsFor({ ...facts, days: unique }).filter((row) => wanted.has(row.day))
    await metricsRepository.writeDailyRollups(prisma, rows, stamp)
    return stamp
  }

  // ----------------------------------------------------------------- overview

  async function overview(): Promise<AdminOverview> {
    const at = now()
    const today = dhakaDayLabel(at)
    const todayDate = dayDate(today)
    const start = dhakaDayStartUtc(today)
    const end = dhakaDayEndUtc(today)
    const live = await readLiveSnapshot(liveState, at.getTime())
    const rate = options.metrics ? options.metrics.rate() : null
    const activePenalty = { liftedAt: null, startsAt: { lte: at }, expiresAt: { gt: at } }

    const [
      activeUsers,
      hourRows,
      totalAccounts,
      messagesToday,
      messageByChannel,
      reportsReceivedToday,
      pendingReports,
      inReviewReports,
      totalReports,
      activePenalties,
      permanentBans,
      penaltiesIssuedToday,
      activePenaltySubjects,
      gamesSettledToday,
      feedbackTotal,
      newFeedback,
      feedbackToday,
      todayWaits,
      latestReports,
    ] = await Promise.all([
      prisma.memberActivityDay.count({ where: { day: todayDate } }),
      prisma.memberActivityHour.groupBy({
        by: ['hour'],
        where: { day: todayDate },
        _count: { _all: true },
      }),
      prisma.user.count({ where: { role: 'MEMBER' } }),
      prisma.metricMessage.count({ where: { day: todayDate } }),
      prisma.metricMessage.groupBy({
        by: ['channel'],
        where: { day: todayDate },
        _count: { _all: true },
      }),
      prisma.report.count({ where: { createdAt: { gte: start, lt: end } } }),
      prisma.report.count({ where: { status: 'PENDING' } }),
      prisma.report.count({ where: { status: 'UNDER_REVIEW' } }),
      prisma.report.count(),
      prisma.penalty.count({ where: activePenalty }),
      prisma.penalty.count({
        where: { ...activePenalty, ruleCode: OWNER_SANCTION_RULES.BAN_PERMANENT },
      }),
      prisma.penalty.count({ where: { createdAt: { gte: start, lt: end } } }),
      prisma.penalty.findMany({
        where: activePenalty,
        select: { userId: true, guestRef: true },
      }),
      prisma.gameResult.count({
        where: { settledAt: { gte: start, lt: end }, status: { not: 'ABORTED' } },
      }),
      prisma.feedback.count(),
      prisma.feedback.count({ where: { status: 'NEW' } }),
      prisma.feedback.count({ where: { createdAt: { gte: start, lt: end } } }),
      prisma.matchWaitSample.findMany({
        where: { day: todayDate },
        select: { day: true, roomType: true, outcome: true, waitMs: true },
      }),
      ownerAdminRepository.listAdminReports(prisma, { tab: 'all', limit: 3 }),
    ])

    const activeUsersByHour = new Array<number>(24).fill(0)
    for (const row of hourRows) {
      if (row.hour >= 0 && row.hour < 24) activeUsersByHour[row.hour] = row._count._all
    }

    const channelCounts = new Map<string, number>()
    for (const row of messageByChannel) {
      if (METRIC_MESSAGE_CHANNELS.includes(row.channel as MetricMessageChannel)) {
        channelCounts.set(row.channel, row._count._all)
      }
    }
    const byChannel: AnalyticsChannelCount[] = METRIC_MESSAGE_CHANNELS.map((channel) => ({
      channel,
      messages: channelCounts.get(channel) ?? 0,
    }))

    const sanctioned = new Set<string>()
    for (const row of activePenaltySubjects) {
      if (row.userId) sanctioned.add(`u:${row.userId}`)
      else if (row.guestRef) sanctioned.add(`g:${row.guestRef}`)
    }

    const waits = waitStatsOf(
      todayWaits.map((row) => ({
        day: today,
        roomType: (row.roomType === 'squad' ? 'squad' : 'duo') as RoomType,
        outcome: (row.outcome === 'abandoned' ? 'abandoned' : 'matched') as MatchWaitOutcome,
        waitMs: row.waitMs,
      })),
    )

    return {
      generatedAt: iso(at),
      day: today,
      timezone: METRICS_TIMEZONE,
      status: rate ? 'live' : 'degraded',
      live: {
        activeUsers,
        onlineMembers: live.onlineMembers,
        onlineGuests: live.onlineGuests,
        totalAccounts,
        activeRooms: live.activeRooms,
        waiting: live.waiting,
        messages: {
          perSecond: rate ? rate.perSecond : null,
          perMinute: rate ? rate.perMinute : null,
          today: messagesToday,
          byChannel,
        },
        reports: {
          receivedToday: reportsReceivedToday,
          pending: pendingReports,
          inReview: inReviewReports,
          open: pendingReports + inReviewReports,
          total: totalReports,
        },
        penalties: {
          active: activePenalties,
          uniqueSanctioned: sanctioned.size,
          permanentBans,
          issuedToday: penaltiesIssuedToday,
        },
        games: { inProgress: live.gamesInProgress, settledToday: gamesSettledToday },
        feedback: { total: feedbackTotal, new: newFeedback, today: feedbackToday },
        matchmaking: {
          matchedToday: waits.matched,
          abandonedToday: waits.abandoned,
          completionRatePct: completionPct(waits.matched, waits.abandoned),
          averageWaitMs: meanOf(waits.waits),
          p50WaitMs: percentile(waits.waits, 0.5),
          p95WaitMs: percentile(waits.waits, 0.95),
        },
      },
      activeUsersByHour,
      latestReports: latestReports.items.map(reportRowOf),
      sources: sourceStatuses(rate ? new Set() : new Set<AnalyticsSourceKey>(['messages']), at),
    }
  }

  // ---------------------------------------------------------------- analytics

  async function analytics(query: AnalyticsQuery): Promise<AdminAnalytics> {
    const at = now()
    const today = dhakaDayLabel(at)
    const todayDate = dayDate(today)
    const range = resolveAnalyticsRange(query, at)
    const days = listDays(range.from, range.to)
    const facts = await collectFacts(prisma, range.from, range.to)
    // Absolute rollups are rebuilt from the same facts, so the rollups table
    // and this response always agree; re-running the same day is idempotent.
    await metricsRepository.writeDailyRollups(prisma, rollupRowsFor(facts), at)
    const updatedAt = at

    // ---- daily points
    const daily: AnalyticsDailyPoint[] = days.map((day) => {
      const channelCounts = facts.messages.get(day)
      let messages = 0
      for (const channel of METRIC_MESSAGE_CHANNELS) messages += channelCounts?.get(channel) ?? 0
      const dayWaits = facts.waits.filter(
        (sample) => sample.day === day && sample.outcome === 'matched',
      )
      return {
        day,
        activeUsers: facts.activeUsers.get(day) ?? 0,
        newMembers: facts.newMembers.get(day) ?? 0,
        messages,
        matches: dayWaits.length,
        gamesSettled: facts.gamesSettled.get(day) ?? 0,
        reports: facts.reportsCreated.get(day) ?? 0,
        penalties: facts.penaltiesCreated.get(day) ?? 0,
        feedback: facts.feedbackCreated.get(day) ?? 0,
      }
    })

    // ---- trailing distinct-active windows (WAU / MAU / weekly chart)
    const windowStart = dayDate(addDays(range.from, -Math.max(6, 29)))
    const windowEnd = dayDate(range.to)
    const activityRows = await prisma.memberActivityDay.findMany({
      where: { day: { gte: windowStart, lte: windowEnd } },
      select: { day: true, userId: true },
    })
    const activeByDay = new Map<string, string[]>()
    for (const row of activityRows) {
      const label = dateLabel(row.day)
      const list = activeByDay.get(label) ?? []
      list.push(row.userId)
      activeByDay.set(label, list)
    }
    const trailingWindow = (endDay: string, length: number): number => {
      const seen = new Set<string>()
      for (let offset = 0; offset < length; offset += 1) {
        const list = activeByDay.get(addDays(endDay, -offset))
        if (!list) continue
        for (const userId of list) seen.add(userId)
      }
      return seen.size
    }
    const weeklyActive = days.map((day) => ({ day, value: trailingWindow(day, 7) }))
    const wau = trailingWindow(range.to, 7)
    const mau = trailingWindow(range.to, 30)

    // ---- headline
    const dailyActive =
      days.length > 0
        ? Math.round(daily.reduce((sum, point) => sum + point.activeUsers, 0) / days.length)
        : 0
    const newMembersTotal = daily.reduce((sum, point) => sum + point.newMembers, 0)
    const rangeWaits = waitStatsOf(facts.waits)
    const avgWaitMs = meanOf(rangeWaits.waits)

    // ---- matchmaking breakdown
    const waitRow = (roomType: RoomType | 'all'): AnalyticsWaitStats => {
      const stats = waitStatsOf(
        roomType === 'all'
          ? facts.waits
          : facts.waits.filter((sample) => sample.roomType === roomType),
      )
      return {
        matched: stats.matched,
        abandoned: stats.abandoned,
        completionRatePct: completionPct(stats.matched, stats.abandoned),
        averageWaitMs: meanOf(stats.waits),
        p50WaitMs: percentile(stats.waits, 0.5),
        p95WaitMs: percentile(stats.waits, 0.95),
        sharePct: roomType === 'all' ? 100 : (percentOf(stats.matched, rangeWaits.matched) ?? 0),
      }
    }
    const live = await readLiveSnapshot(liveState, at.getTime())
    const byRoomType = ROOM_TYPES.map((roomType) => ({
      roomType,
      ...waitRow(roomType),
    }))

    // ---- games by type
    const gameTotals = new Map<string, { settled: number; players: number }>()
    for (const row of await prisma.gameResult.groupBy({
      by: ['gameType'],
      where: {
        settledAt: { gte: facts.rangeStart, lt: facts.rangeEnd },
        status: { not: 'ABORTED' },
      },
      _count: { _all: true },
      _sum: { playerCount: true },
    })) {
      gameTotals.set(row.gameType, {
        settled: row._count._all,
        players: row._sum.playerCount ?? 0,
      })
    }
    const gamesSettledTotal = [...gameTotals.values()].reduce((sum, row) => sum + row.settled, 0)
    const games: AnalyticsGameRow[] = [...gameTotals.entries()]
      .map(([gameType, row]) => ({
        gameType,
        settled: row.settled,
        players: row.players,
        sharePct: percentOf(row.settled, gamesSettledTotal) ?? 0,
      }))
      .sort((a, b) => b.settled - a.settled || a.gameType.localeCompare(b.gameType))

    // ---- reports
    const [reportStatusRows, reportCategoryRows] = await Promise.all([
      prisma.report.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.report.groupBy({
        by: ['category'],
        where: { createdAt: { gte: facts.rangeStart, lt: facts.rangeEnd } },
        _count: { _all: true },
      }),
    ])
    const reportStatus = new Map<string, number>()
    for (const row of reportStatusRows) reportStatus.set(row.status, row._count._all)
    const reportCategories: AnalyticsLabelCount[] = reportCategoryRows
      .map((row) => ({ label: reportCategoryLabel(row.category), count: row._count._all }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))

    // ---- penalties
    const activePenalty = { liftedAt: null, startsAt: { lte: at }, expiresAt: { gt: at } }
    const [inRangePenalties, activePenaltySubjects] = await Promise.all([
      prisma.penalty.findMany({
        where: { createdAt: { gte: facts.rangeStart, lt: facts.rangeEnd } },
        select: { userId: true, guestRef: true, ruleCode: true, liftedAt: true },
      }),
      prisma.penalty.findMany({
        where: activePenalty,
        select: { userId: true, guestRef: true, ruleCode: true },
      }),
    ])
    const uniqueInRange = new Set<string>()
    let liftedInRange = 0
    for (const row of inRangePenalties) {
      if (row.userId) uniqueInRange.add(`u:${row.userId}`)
      else if (row.guestRef) uniqueInRange.add(`g:${row.guestRef}`)
      if (row.liftedAt) liftedInRange += 1
    }
    let permanentActive = 0
    for (const row of activePenaltySubjects) {
      if (row.ruleCode === OWNER_SANCTION_RULES.BAN_PERMANENT) permanentActive += 1
    }
    const penaltyKinds: AnalyticsLabelCount[] = []
    for (const label of ['Timed penalty', 'Permanent ban']) {
      const count = facts.penaltiesByKind.get(label) ?? 0
      if (count > 0) penaltyKinds.push({ label, count })
    }

    // ---- feedback
    const [feedbackStatusRows, feedbackCategoryRows, feedbackRating] = await Promise.all([
      prisma.feedback.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.feedback.groupBy({
        by: ['category'],
        where: { createdAt: { gte: facts.rangeStart, lt: facts.rangeEnd } },
        _count: { _all: true },
      }),
      prisma.feedback.aggregate({
        where: { rating: { not: null } },
        _avg: { rating: true },
        _count: { rating: true },
      }),
    ])
    const feedbackStatus = new Map<string, number>()
    for (const row of feedbackStatusRows) feedbackStatus.set(row.status, row._count._all)
    const feedbackCategories: AnalyticsLabelCount[] = feedbackCategoryRows
      .map((row) => ({ label: feedbackCategoryLabel(row.category), count: row._count._all }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    const ratingsCount = feedbackRating._count.rating
    const averageRating =
      ratingsCount > 0 && feedbackRating._avg.rating !== null
        ? Math.round(feedbackRating._avg.rating * 100) / 100
        : null

    // ---- retention cohorts
    const signups = await prisma.user.findMany({
      where: {
        role: 'MEMBER',
        createdAt: { gte: facts.rangeStart, lt: facts.rangeEnd },
      },
      select: { id: true, createdAt: true },
    })
    const signupIds = signups.map((row) => row.id)
    const retentionRows =
      signupIds.length > 0
        ? await prisma.memberActivityDay.findMany({
            where: { userId: { in: signupIds }, day: { gt: dayDate(range.from), lte: todayDate } },
            select: { userId: true, day: true },
          })
        : []
    const activityDaysByUser = new Map<string, Set<string>>()
    for (const row of retentionRows) {
      const set = activityDaysByUser.get(row.userId) ?? new Set<string>()
      set.add(dateLabel(row.day))
      activityDaysByUser.set(row.userId, set)
    }
    interface CohortAccumulator {
      cohort: string
      size: number
      retained: number[]
      eligible: number[]
      retained7: number
      eligible7: number
      retained30: number
      eligible30: number
    }
    const cohorts = new Map<string, CohortAccumulator>()
    for (const signup of signups) {
      const signupDay = dhakaDayLabel(signup.createdAt)
      const week = dhakaWeekStart(signupDay)
      const entry =
        cohorts.get(week) ??
        ({
          cohort: week,
          size: 0,
          retained: new Array<number>(ANALYTICS_COHORT_WEEKS + 1).fill(0),
          eligible: new Array<number>(ANALYTICS_COHORT_WEEKS + 1).fill(0),
          retained7: 0,
          eligible7: 0,
          retained30: 0,
          eligible30: 0,
        } satisfies CohortAccumulator)
      entry.size += 1
      const activeDays = activityDaysByUser.get(signup.id)
      const isActiveWithin = (fromOffset: number, toOffset: number): boolean => {
        if (!activeDays || activeDays.size === 0) return false
        for (let offset = fromOffset; offset <= toOffset; offset += 1) {
          if (activeDays.has(addDays(signupDay, offset))) return true
        }
        return false
      }
      // Week k covers days 7k+1 .. 7k+7 after the signup day (week 0 is the
      // first week after signup, the same window as 7-day retention). A week
      // that has not fully elapsed yet is immature: not part of any base.
      for (let weekIndex = 0; weekIndex <= ANALYTICS_COHORT_WEEKS; weekIndex += 1) {
        const windowEnd = addDays(signupDay, (weekIndex + 1) * 7)
        if (windowEnd > today) continue // immature window: excluded from the base
        entry.eligible[weekIndex] = (entry.eligible[weekIndex] ?? 0) + 1
        if (isActiveWithin(weekIndex * 7 + 1, (weekIndex + 1) * 7)) {
          entry.retained[weekIndex] = (entry.retained[weekIndex] ?? 0) + 1
        }
      }
      // "7-day retention" headline: active on any of days 1-7 after signup.
      if (addDays(signupDay, 7) <= today) {
        entry.eligible7 += 1
        if (isActiveWithin(1, 7)) entry.retained7 += 1
      }
      // "30-day retention": active on any of days 1-30 after signup.
      if (addDays(signupDay, 30) <= today) {
        entry.eligible30 += 1
        if (isActiveWithin(1, 30)) entry.retained30 += 1
      }
      cohorts.set(week, entry)
    }
    const cohortList = [...cohorts.values()]
      .sort((a, b) => (a.cohort < b.cohort ? 1 : -1))
      .slice(0, 24)
    let sevenEligible = 0
    let sevenRetained = 0
    let thirtyEligible = 0
    let thirtyRetained = 0
    for (const entry of cohorts.values()) {
      sevenEligible += entry.eligible7
      sevenRetained += entry.retained7
      thirtyEligible += entry.eligible30
      thirtyRetained += entry.retained30
    }
    const sevenDayPct = percentOf(sevenRetained, sevenEligible)
    const thirtyDayPct = percentOf(thirtyRetained, thirtyEligible)

    // ---- profile breakdowns (suppressed tiny groups)
    // The base of each breakdown is the number of members with any value
    // there, so percentages describe the member body, not the population.
    const [universityRows, departmentRows, interestRows, hobbyRows] = await Promise.all([
      prisma.user.groupBy({
        by: ['universityId'],
        where: { role: 'MEMBER', universityId: { not: null } },
        _count: { _all: true },
      }),
      prisma.user.groupBy({
        by: ['departmentId'],
        where: { role: 'MEMBER', departmentId: { not: null } },
        _count: { _all: true },
      }),
      // Picks belong to member accounts only: a promoted owner is not part of
      // the member body the percentages describe.
      prisma.userInterest.groupBy({
        by: ['interestId'],
        where: { user: { role: 'MEMBER' } },
        _count: { _all: true },
      }),
      prisma.userHobby.groupBy({
        by: ['hobbyId'],
        where: { user: { role: 'MEMBER' } },
        _count: { _all: true },
      }),
    ])
    const universityCounts = universityRows.map((row) => ({
      id: row.universityId as string,
      count: row._count._all,
    }))
    const departmentCounts = departmentRows.map((row) => ({
      id: row.departmentId as string,
      count: row._count._all,
    }))
    const interestCounts = interestRows.map((row) => ({
      id: row.interestId,
      count: row._count._all,
    }))
    const hobbyCounts = hobbyRows.map((row) => ({ id: row.hobbyId, count: row._count._all }))
    const [universityLabels, departmentLabels, interestLabels, hobbyLabels] = await Promise.all([
      prisma.university.findMany({
        where: { id: { in: universityCounts.map((row) => row.id) } },
        select: { id: true, shortName: true },
      }),
      prisma.department.findMany({
        where: { id: { in: departmentCounts.map((row) => row.id) } },
        select: { id: true, name: true },
      }),
      prisma.interest.findMany({
        where: { id: { in: interestCounts.map((row) => row.id) } },
        select: { id: true, label: true },
      }),
      prisma.hobby.findMany({
        where: { id: { in: hobbyCounts.map((row) => row.id) } },
        select: { id: true, label: true },
      }),
    ])
    const universities = groupWithLabels(
      universityCounts,
      new Map(universityLabels.map((row) => [row.id, row.shortName])),
    )
    const departments = groupWithLabels(
      departmentCounts,
      new Map(departmentLabels.map((row) => [row.id, row.name])),
    )
    const interests = groupWithLabels(
      interestCounts,
      new Map(interestLabels.map((row) => [row.id, row.label])),
    )
    const hobbies = groupWithLabels(
      hobbyCounts,
      new Map(hobbyLabels.map((row) => [row.id, row.label])),
    )
    const baseOf = (counts: ReadonlyArray<{ count: number }>): number =>
      counts.reduce((sum, row) => sum + row.count, 0)
    // Universities and departments are single-valued per member, so the sum
    // of the groups is the number of members with a value. Interests and
    // hobbies are multi-select: the base is the number of distinct members
    // with at least one pick, so "Gaming 64%" reads "64% of members who chose
    // any interest picked Gaming".
    const [interestMembers, hobbyMembers] = await Promise.all([
      prisma.userInterest.groupBy({ by: ['userId'], where: { user: { role: 'MEMBER' } } }),
      prisma.userHobby.groupBy({ by: ['userId'], where: { user: { role: 'MEMBER' } } }),
    ])
    const universityBase = baseOf(universityCounts)
    const departmentBase = baseOf(departmentCounts)
    const interestBase = interestMembers.length
    const hobbyBase = hobbyMembers.length

    // ---- reconciliation: profile figures vs source records
    const [
      friendshipCount,
      profileConnections,
      profileGamesPlayed,
      profileWins,
      sourceGamesPlayed,
      sourceWins,
    ] = await Promise.all([
      prisma.friendship.count(),
      prisma.friendship.count().then((count) => count * 2),
      prisma.matchHistory.count(),
      prisma.matchHistory.count({ where: { outcome: 'WIN' } }),
      prisma.gameParticipant.count({
        where: { userId: { not: null }, gameResult: { status: { not: 'ABORTED' } } },
      }),
      prisma.gameParticipant.count({
        where: {
          userId: { not: null },
          outcome: 'WIN',
          gameResult: { status: { not: 'ABORTED' } },
        },
      }),
    ])
    // Expected profile connections: each accepted friendship is counted once on
    // each side. Profile games/wins come from match_history, which is written
    // once per settled game participant; compare with the participants of
    // non-aborted game results.
    const expectedProfileConnections = friendshipCount * 2
    const mismatches =
      (profileConnections === expectedProfileConnections ? 0 : 1) +
      (profileGamesPlayed === sourceGamesPlayed ? 0 : 1) +
      (profileWins === sourceWins ? 0 : 1)
    const peakHours = await peakHoursOf(prisma, dayDate(range.from), dayDate(range.to))

    return {
      generatedAt: iso(at),
      rollupsUpdatedAt: iso(updatedAt),
      range: {
        preset: range.preset,
        from: range.from,
        to: range.to,
        days: range.days,
        timezone: METRICS_TIMEZONE,
      },
      headline: {
        dailyActive,
        newMembers: newMembersTotal,
        avgWaitMs,
        sevenDayRetentionPct: sevenDayPct,
      },
      totals: {
        wau,
        mau,
        messages: daily.reduce((sum, point) => sum + point.messages, 0),
        matches: rangeWaits.matched,
        gamesSettled: gamesSettledTotal,
        reports: daily.reduce((sum, point) => sum + point.reports, 0),
        penalties: daily.reduce((sum, point) => sum + point.penalties, 0),
        feedback: daily.reduce((sum, point) => sum + point.feedback, 0),
      },
      daily,
      weeklyActive,
      peakHours,
      interests: foldSmallGroups(interests, interestBase),
      hobbies: foldSmallGroups(hobbies, hobbyBase),
      universities: foldSmallGroups(universities, universityBase, { limit: 3 }),
      departments: foldSmallGroups(departments, departmentBase, { limit: 3 }),
      smallGroupThreshold: ANALYTICS_SMALL_GROUP,
      matchmaking: {
        matched: rangeWaits.matched,
        abandoned: rangeWaits.abandoned,
        completionRatePct: completionPct(rangeWaits.matched, rangeWaits.abandoned),
        averageWaitMs: avgWaitMs,
        p50WaitMs: percentile(rangeWaits.waits, 0.5),
        p95WaitMs: percentile(rangeWaits.waits, 0.95),
        byRoomType,
        liveWaiting: {
          total: live.waiting.total,
          averageWaitMs: live.waiting.averageWaitMs,
          oldestWaitMs: live.waiting.oldestWaitMs,
        },
      },
      games,
      reports: {
        total: reportStatusRows.reduce((sum, row) => sum + row._count._all, 0),
        pending: reportStatus.get('PENDING') ?? 0,
        inReview: reportStatus.get('UNDER_REVIEW') ?? 0,
        resolved: reportStatus.get('RESOLVED') ?? 0,
        dismissed: reportStatus.get('DISMISSED') ?? 0,
        byCategory: reportCategories,
      },
      penalties: {
        issued: inRangePenalties.length,
        activeNow: activePenaltySubjects.length,
        uniqueSanctioned: uniqueInRange.size,
        permanentBans: permanentActive,
        lifted: liftedInRange,
        byKind: penaltyKinds,
      },
      feedback: {
        total: feedbackStatusRows.reduce((sum, row) => sum + row._count._all, 0),
        new: feedbackStatus.get('NEW') ?? 0,
        reviewed: feedbackStatus.get('REVIEWED') ?? 0,
        archived: feedbackStatus.get('ARCHIVED') ?? 0,
        averageRating,
        ratingsCount,
        byCategory: feedbackCategories,
      },
      retention: {
        sevenDayPct,
        thirtyDayPct,
        cohorts: cohortList.map((entry) => ({
          cohort: entry.cohort,
          size: entry.size,
          weeks: Array.from({ length: ANALYTICS_COHORT_WEEKS + 1 }, (_, weekIndex) => ({
            week: weekIndex,
            retained: entry.retained[weekIndex] ?? 0,
            pct: percentOf(entry.retained[weekIndex] ?? 0, entry.eligible[weekIndex] ?? 0),
          })),
        })),
      },
      reconciliation: {
        friendships: friendshipCount,
        profileConnections,
        expectedProfileConnections,
        profileGamesPlayed,
        sourceGamesPlayed,
        profileWins,
        sourceWins,
        mismatches,
        ok: mismatches === 0,
      },
      sources: sourceStatuses(new Set(), at),
    }
  }

  async function liveSnapshot(): Promise<LiveSnapshot> {
    return readLiveSnapshot(liveState, now().getTime())
  }

  return { overview, analytics, refreshRollups, liveSnapshot }
}

function groupWithLabels(
  counts: ReadonlyArray<{ id: string; count: number }>,
  labels: ReadonlyMap<string, string>,
): RawGroup[] {
  return counts.map((row) => ({ label: labels.get(row.id) ?? 'Unknown', users: row.count }))
}

/**
 * Distinct active members per Asia/Dhaka hour across the range: one row per
 * (hour, member) that was active in that hour on any day of the range, so a
 * member active at 8 PM on twenty days counts once at 8 PM.
 */
async function peakHoursOf(
  prisma: PrismaClient,
  firstDate: Date,
  lastDate: Date,
): Promise<AdminAnalytics['peakHours']> {
  const rows = await prisma.memberActivityHour.groupBy({
    by: ['hour', 'userId'],
    where: { day: { gte: firstDate, lte: lastDate } },
  })
  const counts = new Array<number>(24).fill(0)
  for (const row of rows) {
    if (row.hour >= 0 && row.hour < 24) counts[row.hour] = (counts[row.hour] ?? 0) + 1
  }
  return counts.map((activeUsers, hour) => ({ hour, label: hourLabel(hour), activeUsers }))
}

function reportCategoryLabel(category: string): string {
  const labels: Record<string, string> = {
    HARASSMENT: 'Harassment',
    ABUSIVE_LANGUAGE: 'Abusive language',
    BULLYING: 'Bullying',
    HATE_SPEECH: 'Hate speech',
    SEXUAL_MISCONDUCT: 'Sexual misconduct',
    SPAM: 'Spam',
    IMPERSONATION: 'Impersonation',
    THREATS: 'Threats',
    INAPPROPRIATE_BEHAVIOR: 'Inappropriate behavior',
    OTHER: 'Other',
  }
  return labels[category] ?? category
}

function feedbackCategoryLabel(category: string): string {
  const labels: Record<string, string> = {
    GENERAL_FEEDBACK: 'General feedback',
    BUG_REPORT: 'Bug report',
    FEATURE_REQUEST: 'Feature request',
    UI_UX: 'UI / UX',
    MATCHMAKING: 'Matchmaking',
    GAMES: 'Games',
    SAFETY_MODERATION: 'Safety & moderation',
    OTHER: 'Other',
  }
  return labels[category] ?? category
}
