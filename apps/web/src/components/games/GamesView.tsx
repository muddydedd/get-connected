'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { GAME_LABELS, type GamesOverview } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { MemberShell } from '@/components/shell/MemberShell'
import { PublicShell } from '@/components/shell/PublicShell'
import { fetchGamesOverview } from '@/lib/games-api'
import { prefetchFor } from '@/lib/navigation'
import { ApiRequestError } from '@/lib/signup-api'
import { useProfileStore } from '@/stores/profile'
import { useSessionStore } from '@/stores/session'

/**
 * Public Games view (Phase 17, P17.03): `/games`.
 *
 * Lists the multiplayer catalogue from `GET /api/games` - each game with its
 * players, the room types it can start in and its blurb. A game is only
 * offered when its adapter is ready on the server (`ready: true`); anything
 * without a ready adapter is shown honestly as "Not open yet" and never as a
 * playable button. Starting a game always happens inside a room (the gamepad
 * in the chat rail, or an invitation to a friend), so the calls to action
 * lead to rooms and to Messages rather than starting anything here.
 */

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly overview: GamesOverview }
  | { readonly status: 'error'; readonly message: string }

function playersLine(min: number, max: number): string {
  if (min === max) return min === 1 ? '1 player' : `${min} players`
  return `${min}-${max} players`
}

function roomsLine(roomTypes: readonly ('duo' | 'squad')[]): string {
  const labels = roomTypes.map((type) => (type === 'duo' ? 'Duo' : 'Squad'))
  const joined = labels.join(' or ')
  return roomTypes.length > 1 ? `Starts in ${joined} rooms` : `Starts in ${joined} rooms only`
}

function errorCopy(caught: unknown): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return 'The games list is unavailable right now.'
}

export function GamesView() {
  const hydrate = useSessionStore((state) => state.hydrate)
  const sessionStatus = useSessionStore((state) => state.status)
  const role = useSessionStore((state) => state.session.role)
  const self = useProfileStore((state) => state.self)
  const loadProfile = useProfileStore((state) => state.load)
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [tick, setTick] = useState(0)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  const member = sessionStatus === 'ready' && role === 'member'

  useEffect(() => {
    if (member) void loadProfile()
  }, [member, loadProfile])

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: 'loading' })
    fetchGamesOverview(controller.signal)
      .then((overview) => {
        if (!controller.signal.aborted) setState({ status: 'ready', overview })
      })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) {
          setState({ status: 'error', message: errorCopy(caught) })
        }
      })
    return () => controller.abort()
  }, [tick])

  const content = (
    <section className="games-view" data-games-view="true" data-session-role={role}>
      <header className="games-view__head">
        <p className="eyebrow">Games</p>
        <h1>Play together in your rooms</h1>
        <p className="mut">
          Ludo and Chess live inside getconnected rooms. Start a game from the gamepad in a room you
          are already in, or invite a friend to a private room. Everyone in the room has to agree
          before a game starts, and the chat stays open while you play.
        </p>
      </header>

      <div className="games-view__catalogue" aria-live="polite">
        {state.status === 'loading' ? (
          <p className="mut games-view__status" role="status">
            {'Checking which games are ready\u2026'}
          </p>
        ) : null}
        {state.status === 'error' ? (
          <div className="games-view__error" role="alert">
            <p>{state.message}</p>
            <button type="button" className="btn ghost sm" onClick={() => setTick((n) => n + 1)}>
              <PixelIcon name="retry" size={15} />
              Retry
            </button>
          </div>
        ) : null}
        {state.status === 'ready' ? (
          <ul className="games-view__list">
            {state.overview.games.map((entry) => (
              <li
                key={entry.gameType}
                className="games-card"
                data-game={entry.gameType.toLowerCase()}
                data-ready={entry.ready ? 'true' : 'false'}
              >
                <div className="games-card__top">
                  <span className="games-card__icon" aria-hidden="true">
                    <PixelIcon name="games" size={22} />
                  </span>
                  <div className="games-card__titles">
                    <h2>{entry.label}</h2>
                    <small>
                      {playersLine(entry.players.min, entry.players.max)}
                      {' \u00b7 '}
                      {roomsLine(entry.roomTypes)}
                    </small>
                  </div>
                  <span className={entry.ready ? 'tag sel' : 'tag'}>
                    {entry.ready ? 'Ready' : 'Not open yet'}
                  </span>
                </div>
                <p>{entry.blurb}</p>
                <small className="mut games-card__note">
                  {entry.ready
                    ? `Open a room and pick ${GAME_LABELS[entry.gameType]} from the gamepad to invite everyone in it.`
                    : `${GAME_LABELS[entry.gameType]} is not playable yet. It opens here as soon as its board is ready; nothing is simulated in the meantime.`}
                </small>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <section className="games-view__how" aria-labelledby="games-how-title">
        <h2 id="games-how-title">How a game starts</h2>
        <ol className="games-view__steps">
          <li>
            <b>Find a room or a friend.</b>
            <span className="mut">
              Get matched into a Duo or Squad room, or invite an eligible friend to a private room
              from Messages.
            </span>
          </li>
          <li>
            <b>Open the gamepad and pick a game.</b>
            <span className="mut">
              Ludo seats two in Duo and all four in Squad. Chess is Duo only. The invitation tells
              everyone which game is proposed.
            </span>
          </li>
          <li>
            <b>Everyone agrees, then play.</b>
            <span className="mut">
              The game starts once every player accepts. If anyone declines or the invitation
              expires, the room returns to chat. Results are saved once, and a rematch needs
              everyone to agree again.
            </span>
          </li>
        </ol>
      </section>

      <div className="games-view__cta u-row u-wrap">
        {member ? (
          <>
            <Link className="btn main" href="/rooms" prefetch={prefetchFor('/rooms')}>
              Find a room
            </Link>
            <Link className="btn ghost" href="/messages" prefetch={prefetchFor('/messages')}>
              Invite a friend
            </Link>
          </>
        ) : (
          <>
            <Link className="btn main" href="/guest" prefetch={prefetchFor('/guest')}>
              Play as a guest
            </Link>
            <Link className="btn ghost" href="/signup" prefetch={prefetchFor('/signup')}>
              Create an account
            </Link>
          </>
        )}
      </div>
    </section>
  )

  if (member) {
    return (
      <MemberShell active="games" avatarKey={self?.avatarKey ?? null}>
        {content}
      </MemberShell>
    )
  }
  return <PublicShell footer>{content}</PublicShell>
}
