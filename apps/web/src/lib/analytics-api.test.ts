import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdminAnalytics, AdminOverview } from '@getconnected/contracts'
import { adminAnalyticsQueryString, fetchAdminAnalytics, fetchAdminOverview } from '@/lib/admin-api'
import { ApiRequestError } from '@/lib/signup-api'

/**
 * Phase 21 owner statistics client: the two same-origin GET endpoints and the
 * strict schema validation of their payloads. Real authorization, counting
 * and date-range rejections are exercised in the API integration tests.
 */

const NOW = '2026-12-21T12:00:00.000Z'

function json(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response
}

interface Call {
  url: string
  method: string
}

function stubFetch(reply: (call: Call) => Response) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Call = { url: String(input), method: init?.method ?? 'GET' }
      calls.push(call)
      return reply(call)
    }),
  )
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

function overview(): AdminOverview {
  return {
    generatedAt: NOW,
    day: '2026-12-21',
    timezone: 'Asia/Dhaka',
    status: 'live',
    live: {
      activeUsers: 420,
      onlineMembers: 14,
      onlineGuests: 3,
      totalAccounts: 980,
      activeRooms: { duo: 4, squad: 2, total: 6 },
      waiting: { total: 3, duo: 2, squad: 1, averageWaitMs: 2100, oldestWaitMs: 5400 },
      messages: {
        perSecond: 7,
        perMinute: 120,
        today: 1500,
        byChannel: [
          { channel: 'room_duo', messages: 900 },
          { channel: 'room_squad', messages: 500 },
          { channel: 'dm', messages: 100 },
        ],
      },
      reports: { receivedToday: 2, pending: 1, inReview: 1, open: 2, total: 40 },
      penalties: { active: 2, uniqueSanctioned: 2, permanentBans: 0, issuedToday: 1 },
      games: { inProgress: 3, settledToday: 11 },
      feedback: { total: 20, new: 2, today: 1 },
      matchmaking: {
        matchedToday: 12,
        abandonedToday: 2,
        completionRatePct: 85.7,
        averageWaitMs: 3100,
        p50WaitMs: 2500,
        p95WaitMs: 7200,
      },
    },
    activeUsersByHour: Array.from({ length: 24 }, (_, hour) => hour * 10),
    latestReports: [],
    sources: [{ key: 'live', label: 'Live presence and rooms', status: 'ok', updatedAt: NOW }],
  }
}

function analytics(): AdminAnalytics {
  return {
    generatedAt: NOW,
    rollupsUpdatedAt: NOW,
    range: { preset: '7d', from: '2026-12-15', to: '2026-12-21', days: 7, timezone: 'Asia/Dhaka' },
    headline: { dailyActive: 400, newMembers: 20, avgWaitMs: 3100, sevenDayRetentionPct: 60 },
    totals: {
      wau: 700,
      mau: 900,
      messages: 9000,
      matches: 80,
      gamesSettled: 40,
      reports: 5,
      penalties: 3,
      feedback: 2,
    },
    daily: [
      {
        day: '2026-12-15',
        activeUsers: 390,
        newMembers: 3,
        messages: 1200,
        matches: 10,
        gamesSettled: 5,
        reports: 1,
        penalties: 0,
        feedback: 1,
      },
    ],
    weeklyActive: [
      { day: '2026-12-15', value: 650 },
      { day: '2026-12-21', value: 700 },
    ],
    peakHours: Array.from({ length: 24 }, (_, hour) => ({
      hour,
      label: `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? 'AM' : 'PM'}`,
      activeUsers: hour === 20 ? 300 : 50,
    })),
    interests: [{ label: 'Gaming', users: 250, pct: 62.5, suppressed: false }],
    hobbies: [],
    universities: [{ label: 'DU', users: 120, pct: 30, suppressed: false }],
    departments: [],
    smallGroupThreshold: 5,
    matchmaking: {
      matched: 80,
      abandoned: 8,
      completionRatePct: 90.9,
      averageWaitMs: 3100,
      p50WaitMs: 2500,
      p95WaitMs: 7200,
      byRoomType: [
        {
          roomType: 'duo',
          matched: 56,
          abandoned: 5,
          completionRatePct: 91.8,
          averageWaitMs: 2900,
          p50WaitMs: 2300,
          p95WaitMs: 6900,
          sharePct: 70,
        },
      ],
      liveWaiting: { total: 3, averageWaitMs: 2100, oldestWaitMs: 5400 },
    },
    games: [{ gameType: 'LUDO', settled: 24, players: 48, sharePct: 60 }],
    reports: { total: 40, pending: 1, inReview: 1, resolved: 30, dismissed: 8, byCategory: [] },
    penalties: {
      issued: 3,
      activeNow: 2,
      uniqueSanctioned: 2,
      permanentBans: 0,
      lifted: 1,
      byKind: [],
    },
    feedback: {
      total: 20,
      new: 2,
      reviewed: 15,
      archived: 3,
      averageRating: 4.2,
      ratingsCount: 18,
      byCategory: [],
    },
    retention: {
      sevenDayPct: 60,
      thirtyDayPct: null,
      cohorts: [
        {
          cohort: '2026-12-14',
          size: 10,
          weeks: [
            { week: 0, retained: 10, pct: 100 },
            { week: 1, retained: 6, pct: 60 },
          ],
        },
      ],
    },
    reconciliation: {
      friendships: 100,
      profileConnections: 200,
      expectedProfileConnections: 200,
      profileGamesPlayed: 40,
      sourceGamesPlayed: 40,
      profileWins: 20,
      sourceWins: 20,
      mismatches: 0,
      ok: true,
    },
    sources: [],
  }
}

