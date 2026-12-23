'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { GAME_LABELS, type GameView } from '@getconnected/contracts'
import { Avatar } from '@/components/ui/Avatar'
import { GameInviteOverlay } from '@/components/games/GameInviteOverlay'
import { LudoBoard } from '@/components/ludo/LudoBoard'
import {
  ChatGlyph,
  CubeGlyph,
  DiceGlyph,
  LudoNav,
  LudoSeatLabels,
  SendGlyph,
  type LudoSeatLabel,
} from '@/components/ludo/LudoParts'
import { gameErrorText, useGameStore } from '@/stores/game'
import { useConnectionStore } from '@/stores/connection'
import { useMatchmakingStore } from '@/stores/matchmaking'
import { useRoomChatStore } from '@/stores/room-chat'
import { useSessionStore } from '@/stores/session'
import {
  memberRefKey,
  pendingInvitees,
  seatAccepted,
  seatLabel,
  viewerIsInvitee,
} from '@/lib/game-format'
import {
  disposeGameEngine,
  loadGameEngine,
  type GameEngineHandle,
  type GameEngineModule,
} from '@/lib/game-engines'
import { registerLudoEngine } from '@/lib/ludo-engine'
import {
  LUDO_SEAT_HEX,
  ludoCanRoll,
  ludoHintCopy,
  ludoLegalTokens,
  ludoMoveAction,
  ludoMoveHint,
  ludoRollAction,
  ludoRoomLine,
  ludoTurnText,
  readLudoSnapshot,
  type LudoSnapshot,
} from '@/lib/ludo'
import { prefetchFor } from '@/lib/navigation'
import { roomMemberAvatar } from '@/lib/room-format'
import { installSoundUnlock, setGlobalSound, unlockAudio, useSoundPrefs } from '@/lib/room-sound'

/**
 * Live Ludo screen (`/room/:id/ludo`, Phase 18 P18.04/P18.05; UI18 / screen 11).
 *
 * The board beside the chat for a real Duo or Squad Ludo game. Every value on
 * screen comes from the authoritative GameView the server pushes (`game:update`)
 * and from the room chat store; nothing is simulated:
 *
 *  - active: seat labels in the four muted seat colours (each beside the
 *    player's name, so colour is never the only cue), the approved 570px board,
 *    the turn strip with Roll dice for the seat holding the roll, legal token
 *    buttons straight from `legalActions` (keyboard, pointer and screen
 *    reader), the slim conversation column with real room chat and composer;
 *  - the lazy Babylon.js layer (`lib/engines/ludo.ts`) mounts over the board
 *    and only animates actual rolls, token moves and captures; with reduced
 *    motion, without WebGL or before the chunk arrives the same snapshot is
 *    played on the DOM board;
 *  - finished: a clear result view (headline, standings by rank, settlement,
 *    unanimous rematch through the shared lobby) that can be dismissed to a
 *    quiet "Game over" strip and shown again;
 *  - inviting (START): the consent lobby; inviting (REMATCH) keeps the result
 *    with the rematch lobby; aborted / no game / other game: honest state
 *    frames that lead back to the room.
 */

// ------------------------------------------------------------- hook helpers

function useInviteCountdown(expiresAt: number | null, serverTime: number): number | null {
  const [now, setNow] = useState<number>(() => Date.now())
  const [anchor, setAnchor] = useState<{ at: number; deadline: number } | null>(null)

  useEffect(() => {
    if (expiresAt === null) {
      setAnchor(null)
      return
    }
    setAnchor({ at: expiresAt, deadline: Date.now() + Math.max(0, expiresAt - serverTime) })
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
    // `serverTime` only anchors the first sight of this expiry.
  }, [expiresAt, serverTime])

  if (anchor === null) return null
  return Math.max(0, Math.ceil((anchor.deadline - now) / 1000))
}

// ------------------------------------------------------------- small blocks

function ConnectionNote() {
  const connectionStatus = useConnectionStore((state) => state.status)
  if (connectionStatus === 'connected') return null
  return (
    <div className="ludo-inline-note" role="status">
      <span>
        {connectionStatus === 'unavailable'
          ? 'Realtime is unavailable right now. Your game is saved; retrying\u2026'
          : 'Reconnecting\u2026 Your tokens and pending roll are saved and will resume.'}
      </span>
    </div>
  )
}

function LudoSeatList({ view }: { view: GameView }) {
  return (
    <ul className="game-seats">
      {view.seats.map((seat) => {
        const self = seat.seat === view.selfSeat
        const accepted = seatAccepted(view, seat.member)
        const declined =
          view.declinedBy !== null && memberRefKey(view.declinedBy) === memberRefKey(seat.member)
        const state = declined ? 'declined' : accepted ? 'accepted' : 'waiting'
        return (
          <li key={seat.seat} className="game-seats__row" data-seat={seat.seat} data-state={state}>
            <Avatar avatarKey={roomMemberAvatar(seat.member)} size={28} />
            <span className="game-seats__name">
              {seat.member.nickname}
              {self ? ' (you)' : ''}
            </span>
            <small>{declined ? 'Declined' : accepted ? 'Accepted' : 'Waiting'}</small>
          </li>
        )
      })}
    </ul>
  )
}

