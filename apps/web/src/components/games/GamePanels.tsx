'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import {
  GAME_LABELS,
  GAME_ROOM_TYPES,
  GAME_TYPES,
  chessTimeControlLabel,
  gameAllowedInRoom,
  gameSeatCount,
  type GameActionBody,
  type GameCatalogEntry,
  type GameType,
  type GameView,
  type RoomType,
} from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { Avatar } from '@/components/ui/Avatar'
import { Dialog } from '@/components/ui/Dialog'
import { GameBoard } from '@/components/games/GameBoard'
import { ChessTimeControlPicker } from '@/components/chess/ChessParts'
import { chessTimeControlForId, chessTimeControlId, readChessSnapshot } from '@/lib/chess'
import { fetchGamesOverview } from '@/lib/games-api'
import { prefetchFor } from '@/lib/navigation'
import {
  gameTurnLine,
  memberRefKey,
  pendingInvitees,
  seatAccepted,
  seatLabel,
} from '@/lib/game-format'
import { roomMemberAvatar } from '@/lib/room-format'
import { useConnectionStore } from '@/stores/connection'
import { useGameStore } from '@/stores/game'

/**
 * In-room multiplayer panels (Phase 17, P17.03).
 *
 * `RoomGamesPanel` is the body of the "Games in this room" drawer opened from
 * the gamepad in the chat rail (closed at rest). `GameStage` is the board
 * surface shown beside the chat while a game is active or finished; on phones
 * the chat moves into a drawer beside it (`RoomLive`).
 *
 * Every phase of the shared lifecycle is rendered from the server's GameView:
 * idle picker (only games whose adapter is ready and that this room type
 * allows), inviting lobby (who accepted, who declined, countdown, accept /
 * decline / cancel), active (turn, connection, board, legal intentions,
 * resign), finished (result, standings, settlement and unanimous rematch) and
 * aborted. No control ever sends a seat or a result; buttons call the game
 * store's `command` / `action` which send intentions only.
 */

// -------------------------------------------------------------- small parts

function PhaseTag({ view }: { view: GameView }) {
  if (view.phase === 'active') return <span className="tag sel">In progress</span>
  if (view.phase === 'finished') return <span className="tag">Finished</span>
  if (view.phase === 'inviting') {
    return <span className="tag">{view.invite?.kind === 'REMATCH' ? 'Rematch' : 'Waiting'}</span>
  }
  if (view.phase === 'aborted') return <span className="tag">Ended</span>
  return null
}

function SeatList({ view }: { view: GameView }) {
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
            {view.phase === 'inviting' ? (
              <small>{declined ? 'Declined' : accepted ? 'Accepted' : 'Waiting'}</small>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

/** Seconds left before the open invitation expires (ticking every 500 ms). */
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
    // `serverTime` is only the anchor on first sight of this expiry.
  }, [expiresAt, serverTime])

  if (anchor === null) return null
  return Math.max(0, Math.ceil((anchor.deadline - now) / 1000))
}

function ConnectionNote() {
  const connectionStatus = useConnectionStore((state) => state.status)
  if (connectionStatus === 'connected') return null
  return (
    <div className="room-live__conn game-conn" role="status">
      <PixelIcon name="wifiOff" size={15} />
      <span>
        {connectionStatus === 'unavailable'
          ? 'Realtime is unavailable right now. Your game is saved; retrying\u2026'
          : 'Reconnecting\u2026 Your game and moves are saved and will resume.'}
      </span>
    </div>
  )
}

// ----------------------------------------------------------- invite lobby

function InviteLobby({ view }: { view: GameView }) {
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
      {invite.gameType === 'CHESS' ? (
        <p className="chess-clockbadge" data-chess-lobby-clock="true">
          {'Time control: '}
          {chessTimeControlLabel(invite.timeControl ?? null)}
        </p>
      ) : null}
      <SeatList view={view} />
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
        <p className="room-live__error" role="alert">
          {feedback}
        </p>
      ) : null}
    </div>
  )
}

// ------------------------------------------------------------------ result

