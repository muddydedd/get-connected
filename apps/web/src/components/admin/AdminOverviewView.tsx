'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import {
  METRIC_MESSAGE_CHANNELS,
  METRIC_MESSAGE_CHANNEL_LABELS,
  METRICS_TIMEZONE,
  hourLabel,
  type AdminOverview,
} from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { Avatar } from '@/components/ui/Avatar'
import {
  dhakaClock,
  dhakaDateTime,
  formatCount,
  formatDayLong,
  formatPercent,
  formatWaitExact,
} from '@/lib/analytics-chart'
import { adminLogoutRequest, fetchAdminOverview, formatQueueAge } from '@/lib/admin-api'
import { AdminAreaChart } from './AdminAreaChart'
import { AdminConsole, type AdminConsoleContext } from './AdminConsole'
import { DrillHit, DrillSources, DrillTable, DrillToggles } from './AdminDrill'
import { reportCategoryLabel } from './AdminReportsView'
import {
  AdminDrawer,
  AdminFacts,
  AdminHandle,
  AdminRowLink,
  AdminSection,
  AdminState,
  adminErrorMessage,
  isAdminSessionLost,
  reportStatusBadge,
} from './AdminUi'

/** How often the owner dashboard re-reads the live snapshot while open. */
const OVERVIEW_POLL_MS = 5_000
/** Report ages ("2 min ago") tick while the console stays open. */
const AGE_TICK_MS = 30_000

const HOUR_AXIS_LABELS = ['12 AM', '4 AM', '8 AM', '12 PM', '4 PM', '8 PM', 'Now'] as const

const OVERVIEW_TABS = [
  { key: 'live', label: 'Live & queues' },
  { key: 'messages', label: 'Messages' },
  { key: 'users', label: 'Active users' },
  { key: 'reports', label: 'Reports' },
  { key: 'penalties', label: 'Penalties' },
  { key: 'activity', label: 'Games & feedback' },
] as const
type OverviewTabKey = (typeof OVERVIEW_TABS)[number]['key']

function targetMeta(universityShort: string | null, gender: 'M' | 'F' | null): string {
  return [universityShort, gender].filter(Boolean).join('  \u00b7  ') || 'Member'
}

function targetName(row: AdminOverview['latestReports'][number]): string {
  const profile = row.targetProfile
  if (!profile) return row.targetKind === 'guest' ? 'Guest' : 'Deleted account'
  return profile.tag ? `${profile.nickname}#${profile.tag}` : profile.nickname
}

interface OverviewDetailsProps {
  readonly data: AdminOverview
  readonly tab: OverviewTabKey
  readonly onTab: (key: OverviewTabKey) => void
  readonly isFixture: boolean
}

