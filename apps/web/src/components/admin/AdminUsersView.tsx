'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ADMIN_BAN_SECONDS,
  ADMIN_SUSPEND_SECONDS,
  type AdminUniversityOption,
  type AdminUserActionRequest,
  type AdminUserDetail,
  type AdminUserList,
  type AdminUserSummary,
} from '@getconnected/contracts'
import { Avatar } from '@/components/ui/Avatar'
import {
  adminUserActionRequest as postUserAction,
  auditActionLabel,
  fetchAdminUniversities,
  fetchAdminUser,
  fetchAdminUsers,
  formatDateTime,
  formatJoinedDate,
  revealAdminPersonal,
} from '@/lib/admin-api'
import { AdminConsole, type AdminConsoleContext } from './AdminConsole'
import {
  AdminActionDialog,
  type AdminActionSubmit,
  type AdminDurationOption,
} from './AdminActionDialog'
import {
  AdminDrawer,
  AdminFacts,
  AdminFilterMenu,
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
  penaltyKindLabel,
  userStatusBadge,
} from './AdminUi'

const STATUS_OPTIONS = [
  { value: '', label: 'Any status' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'BANNED', label: 'Banned' },
] as const

const SUSPEND_OPTIONS: readonly AdminDurationOption[] = ADMIN_SUSPEND_SECONDS.map((seconds) => ({
  value: seconds,
  label:
    seconds < 3600
      ? `${seconds / 60} minutes`
      : seconds < 86400
        ? `${seconds / 3600} hour${seconds === 3600 ? '' : 's'}`
        : `${seconds / 86400} day${seconds === 86400 ? '' : 's'}`,
}))

const BAN_OPTIONS: readonly AdminDurationOption[] = ADMIN_BAN_SECONDS.map((seconds) => ({
  value: seconds,
  label: `${seconds / 86400} day${seconds === 86400 ? '' : 's'}`,
}))

type DialogKind =
  | 'WARN'
  | 'SUSPEND'
  | 'BAN_TIMED'
  | 'BAN_PERMANENT'
  | 'LIFT_PENALTY'
  | 'RESTORE'
  | 'DELETE'
  | 'NOTE'
type RevealField = 'dateOfBirth' | 'gender'

const DIALOG_COPY: Readonly<
  Record<
    DialogKind,
    {
      title: string
      description: string
      confirm: string
      reasonLabel: string
      placeholder: string
      hint?: string
    }
  >
> = {
  WARN: {
    title: 'Issue a warning',
    description:
      'Records a formal warning on this member\u2019s moderation history. The account stays active.',
    confirm: 'Issue warning',
    reasonLabel: 'Reason',
    placeholder: 'Explain what the member did and what must stop',
  },
  SUSPEND: {
    title: 'Suspend this member',
    description:
      'Signs the member out of every session and blocks sign-in until the suspension ends.',
    confirm: 'Suspend member',
    reasonLabel: 'Reason',
    placeholder: 'Explain why this account is being suspended',
  },
  BAN_TIMED: {
    title: 'Ban this member temporarily',
    description: 'Signs the member out everywhere and blocks sign-in until the ban expires.',
    confirm: 'Apply timed ban',
    reasonLabel: 'Reason',
    placeholder: 'Explain why this account is being banned',
  },
  BAN_PERMANENT: {
    title: 'Ban this member permanently',
    description: 'Signs the member out everywhere and blocks sign-in until an owner lifts the ban.',
    confirm: 'Apply permanent ban',
    reasonLabel: 'Reason',
    placeholder: 'Explain why this account is being permanently banned',
  },
  LIFT_PENALTY: {
    title: 'Lift the active penalty',
    description: 'Ends the active sanction now and restores access if no other sanction remains.',
    confirm: 'Lift penalty',
    reasonLabel: 'Reason',
    placeholder: 'Explain why the penalty is being lifted',
  },
  RESTORE: {
    title: 'Restore this member',
    description: 'Clears the owner sanction and returns the account to active status.',
    confirm: 'Restore member',
    reasonLabel: 'Reason',
    placeholder: 'Explain why access is being restored',
  },
  DELETE: {
    title: 'Delete this account permanently',
    description:
      'Removes the account, profile, friendships, DMs, invitations and sessions immediately. Reports, evidence and audit records stay but lose the account link. This cannot be undone.',
    confirm: 'Delete account permanently',
    reasonLabel: 'Reason',
    placeholder: 'Explain why this account is being permanently deleted',
  },
  NOTE: {
    title: 'Add an internal note',
    description: 'Adds an owner-only note to the moderation history. The member never sees it.',
    confirm: 'Save note',
    reasonLabel: 'Internal note',
    placeholder: 'Write a note only the owner can see',
  },
}

