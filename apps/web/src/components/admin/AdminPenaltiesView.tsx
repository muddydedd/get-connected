'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  AdminPenaltyDetail,
  AdminPenaltyList,
  AdminPenaltyRow,
  AdminPenaltyTab,
} from '@getconnected/contracts'
import { Avatar } from '@/components/ui/Avatar'
import {
  auditActionLabel,
  fetchAdminPenalties,
  fetchAdminPenalty,
  formatCountdown,
  formatDateTime,
  liftAdminPenalty,
  penaltyReasonLabel,
  resolveAdminAppeal,
} from '@/lib/admin-api'
import { AdminConsole, type AdminConsoleContext } from './AdminConsole'
import { AdminActionDialog, type AdminActionSubmit } from './AdminActionDialog'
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
  appealStatusBadge,
  auditSourceLabel,
  isAdminSessionLost,
  moderationActionLabel,
  penaltyKindLabel,
} from './AdminUi'

const PENALTY_TABS: readonly AdminPenaltyTab[] = ['active', 'appeals', 'history']

const TAB_LABELS: Readonly<Record<AdminPenaltyTab, string>> = {
  active: 'Active',
  appeals: 'Appeals',
  history: 'History',
}

type DialogState =
  { kind: 'lift' } | { kind: 'appeal'; appealRef: string; decision: 'GRANTED' | 'DENIED' }

function remainingSeconds(expiresAt: string, now: number): number {
  const end = Date.parse(expiresAt)
  if (Number.isNaN(end)) return 0
  return Math.max(0, Math.floor((end - now) / 1000))
}

function TimeLeft({ row, now }: { row: AdminPenaltyRow; now: number }) {
  if (row.permanent) return <b>Permanent</b>
  if (row.liftedAt) return <small>Lifted</small>
  const seconds = remainingSeconds(row.expiresAt, now)
  if (seconds <= 0) return <small>Expired</small>
  return <b>{formatCountdown(seconds)}</b>
}

function AppealCell({ row }: { row: AdminPenaltyRow }) {
  if (!row.appeal) return <small>None</small>
  return <>{appealStatusBadge(row.appeal.status)}</>
}