/** Consent lobby for a Ludo START invitation or a rematch (shared Phase 17 rules). */
function LudoLobby({ view }: { view: GameView }) {
  const command = useGameStore((state) => state.command)
  const pending = useGameStore((state) => state.pending)
  const feedback = useGameStore((state) => state.feedback)
  const invite = view.invite
  const seconds = useInviteCountdown(invite?.expiresAt ?? null, view.serverTime)
  if (!invite) return null

  const label = GAME_LABELS[invite.gameType]
  const own =
    view.selfSeat === null
      ? null
      : (view.seats.find((s) => s.seat === view.selfSeat)?.member ?? null)
  const inviterIsSelf = own !== null && memberRefKey(own) === memberRefKey(invite.by)
  const acceptedOwn = own !== null && invite.accepted.includes(memberRefKey(own))
  const declinedOwn =
    view.declinedBy !== null && own !== null && memberRefKey(view.declinedBy) === memberRefKey(own)
  const canAnswer = !inviterIsSelf && !acceptedOwn && !declinedOwn
  const waitingFor = pendingInvitees(view)
  const isRematch = invite.kind === 'REMATCH'
  const heading = isRematch
    ? `${invite.by.nickname} wants a rematch of ${label}.`
    : view.roomType === 'squad'
      ? `${invite.by.nickname} invited the room to play ${label}.`
      : `${invite.by.nickname} invited you to play ${label}.`

  return (
    <div className="game-lobby" data-game-lobby={invite.kind}>
      <p className="game-lobby__title">
        <b>{heading}</b>
      </p>
      <LudoSeatList view={view} />
      <p className="mut game-lobby__wait" role="status">
        {declinedOwn
          ? 'You declined. The invitation closes shortly.'
          : waitingFor.length === 0
            ? 'Everyone accepted. Starting\u2026'
            : `Waiting for ${waitingFor.join(', ')} to accept. Starting needs every player to agree.`}
      </p>
      {seconds !== null ? (
        <small className="game-lobby__timer">
          {seconds > 0
            ? `Invitation expires in ${seconds}s`
            : 'Invitation expired \u2014 closing\u2026'}
        </small>
      ) : null}
      {canAnswer ? (
        <div className="game-lobby__actions u-row u-wrap">
          <button
            type="button"
            className="btn main"
            disabled={pending !== null}
            aria-busy={pending === 'ACCEPT' || undefined}
            onClick={() => void command({ roomId: view.roomId, command: 'ACCEPT' })}
          >
            {pending === 'ACCEPT' ? 'Accepting\u2026' : isRematch ? 'Accept rematch' : 'Accept'}
          </button>
          <button
            type="button"
            className="btn ghost"
            disabled={pending !== null}
            aria-busy={pending === 'DECLINE' || undefined}
            onClick={() => void command({ roomId: view.roomId, command: 'DECLINE' })}
          >
            {pending === 'DECLINE' ? 'Declining\u2026' : 'Decline'}
          </button>
        </div>
      ) : inviterIsSelf || acceptedOwn ? (
        <div className="game-lobby__actions u-row u-wrap">
          <button
            type="button"
            className="btn ghost"
            disabled={pending !== null}
            aria-busy={pending === 'CANCEL' || undefined}
            onClick={() => void command({ roomId: view.roomId, command: 'CANCEL' })}
          >
            {pending === 'CANCEL'
              ? 'Cancelling\u2026'
              : isRematch
                ? 'Cancel rematch'
                : 'Cancel invitation'}
          </button>
        </div>
      ) : null}
      {feedback ? (
        <p className="ludo-inline-note" data-tone="error" role="alert">
          {feedback}
        </p>
      ) : null}
    </div>
  )
}

