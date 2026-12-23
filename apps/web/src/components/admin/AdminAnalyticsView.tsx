'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import {
  METRICS_TIMEZONE,
  type AdminAnalytics,
  type AnalyticsBreakdown,
  type AnalyticsPreset,
} from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import {
  dhakaClock,
  dhakaDateTime,
  formatCount,
  formatDayLong,
  formatPercent,
  formatWait,
  formatWaitExact,
  gameTypeLabel,
  rangeButtonLabel,
  sampleAxisDays,
} from '@/lib/analytics-chart'
import { adminLogoutRequest, fetchAdminAnalytics, type AdminAnalyticsQuery } from '@/lib/admin-api'
import { ApiRequestError } from '@/lib/signup-api'
import { AdminAreaChart } from './AdminAreaChart'
import { AdminConsole, type AdminConsoleContext } from './AdminConsole'
import { DrillBars, DrillHit, DrillSources, DrillTable, DrillToggles } from './AdminDrill'
import { feedbackCategoryLabel } from './AdminFeedbackView'
import { reportCategoryLabel } from './AdminReportsView'
import {
  AdminDrawer,
  AdminFacts,
  AdminSection,
  AdminState,
  adminErrorMessage,
  isAdminSessionLost,
} from './AdminUi'

const PRESET_OPTIONS: readonly { key: AnalyticsPreset; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: '90d', label: 'Last 90 days' },
]

const ANALYTICS_TABS = [
  { key: 'daily', label: 'Daily activity' },
  { key: 'community', label: 'Community' },
  { key: 'matchmaking', label: 'Matchmaking' },
  { key: 'games', label: 'Games' },
  { key: 'safety', label: 'Reports & feedback' },
  { key: 'retention', label: 'Retention' },
  { key: 'sources', label: 'Data quality' },
] as const
type AnalyticsTabKey = (typeof ANALYTICS_TABS)[number]['key']

function roomTypeLabel(roomType: string): string {
  return roomType.charAt(0).toUpperCase() + roomType.slice(1)
}

/** Breakdown rows for a table: folded small groups are named as such. */
function breakdownRows(rows: readonly AnalyticsBreakdown[]): ReactNode[][] {
  return rows.map((row) => [
    row.suppressed ? `${row.label} (folded small groups)` : row.label,
    formatCount(row.users),
    formatPercent(row.pct),
  ])
}

function breakdownBars(rows: readonly AnalyticsBreakdown[], limit: number) {
  return rows.slice(0, limit).map((row) => ({
    key: row.label,
    label: row.label,
    pct: row.pct,
  }))
}

interface PeriodControlsProps {
  readonly data: AdminAnalytics
  readonly isFixture: boolean
  readonly pending: boolean
  readonly serverError: string | null
  readonly onPreset: (preset: AnalyticsPreset) => void
  readonly onCustom: (from: string, to: string) => void
}

/** Period picker at the top of the analytics drawer (presets + custom range). */
function PeriodControls({
  data,
  isFixture,
  pending,
  serverError,
  onPreset,
  onCustom,
}: PeriodControlsProps) {
  const [fromInput, setFromInput] = useState(data.range.from)
  const [toInput, setToInput] = useState(data.range.to)
  const [inputError, setInputError] = useState<string | null>(null)

  useEffect(() => {
    setFromInput(data.range.from)
    setToInput(data.range.to)
  }, [data.range.from, data.range.to, data.range.preset])

  function submitCustom(event: FormEvent) {
    event.preventDefault()
    if (isFixture) return
    const from = fromInput.trim()
    const to = toInput.trim()
    if (!from || !to) {
      setInputError('Choose both a start date and an end date.')
      return
    }
    if (from > to) {
      setInputError('The start date must be on or before the end date.')
      return
    }
    setInputError(null)
    onCustom(from, to)
  }

  const message = inputError ?? serverError

  return (
    <AdminSection title="Reporting period">
      <DrillToggles
        label="Period presets"
        options={PRESET_OPTIONS}
        value={data.range.preset === 'custom' ? '' : data.range.preset}
        onChange={(key) => {
          if (isFixture) return
          setInputError(null)
          onPreset(key as AnalyticsPreset)
        }}
      />
      <form className="admin-range" onSubmit={submitCustom}>
        <label className="admin-range__field">
          <small>From</small>
          <input
            type="date"
            className="admin-select"
            value={fromInput}
            disabled={isFixture}
            onChange={(event) => setFromInput(event.target.value)}
          />
        </label>
        <label className="admin-range__field">
          <small>To</small>
          <input
            type="date"
            className="admin-select"
            value={toInput}
            disabled={isFixture}
            onChange={(event) => setToInput(event.target.value)}
          />
        </label>
        <button type="submit" className="btn ghost sm" disabled={isFixture || pending}>
          {pending && data.range.preset === 'custom' ? 'Applying…' : 'Apply range'}
        </button>
      </form>
      {message ? (
        <p className="admin-formerror" role="alert">
          <small>{message}</small>
        </p>
      ) : null}
      <p className="admin-note">
        <small>
          {isFixture
            ? `Isolated preview fixture: the period is fixed at ${formatDayLong(data.range.from)} – ${formatDayLong(data.range.to)}. `
            : ''}
          Reporting days follow {METRICS_TIMEZONE} (UTC+6). Showing {formatDayLong(data.range.from)}{' '}
          – {formatDayLong(data.range.to)} · {data.range.days} day{data.range.days === 1 ? '' : 's'}
          .
        </small>
      </p>
    </AdminSection>
  )
}

