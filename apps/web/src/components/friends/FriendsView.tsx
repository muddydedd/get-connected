'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { RoomInviteView } from '@getconnected/contracts'
import {
  friendMetaLine,
  type BlockedMember,
  type FriendConnection,
  type FriendMember,
  type FriendsOverview,
  type IncomingFriendRequest,
  type OutgoingFriendRequest,
} from '@getconnected/contracts'
import { BlockMemberDialog } from '@/components/friends/BlockMemberDialog'
import { FriendHandlePanel, type HandlePanelMode } from '@/components/friends/FriendHandlePanel'
import { FriendRowMenu } from '@/components/friends/FriendRowMenu'
import { InviteBuilderDialog } from '@/components/invites/InviteBuilderDialog'
import { InviteDialog } from '@/components/invites/InviteDialog'
import { PixelIcon } from '@/components/PixelIcon'
import { MemberPageStatus } from '@/components/settings/MemberPageStatus'
import { useMemberPage } from '@/components/settings/use-member-page'
import { FriendsShell } from '@/components/shell/FriendsShell'
import { Avatar } from '@/components/ui/Avatar'
import { cn } from '@/lib/cn'
import { useLiveOnline } from '@/stores/connection'
import {
  acceptFriendRequest,
  blockMemberByRef,
  cancelFriendRequest,
  declineFriendRequest,
  fetchFriendsOverview,
  removeFriendByRef,
  unblockMemberByRef,
} from '@/lib/friends-api'
import { prefetchFor } from '@/lib/navigation'
import { formatLongDate } from '@/lib/profile-format'
import { startConversation } from '@/lib/messages-api'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { ApiRequestError } from '@/lib/signup-api'
import { useToast } from '@/stores/toast'

export type FriendsTab = 'friends' | 'requests' | 'blocked'

const EMPTY_COUNTS = { friends: 0, incoming: 0, outgoing: 0, blocked: 0 } as const

function mutationMessage(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return fallback
}

/**
 * Friends, Friend requests and Blocked views (Phase 10, UI10; references 16,
 * 17).
 *
 * One 736px list view drives all three tabs: `/friends` (Friends),
 * `/friends/requests` (incoming requests with Decline / Accept plus outgoing
 * requests with Cancel) and `/friends?tab=blocked` (private blocked list with
 * Unblock). Every row is a list line, never a card. The Add friend button and
 * the search glyph open compact panels for a complete `Name#TAG` handle;
 * each friend row's overflow menu exposes invite, remove and block. All data
 * comes from the server-authorized `/api/friends*` endpoints; the isolated
 * visual-QA fixture only stands in during captures and tests.
 */