/** Dismissible result view: ranking, settlement and the unanimous rematch vote. */
function LudoResult({
  view,
  onDismiss,
  onChooseAnother,
}: {
  view: GameView
  onDismiss: () => void
  onChooseAnother: () => void
}) {
  const command = useGameStore((state) => state.command)
  const pending = useGameStore((state) => state.pending)
  const outcome = view.outcome
  if (!outcome) return null

  const rematchOpen = view.phase === 'inviting' && view.invite?.kind === 'REMATCH'
  const selfWon = view.selfSeat !== null && outcome.winners.includes(view.selfSeat)
  const winnerNames = outcome.winners.map((seat) => seatLabel(view, seat)).join(' & ')
  const ownSeat =
    view.selfSeat === null
      ? null
      : (view.seats.find((s) => s.seat === view.selfSeat)?.member ?? null)
  const guestViewer = ownSeat?.kind === 'guest'
  const headline =
    outcome.status === 'ABORTED'
      ? 'Game ended early'
      : selfWon
        ? 'You won!'
        : winnerNames
          ? `${winnerNames} won.`
          : 'Game over.'
  const standings = [...outcome.standings].sort(
    (a, b) => (a.rank ?? 9) - (b.rank ?? 9) || a.seat - b.seat,
  )
  const reasonLabel = outcome.reason.replace(/_/g, ' ')
  const rematchHint = 'A rematch starts only when everyone in the room agrees.'.replace(
    'everyone in the room agrees',
    view.roomType === 'duo' ? 'you both agree' : 'all four players agree',
  )

  return (
    <div
      className="ludo-result"
      data-ludo-result={outcome.status}
      data-self-won={selfWon ? 'true' : 'false'}
    >
      <h3 className="ludo-result__headline">{headline}</h3>
      <small className="ludo-result__reason">{reasonLabel}</small>
      {outcome.status !== 'ABORTED' ? (
        <ol className="ludo-standings" aria-label="Final ranking">
          {standings.map((standing) => (
            <li key={standing.seat} className="ludo-standings__row" data-outcome={standing.outcome}>
              <span
                className="ludo-standings__rank"
                aria-label={`Rank ${standing.rank ?? '\u2013'}`}
              >
                {standing.rank ?? '\u2013'}
              </span>
              <span className="ludo-standings__name">{seatLabel(view, standing.seat)}</span>
              <small>
                {standing.outcome === 'WIN' ? 'Win' : standing.outcome === 'DRAW' ? 'Draw' : 'Loss'}
              </small>
            </li>
          ))}
        </ol>
      ) : null}
      <p className="mut">
        {outcome.status === 'ABORTED'
          ? 'An aborted game does not change anyone\u2019s record.'
          : outcome.settled
            ? guestViewer
              ? 'Result recorded for this room. Guest games are not saved to a profile.'
              : 'Result saved to your record once.'
            : 'Saving the result\u2026'}
      </p>
      {rematchOpen ? (
        <LudoLobby view={view} />
      ) : view.phase === 'finished' ? (
        <>
          <div className="ludo-frame__actions">
            <button
              type="button"
              className="btn main"
              disabled={pending !== null}
              aria-busy={pending === 'REMATCH' || undefined}
              onClick={() => void command({ roomId: view.roomId, command: 'REMATCH' })}
            >
              {pending === 'REMATCH' ? 'Asking\u2026' : 'Rematch'}
            </button>
            <button type="button" className="btn ghost" onClick={onChooseAnother}>
              Choose another game
            </button>
            <button type="button" className="btn ghost" onClick={onDismiss}>
              Dismiss result
            </button>
          </div>
          <small>{rematchHint}</small>
        </>
      ) : null}
      {view.declinedBy && view.phase === 'finished' ? (
        <p className="mut" role="status">
          {`${view.declinedBy.nickname} declined the rematch.`}
        </p>
      ) : null}
    </div>
  )
}

// ------------------------------------------------------------- state frames

function LudoStateFrame({
  roomId,
  state,
  title,
  body,
  children,
  sound,
}: {
  roomId: string
  state: string
  title: string
  body?: string
  children?: React.ReactNode
  sound?: { readonly on: boolean; readonly onToggle: () => void }
}) {
  return (
    <div
      className="room-fixture ludo-fixture ludo-state"
      data-fixture-kind="ludo"
      data-ludo-state={state}
      data-room-id={roomId}
    >
      <LudoNav roomHref={`/room/${encodeURIComponent(roomId)}`} sound={sound} />
      <main className="ludo-frame">
        <h2>{title}</h2>
        {body ? <p>{body}</p> : null}
        {children}
      </main>
    </div>
  )
}

// ------------------------------------------------------------------ screen

