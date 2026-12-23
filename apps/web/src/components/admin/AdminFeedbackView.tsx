'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AdminFeedbackDetail,
  AdminFeedbackList,
  AdminFeedbackRow,
  AdminFeedbackTab,
  FeedbackCategory,
} from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import {
  auditActionLabel,
  fetchAdminFeedback,
  fetchAdminFeedbackDetail,
  formatDateTime,
  formatFeedbackAge,
  transitionAdminFeedback,
} from '@/lib/admin-api'
import { AdminConsole, type AdminConsoleContext } from './AdminConsole'
import { AdminConfirmDialog } from './AdminActionDialog'
import {
  AdminDrawer,
  AdminFacts,
  AdminFilterMenu,
  AdminHandle,
  AdminPager,
  AdminSearch,
  AdminSection,
  AdminState,
  adminErrorMessage,
  feedbackStatusBadge,
  isAdminSessionLost,
} from './AdminUi'

const FEEDBACK_TABS: readonly { key: AdminFeedbackTab; label: string }[] = [
  { key: 'inbox', label: 'Inbox' },
  { key: 'reviewed', label: 'Reviewed' },
  { key: 'archived', label: 'Archived' },
]

const TAB_STATUS: Readonly<Record<AdminFeedbackTab, AdminFeedbackRow['status'] | null>> = {
  inbox: 'NEW',
  reviewed: 'REVIEWED',
  archived: 'ARCHIVED',
}

const CATEGORY_LABELS: Readonly<Record<FeedbackCategory, string>> = {
  GENERAL_FEEDBACK: 'General feedback',
  BUG_REPORT: 'Bug report',
  FEATURE_REQUEST: 'Feature request',
  UI_UX: 'UI / UX',
  MATCHMAKING: 'Matchmaking',
  GAMES: 'Games',
  SAFETY_MODERATION: 'Safety & moderation',
  OTHER: 'Other',
}

const CATEGORY_OPTIONS = [
  { value: '', label: 'All categories' },
  ...(Object.keys(CATEGORY_LABELS) as FeedbackCategory[]).map((key) => ({
    value: key,
    label: CATEGORY_LABELS[key],
  })),
]

const RATING_OPTIONS = [
  { value: '', label: 'Any rating' },
  { value: '5', label: '5 stars' },
  { value: '4', label: '4 stars' },
  { value: '3', label: '3 stars' },
  { value: '2', label: '2 stars' },
  { value: '1', label: '1 star' },
]

export function feedbackCategoryLabel(category: FeedbackCategory): string {
  return CATEGORY_LABELS[category] ?? category
}

type PendingTransition = { ref: string; status: 'REVIEWED' | 'ARCHIVED'; author: string }

function Stars({ rating }: { rating: number | null }) {
  const filled = rating ?? 0
  return (
    <span
      className="u-row admin-stars"
      style={{ gap: 4 }}
      role="img"
      aria-label={rating === null ? 'No rating' : `Rated ${rating} out of 5`}
    >
      {[1, 2, 3, 4, 5].map((index) => (
        <span
          key={index}
          className={index <= filled ? 'admin-star' : 'admin-star admin-star--empty'}
        >
          <PixelIcon name="star" size={20} />
        </span>
      ))}
    </span>
  )
}