interface ActionState {
  kind: DialogKind
  penaltyRef?: string
}

function emptyFixtureDetail(user: AdminUserSummary): AdminUserDetail {
  return {
    user,
    personal: {
      dateOfBirth: { masked: '•• / •• / ••••', revealed: false },
      gender: { masked: '••••', revealed: false },
    },
    bio: null,
    profileCreatedAt: null,
    interests: [],
    hobbies: [],
    activePenalty: null,
    moderationHistory: [],
    reportsAgainstCount: 0,
    deletionRequest: null,
    auditTrail: [],
    deletion: {
      available: false,
      note: 'Isolated preview fixture: account deletion is disabled.',
    },
  }
}

function UsersConsole({ fixture, session, onSessionLost }: AdminConsoleContext) {
  const seed = fixture?.users ?? null
  const [qInput, setQInput] = useState('')
  const [q, setQ] = useState('')
  const [university, setUniversity] = useState('')
  const [status, setStatus] = useState('')
  const [cursors, setCursors] = useState<(string | null)[]>([null])
  const [page, setPage] = useState(0)
  const [data, setData] = useState<AdminUserList | null>(null)
  const [loading, setLoading] = useState(seed === null)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [universities, setUniversities] = useState<readonly AdminUniversityOption[]>(
    seed?.universities ?? [],
  )

  const [selected, setSelected] = useState<AdminUserSummary | null>(null)
  const [detail, setDetail] = useState<AdminUserDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailKey, setDetailKey] = useState(0)
  const [revealed, setRevealed] = useState<{ dateOfBirth?: string; gender?: string }>({})
  const [notice, setNotice] = useState<string | null>(null)
  const [pageNotice, setPageNotice] = useState<string | null>(null)
  const [action, setAction] = useState<ActionState | null>(null)
  const [revealField, setRevealField] = useState<RevealField | null>(null)

  // Debounced search text.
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

  const applyUniversity = useCallback((value: string) => {
    setUniversity(value)
    setCursors([null])
    setPage(0)
  }, [])
  const applyStatus = useCallback((value: string) => {
    setStatus(value)
    setCursors([null])
    setPage(0)
  }, [])
  const resetFilters = useCallback(() => {
    setQInput('')
    setQ('')
    setUniversity('')
    setStatus('')
    setCursors([null])
    setPage(0)
  }, [])

  const cursor = cursors[page] ?? null

  // Live queue fetch (skipped in fixture mode).
  useEffect(() => {
    if (seed) return
    if (!session) return
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchAdminUsers({
      q: q || undefined,
      university: university || undefined,
      status: status ? (status as 'ACTIVE' | 'SUSPENDED' | 'BANNED') : undefined,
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
        setError(adminErrorMessage(caught, 'The user directory could not be loaded.'))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [seed, session, q, university, status, cursor, reloadKey, onSessionLost])

  // University filter options (live mode only; fixture supplies its own).
  useEffect(() => {
    if (seed || !session) return
    let cancelled = false
    fetchAdminUniversities()
      .then((options) => {
        if (!cancelled) setUniversities(options)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [seed, session])

  const universityOptions = useMemo(
    () => [
      { value: '', label: 'All universities' },
      ...universities.map((option) => ({
        value: option.slug,
        label: option.shortName || option.name,
      })),
    ],
    [universities],
  )

  // Fixture rows filtered client-side by the same controls.
  const list: AdminUserList | null = useMemo(() => {
    if (!seed) return data
    const needle = q.toLowerCase()
    const shortName = universities.find((option) => option.slug === university)?.shortName
    const items = seed.items.filter((user) => {
      if (needle && !`${user.nickname}#${user.tag}`.toLowerCase().includes(needle)) return false
      if (university && shortName && user.universityShort !== shortName) return false
      if (status && user.status !== status) return false
      return true
    })
    return { items, nextCursor: null }
  }, [seed, data, q, university, status, universities])

  const rows = list?.items ?? []
  const filtered = q !== '' || university !== '' || status !== ''

  // Detail drawer fetch (live mode).
  useEffect(() => {
    if (!selected) return
    if (seed) {
      setDetail(emptyFixtureDetail(selected))
      setDetailError(null)
      setDetailLoading(false)
      return
    }
    if (!session) return
    let cancelled = false
    setDetailLoading(true)
    setDetailError(null)
    fetchAdminUser(selected.publicRef)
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
        setDetailError(adminErrorMessage(caught, 'This account could not be loaded.'))
        setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selected, seed, session, detailKey, onSessionLost])

  function openUser(user: AdminUserSummary) {
    setPageNotice(null)
    setSelected(user)
    setDetail(null)
    setRevealed({})
    setNotice(null)
    setAction(null)
    setRevealField(null)
  }

  function closeDrawer() {
    setSelected(null)
    setAction(null)
    setRevealField(null)
    setNotice(null)
  }

  const refreshAll = useCallback(() => {
    setReloadKey((value) => value + 1)
    setDetailKey((value) => value + 1)
  }, [])

  /** High-impact action (and internal note): returns an error message or null. */
  async function submitAction(input: AdminActionSubmit): Promise<string | null> {
    if (!selected || !action) return null
    const { kind, penaltyRef } = action
    const body: AdminUserActionRequest = {
      action: kind,
      reason: kind === 'NOTE' ? 'Internal note' : input.reason,
      ...(kind === 'NOTE' ? { note: input.reason } : {}),
      ...(kind === 'SUSPEND' || kind === 'BAN_TIMED'
        ? {
            durationSeconds:
              input.durationSeconds ??
              (kind === 'SUSPEND' ? SUSPEND_OPTIONS[0]?.value : BAN_OPTIONS[0]?.value) ??
              900,
          }
        : {}),
      ...(kind === 'LIFT_PENALTY' && penaltyRef ? { penaltyRef } : {}),
      ...(input.code ? { code: input.code } : {}),
    }
    try {
      const result = await postUserAction(selected.publicRef, body)
      if (kind === 'DELETE') {
        // The account no longer exists: close the drawer, refresh the list and
        // show the server's confirmation above the directory.
        setPageNotice(result.message)
        setSelected(null)
        setDetail(null)
        setNotice(null)
        setReloadKey((value) => value + 1)
        return null
      }
      setNotice(result.message)
      refreshAll()
      return null
    } catch (caught) {
      if (isAdminSessionLost(caught)) {
        onSessionLost()
        return null
      }
      return adminErrorMessage(caught, 'The action could not be completed.')
    }
  }

  /** Audited reveal of one masked personal field (always requires a fresh code). */
  async function submitReveal(input: AdminActionSubmit): Promise<string | null> {
    if (!selected || !revealField) return null
    const field = revealField
    try {
      const result = await revealAdminPersonal(selected.publicRef, {
        field,
        reason: input.reason,
        code: input.code,
      })
      setRevealed((current) => ({ ...current, [field]: result.value }))
      setRevealField(null)
      setNotice('Personal field revealed. The reveal was written to the audit trail.')
      setDetailKey((value) => value + 1)
      return null
    } catch (caught) {
      if (isAdminSessionLost(caught)) {
        onSessionLost()
        return null
      }
      return adminErrorMessage(caught, 'The field could not be revealed.')
    }
  }

  function openDialog(next: ActionState) {
    setNotice(null)
    setAction(next)
  }

  const pagerBusy = loading
  const dialogKind = revealField === null ? (action?.kind ?? null) : null
  const dialogCopy = dialogKind ? DIALOG_COPY[dialogKind] : null
  const activePenalty = detail?.activePenalty ?? null
  const detailUser = detail?.user ?? selected
  const rowClassName = 'admin-cols admin-cols--row'

  return (
    <div className="u-col admin-view" style={{ gap: 32 }}>
      <div className="u-between admin-toolbar">
        <h2>Users</h2>
        <AdminSearch
          value={qInput}
          onChange={setQInput}
          placeholder="Search by name or ID"
          label="Search users by name or ID"
        />
      </div>

      <div className="u-row admin-tabbar" style={{ gap: 12 }}>
        <button
          type="button"
          className={!university && !status ? 'btn sel sm' : 'btn ghost sm'}
          aria-pressed={!university && !status}
          onClick={() => {
            applyUniversity('')
            applyStatus('')
          }}
        >
          All users
        </button>
        <AdminFilterMenu
          label="University"
          value={university}
          options={universityOptions}
          onChange={applyUniversity}
        />
        <AdminFilterMenu
          label="Status"
          value={status}
          options={STATUS_OPTIONS}
          onChange={applyStatus}
        />
      </div>

      {pageNotice ? (
        <div className="admin-notice" role="status">
          <small>{pageNotice}</small>
        </div>
      ) : null}

      <div className="panel" style={{ padding: '15px 0' }}>
        <div className="admin-cols admin-cols--head" aria-hidden={false}>
          <small>Account</small>
          <small>University</small>
          <small>Department</small>
          <small>Status</small>
          <small />
        </div>
        <div className="line" />
        <div className="admin-table-scroll">
          <div
            className="admin-table"
            role="table"
            aria-label="Users"
            aria-busy={loading || undefined}
          >
            {loading && !list ? (
              <AdminState kind="loading" title="Loading users\u2026" />
            ) : error && !list ? (
              <AdminState
                kind="error"
                title="The user directory could not be loaded"
                message={error}
                onRetry={() => setReloadKey((value) => value + 1)}
              />
            ) : rows.length === 0 ? (
              <AdminState
                kind="empty"
                title={filtered ? 'No users match these filters' : 'No users yet'}
                message={
                  filtered
                    ? 'Try a different search or clear the filters to see every account.'
                    : 'New members appear here as soon as they finish signing up.'
                }
              >
                {filtered ? (
                  <button type="button" className="btn ghost sm" onClick={resetFilters}>
                    Clear filters
                  </button>
                ) : null}
              </AdminState>
            ) : (
              rows.map((user) => (
                <div
                  className={rowClassName}
                  role="row"
                  key={user.publicRef}
                  data-user={user.handle}
                >
                  <div role="cell">
                    <div className="u-row" style={{ gap: 12 }}>
                      <Avatar avatarKey={user.avatarKey} size={38} />
                      <div className="u-col" style={{ gap: 1 }}>
                        <AdminHandle nickname={user.nickname} tag={user.tag} />
                        <small>Joined {formatJoinedDate(user.createdAt)}</small>
                      </div>
                    </div>
                  </div>
                  <div role="cell">{user.universityShort ?? '\u2014'}</div>
                  <div role="cell">{user.departmentShort ?? '\u2014'}</div>
                  <div role="cell">{userStatusBadge(user.status)}</div>
                  <div role="cell">
                    <AdminRowLink onClick={() => openUser(user)} label={`View ${user.handle}`}>
                      View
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
        busy={pagerBusy}
        onPrev={() => setPage((value) => Math.max(0, value - 1))}
        onNext={() => {
          const next = list?.nextCursor
          if (!next) return
          setCursors((current) => {
            const copy = current.slice(0, page + 1)
            copy.push(next)
            return copy
          })
          setPage((value) => value + 1)
        }}
      />

      <AdminDrawer
        open={selected !== null}
        onClose={closeDrawer}
        title={detailUser ? `User \u00b7 ${detailUser.nickname}#${detailUser.tag}` : 'User'}
      >
        {detailLoading && !detail ? (
          <AdminState kind="loading" title="Loading account\u2026" />
        ) : detailError && !detail ? (
          <AdminState
            kind="error"
            title="This account could not be loaded"
            message={detailError}
            onRetry={() => setDetailKey((value) => value + 1)}
          />
        ) : detail && detailUser ? (
          <>
            {notice ? (
              <div className="admin-notice" role="status">
                <small>{notice}</small>
              </div>
            ) : null}
            {fixture ? (
              <p className="admin-note">
                <small>
                  Isolated preview fixture: account actions and personal-field reveals are disabled.
                </small>
              </p>
            ) : null}

            <AdminSection title="Profile">
              <div className="u-row" style={{ gap: 12 }}>
                <Avatar avatarKey={detailUser.avatarKey} size={46} />
                <div className="u-col" style={{ gap: 2 }}>
                  <AdminHandle nickname={detailUser.nickname} tag={detailUser.tag} />
                  <small>
                    {detailUser.role === 'owner' ? 'Platform owner' : 'Member'}
                    {detailUser.universityShort ? ` \u00b7 ${detailUser.universityShort}` : ''}
                  </small>
                </div>
                <span className="u-grow" />
                {userStatusBadge(detailUser.status)}
              </div>
              <AdminFacts
                facts={[
                  ['Account ID', detailUser.handle],
                  [
                    'University',
                    detailUser.universityName ?? detailUser.universityShort ?? '\u2014',
                  ],
                  [
                    'Department',
                    detailUser.departmentName ?? detailUser.departmentShort ?? '\u2014',
                  ],
                  ['Joined', formatJoinedDate(detailUser.createdAt)],
                  [
                    'Profile created',
                    detail.profileCreatedAt ? formatDateTime(detail.profileCreatedAt) : '\u2014',
                  ],
                  ['Bio', detail.bio ?? '\u2014'],
                ]}
              />
            </AdminSection>

            <AdminSection title="Personal details">
              <p className="admin-note">
                <small>Masked by default. Every reveal needs a reason and a current code.</small>
              </p>
              <AdminFacts
                facts={[
                  [
                    'Date of birth',
                    <span className="u-row" style={{ gap: 8 }} key="dob">
                      <span>{revealed.dateOfBirth ?? detail.personal.dateOfBirth.masked}</span>
                      {revealed.dateOfBirth || fixture ? null : (
                        <button
                          type="button"
                          className="admin-inline-action"
                          onClick={() => {
                            setNotice(null)
                            setRevealField('dateOfBirth')
                          }}
                        >
                          <b>Reveal</b>
                        </button>
                      )}
                    </span>,
                  ],
                  [
                    'Gender',
                    <span className="u-row" style={{ gap: 8 }} key="gender">
                      <span>{revealed.gender ?? detail.personal.gender.masked}</span>
                      {revealed.gender || fixture ? null : (
                        <button
                          type="button"
                          className="admin-inline-action"
                          onClick={() => {
                            setNotice(null)
                            setRevealField('gender')
                          }}
                        >
                          <b>Reveal</b>
                        </button>
                      )}
                    </span>,
                  ],
                ]}
              />
            </AdminSection>

            <AdminSection title="Interests & hobbies">
              {detail.interests.length === 0 && detail.hobbies.length === 0 ? (
                <p className="admin-note">
                  <small>No interests or hobby tags on this profile yet.</small>
                </p>
              ) : (
                <div className="u-row u-wrap" style={{ gap: 8 }}>
                  {detail.interests.map((interest) => (
                    <span className="tag" key={`i-${interest.slug}`}>
                      {interest.label}
                    </span>
                  ))}
                  {detail.hobbies.map((hobby) => (
                    <span className="tag" key={`h-${hobby.slug}`}>
                      {hobby.tag}
                    </span>
                  ))}
                </div>
              )}
            </AdminSection>

            <AdminSection title="Active penalty">
              {activePenalty ? (
                <>
                  <AdminFacts
                    facts={[
                      ['Reason', activePenalty.reason],
                      ['Type', penaltyKindLabel(activePenalty.kind, activePenalty.permanent)],
                      ['Started', formatDateTime(activePenalty.startsAt)],
                      [
                        'Ends',
                        activePenalty.permanent
                          ? 'Permanent'
                          : formatDateTime(activePenalty.expiresAt),
                      ],
                      ['Appeal', activePenalty.appealStatus ?? 'None'],
                    ]}
                  />
                  {fixture ? null : (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() =>
                        openDialog({ kind: 'LIFT_PENALTY', penaltyRef: activePenalty.publicRef })
                      }
                    >
                      Lift penalty
                    </button>
                  )}
                </>
              ) : (
                <p className="admin-note">
                  <small>No active owner penalty on this account.</small>
                </p>
              )}
            </AdminSection>

            {fixture ? null : (
              <AdminSection title="Owner actions">
                <div className="admin-actions">
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => openDialog({ kind: 'WARN' })}
                  >
                    Warn
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => openDialog({ kind: 'SUSPEND' })}
                  >
                    Suspend
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => openDialog({ kind: 'BAN_TIMED' })}
                  >
                    Timed ban
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => openDialog({ kind: 'BAN_PERMANENT' })}
                  >
                    Permanent ban
                  </button>
                  {detailUser.status !== 'ACTIVE' ? (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => openDialog({ kind: 'RESTORE' })}
                    >
                      Restore
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => openDialog({ kind: 'NOTE' })}
                  >
                    Add note
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={!detail.deletion.available}
                    title={detail.deletion.note}
                    aria-describedby="admin-delete-note"
                    onClick={() => openDialog({ kind: 'DELETE' })}
                  >
                    Delete account
                  </button>
                </div>
                <p className="admin-note" id="admin-delete-note">
                  <small>{detail.deletion.note}</small>
                </p>
              </AdminSection>
            )}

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
                      {entry.note || entry.category ? (
                        <small>{entry.note ?? entry.category}</small>
                      ) : null}
                      <small>{formatDateTime(entry.createdAt)}</small>
                    </li>
                  ))}
                </ul>
              )}
              <p className="admin-note">
                <small>
                  Reports against this account: {detail.reportsAgainstCount}
                  {detail.deletionRequest
                    ? ` \u00b7 Deletion request ${detail.deletionRequest.status.toLowerCase()} (${formatDateTime(detail.deletionRequest.requestedAt)})`
                    : ''}
                </small>
              </p>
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
            open={dialogKind !== null && dialogCopy !== null}
            onClose={() => setAction(null)}
            title={dialogCopy?.title ?? ''}
            description={dialogCopy?.description}
            confirmLabel={dialogCopy?.confirm ?? 'Confirm'}
            reasonLabel={dialogCopy?.reasonLabel}
            reasonPlaceholder={dialogCopy?.placeholder}
            reasonMinLength={dialogKind === 'NOTE' ? 2 : 2}
            reasonMaxLength={dialogKind === 'NOTE' ? 1000 : 500}
            durations={
              dialogKind === 'SUSPEND'
                ? SUSPEND_OPTIONS
                : dialogKind === 'BAN_TIMED'
                  ? BAN_OPTIONS
                  : undefined
            }
            codeRequired={dialogKind === 'BAN_PERMANENT' || dialogKind === 'DELETE'}
            onSubmit={submitAction}
          />
          <AdminActionDialog
            open={revealField !== null}
            onClose={() => setRevealField(null)}
            title={revealField === 'gender' ? 'Reveal gender' : 'Reveal date of birth'}
            description="This value is personal data. The reveal, your reason and the time are written to the audit trail."
            confirmLabel="Reveal value"
            reasonLabel="Reason for access"
            reasonPlaceholder="Explain why you need to see this personal field"
            reasonMinLength={8}
            reasonMaxLength={500}
            codeRequired
            codeHint="Required every time a personal field is revealed."
            onSubmit={submitReveal}
          />
        </>
      )}
    </div>
  )
}

/**
 * `/admin/users` (Phase 20, screen 33, P20.03 / P20.04): the owner user
 * directory with search, university/status filters, cursor pagination and
 * the owner-only detail drawer (masked personal fields, moderation history,
 * actions and audit trail).
 */
export function AdminUsersView() {
  return <AdminConsole active="users">{(ctx) => <UsersConsole {...ctx} />}</AdminConsole>
}