export function LudoLive({ roomId }: { roomId: string }) {
  const router = useRouter()
  const hydrate = useSessionStore((state) => state.hydrate)
  const sessionStatus = useSessionStore((state) => state.status)
  const role = useSessionStore((state) => state.session.role)
  const connectionStatus = useConnectionStore((state) => state.status)

  const mmSnapshot = useMatchmakingStore((state) => state.snapshot)
  const mmPending = useMatchmakingStore((state) => state.pending)
  const mmSync = useMatchmakingStore((state) => state.sync)

  const room = useRoomChatStore((state) => state.room)
  const self = useRoomChatStore((state) => state.self)
  const messages = useRoomChatStore((state) => state.messages)
  const ended = useRoomChatStore((state) => state.ended)
  const storedRoomId = useRoomChatStore((state) => state.roomId)
  const syncing = useRoomChatStore((state) => state.syncing)
  const syncError = useRoomChatStore((state) => state.error)
  const chatSync = useRoomChatStore((state) => state.sync)
  const chatSend = useRoomChatStore((state) => state.send)
  const chatSetSound = useRoomChatStore((state) => state.setSoundOn)
  const markRead = useRoomChatStore((state) => state.markRead)

  const storedGameView = useGameStore((state) => state.view)
  const gameView = storedGameView && storedGameView.roomId === roomId ? storedGameView : null
  const gameSyncing = useGameStore((state) => state.syncing)
  const gameError = useGameStore((state) => state.error)
  const gameSync = useGameStore((state) => state.sync)
  const gameAction = useGameStore((state) => state.action)
  const gamePending = useGameStore((state) => state.pending)
  const actionPending = useGameStore((state) => state.actionPending)
  const gameFeedback = useGameStore((state) => state.feedback)
  const clearGameFeedback = useGameStore((state) => state.clearFeedback)

  const soundPrefs = useSoundPrefs()
  const soundOn = soundPrefs.global
  const soundOnRef = useRef(soundOn)
  soundOnRef.current = soundOn

  const [draft, setDraft] = useState('')
  const [inviteDismissedKey, setInviteDismissedKey] = useState<string | null>(null)
  const [dismissedResultKey, setDismissedResultKey] = useState<string | null>(null)
  const logRef = useRef<HTMLDivElement>(null)

  function toggleSound(next: boolean) {
    chatSetSound(next)
    setGlobalSound(next)
    if (next) unlockAudio()
  }

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  useEffect(() => installSoundUnlock(), [])

  const live = sessionStatus === 'ready' && role !== 'anonymous'
  const liveRoomId =
    mmSnapshot?.state === 'in_room' && mmSnapshot.room ? mmSnapshot.room.roomId : null
  const inThisRoom = liveRoomId === roomId
  const roomData = room && storedRoomId === roomId ? room : null
  const selfView = storedRoomId === roomId ? self : null
  const currentEnded = ended && (ended.roomId === roomId || roomData !== null) ? ended : null

  // Ask the server for the caller's real room state on mount and after every
  // reconnect; another room is the one the server has this caller in, so follow it.
  useEffect(() => {
    if (!live) return
    void mmSync()
  }, [live, connectionStatus, mmSync])

  useEffect(() => {
    if (!live || currentEnded) return
    if (liveRoomId && liveRoomId !== roomId) {
      router.replace(`/room/${encodeURIComponent(liveRoomId)}/ludo`)
    }
  }, [live, liveRoomId, roomId, router, currentEnded])

  useEffect(() => {
    if (!live || !inThisRoom || currentEnded) return
    void chatSync(roomId)
  }, [live, inThisRoom, currentEnded, roomId, connectionStatus, chatSync])

  useEffect(() => {
    if (!live || !inThisRoom || currentEnded) return
    void gameSync(roomId)
  }, [live, inThisRoom, currentEnded, roomId, connectionStatus, gameSync])

  // `M` mutes or unmutes every sound while the board is open (ignored while typing).
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'm' && event.key !== 'M') return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return
        }
      }
      const next = !soundOnRef.current
      chatSetSound(next)
      setGlobalSound(next)
      if (next) unlockAudio()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [chatSetSound])

  // Mark delivered messages as read while the conversation is on screen.
  useEffect(() => {
    if (roomData && messages.length > 0) markRead()
  }, [roomData, messages, markRead])

  useEffect(() => {
    const node = logRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [messages.length])

  // ------------------------------------------------ authoritative Ludo view

  const rawSnapshot = gameView?.snapshot ?? null
  const ludoSnapshot = useMemo(() => readLudoSnapshot(rawSnapshot), [rawSnapshot])

  const activeLudo =
    gameView !== null && gameView.phase === 'active' && gameView.gameType === 'LUDO'
  // Any view that belongs to the Ludo screen: the live game, the result /
  // rematch vote, and a START invitation (including one for another game,
  // which gets its own "deciding on another game" frame below).
  const liveStanding =
    activeLudo ||
    (gameView !== null && gameView.phase === 'finished' && gameView.gameType === 'LUDO') ||
    (gameView !== null &&
      gameView.phase === 'inviting' &&
      (gameView.invite?.kind === 'START' ||
        (gameView.invite?.kind === 'REMATCH' && gameView.invite.gameType === 'LUDO'))) ||
    (gameView !== null && gameView.phase === 'aborted' && gameView.gameType === 'LUDO')

  // ------------------------------------------------ lazy Babylon.js overlay

  const hostRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<GameEngineHandle | null>(null)
  const engineModuleRef = useRef<GameEngineModule | null>(null)
  const rawSnapshotRef = useRef<Record<string, unknown> | null>(rawSnapshot)
  rawSnapshotRef.current = rawSnapshot
  const selfSeatRef = useRef<number | null>(gameView?.selfSeat ?? null)
  selfSeatRef.current = gameView?.selfSeat ?? null
  const [engineState, setEngineState] = useState<'off' | 'on' | 'unavailable'>('off')

  const engineGameId = liveStanding ? (gameView?.gameId ?? null) : null
  const enginePhase = gameView?.phase ?? null

  useEffect(() => {
    if (!engineGameId || !hostRef.current || enginePhase !== 'active') {
      setEngineState('off')
      return
    }
    const host = hostRef.current
    let cancelled = false
    let unavailable = false
    registerLudoEngine()
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    void loadGameEngine('LUDO').then(async (engine) => {
      if (cancelled || !engine) return
      try {
        const handle = await engine.mount(host, {
          gameType: 'LUDO',
          gameId: engineGameId,
          seat: selfSeatRef.current,
          reducedMotion,
          onIntent: () => undefined,
          onUnavailable: () => {
            unavailable = true
            if (!cancelled) setEngineState('unavailable')
          },
        })
        if (cancelled || unavailable) {
          disposeGameEngine(handle)
          return
        }
        engineRef.current = handle
        engineModuleRef.current = engine
        setEngineState('on')
        const latest = rawSnapshotRef.current
        if (latest) engineModuleRef.current.update?.(latest)
      } catch {
        if (!cancelled) setEngineState('unavailable')
      }
    })
    return () => {
      cancelled = true
      disposeGameEngine(engineRef.current)
      engineRef.current = null
      engineModuleRef.current = null
      setEngineState('off')
    }
  }, [engineGameId, enginePhase])

  // Push newer snapshots into the running scene without remounting it.
  useEffect(() => {
    if (engineState !== 'on' || !rawSnapshot) return
    engineModuleRef.current?.update?.(rawSnapshot)
  }, [rawSnapshot, engineState])

  // ------------------------------------------------------------ intentions

  const onRoll = useCallback(() => {
    if (!gameView || gameView.phase !== 'active' || !gameView.gameId || actionPending) return
    clearGameFeedback()
    void gameAction({
      roomId,
      gameId: gameView.gameId,
      version: gameView.version,
      action: ludoRollAction(),
    })
  }, [actionPending, clearGameFeedback, gameAction, gameView, roomId])

  const onMove = useCallback(
    (token: number) => {
      if (!gameView || gameView.phase !== 'active' || !gameView.gameId || actionPending) return
      clearGameFeedback()
      void gameAction({
        roomId,
        gameId: gameView.gameId,
        version: gameView.version,
        action: ludoMoveAction(token),
      })
    },
    [actionPending, clearGameFeedback, gameAction, gameView, roomId],
  )

  // ------------------------------------------------------------ simple states

  const roomHref = `/room/${encodeURIComponent(roomId)}`
  const sound = { on: soundOn, onToggle: () => toggleSound(!soundOn) }

  if (sessionStatus !== 'ready') {
    return (
      <LudoStateFrame roomId={roomId} state="loading" title="Opening the Ludo board">
        <p role="status" className="mut">
          {'Checking your session\u2026'}
        </p>
      </LudoStateFrame>
    )
  }

  if (role === 'anonymous') {
    return (
      <LudoStateFrame
        roomId={roomId}
        state="anonymous"
        title="The Ludo board needs a nickname"
        body="Ludo opens beside the chat of a live Duo or Squad room. Continue as a guest with a nickname, log in, or create an account to join a room."
      >
        <div className="ludo-frame__actions">
          <Link className="btn main" href="/guest" prefetch={prefetchFor('/guest')}>
            Continue as a guest
          </Link>
          <Link className="btn ghost" href="/login" prefetch={prefetchFor('/login')}>
            Log in
          </Link>
          <Link className="btn ghost" href="/signup" prefetch={prefetchFor('/signup')}>
            Sign up
          </Link>
        </div>
      </LudoStateFrame>
    )
  }

  if (currentEnded) {
    return (
      <LudoStateFrame
        roomId={roomId}
        state="ended"
        title="This room has ended"
        body="The board closed with the room. Nothing more happens here; find another room to keep playing."
      >
        <div className="ludo-frame__actions">
          <Link className="btn main" href="/rooms" prefetch={prefetchFor('/rooms')}>
            Find another room
          </Link>
          <Link className="btn ghost" href="/" prefetch={prefetchFor('/')}>
            Exit to home
          </Link>
        </div>
      </LudoStateFrame>
    )
  }

  if (!inThisRoom || !roomData) {
    const checking =
      mmSnapshot === null ||
      (mmPending === 'sync' && mmPending !== null && syncError === null && syncing) ||
      (liveRoomId === roomId && !roomData && syncError === null)
    if (checking && (mmSnapshot === null || liveRoomId === roomId || syncing)) {
      return (
        <LudoStateFrame roomId={roomId} state="loading" title="Opening the Ludo board">
          <p role="status" className="mut">
            {'Looking for your room\u2026'}
          </p>
        </LudoStateFrame>
      )
    }
    if (live && !liveRoomId && mmSnapshot !== null) {
      return (
        <LudoStateFrame
          roomId={roomId}
          state="not-in-room"
          title={'You\u2019re not in this room'}
          body="Ludo opens beside the chat of a live Duo or Squad room. Join a room first, then invite the room to play from the gamepad in the chat rail."
        >
          <div className="ludo-frame__actions">
            <Link className="btn main" href="/rooms" prefetch={prefetchFor('/rooms')}>
              Find a room
            </Link>
            <Link className="btn ghost" href={roomHref} prefetch={prefetchFor(roomHref)}>
              Open the room
            </Link>
          </div>
        </LudoStateFrame>
      )
    }
    return (
      <LudoStateFrame roomId={roomId} state="loading" title="Opening the Ludo board">
        <p role="status" className="mut">
          {'Looking for your room\u2026'}
        </p>
      </LudoStateFrame>
    )
  }

  // ------------------------------------------------------ conversation column

  const chatDisabled = currentEnded !== null || selfView === null
  const canSend = !chatDisabled && draft.trim().length > 0

  async function submitChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = draft.trim()
    if (!body || chatDisabled) return
    setDraft('')
    await chatSend(body)
  }

  const roomType = roomData.roomType

  function conversationColumn(hint: string) {
    return (
      <div className="ludo-side" data-ludo-side="true">
        <div className="ludo-side__titles">
          <h2>Ludo</h2>
          <small>{ludoRoomLine(roomType)}</small>
        </div>
        <p className="ludo-side__hint">{hint}</p>
        <div className="ludo-side__spacer" aria-hidden="true" />
        <div className="ludo-side__line" />

        <div className="ludo-chat" data-ludo-chat="true">
          <div className="ludo-between ludo-chat__head">
            <h3>Chat</h3>
            <ChatGlyph />
          </div>
          <div
            className="ludo-chat__log ludo-chat__log--live"
            role="log"
            aria-label="Game chat"
            ref={logRef}
          >
            {messages.length === 0 ? (
              <p className="mut">Say hello while you play.</p>
            ) : (
              messages.map((message) => {
                const mine = message.mine
                return (
                  <div
                    key={message.clientKey}
                    className="ludo-msg"
                    data-side={mine ? 'out' : 'in'}
                    data-pending={message.status === 'pending' ? 'true' : undefined}
                    data-failed={message.status === 'failed' ? 'true' : undefined}
                    data-message-id={message.messageId}
                  >
                    <Avatar avatarKey={roomMemberAvatar(message.sender)} size={28} />
                    <small>{mine ? 'You' : message.sender.nickname}</small>
                    <span className="ludo-msg__body">
                      {message.body}
                      {message.status === 'failed' ? (
                        <small className="mut">{' \u00b7 Not sent'}</small>
                      ) : null}
                    </span>
                  </div>
                )
              })
            )}
          </div>
          <form className="input ludo-composer" onSubmit={(event) => void submitChat(event)}>
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={'Message\u2026'}
              aria-label="Message"
              disabled={chatDisabled}
              autoComplete="off"
              maxLength={500}
            />
            <button
              type="submit"
              className="ludo-composer__send"
              aria-label="Send message"
              disabled={!canSend}
            >
              <SendGlyph />
            </button>
          </form>
        </div>
      </div>
    )
  }

  // --------------------------------------------------------- no active Ludo

  if (!gameView || !liveStanding || (activeLudo && !ludoSnapshot && !gameSyncing)) {
    if (gameSyncing || (gameView === null && gameError === null)) {
      return (
        <LudoStateFrame roomId={roomId} state="loading" title="Ludo" sound={sound}>
          <p role="status" className="mut">
            {'Checking for a Ludo game\u2026'}
          </p>
        </LudoStateFrame>
      )
    }
    if (gameError) {
      return (
        <LudoStateFrame
          roomId={roomId}
          state="error"
          title={'Can\u2019t reach the game right now'}
          sound={sound}
        >
          <p className="mut">{gameErrorText(gameError)}</p>
          <div className="ludo-frame__actions">
            <button type="button" className="btn main" onClick={() => void gameSync(roomId)}>
              Retry
            </button>
            <Link className="btn ghost" href={roomHref} prefetch={prefetchFor(roomHref)}>
              Back to chat
            </Link>
          </div>
        </LudoStateFrame>
      )
    }
    const otherGame = gameView?.phase === 'active' && gameView.gameType !== 'LUDO'
    return (
      <LudoStateFrame
        roomId={roomId}
        state="no-game"
        title={otherGame ? 'This room is playing another game' : 'No Ludo game is running here yet'}
        body={
          otherGame
            ? 'The room\u2019s current game is on the room screen, beside the chat.'
            : 'Open the gamepad in the room\u2019s chat rail and invite the room to Ludo. The board opens here as soon as everyone agrees.'
        }
        sound={sound}
      >
        <div className="ludo-frame__actions">
          <Link className="btn main" href={roomHref} prefetch={prefetchFor(roomHref)}>
            {otherGame ? 'Open the room\u2019s game' : 'Back to room'}
          </Link>
          <Link className="btn ghost" href="/games" prefetch={prefetchFor('/games')}>
            About games
          </Link>
        </div>
      </LudoStateFrame>
    )
  }

  // ------------------------------------------------------------ invite overlay

  const inviteKey = gameView.invite
    ? `${gameView.invite.createdAt}:${gameView.invite.kind}:${gameView.invite.gameType}:${gameView.invite.by.nickname}`
    : null
  const showInviteOverlay =
    gameView.phase === 'inviting' &&
    gameView.invite?.kind === 'START' &&
    gameView.invite.gameType === 'LUDO' &&
    viewerIsInvitee(gameView) &&
    inviteKey !== null &&
    inviteDismissedKey !== inviteKey
  const inviteBusy: 'accept' | 'decline' | null =
    gamePending === 'ACCEPT' ? 'accept' : gamePending === 'DECLINE' ? 'decline' : null

  const inviteOverlay =
    showInviteOverlay && gameView.invite && inviteKey !== null ? (
      <GameInviteOverlay
        inviterName={gameView.invite.by.nickname}
        gameType={gameView.invite.gameType}
        variant="live"
        busy={inviteBusy}
        message={gamePending === null ? gameFeedback : null}
        onAccept={() => {
          clearGameFeedback()
          void useGameStore.getState().command({ roomId, command: 'ACCEPT' })
        }}
        onDecline={() => {
          clearGameFeedback()
          void useGameStore.getState().command({ roomId, command: 'DECLINE' })
        }}
        onDismiss={() => setInviteDismissedKey(inviteKey)}
      />
    ) : null

  // --------------------------------------------------------- inviting (START)

  if (gameView.phase === 'inviting' && gameView.invite?.kind === 'START') {
    if (gameView.invite.gameType !== 'LUDO') {
      return (
        <LudoStateFrame
          roomId={roomId}
          state="no-game"
          title="No Ludo game is running here yet"
          body="This room is deciding on another game. Open the room screen to see it beside the chat."
          sound={sound}
        >
          <div className="ludo-frame__actions">
            <Link className="btn main" href={roomHref} prefetch={prefetchFor(roomHref)}>
              Back to room
            </Link>
          </div>
        </LudoStateFrame>
      )
    }
    return (
      <div
        className="room-fixture ludo-fixture ludo-state"
        data-fixture-kind="ludo"
        data-ludo-state="inviting"
        data-room-id={roomId}
      >
        <LudoNav roomHref={roomHref} sound={sound} />
        <main className="ludo-frame">
          <div className="ludo-side__titles">
            <h2>Ludo</h2>
            <small>{ludoRoomLine(roomData.roomType)}</small>
          </div>
          <p className="mut">
            Everyone in the room has to agree before the board opens. Your chat stays open.
          </p>
          <ConnectionNote />
          <LudoLobby view={gameView} />
          <div className="ludo-frame__actions">
            <Link className="btn ghost" href={roomHref} prefetch={prefetchFor(roomHref)}>
              Back to chat
            </Link>
          </div>
        </main>
        {inviteOverlay}
      </div>
    )
  }

  // --------------------------------------------------------- aborted / other

  if (gameView.phase === 'aborted' && gameView.gameType === 'LUDO') {
    return (
      <LudoStateFrame
        roomId={roomId}
        state="aborted"
        title="This Ludo game ended early"
        body="Nothing was saved and no statistics changed. You can invite the room to a fresh game from the room screen."
        sound={sound}
      >
        <div className="ludo-frame__actions">
          <Link className="btn main" href={roomHref} prefetch={prefetchFor(roomHref)}>
            Back to room
          </Link>
        </div>
      </LudoStateFrame>
    )
  }

  // ------------------------------------------- active / finished / rematch vote
  // From here the room's game is Ludo. A finished view without its final board
  // snapshot (very old state) still shows the result.

  const finishedView = gameView.phase === 'finished' || gameView.invite?.kind === 'REMATCH'
  if (activeLudo && !ludoSnapshot) {
    return (
      <LudoStateFrame roomId={roomId} state="loading" title="Ludo" sound={sound}>
        <p role="status" className="mut">
          {'Setting up the board\u2026'}
        </p>
      </LudoStateFrame>
    )
  }

  const snapshot: LudoSnapshot | null = ludoSnapshot
  const resultKey =
    gameView.gameId && gameView.outcome ? `${gameView.gameId}:${gameView.outcome.endedAt}` : null
  const resultDismissed =
    finishedView && !activeLudo && resultKey !== null && dismissedResultKey === resultKey

  if (!snapshot) {
    // Finished without a snapshot: show the result alone in the conversation column.
    return (
      <div
        className="room-fixture ludo-fixture"
        data-fixture-kind="ludo"
        data-ludo-state="finished"
        data-room-id={roomId}
      >
        <LudoNav roomHref={roomHref} sound={sound} />
        <main className="ludo-frame">
          <LudoResult
            view={gameView}
            onDismiss={() => setDismissedResultKey(resultKey)}
            onChooseAnother={() => router.push(roomHref)}
          />
        </main>
      </div>
    )
  }

  const selfSeat = gameView.selfSeat
  const legalTokens = activeLudo ? ludoLegalTokens(gameView) : []
  const canRoll = activeLudo && ludoCanRoll(gameView)
  const awaitingMoveForSelf =
    activeLudo && snapshot.phase === 'awaiting_move' && legalTokens.length > 0
  const last = snapshot.lastAction
  const lastRollDie = last && last.type === 'ROLL' && typeof last.die === 'number' ? last.die : null
  const showDieBadge =
    lastRollDie !== null && (snapshot.phase === 'awaiting_move' || last?.forfeited === true)

  const seatLabels: LudoSeatLabel[] = gameView.seats
    .slice()
    .sort((a, b) => a.seat - b.seat)
    .map((entry) => {
      const colour = snapshot.colours[entry.seat]
      const rankIndex = snapshot.ranked.indexOf(entry.seat)
      return {
        seat: entry.seat,
        label: entry.seat === selfSeat ? 'You' : entry.member.nickname,
        hex: colour ? LUDO_SEAT_HEX[colour] : 'var(--m)',
        turn: activeLudo && snapshot.turnSeat === entry.seat,
        finished: rankIndex >= 0,
        rank: rankIndex >= 0 ? rankIndex + 1 : null,
      }
    })

  let turnCopy: string
  if (activeLudo) {
    if (awaitingMoveForSelf) turnCopy = 'Your turn'
    else if (snapshot.phase === 'awaiting_move') turnCopy = 'Waiting'
    else if (canRoll) turnCopy = 'Your turn'
    else turnCopy = 'Waiting'
  } else if (resultDismissed) {
    const winners = gameView.outcome?.winners ?? []
    turnCopy =
      winners.length > 0
        ? `${winners.map((seat) => seatLabel(gameView, seat)).join(' & ')} won.`
        : 'Game over.'
  } else {
    turnCopy = 'Game over'
  }

  const waitingName = snapshot.turnSeat !== null ? seatLabel(gameView, snapshot.turnSeat) : null
  const turnVisible =
    activeLudo && !canRoll && !awaitingMoveForSelf && waitingName
      ? `Waiting for ${waitingName}\u2026`
      : turnCopy
  const turnScreenReader = activeLudo
    ? ludoTurnText(gameView, snapshot)
    : resultDismissed
      ? turnCopy
      : 'Game over'

  const moveHints = awaitingMoveForSelf
    ? legalTokens.map((token) => ({ token, hint: ludoMoveHint(snapshot, selfSeat ?? 0, token) }))
    : []

  const hint =
    finishedView && !resultDismissed
      ? ludoHintCopy(snapshot, roomData.roomType)
      : ludoHintCopy(activeLudo ? snapshot : null, roomData.roomType)

  const resultActions =
    finishedView && gameView.outcome ? (
      <LudoResult
        view={gameView}
        onDismiss={() => setDismissedResultKey(resultKey)}
        onChooseAnother={() => router.push(roomHref)}
      />
    ) : null

  return (
    <div
      className="room-fixture ludo-fixture"
      data-fixture-kind="ludo"
      data-ludo-live="true"
      data-ludo-state={activeLudo ? 'active' : 'finished'}
      data-ludo-phase={gameView.phase}
      data-ludo-game-id={gameView.gameId ?? undefined}
      data-ludo-engine={engineState}
      data-room-id={roomId}
    >
      <LudoNav roomHref={roomHref} sound={sound} />
      <main className="ludo-page">
        <div className="ludo-grid">
          <div className="ludo-main">
            <LudoSeatLabels seats={seatLabels} />
            <LudoBoard
              snapshot={snapshot}
              legalTokens={legalTokens}
              selfSeat={selfSeat}
              onMove={onMove}
              busy={actionPending}
              readOnly={!activeLudo}
              overlay={<div ref={hostRef} className="ludo-engine-host" />}
            />
            <div className="ludo-foot">
              <div className="ludo-foot__status">
                <span
                  className="ludo-turn"
                  role="status"
                  aria-live="polite"
                  data-ludo-turn="true"
                  data-self={activeLudo && (canRoll || awaitingMoveForSelf) ? 'true' : undefined}
                >
                  <CubeGlyph />
                  <span aria-hidden="true">{turnVisible}</span>
                  {showDieBadge && lastRollDie !== null ? (
                    <span className="ludo-turn__die" data-ludo-die={lastRollDie}>
                      <span className="sr-only">{'Die: '}</span>
                      {lastRollDie}
                    </span>
                  ) : null}
                  <span className="sr-only">{turnScreenReader}</span>
                </span>
                {moveHints.length > 0 ? (
                  <div className="ludo-movelist" role="group" aria-label="Your token moves">
                    {moveHints.map(({ token, hint: moveHint }) => (
                      <button
                        key={token}
                        type="button"
                        className="ludo-movelist__btn"
                        data-ludo-move={token}
                        disabled={actionPending}
                        aria-label={moveHint.label}
                        onClick={() => onMove(token)}
                      >
                        {`Token ${token + 1}`}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              {canRoll ? (
                <button
                  type="button"
                  className="btn main"
                  data-ludo-roll="true"
                  disabled={actionPending}
                  aria-busy={actionPending || undefined}
                  onClick={onRoll}
                >
                  <DiceGlyph />
                  Roll dice
                </button>
              ) : finishedView && !resultDismissed ? null : resultDismissed ? (
                <button
                  type="button"
                  className="btn ghost sm"
                  data-ludo-show-result="true"
                  onClick={() => setDismissedResultKey(null)}
                >
                  Show result
                </button>
              ) : null}
            </div>
            {!resultDismissed ? (
              <>
                <ConnectionNote />
                {gameFeedback && activeLudo ? (
                  <p className="ludo-inline-note" data-tone="error" role="alert">
                    {gameFeedback}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>

          <div className="ludo-col ludo-side-wrap">
            {resultActions && !resultDismissed ? (
              <>
                {resultActions}
                <div className="ludo-side__line" />
              </>
            ) : null}
            {resultDismissed ? (
              <div className="ludo-between" data-ludo-result-dismissed="true">
                <small>Result dismissed.</small>
              </div>
            ) : null}
            {conversationBody(hint)}
          </div>
        </div>
      </main>
      {inviteOverlay}
    </div>
  )

  function conversationBody(hintCopy: string) {
    return conversationColumn(hintCopy)
  }
}
