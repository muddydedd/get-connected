'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  chessTimeControlLabel,
  type ChessColour,
  type ChessPromotion,
  type ChessSnapshot,
  type GameTimeControl,
  type GameView,
} from '@getconnected/contracts'
import { Avatar } from '@/components/ui/Avatar'
import { Dialog } from '@/components/ui/Dialog'
import { GameInviteOverlay } from '@/components/games/GameInviteOverlay'
import { ChatGlyph, SendGlyph } from '@/components/ludo/LudoParts'
import { ChessBoard } from '@/components/chess/ChessBoard'
import {
  ChessNav,
  ChessPlayerStrip,
  ChessTimeControlPicker,
  FlagGlyph,
  HandGlyph,
  RotateGlyph,
} from '@/components/chess/ChessParts'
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
import { registerChessEngine } from '@/lib/chess-engine'
import {
  chessCapturedBy,
  chessClockRemaining,
  chessDrawAction,
  chessEndingLabel,
  chessFinishedText,
  chessLegalMoves,
  chessMoveAction,
  chessOffersAction,
  chessRunningColour,
  chessSeatName,
  chessStatusText,
  chessTimeControlForId,
  chessTimeControlId,
  formatChessClock,
  formatChessHistory,
  formatChessPairs,
  readChessSnapshot,
} from '@/lib/chess'
import { prefetchFor } from '@/lib/navigation'
import { roomMemberAvatar } from '@/lib/room-format'
import { installSoundUnlock, setGlobalSound, unlockAudio, useSoundPrefs } from '@/lib/room-sound'

/**
 * Live Chess screen (`/room/:id/chess`, Phase 19 P19.04/P19.05; UI19 / screen 12).
 *
 * The board beside the chat for a real Duo Chess game. Every value on screen
 * comes from the authoritative GameView the server pushes (`game:update`) and
 * from the room chat store; nothing is simulated:
 *
 *  - active: Black's strip above the approved 576px board and White's below
 *    it (rotated when the viewer plays Black, or flipped on demand), each with
 *    its server-owned clock (`04:42`, `04:38`, derived from `serverTime` and
 *    never from device wall time), captured pieces and live turn tag; the
 *    right column with the title and agreed time control, status line, last
 *    move pairs plus the full history, Offer draw / Resign (with a confirm
 *    dialog) and the draw-offer response, real room chat and composer;
 *  - the board itself draws only the public snapshot; legal highlights come
 *    straight from `legalActions`, and every tap, drag or key press sends a
 *    MOVE intention (`from`, `to`, `promotion`);
 *  - the lazy Three.js layer (`lib/engines/chess.ts`) mounts over the board
 *    and draws one raised move slab for an actual accepted move; at rest, with
 *    reduced motion or without WebGL the flat DOM board is the whole game;
 *  - finished: result (headline, reason, standings, settlement), a
 *    time-control choice and the unanimous rematch lobby;
 *  - inviting / aborted / other game / not in room: honest state frames.
 */

type GameCommandFn = (input: {
  roomId: string
  command: 'REMATCH' | 'RESIGN' | 'ACCEPT' | 'DECLINE' | 'CANCEL'
  timeControl?: GameTimeControl | null
}) => Promise<{ ok: boolean }>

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

/**
 * Server-aligned "now": anchored once per `serverTime` and advanced by the
 * local monotonic interval only for display. The server still owns every
 * deadline; this can lag by at most one tick and never grants extra time.
 */
function useServerNow(serverTime: number | null, ticking: boolean): number {
  const [now, setNow] = useState<number>(() => Date.now())
  const [anchor, setAnchor] = useState<{ serverTime: number; clientTime: number } | null>(null)

  useEffect(() => {
    if (serverTime === null) {
      setAnchor(null)
      return
    }
    const at = Date.now()
    setAnchor({ serverTime, clientTime: at })
    setNow(at)
  }, [serverTime])

  useEffect(() => {
    if (!ticking) return
    const timer = window.setInterval(() => setNow(Date.now()), 100)
    return () => window.clearInterval(timer)
  }, [ticking])

  if (!anchor) return serverTime ?? Date.now()
  return anchor.serverTime + Math.max(0, now - anchor.clientTime)
}