/** Drill-down behind the headline cards: every supporting measure in one place. */
function OverviewDetails({ data, tab, onTab, isFixture }: OverviewDetailsProps) {
  const live = data.live
  const byChannel = new Map(live.messages.byChannel.map((row) => [row.channel, row.messages]))
  const hourRows = data.activeUsersByHour.map((value, hour) => [
    hourLabel(hour),
    formatCount(value),
  ])

  return (
    <>
      <p className="admin-note">
        <small>
          {isFixture ? 'Isolated preview fixture: test values, not live statistics. ' : ''}
          {data.status === 'live' ? 'Live' : 'Degraded'} snapshot for {formatDayLong(data.day)} (
          {METRICS_TIMEZONE}), generated {dhakaDateTime(data.generatedAt)}.
        </small>
      </p>

      <DrillToggles label="Overview details" options={OVERVIEW_TABS} value={tab} onChange={onTab} />

      {tab === 'live' ? (
        <>
          <AdminSection title="Live now">
            <AdminFacts
              facts={[
                ['Members online', formatCount(live.onlineMembers)],
                ['Guests online', formatCount(live.onlineGuests)],
                ['Total accounts', formatCount(live.totalAccounts)],
                ['Active users today', formatCount(live.activeUsers)],
                ['Duo rooms', formatCount(live.activeRooms.duo)],
                ['Squad rooms', formatCount(live.activeRooms.squad)],
                ['Active rooms', formatCount(live.activeRooms.total)],
                ['Games in progress', formatCount(live.games.inProgress)],
              ]}
            />
          </AdminSection>
          <AdminSection title="Queues right now">
            <AdminFacts
              facts={[
                ['In queue', formatCount(live.waiting.total)],
                ['Duo queue', formatCount(live.waiting.duo)],
                ['Squad queue', formatCount(live.waiting.squad)],
                ['Average wait so far', formatWaitExact(live.waiting.averageWaitMs)],
                ['Oldest wait so far', formatWaitExact(live.waiting.oldestWaitMs)],
              ]}
            />
            <p className="admin-note">
              <small>
                How long the users still queued have been waiting so far. This is the live queue
                age, not the match wait times (those only count queues that finished).
              </small>
            </p>
          </AdminSection>
        </>
      ) : null}

      {tab === 'messages' ? (
        <>
          <AdminSection title="Message rate">
            <AdminFacts
              facts={[
                [
                  'Per second',
                  live.messages.perSecond === null
                    ? 'Unavailable'
                    : formatCount(live.messages.perSecond),
                ],
                [
                  'Per minute',
                  live.messages.perMinute === null
                    ? 'Unavailable'
                    : formatCount(live.messages.perMinute),
                ],
                ['Today', formatCount(live.messages.today)],
              ]}
            />
            <p className="admin-note">
              <small>
                Rolling 1-second and 60-second windows over accepted messages. Both fall back to 0
                on their own when no new message arrives. An unavailable tracker is shown as
                unavailable, never as zero.
              </small>
            </p>
          </AdminSection>
          <AdminSection title="Today by channel">
            <DrillTable
              caption="Accepted messages today by channel"
              columns={['Channel', 'Messages']}
              rows={METRIC_MESSAGE_CHANNELS.map((channel) => [
                METRIC_MESSAGE_CHANNEL_LABELS[channel],
                formatCount(byChannel.get(channel) ?? 0),
              ])}
            />
            <p className="admin-note">
              <small>
                Every accepted message counts once, however many members receive it or however many
                tabs are open. Rejected, blocked and duplicate sends count zero. Direct messages are
                included; message bodies are never stored for statistics.
              </small>
            </p>
          </AdminSection>
        </>
      ) : null}

      {tab === 'users' ? (
        <AdminSection title="Active users by hour">
          <DrillTable
            caption="Distinct active members per Asia/Dhaka hour today"
            columns={['Hour (Asia/Dhaka)', 'Active members']}
            rows={hourRows}
          />
          <p className="admin-note">
            <small>
              A member is counted once per hour however many tabs or devices they use. Each hour
              shows members only; guests are never tracked over time.
            </small>
          </p>
        </AdminSection>
      ) : null}

      {tab === 'reports' ? (
        <AdminSection title="Reports">
          <AdminFacts
            facts={[
              ['Received today', formatCount(live.reports.receivedToday)],
              ['Pending', formatCount(live.reports.pending)],
              ['In review', formatCount(live.reports.inReview)],
              ['Open (pending + in review)', formatCount(live.reports.open)],
              ['All reports', formatCount(live.reports.total)],
            ]}
          />
          <p className="admin-note">
            <small>
              &ldquo;Open reports&rdquo; on the dashboard is pending plus in review. The report
              queue on the Reports page has the individual cases.
            </small>
          </p>
        </AdminSection>
      ) : null}

      {tab === 'penalties' ? (
        <AdminSection title="Penalties">
          <AdminFacts
            facts={[
              ['Active now', formatCount(live.penalties.active)],
              ['Users currently penalized', formatCount(live.penalties.uniqueSanctioned)],
              ['Permanent bans active', formatCount(live.penalties.permanentBans)],
              ['Issued today', formatCount(live.penalties.issuedToday)],
            ]}
          />
          <p className="admin-note">
            <small>
              Users currently penalized counts each member or guest once while any of their
              penalties is active, so overlapping sanctions do not inflate the figure.
            </small>
          </p>
        </AdminSection>
      ) : null}

      {tab === 'activity' ? (
        <>
          <AdminSection title="Matchmaking today">
            <AdminFacts
              facts={[
                ['Queues matched', formatCount(live.matchmaking.matchedToday)],
                ['Queues abandoned', formatCount(live.matchmaking.abandonedToday)],
                ['Completion rate', formatPercent(live.matchmaking.completionRatePct)],
                ['Average match wait', formatWaitExact(live.matchmaking.averageWaitMs)],
                ['Median (p50) match wait', formatWaitExact(live.matchmaking.p50WaitMs)],
                ['95th percentile (p95) wait', formatWaitExact(live.matchmaking.p95WaitMs)],
              ]}
            />
            <p className="admin-note">
              <small>
                Wait times cover queues that matched today. Percentiles need samples; with none they
                are shown as a dash, not zero.
              </small>
            </p>
          </AdminSection>
          <AdminSection title="Games today">
            <AdminFacts
              facts={[
                ['Games in progress', formatCount(live.games.inProgress)],
                ['Games settled today', formatCount(live.games.settledToday)],
              ]}
            />
          </AdminSection>
          <AdminSection title="Feedback">
            <AdminFacts
              facts={[
                ['Total feedback', formatCount(live.feedback.total)],
                ['New', formatCount(live.feedback.new)],
                ['Received today', formatCount(live.feedback.today)],
              ]}
            />
          </AdminSection>
        </>
      ) : null}

      <AdminSection title="Data sources">
        <DrillSources sources={data.sources} />
      </AdminSection>
    </>
  )
}