describe('analytics query string', () => {
  it('keeps supported parameters and drops blanks', () => {
    expect(adminAnalyticsQueryString({ preset: '30d' })).toBe('?preset=30d')
    expect(adminAnalyticsQueryString({ from: '2026-12-01', to: '2026-12-07' })).toBe(
      '?from=2026-12-01&to=2026-12-07',
    )
    expect(adminAnalyticsQueryString({ from: '  ', to: '' })).toBe('')
  })
})

describe('owner statistics client (P21.02, P21.04)', () => {
  it('reads the live overview from the owner-only endpoint', async () => {
    const calls = stubFetch(() => json(200, overview()))
    const data = await fetchAdminOverview()
    expect(calls).toEqual([{ url: '/api/admin/overview', method: 'GET' }])
    expect(data.live.onlineMembers + data.live.onlineGuests).toBe(17)
    expect(data.status).toBe('live')
  })

  it('reads period analytics with the selected range', async () => {
    const calls = stubFetch(() => json(200, analytics()))
    const data = await fetchAdminAnalytics({ from: '2026-12-15', to: '2026-12-21' })
    expect(calls).toEqual([
      { url: '/api/admin/analytics?from=2026-12-15&to=2026-12-21', method: 'GET' },
    ])
    expect(data.range.days).toBe(7)
  })

  it('rejects a payload carrying an unexpected field (strict schema)', async () => {
    stubFetch(() => json(200, { ...overview(), messageBodies: ['never'] }))
    await expect(fetchAdminOverview()).rejects.toMatchObject({ status: 502, code: 'BAD_RESPONSE' })
    stubFetch(() => json(200, { ...analytics(), guestIds: ['never'] }))
    await expect(fetchAdminAnalytics({ preset: '7d' })).rejects.toMatchObject({
      status: 502,
      code: 'BAD_RESPONSE',
    })
  })

  it('surfaces a rejected date range as a 400 validation error', async () => {
    stubFetch(() =>
      json(400, {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Choose a range of 92 days or fewer.',
        },
      }),
    )
    await expect(fetchAdminAnalytics({ from: '2026-01-01', to: '2026-12-21' })).rejects.toSatisfy(
      (caught: unknown) => {
        return (
          caught instanceof ApiRequestError &&
          caught.status === 400 &&
          caught.message === 'Choose a range of 92 days or fewer.'
        )
      },
    )
  })

  it('keeps an unavailable snapshot honest: null rates stay null', async () => {
    const degraded = overview()
    const payload: AdminOverview = {
      ...degraded,
      status: 'degraded',
      live: {
        ...degraded.live,
        messages: { ...degraded.live.messages, perSecond: null, perMinute: null },
      },
    }
    stubFetch(() => json(200, payload))
    const data = await fetchAdminOverview()
    expect(data.status).toBe('degraded')
    expect(data.live.messages.perSecond).toBeNull()
    expect(data.live.messages.today).toBe(1500)
  })
})