export function FriendsView({ tab }: { tab: FriendsTab }) {
  const page = useMemberPage('friends')
  const { push } = useToast()
  const qa = useMemo(() => readVisualQaFixture(), [])
  const fixture = qa?.member?.friends ?? null

  const [overview, setOverview] = useState<FriendsOverview | null>(fixture)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(fixture ? 'ready' : 'loading')
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [panel, setPanel] = useState<HandlePanelMode | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const busyRef = useRef<string | null>(null)
  const [blockTarget, setBlockTarget] = useState<FriendMember | null>(null)
  const router = useRouter()
  const [chatKey, setChatKey] = useState<string | null>(null)
  const chatRef = useRef<string | null>(null)
  const [inviteFor, setInviteFor] = useState<readonly string[] | null>(null)
  const [createdInvite, setCreatedInvite] = useState<RoomInviteView | null>(null)

  /** Opens (or reuses) the DIRECT conversation with an accepted friend (Phase 16). */
  async function openChat(friend: FriendMember) {
    if (fixture || chatRef.current) return
    chatRef.current = friend.publicRef
    setChatKey(friend.publicRef)
    try {
      const result = await startConversation(friend.publicRef)
      router.push(`/messages/${encodeURIComponent(result.conversation.ref)}`)
    } catch (caught) {
      push(
        mutationMessage(caught, `We couldn\u2019t open a chat with ${friend.nickname} just now.`),
        { tone: 'danger' },
      )
    } finally {
      chatRef.current = null
      setChatKey(null)
    }
  }

  function openInvite(friend: FriendMember) {
    if (fixture) return
    setInviteFor([friend.publicRef])
  }

  useEffect(() => {
    if (fixture) {
      setOverview(fixture)
      setStatus('ready')
      return
    }
    if (page.stage !== 'ready') return
    const controller = new AbortController()
    setStatus('loading')
    setError(null)
    void (async () => {
      try {
        const body = await fetchFriendsOverview(controller.signal)
        if (controller.signal.aborted) return
        setOverview(body)
        setStatus('ready')
      } catch (caught) {
        if (controller.signal.aborted) return
        setStatus('error')
        setError(
          caught instanceof ApiRequestError && caught.status === 0
            ? 'We couldn\u2019t reach the server. Check your connection and try again.'
            : 'We couldn\u2019t load your friends right now. Please try again.',
        )
      }
    })()
    return () => controller.abort()
  }, [page.stage, fixture, nonce])

  const reload = useCallback(() => {
    setNonce((value) => value + 1)
  }, [])

  /** Runs one mutation, applies the refreshed overview it returns, and reports failures. */
  const runAction = useCallback(
    async (
      key: string,
      action: () => Promise<{ overview: FriendsOverview }>,
      onDone: (overview: FriendsOverview) => void,
    ) => {
      if (busyRef.current) return
      busyRef.current = key
      setBusyKey(key)
      try {
        const result = await action()
        setOverview(result.overview)
        setStatus('ready')
        onDone(result.overview)
      } catch (caught) {
        push(mutationMessage(caught, 'Something went wrong. Please try again.'), { tone: 'danger' })
      } finally {
        busyRef.current = null
        setBusyKey(null)
      }
    },
    [push],
  )

  if (page.stage !== 'ready') {
    return <MemberPageStatus kind={page.stage} feature="friends" />
  }

  const busy = busyKey !== null
  const counts = overview?.counts ?? EMPTY_COUNTS
  const title = tab === 'requests' ? 'Friend requests' : 'Friends'

  function accept(request: IncomingFriendRequest) {
    void runAction(
      `accept:${request.requestId}`,
      () => acceptFriendRequest(request.requestId),
      () => push(`You and ${request.nickname} are now friends.`),
    )
  }

  function decline(request: IncomingFriendRequest) {
    void runAction(
      `decline:${request.requestId}`,
      () => declineFriendRequest(request.requestId),
      () => push(`Declined ${request.nickname}\u2019s friend request.`),
    )
  }

  function cancel(request: OutgoingFriendRequest) {
    void runAction(
      `cancel:${request.requestId}`,
      () => cancelFriendRequest(request.requestId),
      () => push(`Cancelled your request to ${request.nickname}.`),
    )
  }

  function remove(friend: FriendMember) {
    void runAction(
      `remove:${friend.publicRef}`,
      () => removeFriendByRef(friend.publicRef),
      () => push(`Removed ${friend.nickname} from your friends.`),
    )
  }

  function confirmBlock() {
    const target = blockTarget
    if (!target) return
    void runAction(
      `block:${target.publicRef}`,
      () => blockMemberByRef(target.publicRef),
      () => {
        setBlockTarget(null)
        push(`Blocked ${target.nickname}. They can no longer interact with you.`)
      },
    )
  }

  function unblock(blocked: BlockedMember) {
    void runAction(
      `unblock:${blocked.publicRef}`,
      () => unblockMemberByRef(blocked.publicRef),
      () => push(`Unblocked ${blocked.nickname}. Send a new friend request to reconnect.`),
    )
  }

  function togglePanel(mode: HandlePanelMode) {
    setPanel((current) => (current === mode ? null : mode))
  }

  let body: ReactNode
  if (status === 'loading') {
    body = (
      <p role="status" className="mut friends-status">
        {'Loading friends\u2026'}
      </p>
    )
  } else if (status === 'error' || !overview) {
    body = (
      <div className="friends-empty" role="alert">
        <p>{error ?? 'We couldn\u2019t load your friends right now. Please try again.'}</p>
        <button type="button" className="btn ghost sm" onClick={reload}>
          Try again
        </button>
      </div>
    )
  } else if (tab === 'friends') {
    body =
      overview.friends.length === 0 ? (
        <div className="friends-empty" data-empty="friends">
          <p>
            {
              'No friends yet. Use Add friend above with someone\u2019s full account ID (like Name#TAG) to send your first request.'
            }
          </p>
        </div>
      ) : (
        <div className="friends-list" role="list" aria-label="Friends">
          {overview.friends.map((friend) => (
            <FriendRow
              key={friend.publicRef}
              friend={friend}
              busy={busy}
              chatBusy={chatKey === friend.publicRef}
              onChat={() => void openChat(friend)}
              onInvite={() => openInvite(friend)}
              onRemove={() => remove(friend)}
              onBlock={() => setBlockTarget(friend)}
            />
          ))}
        </div>
      )
  } else if (tab === 'requests') {
    body =
      overview.incoming.length === 0 && overview.outgoing.length === 0 ? (
        <div className="friends-empty" data-empty="requests">
          <p>
            {
              'No friend requests right now. When someone adds your account ID, their request shows up here.'
            }
          </p>
        </div>
      ) : (
        <div className="friends-requests">
          {overview.incoming.length > 0 ? (
            <div className="friends-list" role="list" aria-label="Incoming requests">
              {overview.incoming.map((request) => (
                <IncomingRow
                  key={request.requestId}
                  request={request}
                  busy={busy}
                  onAccept={() => accept(request)}
                  onDecline={() => decline(request)}
                />
              ))}
            </div>
          ) : null}
          {overview.outgoing.length > 0 ? (
            <div className="friends-outgoing">
              <small id="friends-outgoing-label">Sent requests</small>
              <div className="friends-list" role="list" aria-labelledby="friends-outgoing-label">
                {overview.outgoing.map((request) => (
                  <OutgoingRow
                    key={request.requestId}
                    request={request}
                    busy={busy}
                    onCancel={() => cancel(request)}
                  />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      )
  } else {
    body =
      overview.blocked.length === 0 ? (
        <div className="friends-empty" data-empty="blocked">
          <p>
            {
              'You haven\u2019t blocked anyone. Blocking someone removes your friendship, cancels pending requests and hides your profiles from each other.'
            }
          </p>
        </div>
      ) : (
        <div className="friends-list" role="list" aria-label="Blocked members">
          {overview.blocked.map((blocked) => (
            <BlockedRow
              key={blocked.publicRef}
              blocked={blocked}
              busy={busy}
              onUnblock={() => unblock(blocked)}
            />
          ))}
        </div>
      )
  }

  return (
    <FriendsShell>
      <div className="friends-view" data-ready={status === 'ready' ? 'true' : undefined}>
        <div className="friends-stack">
          <div className="u-between friends-head">
            <h2>{title}</h2>
            <button
              type="button"
              className="btn main sm"
              aria-expanded={panel === 'add'}
              aria-controls={panel === 'add' ? 'friends-panel' : undefined}
              onClick={() => togglePanel('add')}
            >
              <PixelIcon name="personPlus" size={18} />
              Add friend
            </button>
          </div>
          <div className="u-between friends-tabsrow">
            <nav className="friends-tabs" aria-label="Friends views">
              <Link
                href="/friends"
                prefetch={prefetchFor('/friends')}
                className={cn('friends-tab', tab !== 'friends' && 'mut')}
                aria-current={tab === 'friends' ? 'page' : undefined}
              >
                Friends
              </Link>
              <Link
                href="/friends/requests"
                prefetch={prefetchFor('/friends/requests')}
                className={cn('friends-tab', tab !== 'requests' && 'mut')}
                aria-current={tab === 'requests' ? 'page' : undefined}
              >
                {`Requests (${counts.incoming})`}
              </Link>
              <Link
                href="/friends?tab=blocked"
                prefetch={false}
                className={cn('friends-tab', tab !== 'blocked' && 'mut')}
                aria-current={tab === 'blocked' ? 'page' : undefined}
              >
                Blocked
              </Link>
            </nav>
            <button
              type="button"
              className="friends-iconbtn"
              aria-label="Search by account ID"
              aria-expanded={panel === 'search'}
              aria-controls={panel === 'search' ? 'friends-panel' : undefined}
              onClick={() => togglePanel('search')}
            >
              <PixelIcon name="search" size={20} />
            </button>
          </div>
          {panel ? (
            <FriendHandlePanel
              mode={panel}
              onClose={() => setPanel(null)}
              onOverview={(next) => {
                setOverview(next)
                setStatus('ready')
              }}
            />
          ) : null}
          {body}
        </div>
      </div>
      {blockTarget ? (
        <BlockMemberDialog
          member={blockTarget}
          busy={busyKey === `block:${blockTarget.publicRef}`}
          onCancel={() => {
            if (!busy) setBlockTarget(null)
          }}
          onConfirm={confirmBlock}
        />
      ) : null}
      {inviteFor && overview ? (
        <InviteBuilderDialog
          candidates={overview.friends.map((friend) => ({
            publicRef: friend.publicRef,
            nickname: friend.nickname,
            tag: friend.tag,
            avatarKey: friend.avatarKey,
          }))}
          presetRefs={inviteFor}
          onClose={() => setInviteFor(null)}
          onCreated={(invite) => {
            setInviteFor(null)
            setCreatedInvite(invite)
          }}
        />
      ) : null}
      {createdInvite ? (
        <InviteDialog
          inviteRef={createdInvite.ref}
          initial={createdInvite}
          onClose={() => setCreatedInvite(null)}
        />
      ) : null}
    </FriendsShell>
  )
}

// ---------------------------------------------------------------------------
// Rows (one list line each, never cards)
// ---------------------------------------------------------------------------

function RowIdentity({ member, meta }: { readonly member: FriendMember; readonly meta: string }) {
  // Live scoped status from the realtime channel when present, else the
  // server-loaded presence.
  const live = useLiveOnline(member.publicRef, member.presence === 'ONLINE')
  return (
    <>
      <Avatar
        avatarKey={member.avatarKey}
        size={45}
        live={live}
        label={live ? `${member.nickname}, online` : undefined}
      />
      <div className="friends-row__who">
        <b>
          {member.nickname}
          <span className="mut friends-row__tag">{`#${member.tag}`}</span>
        </b>
        <small className="friends-row__meta">{meta}</small>
      </div>
    </>
  )
}

function FriendRow({
  friend,
  busy,
  chatBusy = false,
  onChat,
  onInvite,
  onRemove,
  onBlock,
}: {
  readonly friend: FriendConnection
  readonly busy: boolean
  readonly chatBusy?: boolean
  readonly onChat: () => void
  readonly onInvite: () => void
  readonly onRemove: () => void
  readonly onBlock: () => void
}) {
  return (
    <div className="friends-row" role="listitem" data-member={friend.publicRef}>
      <RowIdentity member={friend} meta={friendMetaLine(friend)} />
      <div className="u-grow" />
      <div className="friends-row__actions">
        <button
          type="button"
          className="friends-iconbtn friends-iconbtn--chat"
          aria-label={`Chat with ${friend.nickname}`}
          title="Chats"
          aria-busy={chatBusy || undefined}
          disabled={chatBusy}
          onClick={onChat}
        >
          <PixelIcon name="chats" size={20} />
        </button>
        <FriendRowMenu
          nickname={friend.nickname}
          busy={busy}
          onInvite={onInvite}
          onRemove={onRemove}
          onBlock={onBlock}
        />
      </div>
    </div>
  )
}

function IncomingRow({
  request,
  busy,
  onAccept,
  onDecline,
}: {
  readonly request: IncomingFriendRequest
  readonly busy: boolean
  readonly onAccept: () => void
  readonly onDecline: () => void
}) {
  return (
    <div className="friends-row" role="listitem" data-request={request.requestId}>
      <RowIdentity member={request} meta={friendMetaLine(request, request.sharedInterests)} />
      <div className="u-grow" />
      <button type="button" className="friends-textbtn" disabled={busy} onClick={onDecline}>
        Decline
      </button>
      <button type="button" className="btn ghost sm" disabled={busy} onClick={onAccept}>
        Accept
      </button>
    </div>
  )
}

function OutgoingRow({
  request,
  busy,
  onCancel,
}: {
  readonly request: OutgoingFriendRequest
  readonly busy: boolean
  readonly onCancel: () => void
}) {
  return (
    <div className="friends-row" role="listitem" data-request={request.requestId}>
      <RowIdentity member={request} meta={friendMetaLine(request)} />
      <div className="u-grow" />
      <small>Pending</small>
      <button type="button" className="btn ghost sm" disabled={busy} onClick={onCancel}>
        Cancel
      </button>
    </div>
  )
}

function BlockedRow({
  blocked,
  busy,
  onUnblock,
}: {
  readonly blocked: BlockedMember
  readonly busy: boolean
  readonly onUnblock: () => void
}) {
  return (
    <div className="friends-row" role="listitem" data-blocked={blocked.publicRef}>
      <Avatar avatarKey={blocked.avatarKey} size={45} />
      <div className="friends-row__who">
        <b>
          {blocked.nickname}
          <span className="mut friends-row__tag">{`#${blocked.tag}`}</span>
        </b>
        <small className="friends-row__meta">{`Blocked ${formatLongDate(blocked.blockedAt)}`}</small>
      </div>
      <div className="u-grow" />
      <button type="button" className="btn ghost sm" disabled={busy} onClick={onUnblock}>
        Unblock
      </button>
    </div>
  )
}
