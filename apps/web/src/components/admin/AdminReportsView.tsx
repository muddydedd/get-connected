'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AdminReportDetail,
  AdminReportList,
  AdminReportRow,
  AdminReportTab,
  ReportCategory,
} from '@getconnected/contracts'
import { Avatar } from '@/components/ui/Avatar'
import { TextAreaField } from '@/components/ui/Field'
import {
  auditActionLabel,
  fetchAdminReport,
  fetchAdminReports,
  formatDateTime,
  formatQueueAge,
  transitionAdminReport,
} from '@/lib/admin-api'
import { AdminConsole, type AdminConsoleContext } from './AdminConsole'
import { AdminConfirmDialog } from './AdminActionDialog'
import {
  AdminDrawer,
  AdminFacts,
  AdminHandle,
  AdminPager,
  AdminRowLink,
  AdminSearch,
  AdminSection,
  AdminState,
  adminErrorMessage,
  auditSourceLabel,
  isAdminSessionLost,
  moderationActionLabel,
  reportStatusBadge,
} from './AdminUi'

const REPORT_TABS: readonly { key: AdminReportTab; label: string }[] = [
  { key: 'all', label: 'All reports' },
  { key: 'pending', label: 'Pending' },
  { key: 'in_review', label: 'In review' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'dismissed', label: 'Dismissed' },
]

const TAB_STATUS: Readonly<Record<AdminReportTab, AdminReportRow['status'] | null>> = {
  all: null,
  pending: 'PENDING',
  in_review: 'UNDER_REVIEW',
  resolved: 'RESOLVED',
  dismissed: 'DISMISSED',
}

