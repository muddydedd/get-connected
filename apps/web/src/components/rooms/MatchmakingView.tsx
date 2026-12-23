'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useState } from 'react'
import {
  SOCKET_ERROR_MESSAGES,
  type MatchmakingSnapshot,
  type RoomMember,
  type RoomType,
} from '@getconnected/contracts'
import { MemberShell } from '@/components/shell/MemberShell'
import { Avatar } from '@/components/ui/Avatar'
import { prefetchFor } from '@/lib/navigation'
import { readVisualQaFixture, type MatchmakingQaFixture } from '@/lib/qa-fixture'
import { useConnectionStore } from '@/stores/connection'
import { useMatchmakingStore, type MatchmakingErrorCode } from '@/stores/matchmaking'
import { useSessionStore } from '@/stores/session'

/**
 * Matchmaking search (Phase 12, UI12 / P12.01-P12.05; reference 08).
 *
 * One centred column in a 728px stage: the 285px plate holding the dashed
 * search ring, the hero motif inside it, the status heading, the room type
 * with elapsed search time and Cancel. Every value shown comes from the
 * caller's server-reported state (`queue:join`, `room:snapshot`, `match:found`,
 * `queue:cancel`); the fixture only stands in during isolated captures with a
 * frozen test elapsed time (00:08). Motion, when the visitor enabled it, stays
 * inside the 250px ring - nothing is drawn outside it.
 *
 * States: loading (waiting for the first snapshot), queued (searching),
 * reserved (seats held, room being finalised), in_room (match found) and idle
 * (nothing running: honest panel with the way back to the chooser).
 */

type ScreenState = 'loading' | 'idle' | 'queued' | 'reserved' | 'in_room'

interface ScreenView {
  readonly state: ScreenState
  readonly roomType: RoomType | null
  readonly elapsedSeconds: number
  readonly snapshot: MatchmakingSnapshot | null
}

/** Reference 08 highlights the second rail glyph (see RoomsView RAIL_ACTIVE). */
const RAIL_ACTIVE = 'games' as const

const POLL_INTERVAL_MS = 3000
const CLOCK_TICK_MS = 250

function roomTypeLabel(roomType: RoomType): string {
  return roomType === 'duo' ? 'Duo' : 'Squad'
}

