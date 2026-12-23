'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type UIEvent as ReactUIEvent,
} from 'react'
import {
  ROOM_EMOJI,
  ROOM_MESSAGE_MAX_LENGTH,
  ROOM_TYPING_THROTTLE_MS,
  type RoomMember,
  type RoomSnapshot,
  type RoomType,
} from '@getconnected/contracts'
import { useAccountGate } from '@/components/auth/use-account-gate'
import { GameInviteOverlay } from '@/components/games/GameInviteOverlay'
import { GameStage, RoomGamesPanel as LiveRoomGamesPanel } from '@/components/games/GamePanels'
import { PixelIcon } from '@/components/PixelIcon'
import {
  ReportDialog,
  type ReportEvidenceCandidate,
  type ReportTargetView,
} from '@/components/safety/ReportDialog'
import { Header } from '@/components/shell/Header'
import { typingLabel } from '@/components/room/TypingIndicator'
import { Avatar, AvatarStack } from '@/components/ui/Avatar'
import { Dialog } from '@/components/ui/Dialog'
import { Drawer } from '@/components/ui/Drawer'
import { ApiRequestError } from '@/lib/signup-api'
import { blockMemberByRef, sendFriendRequestByHandle } from '@/lib/friends-api'
import { prefetchFor } from '@/lib/navigation'
import {
  roomConnectedLabel,
  roomEndedCopy,
  roomMemberAvatar,
  roomMemberHandle,
  roomMemberKey,
  roomMemberLabel,
  roomSendErrorCopy,
} from '@/lib/room-format'
import { viewerIsInvitee } from '@/lib/game-format'
import {
  installSoundUnlock,
  playSound,
  readSoundPrefs,
  setGlobalSound,
  unlockAudio,
  useSoundPrefs,
} from '@/lib/room-sound'
import { emitTyping, useConnectionStore } from '@/stores/connection'
import { useGameStore } from '@/stores/game'
import { useRoomChatStore, type RoomChatMessage, type RoomChatState } from '@/stores/room-chat'
import { useMatchmakingStore } from '@/stores/matchmaking'
import { useSessionStore } from '@/stores/session'
import { useToast } from '@/stores/toast'
import { RoomRulesLifelines } from '@/components/moderation/RoomRulesLifelines'
import {
  RoomLifelinesPanel,
  RoomOverflowMenu,
  RoomParticipantList,
  RoomParticipantSheet,
  RoomSoundPanel,
  type ActionFeedback,
  type RoomMenuItem,
  type RoomParticipantActions,
} from '@/components/room/RoomPanels'

/**
 * Live room (Phase 14, UI14; references 09 and 10; contract P14.01-P14.05).
 *
 * One centred 754px column holds everything: the compact identity/group head
 * (which opens the participant list), the action rail (game picker + overflow
 * menu), the match line, the single message stream, the typing line and the
 * composer. Drawers and dialogs are closed at rest.
 *
 * State comes only from the server:
 *  - `room:snapshot` (matchmaking store) proves the caller is in THIS room;
 *    another room's id redirects, no room shows the honest closed panel;
 *  - `room:resume` (room-chat store) returns the room plus the missed slice
 *    of the bounded buffer after `lastSeq`; it runs on mount and again after
 *    every reconnect, so dropped-socket gaps are filled instead of guessed;
 *  - `message:created` adds bubbles in server sequence order;
 *  - `room:ended` (leave, penalty, block, reconnect timeout) replaces the
 *    stream with the after-room panel: fresh search and exit, never a silent
 *    replacement player.
 *
 * Leave policy (P14.05): leaving ends the room for everyone (the server
 * broadcasts `room:ended`), so nobody is left in a half-empty room. Blocking
 * a participant ends it immediately through the same notice.
 */

type PanelKey = 'participants' | 'games' | 'lives' | 'rules' | 'sound'
type Decision = 'block'

/** Message ids accepted as report evidence by the shared contract. */
const EVIDENCE_ID = /^[A-Za-z0-9._:+-]{8,64}$/

/** Report window target: members show `BUET  .  M`, guests only "Guest". */
function reportTargetView(member: RoomMember): ReportTargetView {
  if (member.kind === 'guest') {
    return {
      kind: 'guest',
      ref: member.guestId,
      nickname: member.nickname,
      tag: null,
      meta: 'Guest',
      avatarKey: roomMemberAvatar(member),
    }
  }
  const parts = [member.university, member.gender].filter(
    (part): part is string => typeof part === 'string' && part.length > 0,
  )
  return {
    kind: 'member',
    ref: member.publicRef,
    nickname: member.nickname,
    tag: member.tag ?? null,
    meta: parts.length > 0 ? parts.join('  \u00b7  ') : 'Member',
    avatarKey: roomMemberAvatar(member),
  }
}

const MENU_ITEMS: readonly RoomMenuItem[] = [
  { key: 'participants', label: 'Participants', icon: 'friends' },
  { key: 'lives', label: 'Current lives', icon: 'shield' },
  { key: 'rules', label: 'Room rules', icon: 'books' },
  { key: 'sound', label: 'Sound preferences', icon: 'sound' },
  { key: 'games', label: 'Games', icon: 'games' },
  { key: 'safety', label: 'Report or block', icon: 'feedback' },
  { key: 'another', label: 'Find another room', icon: 'retry' },
]

const PANEL_TITLES: Record<PanelKey, string> = {
  participants: 'Participants',
  games: 'Games in this room',
  lives: 'Your current lives',
  rules: 'Room rules',
  sound: 'Sound preferences',
}

function actionErrorMessage(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return fallback
}

/** Below this width the chat moves into a drawer while a board is on screen. */
const NARROW_STAGE_QUERY = '(max-width: 1100px)'

