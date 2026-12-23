'use client'

import { useEffect, useState } from 'react'
import { Avatar } from '@/components/ui/Avatar'
import { LudoBoard } from '@/components/ludo/LudoBoard'
import {
  ChatGlyph,
  CubeGlyph,
  DiceGlyph,
  LudoNav,
  LudoSeatLabels,
  SendGlyph,
} from '@/components/ludo/LudoParts'
import { LUDO_SEAT_HEX, ludoRoomLine, type LudoSnapshot } from '@/lib/ludo'
import { useSessionStore } from '@/stores/session'

/**
 * Isolated visual-QA fixture for screen 11 (`/room/:id/ludo`), Phase 18 UI18.
 *
 * Rendered ONLY when `window.__GC_QA__.ludo` is installed by the capture
 * scenario or an isolated spec. It reproduces the reference's resting state:
 * "Squad  /  4 players", You (red), Nadia (green), Rafi (blue) and Tisha
 * (yellow) around the approved 570px board; one token of every colour is out
 * on the track (red at step 2, green at step 3, blue at step 2, yellow at
 * step 1) and the other three sit in their base slots; "Your turn" with the
 * Roll dice action; the slim chat on the right with "Nadia  Who goes first?"
 * and "You  Looks like me!". Nothing here is simulated: a real visitor never
 * has the fixture and always gets the live screen.
 */

export interface LudoFixtureProps {
  roomId?: string
  roomType?: 'duo' | 'squad'
}

/** Reference 11 token placement: token index 2 is on the track, 0/1/3 in base. */
export const LUDO_FIXTURE_SNAPSHOT: LudoSnapshot = {
  variant: 'ludo',
  seats: 4,
  colours: ['red', 'green', 'blue', 'yellow'],
  tokens: [
    [-1, -1, 2, -1],
    [-1, -1, 3, -1],
    [-1, -1, 2, -1],
    [-1, -1, 1, -1],
  ],
  turnSeat: 0,
  phase: 'awaiting_roll',
  die: null,
  sixStreak: 0,
  ranked: [],
  moveCount: 0,
  rollCount: 0,
  lastAction: null,
}

const FIXTURE_SEATS = [
  { seat: 0, label: 'You', hex: LUDO_SEAT_HEX.red },
  { seat: 1, label: 'Nadia', hex: LUDO_SEAT_HEX.green },
  { seat: 2, label: 'Rafi', hex: LUDO_SEAT_HEX.blue },
  { seat: 3, label: 'Tisha', hex: LUDO_SEAT_HEX.yellow },
] as const

const FIXTURE_CHAT = [
  { id: 'l1', who: 'Nadia', avatarKey: 'av-02', text: 'Who goes first?' },
  { id: 'l2', who: 'You', avatarKey: 'av-01', text: 'Looks like me!' },
] as const

export function LudoFixture({ roomId = 'squad', roomType = 'squad' }: LudoFixtureProps) {
  const hydrate = useSessionStore((state) => state.hydrate)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
    void hydrate()
  }, [hydrate])

  const snapshot = LUDO_FIXTURE_SNAPSHOT

  return (
    <div
      className="room-fixture ludo-fixture"
      data-fixture="true"
      data-fixture-kind="ludo"
      data-ready={mounted ? 'true' : 'false'}
      data-room-id={roomId}
    >
      <LudoNav roomHref={`/room/${encodeURIComponent(roomId)}`} />
      <main className="ludo-page">
        <div className="ludo-grid">
          <div className="ludo-main">
            <LudoSeatLabels seats={FIXTURE_SEATS} />
            <LudoBoard snapshot={snapshot} readOnly fixture />
            <div className="ludo-foot">
              <span className="ludo-turn" data-ludo-turn="true">
                <CubeGlyph />
                Your turn
              </span>
              <button type="button" className="btn main" data-ludo-roll="true">
                <DiceGlyph />
                Roll dice
              </button>
            </div>
          </div>

          <div className="ludo-side">
            <div className="ludo-side__titles">
              <h2>Ludo</h2>
              <small>{ludoRoomLine(roomType)}</small>
            </div>
            <p className="ludo-side__hint">Roll a six to bring a new token into play.</p>
            <div className="ludo-side__spacer" aria-hidden="true" />
            <div className="ludo-side__line" />

            <div className="ludo-chat" data-ludo-chat="true">
              <div className="ludo-between ludo-chat__head">
                <h3>Chat</h3>
                <ChatGlyph />
              </div>
              <div className="ludo-chat__log" role="log" aria-label="Fixture game chat">
                {FIXTURE_CHAT.map((line) => (
                  <div key={line.id} className="ludo-msg">
                    {/* Reference 11 draws the 28px avatars with the browser's
                        default `repeat` background tiling; at this size the
                        tile edge changes the antialiased rim by a few levels. */}
                    <Avatar
                      avatarKey={line.avatarKey}
                      size={28}
                      style={{ backgroundRepeat: 'repeat' }}
                    />
                    <small>{line.who}</small>
                    <span className="ludo-msg__body">{line.text}</span>
                  </div>
                ))}
              </div>
              <div className="input ludo-composer" aria-hidden="true">
                <div className="ludo-grow" style={{ color: 'var(--m)' }}>
                  {'Message\u2026'}
                </div>
                <span className="ludo-composer__send" style={{ color: 'var(--m)' }}>
                  <SendGlyph />
                </span>
              </div>
            </div>
          </div>
        </div>
      </main>
      <p className="sr-only">
        Isolated Ludo board fixture for the Phase 18 visual review. Real Ludo games are live at this
        route for players in a Duo or Squad room.
      </p>
    </div>
  )
}
