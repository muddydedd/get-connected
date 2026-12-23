'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  DM_MESSAGE_MAX_LENGTH,
  DM_TYPING_THROTTLE_MS,
  DM_TYPING_TTL_MS,
  REPORT_EVIDENCE_MAX_ITEMS,
  normalizeDraft,
  type DmConversationSummary,
  type RoomInviteView,
} from '@getconnected/contracts'
import { BlockMemberDialog } from '@/components/friends/BlockMemberDialog'
import { InviteBuilderDialog } from '@/components/invites/InviteBuilderDialog'
import { InviteDialog } from '@/components/invites/InviteDialog'
import { PixelIcon } from '@/components/PixelIcon'
import { ReportDialog } from '@/components/safety/ReportDialog'
import { MemberPageStatus } from '@/components/settings/MemberPageStatus'
import { useMemberPage } from '@/components/settings/use-member-page'
import { MemberShell } from '@/components/shell/MemberShell'
import { Avatar } from '@/components/ui/Avatar'
import { Dialog } from '@/components/ui/Dialog'
import { cn } from '@/lib/cn'
import {
  dmMetaLine,
  formatDayOnly,
  formatDmDayLabel,
  sortConversations,
  type InviteKind,
} from '@/lib/dm-format'
import {
  dmSendErrorCopy,
  dropPendingItem,
  localDayKey,
  mergeThreadMessage,
  pendingThreadItem,
  prependOlderMessages,
  threadItemFromServer,
  type ThreadItem,
} from '@/lib/dm-thread'
import { blockMemberByRef, removeFriendByRef } from '@/lib/friends-api'
import {
  markConversationReadHttp,
  fetchConversationMessages,
  fetchConversations,
} from '@/lib/messages-api'
import { prefetchFor } from '@/lib/navigation'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { ApiRequestError } from '@/lib/signup-api'
import {
  emitDmRead,
  emitDmSend,
  emitDmTyping,
  newClientMessageId,
  onDmConversation,
  onDmMessage,
  useConnectionStore,
  useLiveOnline,
} from '@/stores/connection'
import { useToast } from '@/stores/toast'

/**
 * Private messages (Phase 16, UI16 / P16.01-P16.02; reference 18).
 *
 * `/messages` and `/messages/:id` share this view: a slim 219px inbox list, a
 * hairline divider and the open conversation with its composer. Everything
 * shown comes from the server-authorized `/api/conversations*` endpoints and
 * the realtime socket:
 *
 *  - only accepted, unblocked friends can start or continue a conversation;
 *    after a removal or a block the history stays readable for both people
 *    with neutral read-only copy and the server refuses any new message;
 *  - sending goes through `dm:send` (shared moderation gate, idempotent by
 *    `clientMessageId`), so the optimistic bubble reconciles with the server
 *    message and can never appear twice;
 *  - incoming `dm:message` pushes append live, advance the read cursor and
 *    clear the unread badge; `typing:update` drives the "Nadia is typing."
 *    line; `dm:conversation` keeps the inbox rows and the header current;
 *  - reporting opens the same Phase 15 Report window with this person's
 *    messages in the conversation as evidence candidates;
 *  - Duo/Squad (and game-intent) invitations start from the header menu.
 *
 * The isolated visual-QA fixture (`window.__GC_QA__.member.messages`) only
 * stands in during captures and unit tests: it makes no request and opens no
 * socket.
 */
export interface MessagesViewProps {
  /** Conversation public ref from `/messages/[id]`; omitted on `/messages`. */
  readonly conversationRef?: string
}

interface DayGroup {
  /** React key for the group (the first bubble of the day). */
  readonly key: string
  /** Local calendar day shared by every bubble in the group. */
  readonly dayKey: string
  readonly label: string
  readonly items: ThreadItem[]
}

/**
 * Splits an oldest-first thread into calendar-day groups. The first bubble of
 * the thread carries the full `Today, 8:41 PM` divider (reference 18); older
 * days start with `Yesterday` / `12 December`.
 */