function PenaltiesConsole({ fixture, session, onSessionLost }: AdminConsoleContext) {
  const seed = fixture?.penalties ?? null
  const frozenNow = fixture?.frozenNow
  const [now, setNow] = useState(() => frozenNow ?? Date.now())
  const [tab, setTab] = useState<AdminPenaltyTab>('active')
  const [qInput, setQInput] = useState('')
  const [q, setQ] = useState('')
  const [cursors, setCursors] = useState<(string | null)[]>([null])
  const [page, setPage] = useState(0)
  const [data, setData] = useState<AdminPenaltyList | null>(null)
  const [loading, setLoading] = useState(seed === null)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const [selected, setSelected] = useState<AdminPenaltyRow | null>(null)
  const [detail, setDetail] = useState<AdminPenaltyDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailKey, setDetailKey] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [dialog, setDialog] = useState<DialogState | null>(null)

  // Countdowns tick every second while the live console is open.
  useEffect(() => {
    if (frozenNow !== undefined) {
      setNow(frozenNow)
      return
    }
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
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
    fetchAdminPenalties({ tab, q: q || undefined, cursor })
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
        setError(adminErrorMessage(caught, 'The penalty queue could not be loaded.'))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [seed, session, tab, q, cursor, reloadKey, onSessionLost])

  const list: AdminPenaltyList | null = useMemo(() => {
    if (!seed) return data
    const needle = q.toLowerCase()
    const items = seed.items.filter((row) => {
      if (tab === 'appeals' && !row.appeal) return false
      if (tab === 'history' && !row.liftedAt && !row.permanent) return false
      if (tab === 'active' && row.liftedAt) return false
      if (!needle) return true
      const user = row.user ? `${row.user.nickname}#${row.user.tag}` : (row.guestLabel ?? 'guest')
      return `${user} ${penaltyReasonLabel(row)}`.toLowerCase().includes(needle)
    })
    return { items, nextCursor: null, appealsCount: seed.appealsCount }
  }, [seed, data, tab, q])

  // Fixture: the active tab is the reference frame; other tabs reuse rows.
  const rows = list?.items ?? []
  const filtered = q !== ''

  useEffect(() => {
    if (!selected) return
    if (seed) {
      setDetail({
        ...selected,
        appeals: selected.appeal
          ? [
              {
                publicRef: selected.appeal.publicRef,
                penaltyRef: selected.publicRef,
                message: 'I would like this penalty reviewed.',
                status: selected.appeal.status,
                createdAt: selected.appeal.createdAt,
                reviewedAt: null,
                resolutionNote: null,
                reviewerLabel: null,
              },
            ]
          : [],
        moderationHistory: [],
        auditTrail: [],
        canLift: false,
      })
      setDetailError(null)
      setDetailLoading(false)
      return
    }
    if (!session) return
    let cancelled = false
    setDetailLoading(true)
    setDetailError(null)
    fetchAdminPenalty(selected.publicRef)
      .then((result) => {
        if (cancelled) return
        setDetail(result)
        setDetailLoading(false)
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        if (isAdminSessionLost(caught)) {
          onSessionLost()
          return
        }
        setDetailError(adminErrorMessage(caught, 'This penalty could not be loaded.'))
        setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selected, seed, session, detailKey, onSessionLost])

  function openPenalty(row: AdminPenaltyRow) {
    setSelected(row)
    setDetail(null)
    setNotice(null)
    setDialog(null)
  }

  function closeDrawer() {
    setSelected(null)
    setDialog(null)
    setNotice(null)
  }

  const changeTab = useCallback((next: AdminPenaltyTab) => {
    setTab(next)
    setCursors([null])
    setPage(0)
  }, [])

  function resetFilters() {
    setQInput('')
    setQ('')
    setCursors([null])
    setPage(0)
  }

  const appealsCount = list?.appealsCount ?? 0

  /** Lift the active penalty (fresh MFA window or a code typed in the dialog). */
  async function submitLift(input: AdminActionSubmit): Promise<string | null> {
    if (!selected) return null
    try {
      const result = await liftAdminPenalty(selected.publicRef, {
        reason: input.reason,
        ...(input.code ? { code: input.code } : {}),
      })
      setDetail(result.penalty)
      setNotice(result.message)
      setReloadKey((value) => value + 1)
      return null
    } catch (caught) {
      if (isAdminSessionLost(caught)) {
        onSessionLost()
        return null
      }
      return adminErrorMessage(caught, 'The penalty could not be lifted.')
    }
  }

  /** Grant or deny an appeal; granting also lifts the linked penalty. */
  async function submitAppeal(input: AdminActionSubmit): Promise<string | null> {
    if (!dialog || dialog.kind !== 'appeal') return null
    try {
      const result = await resolveAdminAppeal(dialog.appealRef, {
        decision: dialog.decision,
        resolutionNote: input.reason,
        ...(input.code ? { code: input.code } : {}),
      })
      setNotice(result.message)
      setReloadKey((value) => value + 1)
      setDetailKey((value) => value + 1)
      return null
    } catch (caught) {
      if (isAdminSessionLost(caught)) {
        onSessionLost()
        return null
      }
      return adminErrorMessage(caught, 'The appeal decision could not be saved.')
    }
  }

  const current = detail ?? selected
  const currentUser = current?.user ?? null
  const appealDialogOpen = dialog?.kind === 'appeal'

  return (
    <div className="u-col admin-view" style={{ gap: 32 }}>
      <div className="u-between admin-toolbar">
        <h2>Penalties</h2>
        <AdminSearch
          value={qInput}
          onChange={setQInput}
          placeholder="Search penalties"
          label="Search penalties"
        />
      </div>

      <div
        className="u-row admin-tabbar"
        style={{ gap: 12 }}
        role="tablist"
        aria-label="Penalty views"
      >
        {PENALTY_TABS.map((key) => {
          const active = key === tab
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              className={active ? 'btn sel sm' : 'btn ghost sm'}
              onClick={() => changeTab(key)}
            >
              {key === 'appeals' ? `${TAB_LABELS[key]}  \u00b7  ${appealsCount}` : TAB_LABELS[key]}
            </button>
          )
        })}
      </div>

      <div className="panel" style={{ padding: '15px 0' }}>
        <div className="admin-cols admin-cols--head">
          <small>User</small>
          <small>Reason</small>
          <small>Time left</small>
          <small>Appeal</small>
          <small />
        </div>
        <div className="line" />
        <div className="admin-table-scroll">
          <div
            className="admin-table"
            role="table"
            aria-label="Penalties"
            aria-busy={loading || undefined}
          >
            {loading && !list ? (
              <AdminState kind="loading" title="Loading penalties\u2026" />
            ) : error && !list ? (
              <AdminState
                kind="error"
                title="The penalty queue could not be loaded"
                message={error}
                onRetry={() => setReloadKey((value) => value + 1)}
              />
            ) : rows.length === 0 ? (
              <AdminState
                kind="empty"
                title={
                  filtered
                    ? 'No penalties match this search'
                    : `No ${TAB_LABELS[tab].toLowerCase()} penalties`
                }
                message={
                  filtered
                    ? 'Try a different name or ID, or clear the search.'
                    : tab === 'appeals'
                      ? 'Appeals from penalized members and guests appear here for a decision.'
                      : tab === 'history'
                        ? 'Lifted and expired penalties are kept here for reference.'
                        : 'There are no active sanctions right now.'
                }
              >
                {filtered ? (
                  <button type="button" className="btn ghost sm" onClick={resetFilters}>
                    Clear search
                  </button>
                ) : null}
              </AdminState>
            ) : (
              rows.map((row) => (
                <div className="admin-cols admin-cols--row" role="row" key={row.publicRef}>
                  <div role="cell">
                    <div className="u-row" style={{ gap: 12 }}>
                      <Avatar avatarKey={row.user?.avatarKey ?? null} size={37} />
                      <div className="u-col" style={{ gap: 1 }}>
                        {row.user ? (
                          <AdminHandle nickname={row.user.nickname} tag={row.user.tag} />
                        ) : (
                          <b>{row.guestLabel ?? 'Guest'}</b>
                        )}
                        <small>
                          {row.violations} violation{row.violations === 1 ? '' : 's'}
                        </small>
                      </div>
                    </div>
                  </div>
                  <div role="cell">{penaltyReasonLabel(row)}</div>
                  <div role="cell">
                    <TimeLeft row={row} now={now} />
                  </div>
                  <div role="cell">
                    <AppealCell row={row} />
                  </div>
                  <div role="cell">
                    <AdminRowLink
                      onClick={() => openPenalty(row)}
                      label={`Review penalty for ${row.user ? `${row.user.nickname}#${row.user.tag}` : (row.guestLabel ?? 'guest')}`}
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
        title={
          current
            ? `Penalty \u00b7 ${current.user ? `${current.user.nickname}#${current.user.tag}` : (current.guestLabel ?? 'Guest')}`
            : 'Penalty'
        }
      >
        {detailLoading && !detail ? (
          <AdminState kind="loading" title="Loading penalty\u2026" />
        ) : detailError && !detail ? (
          <AdminState
            kind="error"
            title="This penalty could not be loaded"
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
                <small>
                  Isolated preview fixture: lifting penalties and deciding appeals are disabled.
                </small>
              </p>
            ) : null}

            <AdminSection title="Penalty">
              <div className="u-between">
                <b>{penaltyReasonLabel(detail)}</b>
                {detail.liftedAt ? (
                  <span className="badge admin-badge-muted">Lifted</span>
                ) : detail.permanent ? (
                  <span className="badge admin-badge-danger">Permanent</span>
                ) : remainingSeconds(detail.expiresAt, now) > 0 ? (
                  <span className="badge admin-badge-pending">
                    {formatCountdown(remainingSeconds(detail.expiresAt, now))} left
                  </span>
                ) : (
                  <span className="badge admin-badge-muted">Expired</span>
                )}
              </div>
              {currentUser ? (
                <div className="u-row" style={{ gap: 12 }}>
                  <Avatar avatarKey={currentUser.avatarKey} size={40} />
                  <div className="u-col" style={{ gap: 2 }}>
                    <AdminHandle nickname={currentUser.nickname} tag={currentUser.tag} />
                    <small>
                      {currentUser.universityShort ?? 'Member'} · {currentUser.status.toLowerCase()}
                    </small>
                  </div>
                </div>
              ) : null}
              <AdminFacts
                facts={[
                  ['Type', penaltyKindLabel(detail.kind, detail.permanent)],
                  ['Started', formatDateTime(detail.startsAt)],
                  ['Ends', detail.permanent ? 'Permanent' : formatDateTime(detail.expiresAt)],
                  [
                    'Time left',
                    detail.liftedAt
                      ? 'Lifted'
                      : detail.permanent
                        ? 'Permanent'
                        : formatCountdown(remainingSeconds(detail.expiresAt, now)),
                  ],
                  ['Violations', String(detail.violations)],
                  ...(detail.liftedAt
                    ? ([
                        ['Lifted', formatDateTime(detail.liftedAt)],
                        ['Lift reason', detail.liftReason ?? '\u2014'],
                      ] as const)
                    : []),
                ]}
              />
              {detail.canLift && !fixture ? (
                <div className="admin-actions">
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => {
                      setNotice(null)
                      setDialog({ kind: 'lift' })
                    }}
                  >
                    Lift penalty
                  </button>
                </div>
              ) : null}
            </AdminSection>

            <AdminSection title="Appeals">
              {detail.appeals.length === 0 ? (
                <p className="admin-note">
                  <small>No appeals have been filed against this penalty.</small>
                </p>
              ) : (
                <ul className="admin-list">
                  {detail.appeals.map((appeal) => {
                    const open = appeal.status === 'OPEN' || appeal.status === 'UNDER_REVIEW'
                    return (
                      <li key={appeal.publicRef}>
                        <div className="u-between">
                          <b>Appeal</b>
                          {appealStatusBadge(appeal.status)}
                        </div>
                        <p className="admin-evidence">{appeal.message}</p>
                        <small>Filed {formatDateTime(appeal.createdAt)}</small>
                        {appeal.resolutionNote ? (
                          <small>
                            Decision: {appeal.resolutionNote}
                            {appeal.reviewerLabel ? ` \u00b7 ${appeal.reviewerLabel}` : ''}
                            {appeal.reviewedAt
                              ? ` \u00b7 ${formatDateTime(appeal.reviewedAt)}`
                              : ''}
                          </small>
                        ) : null}
                        {open && !fixture ? (
                          <div className="admin-actions">
                            <button
                              type="button"
                              className="btn ghost sm"
                              onClick={() => {
                                setNotice(null)
                                setDialog({
                                  kind: 'appeal',
                                  appealRef: appeal.publicRef,
                                  decision: 'GRANTED',
                                })
                              }}
                            >
                              Grant appeal
                            </button>
                            <button
                              type="button"
                              className="btn ghost sm"
                              onClick={() => {
                                setNotice(null)
                                setDialog({
                                  kind: 'appeal',
                                  appealRef: appeal.publicRef,
                                  decision: 'DENIED',
                                })
                              }}
                            >
                              Deny appeal
                            </button>
                          </div>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              )}
            </AdminSection>

            <AdminSection title="Moderation history">
              {detail.moderationHistory.length === 0 ? (
                <p className="admin-note">
                  <small>No moderation events recorded for this account.</small>
                </p>
              ) : (
                <ul className="admin-list">
                  {detail.moderationHistory.map((entry, index) => (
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
              )}
            </AdminSection>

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
        <>
          <AdminActionDialog
            open={dialog?.kind === 'lift'}
            onClose={() => setDialog(null)}
            title="Lift this penalty"
            description="Ends the sanction now and restores access when no other owner sanction remains."
            confirmLabel="Lift penalty"
            reasonLabel="Reason"
            reasonPlaceholder="Explain why the penalty is being lifted early"
            codeHint="Only needed if you have not confirmed MFA in the last 5 minutes."
            onSubmit={submitLift}
          />
          <AdminActionDialog
            open={appealDialogOpen}
            onClose={() => setDialog(null)}
            title={
              dialog?.kind === 'appeal' && dialog.decision === 'GRANTED'
                ? 'Grant this appeal'
                : 'Deny this appeal'
            }
            description={
              dialog?.kind === 'appeal' && dialog.decision === 'GRANTED'
                ? 'Granting the appeal lifts the linked penalty and restores the account when no other owner sanction remains.'
                : 'Denying the appeal keeps the penalty in place. The member can read your resolution note.'
            }
            confirmLabel={
              dialog?.kind === 'appeal' && dialog.decision === 'GRANTED'
                ? 'Grant appeal'
                : 'Deny appeal'
            }
            reasonLabel="Resolution note"
            reasonPlaceholder="Explain the decision to the member"
            reasonMinLength={4}
            reasonMaxLength={1000}
            codeHint="Only needed if you have not confirmed MFA in the last 5 minutes."
            onSubmit={submitAppeal}
          />
        </>
      )}
    </div>
  )
}

/**
 * `/admin/penalties` (Phase 20, screen 37, P20.05): active sanctions with
 * live remaining times, the appeal queue, history, the lift action and the
 * grant/deny appeal decisions.
 */
export function AdminPenaltiesView() {
  return <AdminConsole active="penalties">{(ctx) => <PenaltiesConsole {...ctx} />}</AdminConsole>
}