function subscribeNarrowStage(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined
  }
  const query = window.matchMedia(NARROW_STAGE_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

function isNarrowStage(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(NARROW_STAGE_QUERY).matches
  )
}

/**
 * True on viewports at or below 1100px. The chat column is rendered in
 * exactly one place at a time: in the main layout, or - while a board is on
 * screen on a narrow viewport - inside the "Room chat" drawer, so there is
 * never a duplicate log, composer or participant button in the page.
 */
function useNarrowStage(): boolean {
  return useSyncExternalStore(subscribeNarrowStage, isNarrowStage, () => false)
}

export function RoomLive({ roomId }: { roomId: string }) {
  const router = useRouter()
  const hydrate = useSessionStore((state) => state.hydrate)
  const sessionStatus = useSessionStore((state) => state.status)
  const role = useSessionStore((state) => state.session.role)
  const { requireAccount } = useAccountGate()
  const pushToast = useToast().push

  const connectionStatus = useConnectionStore((state) => state.status)
  const snapshot = useMatchmakingStore((state) => state.snapshot)
  const mmPending = useMatchmakingStore((state) => state.pending)
  const mmSync = useMatchmakingStore((state) => state.sync)

  const room = useRoomChatStore((state) => state.room)
  const self = useRoomChatStore((state) => state.self)
  const messages = useRoomChatStore((state) => state.messages)
  const ended = useRoomChatStore((state) => state.ended)
  const storedRoomId = useRoomChatStore((state) => state.roomId)
  const syncing = useRoomChatStore((state) => state.syncing)
  const syncError = useRoomChatStore((state) => state.error)
  const unread = useRoomChatStore((state) => state.unread)
  const following = useRoomChatStore((state) => state.following)
  const chatSync = useRoomChatStore((state) => state.sync)
  const chatSend = useRoomChatStore((state) => state.send)
  const chatRetry = useRoomChatStore((state) => state.retry)
  const chatDiscard = useRoomChatStore((state) => state.discard)
  const chatLeave = useRoomChatStore((state) => state.leave)
  const setFollowing = useRoomChatStore((state) => state.setFollowing)
  const markRead = useRoomChatStore((state) => state.markRead)
  const chatSetSound = useRoomChatStore((state) => state.setSoundOn)
  const typers = useConnectionStore((state) => state.typing[roomId]?.typers)

  // Sound (Phase 17 P17.04): the engine's global flag is the single source of
  // truth; the chat store's legacy flag is mirrored on every toggle.
  const soundPrefs = useSoundPrefs()
  const soundOn = soundPrefs.global

  // Shared multiplayer runtime (Phase 17 P17.03): the store mirrors this
  // room's personalized GameView pushed by the server.
  const storedGameView = useGameStore((state) => state.view)
  const gameView = storedGameView && storedGameView.roomId === roomId ? storedGameView : null
  const gameSync = useGameStore((state) => state.sync)
  const gameCommand = useGameStore((state) => state.command)
  const gamePending = useGameStore((state) => state.pending)
  const gameFeedback = useGameStore((state) => state.feedback)
  const clearGameFeedback = useGameStore((state) => state.clearFeedback)

  const [panel, setPanel] = useState<PanelKey | null>(null)

  // When a game actually starts (or a rematch begins), the inviter's waiting
  // lobby gives way to the board: the games drawer closes so the stage is in
  // view. Reopening the drawer during a live game still shows the active
  // game, read-only, and no second invitation can be sent.
  const activeGameKey =
    gameView !== null && gameView.phase === 'active'
      ? `${gameView.gameId ?? ''}:${gameView.invite?.createdAt ?? ''}`
      : null
  useEffect(() => {
    if (activeGameKey === null) return
    setPanel((current) => (current === 'games' ? null : current))
    clearGameFeedback()
  }, [activeGameKey, clearGameFeedback])

  const [chatDrawerOpen, setChatDrawerOpen] = useState(false)
  const [inviteDismissedKey, setInviteDismissedKey] = useState<string | null>(null)
  // "Return to chat" collapses the board stage on wide screens (on phones the
  // chat opens in its drawer). A new phase or a new invitation brings it back.
  const [collapsedStageKey, setCollapsedStageKey] = useState<string | null>(null)
  const narrowStage = useNarrowStage()
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [decision, setDecision] = useState<Decision | null>(null)
  const [reportRequest, setReportRequest] = useState<{
    readonly target: RoomMember
    readonly roomId: string
  } | null>(null)
  const [focusReportKey, setFocusReportKey] = useState<string | null>(null)
  const [deciding, setDeciding] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [leaveError, setLeaveError] = useState<string | null>(null)

  // The chat column is rendered in the main layout and, on phones, again
  // inside the chat drawer beside an active game; every mounted stream node
  // is tracked so scrolling and unread jumps reach all of them.
  const streamNodesRef = useRef<Set<HTMLDivElement>>(new Set())
  const followingRef = useRef(following)
  followingRef.current = following
  const attachStream = useCallback((el: HTMLDivElement | null) => {
    if (!el) {
      for (const node of streamNodesRef.current) {
        if (!node.isConnected) streamNodesRef.current.delete(node)
      }
      return
    }
    streamNodesRef.current.add(el)
    if (followingRef.current) el.scrollTop = el.scrollHeight
  }, [])
  const knownIdsRef = useRef<Set<string>>(new Set())
  const initialScrollRef = useRef<string | null>(null)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  // Audio unlocks on the first real gesture in this tab (never auto-plays).
  useEffect(() => installSoundUnlock(), [])

  const live = sessionStatus === 'ready' && role !== 'anonymous'
  const liveRoomId = snapshot?.state === 'in_room' && snapshot.room ? snapshot.room.roomId : null
  const inThisRoom = liveRoomId === roomId
  const roomData: RoomSnapshot | null = room && storedRoomId === roomId ? room : null
  const selfView = storedRoomId === roomId ? self : null
  const currentEnded = ended && (ended.roomId === roomId || roomData !== null) ? ended : null

  // Ask the server for the caller's real room state on mount and whenever the
  // realtime channel comes back after a drop.
  useEffect(() => {
    if (!live) return
    void mmSync()
  }, [live, connectionStatus, mmSync])

  // Another room is the one the server has this caller in: follow it.
  useEffect(() => {
    if (!live || currentEnded) return
    if (liveRoomId && liveRoomId !== roomId) {
      router.replace(`/room/${encodeURIComponent(liveRoomId)}`)
    }
  }, [live, liveRoomId, roomId, router, currentEnded])

  // Confirmed membership: fetch the room and everything after the last seen
  // sequence number (on mount: 0; after a reconnect: lastSeq).
  useEffect(() => {
    if (!live || !inThisRoom || currentEnded) return
    void chatSync(roomId)
  }, [live, inThisRoom, currentEnded, roomId, connectionStatus, chatSync])

  // Multiplayer state: fetch the room's game view on entering the room and
  // again whenever the realtime channel comes back (resume after reconnect).
  useEffect(() => {
    if (!live || !inThisRoom || currentEnded) return
    void gameSync(roomId)
  }, [live, inThisRoom, currentEnded, roomId, connectionStatus, gameSync])

  // Once a room has ended the server says so on the next snapshot; refresh it.
  useEffect(() => {
    if (!live || !ended) return
    void mmSync()
  }, [live, ended, mmSync])

  // `M` mutes or unmutes every sound while a room is open (ignored while
  // typing or when a modifier is held). The sound panel lists the shortcut.
  const liveUiOpen = live && inThisRoom && !currentEnded && roomData !== null
  useEffect(() => {
    if (!liveUiOpen) return
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'm' && event.key !== 'M') return
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return
        }
      }
      const next = !readSoundPrefs().global
      chatSetSound(next)
      setGlobalSound(next)
      if (next) unlockAudio()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [liveUiOpen, chatSetSound])

  const lastMessage = messages[messages.length - 1]

  // New delivered messages: keep the reader pinned to the bottom while they
  // are following; when they scrolled up the content above stays exactly where
  // it is and the store counts the unread arrivals.
  useLayoutEffect(() => {
    if (!following) return
    for (const el of streamNodesRef.current) el.scrollTop = el.scrollHeight
  }, [messages.length, following, roomId, chatDrawerOpen])

  // First paint of a room (or after switching rooms): start at the newest line.
  useLayoutEffect(() => {
    if (!roomData) return
    if (initialScrollRef.current !== roomData.roomId) {
      initialScrollRef.current = roomData.roomId
      for (const el of streamNodesRef.current) el.scrollTop = el.scrollHeight
    }
  }, [roomData, chatDrawerOpen])

  // One soft cue per delivered peer message, keyed by message id so a
  // replayed buffer after reconnect never repeats a sound.
  useEffect(() => {
    if (!lastMessage) return
    const key = lastMessage.messageId
    if (knownIdsRef.current.has(key)) return
    knownIdsRef.current.add(key)
    if (knownIdsRef.current.size > 400) knownIdsRef.current.clear()
    if (lastMessage.mine || lastMessage.status !== 'sent') return
    playSound('message', { key: `msg:${key}` })
  }, [lastMessage])

  const onStreamScroll = useCallback(
    (event: ReactUIEvent<HTMLDivElement>) => {
      const el = event.currentTarget
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 28
      setFollowing(atBottom)
      if (atBottom) markRead()
    },
    [markRead, setFollowing],
  )

  const jumpToLatest = useCallback(() => {
    for (const el of streamNodesRef.current) el.scrollTop = el.scrollHeight
    setFollowing(true)
    markRead()
  }, [markRead, setFollowing])

  const openParticipants = useCallback(() => setPanel('participants'), [])

  function handleMenu(key: string) {
    if (key === 'participants' || key === 'lives' || key === 'rules' || key === 'sound') {
      setPanel(key)
    } else if (key === 'games') {
      setPanel('games')
    } else if (key === 'safety') {
      setFeedback(null)
      setPanel('participants')
    } else if (key === 'another') {
      void handleFindAnother()
    }
  }

  async function handleLeave() {
    if (leaving) return
    setLeaving(true)
    setLeaveError(null)
    try {
      const ok = await chatLeave()
      if (!ok) setLeaveError('We couldn\u2019t leave the room just now. Check your connection.')
    } finally {
      setLeaving(false)
    }
  }

  async function handleFindAnother() {
    if (leaving) return
    setLeaving(true)
    setLeaveError(null)
    try {
      const ok = await chatLeave()
      if (ok) router.push('/rooms')
      else setLeaveError('We couldn\u2019t leave the room just now. Check your connection.')
    } finally {
      setLeaving(false)
    }
  }

  function selectParticipant(member: RoomMember) {
    setFeedback(null)
    setSelectedKey(roomMemberKey(member))
    setPanel(null)
  }

  const selected = useMemo<RoomMember | null>(() => {
    if (!selectedKey || !roomData) return null
    return roomData.members.find((member) => roomMemberKey(member) === selectedKey) ?? null
  }, [selectedKey, roomData])

  function gateOrRun(feature: string, run: () => void) {
    if (!requireAccount(feature)) return
    run()
  }

  const participantActions: RoomParticipantActions = {
    viewProfile: (target) => {
      if (target.kind !== 'member') return
      gateOrRun('profile', () => {
        router.push(`/profile/${encodeURIComponent(target.publicRef)}`)
      })
    },
    addFriend: (target) => {
      if (target.kind !== 'member') return
      gateOrRun('friends', () => {
        void (async () => {
          setActionBusy(true)
          setFeedback(null)
          try {
            const result = await sendFriendRequestByHandle(roomMemberHandle(target))
            setFeedback({
              tone: 'ok',
              text:
                result.outcome === 'ACCEPTED'
                  ? `You and ${target.nickname} are now friends.`
                  : `Friend request sent to ${target.nickname}.`,
            })
          } catch (caught) {
            setFeedback({
              tone: 'danger',
              text: actionErrorMessage(
                caught,
                'We couldn\u2019t send that request right now. Please try again.',
              ),
            })
          } finally {
            setActionBusy(false)
          }
        })()
      })
    },
    block: (target) => {
      if (target.kind !== 'member') return
      gateOrRun('blocking', () => {
        setDecision('block')
        setFeedback(null)
      })
    },
    report: (target) => {
      setFeedback(null)
      setSelectedKey(null)
      setReportRequest({ target, roomId: roomData?.roomId ?? storedRoomId ?? roomId })
    },
    leaveRoom: () => {
      setSelectedKey(null)
      void handleLeave()
    },
    nextMatch: () => {
      setSelectedKey(null)
      void handleFindAnother()
    },
  }

  async function confirmBlock() {
    if (deciding || !selected || selected.kind !== 'member') return
    setDeciding(true)
    try {
      await blockMemberByRef(selected.publicRef)
      setDecision(null)
      setSelectedKey(null)
      setPanel(null)
      pushToast(`${selected.nickname} is blocked. You won\u2019t share rooms or profiles again.`)
    } catch (caught) {
      setDecision(null)
      setFeedback({
        tone: 'danger',
        text: actionErrorMessage(caught, 'We couldn\u2019t block that member right now.'),
      })
    } finally {
      setDeciding(false)
    }
  }

  // Report window (Phase 15, reference 26): kept mounted across the room
  // ending so the confirmation stays readable when the optional block ends
  // the room. Evidence is limited to incoming messages from that person.
  const reportView = reportRequest ? reportTargetView(reportRequest.target) : null
  const reportEvidence: ReportEvidenceCandidate[] = reportRequest
    ? messages
        .filter(
          (message) =>
            message.status === 'sent' &&
            !message.mine &&
            EVIDENCE_ID.test(message.messageId) &&
            roomMemberKey(message.sender) === roomMemberKey(reportRequest.target),
        )
        .slice(-20)
        .map((message) => ({ messageId: message.messageId, body: message.body }))
    : []
  // Backing out of the report form returns to the participant sheet with
  // focus on the Report button, so keyboard users resume where they left off.
  useEffect(() => {
    if (!focusReportKey || selectedKey !== focusReportKey) return
    const frame = window.requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>('.room-drawer[open] [data-participant-action="report"]')
        ?.focus({ preventScroll: true })
      setFocusReportKey(null)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [focusReportKey, selectedKey])

  function handleReportCancel() {
    const request = reportRequest
    if (!request || !roomData) return
    const key = roomMemberKey(request.target)
    if (roomData.members.some((member) => roomMemberKey(member) === key)) {
      setSelectedKey(key)
      setFocusReportKey(key)
    }
  }

  const reportDialog = (
    <ReportDialog
      open={reportRequest !== null}
      target={reportView}
      roomId={reportRequest?.roomId ?? null}
      evidence={reportEvidence}
      onClose={() => setReportRequest(null)}
      onCancel={handleReportCancel}
      onLeaveRoom={chatLeave}
    />
  )

  // ------------------------------------------------------------ simple states

  if (sessionStatus !== 'ready') {
    return (
      <div className="room-live" data-room-live="true" data-room-state="loading">
        <RoomStateFrame title="Opening your room">
          <p role="status" className="mut">
            {'Checking your session\u2026'}
          </p>
        </RoomStateFrame>
      </div>
    )
  }

  if (role === 'anonymous') {
    return (
      <div className="room-live" data-room-live="true" data-room-state="anonymous">
        <RoomStateFrame
          title="Rooms need a nickname"
          body="Rooms are live for matched members and guests. Continue as a guest with a nickname, log in, or create an account to join the search."
          actions={
            <>
              <Link className="btn main" href="/guest" prefetch={prefetchFor('/guest')}>
                Continue as a guest
              </Link>
              <Link className="btn ghost" href="/login" prefetch={prefetchFor('/login')}>
                Log in
              </Link>
              <Link className="btn ghost" href="/signup" prefetch={prefetchFor('/signup')}>
                Sign up
              </Link>
            </>
          }
        />
      </div>
    )
  }

  if (currentEnded) {
    const copy = roomEndedCopy(currentEnded, selfView)
    return (
      <div
        className="room-live"
        data-room-live="true"
        data-room-state="ended"
        data-room-ended={currentEnded.reason}
      >
        {/* First child in both the live and ended trees so the open Report
            window keeps its state when leaving the room ends it underneath. */}
        {reportDialog}
        <RoomStateFrame
          title={copy.title}
          body={copy.body}
          detail={copy.detail}
          actions={
            <>
              <Link className="btn main" href="/rooms" prefetch={prefetchFor('/rooms')}>
                Find another room
              </Link>
              <Link className="btn ghost" href="/" prefetch={prefetchFor('/')}>
                Exit to home
              </Link>
            </>
          }
        />
      </div>
    )
  }

  if (!roomData) {
    const checking = snapshot === null || (mmPending === 'sync' && syncError === null) || syncing
    if (checking && syncError === null) {
      return (
        <div className="room-live" data-room-live="true" data-room-state="loading">
          <RoomStateFrame title="Opening your room">
            <p role="status" className="mut">
              {'Looking for your room\u2026'}
            </p>
          </RoomStateFrame>
        </div>
      )
    }
    if (inThisRoom && (syncError === 'UNAVAILABLE' || syncError === null)) {
      return (
        <div className="room-live" data-room-live="true" data-room-state="offline">
          <RoomStateFrame
            title="Can’t reach the room right now"
            body="The connection dropped before the room could be loaded. Nothing was lost on your side; retry once you are back online."
            actions={
              <>
                <button
                  type="button"
                  className="btn main"
                  onClick={() => {
                    void mmSync()
                    void chatSync(roomId)
                  }}
                >
                  Retry
                </button>
                <Link className="btn ghost" href="/" prefetch={prefetchFor('/')}>
                  Exit to home
                </Link>
              </>
            }
          />
        </div>
      )
    }
    return (
      <div className="room-live" data-room-live="true" data-room-state="closed">
        <RoomStateFrame
          title="This room is closed"
          body="Rooms only exist while everyone matched is inside them. There is no saved transcript to return to, and a room that ended is never reopened for someone new."
          detail="Start a fresh search whenever you are ready."
          actions={
            <>
              <Link className="btn main" href="/rooms" prefetch={prefetchFor('/rooms')}>
                Find another room
              </Link>
              <Link className="btn ghost" href="/" prefetch={prefetchFor('/')}>
                Exit to home
              </Link>
            </>
          }
        />
      </div>
    )
  }

  // ------------------------------------------------------------- live room

  const others = roomData.members.filter(
    (member) => !selfView || roomMemberKey(member) !== roomMemberKey(selfView),
  )
  const duo = roomData.roomType === 'duo'
  const peer = others[0] ?? roomData.members[0] ?? null
  const connected = connectionStatus === 'connected'
  const typingText = typers && typers.length > 0 ? typingLabel(typers) : ''
  const soundLabel = soundOn ? 'Sound' : 'Muted'

  function toggleSound(next: boolean) {
    chatSetSound(next)
    setGlobalSound(next)
    if (next) unlockAudio()
  }

  // The board surface appears beside the chat while a game runs or its result
  // (or rematch vote) is on screen. Invitations are answered from the overlay
  // or the games drawer; the chat column is never replaced.
  const liveStageGame =
    gameView !== null &&
    (gameView.phase === 'active' ||
      gameView.phase === 'finished' ||
      (gameView.phase === 'inviting' && gameView.invite?.kind === 'REMATCH'))
      ? gameView
      : null
  const stageKey = liveStageGame
    ? `${liveStageGame.gameId ?? ''}:${liveStageGame.phase}:${liveStageGame.invite?.createdAt ?? ''}`
    : null
  const stageGame = stageKey !== null && stageKey !== collapsedStageKey ? liveStageGame : null
  // On a narrow viewport the chat column lives in the "Room chat" drawer
  // while the board stage is on screen.
  const chatInDrawer = stageGame !== null && narrowStage

  const inviteKey = gameView?.invite
    ? `${gameView.invite.createdAt}:${gameView.invite.kind}:${gameView.invite.gameType}:${gameView.invite.by.nickname}`
    : null
  // UI17: an unanswered START invitation shows the "Ready for a game?"
  // overlay over the room, with every drawer closed. Dismissing it locally
  // leaves the same Accept / Decline controls in the games drawer.
  const showInviteOverlay =
    gameView !== null &&
    viewerIsInvitee(gameView) &&
    gameView.invite !== null &&
    inviteKey !== null &&
    inviteDismissedKey !== inviteKey
  const inviteBusy: 'accept' | 'decline' | null =
    gamePending === 'ACCEPT' ? 'accept' : gamePending === 'DECLINE' ? 'decline' : null

  // Collapsing the stage puts the chat column back in the main layout on
  // every viewport, so "Return to chat" works the same on phone and desktop.
  function returnToChat() {
    setPanel(null)
    clearGameFeedback()
    setChatDrawerOpen(false)
    if (stageKey !== null) setCollapsedStageKey(stageKey)
  }

  // The single chat column. It sits in the main layout, or on a narrow
  // viewport while the board is on screen it sits in the "Room chat" drawer.
  const chatColumn = (
    <div className="room-live__chat" data-chat-column="true">
      <div className="u-between room-live__head">
        <button
          type="button"
          className="room-live__id"
          aria-label={
            duo
              ? `Participants: ${peer ? roomMemberHandle(peer) : 'Duo'} — open the participant list`
              : `Participants: Squad of ${roomData.members.length} — open the participant list`
          }
          aria-haspopup="dialog"
          aria-expanded={panel === 'participants'}
          onClick={openParticipants}
        >
          {duo && peer ? (
            <>
              <Avatar
                avatarKey={roomMemberAvatar(peer)}
                size={45}
                live={peer.kind === 'member' && peer.showPresence !== false}
              />
              <span className="room-live__name">
                <b>
                  {peer.nickname}
                  {peer.kind === 'member' && peer.tag ? (
                    <span className="mut room-fixture__tag">#{peer.tag}</span>
                  ) : null}
                </b>
                <small className="mut">
                  {peer.kind === 'member'
                    ? [peer.university, peer.gender].filter(Boolean).join(' \u00b7 ') || 'Member'
                    : `Guest · joined from ${roomData.roomType}`}
                </small>
              </span>
            </>
          ) : (
            <>
              <AvatarStack
                items={others.slice(0, 3).map((member) => ({
                  avatarKey: roomMemberAvatar(member),
                }))}
                size={40}
              />
              <span className="room-live__name">
                <span className="room-live__title">Squad</span>
                <small className="mut">{roomConnectedLabel(roomData.members.length)}</small>
              </span>
            </>
          )}
        </button>
        <div className="rail">
          <button
            type="button"
            className="rail__link"
            aria-label="Open the game picker"
            aria-haspopup="dialog"
            aria-expanded={panel === 'games'}
            onClick={() => {
              setPanel('games')
              setCollapsedStageKey(null)
            }}
          >
            <PixelIcon name="games" size={23} />
          </button>
          <RoomOverflowMenu items={MENU_ITEMS} onSelect={handleMenu} />
        </div>
      </div>
      <div className="line" />
      <div className="u-center">
        <small>{`Matched in a ${duo ? 'Duo' : 'Squad'} room`}</small>
      </div>

      {connectionStatus !== 'connected' ? (
        <div className="room-live__conn" role="status">
          <PixelIcon name="wifiOff" size={15} />
          <span>
            {connectionStatus === 'unavailable'
              ? 'Realtime is unavailable right now. Retrying\u2026'
              : 'Reconnecting\u2026 Messages will catch up when you are back.'}
          </span>
        </div>
      ) : null}
      {syncError !== null && syncError !== 'ROOM_UNAVAILABLE' ? (
        <div className="room-live__conn" role="status" data-sync-error={syncError}>
          <PixelIcon name="wifiOff" size={15} />
          <span>Some messages may be missing. </span>
          <button type="button" className="btn ghost sm" onClick={() => void chatSync(roomId)}>
            Sync now
          </button>
        </div>
      ) : null}

      <div className="room-live__streamwrap">
        <div
          ref={attachStream}
          className="room-live__messages"
          role="log"
          aria-label="Room messages"
          aria-live="polite"
          tabIndex={0}
          data-message-count={messages.length}
          onScroll={onStreamScroll}
        >
          {messages.length === 0 ? (
            <p className="room-live__empty mut">
              No messages yet. Say hello, or open the participants list to see who is here.
            </p>
          ) : null}
          {messages.map((message) =>
            message.mine ? (
              <OwnMessage
                key={message.messageId}
                message={message}
                onRetry={() => void chatRetry(message.messageId)}
                onDiscard={() => chatDiscard(message.messageId)}
              />
            ) : (
              <IncomingMessage
                key={message.messageId}
                message={message}
                roomType={roomData.roomType}
                onOpenMember={openParticipants}
              />
            ),
          )}
        </div>
        {unread > 0 && !following ? (
          <button type="button" className="room-live__unread" onClick={jumpToLatest}>
            {unread === 1 ? '1 new message' : `${unread} new messages`}
            <PixelIcon name="chevronDown" size={13} />
          </button>
        ) : null}
      </div>

      <small className="room-live__typing" role="status" aria-live="polite">
        {typingText || '\u00a0'}
      </small>

      <RoomComposer roomId={roomId} connected={connected} onSend={chatSend} />
      {leaveError ? (
        <p className="room-live__error" role="alert">
          {leaveError}
        </p>
      ) : null}
    </div>
  )

  return (
    <div
      className="room-live"
      data-room-live="true"
      data-room-state="open"
      data-room-type={roomData.roomType}
      data-game-active={stageGame ? 'true' : undefined}
      data-game-invite={showInviteOverlay ? 'true' : undefined}
    >
      {reportDialog}
      <Header>
        <div className="u-row room-fixture__nav">
          <button
            type="button"
            className="room-soundbtn"
            aria-pressed={soundOn}
            aria-label={
              soundOn ? 'Sound is on. Mute room sounds.' : 'Sound is muted. Turn room sounds on.'
            }
            onClick={() => toggleSound(!soundOn)}
          >
            <PixelIcon name="sound" size={17} />
            {soundLabel}
          </button>
          <button
            type="button"
            className="btn ghost sm"
            disabled={leaving}
            aria-busy={leaving || undefined}
            onClick={() => void handleLeave()}
          >
            {leaving ? 'Leaving\u2026' : 'Leave room'}
          </button>
        </div>
      </Header>

      <main className="room-live__wrap">
        {chatInDrawer ? null : chatColumn}
        {stageGame ? (
          <GameStage
            view={stageGame}
            onReturnToChat={returnToChat}
            onOpenChat={() => setChatDrawerOpen(true)}
            onOpenPicker={() => setPanel('games')}
          />
        ) : null}
      </main>

      <Drawer
        open={chatInDrawer && chatDrawerOpen}
        onClose={() => setChatDrawerOpen(false)}
        title="Room chat"
        side="left"
        className="room-drawer room-chat-drawer"
      >
        {chatInDrawer ? chatColumn : null}
      </Drawer>

      <Drawer
        open={panel !== null}
        onClose={() => {
          setPanel(null)
          clearGameFeedback()
        }}
        title={panel ? PANEL_TITLES[panel] : ''}
        side="right"
        className="room-drawer"
      >
        {panel === 'participants' ? (
          <div className="room-participants" data-room-members="true">
            <p className="mut">
              Select a participant to see their account ID, profile and safety controls.
            </p>
            {roomData.members.some(
              (member) => !selfView || roomMemberKey(member) !== roomMemberKey(selfView),
            ) ? (
              <RoomParticipantList room={roomData} self={selfView} onSelect={selectParticipant} />
            ) : null}
            <div className="room-participants__safety">
              <b>Quick safety</b>
              <p className="mut">
                Blocking or leaving ends this room for everyone right away. Your action is never
                announced to the other participants.
              </p>
              <button
                type="button"
                className="btn ghost sm"
                disabled={leaving}
                onClick={() => void handleLeave()}
              >
                Leave room
              </button>
            </div>
          </div>
        ) : null}
        {panel === 'games' ? (
          <LiveRoomGamesPanel
            roomId={roomId}
            roomType={roomData.roomType}
            onReturnToChat={returnToChat}
          />
        ) : null}
        {panel === 'lives' ? <RoomLifelinesPanel /> : null}
        {panel === 'rules' ? <RoomRulesLifelines /> : null}
        {panel === 'sound' ? <RoomSoundPanel soundOn={soundOn} onChange={toggleSound} /> : null}
      </Drawer>

      <Drawer
        open={selected !== null}
        onClose={() => {
          setSelectedKey(null)
          setFeedback(null)
        }}
        title={selected ? roomMemberHandle(selected) : 'Participant'}
        side="right"
        className="room-drawer"
      >
        {selected ? (
          <RoomParticipantSheet
            target={selected}
            self={selfView}
            busy={actionBusy}
            feedback={feedback}
            actions={participantActions}
          />
        ) : null}
      </Drawer>

      <Dialog
        open={decision === 'block' && selected !== null}
        onClose={() => {
          if (!deciding) setDecision(null)
        }}
        title={selected ? `Block ${selected.nickname}?` : 'Block this member?'}
        chromeLabel="room"
        chromeIcon="shield"
        closeLabel="Close dialog"
        footer={
          <div className="u-row u-wrap">
            <button
              type="button"
              className="btn ghost"
              disabled={deciding}
              onClick={() => setDecision(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn main"
              disabled={deciding}
              aria-busy={deciding || undefined}
              onClick={() => void confirmBlock()}
            >
              {deciding ? 'Blocking\u2026' : 'Block'}
            </button>
          </div>
        }
      >
        <p>
          {`${selected?.nickname ?? 'This member'} will be removed from your friends and any pending requests between you will be cancelled. You won\u2019t see each other\u2019s profiles or be matched together in rooms and games. This room ends for everyone right away, and ${selected?.nickname ?? 'they'} will not be told that you blocked them.`}
        </p>
      </Dialog>

      {showInviteOverlay && gameView && gameView.invite && inviteKey !== null ? (
        <GameInviteOverlay
          inviterName={gameView.invite.by.nickname}
          gameType={gameView.invite.gameType}
          variant="live"
          busy={inviteBusy}
          message={gamePending === null ? gameFeedback : null}
          onAccept={() => {
            clearGameFeedback()
            void gameCommand({ roomId, command: 'ACCEPT' })
          }}
          onDecline={() => {
            clearGameFeedback()
            void gameCommand({ roomId, command: 'DECLINE' })
          }}
          onDismiss={() => setInviteDismissedKey(inviteKey)}
        />
      ) : null}
    </div>
  )
}

// ------------------------------------------------------------- state frames

function RoomStateFrame({
  title,
  body,
  detail,
  actions,
  children,
}: {
  title: string
  body?: string
  detail?: string
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="room-state">
      <Header>
        <div className="u-row room-fixture__nav">
          <Link className="btn ghost sm" href="/rooms" prefetch={prefetchFor('/rooms')}>
            Rooms
          </Link>
        </div>
      </Header>
      <main className="room-state__stage">
        <section className="dialog__frame room-state__frame" aria-labelledby="room-state-title">
          <div className="retrobar">
            <span className="dialog__chrome-icon">
              <PixelIcon name="chats" size={15} />
              room
            </span>
            <span className="dialog__chrome" aria-hidden="true">
              <PixelIcon name="minimize" size={14} />
              <PixelIcon name="maximize" size={13} />
            </span>
          </div>
          <div className="dialog__body">
            <div className="u-stack">
              <h2 id="room-state-title">{title}</h2>
              {body ? <p>{body}</p> : null}
              {detail ? <p className="mut">{detail}</p> : null}
            </div>
            {children}
            {actions ? <div className="dialog__footer">{actions}</div> : null}
          </div>
        </section>
      </main>
    </div>
  )
}

// ---------------------------------------------------------------- messages

function IncomingMessage({
  message,
  roomType,
  onOpenMember,
}: {
  message: RoomChatMessage
  roomType: RoomType
  onOpenMember: () => void
}) {
  const labelled = roomType === 'squad'
  if (!labelled) {
    return (
      <div className="u-row room-live__msg" data-side="in" data-message-id={message.messageId}>
        <div className="room-fixture__col">
          <div className="room-fixture__bubble room-live__bubble">{message.body}</div>
        </div>
      </div>
    )
  }
  return (
    <div className="u-row room-live__msg" data-side="in" data-message-id={message.messageId}>
      <button
        type="button"
        className="room-fixture__person"
        aria-label={`${roomMemberHandle(message.sender)} — open the participant list`}
        onClick={onOpenMember}
      >
        <Avatar avatarKey={roomMemberAvatar(message.sender)} size={31} />
      </button>
      <div className="room-fixture__col">
        <small>{roomMemberLabel(message.sender)}</small>
        <div className="room-fixture__bubble room-live__bubble">{message.body}</div>
      </div>
    </div>
  )
}

function OwnMessage({
  message,
  onRetry,
  onDiscard,
}: {
  message: RoomChatMessage
  onRetry: () => void
  onDiscard: () => void
}) {
  return (
    <div
      className="u-row room-live__msg"
      data-side="out"
      data-message-id={message.messageId}
      data-status={message.status}
    >
      <div className="room-fixture__col room-live__owncol">
        <div className="room-fixture__bubble room-fixture__bubble--self room-live__bubble">
          {message.body}
        </div>
        {message.status === 'pending' ? (
          <small className="room-live__meta" role="status">
            {'Sending\u2026'}
          </small>
        ) : null}
        {message.status === 'failed' ? (
          <div className="room-live__failed" role="alert">
            <small>{roomSendErrorCopy(message.errorCode)}</small>
            {message.errorCode !== 'MESSAGE_BLOCKED' &&
            message.errorCode !== 'VALIDATION_ERROR' &&
            message.errorCode !== 'ROOM_UNAVAILABLE' ? (
              <span className="u-row room-live__failed-actions">
                <button type="button" className="btn ghost sm" onClick={onRetry}>
                  Retry
                </button>
                <button type="button" className="btn ghost sm" onClick={onDiscard}>
                  Discard
                </button>
              </span>
            ) : (
              <span className="u-row room-live__failed-actions">
                <button type="button" className="btn ghost sm" onClick={onDiscard}>
                  Discard
                </button>
              </span>
            )}
          </div>
        ) : null}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- composer

function RoomComposer({
  roomId,
  connected,
  onSend,
}: {
  roomId: string
  connected: boolean
  onSend: RoomChatState['send']
}) {
  const [draft, setDraft] = useState('')
  const [emojiOpen, setEmojiOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const typingRef = useRef({ active: false, lastSent: 0, idleTimer: 0 })

  const stopTyping = useCallback(() => {
    const t = typingRef.current
    if (t.idleTimer) {
      window.clearTimeout(t.idleTimer)
      t.idleTimer = 0
    }
    if (t.active) {
      t.active = false
      emitTyping(roomId, false)
    }
    t.lastSent = 0
  }, [roomId])

  // Leaving the page or switching rooms must never leave peers looking at a
  // stuck "is typing…" line.
  useEffect(() => stopTyping, [stopTyping])

  // A dropped socket ends typing: the server expires it anyway, and the next
  // keystroke after reconnecting starts a fresh signal.
  useEffect(() => {
    if (!connected) stopTyping()
  }, [connected, stopTyping])

  function signalTyping(value: string) {
    if (value.trim().length === 0) {
      stopTyping()
      return
    }
    const t = typingRef.current
    const nowMs = Date.now()
    if (!t.active || nowMs - t.lastSent >= ROOM_TYPING_THROTTLE_MS) {
      t.active = true
      t.lastSent = nowMs
      emitTyping(roomId, true)
    }
    if (t.idleTimer) window.clearTimeout(t.idleTimer)
    t.idleTimer = window.setTimeout(() => {
      const cur = typingRef.current
      cur.idleTimer = 0
      if (cur.active) {
        cur.active = false
        cur.lastSent = 0
        emitTyping(roomId, false)
      }
    }, 3000)
  }

  function handleChange(value: string) {
    const capped = value.slice(0, ROOM_MESSAGE_MAX_LENGTH)
    setDraft(capped)
    signalTyping(capped)
  }

  function submit() {
    if (!connected) return
    const body = draft.trim()
    if (body.length === 0) return
    stopTyping()
    setDraft('')
    setEmojiOpen(false)
    void onSend(body)
    inputRef.current?.focus()
  }

  function insertEmoji(emoji: string) {
    const input = inputRef.current
    const start = input?.selectionStart ?? draft.length
    const end = input?.selectionEnd ?? draft.length
    const next = (draft.slice(0, start) + emoji + draft.slice(end)).slice(
      0,
      ROOM_MESSAGE_MAX_LENGTH,
    )
    setDraft(next)
    signalTyping(next)
    inputRef.current?.focus()
    const caret = Math.min(start + emoji.length, next.length)
    inputRef.current?.setSelectionRange(caret, caret)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' && event.nativeEvent.isComposing) {
      event.preventDefault()
      return
    }
    if (event.key === 'Escape' && emojiOpen) {
      event.preventDefault()
      setEmojiOpen(false)
    }
  }

  function onFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submit()
  }

  const placeholder = connected ? 'Message\u2026' : 'Reconnecting\u2026'

  return (
    <div className="room-live__composerwrap" data-room-composer="true">
      {emojiOpen ? (
        <div
          className="room-live__emoji"
          role="group"
          aria-label="Emoji picker"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              setEmojiOpen(false)
              inputRef.current?.focus()
            }
          }}
        >
          {ROOM_EMOJI.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className="room-live__emoji-btn"
              aria-label={`Insert ${emoji}`}
              disabled={!connected}
              onClick={() => insertEmoji(emoji)}
            >
              {emoji}
            </button>
          ))}
        </div>
      ) : null}
      <form className="input room-live__composer" onSubmit={onFormSubmit}>
        <PixelIcon name="bubble" size={20} />
        <input
          ref={inputRef}
          className="room-live__field"
          type="text"
          name="message"
          value={draft}
          placeholder={placeholder}
          aria-label="Message"
          autoComplete="off"
          autoCapitalize="sentences"
          enterKeyHint="send"
          maxLength={ROOM_MESSAGE_MAX_LENGTH}
          disabled={!connected}
          onChange={(event) => handleChange(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => {
            if (typingRef.current.active) stopTyping()
          }}
        />
        <button
          type="button"
          className="room-live__tool"
          aria-label="Add emoji"
          aria-expanded={emojiOpen}
          disabled={!connected}
          onClick={() => setEmojiOpen((open) => !open)}
        >
          <span aria-hidden="true" className="room-live__smiley">
            {'\u263A'}
          </span>
        </button>
        <button
          type="submit"
          className="room-live__send"
          aria-label="Send message"
          disabled={!connected || draft.trim().length === 0}
        >
          <PixelIcon name="send" size={21} />
        </button>
      </form>
    </div>
  )
}