function clockTimeControl(snapshot: ChessSnapshot | null): GameTimeControl | null {
  if (!snapshot?.clock) return null
  return {
    initialSeconds: Math.round(snapshot.clock.initialMs / 1000),
    incrementSeconds: Math.round(snapshot.clock.incrementMs / 1000),
  }
}

// ------------------------------------------------------------- small blocks

function ConnectionNote() {
  const connectionStatus = useConnectionStore((state) => state.status)
  if (connectionStatus === 'connected') return null
  return (
    <div className="chess-inline-note" role="status">
      <span>
        {connectionStatus === 'unavailable'
          ? 'Realtime is unavailable right now. Your game is saved; retrying\u2026'
          : 'Reconnecting\u2026 Your position and clock are saved and will resume.'}
      </span>
    </div>
  )
}

function ChessSeatList({ view }: { view: GameView }) {
  return (
    <ul className="game-seats">
      {view.seats.map((seat) => {
        const self = seat.seat === view.selfSeat
        const accepted = seatAccepted(view, seat.member)
        const declined =
          view.declinedBy !== null && memberRefKey(view.declinedBy) === memberRefKey(seat.member)
        const state = declined ? 'declined' : accepted ? 'accepted' : 'waiting'
        const colour = seat.seat === 0 ? 'White' : 'Black'
        return (
          <li key={seat.seat} className="game-seats__row" data-seat={seat.seat} data-state={state}>
            <Avatar avatarKey={roomMemberAvatar(seat.member)} size={28} />
            <span className="game-seats__name">
              {seat.member.nickname}
              {self ? ' (you)' : ''} {'\u00b7'} {colour}
            </span>
            <small>{declined ? 'Declined' : accepted ? 'Accepted' : 'Waiting'}</small>
          </li>
        )
      })}
    </ul>
  )
}

/** Consent lobby for a Chess START invitation or a rematch (shared lifecycle rules). */
function ChessLobby({ view, command }: { view: GameView; command: GameCommandFn }) {
  const pending = useGameStore((state) => state.pending)
  const feedback = useGameStore((state) => state.feedback)
  const invite = view.invite
  const seconds = useInviteCountdown(invite?.expiresAt ?? null, view.serverTime)
  if (!invite) return null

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
    ? `${invite.by.nickname} wants a rematch of Chess.`
    : `${invite.by.nickname} invited you to play Chess.`

  return (
    <div className="game-lobby" data-game-lobby={invite.kind}>
      <p className="game-lobby__title">
        <b>{heading}</b>
      </p>
      <p className="chess-clockbadge" data-chess-lobby-clock="true">
        {'Time control: '}
        {chessTimeControlLabel(invite.timeControl ?? null)}
      </p>
      <ChessSeatList view={view} />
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
        <p className="chess-inline-note" data-tone="error" role="alert">
          {feedback}
        </p>
      ) : null}
    </div>
  )
}