function ResultBlock({ view, onChooseAnother }: { view: GameView; onChooseAnother?: () => void }) {
  const command = useGameStore((state) => state.command)
  const pending = useGameStore((state) => state.pending)
  const outcome = view.outcome
  // Chess rematch: the time control is chosen again before the rematch is
  // asked for, and both players accept it together in the rematch lobby.
  const [rematchPreset, setRematchPreset] = useState<string | null>(null)
  const chessClock = readChessSnapshot(view.snapshot)?.clock ?? null
  const currentPreset = chessTimeControlId(
    chessClock
      ? {
          initialSeconds: Math.round(chessClock.initialMs / 1000),
          incrementSeconds: Math.round(chessClock.incrementMs / 1000),
        }
      : null,
  )
  const rematchPresetId = rematchPreset ?? currentPreset
  if (!outcome) return null

  const rematchOpen = view.phase === 'inviting' && view.invite?.kind === 'REMATCH'
  const selfWon = view.selfSeat !== null && outcome.winners.includes(view.selfSeat)
  const draw = outcome.winners.length === 0 && outcome.standings.some((s) => s.outcome === 'DRAW')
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
        : draw
          ? 'It\u2019s a draw.'
          : winnerNames
            ? `${winnerNames} won.`
            : 'Game over.'
  const standings = [...outcome.standings].sort(
    (a, b) => (a.rank ?? 9) - (b.rank ?? 9) || a.seat - b.seat,
  )
  const reasonLabel = outcome.reason.replace(/_/g, ' ')

  return (
    <div
      className="game-result"
      data-game-result={outcome.status}
      data-self-won={selfWon ? 'true' : 'false'}
    >
      <h3 className="game-result__headline">{headline}</h3>
      <small className="game-result__reason">{reasonLabel}</small>
      {outcome.status !== 'ABORTED' ? (
        <ol className="game-result__standings" aria-label="Standings">
          {standings.map((standing) => (
            <li
              key={standing.seat}
              className="game-result__standing"
              data-outcome={standing.outcome}
            >
              <span className="game-result__rank">{standing.rank ?? '\u2013'}</span>
              <span className="game-result__name">{seatLabel(view, standing.seat)}</span>
              <small>
                {standing.outcome === 'WIN' ? 'Win' : standing.outcome === 'DRAW' ? 'Draw' : 'Loss'}
              </small>
            </li>
          ))}
        </ol>
      ) : null}
      <p className="game-result__settle mut">
        {outcome.status === 'ABORTED'
          ? 'An aborted game does not change anyone\u2019s record.'
          : outcome.settled
            ? guestViewer
              ? 'Result recorded for this room. Guest games are not saved to a profile.'
              : 'Result saved to your record once.'
            : 'Saving the result\u2026'}
      </p>
      {rematchOpen ? (
        <InviteLobby view={view} />
      ) : view.phase === 'finished' ? (
        <>
          {view.gameType === 'CHESS' ? (
            <ChessTimeControlPicker
              value={rematchPresetId}
              onChange={setRematchPreset}
              disabled={pending !== null}
              legend="Rematch time control"
            />
          ) : null}
          <div className="game-result__actions u-row u-wrap">
            <button
              type="button"
              className="btn main"
              disabled={pending !== null}
              aria-busy={pending === 'REMATCH' || undefined}
              onClick={() =>
                void command({
                  roomId: view.roomId,
                  command: 'REMATCH',
                  ...(view.gameType === 'CHESS'
                    ? { timeControl: chessTimeControlForId(rematchPresetId) }
                    : {}),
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
          </div>
        </>
      ) : null}
      {view.phase === 'finished' && !rematchOpen ? (
        <small className="game-result__hint">
          {'A rematch starts only when everyone in the room agrees.'.replace(
            'everyone in the room agrees',
            view.roomType === 'duo' ? 'you both agree' : 'all four players agree',
          )}
        </small>
      ) : null}
      {view.declinedBy && view.phase === 'finished' ? (
        <p className="mut" role="status">
          {`${view.declinedBy.nickname} declined the rematch.`}
        </p>
      ) : null}
    </div>
  )
}

// ------------------------------------------------------------------ resign

function ResignControl({ view }: { view: GameView }) {
  const command = useGameStore((state) => state.command)
  const pending = useGameStore((state) => state.pending)
  const feedback = useGameStore((state) => state.feedback)
  const [confirming, setConfirming] = useState(false)
  if (view.phase !== 'active' || view.selfSeat === null) return null
  const busy = pending === 'RESIGN'

  return (
    <>
      <button
        type="button"
        className="btn ghost sm game-resign"
        disabled={pending !== null}
        onClick={() => setConfirming(true)}
      >
        Resign
      </button>
      <Dialog
        open={confirming}
        onClose={() => {
          if (!busy) setConfirming(false)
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
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Keep playing
            </button>
            <button
              type="button"
              className="btn main"
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() => {
                void command({ roomId: view.roomId, command: 'RESIGN' }).then((result) => {
                  if (result.ok) setConfirming(false)
                })
              }}
            >
              {busy ? 'Resigning\u2026' : 'Resign'}
            </button>
          </div>
        }
      >
        <p>
          Resigning concedes the game for your seat right away. Your opponent wins and the result is
          saved once.
        </p>
        {feedback ? (
          <p className="room-live__error" role="alert">
            {feedback}
          </p>
        ) : null}
      </Dialog>
    </>
  )
}

// ------------------------------------------------------------------ picker

function GamePicker({
  roomId,
  roomType,
  view,
  onBack,
}: {
  roomId: string
  roomType: RoomType
  view: GameView
  onBack?: () => void
}) {
  const command = useGameStore((state) => state.command)
  const feedback = useGameStore((state) => state.feedback)
  const [catalogue, setCatalogue] = useState<readonly GameCatalogEntry[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  const [invitingType, setInvitingType] = useState<GameType | null>(null)

  useEffect(() => {
    let cancelled = false
    setFailed(false)
    fetchGamesOverview()
      .then((overview) => {
        if (!cancelled) setCatalogue(overview.games)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [tick])

  const seatCount = gameSeatCount(roomType)
  // Chess is timed by mutual choice: the inviter picks the clock here and the
  // invitee sees the same time control before accepting. Default is the
  // reference 5-minute Blitz.
  const [chessPreset, setChessPreset] = useState('blitz')

  async function invite(gameType: GameType) {
    setInvitingType(gameType)
    await command({
      roomId,
      command: 'INVITE',
      gameType,
      ...(gameType === 'CHESS' ? { timeControl: chessTimeControlForId(chessPreset) } : {}),
    })
    setInvitingType(null)
  }

  return (
    <div className="room-games__picker" data-game-picker="true">
      <p className="mut">
        {`Pick a game for this ${roomType === 'squad' ? 'Squad' : 'Duo'} room. Everyone here has to agree before it starts, and your chat stays open.`}
      </p>
      {view.declinedBy ? (
        <p className="mut" role="status">
          {`${view.declinedBy.nickname} declined the last invitation. You can invite again.`}
        </p>
      ) : null}
      {failed ? (
        <div className="room-games__error" role="alert">
          <p>{'We couldn\u2019t check which games are ready right now.'}</p>
          <button type="button" className="btn ghost sm" onClick={() => setTick((n) => n + 1)}>
            Retry
          </button>
        </div>
      ) : (
        <ul className="room-games__list">
          {GAME_TYPES.map((gameType) => {
            const allowed = gameAllowedInRoom(gameType, roomType)
            const entry = catalogue?.find((item) => item.gameType === gameType) ?? null
            const ready = entry?.ready === true
            const label = GAME_LABELS[gameType]
            const capacity = GAME_ROOM_TYPES[gameType]
            const detail = allowed
              ? `${roomType === 'squad' ? 'Squad game' : 'Duo game'} \u00b7 ${seatCount} players`
              : `${capacity.map((type) => (type === 'duo' ? 'Duo' : 'Squad')).join(' / ')} room${capacity.length > 1 ? 's' : ''} only`
            return (
              <li
                key={gameType}
                className="room-games__row"
                data-game={gameType.toLowerCase()}
                data-allowed={allowed ? 'true' : 'false'}
                data-ready={ready ? 'true' : 'false'}
              >
                <span className="room-games__icon" aria-hidden="true">
                  <PixelIcon name="games" size={20} />
                </span>
                <span className="room-games__text">
                  <b>{label}</b>
                  <small>{detail}</small>
                </span>
                {!allowed ? (
                  <span className="tag">Duo only</span>
                ) : failed ? (
                  <span className="tag">Unknown</span>
                ) : catalogue === null ? (
                  <span className="tag" role="status">
                    {'Checking\u2026'}
                  </span>
                ) : ready ? (
                  <button
                    type="button"
                    className="btn main sm"
                    disabled={invitingType !== null}
                    aria-busy={invitingType === gameType || undefined}
                    aria-label={`Invite the room to ${label}`}
                    onClick={() => void invite(gameType)}
                  >
                    {invitingType === gameType ? 'Sending\u2026' : 'Invite'}
                  </button>
                ) : (
                  <span className="tag">Not open yet</span>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {roomType === 'duo' && !failed ? (
        <ChessTimeControlPicker
          value={chessPreset}
          onChange={setChessPreset}
          disabled={invitingType !== null}
          legend={'Chess time control \u2014 both players agree before the game starts'}
          name="chess-invite-time-control"
        />
      ) : null}
      {roomType === 'squad' ? (
        <p className="room-games__note mut">
          Chess is a two-player game, so it can only be started in a Duo room. Ludo seats all four
          players of a Squad.
        </p>
      ) : (
        <p className="room-games__note mut">
          Both Ludo and Chess are two-player Duo games. You can also invite an eligible friend to a
          private game room from Messages.
        </p>
      )}
      {feedback ? (
        <p className="room-live__error" role="alert">
          {feedback}
        </p>
      ) : null}
      {onBack ? (
        <button type="button" className="btn ghost wide" onClick={onBack}>
          Back to the result
        </button>
      ) : null}
    </div>
  )
}

// ----------------------------------------------------------- room drawer

export interface RoomGamesPanelProps {
  roomId: string
  roomType: RoomType
  /** Closes the drawer and puts the cursor back in the chat composer (or opens chat on phones). */
  onReturnToChat: () => void
}

/** Body of the "Games in this room" drawer opened from the gamepad. */
export function RoomGamesPanel({ roomId, roomType, onReturnToChat }: RoomGamesPanelProps) {
  const view = useGameStore((state) =>
    state.view && state.view.roomId === roomId ? state.view : null,
  )
  const syncing = useGameStore((state) => state.syncing)
  const error = useGameStore((state) => state.error)
  const sync = useGameStore((state) => state.sync)
  const feedback = useGameStore((state) => state.feedback)
  const [choosing, setChoosing] = useState(false)

  // Asking for a fresh view whenever the drawer opens keeps the panel exact
  // even if the socket pushed something while the drawer was closed.
  useEffect(() => {
    void sync(roomId)
  }, [roomId, sync])

  if (!view) {
    return (
      <div className="room-games" data-room-games={roomType} data-game-phase="loading">
        {error ? (
          <div className="room-games__error" role="alert">
            <p>We couldn\u2019t load this room\u2019s game just now.</p>
            <button type="button" className="btn ghost sm" onClick={() => void sync(roomId)}>
              Retry
            </button>
          </div>
        ) : (
          <p className="mut" role="status">
            {syncing ? 'Checking for a game\u2026' : 'Checking for a game\u2026'}
          </p>
        )}
        <button type="button" className="btn ghost wide" onClick={onReturnToChat}>
          Return to chat
        </button>
      </div>
    )
  }

  const backToChat = (
    <button type="button" className="btn ghost wide" onClick={onReturnToChat}>
      Return to chat
    </button>
  )

  if (view.phase === 'idle') {
    return (
      <div className="room-games" data-room-games={roomType} data-game-phase="idle">
        <GamePicker roomId={roomId} roomType={roomType} view={view} />
        {backToChat}
      </div>
    )
  }

  if (view.phase === 'inviting' && view.invite?.kind !== 'REMATCH') {
    return (
      <div className="room-games" data-room-games={roomType} data-game-phase="inviting">
        <InviteLobby view={view} />
        {backToChat}
      </div>
    )
  }

  if (view.phase === 'aborted') {
    return (
      <div className="room-games" data-room-games={roomType} data-game-phase="aborted">
        <p role="status">
          <b>{gameTurnLine(view)}</b>
        </p>
        <p className="mut">
          Nothing was saved and no statistics changed. You can start a fresh game.
        </p>
        {backToChat}
      </div>
    )
  }

  // active, finished, or a rematch invitation (phase inviting + kind REMATCH).
  const label = view.gameType ? GAME_LABELS[view.gameType] : 'Game'
  const showPicker = choosing && view.phase === 'finished' && !view.invite
  return (
    <div className="room-games" data-room-games={roomType} data-game-phase={view.phase}>
      <div className="game-panel__head">
        <b className="game-panel__title">{label}</b>
        <PhaseTag view={view} />
      </div>
      {showPicker ? (
        <GamePicker
          roomId={roomId}
          roomType={roomType}
          view={view}
          onBack={() => setChoosing(false)}
        />
      ) : (
        <>
          {view.phase === 'active' ? (
            <p className="game-panel__turn" role="status" aria-live="polite">
              <b>{gameTurnLine(view)}</b>
            </p>
          ) : null}
          <ConnectionNote />
          {view.phase === 'finished' || view.invite?.kind === 'REMATCH' ? (
            <ResultBlock view={view} onChooseAnother={() => setChoosing(true)} />
          ) : null}
          {view.phase === 'active' ? <SeatList view={view} /> : null}
          {feedback && view.phase === 'active' ? (
            <p className="room-live__error" role="alert">
              {feedback}
            </p>
          ) : null}
          <div className="game-panel__actions u-row u-wrap">
            <ResignControl view={view} />
          </div>
        </>
      )}
      {backToChat}
    </div>
  )
}

// ------------------------------------------------------------ inline stage

export interface GameStageProps {
  view: GameView
  /** Closes the game drawer and returns to the chat (opens the chat drawer on phones). */
  onReturnToChat: () => void
  /** Opens the chat drawer (phones only; the button is hidden on wider screens). */
  onOpenChat: () => void
  /** Opens the games drawer on the picker (used after a finished game). */
  onOpenPicker: () => void
}

/** The board surface shown beside the chat while a game is active or finished. */
export function GameStage({ view, onReturnToChat, onOpenChat, onOpenPicker }: GameStageProps) {
  const action = useGameStore((state) => state.action)
  const actionPending = useGameStore((state) => state.actionPending)
  const feedback = useGameStore((state) => state.feedback)
  const [choosing, setChoosing] = useState(false)

  const onIntent = useCallback(
    (intent: GameActionBody) => {
      if (!view.gameId || view.phase !== 'active') return
      void action({
        roomId: view.roomId,
        gameId: view.gameId,
        version: view.version,
        action: intent,
      })
    },
    [action, view.gameId, view.phase, view.roomId, view.version],
  )

  if (!view.gameType) return null
  const label = GAME_LABELS[view.gameType]
  const finishedLike = view.phase === 'finished' || view.invite?.kind === 'REMATCH'
  const showPicker = choosing && view.phase === 'finished' && !view.invite

  return (
    <section
      className="game-stage"
      data-game-stage={view.phase}
      data-game-type={view.gameType}
      aria-label={`${label} game`}
    >
      <div className="game-stage__head">
        <div className="game-stage__titles">
          <div className="game-panel__head">
            <h2 className="game-stage__title">{label}</h2>
            <PhaseTag view={view} />
          </div>
          {view.phase === 'active' ? (
            <p className="game-panel__turn" role="status" aria-live="polite">
              <b>{gameTurnLine(view)}</b>
            </p>
          ) : null}
        </div>
        <button type="button" className="btn ghost sm game-stage__chat-btn" onClick={onOpenChat}>
          <PixelIcon name="bubble" size={16} />
          Chat
        </button>
      </div>
      <ConnectionNote />
      {showPicker ? (
        <div className="game-stage__picker">
          <GamePicker
            roomId={view.roomId}
            roomType={view.roomType}
            view={view}
            onBack={() => setChoosing(false)}
          />
        </div>
      ) : (
        <>
          {view.phase === 'active' ? (
            <GameBoard view={view} onIntent={onIntent} busy={actionPending} />
          ) : null}
          {feedback && view.phase === 'active' ? (
            <p className="room-live__error" role="alert">
              {feedback}
            </p>
          ) : null}
          {finishedLike ? (
            <ResultBlock view={view} onChooseAnother={() => setChoosing(true)} />
          ) : null}
          {view.phase === 'active' ? <SeatList view={view} /> : null}
        </>
      )}
      <div className="game-stage__foot u-row u-wrap">
        <ResignControl view={view} />
        {view.gameType === 'LUDO' && (view.phase === 'active' || finishedLike) ? (
          <Link
            className="btn ghost sm game-stage__board-link"
            data-ludo-open-board="true"
            href={`/room/${encodeURIComponent(view.roomId)}/ludo`}
            prefetch={prefetchFor(`/room/${encodeURIComponent(view.roomId)}/ludo`)}
          >
            Open Ludo board
          </Link>
        ) : null}
        {view.gameType === 'CHESS' && (view.phase === 'active' || finishedLike) ? (
          <Link
            className="btn ghost sm game-stage__board-link"
            data-chess-open-board="true"
            href={`/room/${encodeURIComponent(view.roomId)}/chess`}
            prefetch={prefetchFor(`/room/${encodeURIComponent(view.roomId)}/chess`)}
          >
            Open Chess board
          </Link>
        ) : null}
        <button type="button" className="btn main sm game-stage__return" onClick={onReturnToChat}>
          Return to chat
        </button>
        {finishedLike && !showPicker ? (
          <button type="button" className="btn ghost sm" onClick={onOpenPicker}>
            Game menu
          </button>
        ) : null}
      </div>
    </section>
  )
}