const CATEGORY_LABELS: Readonly<Record<ReportCategory, string>> = {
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

export function reportCategoryLabel(category: ReportCategory): string {
  return CATEGORY_LABELS[category] ?? category
}

type TransitionTarget = 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED'

const TRANSITION_COPY: Readonly<
  Record<TransitionTarget, { title: string; description: string; confirm: string }>
> = {
  UNDER_REVIEW: {
    title: 'Start reviewing this report',
    description:
      'Moves the report to In review. The status change, your name and the time are written to the audit trail.',
    confirm: 'Start review',
  },
  RESOLVED: {
    title: 'Resolve this report',
    description:
      'Marks the report as Resolved. Your owner notes are attached so the decision is easy to audit later.',
    confirm: 'Resolve report',
  },
  DISMISSED: {
    title: 'Dismiss this report',
    description:
      'Marks the report as Dismissed. Use this when no rule was broken or there is not enough evidence.',
    confirm: 'Dismiss report',
  },
}

const EVIDENCE_KIND_LABELS: Readonly<Record<string, string>> = {
  TEXT: 'Report text',
  MESSAGE_REF: 'Message reference',
  INTERACTION: 'Interaction record',
}

function targetLabel(row: AdminReportRow): string {
  const profile = row.targetProfile
  if (!profile) return 'Guest'
  return profile.tag ? `${profile.nickname}#${profile.tag}` : profile.nickname
}

function targetMeta(row: AdminReportRow): string {
  const profile = row.targetProfile
  if (!profile) return row.targetKind === 'guest' ? 'Guest session' : 'Deleted account'
  // Reference 34 separates the two parts with two spaces around the middle dot.
  return [profile.universityShort, profile.gender].filter(Boolean).join('  \u00b7  ') || 'Member'
}

function ReportsConsole({ fixture, session, onSessionLost }: AdminConsoleContext) {
  const seed = fixture?.reports ?? null
  const frozenNow = fixture?.frozenNow
  const [now, setNow] = useState(() => frozenNow ?? Date.now())
  const [tab, setTab] = useState<AdminReportTab>('all')
  const [qInput, setQInput] = useState('')
  const [q, setQ] = useState('')
  const [cursors, setCursors] = useState<(string | null)[]>([null])
  const [page, setPage] = useState(0)
  const [data, setData] = useState<AdminReportList | null>(null)
  const [loading, setLoading] = useState(seed === null)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const [selected, setSelected] = useState<AdminReportRow | null>(null)
  const [detail, setDetail] = useState<AdminReportDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailKey, setDetailKey] = useState(0)
  const [notes, setNotes] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState<TransitionTarget | null>(null)
  const notesRef = useRef(notes)
  notesRef.current = notes

  // Queue ages tick while the live console is open.
  useEffect(() => {
    if (frozenNow !== undefined) {
      setNow(frozenNow)
      return
    }
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [frozenNow])

  useEffect(() => {
    const timer = setTimeout(() => {
      const next = qInput.trim()
      setQ((current) => {
        if (current === next) return current
        setCursors([null])
        setPage(0)
        return next
      })
    }, 250)
    return () => clearTimeout(timer)
  }, [qInput])

  const cursor = cursors[page] ?? null

  useEffect(() => {
    if (seed) return
    if (!session) return
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchAdminReports({ tab, q: q || undefined, cursor })
      .then((result) => {
        if (cancelled) return
        setData(result)
        setLoading(false)
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        if (isAdminSessionLost(caught)) {
          onSessionLost()
          return
        }
        setError(adminErrorMessage(caught, 'The report queue could not be loaded.'))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [seed, session, tab, q, cursor, reloadKey, onSessionLost])

  const list: AdminReportList | null = useMemo(() => {
    if (!seed) return data
    const needle = q.toLowerCase()
    const wanted = TAB_STATUS[tab]
    const items = seed.items.filter((row) => {
      if (wanted && row.status !== wanted) return false
      if (!needle) return true
      const haystack =
        `${targetLabel(row)} ${reportCategoryLabel(row.category)} ${row.reason}`.toLowerCase()
      return haystack.includes(needle)
    })
    return { items, nextCursor: null }
  }, [seed, data, tab, q])

  const rows = list?.items ?? []
  const filtered = q !== '' || tab !== 'all'

  useEffect(() => {
    if (!selected) return
    if (seed) {
      setDetail({
        ...selected,
        ownerNotes: null,
        evidence: [],
        targetSummary: null,
        targetHistory: [],
        auditTrail: [],
      })
      setNotes('')
      setDetailError(null)
      setDetailLoading(false)
      return
    }
    if (!session) return
    let cancelled = false
    setDetailLoading(true)
    setDetailError(null)
    fetchAdminReport(selected.publicRef)
      .then((result) => {
        if (cancelled) return
        setDetail(result)
        setNotes(result.ownerNotes ?? '')
        setDetailLoading(false)
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        if (isAdminSessionLost(caught)) {
          onSessionLost()
          return
        }
        setDetailError(adminErrorMessage(caught, 'This report could not be loaded.'))
        setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selected, seed, session, detailKey, onSessionLost])

  function openReport(row: AdminReportRow) {
    setSelected(row)
    setDetail(null)
    setNotice(null)
    setPending(null)
  }

  function closeDrawer() {
    setSelected(null)
    setPending(null)
    setNotice(null)
  }

  const changeTab = useCallback((next: AdminReportTab) => {
    setTab(next)
    setCursors([null])
    setPage(0)
  }, [])

  function resetFilters() {
    setQInput('')
    setQ('')
    setTab('all')
    setCursors([null])
    setPage(0)
  }

  async function applyTransition(target: TransitionTarget): Promise<string | null> {
    if (!selected) return null
    const trimmed = notesRef.current.trim()
    try {
      const next = await transitionAdminReport(selected.publicRef, {
        status: target,
        ...(trimmed ? { ownerNotes: trimmed } : {}),
      })
      setDetail(next)
      setNotes(next.ownerNotes ?? '')
      const label =
        target === 'UNDER_REVIEW' ? 'In review' : target === 'RESOLVED' ? 'Resolved' : 'Dismissed'
      setNotice(`Report marked as ${label}.`)
      setReloadKey((value) => value + 1)
      if (next.status !== selected.status) setPending(null)
      return null
    } catch (caught) {
      if (isAdminSessionLost(caught)) {
        onSessionLost()
        return null
      }
      return adminErrorMessage(caught, 'The report status could not be changed.')
    }
  }

  const current = detail ?? selected
  const transitionCopy = pending ? TRANSITION_COPY[pending] : null
  const canReview = current?.status === 'PENDING'
  const canDecide = current?.status === 'PENDING' || current?.status === 'UNDER_REVIEW'

  return (
    <div className="u-col admin-view" style={{ gap: 32 }}>
      <div className="u-between admin-toolbar">
        <h2>Reports</h2>
        <AdminSearch
          value={qInput}
          onChange={setQInput}
          placeholder="Search reports"
          label="Search reports"
        />
      </div>

      <div
        className="u-row admin-tabbar"
        style={{ gap: 12 }}
        role="tablist"
        aria-label="Report status"
      >
        {REPORT_TABS.map((item) => {
          const active = item.key === tab
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={active}
              className={active ? 'btn sel sm' : 'btn ghost sm'}
              onClick={() => changeTab(item.key)}
            >
              {item.label}
            </button>
          )
        })}
      </div>

      <div className="panel" style={{ padding: '15px 0' }}>
        <div className="admin-cols admin-cols--head">
          <small>Reported user</small>
          <small>Reason</small>
          <small>Received</small>
          <small>Status</small>
          <small />
        </div>
        <div className="line" />
        <div className="admin-table-scroll">
          <div
            className="admin-table"
            role="table"
            aria-label="Reports"
            aria-busy={loading || undefined}
          >
            {loading && !list ? (
              <AdminState kind="loading" title="Loading reports\u2026" />
            ) : error && !list ? (
              <AdminState
                kind="error"
                title="The report queue could not be loaded"
                message={error}
                onRetry={() => setReloadKey((value) => value + 1)}
              />
            ) : rows.length === 0 ? (
              <AdminState
                kind="empty"
                title={filtered ? 'No reports match this view' : 'No reports yet'}
                message={
                  filtered
                    ? 'Try another status tab or clear the search to see every report.'
                    : 'Reports from members and guests appear here for owner review.'
                }
              >
                {filtered ? (
                  <button type="button" className="btn ghost sm" onClick={resetFilters}>
                    Clear filters
                  </button>
                ) : null}
              </AdminState>
            ) : (
              rows.map((row) => (
                <div className="admin-cols admin-cols--row" role="row" key={row.publicRef}>
                  <div role="cell">
                    <div className="u-row" style={{ gap: 12 }}>
                      <Avatar avatarKey={row.targetProfile?.avatarKey ?? null} size={35} />
                      <div className="u-col" style={{ gap: 1 }}>
                        {row.targetProfile ? (
                          <AdminHandle
                            nickname={row.targetProfile.nickname}
                            tag={row.targetProfile.tag}
                          />
                        ) : (
                          <b>Guest</b>
                        )}
                        <small>{targetMeta(row)}</small>
                      </div>
                    </div>
                  </div>
                  <div role="cell">{reportCategoryLabel(row.category)}</div>
                  <div role="cell">
                    <small>{formatQueueAge(row.createdAt, now)}</small>
                  </div>
                  <div role="cell">{reportStatusBadge(row.status)}</div>
                  <div role="cell">
                    <AdminRowLink
                      onClick={() => openReport(row)}
                      label={`Review report about ${targetLabel(row)}`}
                    >
                      Review
                    </AdminRowLink>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <AdminPager
        page={page + 1}
        canPrev={page > 0}
        canNext={Boolean(list?.nextCursor) && !seed}
        busy={loading}
        onPrev={() => setPage((value) => Math.max(0, value - 1))}
        onNext={() => {
          const next = list?.nextCursor
          if (!next) return
          setCursors((currentCursors) => {
            const copy = currentCursors.slice(0, page + 1)
            copy.push(next)
            return copy
          })
          setPage((value) => value + 1)
        }}
      />

      <AdminDrawer
        open={selected !== null}
        onClose={closeDrawer}
        title={current ? `Report \u00b7 ${targetLabel(current)}` : 'Report'}
      >
        {detailLoading && !detail ? (
          <AdminState kind="loading" title="Loading report\u2026" />
        ) : detailError && !detail ? (
          <AdminState
            kind="error"
            title="This report could not be loaded"
            message={detailError}
            onRetry={() => setDetailKey((value) => value + 1)}
          />
        ) : detail && current ? (
          <>
            {notice ? (
              <div className="admin-notice" role="status">
                <small>{notice}</small>
              </div>
            ) : null}
            {fixture ? (
              <p className="admin-note">
                <small>Isolated preview fixture: evidence and review actions are disabled.</small>
              </p>
            ) : null}

            <AdminSection title="Report">
              <div className="u-between">
                <b>{reportCategoryLabel(detail.category)}</b>
                {reportStatusBadge(detail.status)}
              </div>
              <p className="admin-report-reason">{detail.reason}</p>
              <AdminFacts
                facts={[
                  ['Reported user', targetLabel(detail)],
                  [
                    'Reporter',
                    detail.reporterKind
                      ? `${detail.reporterKind === 'guest' ? 'Guest' : 'Member'}${detail.reporterRef ? ` \u00b7 ${detail.reporterRef}` : ''}`
                      : '\u2014',
                  ],
                  ['Received', formatDateTime(detail.createdAt)],
                  ['Last update', formatDateTime(detail.updatedAt)],
                  ['Evidence items', String(detail.evidenceCount)],
                ]}
              />
            </AdminSection>

            <AdminSection title="Evidence">
              {detail.evidence.length === 0 ? (
                <p className="admin-note">
                  <small>No evidence has been attached to this report.</small>
                </p>
              ) : (
                <ul className="admin-list">
                  {detail.evidence.map((item, index) => (
                    <li key={`${item.createdAt}-${index}`}>
                      <div className="u-between">
                        <b>{EVIDENCE_KIND_LABELS[item.kind] ?? item.kind}</b>
                        <small>{formatDateTime(item.createdAt)}</small>
                      </div>
                      <p className="admin-evidence">{item.content}</p>
                      {item.sourceRef ? <small>Reference: {item.sourceRef}</small> : null}
                    </li>
                  ))}
                </ul>
              )}
            </AdminSection>

            <AdminSection title="Reported account">
              {detail.targetSummary ? (
                <>
                  <AdminFacts
                    facts={[
                      ['Account ID', detail.targetSummary.handle],
                      ['Status', detail.targetSummary.status],
                      [
                        'University',
                        detail.targetSummary.universityName ??
                          detail.targetSummary.universityShort ??
                          '\u2014',
                      ],
                      ['Joined', formatDateTime(detail.targetSummary.createdAt)],
                    ]}
                  />
                  {detail.targetHistory.length > 0 ? (
                    <ul className="admin-list">
                      {detail.targetHistory.map((entry, index) => (
                        <li key={`${entry.createdAt}-${index}`}>
                          <div className="u-between">
                            <b>{moderationActionLabel(entry.action)}</b>
                            <small>{auditSourceLabel(entry.source)}</small>
                          </div>
                          {entry.note ? <small>{entry.note}</small> : null}
                          <small>{formatDateTime(entry.createdAt)}</small>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="admin-note">
                      <small>No earlier moderation history for this account.</small>
                    </p>
                  )}
                </>
              ) : (
                <p className="admin-note">
                  <small>
                    The reported account is not a member profile, or it is no longer available.
                  </small>
                </p>
              )}
            </AdminSection>

            {fixture ? null : (
              <AdminSection title="Owner review">
                <TextAreaField
                  id="admin-report-notes"
                  label="Owner notes"
                  value={notes}
                  rows={3}
                  maxLength={2000}
                  placeholder="Write what you checked and why you decided"
                  hint="Saved together with the status change. Only the owner can read these notes."
                  disabled={detail.status === 'RESOLVED' || detail.status === 'DISMISSED'}
                  onChange={(event) => {
                    setNotes(event.target.value)
                    setNotice(null)
                  }}
                />
                {detail.status === 'RESOLVED' || detail.status === 'DISMISSED' ? (
                  <p className="admin-note">
                    <small>
                      {detail.status === 'RESOLVED' ? 'Resolved' : 'Dismissed'}
                      {detail.resolvedAt ? ` on ${formatDateTime(detail.resolvedAt)}` : ''}. This
                      report is closed.
                    </small>
                  </p>
                ) : (
                  <div className="admin-actions">
                    {canReview ? (
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => {
                          setNotice(null)
                          setPending('UNDER_REVIEW')
                        }}
                      >
                        Start review
                      </button>
                    ) : null}
                    {canDecide ? (
                      <>
                        <button
                          type="button"
                          className="btn ghost sm"
                          onClick={() => {
                            setNotice(null)
                            setPending('RESOLVED')
                          }}
                        >
                          Resolve
                        </button>
                        <button
                          type="button"
                          className="btn ghost sm"
                          onClick={() => {
                            setNotice(null)
                            setPending('DISMISSED')
                          }}
                        >
                          Dismiss
                        </button>
                      </>
                    ) : null}
                  </div>
                )}
              </AdminSection>
            )}

            <AdminSection title="Audit trail">
              {detail.auditTrail.length === 0 ? (
                <p className="admin-note">
                  <small>No audit events yet.</small>
                </p>
              ) : (
                <ul className="admin-list">
                  {detail.auditTrail.map((entry) => (
                    <li key={entry.id}>
                      <div className="u-between">
                        <b>{auditActionLabel(entry.action)}</b>
                        <small>{formatDateTime(entry.createdAt)}</small>
                      </div>
                      {entry.reason ? <small>Reason: {entry.reason}</small> : null}
                      <small>
                        {entry.actorLabel ?? 'Owner'}
                        {entry.targetRef ? ` \u00b7 ${entry.targetRef}` : ''}
                      </small>
                    </li>
                  ))}
                </ul>
              )}
            </AdminSection>
          </>
        ) : null}
      </AdminDrawer>

      {fixture ? null : (
        <AdminConfirmDialog
          open={pending !== null && transitionCopy !== null}
          onClose={() => setPending(null)}
          title={transitionCopy?.title ?? ''}
          description={transitionCopy?.description}
          confirmLabel={transitionCopy?.confirm ?? 'Confirm'}
          onConfirm={() => (pending ? applyTransition(pending) : Promise.resolve(null))}
        />
      )}
    </div>
  )
}

/**
 * `/admin/reports` (Phase 20, screen 34, P20.05): the owner report queue with
 * status tabs, search, cursor pagination and the review drawer (authorized
 * evidence only, owner notes, status transitions and audit trail).
 */
export function AdminReportsView() {
  return <AdminConsole active="reports">{(ctx) => <ReportsConsole {...ctx} />}</AdminConsole>
}
