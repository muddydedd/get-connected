'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ROOM_CAPACITY,
  ROOM_GAME_ACCESS,
  SOCKET_ERROR_MESSAGES,
  type RoomType,
} from '@getconnected/contracts'
import { MemberShell } from '@/components/shell/MemberShell'
import { Avatar } from '@/components/ui/Avatar'
import { prefetchFor } from '@/lib/navigation'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { useConnectionStore } from '@/stores/connection'
import { waitForConnection } from '@/stores/connection-ready'
import { useMatchmakingStore, type MatchmakingErrorCode } from '@/stores/matchmaking'
import { useSessionStore } from '@/stores/session'

/**
 * Room selection (Phase 12, UI12 / P12.01; reference 07).
 *
 * The original 640px chooser with two clean selectable rows: Duo (exactly 2
 * people, Chat, Chess and Ludo) and Squad (exactly 4 people, Chat and Ludo).
 * The avatar groups are the approved reference illustrations (kitty, anime,
 * mascot) and are decorative: they show the group size, never "students
 * waiting now". Picking a row joins that server queue (`queue:join`) and opens
 * `/matchmaking`; a member or a guest with a live nickname session can both
 * do this. Nothing here invents a queue or a participant: the state comes
 * from the server acknowledgement.
 */

const GAME_LABEL: Readonly<Record<string, string>> = {
  chat: 'Chat',
  chess: 'Chess',
  ludo: 'Ludo',
}