function OverviewConsole({ fixture, session, onSessionLost }: AdminConsoleContext) {
  const router = useRouter()
  const seed = fixture?.overview ?? null
  const seedSeries = fixture?.overviewSeries ?? null
  const frozenNow = fixture?.frozenNow

  const [data, setData] = useState<AdminOverview | null>(seed)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [signingOut, setSigningOut] = useState(false)
  const [now, setNow] = useState(() => frozenNow ?? Date.now())
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [tab, setTab] = useState<OverviewTabKey>('live')

  const openDetails = useCallback((next: OverviewTabKey) => {
    setTab(next)
    setDrawerOpen(true)
  }, [])

  // Real console: read the snapshot on mount and keep polling while visible.
  const live = seed === null && session !== null
  useEffect(() => {
    if (!live) return
    const controller = new AbortController()
    const read = () => {
      if (controller.signal.aborted) return
      fetchAdminOverview(controller.signal)
        .then((next) => {
          if (controller.signal.aborted) return
          setData(next)
          setError(null)
        })
        .catch((caught: unknown) => {
          if (controller.signal.aborted) return
          if (isAdminSessionLost(caught)) {
            onSessionLost()
            return
          }
          setError(adminErrorMessage(caught, 'The live statistics could not be loaded.'))
        })
    }
    read()
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      read()
    }, OVERVIEW_POLL_MS)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [live, reloadKey, onSessionLost])

  // Relative report ages tick; the fixture keeps its frozen clock.
  useEffect(() => {
    if (frozenNow !== undefined) {
      setNow(frozenNow)
      return
    }
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), AGE_TICK_MS)
    return () => clearInterval(timer)
  }, [frozenNow])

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
          <h2>Overview</h2>
        </div>
        {error ? (
          <AdminState
            kind="error"
            title="The live dashboard could not be loaded"
            message={error}
            onRetry={() => setReloadKey((value) => value + 1)}
          />
        ) : (
          <AdminState kind="loading" title="Loading live statistics…" />
        )}
      </div>
    )
  }

  const stats = data.live
  const series = seedSeries && seedSeries.length > 0 ? seedSeries : data.activeUsersByHour
  const liveRows: readonly (readonly [string, string])[] = [
    ['Accounts', formatCount(stats.totalAccounts)],
    ['Members online', formatCount(stats.onlineMembers)],
    ['Guests online', formatCount(stats.onlineGuests)],
    [
      'Duo / Squad rooms',
      `${formatCount(stats.activeRooms.duo)} / ${formatCount(stats.activeRooms.squad)}`,
    ],
    ['In queue', formatCount(stats.waiting.total)],
    ['Games in progress', formatCount(stats.games.inProgress)],
  ]

  const tiles = [
    {
      key: 'online',
      icon: 'friends' as const,
      label: 'Online now',
      value: formatCount(stats.onlineMembers + stats.onlineGuests),
      hit: 'Open details: Online now (live presence and queues)',
      tab: 'live' as const,
    },
    {
      key: 'rate',
      icon: 'chats' as const,
      label: 'Messages / sec',
      value: stats.messages.perSecond === null ? '\u2014' : formatCount(stats.messages.perSecond),
      hit: 'Open details: messages per second, per minute and today',
      tab: 'messages' as const,
    },
    {
      key: 'reports',
      icon: 'adminReports' as const,
      label: 'Open reports',
      value: formatCount(stats.reports.open),
      hit: 'Open details: report totals',
      tab: 'reports' as const,
    },
    {
      key: 'penalties',
      icon: 'shield' as const,
      label: 'Active penalties',
      value: formatCount(stats.penalties.active),
      hit: 'Open details: penalty totals',
      tab: 'penalties' as const,
    },
  ]

  const isFixture = seed !== null

  return (
    <div className="u-col admin-view" style={{ gap: 32 }} data-admin-overview="ready">
      <div className="u-between">
        <h2>Overview</h2>
        <div className="u-row u-wrap admin-toolbar__actions" style={{ gap: 10 }}>
          {isFixture ? null : (
            <small role="status" aria-live="polite">
              {data.status === 'live' ? 'Live' : 'Degraded'} · updated{' '}
              {dhakaClock(data.generatedAt)}
            </small>
          )}
          <button type="button" className="btn ghost" onClick={() => openDetails('live')}>
            <PixelIcon name="calendar" size={18} style={{ width: 18, height: 18 }} />
            Today
          </button>
          {isFixture ? null : (
            <>
              <button
                type="button"
                className="btn ghost sm"
                aria-label="Refresh live statistics"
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
            {error} Showing the last snapshot{data ? ` from ${dhakaClock(data.generatedAt)}` : ''}.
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

      <div className="admin-overview-grid">
        <div className="panel admin-clickable">
          <div className="u-col" style={{ gap: 12 }}>
            <div className="u-between">
              <h3>Active users</h3>
            </div>
            <AdminAreaChart
              values={series}
              gradientId="gc-area-overview"
              labels={HOUR_AXIS_LABELS}
            />
          </div>
          <DrillHit
            label="Open details: active users by hour, as a table"
            onOpen={() => openDetails('users')}
          />
        </div>

        <div className="panel admin-clickable">
          <div className="u-col" style={{ gap: 17 }}>
            <h3>Live</h3>
            {liveRows.map(([label, value]) => (
              <div className="u-between" key={label}>
                <small>{label}</small>
                <b>{value}</b>
              </div>
            ))}
          </div>
          <DrillHit
            label="Open details: live presence, rooms, queues and games"
            onOpen={() => openDetails('live')}
          />
        </div>
      </div>

      <div className="panel admin-reports-panel">
        <div className="u-between">
          <h3>Latest reports</h3>
          {isFixture ? (
            <span className="admin-rowlink">
              <span className="red">
                <b>View all</b>
              </span>
              <PixelIcon name="external" size={16} />
            </span>
          ) : (
            <Link href="/admin/reports" className="admin-rowlink">
              <span className="red">
                <b>View all</b>
              </span>
              <PixelIcon name="external" size={16} />
            </Link>
          )}
        </div>
        <div className="admin-cols admin-cols--head">
          <small>User</small>
          <small>Reason</small>
          <small>Received</small>
          <small>Status</small>
          <small />
        </div>
        <div className="line" />
        {data.latestReports.length === 0 ? (
          <p className="admin-note" style={{ padding: '15px 0' }}>
            <small>No reports yet. Reports from members and guests appear here for review.</small>
          </p>
        ) : (
          data.latestReports.map((row) => {
            const profile = row.targetProfile
            const review = () => router.push('/admin/reports')
            return (
              <div className="admin-cols admin-cols--row" key={row.publicRef}>
                <div>
                  <div className="u-row" style={{ gap: 12 }}>
                    <Avatar avatarKey={profile?.avatarKey ?? null} size={35} />
                    <div className="u-col" style={{ gap: 1 }}>
                      {profile ? (
                        <AdminHandle nickname={profile.nickname} tag={profile.tag} />
                      ) : (
                        <b>Guest</b>
                      )}
                      <small>
                        {profile
                          ? targetMeta(profile.universityShort, profile.gender)
                          : row.targetKind === 'guest'
                            ? 'Guest session'
                            : 'Deleted account'}
                      </small>
                    </div>
                  </div>
                </div>
                <div>{reportCategoryLabel(row.category)}</div>
                <div>
                  <small>{formatQueueAge(row.createdAt, now)}</small>
                </div>
                <div>{reportStatusBadge(row.status)}</div>
                <div>
                  {isFixture ? (
                    <span className="admin-rowlink">
                      <span className="red">
                        <b>Review</b>
                      </span>
                      <PixelIcon name="external" size={16} />
                    </span>
                  ) : (
                    <AdminRowLink onClick={review} label={`Review report about ${targetName(row)}`}>
                      Review
                    </AdminRowLink>
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>

      <AdminDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={`Today · ${formatDayLong(data.day)}`}
      >
        <OverviewDetails data={data} tab={tab} onTab={setTab} isFixture={isFixture} />
      </AdminDrawer>
    </div>
  )
}

/**
 * `/admin` (Phase 21, screen 32): owner-only live statistics. The dashboard
 * draws real accepted messages, presence leases, queue entries, active games,
 * reports, penalties and feedback; nothing is estimated or invented. The
 * reference capture uses the isolated `admin.overview` fixture.
 */
export function AdminOverviewView() {
  return <AdminConsole active="overview">{(ctx) => <OverviewConsole {...ctx} />}</AdminConsole>
}