function FeedbackConsole({ fixture, session, onSessionLost }: AdminConsoleContext) {
  const seed = fixture?.feedback ?? null
  const frozenNow = fixture?.frozenNow
  const [now, setNow] = useState(() => frozenNow ?? Date.now())
  const [tab, setTab] = useState<AdminFeedbackTab>('inbox')
  const [category, setCategory] = useState('')
  const [rating, setRating] = useState('')
  const [qInput, setQInput] = useState('')
  const [q, setQ] = useState('')
  const [cursors, setCursors] = useState<(string | null)[]>([null])
  const [page, setPage] = useState(0)
  const [data, setData] = useState<AdminFeedbackList | null>(null)
  const [loading, setLoading] = useState(seed === null)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const [selected, setSelected] = useState<AdminFeedbackRow | null>(null)
  const [detail, setDetail] = useState<AdminFeedbackDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailKey, setDetailKey] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingTransition | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current)
    }
  }, [])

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
    fetchAdminFeedback({
      tab,
      category: category ? (category as FeedbackCategory) : '',
      rating: rating ? Number(rating) : null,
      q: q || undefined,
      cursor,
    })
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
        setError(adminErrorMessage(caught, 'The feedback inbox could not be loaded.'))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [seed, session, tab, category, rating, q, cursor, reloadKey, onSessionLost])

  const list: AdminFeedbackList | null = useMemo(() => {
    if (!seed) return data
    const needle = q.toLowerCase()
    const wanted = TAB_STATUS[tab]
    const items = seed.items.filter((row) => {
      if (wanted && row.status !== wanted) return false
      if (category && row.category !== category) return false
      if (rating && row.rating !== Number(rating)) return false
      if (!needle) return true
      const haystack =
        `${row.authorLabel}${row.authorTag ? `#${row.authorTag}` : ''} ${row.body} ${feedbackCategoryLabel(row.category)}`.toLowerCase()
      return haystack.includes(needle)
    })
    return { items, nextCursor: null }
  }, [seed, data, tab, category, rating, q])

  const rows = list?.items ?? []
  const filtered = q !== '' || category !== '' || rating !== '' || tab !== 'inbox'

  useEffect(() => {
    if (!selected) return
    if (seed) {
      setDetail({ ...selected, auditTrail: [] })
      setDetailError(null)
      setDetailLoading(false)
      return
    }
    if (!session) return
    let cancelled = false
    setDetailLoading(true)
    setDetailError(null)
    fetchAdminFeedbackDetail(selected.publicRef)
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
        setDetailError(adminErrorMessage(caught, 'This feedback could not be loaded.'))
        setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selected, seed, session, detailKey, onSessionLost])

  function flash(message: string) {
    setNotice(message)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(null), 6000)
  }

  function openFeedback(row: AdminFeedbackRow) {
    setSelected(row)
    setDetail(null)
    setDetailError(null)
  }

  const changeTab = useCallback((next: AdminFeedbackTab) => {
    setTab(next)
    setCursors([null])
    setPage(0)
  }, [])
  const changeCategory = useCallback((next: string) => {
    setCategory(next)
    setCursors([null])
    setPage(0)
  }, [])
  const changeRating = useCallback((next: string) => {
    setRating(next)
    setCursors([null])
    setPage(0)
  }, [])

  function resetFilters() {
    setQInput('')
    setQ('')
    setTab('inbox')
    setCategory('')
    setRating('')
    setCursors([null])
    setPage(0)
  }

  async function applyTransition(target: PendingTransition): Promise<string | null> {
    try {
      const next = await transitionAdminFeedback(target.ref, target.status)
      if (selected?.publicRef === target.ref) {
        setDetail(next)
        if (next.status === 'ARCHIVED') setSelected(null)
      }
      flash(
        target.status === 'REVIEWED'
          ? `Feedback from ${target.author} marked as reviewed.`
          : `Feedback from ${target.author} archived.`,
      )
      setReloadKey((value) => value + 1)
      return null
    } catch (caught) {
      if (isAdminSessionLost(caught)) {
        onSessionLost()
        return null
      }
      return adminErrorMessage(caught, 'The feedback status could not be changed.')
    }
  }

  function authorText(row: AdminFeedbackRow): string {
    return row.authorTag ? `${row.authorLabel}#${row.authorTag}` : row.authorLabel
  }

  const current = detail ?? selected
  const pagerVisible = page > 0 || Boolean(list?.nextCursor)
  const confirmTitle =
    pending?.status === 'ARCHIVED' ? 'Archive this feedback' : 'Mark this feedback as reviewed'
  const confirmDescription =
    pending?.status === 'ARCHIVED'
      ? 'Archived feedback leaves the inbox and is kept for reference. The change is written to the audit trail.'
      : 'Reviewed feedback leaves the inbox and moves to the Reviewed tab. The change is written to the audit trail.'
  const confirmLabel = pending?.status === 'ARCHIVED' ? 'Archive feedback' : 'Mark reviewed'

  return (
    <div className="u-col admin-view" style={{ gap: 32 }}>
      <div className="u-between admin-toolbar">
        <h2>Feedback</h2>
        <AdminSearch
          value={qInput}
          onChange={setQInput}
          placeholder="Search feedback"
          label="Search feedback"
        />
      </div>

      <div className="u-row admin-tabbar u-wrap" style={{ gap: 12 }}>
        <div className="u-row" style={{ gap: 12 }} role="tablist" aria-label="Feedback status">
          {FEEDBACK_TABS.map((item) => {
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
        <div className="u-grow" />
        {fixture ? null : (
          <AdminFilterMenu
            label="Any rating"
            value={rating}
            options={RATING_OPTIONS}
            onChange={changeRating}
          />
        )}
        <AdminFilterMenu
          label="All categories"
          value={category}
          options={CATEGORY_OPTIONS}
          onChange={changeCategory}
        />
      </div>

      {notice ? (
        <div className="admin-notice" role="status">
          <small>{notice}</small>
        </div>
      ) : null}

      <div className="panel">
        <div className="u-col" style={{ gap: 0 }}>
          {loading && !list ? (
            <AdminState kind="loading" title="Loading feedback\u2026" />
          ) : error && !list ? (
            <AdminState
              kind="error"
              title="The feedback inbox could not be loaded"
              message={error}
              onRetry={() => setReloadKey((value) => value + 1)}
            />
          ) : rows.length === 0 ? (
            <AdminState
              kind="empty"
              title={filtered ? 'No feedback matches this view' : 'The inbox is empty'}
              message={
                filtered
                  ? 'Try another tab, rating or category, or clear the filters.'
                  : 'New feedback from members and guests lands here for review.'
              }
            >
              {filtered ? (
                <button type="button" className="btn ghost sm" onClick={resetFilters}>
                  Clear filters
                </button>
              ) : null}
            </AdminState>
          ) : (
            <div className="admin-feedback-list" aria-busy={loading || undefined}>
              {rows.map((row) => (
                <div className="item" key={row.publicRef} data-feedback={row.publicRef}>
                  <div className="u-col" style={{ gap: 6, width: '100%' }}>
                    <div className="u-between">
                      <div className="u-row" style={{ gap: 12 }}>
                        <button
                          type="button"
                          className="admin-name-button"
                          aria-label={`Open feedback from ${authorText(row)}`}
                          onClick={() => openFeedback(row)}
                        >
                          <AdminHandle nickname={row.authorLabel} tag={row.authorTag} />
                        </button>
                        {row.authorKind === 'guest' ? null : (
                          <small> · {feedbackCategoryLabel(row.category)}</small>
                        )}
                      </div>
                      <Stars rating={row.rating} />
                    </div>
                    <p>{row.body}</p>
                    <div className="u-between">
                      <small>{formatFeedbackAge(row.createdAt, now)}</small>
                      {row.status === 'ARCHIVED' ? (
                        <small>Archived</small>
                      ) : (
                        <button
                          type="button"
                          className="admin-rowlink"
                          aria-label={
                            row.status === 'NEW'
                              ? `Mark feedback from ${authorText(row)} as reviewed`
                              : `Archive feedback from ${authorText(row)}`
                          }
                          onClick={() =>
                            setPending({
                              ref: row.publicRef,
                              status: row.status === 'NEW' ? 'REVIEWED' : 'ARCHIVED',
                              author: authorText(row),
                            })
                          }
                        >
                          <span className="red">
                            <b>{row.status === 'NEW' ? 'Mark reviewed' : 'Archive'}</b>
                          </span>
                          <PixelIcon name="external" size={16} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {pagerVisible ? (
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
      ) : null}

      <AdminDrawer
        open={selected !== null}
        onClose={() => {
          setSelected(null)
          setPending(null)
        }}
        title={current ? `Feedback \u00b7 ${authorText(current)}` : 'Feedback'}
      >
        {detailLoading && !detail ? (
          <AdminState kind="loading" title="Loading feedback\u2026" />
        ) : detailError && !detail ? (
          <AdminState
            kind="error"
            title="This feedback could not be loaded"
            message={detailError}
            onRetry={() => setDetailKey((value) => value + 1)}
          />
        ) : detail && current ? (
          <>
            {fixture ? (
              <p className="admin-note">
                <small>Isolated preview fixture: review and archive actions are disabled.</small>
              </p>
            ) : null}
            <AdminSection title="Message">
              <div className="u-between">
                <b>{feedbackCategoryLabel(detail.category)}</b>
                {feedbackStatusBadge(detail.status)}
              </div>
              <p className="admin-report-reason">{detail.body}</p>
              <Stars rating={detail.rating} />
            </AdminSection>
            <AdminSection title="Details">
              <AdminFacts
                facts={[
                  ['From', authorText(detail)],
                  ['Account type', detail.authorKind === 'guest' ? 'Guest' : 'Member'],
                  ['Category', feedbackCategoryLabel(detail.category)],
                  ['Rating', detail.rating === null ? 'Not rated' : `${detail.rating} out of 5`],
                  ['Received', formatDateTime(detail.createdAt)],
                  ['Reviewed', detail.reviewedAt ? formatDateTime(detail.reviewedAt) : '\u2014'],
                  ['Archived', detail.archivedAt ? formatDateTime(detail.archivedAt) : '\u2014'],
                ]}
              />
              {fixture ? null : (
                <div className="admin-actions">
                  {detail.status === 'NEW' ? (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() =>
                        setPending({
                          ref: detail.publicRef,
                          status: 'REVIEWED',
                          author: authorText(detail),
                        })
                      }
                    >
                      Mark reviewed
                    </button>
                  ) : null}
                  {detail.status !== 'ARCHIVED' ? (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() =>
                        setPending({
                          ref: detail.publicRef,
                          status: 'ARCHIVED',
                          author: authorText(detail),
                        })
                      }
                    >
                      Archive
                    </button>
                  ) : null}
                </div>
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
        <AdminConfirmDialog
          open={pending !== null}
          onClose={() => setPending(null)}
          title={confirmTitle}
          description={confirmDescription}
          confirmLabel={confirmLabel}
          onConfirm={() => (pending ? applyTransition(pending) : Promise.resolve(null))}
        />
      )}
    </div>
  )
}

/**
 * `/admin/feedback` (Phase 20, screen 36, P20.05): the owner feedback inbox
 * with Inbox / Reviewed / Archived tabs, category and rating filters, search
 * and cursor pagination; rows open the detail drawer and can be marked
 * reviewed or archived.
 */
export function AdminFeedbackView() {
  return <AdminConsole active="feedback">{(ctx) => <FeedbackConsole {...ctx} />}</AdminConsole>
}