/** "Chat, Chess and Ludo" from the contract's game access list. */
function gameList(roomType: RoomType): string {
  const names = ROOM_GAME_ACCESS[roomType].map((game) => GAME_LABEL[game] ?? game)
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** Two literal spaces around the dot, exactly as in reference 07. */
function roomDetail(roomType: RoomType): string {
  return `${ROOM_CAPACITY[roomType]} people  \u00b7  ${gameList(roomType)}`
}

interface RoomOption {
  readonly roomType: RoomType
  readonly title: string
  /** Approved illustration keys, in reference order (decorative). */
  readonly avatars: readonly string[]
}

export const ROOM_OPTIONS: readonly RoomOption[] = [
  { roomType: 'duo', title: 'Duo', avatars: ['av-02', 'av-03'] },
  { roomType: 'squad', title: 'Squad', avatars: ['av-02', 'av-03', 'av-06', 'av-01'] },
]

/**
 * Reference 07/08 highlight the second rail glyph; in the app's RAIL_ITEMS
 * order that is the games key (grid = rooms, ring = games, then friends,
 * chats, bell), so the room screens mark that slot the way the references do.
 */
const RAIL_ACTIVE = 'games' as const

const AVATAR_SIZE = 44
/** 24% overlap of the previous circle, like the reference stack. */
const AVATAR_OVERLAP = -AVATAR_SIZE * 0.24

function errorMessage(code: MatchmakingErrorCode): string {
  if (code === 'UNAVAILABLE') {
    return 'We couldn\u2019t reach the matching service. Check your connection and try again.'
  }
  return SOCKET_ERROR_MESSAGES[code]
}

function roomTypeLabel(roomType: RoomType): string {
  return roomType === 'duo' ? 'Duo' : 'Squad'
}

export function RoomsView() {
  const router = useRouter()
  const qa = useMemo(() => readVisualQaFixture(), [])
  const fixture = qa?.matchmaking ?? null
  const sessionStatus = useSessionStore((state) => state.status)
  const role = useSessionStore((state) => state.session.role)
  const hydrate = useSessionStore((state) => state.hydrate)
  const snapshot = useMatchmakingStore((state) => state.snapshot)
  const pending = useMatchmakingStore((state) => state.pending)
  const pendingRoomType = useMatchmakingStore((state) => state.pendingRoomType)
  const error = useMatchmakingStore((state) => state.error)
  const join = useMatchmakingStore((state) => state.join)
  const sync = useMatchmakingStore((state) => state.sync)
  const [choosing, setChoosing] = useState<RoomType | null>(null)
  // Cancels a pending wait when the screen unmounts, so a click made while the
  // socket was still connecting never joins a queue after the visitor left.
  const waitingRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (fixture) return
    void hydrate()
  }, [fixture, hydrate])

  useEffect(
    () => () => {
      waitingRef.current?.abort()
      waitingRef.current = null
    },
    [],
  )

  const ready = fixture !== null || sessionStatus === 'ready'

  useEffect(() => {
    if (fixture || !ready) return
    if (role === 'anonymous') router.replace('/guest')
  }, [fixture, ready, role, router])

  // The recovery path: ask the server for this principal's real state so an
  // existing search or room (including one started in another tab) is shown
  // instead of offering a second queue entry. The request is only sent once
  // the realtime channel is connected (a fresh tab's socket may still be
  // handshaking when the session hydrates) and again after every reconnect.
  const connectionStatus = useConnectionStore((state) => state.status)
  useEffect(() => {
    if (fixture || !ready || role === 'anonymous') return
    if (connectionStatus !== 'connected') return
    void sync()
  }, [fixture, ready, role, connectionStatus, sync])

  const busy = pending === 'join' || choosing !== null
  const activeState = !fixture && snapshot && snapshot.state !== 'idle' ? snapshot.state : null

  async function choose(roomType: RoomType) {
    if (busy) return
    if (fixture) {
      router.push('/matchmaking')
      return
    }
    // Already searching or in a room: the search screen shows the real state.
    if (activeState) {
      router.push('/matchmaking')
      return
    }
    setChoosing(roomType)
    const abort = new AbortController()
    waitingRef.current?.abort()
    waitingRef.current = abort
    try {
      // The socket may still be handshaking (fresh page) or reconnecting
      // (dropped transport). Emitting now would fail at once with UNAVAILABLE
      // and lose the click, so wait for the channel instead. `unavailable`
      // swaps in the connection boundary; an unmount aborts the wait.
      if (useConnectionStore.getState().status !== 'connected') {
        const ready = await waitForConnection(abort.signal)
        if (!ready || abort.signal.aborted) return
      }
      const queued = await join(roomType)
      if (queued) router.push('/matchmaking')
      // A penalty is a server decision with its own countdown screen: send the
      // caller there instead of leaving them on the chooser with a refusal.
      else if (useMatchmakingStore.getState().error === 'PENALTY_ACTIVE') router.replace('/penalty')
    } finally {
      if (waitingRef.current === abort) waitingRef.current = null
      setChoosing(null)
    }
  }

  if (!ready) {
    return (
      <MemberShell width={640} active={RAIL_ACTIVE} wrapClassName="shell-wrap--rooms">
        <p role="status" className="mut rooms-status">
          {'Checking your session\u2026'}
        </p>
      </MemberShell>
    )
  }

  const resume =
    activeState === 'in_room' && snapshot?.room
      ? {
          text: `You\u2019re already in a ${roomTypeLabel(snapshot.room.roomType)} room.`,
          link: 'Open your room',
        }
      : activeState === 'queued' || activeState === 'reserved'
        ? {
            text: `You\u2019re already searching for a ${roomTypeLabel(
              snapshot?.queue?.roomType ?? snapshot?.reservation?.roomType ?? 'duo',
            )} room.`,
            link: 'Back to your search',
          }
        : null

  return (
    <MemberShell width={640} active={RAIL_ACTIVE} wrapClassName="shell-wrap--rooms">
      <div className="rooms-stack">
        <div className="rooms-head">
          <h1>
            Choose a <i>room.</i>
          </h1>
          <p>{'We\u2019ll look for students with shared interests.'}</p>
        </div>

        {resume ? (
          <div className="rooms-resume" role="status">
            <span>{resume.text}</span>
            <Link
              className="rooms-resume__link"
              href="/matchmaking"
              prefetch={prefetchFor('/matchmaking')}
            >
              {resume.link}
            </Link>
          </div>
        ) : null}

        {error && !busy ? (
          <p className="rooms-error" role="alert">
            {errorMessage(error)}
          </p>
        ) : null}

        <div className="rooms-list" role="group" aria-label="Room types">
          {ROOM_OPTIONS.map((option) => {
            const isChoosing =
              choosing === option.roomType ||
              (pendingRoomType === option.roomType && pending === 'join')
            return (
              <button
                key={option.roomType}
                type="button"
                className="rooms-row"
                data-room-type={option.roomType}
                aria-busy={isChoosing || undefined}
                disabled={busy && !isChoosing}
                onClick={() => {
                  void choose(option.roomType)
                }}
              >
                <span className="rooms-row__avatars" aria-hidden="true">
                  {option.avatars.map((avatarKey, index) => (
                    <Avatar
                      key={`${option.roomType}-${avatarKey}`}
                      avatarKey={avatarKey}
                      size={AVATAR_SIZE}
                      ring
                      style={index === 0 ? undefined : { marginLeft: AVATAR_OVERLAP }}
                    />
                  ))}
                </span>
                <span className="rooms-row__text">
                  <span className="rooms-row__title">{option.title}</span>
                  <small>{roomDetail(option.roomType)}</small>
                </span>
                <span className="u-grow" />
                <svg
                  className="rooms-row__arrow"
                  width="25"
                  height="25"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="M4 11v2h16v-2zm12 2v2h2v-2zm-2 2v2h2v-2zm-2 2v2h2v-2zm4-6V9h2v2z" />
                  <path d="M14 15V7h2v8zm-2 2V5h2v12z" />
                </svg>
              </button>
            )
          })}
        </div>

        <div className="rooms-note">
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M4 2h16v2H4zM2 4h2v10H2zm18 0h2v10h-2zM4 14h2v2H4zm2 2h2v2H6zm4 4h4v2h-4zm10-6h-2v2h2zm-2 2h-2v2h2zm-2 2h-2v2h2zm-6 0H8v2h2z" />
          </svg>
          <span>You can leave a room at any time.</span>
        </div>
      </div>
    </MemberShell>
  )
}
