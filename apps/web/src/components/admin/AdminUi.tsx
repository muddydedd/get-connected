'use client'

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { Drawer } from '@/components/ui/Drawer'
import { isAdminSessionLostError } from '@/lib/admin-api'
import { ApiRequestError } from '@/lib/signup-api'

/**
 * The admin session ended, expired or was revoked: the console must re-gate.
 * Action-level MFA failures (wrong code, or REAUTH_REQUIRED when the 5-minute
 * window has lapsed) are NOT a lost session: the dialog stays open, keeps the
 * typed reason and asks for a current code.
 */
export function isAdminSessionLost(caught: unknown): boolean {
  return isAdminSessionLostError(caught)
}

/** Plain-language failure for owner actions; never echoes server internals. */
export function adminErrorMessage(
  caught: unknown,
  fallback = 'The request failed. Please try again.',
): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return fallback
}

/**
 * Small building blocks shared by the owner console pages (Phase 20,
 * references 33, 34, 36, 37). The markup mirrors the reference rows and
 * controls so the fixture captures are pixel-comparable; the real states
 * (loading, empty, error, filtered, paginated) reuse the same classes.
 */

// ------------------------------------------------------------------ search

export interface AdminSearchProps {
  value: string
  onChange: (value: string) => void
  placeholder: string
  label: string
  disabled?: boolean
}