function formatElapsed(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

/** Reference 08 separates room type, dot and clock with ideographic spaces. */
function searchLine(roomType: RoomType, elapsedSeconds: number): string {
  return `${roomTypeLabel(roomType)} room\u3000\u00b7\u3000${formatElapsed(elapsedSeconds)}`
}

function errorMessage(code: MatchmakingErrorCode): string {
  if (code === 'UNAVAILABLE') {
    return 'We couldn\u2019t reach the matching service. Check your connection and try again.'
  }
  return SOCKET_ERROR_MESSAGES[code]
}

function realView(snapshot: MatchmakingSnapshot | null, syncAt: number, now: number): ScreenView {
  if (!snapshot) return { state: 'loading', roomType: null, elapsedSeconds: 0, snapshot: null }
  if (snapshot.state === 'queued' && snapshot.queue) {
    const atReceipt = snapshot.serverTime - snapshot.queue.joinedAt
    const since = Math.max(0, now - syncAt)
    return {
      state: 'queued',
      roomType: snapshot.queue.roomType,
      elapsedSeconds: Math.max(0, Math.floor((atReceipt + since) / 1000)),
      snapshot,
    }
  }
  if (snapshot.state === 'reserved' && snapshot.reservation) {
    return {
      state: 'reserved',
      roomType: snapshot.reservation.roomType,
      elapsedSeconds: 0,
      snapshot,
    }
  }
  if (snapshot.state === 'in_room' && snapshot.room) {
    return { state: 'in_room', roomType: snapshot.room.roomType, elapsedSeconds: 0, snapshot }
  }
  return { state: 'idle', roomType: null, elapsedSeconds: 0, snapshot }
}

/** Isolated capture state: everything frozen, including the elapsed label. */
function fixtureView(fixture: MatchmakingQaFixture): ScreenView {
  const state = fixture.state ?? 'idle'
  const roomType = fixture.roomType ?? 'duo'
  if (fixture.room && fixture.self) {
    const snapshot: MatchmakingSnapshot = {
      state: 'in_room',
      queue: null,
      reservation: null,
      room: fixture.room,
      self: fixture.self,
      serverTime: 0,
    }
    return { state, roomType, elapsedSeconds: fixture.elapsedSeconds ?? 0, snapshot }
  }
  return {
    state,
    roomType,
    elapsedSeconds: fixture.elapsedSeconds ?? 0,
    snapshot: null,
  }
}

function MemberChip({ member }: { member: RoomMember }) {
  if (member.kind === 'member') {
    return (
      <span className="mm-member">
        <Avatar avatarKey={member.avatarKey} size={40} />
        <span>{member.nickname}</span>
      </span>
    )
  }
  return (
    <span className="mm-member">
      <span className="mm-member__guest" aria-hidden="true">
        {member.nickname.slice(0, 1).toUpperCase()}
      </span>
      <span>{member.nickname}</span>
    </span>
  )
}

export function MatchmakingView() {
  const router = useRouter()
  const qa = useMemo(() => readVisualQaFixture(), [])
  const fixture = qa?.matchmaking ?? null
  const sessionStatus = useSessionStore((state) => state.status)
  const role = useSessionStore((state) => state.session.role)
  const hydrate = useSessionStore((state) => state.hydrate)
  const snapshot = useMatchmakingStore((state) => state.snapshot)
  const syncAt = useMatchmakingStore((state) => state.syncAt)
  const pending = useMatchmakingStore((state) => state.pending)
  const pendingRoomType = useMatchmakingStore((state) => state.pendingRoomType)
  const error = useMatchmakingStore((state) => state.error)
  const sync = useMatchmakingStore((state) => state.sync)
  const cancel = useMatchmakingStore((state) => state.cancel)
  const connectionStatus = useConnectionStore((state) => state.status)
  const [now, setNow] = useState(() => Date.now())
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    if (fixture) return
    void hydrate()
  }, [fixture, hydrate])

  const ready = fixture !== null || sessionStatus === 'ready'

  useEffect(() => {
    if (fixture || !ready) return
    if (role === 'anonymous') router.replace('/guest')
  }, [fixture, ready, role, router])

  // Recovery: ask the server once the page is allowed to talk, and again
  // whenever the realtime channel (re)connects after a drop.
  useEffect(() => {
    if (fixture || !ready || role === 'anonymous') return
    void sync()
  }, [fixture, ready, role, sync])

  useEffect(() => {
    if (fixture || !ready || role === 'anonymous') return
    if (connectionStatus !== 'connected') return
    void sync()
  }, [fixture, ready, role, connectionStatus, sync])

  const view: ScreenView = fixture ? fixtureView(fixture) : realView(snapshot, syncAt, now)

  // Search clock: ticks only while a real search is running.
  useEffect(() => {
    if (fixture) return
    if (view.state !== 'queued' && view.state !== 'reserved') return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS)
    return () => clearInterval(timer)
  }, [fixture, view.state])

  // Cross-tab convergence: while searching, re-read the server's state now
  // and then (another tab may have cancelled, or a room may have opened).
  // The matched screen polls too: a room can be dissolved by the server
  // without this tab acting (the partner was penalized or left), and the
  // snapshot is how this screen learns to show the honest idle state.
  useEffect(() => {
    if (fixture || !ready || role === 'anonymous') return
    if (
      view.state !== 'queued' &&
      view.state !== 'reserved' &&
      view.state !== 'loading' &&
      view.state !== 'in_room'
    )
      return
    const timer = setInterval(() => {
      void sync()
    }, POLL_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [fixture, ready, role, view.state, sync])

  async function handleCancel() {
    if (leaving || pending === 'cancel' || pending === 'join') return
    if (fixture) {
      router.replace('/rooms')
      return
    }
    setLeaving(true)
    try {
      const idle = await cancel()
      // Cancelled searches are dismissed at once; a failed cancel keeps the
      // screen and shows the honest error so nothing pretends to be stopped.
      if (idle) router.replace('/rooms')
    } finally {
      setLeaving(false)
    }
  }

  if (!ready) {
    return (
      <MemberShell width={840} active={RAIL_ACTIVE} wrapClassName="shell-wrap--matchmaking">
        <div className="mm-stage">
          <p role="status" className="mut">
            {'Checking your session\u2026'}
          </p>
        </div>
      </MemberShell>
    )
  }

  const { state, roomType, elapsedSeconds } = view
  const cancelling = leaving || pending === 'cancel'
  const busyJoin = pending === 'join'
  // While a join ack is in flight (for example after a reload race) the
  // requested type is shown, never an invented elapsed time.
  const shownType: RoomType | null = roomType ?? pendingRoomType
  const searching = state === 'queued' || state === 'reserved'
  const heading =
    state === 'in_room' ? (
      <>
        You&apos;re in a <i>room.</i>
      </>
    ) : state === 'idle' && !busyJoin ? (
      <>
        No search <i>running.</i>
      </>
    ) : (
      <>
        Finding a <i>match.</i>
      </>
    )

  let statusLine: string
  if (state === 'queued' && shownType) {
    statusLine = searchLine(shownType, elapsedSeconds)
  } else if (state === 'reserved' && shownType) {
    statusLine = `${roomTypeLabel(shownType)} room\u3000\u00b7\u3000matched`
  } else if (state === 'in_room' && shownType) {
    statusLine = `${roomTypeLabel(shownType)} room`
  } else if (busyJoin && shownType) {
    statusLine = `${roomTypeLabel(shownType)} room\u3000\u00b7\u3000starting\u2026`
  } else if (state === 'loading') {
    statusLine = 'Checking your search\u2026'
  } else {
    statusLine = 'Choose a room to start matching.'
  }

  return (
    <MemberShell width={840} active={RAIL_ACTIVE} wrapClassName="shell-wrap--matchmaking">
      <div className="mm-stage">
        <div className="mm-col">
          <div className="u-center">
            <div className="plate u-center mm-plate" data-mm-state={state}>
              <div className="mm-ring">
                {/* Decorative connection wave: live searches only, never in a
                    frozen capture, and clipped to the 250px ring by CSS. */}
                {!fixture && (state === 'queued' || state === 'reserved' || busyJoin) ? (
                  <span className="mm-ring__wave" aria-hidden="true" />
                ) : null}
              </div>
              {/* Static motif: like the reference `.art`, it is an absolutely
                  positioned child of the flex plate, so it takes the plate's
                  centred static position (no translate rounding). */}
              <span className="mm-ring__art" aria-hidden="true" />
            </div>
          </div>

          <h1>{heading}</h1>
          <small className="mm-status">{statusLine}</small>

          {error && !cancelling ? (
            <p className="mm-error" role="alert">
              {errorMessage(error)}
            </p>
          ) : null}

          {state === 'in_room' && view.snapshot?.room ? (
            <>
              <div className="mm-members" aria-label="People in this room">
                {view.snapshot.room.members.map((member) => (
                  <MemberChip
                    key={member.kind === 'member' ? member.publicRef : `guest-${member.guestId}`}
                    member={member}
                  />
                ))}
              </div>
              <Link
                className="btn main"
                href={`/room/${encodeURIComponent(view.snapshot.room.roomId)}`}
                prefetch={prefetchFor(`/room/${view.snapshot.room.roomId}`)}
              >
                Open room
              </Link>
            </>
          ) : searching || busyJoin ? (
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                void handleCancel()
              }}
              disabled={cancelling}
              aria-busy={cancelling || undefined}
            >
              Cancel
            </button>
          ) : state === 'idle' ? (
            <Link className="btn main" href="/rooms" prefetch={prefetchFor('/rooms')}>
              Choose a room
            </Link>
          ) : null}
        </div>
      </div>
    </MemberShell>
  )
}