interface AnalyticsDetailsProps {
  readonly data: AdminAnalytics
  readonly tab: AnalyticsTabKey
  readonly onTab: (key: AnalyticsTabKey) => void
  readonly isFixture: boolean
  readonly pending: boolean
  readonly periodError: string | null
  readonly onPreset: (preset: AnalyticsPreset) => void
  readonly onCustom: (from: string, to: string) => void
}

/** Drill-down behind the analytics cards: period picker + every detailed table. */
function AnalyticsDetails({
  data,
  tab,
  onTab,
  isFixture,
  pending,
  periodError,
  onPreset,
  onCustom,
}: AnalyticsDetailsProps) {
  const { headline, totals, range, matchmaking, games, reports, penalties, feedback, retention } =
    data
  const recon = data.reconciliation
  const suppressedNote = `Groups with fewer than ${data.smallGroupThreshold} members are folded into Other so a tiny group is never singled out.`

  return (
    <>
      <PeriodControls
        data={data}
        isFixture={isFixture}
        pending={pending}
        serverError={periodError}
        onPreset={onPreset}
        onCustom={onCustom}
      />

      <DrillToggles
        label="Analytics details"
        options={ANALYTICS_TABS}
        value={tab}
        onChange={onTab}
      />

      {tab === 'daily' ? (
        <>
          <AdminSection title="Headline and totals">
            <AdminFacts
              facts={[
                ['Daily active (average)', formatCount(headline.dailyActive)],
                ['New members', formatCount(headline.newMembers)],
                ['Avg. wait', formatWaitExact(headline.avgWaitMs)],
                ['7-day retention', formatPercent(headline.sevenDayRetentionPct)],
                ['Weekly active (7 days)', formatCount(totals.wau)],
                ['Monthly active (30 days)', formatCount(totals.mau)],
                ['Messages', formatCount(totals.messages)],
                ['Matches', formatCount(totals.matches)],
                ['Games settled', formatCount(totals.gamesSettled)],
                ['Reports received', formatCount(totals.reports)],
                ['Penalties issued', formatCount(totals.penalties)],
                ['Feedback received', formatCount(totals.feedback)],
              ]}
            />
            <p className="admin-note">
              <small>
                Daily active is the rounded average of the days in range. Weekly and monthly active
                are distinct active members in the 7 and 30 days ending {formatDayLong(range.to)},
                whatever period is selected.
              </small>
            </p>
          </AdminSection>

          <AdminSection title="Daily activity">
            <DrillTable
              caption="Daily activity by Asia/Dhaka reporting day"
              columns={[
                'Day',
                'Active',
                'New',
                'Messages',
                'Matches',
                'Games',
                'Reports',
                'Penalties',
                'Feedback',
              ]}
              rows={data.daily.map((point) => [
                formatDayLong(point.day),
                formatCount(point.activeUsers),
                formatCount(point.newMembers),
                formatCount(point.messages),
                formatCount(point.matches),
                formatCount(point.gamesSettled),
                formatCount(point.reports),
                formatCount(point.penalties),
                formatCount(point.feedback),
              ])}
            />
          </AdminSection>

          <AdminSection title="Weekly active users">
            <DrillTable
              caption="Distinct active members in the 7 days ending each day"
              columns={['Day', 'Weekly active members']}
              rows={data.weeklyActive.map((point) => [
                formatDayLong(point.day),
                formatCount(point.value),
              ])}
            />
            <p className="admin-note">
              <small>
                The chart plots this series. Each point counts a member once, however many days of
                the week they were active.
              </small>
            </p>
          </AdminSection>

          <AdminSection title="Peak hours">
            <DrillTable
              caption="Distinct active members by Asia/Dhaka hour across the period"
              columns={['Hour', 'Active members']}
              rows={data.peakHours.map((row) => [row.label, formatCount(row.activeUsers)])}
            />
          </AdminSection>
        </>
      ) : null}

      {tab === 'community' ? (
        <>
          <AdminSection title="Interests">
            <DrillTable
              caption="Members by interest (in the member body)"
              columns={['Interest', 'Members', 'Share']}
              rows={breakdownRows(data.interests)}
              empty="No interest picks yet."
            />
            <p className="admin-note">
              <small>
                Share is of members with at least one interest; a member can count for several
                interests. {suppressedNote}
              </small>
            </p>
          </AdminSection>
          <AdminSection title="Hobbies">
            <DrillTable
              caption="Members by hobby"
              columns={['Hobby', 'Members', 'Share']}
              rows={breakdownRows(data.hobbies)}
              empty="No hobby picks yet."
            />
          </AdminSection>
          <AdminSection title="Universities">
            <DrillTable
              caption="Members by university"
              columns={['University', 'Members', 'Share']}
              rows={breakdownRows(data.universities)}
              empty="No university data yet."
            />
          </AdminSection>
          <AdminSection title="Departments">
            <DrillTable
              caption="Members by department"
              columns={['Department', 'Members', 'Share']}
              rows={breakdownRows(data.departments)}
              empty="No department data yet."
            />
            <p className="admin-note">
              <small>
                Breakdowns describe the member body as it stands now;{' '}
                {suppressedNote.charAt(0).toLowerCase()}
                {suppressedNote.slice(1)}
              </small>
            </p>
          </AdminSection>
        </>
      ) : null}

      {tab === 'matchmaking' ? (
        <>
          <AdminSection title="Match speed">
            <AdminFacts
              facts={[
                ['Queues matched', formatCount(matchmaking.matched)],
                ['Queues abandoned', formatCount(matchmaking.abandoned)],
                ['Completion rate', formatPercent(matchmaking.completionRatePct)],
                ['Average wait', formatWaitExact(matchmaking.averageWaitMs)],
                ['p50 (median) wait', formatWaitExact(matchmaking.p50WaitMs)],
                ['p95 wait', formatWaitExact(matchmaking.p95WaitMs)],
              ]}
            />
            <p className="admin-note">
              <small>
                Wait is measured from joining the queue to room assignment and only finished,
                matched queues produce a sample. Abandoned queues count toward the completion rate.
                With no samples a wait figure is a dash, never zero.
              </small>
            </p>
          </AdminSection>
          <AdminSection title="By room type">
            <DrillTable
              caption="Matchmaking by room type"
              columns={[
                'Room type',
                'Matched',
                'Abandoned',
                'Completion',
                'Avg wait',
                'p50',
                'p95',
                'Share',
              ]}
              rows={matchmaking.byRoomType.map((row) => [
                roomTypeLabel(row.roomType),
                formatCount(row.matched),
                formatCount(row.abandoned),
                formatPercent(row.completionRatePct),
                formatWait(row.averageWaitMs),
                formatWait(row.p50WaitMs),
                formatWait(row.p95WaitMs),
                formatPercent(row.sharePct),
              ])}
            />
          </AdminSection>
          <AdminSection title="Waiting right now">
            <AdminFacts
              facts={[
                ['In queue', formatCount(matchmaking.liveWaiting.total)],
                ['Average wait so far', formatWaitExact(matchmaking.liveWaiting.averageWaitMs)],
                ['Oldest wait so far', formatWaitExact(matchmaking.liveWaiting.oldestWaitMs)],
              ]}
            />
            <p className="admin-note">
              <small>
                Live queue age: how long the users still waiting right now have been in the queue.
                It is not a match wait time and is not part of the period totals.
              </small>
            </p>
          </AdminSection>
        </>
      ) : null}

      {tab === 'games' ? (
        <>
          <AdminSection title="Games played">
            <DrillTable
              caption="Settled games by game type in the period"
              columns={['Game', 'Settled games', 'Players', 'Share']}
              rows={games.map((row) => [
                gameTypeLabel(row.gameType),
                formatCount(row.settled),
                formatCount(row.players),
                formatPercent(row.sharePct),
              ])}
              empty="No games were settled in this period."
            />
            <p className="admin-note">
              <small>
                One settlement is counted once per game, including games that ended by forfeit or
                timeout. Aborted games are excluded.
              </small>
            </p>
          </AdminSection>
          <AdminSection title="Room preference">
            <DrillTable
              caption="Share of matched queues by room type"
              columns={['Room type', 'Matched queues', 'Share']}
              rows={matchmaking.byRoomType.map((row) => [
                roomTypeLabel(row.roomType),
                formatCount(row.matched),
                formatPercent(row.sharePct),
              ])}
            />
          </AdminSection>
        </>
      ) : null}

      {tab === 'safety' ? (
        <>
          <AdminSection title="Reports">
            <AdminFacts
              facts={[
                ['Received in period', formatCount(totals.reports)],
                ['Pending (now, all time)', formatCount(reports.pending)],
                ['In review (now, all time)', formatCount(reports.inReview)],
                ['Resolved (all time)', formatCount(reports.resolved)],
                ['Dismissed (all time)', formatCount(reports.dismissed)],
                ['All reports', formatCount(reports.total)],
              ]}
            />
            <DrillTable
              caption="Reports received in the period by category"
              columns={['Category', 'Reports']}
              rows={reports.byCategory.map((row) => [
                reportCategoryLabel(row.label as never),
                formatCount(row.count),
              ])}
              empty="No reports were received in this period."
            />
          </AdminSection>
          <AdminSection title="Penalties">
            <AdminFacts
              facts={[
                ['Issued in period', formatCount(penalties.issued)],
                ['Lifted in period', formatCount(penalties.lifted)],
                ['Active now', formatCount(penalties.activeNow)],
                ['Users currently penalized', formatCount(penalties.uniqueSanctioned)],
                ['Permanent bans active', formatCount(penalties.permanentBans)],
              ]}
            />
            <DrillTable
              caption="Penalties issued in the period by kind"
              columns={['Kind', 'Penalties']}
              rows={penalties.byKind.map((row) => [row.label, formatCount(row.count)])}
              empty="No penalties were issued in this period."
            />
            <p className="admin-note">
              <small>
                &ldquo;Users currently penalized&rdquo; is a distinct count of members and guests
                with an active penalty right now; overlapping sanctions on one person count once.
                Lifted counts penalties issued in the period that were lifted in the period.
              </small>
            </p>
          </AdminSection>
          <AdminSection title="Feedback">
            <AdminFacts
              facts={[
                ['Received in period', formatCount(totals.feedback)],
                ['New (now, all time)', formatCount(feedback.new)],
                ['Reviewed (all time)', formatCount(feedback.reviewed)],
                ['Archived (all time)', formatCount(feedback.archived)],
                ['All feedback', formatCount(feedback.total)],
                [
                  'Average rating',
                  feedback.averageRating === null
                    ? 'No ratings yet'
                    : `${feedback.averageRating.toFixed(2)} / 5 (${formatCount(feedback.ratingsCount)} rated)`,
                ],
              ]}
            />
            <DrillTable
              caption="Feedback received in the period by category"
              columns={['Category', 'Feedback']}
              rows={feedback.byCategory.map((row) => [
                feedbackCategoryLabel(row.label as never),
                formatCount(row.count),
              ])}
              empty="No feedback was received in this period."
            />
          </AdminSection>
        </>
      ) : null}

      {tab === 'retention' ? (
        <>
          <AdminSection title="Retention">
            <AdminFacts
              facts={[
                ['7-day retention', formatPercent(retention.sevenDayPct)],
                ['30-day retention', formatPercent(retention.thirtyDayPct)],
              ]}
            />
            <p className="admin-note">
              <small>
                A member is retained in a week when they were active on at least one day inside it.
                Week 0 covers days 1–7 after signup, week 1 days 8–14, up to week 4 (days 29–35).
                7-day retention is the share of eligible signups active on days 1–7 (the same window
                as week 0); 30-day retention uses days 1–30. Weeks that have not finished yet show a
                dash and are left out of the headline figure.
              </small>
            </p>
          </AdminSection>
          <AdminSection title="Cohorts by signup week">
            <DrillTable
              caption="Member cohort retention by signup week (Monday, Asia/Dhaka)"
              columns={['Signup week', 'Members', 'Week 0', 'Week 1', 'Week 2', 'Week 3', 'Week 4']}
              rows={retention.cohorts.map((cohort) => [
                `${formatDayLong(cohort.cohort)}`,
                formatCount(cohort.size),
                ...[0, 1, 2, 3, 4].map((week) => {
                  const cell = cohort.weeks.find((entry) => entry.week === week)
                  if (!cell || cell.pct === null) return '\u2014'
                  return `${formatPercent(cell.pct)} (${formatCount(cell.retained)})`
                }),
              ])}
              empty="No members signed up in this period."
            />
          </AdminSection>
        </>
      ) : null}

      {tab === 'sources' ? (
        <>
          <AdminSection title="Profile reconciliation">
            <AdminFacts
              facts={[
                ['Friendships', formatCount(recon.friendships)],
                ['Profile connections (stored)', formatCount(recon.profileConnections)],
                ['Profile connections (expected)', formatCount(recon.expectedProfileConnections)],
                ['Profile games played', formatCount(recon.profileGamesPlayed)],
                ['Source games played', formatCount(recon.sourceGamesPlayed)],
                ['Profile wins', formatCount(recon.profileWins)],
                ['Source wins', formatCount(recon.sourceWins)],
                ['Mismatched counters', formatCount(recon.mismatches)],
                ['Status', recon.ok ? 'In sync' : 'Check needed'],
              ]}
            />
            <p className="admin-note">
              <small>
                Profile connections, games played and wins are compared with their source records:
                friendships (two connections each) and settled game participants. Counters are
                bounded by the source and rebuilt idempotently when they drift, so a mismatch here
                means a rebuild is due, not that the source is wrong.
              </small>
            </p>
          </AdminSection>
          <AdminSection title="Data sources">
            <DrillSources sources={data.sources} />
          </AdminSection>
          <AdminSection title="Rollups">
            <AdminFacts
              facts={[
                ['Rollups written', dhakaDateTime(data.rollupsUpdatedAt)],
                ['Snapshot generated', dhakaDateTime(data.generatedAt)],
                ['Timezone', `${METRICS_TIMEZONE} (UTC+6)`],
                ['Small-group threshold', `${data.smallGroupThreshold} members`],
              ]}
            />
            <p className="admin-note">
              <small>
                Daily rollups are absolute values keyed by day, metric and dimension, so a retry or
                a second worker rewrites the same row instead of double counting. Raw event rows
                older than 90 days are pruned; rollups are kept. Statistics never contain message
                bodies or guest identities.
              </small>
            </p>
          </AdminSection>
        </>
      ) : null}
    </>
  )
}