export function groupThreadByDay(items: readonly ThreadItem[], now: Date): DayGroup[] {
  const groups: DayGroup[] = []
  for (const item of items) {
    const dayKey = localDayKey(item.sentAt)
    const last = groups[groups.length - 1]
    if (last && last.dayKey === dayKey) {
      last.items.push(item)
      continue
    }
    groups.push({
      key: `${dayKey}:${item.key}`,
      dayKey,
      label:
        groups.length === 0 ? formatDmDayLabel(item.sentAt, now) : formatDayOnly(item.sentAt, now),
      items: [item],
    })
  }
  return groups
}

function requestErrorCopy(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return fallback
}

const PAGE_SIZE = 40

export function MessagesView({ conversationRef }: MessagesViewProps) {
  const page = useMemberPage('messages')
  const router = useRouter()
  const { push } = useToast()
  const qa = useMemo(() => readVisualQaFixture(), [])
  const fixture = qa?.member?.messages ?? null
  const fixtureActiveRef = fixture
    ? (fixture.activeRef ?? fixture.conversations[0]?.ref ?? null)
    : null
  const effectiveRef = fixture ? fixtureActiveRef : (conversationRef ?? null)

  // ---------------------------------------------------------------- inbox
  const [inbox, setInbox] = useState<readonly DmConversationSummary[] | null>(
    fixture ? fixture.conversations : null,
  )
  const [inboxStatus, setInboxStatus] = useState<'loading' | 'ready' | 'error'>(
    fixture ? 'ready' : 'loading',
  )
  const [inboxError, setInboxError] = useState<string | null>(null)
  const [inboxNonce, setInboxNonce] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [query, setQuery] = useState('')

  // --------------------------------------------------------------- thread
  const [conversation, setConversation] = useState<DmConversationSummary | null>(() => {
    if (!fixture) return null
    return fixture.conversations.find((row) => row.ref === fixtureActiveRef) ?? null
  })
  const [items, setItems] = useState<readonly ThreadItem[]>(() =>
    fixture?.activeMessages ? fixture.activeMessages.map(threadItemFromServer) : [],
  )
  const [threadStatus, setThreadStatus] = useState<
    'idle' | 'loading' | 'ready' | 'error' | 'missing'
  >(fixture ? 'ready' : 'idle')
  const [threadError, setThreadError] = useState<string | null>(null)
  const [threadNonce, setThreadNonce] = useState(0)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)

  // ------------------------------------------------------------- composer
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const [sendError, setSendError] = useState<string | null>(null)

  // --------------------------------------------------------------- header
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [confirm, setConfirm] = useState<'remove' | 'block' | null>(null)
  const [relBusy, setRelBusy] = useState<'remove' | 'block' | null>(null)
  const [builder, setBuilder] = useState<{ kind: InviteKind } | null>(null)
  const [createdInvite, setCreatedInvite] = useState<RoomInviteView | null>(null)

  const streamRef = useRef<HTMLDivElement>(null)
  const [scrollable, setScrollable] = useState(false)
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const typingSentAtRef = useRef(0)
  const activeRefRef = useRef<string | null>(effectiveRef)
  activeRefRef.current = effectiveRef
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current)
    }
  }, [])

  const displayConversation = useMemo(() => {
    if (fixture) {
      return fixture.conversations.find((row) => row.ref === fixtureActiveRef) ?? null
    }
    if (conversation && conversation.ref === effectiveRef) return conversation
    return inbox?.find((row) => row.ref === effectiveRef) ?? null
  }, [fixture, fixtureActiveRef, conversation, effectiveRef, inbox])

  const other = displayConversation?.other ?? null
  const liveOnline = useLiveOnline(other?.publicRef ?? null, other?.online ?? false)
  const typers = useConnectionStore((state) =>
    effectiveRef ? state.typing[effectiveRef]?.typers : undefined,
  )

  // ------------------------------------------------------- inbox (HTTP)
  useEffect(() => {
    if (fixture || page.stage !== 'ready') return
    const controller = new AbortController()
    setInboxStatus('loading')
    setInboxError(null)
    void (async () => {
      try {
        const body = await fetchConversations(controller.signal)
        if (controller.signal.aborted) return
        setInbox(sortConversations(body.conversations))
        setInboxStatus('ready')
      } catch (caught) {
        if (controller.signal.aborted) return
        setInboxStatus('error')
        setInboxError(
          caught instanceof ApiRequestError && caught.status === 0
            ? 'We couldn\u2019t reach the server. Check your connection and try again.'
            : 'We couldn\u2019t load your messages right now. Please try again.',
        )
      }
    })()
    return () => controller.abort()
  }, [page.stage, fixture, inboxNonce])

  // `/messages` without an id opens the newest conversation when one exists.
  useEffect(() => {
    if (fixture || conversationRef || page.stage !== 'ready') return
    if (inboxStatus !== 'ready' || !inbox) return
    const first = inbox[0]
    if (first) router.replace(`/messages/${first.ref}`)
  }, [fixture, conversationRef, page.stage, inboxStatus, inbox, router])

  // Reset per-conversation UI when the open conversation changes.
  useEffect(() => {
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current)
      typingTimerRef.current = null
    }
    typingSentAtRef.current = 0
    setDraft('')
    setSendError(null)
    setMenuOpen(false)
    setReportOpen(false)
    setConfirm(null)
    setBuilder(null)
    setItems(fixture?.activeMessages ? fixture.activeMessages.map(threadItemFromServer) : [])
    setNextCursor(null)
    // Runs only when the open conversation changes; fixture rows are fixed.
  }, [effectiveRef])

  // ------------------------------------------------------ thread (HTTP)
  useEffect(() => {
    if (fixture || page.stage !== 'ready') return
    if (!effectiveRef) {
      setThreadStatus('idle')
      setConversation(null)
      setItems([])
      return
    }
    const controller = new AbortController()
    setThreadStatus('loading')
    setThreadError(null)
    setNextCursor(null)
    setConversation((current) => (current && current.ref === effectiveRef ? current : null))
    void (async () => {
      try {
        const body = await fetchConversationMessages(effectiveRef, {
          limit: PAGE_SIZE,
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        const loaded = [...body.items].reverse().map(threadItemFromServer)
        setConversation(body.conversation)
        setItems(loaded)
        setNextCursor(body.nextCursor)
        setThreadStatus('ready')
        setInbox((current) => {
          const base = current ?? []
          const exists = base.some((row) => row.ref === body.conversation.ref)
          const next = exists
            ? base.map((row) => (row.ref === body.conversation.ref ? body.conversation : row))
            : [body.conversation, ...base]
          return sortConversations(next)
        })
        if (body.conversation.unreadCount > 0) {
          void markConversationReadHttp(effectiveRef)
            .then((result) => {
              if (!mountedRef.current) return
              setConversation((current) =>
                current && current.ref === result.conversationRef
                  ? { ...current, unreadCount: result.unreadCount }
                  : current,
              )
            })
            .catch(() => {
              // The badge stays until the next successful read; nothing else breaks.
            })
        }
      } catch (caught) {
        if (controller.signal.aborted) return
        if (caught instanceof ApiRequestError && caught.status === 404) {
          setThreadStatus('missing')
        } else {
          setThreadStatus('error')
          setThreadError(
            caught instanceof ApiRequestError && caught.status === 0
              ? 'We couldn\u2019t reach the server. Check your connection and try again.'
              : 'We couldn\u2019t load this conversation right now. Please try again.',
          )
        }
      }
    })()
    return () => controller.abort()
  }, [page.stage, fixture, effectiveRef, threadNonce])

  // ------------------------------------------------ realtime subscriptions
  useEffect(() => {
    if (fixture || page.stage !== 'ready') return
    const offMessage = onDmMessage((event) => {
      const ref = activeRefRef.current
      if (!ref || event.conversationRef !== ref) return
      const message = event.message
      setItems((previous) => mergeThreadMessage(previous, message))
      // The conversation is open on screen: reading it advances the cursor.
      if (!message.mine) void emitDmRead(ref, message.ref)
    })
    const offConversation = onDmConversation((event) => {
      const row = event.conversation
      setInbox((current) => {
        const base = current ?? []
        const exists = base.some((item) => item.ref === row.ref)
        const next = exists
          ? base.map((item) => (item.ref === row.ref ? row : item))
          : [row, ...base]
        return sortConversations(next)
      })
      setConversation((current) => (current && current.ref === row.ref ? row : current))
    })
    return () => {
      offMessage()
      offConversation()
    }
  }, [fixture, page.stage])

  // Close the header menu on outside press / Escape.
  useEffect(() => {
    if (!menuOpen) return
    function onPointerDown(event: PointerEvent) {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        menuTriggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  // Only turn the thread into a scroll container when the bubbles overflow
  // its fixed height. A short thread stays plain flow so the text keeps full
  // subpixel (LCD) antialiasing instead of the greyscale fallback browsers
  // use inside scrollable layers.
  useEffect(() => {
    const element = streamRef.current
    if (!element) return
    const measure = () => {
      const next = element.scrollHeight > element.clientHeight + 1
      setScrollable((prev) => (prev === next ? prev : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    for (const child of Array.from(element.children)) observer.observe(child)
    return () => observer.disconnect()
  }, [items.length, threadStatus, effectiveRef, loadingOlder, nextCursor])

  // Keep the newest bubble in view.
  useEffect(() => {
    const element = streamRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [items.length, threadStatus, effectiveRef])

  // ------------------------------------------------------------- actions
  const stopTyping = useCallback(() => {
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current)
      typingTimerRef.current = null
    }
    if (typingSentAtRef.current !== 0) {
      typingSentAtRef.current = 0
      const ref = activeRefRef.current
      if (ref) emitDmTyping(ref, false)
    }
  }, [])

  function handleDraft(value: string) {
    setDraft(value)
    setSendError(null)
    if (fixture) return
    const ref = activeRefRef.current
    if (!ref) return
    if (value.trim().length === 0) {
      stopTyping()
      return
    }
    const now = Date.now()
    if (now - typingSentAtRef.current >= DM_TYPING_THROTTLE_MS) {
      typingSentAtRef.current = now
      emitDmTyping(ref, true)
    }
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current)
    typingTimerRef.current = setTimeout(() => {
      typingTimerRef.current = null
      typingSentAtRef.current = 0
      const current = activeRefRef.current
      if (current) emitDmTyping(current, false)
    }, DM_TYPING_TTL_MS - 1000)
  }

  async function sendMessage() {
    if (fixture || sendingRef.current) return
    const ref = activeRefRef.current
    const text = normalizeDraft(draft)
    if (!ref || text.length === 0) return
    if (displayConversation && !displayConversation.canSend) return
    const clientMessageId = newClientMessageId()
    const pending = pendingThreadItem({
      clientMessageId,
      body: text,
      senderRef: null,
      sentAt: new Date().toISOString(),
    })
    sendingRef.current = true
    setSending(true)
    setSendError(null)
    setItems((previous) => [...previous, pending])
    setDraft('')
    stopTyping()
    try {
      const result = await emitDmSend({ conversationRef: ref, clientMessageId, body: text })
      if (!mountedRef.current) return
      if (result.ok) {
        const delivered = result.data.message
        setItems((previous) => mergeThreadMessage(previous, delivered))
        if (activeRefRef.current === ref) {
          setConversation((current) =>
            current && current.ref === delivered.conversationRef
              ? {
                  ...current,
                  lastMessage: {
                    body: delivered.body.slice(0, 140),
                    sentAt: delivered.sentAt,
                    mine: true,
                    kind: delivered.kind,
                  },
                  updatedAt: delivered.sentAt,
                }
              : current,
          )
        }
      } else {
        setItems((previous) => dropPendingItem(previous, clientMessageId))
        setSendError(dmSendErrorCopy(result.code))
        // Hand the text back so nothing the member typed is lost; a retry sends it fresh.
        if (activeRefRef.current === ref) {
          setDraft((current) => (current.length === 0 ? text : current))
        }
      }
    } finally {
      sendingRef.current = false
      if (mountedRef.current) setSending(false)
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void sendMessage()
  }

  async function loadOlder() {
    if (fixture || !effectiveRef || !nextCursor || loadingOlder) return
    setLoadingOlder(true)
    try {
      const pageOlder = await fetchConversationMessages(effectiveRef, {
        limit: PAGE_SIZE,
        cursor: nextCursor,
      })
      if (!mountedRef.current) return
      setItems((previous) => prependOlderMessages(previous, pageOlder.items))
      setNextCursor(pageOlder.nextCursor)
    } catch (caught) {
      push(requestErrorCopy(caught, 'We couldn\u2019t load older messages just now.'), {
        tone: 'danger',
      })
    } finally {
      if (mountedRef.current) setLoadingOlder(false)
    }
  }

  function applyReadOnlyLocally() {
    const currentRef = activeRefRef.current
    if (!currentRef) return
    setConversation((current) =>
      current && current.ref === currentRef ? { ...current, canSend: false } : current,
    )
    setInbox((current) =>
      current
        ? current.map((row) => (row.ref === currentRef ? { ...row, canSend: false } : row))
        : current,
    )
  }

  async function confirmRemove() {
    if (!displayConversation || relBusy) return
    const target = displayConversation.other
    setRelBusy('remove')
    try {
      await removeFriendByRef(target.publicRef)
      applyReadOnlyLocally()
      push(`Removed ${target.nickname} from your friends.`)
      setConfirm(null)
    } catch (caught) {
      push(requestErrorCopy(caught, 'We couldn\u2019t remove this friend just now.'), {
        tone: 'danger',
      })
    } finally {
      if (mountedRef.current) setRelBusy(null)
    }
  }

  async function confirmBlock() {
    if (!displayConversation || relBusy) return
    const target = displayConversation.other
    setRelBusy('block')
    try {
      await blockMemberByRef(target.publicRef)
      applyReadOnlyLocally()
      push(`Blocked ${target.nickname}. They can no longer interact with you.`)
      setConfirm(null)
    } catch (caught) {
      push(requestErrorCopy(caught, 'We couldn\u2019t block this person just now.'), {
        tone: 'danger',
      })
    } finally {
      if (mountedRef.current) setRelBusy(null)
    }
  }

  // ------------------------------------------------------------- derived
  const conversations = inbox ?? []
  const needle = query.trim().toLowerCase()
  const filtered =
    expanded && needle
      ? conversations.filter(
          (row) =>
            row.other.nickname.toLowerCase().includes(needle) ||
            row.other.tag.toLowerCase().includes(needle) ||
            (row.lastMessage?.body.toLowerCase().includes(needle) ?? false),
        )
      : conversations
  const visibleConversations = expanded ? filtered : conversations.slice(0, 5)
  const hasMore = conversations.length > 5

  const evidence = useMemo(
    () =>
      items
        .filter((item) => !item.mine && item.kind === 'TEXT' && item.ref !== null)
        .slice(-REPORT_EVIDENCE_MAX_ITEMS)
        .map((item) => ({ messageId: item.ref as string, body: item.body })),
    [items],
  )

  const typingText = fixture
    ? fixture.typingNickname
      ? `${fixture.typingNickname} is typing\u2026`
      : ''
    : typers && typers.length > 0
      ? typers.length === 1
        ? `${typers[0]} is typing\u2026`
        : typers.length === 2
          ? `${typers[0]} and ${typers[1]} are typing\u2026`
          : 'Several people are typing\u2026'
      : ''

  if (page.stage !== 'ready') {
    return <MemberPageStatus kind={page.stage} feature="your messages" />
  }

  const threadReady = fixture ? true : threadStatus === 'ready' && displayConversation !== null
  const viewReady = inboxStatus === 'ready' && (effectiveRef ? threadReady : inbox !== null)

  // ---------------------------------------------------- thread column body
  let threadBody: ReactNode
  if (!effectiveRef) {
    threadBody = (
      <div className="messages-empty" data-empty="no-conversation">
        <h4>Choose a conversation</h4>
        <p className="mut">
          Pick someone from the list, or open a friend to start a new private chat. Only accepted
          friends can message each other.
        </p>
      </div>
    )
  } else if (!fixture && (threadStatus === 'loading' || threadStatus === 'idle')) {
    threadBody = (
      <p role="status" className="mut messages-thread__status">
        {'Loading conversation\u2026'}
      </p>
    )
  } else if (!fixture && threadStatus === 'missing') {
    threadBody = (
      <div className="messages-empty" role="alert" data-empty="missing">
        <h4>Conversation not found</h4>
        <p className="mut">
          This conversation isn\u2019t available for this account. It may belong to someone else, or
          it was never opened.
        </p>
        <Link className="btn ghost sm" href="/messages" prefetch={false}>
          Back to messages
        </Link>
      </div>
    )
  } else if (!fixture && threadStatus === 'error') {
    threadBody = (
      <div className="messages-empty" role="alert">
        <p>
          {threadError ?? 'We couldn\u2019t load this conversation right now. Please try again.'}
        </p>
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => setThreadNonce((value) => value + 1)}
        >
          Try again
        </button>
      </div>
    )
  } else if (!displayConversation || !other) {
    threadBody = (
      <p role="status" className="mut messages-thread__status">
        {'Loading conversation\u2026'}
      </p>
    )
  } else {
    const canSend = displayConversation.canSend
    const now = new Date()
    const groups = groupThreadByDay(items, now)
    threadBody = (
      <>
        <div className="u-between messages-head">
          <div className="u-row" style={{ gap: 12 }}>
            <Avatar
              avatarKey={other.avatarKey}
              size={45}
              live={liveOnline}
              label={liveOnline ? `${other.nickname}, online` : undefined}
            />
            <div className="u-col" style={{ gap: 1 }}>
              <b>
                {other.nickname}
                <span className="mut messages-head__tag">{`#${other.tag}`}</span>
              </b>
              <small className="messages-head__meta">{dmMetaLine(other)}</small>
            </div>
          </div>
          <div className="messages-head__actions">
            <button
              type="button"
              className="messages-head__icon messages-head__icon--report"
              aria-label={`Report ${other.nickname}`}
              title="Report"
              onClick={() => setReportOpen(true)}
            >
              <PixelIcon name="picture" size={23} />
            </button>
            <div className="messages-menu" ref={menuRef}>
              <button
                ref={menuTriggerRef}
                type="button"
                className="messages-head__icon messages-head__icon--menu"
                aria-label={`More options for ${other.nickname}`}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-controls={menuOpen ? 'messages-head-menu' : undefined}
                onClick={() => setMenuOpen((value) => !value)}
                onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
                  if (event.key === 'ArrowDown' && !menuOpen) {
                    event.preventDefault()
                    setMenuOpen(true)
                  }
                }}
              >
                <PixelIcon name="dots" size={21} />
              </button>
              {menuOpen ? (
                <div
                  id="messages-head-menu"
                  className="friends-menu__panel messages-menu__panel"
                  role="menu"
                  aria-label={`Options for ${other.nickname}`}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="friends-menu__item"
                    disabled={!canSend}
                    onClick={() => {
                      setMenuOpen(false)
                      setBuilder({ kind: 'duo' })
                    }}
                  >
                    <PixelIcon name="games" size={15} />
                    Invite to Duo room
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="friends-menu__item"
                    disabled={!canSend}
                    onClick={() => {
                      setMenuOpen(false)
                      setBuilder({ kind: 'chess' })
                    }}
                  >
                    <PixelIcon name="sword" size={15} />
                    Invite to play Chess
                  </button>
                  {canSend ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="friends-menu__item"
                      onClick={() => {
                        setMenuOpen(false)
                        setConfirm('remove')
                      }}
                    >
                      <PixelIcon name="trash" size={15} />
                      Remove friend
                    </button>
                  ) : null}
                  <button
                    type="button"
                    role="menuitem"
                    className="friends-menu__item"
                    onClick={() => {
                      setMenuOpen(false)
                      setConfirm('block')
                    }}
                  >
                    <PixelIcon name="shield" size={15} />
                    Block
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
        <div className="line" />
        <div
          ref={streamRef}
          className="u-col messages-stream"
          data-scroll={scrollable ? 'true' : undefined}
          role="log"
          aria-label={`Conversation with ${other.nickname}`}
          aria-live="polite"
          tabIndex={0}
        >
          {nextCursor && !fixture ? (
            <button
              type="button"
              className="messages-older"
              disabled={loadingOlder}
              onClick={() => void loadOlder()}
            >
              {loadingOlder ? 'Loading older messages\u2026' : 'Load older messages'}
            </button>
          ) : null}
          {groups.length === 0 && !(conversation?.lastMessage ?? fixture) ? (
            <p className="mut messages-stream__empty">
              No messages yet. Say hello to start the conversation.
            </p>
          ) : null}
          {groups.map((group) => (
            <Fragment key={group.key}>
              <div className="u-center">
                <small>{group.label}</small>
              </div>
              {group.items.map((item) => (
                <div
                  key={item.key}
                  className={cn(
                    'u-row messages-row',
                    item.mine ? 'messages-row--out' : 'messages-row--in',
                  )}
                  data-side={item.mine ? 'out' : 'in'}
                  data-pending={item.pending ? 'true' : undefined}
                >
                  <div className="u-col messages-row__col">
                    <div className="messages-bubble">{item.body}</div>
                  </div>
                </div>
              ))}
            </Fragment>
          ))}
        </div>
        <div className="u-grow" />
        {sendError ? (
          <small className="messages-error" role="alert">
            {sendError}
          </small>
        ) : null}
        <small
          className="messages-typing"
          role="status"
          aria-live="polite"
          data-typing={typingText ? 'true' : undefined}
        >
          {typingText}
        </small>
        {canSend ? (
          <form className="input messages-composer" onSubmit={onSubmit}>
            <PixelIcon name="bubble" size={20} />
            <div className="messages-composer__entry">
              <input
                className="messages-composer__field"
                type="text"
                name="message"
                value={draft}
                aria-label={`Message ${other.nickname}`}
                autoComplete="off"
                autoCapitalize="sentences"
                enterKeyHint="send"
                maxLength={DM_MESSAGE_MAX_LENGTH}
                onChange={(event) => handleDraft(event.target.value)}
                onBlur={stopTyping}
              />
              {/* Faux placeholder: real element text (as in the reference) so
                  it keeps full subpixel antialiasing; inputs render their
                  own placeholder with greyscale smoothing. */}
              {draft.length === 0 ? (
                <span className="messages-composer__placeholder" aria-hidden="true">
                  {'Message\u2026'}
                </span>
              ) : null}
            </div>
            <button
              type="submit"
              className="messages-send"
              aria-label="Send message"
              data-ready={draft.trim().length > 0 ? 'true' : undefined}
              disabled={sending}
            >
              <PixelIcon name="send" size={21} />
            </button>
          </form>
        ) : (
          <div
            className="input messages-composer messages-composer--off"
            data-disabled="true"
            role="note"
          >
            <PixelIcon name="lock" size={20} />
            <small className="u-grow">You can no longer message this member.</small>
          </div>
        )}
      </>
    )
  }

  return (
    <MemberShell width={980} active="chats" wrapClassName="shell-wrap--messages">
      <div className="messages-view" data-ready={viewReady ? 'true' : undefined}>
        <div className="messages-grid">
          <aside className="messages-side" aria-label="Messages">
            <h3>Messages</h3>
            {conversations.length === 0 && inboxStatus === 'loading' ? (
              <p role="status" className="mut messages-side__status">
                {'Loading messages\u2026'}
              </p>
            ) : null}
            {conversations.length === 0 && inboxStatus === 'error' ? (
              <div className="messages-side__status" role="alert">
                <p>
                  {inboxError ?? 'We couldn\u2019t load your messages right now. Please try again.'}
                </p>
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => setInboxNonce((value) => value + 1)}
                >
                  Try again
                </button>
              </div>
            ) : null}
            {conversations.length === 0 && inboxStatus === 'ready' ? (
              <p className="mut messages-side__status" data-empty="inbox">
                No conversations yet. Open a friend and choose the chat glyph to start one.
              </p>
            ) : null}
            {visibleConversations.map((row) => {
              const active = row.ref === effectiveRef
              return (
                <Link
                  key={row.ref}
                  href={`/messages/${row.ref}`}
                  prefetch={prefetchFor('/messages')}
                  className={cn('messages-side__row', !active && 'messages-side__row--idle')}
                  aria-current={active ? 'page' : undefined}
                  data-conversation={row.ref}
                >
                  <Avatar avatarKey={row.other.avatarKey} size={36} />
                  <span className={cn('messages-side__name', !active && 'mut')}>
                    {row.other.nickname}
                  </span>
                  {row.unreadCount > 0 ? (
                    <small
                      className="messages-side__badge"
                      aria-label={`${row.unreadCount} unread`}
                    >
                      {row.unreadCount > 99 ? '99+' : row.unreadCount}
                    </small>
                  ) : null}
                </Link>
              )
            })}
            {hasMore ? (
              expanded ? (
                <div className="u-col messages-side__more" style={{ gap: 10 }}>
                  <div className="input messages-search">
                    <PixelIcon name="search" size={16} />
                    <input
                      className="messages-search__field"
                      type="search"
                      value={query}
                      placeholder="Search conversations"
                      aria-label="Search conversations"
                      autoComplete="off"
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </div>
                  {filtered.length === 0 ? (
                    <p className="mut">
                      <small>No conversations match that search.</small>
                    </p>
                  ) : null}
                  <button
                    type="button"
                    className="messages-side__morebtn"
                    onClick={() => {
                      setExpanded(false)
                      setQuery('')
                    }}
                  >
                    Show fewer
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="messages-side__morebtn"
                  onClick={() => setExpanded(true)}
                >
                  <PixelIcon name="search" size={15} />
                  {`All conversations (${conversations.length})`}
                </button>
              )
            ) : null}
          </aside>
          <section
            className="u-col messages-thread"
            aria-label={other ? `Conversation with ${other.nickname}` : 'Conversation'}
          >
            {threadBody}
          </section>
        </div>

        {displayConversation && other && reportOpen ? (
          <ReportDialog
            open
            target={{
              kind: 'member',
              ref: other.publicRef,
              nickname: other.nickname,
              tag: other.tag,
              meta: dmMetaLine(other),
              avatarKey: other.avatarKey,
            }}
            roomId={effectiveRef}
            evidence={evidence}
            onClose={() => setReportOpen(false)}
            onCancel={() => setReportOpen(false)}
          />
        ) : null}
        {displayConversation && other && confirm === 'block' ? (
          <BlockMemberDialog
            member={{
              publicRef: other.publicRef,
              nickname: other.nickname,
              tag: other.tag,
              // The server only stores contract avatar keys; keep the strict
              // FriendMember shape the shared confirmation dialog expects.
              avatarKey: other.avatarKey as 'av-01',
              gender: other.gender,
              universityShortName: other.universityShortName,
              presence: liveOnline ? 'ONLINE' : 'OFFLINE',
            }}
            busy={relBusy === 'block'}
            onCancel={() => {
              if (!relBusy) setConfirm(null)
            }}
            onConfirm={() => void confirmBlock()}
          />
        ) : null}
        {displayConversation && other && confirm === 'remove' ? (
          <Dialog
            open
            onClose={() => {
              if (!relBusy) setConfirm(null)
            }}
            title={`Remove ${other.nickname}?`}
            chromeLabel="messages"
            chromeIcon="chats"
            footer={
              <div className="u-row u-wrap">
                <button
                  type="button"
                  className="btn ghost"
                  disabled={relBusy !== null}
                  onClick={() => setConfirm(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn main"
                  disabled={relBusy !== null}
                  aria-busy={relBusy === 'remove' || undefined}
                  onClick={() => {
                    void confirmRemove()
                  }}
                >
                  {relBusy === 'remove' ? 'Removing\u2026' : 'Remove friend'}
                </button>
              </div>
            }
          >
            <p>
              {`${other.nickname} will be removed from your friends. Your conversation history stays readable for both of you, but neither of you can send new messages unless you become friends again. Pending invitations between you will be cancelled.`}
            </p>
          </Dialog>
        ) : null}
        {displayConversation && other && builder ? (
          <InviteBuilderDialog
            candidates={[
              {
                publicRef: other.publicRef,
                nickname: other.nickname,
                tag: other.tag,
                avatarKey: other.avatarKey,
              },
            ]}
            presetRefs={[other.publicRef]}
            conversationRef={effectiveRef}
            initialKind={builder.kind}
            lockKind={builder.kind === 'chess'}
            onClose={() => setBuilder(null)}
            onCreated={(invite) => {
              setBuilder(null)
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
      </div>
    </MemberShell>
  )
}
