'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { NotificationTab, NotificationView } from '@getconnected/contracts'
import { InviteDialog } from '@/components/invites/InviteDialog'
import { PixelIcon } from '@/components/PixelIcon'
import { MemberPageStatus } from '@/components/settings/MemberPageStatus'
import { useMemberPage } from '@/components/settings/use-member-page'
import { MemberShell } from '@/components/shell/MemberShell'
import { Avatar } from '@/components/ui/Avatar'
import { cn } from '@/lib/cn'
import { formatNotificationTime } from '@/lib/dm-format'
import {
  dismissNotification,
  fetchNotifications,
  fetchNotificationUnread,
  markAllNotificationsRead,
  markNotificationRead,
} from '@/lib/notifications-api'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { ApiRequestError } from '@/lib/signup-api'
import { onNotificationChanged, onNotificationNew } from '@/stores/connection'
import { useToast } from '@/stores/toast'

/**
 * Notifications (Phase 16, UI16 / P16.03; reference 19).
 *
 * One scoped list for friend requests, friend acceptances, new messages and
 * friend-room/game invitations. Rows carry only a kind, the actor and the
 * action wording - never a message preview - and the list shows All activity
 * or Unread, with Mark all read in the header. Opening a row marks it read
 * and opens its decision: friend requests open `/friends/requests`, new
 * messages open that conversation, room and game invitations open the
 * invitation dialog, and an acceptance opens `/friends`. Dismissing removes
 * the notification without touching what it refers to. Live
 * `notification:new` / `notification:changed` events keep the list and the
 * Unread tab current, and offline catch-up is simply the first fetch.
 *
 * The isolated visual-QA fixture (`window.__GC_QA__.member.notifications`)
 * stands in only during captures and unit tests; it makes no request and
 * opens no socket.
 */
const PAGE_SIZE = 30

const TABS: ReadonlyArray<{ key: NotificationTab; label: string }> = [
  { key: 'all', label: 'All activity' },
  { key: 'unread', label: 'Unread' },
]

function errorCopy(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return fallback
}