function AnalyticsConsole({ fixture, session, onSessionLost }: AdminConsoleContext) {
  const router = useRouter()
  const seed = fixture?.analytics ?? null
  const frozenNow = fixture?.frozenNow

  const [query, setQuery] = useState<AdminAnalyticsQuery>({ preset: '30d' })
  const [data, setData] = useState<AdminAnalytics | null>(seed)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [periodError, setPeriodError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [signingOut, setSigningOut] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [tab, setTab] = useState<AnalyticsTabKey>('daily')

  const openDetails = useCallback((next: AnalyticsTabKey) => {
    setTab(next)
    setDrawerOpen(true)
  }, [])

  const applyPreset = useCallback((preset: AnalyticsPreset) => {
    setQuery({ preset })
  }, [])

  const applyCustom = useCallback((from: string, to: string) => {
    setQuery({ from, to })
  }, [])

  const live = seed === null && session !== null
  useEffect(() => {
    if (!live) return
    const controller = new AbortController()
    setPending(true)
    fetchAdminAnalytics(query, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return
        setData(next)
        setError(null)
        setPeriodError(null)
        setPending(false)
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return
        if (isAdminSessionLost(caught)) {
          onSessionLost()
          return
        }
        const message = adminErrorMessage(caught, 'The analytics could not be loaded.')
        setPending(false)
        if (caught instanceof ApiRequestError && caught.status === 400) {
          // Invalid custom range: keep the last good period on screen and
          // explain the rejection next to the period picker.
          setPeriodError(message)
          return
        }
        setError(message)
      })
    return () => controller.abort()
  }, [live, query, reloadKey, onSessionLost])

  async function signOut() {
    if (signingOut) return
    setSigningOut(true)
    try {
      await adminLogoutRequest()
      router.replace('/admin/login')
      router.refresh()
    } catch (caught) {
      if (isAdminSessionLost(caught)) {
        onSessionLost()
        return
      }
      setError(adminErrorMessage(caught, 'Sign-out failed. Please try again.'))
      setSigningOut(false)
    }
  }

  if (!data) {
    return (
      <div className="u-col admin-view" style={{ gap: 32 }}>
        <div className="u-between admin-toolbar">
          <h2>Analytics</h2>
        </div>
        {error && !pending ? (
          <AdminState
            kind="error"
            title="The analytics could not be loaded"
            message={error}
            onRetry={() => setReloadKey((value) => value + 1)}
          />
        ) : (
          <AdminState kind="loading" title="Loading analytics…" />
        )}
      </div>
    )
  }

  const isFixture = seed !== null
  const totalAccounts = data.totals.mau
  const axisLabels = sampleAxisDays(
    data.weeklyActive.map((point) => point.day),
    7,
  ).map((entry) => entry.label)
  const weeklyValues = data.weeklyActive.map((point) => point.value)
  const interestBars = breakdownBars(data.interests, 4)
  const universityBars = breakdownBars(data.universities, 3)
  const gameBars = data.games.slice(0, 4).map((row) => ({
    key: row.gameType,
    label: gameTypeLabel(row.gameType),
    pct: row.sharePct,
  }))
  const roomBars = data.matchmaking.byRoomType.map((row) => ({
    key: row.roomType,
    label: roomTypeLabel(row.roomType),
    pct: row.sharePct,
  }))
  void totalAccounts
  void frozenNow

  const tiles = [
    {
      key: 'daily',
      icon: 'friends' as const,
      label: 'Daily active',
      value: formatCount(data.headline.dailyActive),
      hit: 'Open details: daily active members, weekly and monthly active',
      tab: 'daily' as const,
    },
    {
      key: 'new',
      icon: 'personPlus' as const,
      label: 'New members',
      value: formatCount(data.headline.newMembers),
      hit: 'Open details: new members and community breakdowns',
      tab: 'community' as const,
    },
    {
      key: 'wait',
      icon: 'shield' as const,
      label: 'Avg. wait',
      value: formatWait(data.headline.avgWaitMs),
      hit: 'Open details: matchmaking wait times and room preference',
      tab: 'matchmaking' as const,
    },
    {
      key: 'retention',
      icon: 'adminAnalytics' as const,
      label: '7-day retention',
      value: formatPercent(data.headline.sevenDayRetentionPct),
      hit: 'Open details: retention cohorts',
      tab: 'retention' as const,
    },
  ]

  return (
    <div className="u-col admin-view" style={{ gap: 32 }} data-admin-analytics="ready">
      <div className="u-between">
        <h2>Analytics</h2>
        <div className="u-row u-wrap admin-toolbar__actions" style={{ gap: 10 }}>
          {isFixture ? null : (
            <small role="status" aria-live="polite">
              {pending ? 'Updating…' : `Updated ${dhakaClock(data.generatedAt)}`}
            </small>
          )}
          <button
            type="button"
            className="btn ghost"
            aria-haspopup="dialog"
            aria-label={`Period: ${rangeButtonLabel(data.range)}. Open the period picker and analytics details.`}
            onClick={() => openDetails(tab)}
          >
            <PixelIcon name="calendar" size={18} style={{ width: 18, height: 18 }} />
            {rangeButtonLabel(data.range)}
          </button>
          {isFixture ? null : (
            <>
              <button
                type="button"
                className="btn ghost sm"
                aria-label="Refresh analytics"
                onClick={() => setReloadKey((value) => value + 1)}
              >
                <PixelIcon name="retry" size={16} />
                Refresh
              </button>
              <button
                type="button"
                className="btn ghost sm"
                disabled={signingOut}
                aria-busy={signingOut || undefined}
                onClick={() => void signOut()}
              >
                <PixelIcon name="logout" size={18} />
                {signingOut ? 'Signing out\u2026' : 'Sign out'}
              </button>
            </>
          )}
        </div>
      </div>

      {error ? (
        <div className="signup__alert" role="alert">
          <small>
            {error} Showing the last loaded period ({formatDayLong(data.range.from)} –{' '}
            {formatDayLong(data.range.to)}).
          </small>
        </div>
      ) : null}

      <div className="admin-tiles">
        {tiles.map((tile) => (
          <div key={tile.key} className="panel admin-tile admin-clickable">
            <div className="u-row" style={{ gap: 12 }}>
              <div className="tile" style={{ width: 44, height: 44 }}>
                <PixelIcon name={tile.icon} size={21.12} style={{ width: 21.12, height: 21.12 }} />
              </div>
              <div className="u-col" style={{ gap: 3 }}>
                <small>{tile.label}</small>
                <h3>{tile.value}</h3>
              </div>
            </div>
            <DrillHit label={tile.hit} onOpen={() => openDetails(tile.tab)} />
          </div>
        ))}
      </div>

      <div className="admin-analytics-grid">
        <div className="panel admin-clickable">
          <div className="u-col" style={{ gap: 12 }}>
            <div className="u-between">
              <h3>Weekly active users</h3>
            </div>
            <AdminAreaChart
              values={weeklyValues}
              gradientId="gc-area-analytics"
              labels={axisLabels}
            />
          </div>
          <DrillHit
            label="Open details: weekly active users as a table, with daily activity"
            onOpen={() => openDetails('daily')}
          />
        </div>

        <div className="panel admin-clickable">
          <div className="u-col" style={{ gap: 20 }}>
            <h3>Top interests</h3>
            <DrillBars label="Top interests" items={interestBars} />
          </div>
          <DrillHit
            label="Open details: interests, hobbies, universities and departments"
            onOpen={() => openDetails('community')}
          />
        </div>
      </div>

      <div className="admin-lower-grid">
        <div className="panel admin-clickable">
          <div className="u-col" style={{ gap: 20 }}>
            <h3>Universities</h3>
            <DrillBars label="Members by university" items={universityBars} />
          </div>
          <DrillHit
            label="Open details: universities and departments"
            onOpen={() => openDetails('community')}
          />
        </div>

        <div className="panel admin-clickable">
          <div className="u-col" style={{ gap: 20 }}>
            <h3>Games played</h3>
            <DrillBars
              label="Games played"
              items={gameBars}
              empty="No games were settled in this period."
            />
          </div>
          <DrillHit
            label="Open details: settled games and room preference"
            onOpen={() => openDetails('games')}
          />
        </div>

        <div className="panel admin-clickable">
          <div className="u-col" style={{ gap: 20 }}>
            <h3>Room preference</h3>
            <DrillBars label="Room preference" items={roomBars} />
          </div>
          <DrillHit
            label="Open details: room preference and matchmaking"
            onOpen={() => openDetails('matchmaking')}
          />
        </div>
      </div>

      <AdminDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={`Analytics · ${rangeButtonLabel(data.range)}`}
      >
        <AnalyticsDetails
          data={data}
          tab={tab}
          onTab={setTab}
          isFixture={isFixture}
          pending={pending}
          periodError={periodError}
          onPreset={applyPreset}
          onCustom={applyCustom}
        />
      </AdminDrawer>
    </div>
  )
}

/**
 * `/admin/analytics` (Phase 21, screen 35): owner-only 30-day analytics with
 * rollups and breakdowns. Every figure is aggregated from real events on the
 * server; the reference capture uses the isolated `admin.analytics` fixture.
 */
export function AdminAnalyticsView() {
  return <AdminConsole active="analytics">{(ctx) => <AnalyticsConsole {...ctx} />}</AdminConsole>
}
