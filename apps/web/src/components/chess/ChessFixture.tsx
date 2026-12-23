'use client'

import { useEffect, useState } from 'react'
import { chessTimeControlLabel, type ChessSnapshot } from '@getconnected/contracts'
import { Avatar } from '@/components/ui/Avatar'
import { ChatGlyph, SendGlyph } from '@/components/ludo/LudoParts'
import { ChessBoard } from '@/components/chess/ChessBoard'
import {
  ChessNav,
  ChessPlayerStrip,
  EllipsisGlyph,
  FlagGlyph,
  HandGlyph,
} from '@/components/chess/ChessParts'
import { formatChessPairs } from '@/lib/chess'
import { useSessionStore } from '@/stores/session'

/**
 * Isolated visual-QA fixture for screen 12 (`/room/:id/chess`), Phase 19 UI19.
 *
 * Rendered ONLY when `window.__GC_QA__.chess` is installed by the capture
 * scenario or an isolated spec. It reproduces the reference's resting state:
 * a Blitz game after 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6 with White to play, Nadia
 * (#Y82A, Black, 04:42) above the approved 576px board and Muddy (#4Y22,
 * White, 04:38) below it, "Your turn", the three move pairs, the Offer draw /
 * Resign rows and the slim chat ("Good luck!" / "You too!"). The two clocks
 * are frozen fixture values in this isolated capture only - a real game's
 * clocks are owned by the server and derived from `serverTime`.
 *
 * Nothing here is simulated for a visitor: a real visitor never has the
 * fixture and always gets the live screen (`ChessLive`).
 */

export interface ChessFixtureProps {
  roomId?: string
}

const FIXTURE_TIME_CONTROL = { initialSeconds: 300, incrementSeconds: 0 } as const

/** Reference 12 position: Blitz after 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6, White to play. */
export const CHESS_FIXTURE_FEN =
  'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4'

export const CHESS_FIXTURE_SNAPSHOT: ChessSnapshot = {
  variant: 'chess',
  fen: CHESS_FIXTURE_FEN,
  turn: 'w',
  turnSeat: 0,
  check: false,
  phase: 'playing',
  moves: [
    {
      ply: 1,
      san: 'e4',
      from: 'e2',
      to: 'e4',
      colour: 'w',
      piece: 'p',
      captured: null,
      promotion: null,
      check: false,
      checkmate: false,
    },
    {
      ply: 2,
      san: 'e5',
      from: 'e7',
      to: 'e5',
      colour: 'b',
      piece: 'p',
      captured: null,
      promotion: null,
      check: false,
      checkmate: false,
    },
    {
      ply: 3,
      san: 'Nf3',
      from: 'g1',
      to: 'f3',
      colour: 'w',
      piece: 'n',
      captured: null,
      promotion: null,
      check: false,
      checkmate: false,
    },
    {
      ply: 4,
      san: 'Nc6',
      from: 'b8',
      to: 'c6',
      colour: 'b',
      piece: 'n',
      captured: null,
      promotion: null,
      check: false,
      checkmate: false,
    },
    {
      ply: 5,
      san: 'Bc4',
      from: 'f1',
      to: 'c4',
      colour: 'w',
      piece: 'b',
      captured: null,
      promotion: null,
      check: false,
      checkmate: false,
    },
    {
      ply: 6,
      san: 'Nf6',
      from: 'g8',
      to: 'f6',
      colour: 'b',
      piece: 'n',
      captured: null,
      promotion: null,
      check: false,
      checkmate: false,
    },
  ],
  lastMove: { from: 'g8', to: 'f6' },
  captured: { w: [], b: [] },
  // Frozen test clocks for the visual state only: Black 04:42, White 04:38.
  clock: {
    initialMs: 300_000,
    incrementMs: 0,
    whiteMs: 278_000,
    blackMs: 282_000,
    runningSince: null,
  },
  drawOfferBy: null,
  finished: null,
}

const FIXTURE_CHAT = [
  { id: 'c1', who: 'Nadia', avatarKey: 'av-02', text: 'Good luck!' },
  { id: 'c2', who: 'You', avatarKey: 'av-01', text: 'You too!' },
] as const

export function ChessFixture({ roomId = 'duo' }: ChessFixtureProps) {
  const hydrate = useSessionStore((state) => state.hydrate)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
    void hydrate()
  }, [hydrate])

  const snapshot = CHESS_FIXTURE_SNAPSHOT
  const history = formatChessPairs(snapshot.moves, 3)

  return (
    <div
      className="room-fixture chess-fixture"
      data-fixture="true"
      data-fixture-kind="chess"
      data-ready={mounted ? 'true' : 'false'}
      data-room-id={roomId}
    >
      <ChessNav roomHref={`/room/${encodeURIComponent(roomId)}`} />
      <main className="chess-page">
        <div className="chess-grid">
          <div className="chess-main">
            <ChessPlayerStrip
              colour="b"
              name="Nadia"
              tag="#Y82A"
              avatarKey="av-02"
              live
              clock="04:42"
              active={false}
            />
            <ChessBoard snapshot={snapshot} fixture />
            <ChessPlayerStrip
              colour="w"
              name="Muddy"
              tag="#4Y22"
              avatarKey="av-01"
              live
              clock="04:38"
              active
            />
          </div>

          <div className="chess-side">
            <div className="chess-side__titles">
              <h2>Chess</h2>
              <small>{chessTimeControlLabel(FIXTURE_TIME_CONTROL)}</small>
            </div>

            <div className="chess-info">
              <div className="chess-between">
                <small>Your turn</small>
                <EllipsisGlyph />
              </div>
              <div className="line" />
              <div className="chess-between chess-history" data-chess-history="true">
                {history.map((line) => (
                  <small key={line}>{line}</small>
                ))}
              </div>
              <div className="chess-row" style={{ gap: 24 }}>
                <div className="chess-action">
                  <HandGlyph />
                  Offer draw
                </div>
                <div className="chess-action">
                  <FlagGlyph />
                  Resign
                </div>
              </div>
            </div>

            <div className="chess-grow" aria-hidden="true" />
            <div className="line" />

            <div className="chess-chat" data-chess-chat="true">
              <div className="chess-between chess-chat__head">
                <h3>Chat</h3>
                <ChatGlyph />
              </div>
              <div className="chess-chat__log" role="log" aria-label="Fixture game chat">
                {FIXTURE_CHAT.map((line) => (
                  <div key={line.id} className="chess-msg">
                    <Avatar
                      avatarKey={line.avatarKey}
                      size={28}
                      style={{ backgroundRepeat: 'repeat' }}
                    />
                    <small>{line.who}</small>
                    <span className="chess-msg__body">{line.text}</span>
                  </div>
                ))}
              </div>
              <div className="input chess-composer" aria-hidden="true">
                <div className="chess-grow" style={{ color: 'var(--m)' }}>
                  {'Message\u2026'}
                </div>
                <span className="chess-composer__send" style={{ color: 'var(--m)' }}>
                  <SendGlyph />
                </span>
              </div>
            </div>
          </div>
        </div>
      </main>
      <p className="sr-only">
        Isolated Chess board fixture for the Phase 19 visual review. Real Chess games are live at
        this route for the two players of a Duo room.
      </p>
    </div>
  )
}