export function NotificationsView() {
  const page = useMemberPage('notifications')
  const router = useRouter()
  const { push } = useToast()
  const qa = useMemo(() => readVisualQaFixture(), [])
  const fixture = qa?.member?.notifications ?? null

  const [tab, setTab] = useState<NotificationTab>(fixture?.tab ?? 'all')
  const [items, setItems] = useState<readonly NotificationView[]>(fixture ? fixture.items : [])
  const [unreadCount, setUnreadCount] = useState(fixture ? (fixture.unreadCount ?? 0) : 0)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(fixture ? 'ready' : 'loading')
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [markingAll, setMarkingAll] = useState(false)
  const [busyRef, setBusyRef] = useState<string | null>(null)
  const [openInviteRef, setOpenInviteRef] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const tabRef = useRef<NotificationTab>(tab)
  tabRef.current = tab

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Initial load and retry: the list for the active tab plus the unread count.
  useEffect(() => {
    if (fixture || page.stage !== 'ready') return
    const controller = new AbortController()
    setStatus('loading')
    setError(null)
    void (async () => {
      try {
        const [list, unread] = await Promise.all([
          fetchNotifications({ tab, limit: PAGE_SIZE, signal: controller.signal }),
          fetchNotificationUnread(controller.signal),
        ])
        if (controller.signal.aborted) return
        setItems(list.items)
        setNextCursor(list.nextCursor)
        setUnreadCount(unread.unreadCount)
        setStatus('ready')
      } catch (caught) {
        if (controller.signal.aborted) return
        setStatus('error')
        setError(
          errorCopy(
            caught,
            'We couldn\u2019t load your notifications right now. Please try again.',
          ),
        )
      }
    })()
    return () => controller.abort()
  }, [page.stage, fixture, tab, nonce])

  // Live events: a new notification lands on top for All activity (and for
  // Unread when it starts unread); a changed count keeps the tab honest.
  useEffect(() => {
    if (fixture || page.stage !== 'ready') return
    const offNew = onNotificationNew((notification) => {
      if (tabRef.current === 'unread' && notification.readAt !== null) return
      setItems((current) => {
        const without = current.filter((item) => item.ref !== notification.ref)
        return [notification, ...without]
      })
      setUnreadCount((current) => Math.max(current, 0))
      void fetchNotificationUnread()
        .then((result) => {
          if (mountedRef.current) setUnreadCount(result.unreadCount)
        })
        .catch(() => {})
    })
    const offChanged = onNotificationChanged((event) => {
      setUnreadCount(event.unreadCount)
    })
    return () => {
      offNew()
      offChanged()
    }
  }, [fixture, page.stage, nonce])

  function removeRow(ref: string) {
    setItems((current) => current.filter((item) => item.ref !== ref))
  }

  function markRowReadLocally(ref: string) {
    setItems((current) => {
      const target = current.find((item) => item.ref === ref)
      if (!target || target.readAt !== null) return current
      const stamp = new Date().toISOString()
      return current.map((item) => (item.ref === ref ? { ...item, readAt: stamp } : item))
    })
  }

  // Open one row: mark read, then follow its decision.
  const openRow = useCallback(
    async (row: NotificationView) => {
      if (busyRef) return
      setBusyRef(row.ref)
      if (row.readAt === null) {
        markRowReadLocally(row.ref)
        setUnreadCount((current) => Math.max(0, current - 1))
        if (tabRef.current === 'unread') removeRow(row.ref)
        if (!fixture) {
          try {
            await markNotificationRead(row.ref)
          } catch (caught) {
            push(errorCopy(caught, 'We couldn\u2019t mark that notification read just now.'), {
              tone: 'danger',
            })
          }
        }
      }
      if (mountedRef.current) setBusyRef(null)
      switch (row.target) {
        case 'FRIEND_REQUEST':
          router.push('/friends/requests')
          break
        case 'FRIEND_ACCEPTED':
          router.push('/friends')
          break
        case 'CONVERSATION':
          if (row.data.conversationRef) {
            router.push(`/messages/${encodeURIComponent(row.data.conversationRef)}`)
          }
          break
        case 'INVITE':
          if (!fixture && row.data.inviteRef) setOpenInviteRef(row.data.inviteRef)
          break
        case 'NONE':
        default:
          break
      }
    },
    [busyRef, fixture, push, router],
  )

  async function dismissRow(row: NotificationView) {
    if (busyRef) return
    setBusyRef(row.ref)
    try {
      if (!fixture) await dismissNotification(row.ref)
      removeRow(row.ref)
      if (row.readAt === null) {
        setUnreadCount((current) => Math.max(0, current - 1))
      }
    } catch (caught) {
      push(errorCopy(caught, 'We couldn\u2019t dismiss that notification just now.'), {
        tone: 'danger',
      })
    } finally {
      if (mountedRef.current) setBusyRef(null)
    }
  }

  async function markAll() {
    if (markingAll || fixture) return
    setMarkingAll(true)
    try {
      const result = await markAllNotificationsRead()
      await fetchNotifications({ tab: tabRef.current, limit: PAGE_SIZE }).then((list) => {
        if (!mountedRef.current) return
        if (tabRef.current === 'unread') {
          setItems([])
          setNextCursor(null)
        } else {
          setItems(list.items)
          setNextCursor(list.nextCursor)
        }
      })
      if (mountedRef.current) setUnreadCount(result.unreadCount)
      push('All notifications marked read.')
    } catch (caught) {
      push(errorCopy(caught, 'We couldn\u2019t mark everything read just now.'), { tone: 'danger' })
    } finally {
      if (mountedRef.current) setMarkingAll(false)
    }
  }

  async function loadMore() {
    if (!nextCursor || loadingMore || fixture) return
    setLoadingMore(true)
    try {
      const list = await fetchNotifications({ tab, limit: PAGE_SIZE, cursor: nextCursor })
      if (!mountedRef.current) return
      setItems((current) => {
        const known = new Set(current.map((item) => item.ref))
        return [...current, ...list.items.filter((item) => !known.has(item.ref))]
      })
      setNextCursor(list.nextCursor)
    } catch (caught) {
      push(errorCopy(caught, 'We couldn\u2019t load older notifications just now.'), {
        tone: 'danger',
      })
    } finally {
      if (mountedRef.current) setLoadingMore(false)
    }
  }

  if (page.stage !== 'ready') {
    return <MemberPageStatus kind={page.stage} feature="your notifications" />
  }

  const visible = fixture
    ? tab === 'unread'
      ? items.filter((item) => item.readAt === null)
      : items
    : items
  const unreadShown = fixture ? (fixture.unreadCount ?? 0) : unreadCount
  const now = new Date()

  return (
    <MemberShell width={736} active="notifications" wrapClassName="shell-wrap--notifications">
      <div
        className="notifications-view"
        data-ready={status === 'ready' ? 'true' : undefined}
        data-tab={tab}
      >
        <div className="u-between notifications-head">
          <h2>Notifications</h2>
          {fixture ? (
            <small>Mark all read</small>
          ) : (
            <button
              type="button"
              className="notifications-markall"
              disabled={markingAll || unreadShown === 0}
              aria-busy={markingAll || undefined}
              onClick={() => void markAll()}
            >
              {markingAll ? 'Marking\u2026' : 'Mark all read'}
            </button>
          )}
        </div>
        <div className="notifications-tabs" role="tablist" aria-label="Notification filters">
          {TABS.map((entry) => {
            const selected = entry.key === tab
            const showCount = entry.key === 'unread' && unreadShown > 0
            return (
              <button
                key={entry.key}
                type="button"
                role="tab"
                aria-selected={selected}
                className={cn('friends-tab', !selected && 'mut', 'notifications-tab')}
                onClick={() => {
                  if (!fixture) setTab(entry.key)
                }}
              >
                {entry.label}
                {showCount ? (
                  <span className="notifications-tab__count" aria-label={`${unreadShown} unread`}>
                    {unreadShown > 99 ? '99+' : unreadShown}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>

        {status === 'loading' ? (
          <p role="status" className="mut notifications-status">
            {'Loading notifications\u2026'}
          </p>
        ) : null}

        {status === 'error' ? (
          <div className="notifications-status" role="alert">
            <p>
              {error ?? 'We couldn\u2019t load your notifications right now. Please try again.'}
            </p>
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => setNonce((value) => value + 1)}
            >
              Try again
            </button>
          </div>
        ) : null}

        {status === 'ready' && visible.length === 0 ? (
          <div className="notifications-empty" data-empty="notifications">
            <PixelIcon name="bell" size={26} />
            <p className="mut">
              {tab === 'unread'
                ? 'You\u2019re all caught up. Nothing unread right now.'
                : 'Nothing yet. Friend requests, messages and invitations will show up here.'}
            </p>
          </div>
        ) : null}

        {status === 'ready' && visible.length > 0 ? (
          <div className="u-col notifications-list" role="list">
            {visible.map((row) => {
              const unread = row.readAt === null
              return (
                <div
                  key={row.ref}
                  className={cn('notifications-row', unread && 'notifications-row--unread')}
                  role="listitem"
                  data-notification={row.ref}
                  data-kind={row.type}
                  data-unread={unread ? 'true' : undefined}
                >
                  <button
                    type="button"
                    className="u-row notifications-row__main"
                    disabled={busyRef === row.ref}
                    onClick={() => void openRow(row)}
                  >
                    {row.actor ? (
                      <Avatar
                        avatarKey={row.actor.avatarKey}
                        size={45}
                        label={row.actor.nickname}
                      />
                    ) : (
                      <span className="notifications-row__glyph" aria-hidden="true">
                        <PixelIcon name="bell" size={22} />
                      </span>
                    )}
                    <span className="u-col notifications-row__text">
                      <b>{row.actor ? row.actor.nickname : row.title}</b>
                      <span className="notifications-row__title">
                        {row.actor ? row.actionText : (row.body ?? row.actionText)}
                      </span>
                      <small>{formatNotificationTime(row.createdAt, now)}</small>
                    </span>
                    <span className="u-grow" />
                    {unread ? (
                      <span className="notifications-row__dot" aria-label="Unread" />
                    ) : null}
                    <PixelIcon name="chevronRight" size={17} className="notifications-row__chev" />
                  </button>
                  <button
                    type="button"
                    className="notifications-row__dismiss"
                    aria-label={`Dismiss notification from ${row.actor?.nickname ?? 'Getconnected'}`}
                    title="Dismiss"
                    disabled={busyRef === row.ref}
                    onClick={() => void dismissRow(row)}
                  >
                    <PixelIcon name="close" size={13} />
                  </button>
                </div>
              )
            })}
            {nextCursor && !fixture ? (
              <button
                type="button"
                className="btn ghost sm notifications-more"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? 'Loading\u2026' : 'Load older notifications'}
              </button>
            ) : null}
          </div>
        ) : null}

        {openInviteRef ? (
          <InviteDialog
            inviteRef={openInviteRef}
            onClose={() => setOpenInviteRef(null)}
            onChanged={(invite) => {
              if (invite.status !== 'PENDING' && mountedRef.current) {
                // The decision is resolved; the row stays listed as history.
              }
            }}
          />
        ) : null}
      </div>
    </MemberShell>
  )
}