/** Result view: headline, reason, standings, settlement and the rematch vote. */
function ChessResult({
  view,
  snapshot,
  command,
  onDismiss,
  onChooseAnother,
}: {
  view: GameView
  snapshot: ChessSnapshot | null
  command: GameCommandFn
  onDismiss?: () => void
  onChooseAnother?: () => void
}) {
  const pending = useGameStore((state) => state.pending)
  const outcome = view.outcome
  const [rematchPreset, setRematchPreset] = useState<string | null>(null)
  if (!outcome) return null

  const rematchOpen = view.phase === 'inviting' && view.invite?.kind === 'REMATCH'
  const selfWon = view.selfSeat !== null && outcome.winners.includes(view.selfSeat)
  const isDraw =
    outcome.winners.length === 0 &&
    outcome.standings.some((standing) => standing.outcome === 'DRAW')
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
        : isDraw
          ? 'It\u2019s a draw.'
          : winnerNames
            ? `${winnerNames} won.`
            : 'Game over.'
  const standings = [...outcome.standings].sort(
    (a, b) => (a.rank ?? 9) - (b.rank ?? 9) || a.seat - b.seat,
  )
  const ending = snapshot?.finished
    ? chessEndingLabel(snapshot.finished.reason)
    : chessEndingLabel(outcome.reason)
  const currentTc = clockTimeControl(snapshot)
  const preset = rematchPreset ?? chessTimeControlId(currentTc)

  return (
    <div
      className="chess-result"
      data-chess-result={outcome.status}
      data-self-won={selfWon ? 'true' : 'false'}
    >
      <h3 className="chess-result__headline">{headline}</h3>
      <small
        className="chess-result__reason"
        data-chess-ending={snapshot?.finished?.reason ?? outcome.reason}
      >
        {ending}
      </small>
      {outcome.status !== 'ABORTED' ? (
        <ol className="chess-standings" aria-label="Final standing">
          {standings.map((standing) => (
            <li
              key={standing.seat}
              className="chess-standings__row"
              data-outcome={standing.outcome}
            >
              <span
                className="chess-standings__rank"
                aria-label={`Rank ${standing.rank ?? '\u2013'}`}
              >
                {standing.rank ?? '\u2013'}
              </span>
              <span className="chess-standings__name">
                {seatLabel(view, standing.seat)}{' '}
                <small>{standing.seat === 0 ? '\u00b7 White' : '\u00b7 Black'}</small>
              </span>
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
        <ChessLobby view={view} command={command} />
      ) : view.phase === 'finished' ? (
        <>
          <ChessTimeControlPicker
            value={preset}
            onChange={setRematchPreset}
            disabled={pending !== null}
            legend="Rematch time control"
          />
          <div className="chess-frame__actions">
            <button
              type="button"
              className="btn main"
              disabled={pending !== null}
              aria-busy={pending === 'REMATCH' || undefined}
              onClick={() =>
                void command({
                  roomId: view.roomId,
                  command: 'REMATCH',
                  timeControl: chessTimeControlForId(preset),
                })
              }
            >
              {pending === 'REMATCH' ? 'Asking\u2026' : 'Rematch'}
            </button>
            {onChooseAnother ? (
              <button type="button" className="btn ghost" onClick={onChooseAnother}>
                Choose another game
              </button>
            ) : null}
            {onDismiss ? (
              <button type="button" className="btn ghost" onClick={onDismiss}>
                Dismiss result
              </button>
            ) : null}
          </div>
          <small>A rematch starts only when you both agree.</small>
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

function ChessStateFrame({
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
      className="room-fixture chess-fixture chess-state"
      data-fixture-kind="chess"
      data-chess-state={state}
      data-room-id={roomId}
    >
      <ChessNav roomHref={`/room/${encodeURIComponent(roomId)}`} sound={sound} />
      <main className="chess-frame">
        <h2>{title}</h2>
        {body ? <p>{body}</p> : null}
        {children}
      </main>
    </div>
  )
}

// ------------------------------------------------------------------ screen

export function ChessLive({ roomId }: { roomId: string }) {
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
  const gameCommand = useGameStore((state) => state.command)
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
  const [flipped, setFlipped] = useState(false)
  const [resignOpen, setResignOpen] = useState(false)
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
      router.replace(`/room/${encodeURIComponent(liveRoomId)}/chess`)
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

  // -------------------------------------------------------- authoritative view

  const rawSnapshot = gameView?.snapshot ?? null
  const chessSnapshot = useMemo(() => readChessSnapshot(rawSnapshot), [rawSnapshot])
  const legal = useMemo(() => chessLegalMoves(gameView), [gameView])

  const activeChess =
    gameView !== null && gameView.phase === 'active' && gameView.gameType === 'CHESS'
  const liveStanding =
    activeChess ||
    (gameView !== null && gameView.phase === 'finished' && gameView.gameType === 'CHESS') ||
    (gameView !== null &&
      gameView.phase === 'inviting' &&
      (gameView.invite?.kind === 'START' ||
        (gameView.invite?.kind === 'REMATCH' && gameView.invite.gameType === 'CHESS'))) ||
    (gameView !== null && gameView.phase === 'aborted' && gameView.gameType === 'CHESS')

  const runningColour = chessSnapshot ? chessRunningColour(chessSnapshot) : null
  const ticking = activeChess && runningColour !== null && chessSnapshot?.clock != null
  const serverNow = useServerNow(gameView?.serverTime ?? null, ticking)

  // ------------------------------------------------ lazy Three.js move layer

  const hostRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<GameEngineHandle | null>(null)
  const engineModuleRef = useRef<GameEngineModule | null>(null)
  const rawSnapshotRef = useRef<Record<string, unknown> | null>(rawSnapshot)
  rawSnapshotRef.current = rawSnapshot
  const selfSeatRef = useRef<number | null>(gameView?.selfSeat ?? null)
  selfSeatRef.current = gameView?.selfSeat ?? null
  const [engineState, setEngineState] = useState<'off' | 'on' | 'unavailable'>('off')

  const engineGameId = liveStanding && activeChess ? (gameView?.gameId ?? null) : null
  const enginePhase = gameView?.phase ?? null

  useEffect(() => {
    if (!engineGameId || !hostRef.current || enginePhase !== 'active') {
      setEngineState('off')
      return
    }
    const host = hostRef.current
    let cancelled = false
    let unavailable = false
    registerChessEngine()
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    void loadGameEngine('CHESS')
      .then(async (engine) => {
        if (cancelled || !engine) return
        try {
          const handle = await engine.mount(host, {
            gameType: 'CHESS',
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
      // The shared loader already turns a failed chunk into `null`; this guards
      // a loader that rejects outright so the flat DOM board simply stays.
      .catch(() => {
        if (!cancelled) setEngineState('unavailable')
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

  // ------------------------------------------------------------- intentions

  const onMove = useCallback(
    (from: string, to: string, promotion?: ChessPromotion) => {
      if (!gameView || gameView.phase !== 'active' || !gameView.gameId || actionPending) return
      clearGameFeedback()
      void gameAction({
        roomId,
        gameId: gameView.gameId,
        version: gameView.version,
        action: chessMoveAction(from, to, promotion ?? null),
      })
    },
    [actionPending, clearGameFeedback, gameAction, gameView, roomId],
  )

  const onDraw = useCallback(
    (type: 'OFFER_DRAW' | 'ACCEPT_DRAW' | 'DECLINE_DRAW') => {
      if (!gameView || gameView.phase !== 'active' || !gameView.gameId || actionPending) return
      if (!chessOffersAction(gameView, type)) return
      clearGameFeedback()
      void gameAction({
        roomId,
        gameId: gameView.gameId,
        version: gameView.version,
        action: chessDrawAction(type),
      })
    },
    [actionPending, clearGameFeedback, gameAction, gameView, roomId],
  )

  // ------------------------------------------------------------ simple states

  const roomHref = `/room/${encodeURIComponent(roomId)}`
  const sound = { on: soundOn, onToggle: () => toggleSound(!soundOn) }

  if (sessionStatus !== 'ready') {
    return (
      <ChessStateFrame roomId={roomId} state="loading" title="Opening the Chess board">
        <p role="status" className="mut">
          {'Checking your session\u2026'}
        </p>
      </ChessStateFrame>
    )
  }

  if (role === 'anonymous') {
    return (
      <ChessStateFrame
        roomId={roomId}
        state="anonymous"
        title="The Chess board needs a nickname"
        body="Chess opens beside the chat of a live Duo room. Continue as a guest with a nickname, log in, or create an account to join a room."
      >
        <div className="chess-frame__actions">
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
      </ChessStateFrame>
    )
  }

  if (currentEnded) {
    return (
      <ChessStateFrame
        roomId={roomId}
        state="ended"
        title="This room has ended"
        body="The board closed with the room. Nothing more happens here; find another room to keep playing."
      >
        <div className="chess-frame__actions">
          <Link className="btn main" href="/rooms" prefetch={prefetchFor('/rooms')}>
            Find another room
          </Link>
          <Link className="btn ghost" href="/" prefetch={prefetchFor('/')}>
            Exit to home
          </Link>
        </div>
      </ChessStateFrame>
    )
  }

  if (!inThisRoom || !roomData) {
    const checking =
      mmSnapshot === null ||
      (mmPending === 'sync' && syncError === null && syncing) ||
      (liveRoomId === roomId && !roomData && syncError === null)
    if (checking && (mmSnapshot === null || liveRoomId === roomId || syncing)) {
      return (
        <ChessStateFrame roomId={roomId} state="loading" title="Opening the Chess board">
          <p role="status" className="mut">
            {'Looking for your room\u2026'}
          </p>
        </ChessStateFrame>
      )
    }
    if (live && !liveRoomId && mmSnapshot !== null) {
      return (
        <ChessStateFrame
          roomId={roomId}
          state="not-in-room"
          title={'You\u2019re not in this room'}
          body="Chess opens beside the chat of a live Duo room. Join a Duo room first, then invite the room to play from the gamepad in the chat rail."
        >
          <div className="chess-frame__actions">
            <Link className="btn main" href="/rooms" prefetch={prefetchFor('/rooms')}>
              Find a room
            </Link>
            <Link className="btn ghost" href={roomHref} prefetch={prefetchFor(roomHref)}>
              Open the room
            </Link>
          </div>
        </ChessStateFrame>
      )
    }
    return (
      <ChessStateFrame roomId={roomId} state="loading" title="Opening the Chess board">
        <p role="status" className="mut">
          {'Looking for your room\u2026'}
        </p>
      </ChessStateFrame>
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

  // --------------------------------------------------------- no active Chess

  if (!gameView || !liveStanding || (activeChess && !chessSnapshot && !gameSyncing)) {
    if (gameSyncing || (gameView === null && gameError === null)) {
      return (
        <ChessStateFrame roomId={roomId} state="loading" title="Chess" sound={sound}>
          <p role="status" className="mut">
            {'Checking for a Chess game\u2026'}
          </p>
        </ChessStateFrame>
      )
    }
    if (gameError) {
      return (
        <ChessStateFrame
          roomId={roomId}
          state="error"
          title={'Can\u2019t reach the game right now'}
          sound={sound}
        >
          <p className="mut">{gameErrorText(gameError)}</p>
          <div className="chess-frame__actions">
            <button type="button" className="btn main" onClick={() => void gameSync(roomId)}>
              Retry
            </button>
            <Link className="btn ghost" href={roomHref} prefetch={prefetchFor(roomHref)}>
              Back to chat
            </Link>
          </div>
        </ChessStateFrame>
      )
    }
    const otherGame = gameView?.phase === 'active' && gameView.gameType !== 'CHESS'
    return (
      <ChessStateFrame
        roomId={roomId}
        state="no-game"
        title={
          otherGame ? 'This room is playing another game' : 'No Chess game is running here yet'
        }
        body={
          otherGame
            ? 'The room\u2019s current game is on the room screen, beside the chat.'
            : 'Open the gamepad in the room\u2019s chat rail and invite the room to Chess. Chess is a Duo game; the board opens here as soon as you both agree.'
        }
        sound={sound}
      >
        <div className="chess-frame__actions">
          <Link className="btn main" href={roomHref} prefetch={prefetchFor(roomHref)}>
            {otherGame ? 'Open the room\u2019s game' : 'Back to room'}
          </Link>
          <Link className="btn ghost" href="/games" prefetch={prefetchFor('/games')}>
            About games
          </Link>
        </div>
      </ChessStateFrame>
    )
  }

  // ------------------------------------------------------------ invite overlay

  const inviteKey = gameView.invite
    ? `${gameView.invite.createdAt}:${gameView.invite.kind}:${gameView.invite.gameType}:${gameView.invite.by.nickname}`
    : null
  const showInviteOverlay =
    gameView.phase === 'inviting' &&
    gameView.invite?.kind === 'START' &&
    gameView.invite.gameType === 'CHESS' &&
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
    if (gameView.invite.gameType !== 'CHESS') {
      return (
        <ChessStateFrame
          roomId={roomId}
          state="no-game"
          title="No Chess game is running here yet"
          body="This room is deciding on another game. Open the room screen to see it beside the chat."
          sound={sound}
        >
          <div className="chess-frame__actions">
            <Link className="btn main" href={roomHref} prefetch={prefetchFor(roomHref)}>
              Back to room
            </Link>
          </div>
        </ChessStateFrame>
      )
    }
    return (
      <div
        className="room-fixture chess-fixture chess-state"
        data-fixture-kind="chess"
        data-chess-state="inviting"
        data-room-id={roomId}
      >
        <ChessNav roomHref={roomHref} sound={sound} />
        <main className="chess-frame">
          <div className="chess-side__titles">
            <h2>Chess</h2>
            <small>Duo {'\u00b7'} 2 players</small>
          </div>
          <p className="mut">
            Both players have to agree before the board opens. Your chat stays open.
          </p>
          <ConnectionNote />
          <ChessLobby view={gameView} command={gameCommand} />
          <div className="chess-frame__actions">
            <Link className="btn ghost" href={roomHref} prefetch={prefetchFor(roomHref)}>
              Back to chat
            </Link>
          </div>
        </main>
        {inviteOverlay}
      </div>
    )
  }

  // ------------------------------------------------------------------ aborted

  if (gameView.phase === 'aborted' && gameView.gameType === 'CHESS') {
    return (
      <ChessStateFrame
        roomId={roomId}
        state="aborted"
        title="This Chess game ended early"
        body="Nothing was saved and no statistics changed. You can invite the room to a fresh Chess game from the room screen."
        sound={sound}
      >
        <div className="chess-frame__actions">
          <Link className="btn main" href={roomHref} prefetch={prefetchFor(roomHref)}>
            Back to room
          </Link>
        </div>
      </ChessStateFrame>
    )
  }

  // ------------------------------------------- active / finished / rematch vote

  const finishedView = gameView.phase === 'finished' || gameView.invite?.kind === 'REMATCH'
  const resultKey =
    gameView.gameId && gameView.outcome ? `${gameView.gameId}:${gameView.outcome.endedAt}` : null
  const resultDismissed =
    finishedView && !activeChess && resultKey !== null && dismissedResultKey === resultKey

  if (!chessSnapshot) {
    if (finishedView && gameView.outcome) {
      return (
        <ChessStateFrame roomId={roomId} state="finished" title="Chess" sound={sound}>
          <ConnectionNote />
          <ChessResult
            view={gameView}
            snapshot={null}
            command={gameCommand}
            onChooseAnother={() => router.push(roomHref)}
          />
        </ChessStateFrame>
      )
    }
    return (
      <ChessStateFrame roomId={roomId} state="loading" title="Chess" sound={sound}>
        <p role="status" className="mut">
          {'Setting up the board\u2026'}
        </p>
      </ChessStateFrame>
    )
  }

  const snapshot: ChessSnapshot = chessSnapshot
  const selfSeat = gameView.selfSeat
  const selfColour: ChessColour | null = selfSeat === 0 ? 'w' : selfSeat === 1 ? 'b' : null
  const baseOrientation: ChessColour = selfColour === 'b' ? 'b' : 'w'
  const orientation: ChessColour = flipped ? (baseOrientation === 'w' ? 'b' : 'w') : baseOrientation

  const topColour: ChessColour = orientation === 'w' ? 'b' : 'w'
  const bottomColour: ChessColour = orientation === 'w' ? 'w' : 'b'

  const clock = snapshot.clock
  const remaining =
    clock !== null
      ? chessClockRemaining(clock, snapshot.phase === 'playing' ? runningColour : null, serverNow)
      : null
  const agreedTc = clockTimeControl(snapshot)
  const canPlay = activeChess && snapshot.phase === 'playing' && selfSeat !== null && !actionPending

  function stripFor(colour: ChessColour, liveAvatar: boolean) {
    const seat = colour === 'w' ? 0 : 1
    const who = chessSeatName(gameView!, seat)
    const member = gameView!.seats.find((entry) => entry.seat === seat)?.member
    const isTurn = snapshot.phase === 'playing' && runningColour === colour
    const isWinner = snapshot.phase === 'finished' && snapshot.finished?.winnerSeat === seat
    const ms = remaining ? remaining[colour] : null
    return (
      <ChessPlayerStrip
        colour={colour}
        name={who.nickname || (colour === 'w' ? 'White' : 'Black')}
        tag={who.tag}
        avatarKey={member ? roomMemberAvatar(member) : undefined}
        live={liveAvatar}
        clock={remaining && ms !== null ? formatChessClock(ms) : null}
        active={isTurn || isWinner}
        lowTime={ms !== null && snapshot.phase === 'playing' && ms < 20_000}
        clockLabel={`${colour === 'w' ? 'White' : 'Black'} clock`}
        captured={chessCapturedBy(snapshot, colour)}
      />
    )
  }

  const historyRows = formatChessPairs(snapshot.moves, 3)
  const fullHistory = formatChessHistory(snapshot.moves)
  const statusText = chessStatusText(gameView, snapshot)
  const offerOpen = snapshot.drawOfferBy !== null
  const offeredBySelf = offerOpen && snapshot.drawOfferBy === selfSeat
  const offeredByOther = offerOpen && snapshot.drawOfferBy !== selfSeat
  const offererName = snapshot.drawOfferBy !== null ? seatLabel(gameView, snapshot.drawOfferBy) : ''
  const canOfferDraw = chessOffersAction(gameView, 'OFFER_DRAW')
  const canAcceptDraw = chessOffersAction(gameView, 'ACCEPT_DRAW')
  const canDeclineDraw = chessOffersAction(gameView, 'DECLINE_DRAW')
  const canResign = activeChess && selfSeat !== null
  const infoReplaced = resultDismissed && gameView.outcome !== null

  const sideColumn = (
    <div className="chess-side" data-chess-side="true">
      <div className="chess-side__titles">
        <h2>Chess</h2>
        <small>{chessTimeControlLabel(agreedTc)}</small>
      </div>

      {infoReplaced ? (
        <div className="chess-info">
          <div className="chess-between">
            <small>Game over</small>
            <small>{chessEndingLabel(snapshot.finished?.reason ?? gameView.outcome?.reason)}</small>
          </div>
          <div className="line" />
          <p className="chess-live" role="status">
            {chessFinishedText(snapshot)}
          </p>
          <div className="chess-row" style={{ gap: 24 }}>
            <button
              type="button"
              className="chess-actionbtn"
              onClick={() => setDismissedResultKey(null)}
            >
              <FlagGlyph />
              Show result
            </button>
          </div>
        </div>
      ) : (
        <div className="chess-info">
          <div className="chess-between">
            <small data-chess-status="true">{statusText}</small>
            <button
              type="button"
              className="chess-flipbtn"
              aria-pressed={flipped}
              aria-label="Rotate board"
              title="Rotate board"
              data-chess-flip="true"
              onClick={() => setFlipped((value) => !value)}
            >
              <RotateGlyph />
            </button>
          </div>
          <div className="line" />
          {historyRows.length > 0 ? (
            <div className="chess-between chess-history" data-chess-history="true">
              {historyRows.map((line) => (
                <small key={line}>{line}</small>
              ))}
            </div>
          ) : (
            <div className="chess-between chess-history" data-chess-history="true">
              <small>{'No moves yet \u2014 White to play.'}</small>
              <small>{chessTimeControlLabel(agreedTc)}</small>
            </div>
          )}
          {snapshot.phase === 'playing' &&
          (canOfferDraw || offeredBySelf || offeredByOther || canResign) ? (
            <div className="chess-row" style={{ gap: 24 }}>
              <button
                type="button"
                className="chess-actionbtn"
                data-chess-draw="offer"
                disabled={actionPending || !canOfferDraw}
                onClick={() => onDraw('OFFER_DRAW')}
              >
                <HandGlyph />
                {offeredBySelf ? 'Draw offered' : 'Offer draw'}
              </button>
              {canResign ? (
                <button
                  type="button"
                  className="chess-actionbtn"
                  data-chess-resign="true"
                  disabled={gamePending !== null}
                  onClick={() => setResignOpen(true)}
                >
                  <FlagGlyph />
                  Resign
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {!infoReplaced ? (
        <div className="chess-alerts">
          <ConnectionNote />
          {offeredByOther && canAcceptDraw ? (
            <div className="chess-drawbar" data-chess-drawoffer="true" role="status">
              <span>{`${offererName} offers a draw.`}</span>
              <button
                type="button"
                className="btn main sm"
                data-chess-draw="accept"
                disabled={actionPending}
                onClick={() => onDraw('ACCEPT_DRAW')}
              >
                Accept draw
              </button>
              {canDeclineDraw ? (
                <button
                  type="button"
                  className="btn ghost sm"
                  data-chess-draw="decline"
                  disabled={actionPending}
                  onClick={() => onDraw('DECLINE_DRAW')}
                >
                  Decline
                </button>
              ) : null}
            </div>
          ) : null}
          {snapshot.phase === 'playing' && snapshot.check ? (
            <p
              className="chess-inline-note"
              data-tone="check"
              data-chess-check="true"
              role="status"
            >
              {snapshot.turnSeat === selfSeat
                ? 'Check! Your king is under attack.'
                : `Check! ${chessSeatName(gameView, snapshot.turnSeat ?? 1).nickname || 'Your opponent'} must answer the check.`}
            </p>
          ) : null}
          {gameFeedback && activeChess ? (
            <p className="chess-inline-note" data-tone="error" role="alert">
              {gameFeedback}
            </p>
          ) : null}
          {snapshot.moves.length > 0 ? (
            <details className="chess-allmoves" data-chess-allmoves="true">
              <summary>{`All moves (${snapshot.moves.length})`}</summary>
              <ol>
                {fullHistory.map((line) => (
                  <li key={line}>
                    <small>{line}</small>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
          {finishedView && gameView.outcome && !resultDismissed ? (
            <ChessResult
              view={gameView}
              snapshot={snapshot}
              command={gameCommand}
              onDismiss={
                resultKey !== null && !activeChess
                  ? () => setDismissedResultKey(resultKey)
                  : undefined
              }
              onChooseAnother={() => router.push(roomHref)}
            />
          ) : null}
        </div>
      ) : null}

      <div className="chess-grow" aria-hidden="true" />
      <div className="line" />

      <div className="chess-chat" data-chess-chat="true">
        <div className="chess-between chess-chat__head">
          <h3>Chat</h3>
          <ChatGlyph />
        </div>
        <div
          className="chess-chat__log chess-chat__log--live"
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
                  className="chess-msg"
                  data-side={mine ? 'out' : 'in'}
                  data-pending={message.status === 'pending' ? 'true' : undefined}
                  data-failed={message.status === 'failed' ? 'true' : undefined}
                  data-message-id={message.messageId}
                >
                  <Avatar avatarKey={roomMemberAvatar(message.sender)} size={28} />
                  <small>{mine ? 'You' : message.sender.nickname}</small>
                  <span className="chess-msg__body">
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
        <form className="input chess-composer" onSubmit={(event) => void submitChat(event)}>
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
            className="chess-composer__send"
            aria-label="Send message"
            disabled={!canSend}
          >
            <SendGlyph />
          </button>
        </form>
      </div>
    </div>
  )

  return (
    <div
      className="room-fixture chess-fixture chess-live"
      data-fixture-kind="chess"
      data-chess-state={gameView.phase}
      data-engine={engineState}
      data-oriented={orientation}
      data-room-id={roomId}
    >
      <ChessNav roomHref={roomHref} sound={sound} />
      <main className="chess-page">
        <div className="chess-grid">
          <div className="chess-main">
            {stripFor(topColour, false)}
            <ChessBoard
              snapshot={snapshot}
              legal={legal}
              interactive={canPlay}
              orientation={orientation}
              busy={actionPending}
              moveKey={gameView.version}
              onMove={onMove}
            >
              <div ref={hostRef} className="chess-engine-host" aria-hidden="true" />
            </ChessBoard>
            {stripFor(bottomColour, false)}
          </div>
          {sideColumn}
        </div>
      </main>

      <Dialog
        open={resignOpen}
        onClose={() => {
          if (gamePending !== 'RESIGN') setResignOpen(false)
        }}
        title="Resign this game?"
        chromeLabel="game"
        chromeIcon="games"
        closeLabel="Close dialog"
        footer={
          <div className="u-row u-wrap">
            <button
              type="button"
              className="btn ghost"
              disabled={gamePending !== null}
              onClick={() => setResignOpen(false)}
            >
              Keep playing
            </button>
            <button
              type="button"
              className="btn main"
              data-chess-resign-confirm="true"
              disabled={gamePending !== null}
              aria-busy={gamePending === 'RESIGN' || undefined}
              onClick={() => {
                void gameCommand({ roomId, command: 'RESIGN' }).then((result) => {
                  if (result.ok) setResignOpen(false)
                })
              }}
            >
              {gamePending === 'RESIGN' ? 'Resigning\u2026' : 'Resign'}
            </button>
          </div>
        }
      >
        <p>
          Resigning concedes the game for your seat right away. Your opponent wins and the result is
          saved once.
        </p>
        {gameFeedback ? (
          <p className="chess-inline-note" data-tone="error" role="alert">
            {gameFeedback}
          </p>
        ) : null}
      </Dialog>

      {inviteOverlay}
    </div>
  )
}