/** 320x45 `.input` with the 19px search glyph (reference 33/34/36/37). */
export function AdminSearch({ value, onChange, placeholder, label, disabled }: AdminSearchProps) {
  return (
    <div className="input admin-search">
      <PixelIcon name="search" size={19} />
      <input
        className="input__field"
        type="text"
        role="searchbox"
        value={value}
        placeholder={placeholder}
        aria-label={label}
        maxLength={80}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}

// ------------------------------------------------------------------ badges

export type AdminBadgeTone =
  | 'active'
  | 'suspended'
  | 'banned'
  | 'pending'
  | 'review'
  | 'resolved'
  | 'dismissed'
  | 'appeal'
  | 'muted'

const BADGE_TONES: Readonly<Record<AdminBadgeTone, { background: string; color: string }>> = {
  active: { background: '#89cbb016', color: '#89cbb0' },
  suspended: { background: '#d7829016', color: '#d78290' },
  banned: { background: '#e18a9216', color: '#e18a92' },
  pending: { background: '#d9ad7716', color: '#d9ad77' },
  review: { background: '#aeaecf16', color: '#aeaecf' },
  resolved: { background: '#89cbb016', color: '#89cbb0' },
  dismissed: { background: '#aeaecf16', color: '#aeaecf' },
  appeal: { background: '#e1aa7b16', color: '#e1aa7b' },
  muted: { background: 'var(--soft)', color: 'var(--m)' },
}

export function AdminBadge({ tone, children }: { tone: AdminBadgeTone; children: ReactNode }) {
  return (
    <span className="badge" style={BADGE_TONES[tone]}>
      {children}
    </span>
  )
}

export function userStatusBadge(status: 'ACTIVE' | 'SUSPENDED' | 'BANNED'): ReactNode {
  if (status === 'ACTIVE') return <AdminBadge tone="active">Active</AdminBadge>
  if (status === 'SUSPENDED') return <AdminBadge tone="suspended">Suspended</AdminBadge>
  return <AdminBadge tone="banned">Banned</AdminBadge>
}

export function reportStatusBadge(
  status: 'PENDING' | 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED',
): ReactNode {
  if (status === 'PENDING') return <AdminBadge tone="pending">Pending</AdminBadge>
  if (status === 'UNDER_REVIEW') return <AdminBadge tone="review">In review</AdminBadge>
  if (status === 'RESOLVED') return <AdminBadge tone="resolved">Resolved</AdminBadge>
  return <AdminBadge tone="dismissed">Dismissed</AdminBadge>
}

export function feedbackStatusBadge(status: 'NEW' | 'REVIEWED' | 'ARCHIVED'): ReactNode {
  if (status === 'NEW') return <AdminBadge tone="pending">New</AdminBadge>
  if (status === 'REVIEWED') return <AdminBadge tone="review">Reviewed</AdminBadge>
  return <AdminBadge tone="muted">Archived</AdminBadge>
}

export function appealStatusBadge(
  status: 'OPEN' | 'UNDER_REVIEW' | 'GRANTED' | 'DENIED',
): ReactNode {
  if (status === 'OPEN') return <AdminBadge tone="appeal">Pending</AdminBadge>
  if (status === 'UNDER_REVIEW') return <AdminBadge tone="review">In review</AdminBadge>
  if (status === 'GRANTED') return <AdminBadge tone="resolved">Granted</AdminBadge>
  return <AdminBadge tone="suspended">Denied</AdminBadge>
}

// ------------------------------------------------------------------ filters

export interface AdminFilterOption {
  readonly value: string
  readonly label: string
}

export interface AdminFilterMenuProps {
  /** Button text while no filter is selected (`University`, `Status`, ...). */
  label: string
  value: string
  options: readonly AdminFilterOption[]
  onChange: (value: string) => void
  disabled?: boolean
}

/**
 * Quiet outline filter button with a chevron (reference 33/36). Opens a small
 * listbox; the active filter turns the button into the selected (sel) chip
 * and shows the chosen option's label.
 */
export function AdminFilterMenu({
  label,
  value,
  options,
  onChange,
  disabled,
}: AdminFilterMenuProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const selected = options.find((option) => option.value !== '' && option.value === value)

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div className="admin-filter" ref={rootRef}>
      <button
        type="button"
        className={selected ? 'btn sel sm' : 'btn ghost sm'}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        <PixelIcon name="chevronDown" size={18} />
        {selected ? selected.label : label}
      </button>
      {open ? (
        <div className="admin-menu" id={listId} role="listbox" aria-label={label}>
          {options.map((option) => {
            const isSelected = option.value === value
            return (
              <button
                key={option.value === '' ? '__all' : option.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                className="admin-menu__item"
                data-selected={isSelected ? 'true' : undefined}
                onClick={() => {
                  onChange(option.value)
                  setOpen(false)
                }}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

// -------------------------------------------------------------------- pager

export interface AdminPagerProps {
  page: number
  canPrev: boolean
  canNext: boolean
  onPrev: () => void
  onNext: () => void
  busy?: boolean
}

/**
 * `Page N` plus the two chevron buttons (reference 33/34/37). Both buttons
 * keep the reference resting look; at the ends of the cursor stack they are
 * inert rather than dimmed so a single-page queue matches the approved frame.
 */
export function AdminPager({ page, canPrev, canNext, onPrev, onNext, busy }: AdminPagerProps) {
  return (
    <div className="u-between">
      <small>Page {page}</small>
      <div className="u-row admin-pager" style={{ gap: 12 }}>
        <button
          type="button"
          className="btn sm"
          aria-label="Previous page"
          title="Previous page"
          aria-disabled={!canPrev || busy ? true : undefined}
          data-inert={!canPrev ? 'true' : undefined}
          onClick={() => {
            if (canPrev && !busy) onPrev()
          }}
        >
          <PixelIcon name="chevronLeft" size={18} />
        </button>
        <button
          type="button"
          className="btn sm"
          aria-label="Next page"
          title="Next page"
          aria-disabled={!canNext || busy ? true : undefined}
          data-inert={!canNext ? 'true' : undefined}
          onClick={() => {
            if (canNext && !busy) onNext()
          }}
        >
          <PixelIcon name="chevronRight" size={18} />
        </button>
      </div>
    </div>
  )
}

// -------------------------------------------------------------------- rows

/** Accent text + external-link glyph that opens an owner-only detail drawer. */
export function AdminRowLink({
  children,
  onClick,
  label,
}: {
  children: ReactNode
  onClick: () => void
  label?: string
}) {
  return (
    <button type="button" className="admin-rowlink" aria-label={label} onClick={onClick}>
      <span className="red">
        <b>{children}</b>
      </span>
      <PixelIcon name="external" size={16} />
    </button>
  )
}

/** Handle with the muted tag, e.g. `Muddy#4Y22` (reference row typography). */
export function AdminHandle({ nickname, tag }: { nickname: string; tag: string | null }) {
  return (
    <b>
      {nickname}
      {tag ? (
        <span className="mut" style={{ fontSize: '0.86em', fontWeight: 550 }}>
          {/* One text node: "#" + tag in separate nodes changes glyph shaping. */}
          {`#${tag}`}
        </span>
      ) : null}
    </b>
  )
}

// ------------------------------------------------------------ state panels

export interface AdminStateProps {
  kind: 'loading' | 'empty' | 'error'
  title: string
  message?: string
  onRetry?: () => void
  retryLabel?: string
  children?: ReactNode
}

/** Loading / empty / error panel with an honest, actionable state. */
export function AdminState({
  kind,
  title,
  message,
  onRetry,
  retryLabel = 'Try again',
  children,
}: AdminStateProps) {
  return (
    <div
      className="admin-state"
      data-admin-state={kind}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-live={kind === 'error' ? 'assertive' : 'polite'}
      aria-busy={kind === 'loading' ? true : undefined}
    >
      <b>{title}</b>
      {message ? <small>{message}</small> : null}
      {children}
      {onRetry ? (
        <button type="button" className="btn ghost sm" onClick={onRetry}>
          {retryLabel}
        </button>
      ) : null}
    </div>
  )
}

// ------------------------------------------------------------------ drawer

export interface AdminDrawerProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  footer?: ReactNode
  children: ReactNode
}

/** Right-hand owner-only detail drawer (wider than the navigation sheet). */
export function AdminDrawer({ open, onClose, title, footer, children }: AdminDrawerProps) {
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={title}
      side="right"
      className="admin-drawer"
      footer={footer}
    >
      {children}
    </Drawer>
  )
}

export interface AdminSectionProps {
  title: string
  action?: ReactNode
  children: ReactNode
}

/** Titled block inside an admin drawer. */
export function AdminSection({ title, action, children }: AdminSectionProps) {
  return (
    <section className="admin-section">
      <div className="u-between">
        <h3 className="admin-section__title">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

// --------------------------------------------------------------- vocabulary

const MODERATION_ACTION_LABELS: Readonly<Record<string, string>> = {
  // Real `ModerationAction` values stored on moderation events.
  WARNING: 'Warning',
  LIFELINE_DEDUCTED: 'Lifeline deducted',
  PENALTY_APPLIED: 'Penalty applied',
  PENALTY_LIFTED: 'Penalty lifted',
  SUSPENDED: 'Suspended',
  BANNED: 'Banned',
  UNBANNED: 'Unbanned',
  RESTORED: 'Restored',
  NOTE: 'Owner note',
  // Short action codes kept for any caller that already maps them.
  WARN: 'Warning',
  SUSPEND: 'Suspended',
  BAN_TIMED: 'Timed ban',
  BAN_PERMANENT: 'Permanent ban',
  LIFT_PENALTY: 'Penalty lifted',
  RESTORE: 'Restored',
  DELETE: 'Deletion',
  CHAT_BLOCKED: 'Blocked chat message',
  ROOM_KICK: 'Removed from room',
  MATCH_BLOCK: 'Matchmaking cooldown',
  REPORT_UPHELD: 'Report upheld',
}

export function moderationActionLabel(action: string): string {
  return MODERATION_ACTION_LABELS[action] ?? action
}

export function auditSourceLabel(source: 'AUTOMATED' | 'OWNER' | 'SYSTEM'): string {
  if (source === 'AUTOMATED') return 'Automated'
  if (source === 'OWNER') return 'Owner'
  return 'System'
}

export function penaltyKindLabel(kind: string, permanent: boolean): string {
  if (kind === 'ban_permanent' || permanent) return 'Permanent ban'
  if (kind === 'ban_timed') return 'Timed ban'
  if (kind === 'suspension') return 'Suspension'
  if (kind === 'chat') return 'Chat restriction'
  return 'Restriction'
}

/** `label: value` grid used in the detail drawers. */
export function AdminFacts({ facts }: { facts: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="admin-facts">
      {facts.map(([label, value]) => (
        <div className="admin-facts__row" key={label}>
          <dt>
            <small>{label}</small>
          </dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
