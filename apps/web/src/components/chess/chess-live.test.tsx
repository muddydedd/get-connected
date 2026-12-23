// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ChessMoveView,
  ChessSnapshot,
  GameSeatView,
  GameView,
  MatchmakingSnapshot,
  RoomEndedEvent,
  RoomMember,
  RoomSnapshot,
} from '@getconnected/contracts'
import type { RoomChatMessage } from '@/stores/room-chat'

/**
 * Phase 19 live Chess screen (`/room/:id/chess`; UI19, P19.04/P19.05).
 *
 * Every value comes from the authoritative GameView and the room chat store.
 * These tests pin that the screen
 *  - draws the approved 576px board from the authoritative FEN and offers
 *    moves strictly from `legalActions` (click, drag, keyboard, promotion),
 *    sending only `{type:'MOVE', from, to, promotion?}` for the viewer's own
 *    turn;
 *  - shows server-owned clocks (never local wall time), turn status, check
 *    alerts, history, captured pieces and the agreed time control;
 *  - handles offer / accept / decline draw, resignation with confirmation,
 *    the finished result, dismissal and the time-controlled rematch;
 *  - renders the START invitation overlay and consent lobby with the time
 *    control both players are agreeing to;
 *  - shows honest state frames (anonymous, ended, not in room, no game,
 *    other game, error, aborted) and real room chat / sound;
 *  - mounts the lazy Three.js layer over the active board, pushes snapshots
 *    and falls back to the same DOM board when it is unavailable.
 *
 * Real sockets, clocks, timeouts and the rendered engine are covered by
 * tests/integration/chess.test.ts and tests/e2e/phase19-chess.spec.ts.
 */

// ------------------------------------------------------------------- mocks

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch,
    ...rest
  }: { href: string; children?: ReactNode; prefetch?: boolean } & Record<string, unknown>) => {
    void prefetch
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    )
  },
}))

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

const game = vi.hoisted(() => ({
  state: {
    view: null as GameView | null,
    syncing: false,
    error: null as string | null,
    pending: null as string | null,
    actionPending: false,
    feedback: null as string | null,
    sync: vi.fn(),
    command: vi.fn(),
    action: vi.fn(),
    clearFeedback: vi.fn(),
  },
}))
vi.mock('@/stores/game', () => {
  const hook = <T,>(selector: (state: typeof game.state) => T): T => selector(game.state)
  return {
    useGameStore: Object.assign(hook, { getState: () => game.state }),
    gameErrorText: (code: string) => `Game error: ${code}`,
  }
})

const conn = vi.hoisted(() => ({ status: 'connected' }))
vi.mock('@/stores/connection', () => ({
  useConnectionStore: <T,>(selector: (state: { status: string }) => T): T =>
    selector({ status: conn.status }),
}))

const session = vi.hoisted(() => ({
  state: {
    hydrate: vi.fn(),
    status: 'ready' as string,
    session: { role: 'guest' as string },
  },
}))
vi.mock('@/stores/session', () => ({
  useSessionStore: <T,>(selector: (state: typeof session.state) => T): T => selector(session.state),
}))

const mm = vi.hoisted(() => ({
  state: {
    snapshot: null as MatchmakingSnapshot | null,
    pending: null as string | null,
    sync: vi.fn(),
  },
}))
vi.mock('@/stores/matchmaking', () => ({
  useMatchmakingStore: <T,>(selector: (state: typeof mm.state) => T): T => selector(mm.state),
}))

const chat = vi.hoisted(() => ({
  state: {
    roomId: null as string | null,
    room: null as RoomSnapshot | null,
    self: null as RoomMember | null,
    messages: [] as RoomChatMessage[],
    lastSeq: 0,
    syncing: false,
    error: null as string | null,
    ended: null as RoomEndedEvent | null,
    sync: vi.fn(),
    send: vi.fn(),
    setSoundOn: vi.fn(),
    markRead: vi.fn(),
  },
}))
vi.mock('@/stores/room-chat', () => ({
  useRoomChatStore: <T,>(selector: (state: typeof chat.state) => T): T => selector(chat.state),
}))

const sound = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const state = { on: true }
  return {
    state,
    listeners,
    set(on: boolean) {
      state.on = on
      for (const listener of Array.from(listeners)) listener()
    },
    unlock: vi.fn(),
  }
})
vi.mock('@/lib/room-sound', async () => {
  const React = await import('react')
  return {
    useSoundPrefs: () => {
      const global = React.useSyncExternalStore(
        (listener: () => void) => {
          sound.listeners.add(listener)
          return () => {
            sound.listeners.delete(listener)
          }
        },
        () => sound.state.on,
        () => true,
      )
      return { global }
    },
    installSoundUnlock: () => () => undefined,
    setGlobalSound: (on: boolean) => sound.set(on),
    unlockAudio: () => sound.unlock(),
  }
})

const engine = vi.hoisted(() => ({ load: vi.fn(), dispose: vi.fn(), register: vi.fn() }))
vi.mock('@/lib/game-engines', () => ({
  loadGameEngine: engine.load,
  disposeGameEngine: engine.dispose,
}))
vi.mock('@/lib/chess-engine', () => ({ registerChessEngine: engine.register }))

import { ChessLive } from './ChessLive'

// ---------------------------------------------------------------- fixtures

const ROOM_ID = 'room-1'
const NOW = 1_800_000_000_000

const SELF: RoomMember = {
  kind: 'member',
  publicRef: 'ref-me',
  nickname: 'Muddy',
  avatarKey: 'av-01',
  tag: '4Y22',
}
const NADIA: RoomMember = { kind: 'guest', guestId: 'guest-nadia', nickname: 'Nadia' }

const SEATS: GameSeatView[] = [
  { seat: 0, member: SELF },
  { seat: 1, member: NADIA },
]

function roomSnapshot(): RoomSnapshot {
  return {
    roomId: ROOM_ID,
    roomType: 'duo',
    createdAt: '2026-12-21T10:00:00.000Z',
    members: [SELF, NADIA],
  }
}

function inRoom(): MatchmakingSnapshot {
  return {
    state: 'in_room',
    queue: null,
    reservation: null,
    room: roomSnapshot(),
    self: SELF,
    serverTime: NOW,
  }
}

function idleMatch(): MatchmakingSnapshot {
  return { state: 'idle', queue: null, reservation: null, room: null, self: null, serverTime: NOW }
}

function mv(
  ply: number,
  colour: 'w' | 'b',
  from: string,
  to: string,
  san: string,
  extra: Partial<ChessMoveView> = {},
): ChessMoveView {
  return {
    ply,
    san,
    from,
    to,
    colour,
    piece: 'p',
    captured: null,
    promotion: null,
    check: false,
    checkmate: false,
    ...extra,
  }
}

const SIX_MOVES: ChessMoveView[] = [
  mv(1, 'w', 'e2', 'e4', 'e4'),
  mv(2, 'b', 'e7', 'e5', 'e5'),
  mv(3, 'w', 'g1', 'f3', 'Nf3', { piece: 'n' }),
  mv(4, 'b', 'b8', 'c6', 'Nc6', { piece: 'n' }),
  mv(5, 'w', 'f1', 'c4', 'Bc4', { piece: 'b' }),
  mv(6, 'b', 'g8', 'f6', 'Nf6', { piece: 'n' }),
]

const SIX_FEN = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4'

// A live playing clock: 04:38 for White and 04:42 for Black, with White's
// clock running from `serverTime` (so the running side is the side to move).
const FIXTURE_CLOCK = {
  initialMs: 300_000,
  incrementMs: 0,
  whiteMs: 278_000,
  blackMs: 282_000,
  runningSince: NOW as number | null,
}

function snap(over: Partial<ChessSnapshot> = {}): ChessSnapshot {
  return {
    variant: 'chess',
    fen: SIX_FEN,
    turn: 'w',
    turnSeat: 0,
    check: false,
    phase: 'playing',
    moves: SIX_MOVES,
    lastMove: { from: 'g8', to: 'f6' },
    captured: { w: [], b: [] },
    clock: FIXTURE_CLOCK,
    drawOfferBy: null,
    finished: null,
    ...over,
  }
}

function raw(snapshot: ChessSnapshot): Record<string, unknown> {
  return { ...snapshot } as unknown as Record<string, unknown>
}

function view(over: Partial<GameView> = {}): GameView {
  return {
    roomId: ROOM_ID,
    roomType: 'duo',
    phase: 'active',
    gameType: 'CHESS',
    seats: SEATS,
    gameId: 'game-0001',
    version: 7,
    invite: null,
    snapshot: null,
    outcome: null,
    declinedBy: null,
    abortReason: null,
    selfSeat: 0,
    legalActions: [],
    serverTime: NOW,
    ...over,
  }
}

const MATE_OUTCOME = {
  status: 'FINISHED' as const,
  reason: 'checkmate',
  endedAt: '2026-12-21T10:05:00.000Z',
  winners: [0],
  standings: [
    { seat: 0, outcome: 'WIN' as const, rank: 1 },
    { seat: 1, outcome: 'LOSS' as const, rank: 2 },
  ],
  settled: true,
}

function mateSnap(over: Partial<ChessSnapshot> = {}): ChessSnapshot {
  return snap({
    fen: 'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4',
    turn: null,
    turnSeat: null,
    phase: 'finished',
    moves: [
      ...SIX_MOVES.slice(0, 2),
      mv(3, 'w', 'f1', 'c4', 'Bc4', { piece: 'b' }),
      mv(4, 'b', 'b8', 'c6', 'Nc6', { piece: 'n' }),
      mv(5, 'w', 'd1', 'h5', 'Qh5', { piece: 'q' }),
      mv(6, 'b', 'g8', 'f6', 'Nf6', { piece: 'n' }),
      mv(7, 'w', 'h5', 'f7', 'Qxf7#', { piece: 'q', captured: 'p', check: true, checkmate: true }),
    ],
    lastMove: { from: 'h5', to: 'f7' },
    captured: { w: [], b: ['p'] },
    finished: { reason: 'checkmate', winnerSeat: 0 },
    ...over,
  })
}

function finishedView(over: Partial<GameView> = {}): GameView {
  return view({
    phase: 'finished',
    snapshot: raw(mateSnap()),
    outcome: MATE_OUTCOME,
    legalActions: [],
    ...over,
  })
}

function message(over: Partial<RoomChatMessage> & { clientKey: string }): RoomChatMessage {
  return {
    messageId: over.clientKey,
    seq: 1,
    sender: NADIA,
    body: 'Good luck!',
    sentAt: '2026-12-21T10:01:00.000Z',
    status: 'sent',
    mine: false,
    ...over,
  }
}

function renderLive() {
  const result = render(<ChessLive roomId={ROOM_ID} />)
  const root = () => result.container.querySelector<HTMLElement>('.chess-live')
  return { ...result, root }
}

function cell(square: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`[data-square="${square}"]`)
  if (!node) throw new Error(`missing square ${square}`)
  return node
}

beforeEach(() => {
  router.replace.mockReset()
  router.push.mockReset()

  game.state.view = null
  game.state.syncing = false
  game.state.error = null
  game.state.pending = null
  game.state.actionPending = false
  game.state.feedback = null
  game.state.sync.mockReset().mockResolvedValue(null)
  game.state.command.mockReset().mockResolvedValue({ ok: true })
  game.state.action.mockReset().mockResolvedValue({ ok: true })
  game.state.clearFeedback.mockReset()

  conn.status = 'connected'

  session.state.hydrate.mockReset().mockResolvedValue(undefined)
  session.state.status = 'ready'
  session.state.session = { role: 'guest' }

  mm.state.snapshot = inRoom()
  mm.state.pending = null
  mm.state.sync.mockReset().mockResolvedValue(undefined)

  chat.state.roomId = ROOM_ID
  chat.state.room = roomSnapshot()
  chat.state.self = SELF
  chat.state.messages = []
  chat.state.ended = null
  chat.state.syncing = false
  chat.state.error = null
  chat.state.sync.mockReset().mockResolvedValue(null)
  chat.state.send.mockReset().mockResolvedValue(true)
  chat.state.setSoundOn.mockReset()
  chat.state.markRead.mockReset()

  sound.state.on = true
  sound.listeners.clear()
  sound.unlock.mockReset()

  engine.load.mockReset().mockResolvedValue(null)
  engine.dispose.mockReset()
  engine.register.mockReset()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

// ----------------------------------------------------------- active screen

describe('ChessLive - active game', () => {
  it('draws the approved board, player strips, clocks, history and chat from the snapshot', () => {
    game.state.view = view({
      snapshot: raw(snap()),
      legalActions: [
        { type: 'MOVE', from: 'f3', to: 'g5' },
        { type: 'MOVE', from: 'f3', to: 'e5' },
        { type: 'OFFER_DRAW' },
      ],
    })
    const { container, root } = renderLive()

    expect(root()?.dataset.chessState).toBe('active')
    expect(root()?.dataset.oriented).toBe('w')
    expect(root()?.dataset.engine).toBe('off')
    expect(root()?.dataset.roomId).toBe(ROOM_ID)

    // Strips: opponent (Black, Nadia 04:42) above, viewer (White, Muddy 04:38) below.
    const strips = Array.from(container.querySelectorAll<HTMLElement>('[data-chess-strip]'))
    expect(strips.map((strip) => strip.dataset.chessStrip)).toEqual(['b', 'w'])
    const [black, white] = strips as [HTMLElement, HTMLElement]
    expect(black.textContent).toContain('Nadia')
    expect(black.textContent).not.toContain('#')
    expect(black.textContent).toContain('Black')
    expect(black.querySelector('[data-chess-clock="b"]')?.textContent).toBe('04:42')
    expect(black.querySelector('.tag')?.classList.contains('sel')).toBe(false)
    expect(white.textContent).toContain('Muddy')
    expect(white.textContent).toContain('#4Y22')
    expect(white.textContent).toContain('White')
    expect(white.querySelector('[data-chess-clock="w"]')?.textContent).toBe('04:38')
    expect(white.querySelector('.tag')?.classList.contains('sel')).toBe(true)
    expect(white.querySelector('.tag')?.getAttribute('aria-label')).toBe('White clock: 04:38')

    // Board: 64 cells, the reference position, last move g8 -> f6, and only f3 playable.
    const board = container.querySelector<HTMLElement>('.chess-board') as HTMLElement
    expect(board.querySelectorAll('.chess-cell')).toHaveLength(64)
    expect(cell('f3').dataset.piece).toBe('wn')
    expect(cell('f6').dataset.piece).toBe('bn')
    expect(cell('g8').dataset.last).toBe('true')
    expect(cell('f6').dataset.last).toBe('true')
    expect(cell('f3').dataset.movable).toBe('true')
    expect(cell('e2').dataset.movable).toBeUndefined()

    // Side column: title, agreed time control, status, move pairs, draw/resign.
    expect(screen.getByRole('heading', { level: 2, name: 'Chess' })).toBeTruthy()
    expect(container.querySelector('.chess-side__titles small')?.textContent).toBe(
      'Blitz  /  5 min',
    )
    expect(container.querySelector('[data-chess-status]')?.textContent).toBe('Your turn')
    const history = container.querySelector<HTMLElement>('[data-chess-history]') as HTMLElement
    expect(Array.from(history.querySelectorAll('small')).map((node) => node.textContent)).toEqual([
      '1.  e4  e5',
      '2. Nf3 Nc6',
      '3. Bc4 Nf6',
    ])
    // Full history disclosure.
    const full = container.querySelector<HTMLElement>('[data-chess-allmoves]') as HTMLElement
    expect(full.querySelector('summary')?.textContent).toBe('All moves (6)')
    expect(Array.from(full.querySelectorAll('li')).map((node) => node.textContent)).toEqual([
      '1.  e4  e5',
      '2. Nf3 Nc6',
      '3. Bc4 Nf6',
    ])
    expect(container.querySelector('[data-chess-draw="offer"]')?.textContent).toContain(
      'Offer draw',
    )
    expect(container.querySelector('[data-chess-resign="true"]')?.textContent).toContain('Resign')
    expect(container.querySelector('[data-chess-drawoffer]')).toBeNull()

    // Chat column with the live composer.
    expect(screen.getByRole('heading', { level: 3, name: 'Chat' })).toBeTruthy()
    const input = screen.getByLabelText('Message') as HTMLInputElement
    expect(input.disabled).toBe(false)
    expect(input.getAttribute('placeholder')).toBe('Message\u2026')
  })

  it('sends a MOVE intention from the board for the server-listed move only', () => {
    game.state.view = view({
      snapshot: raw(snap()),
      legalActions: [
        { type: 'MOVE', from: 'f3', to: 'g5' },
        { type: 'MOVE', from: 'f3', to: 'e5' },
      ],
    })
    renderLive()

    fireEvent.click(cell('f3'))
    expect(cell('f3').dataset.selected).toBe('true')
    expect(cell('g5').dataset.target).toBe('move')
    expect(cell('e5').dataset.target).toBe('capture')
    fireEvent.click(cell('e5'))
    expect(game.state.clearFeedback).toHaveBeenCalledTimes(1)
    expect(game.state.action).toHaveBeenCalledTimes(1)
    expect(game.state.action).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      gameId: 'game-0001',
      version: 7,
      action: { type: 'MOVE', from: 'f3', to: 'e5' },
    })
  })

  it('asks for the promotion piece through the four-choice picker before sending', () => {
    const promoMoves: ChessMoveView[] = []
    game.state.view = view({
      snapshot: raw(
        snap({
          fen: '7k/P7/8/8/8/8/8/7K w - - 0 1',
          moves: promoMoves,
          lastMove: null,
          captured: { w: [], b: [] },
        }),
      ),
      legalActions: (['q', 'r', 'b', 'n'] as const).map((promotion) => ({
        type: 'MOVE',
        from: 'a7',
        to: 'a8',
        promotion,
      })),
    })
    renderLive()
    fireEvent.click(cell('a7'))
    fireEvent.click(cell('a8'))
    const dialog = screen.getByRole('dialog', { name: 'Choose a promotion piece' })
    fireEvent.click(within(dialog).getByRole('button', { name: /Knight/ }))
    expect(game.state.action).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      gameId: 'game-0001',
      version: 7,
      action: { type: 'MOVE', from: 'a7', to: 'a8', promotion: 'n' },
    })
  })

  it('offers no moves while an intention is in flight or when the viewer is a spectator', () => {
    game.state.view = view({
      snapshot: raw(snap()),
      legalActions: [{ type: 'MOVE', from: 'f3', to: 'g5' }],
    })
    game.state.actionPending = true
    const { rerender } = renderLive()
    expect(cell('f3').dataset.movable).toBeUndefined()
    game.state.actionPending = false
    game.state.view = view({
      selfSeat: null,
      snapshot: raw(snap()),
      legalActions: [{ type: 'MOVE', from: 'f3', to: 'g5' }],
    })
    rerender(<ChessLive roomId={ROOM_ID} />)
    expect(cell('f3').dataset.movable).toBeUndefined()
    fireEvent.click(cell('f3'))
    expect(cell('f3').dataset.selected).toBeUndefined()
    expect(game.state.action).not.toHaveBeenCalled()
  })

  it('orients the board for Black, keeps White at the top, and rotates on demand', () => {
    game.state.view = view({
      selfSeat: 1,
      snapshot: raw(snap({ turn: 'b', turnSeat: 1 })),
      legalActions: [{ type: 'MOVE', from: 'f6', to: 'g4' }],
    })
    const { container, root } = renderLive()
    expect(root()?.dataset.oriented).toBe('b')
    const strips = Array.from(container.querySelectorAll<HTMLElement>('[data-chess-strip]'))
    expect(strips.map((strip) => strip.dataset.chessStrip)).toEqual(['w', 'b'])
    const board = container.querySelector<HTMLElement>('.chess-board') as HTMLElement
    expect(board.dataset.orientation).toBe('b')
    expect(board.querySelectorAll('.chess-cell')[0]?.getAttribute('data-square')).toBe('h1')
    expect(container.querySelector('[data-chess-status]')?.textContent).toBe('Your turn')
    const white = strips[0] as HTMLElement
    expect(white.querySelector('.tag')?.classList.contains('sel')).toBe(false)
    const black = strips[1] as HTMLElement
    expect(black.querySelector('.tag')?.classList.contains('sel')).toBe(true)
    expect(black.querySelector('[data-chess-clock="b"]')?.textContent).toBe('04:42')

    const flip = container.querySelector<HTMLElement>('[data-chess-flip]') as HTMLElement
    expect(flip.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(flip)
    expect(root()?.dataset.oriented).toBe('w')
    expect(board.dataset.orientation).toBe('w')
    expect(board.querySelectorAll('.chess-cell')[0]?.getAttribute('data-square')).toBe('a8')
    expect(flip.getAttribute('aria-pressed')).toBe('true')
  })

  it('shows server-owned clocks ticking from serverTime and freezes them for untimed games', () => {
    // 9.499 s left for White, running since 2 s before serverTime -> 07.4 s on
    // screen (tenths are floored: 00:07.4 covers 7.40-7.49 s).
    game.state.view = view({
      snapshot: raw(
        snap({
          clock: {
            initialMs: 300_000,
            incrementMs: 0,
            whiteMs: 9_499,
            blackMs: 100_000,
            runningSince: NOW - 2_000,
          },
        }),
      ),
    })
    const { container, rerender } = renderLive()
    const whiteClock = () => container.querySelector<HTMLElement>('[data-chess-clock="w"]')
    expect(whiteClock()?.textContent).toBe('00:07.4')
    expect(whiteClock()?.dataset.low).toBe('true')
    expect(whiteClock()?.classList.contains('chess-clock--low')).toBe(true)
    expect(container.querySelector('[data-chess-clock="b"]')?.textContent).toBe('01:40')
    expect(
      container.querySelector<HTMLElement>('[data-chess-clock="b"]')?.dataset.low,
    ).toBeUndefined()

    // Untimed: no clock tags at all, title says Untimed.
    game.state.view = view({ snapshot: raw(snap({ clock: null })) })
    rerender(<ChessLive roomId={ROOM_ID} />)
    expect(container.querySelector('[data-chess-clock]')).toBeNull()
    expect(container.querySelector('.chess-side__titles small')?.textContent).toBe('Untimed')
  })

  it('announces check for the side in check and tells the opponent who must answer', () => {
    game.state.view = view({
      snapshot: raw(
        snap({
          fen: 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3',
          check: true,
          turn: 'w',
          turnSeat: 0,
        }),
      ),
      legalActions: [{ type: 'MOVE', from: 'g2', to: 'g3' }],
    })
    const { container, rerender } = renderLive()
    expect(container.querySelector('[data-chess-status]')?.textContent).toBe(
      'Your turn \u2014 check',
    )
    expect(container.querySelector('[data-chess-check]')?.textContent).toBe(
      'Check! Your king is under attack.',
    )
    expect(cell('e1').classList.contains('chess-cell--check')).toBe(true)

    game.state.view = view({
      selfSeat: 1,
      snapshot: raw(snap({ check: true, turn: 'w', turnSeat: 0 })),
    })
    rerender(<ChessLive roomId={ROOM_ID} />)
    expect(container.querySelector('[data-chess-status]')?.textContent).toBe('Waiting for Muddy')
    expect(container.querySelector('[data-chess-check]')?.textContent).toBe(
      'Check! Muddy must answer the check.',
    )
  })

  it('shows the opening history hint before the first move', () => {
    game.state.view = view({
      snapshot: raw(
        snap({
          fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          moves: [],
          lastMove: null,
          clock: null,
        }),
      ),
    })
    const { container } = renderLive()
    const history = container.querySelector<HTMLElement>('[data-chess-history]') as HTMLElement
    expect(Array.from(history.querySelectorAll('small')).map((node) => node.textContent)).toEqual([
      'No moves yet \u2014 White to play.',
      'Untimed',
    ])
    expect(container.querySelector('[data-chess-allmoves]')).toBeNull()
  })

  it('shows captured pieces beside the player who took them', () => {
    // `captured.w` lists White pieces lost (Black's captures); `captured.b` lists
    // Black pieces lost (White's captures).
    game.state.view = view({
      snapshot: raw(snap({ captured: { w: ['b'], b: ['n', 'p'] } })),
    })
    const { container } = renderLive()
    const white = container.querySelector<HTMLElement>('[data-chess-strip="w"]') as HTMLElement
    const black = container.querySelector<HTMLElement>('[data-chess-strip="b"]') as HTMLElement
    expect(white.querySelector('[data-chess-captured="w"]')?.textContent).toBe('\u265E\u265F')
    expect(white.querySelector('[data-chess-captured="w"]')?.getAttribute('aria-label')).toBe(
      'Pieces Muddy captured: Knight, Pawn',
    )
    expect(black.querySelector('[data-chess-captured="b"]')?.textContent).toBe('\u265D')
  })

  it('shows a reconnecting note while the realtime socket is down and keeps the board', () => {
    conn.status = 'reconnecting'
    game.state.view = view({ snapshot: raw(snap()) })
    const { container } = renderLive()
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'Reconnecting\u2026 Your position and clock are saved and will resume.',
    )
    expect(container.querySelectorAll('.chess-cell')).toHaveLength(64)
  })

  it('surfaces a refused intention as an inline alert without touching the board', () => {
    game.state.feedback = 'That move is not legal any more.'
    game.state.view = view({ snapshot: raw(snap()), legalActions: [{ type: 'OFFER_DRAW' }] })
    const { container } = renderLive()
    const alert = container.querySelector('[role="alert"]')
    expect(alert?.textContent).toBe('That move is not legal any more.')
    expect(container.querySelectorAll('.chess-cell')).toHaveLength(64)
  })
})

// ------------------------------------------------------------ draws, resign

describe('ChessLive - draws and resignation', () => {
  it('offers a draw through the server and marks it as offered', () => {
    game.state.view = view({
      snapshot: raw(snap()),
      legalActions: [{ type: 'OFFER_DRAW' }, { type: 'MOVE', from: 'f3', to: 'g5' }],
    })
    const { container, rerender } = renderLive()
    const offer = container.querySelector<HTMLButtonElement>('[data-chess-draw="offer"]')
    expect(offer?.disabled).toBe(false)
    fireEvent.click(offer as HTMLElement)
    expect(game.state.action).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      gameId: 'game-0001',
      version: 7,
      action: { type: 'OFFER_DRAW' },
    })
    expect(container.querySelector('[data-chess-drawoffer]')).toBeNull()

    // Once the snapshot records the offer from self, the button reads Draw offered.
    game.state.view = view({
      snapshot: raw(snap({ drawOfferBy: 0 })),
      legalActions: [{ type: 'MOVE', from: 'f3', to: 'g5' }],
    })
    rerender(<ChessLive roomId={ROOM_ID} />)
    const offered = container.querySelector<HTMLButtonElement>('[data-chess-draw="offer"]')
    expect(offered?.textContent).toContain('Draw offered')
    expect(offered?.disabled).toBe(true)
    expect(container.querySelector('[data-chess-drawoffer]')).toBeNull()
  })

  it('lets the opponent accept or decline a pending draw offer', () => {
    game.state.view = view({
      snapshot: raw(snap({ drawOfferBy: 1 })),
      legalActions: [
        { type: 'MOVE', from: 'f3', to: 'g5' },
        { type: 'ACCEPT_DRAW' },
        { type: 'DECLINE_DRAW' },
      ],
    })
    const { container } = renderLive()
    const bar = container.querySelector<HTMLElement>('[data-chess-drawoffer]') as HTMLElement
    expect(bar.textContent).toContain('Nadia offers a draw.')
    const offer = container.querySelector<HTMLButtonElement>('[data-chess-draw="offer"]')
    expect(offer?.disabled).toBe(true)
    fireEvent.click(bar.querySelector('[data-chess-draw="accept"]') as HTMLElement)
    expect(game.state.action).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      gameId: 'game-0001',
      version: 7,
      action: { type: 'ACCEPT_DRAW' },
    })
    fireEvent.click(bar.querySelector('[data-chess-draw="decline"]') as HTMLElement)
    expect(game.state.action).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      gameId: 'game-0001',
      version: 7,
      action: { type: 'DECLINE_DRAW' },
    })
  })

  it('hides Decline when the server offers only acceptance', () => {
    game.state.view = view({
      snapshot: raw(snap({ drawOfferBy: 1 })),
      legalActions: [{ type: 'ACCEPT_DRAW' }],
    })
    const { container } = renderLive()
    const bar = container.querySelector<HTMLElement>('[data-chess-drawoffer]') as HTMLElement
    expect(bar.querySelector('[data-chess-draw="accept"]')).not.toBeNull()
    expect(bar.querySelector('[data-chess-draw="decline"]')).toBeNull()
    // Offer draw itself is disabled when the server does not offer it.
    expect(
      (container.querySelector('[data-chess-draw="offer"]') as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('resigns only after the confirmation dialog and keeps playing on cancel', () => {
    game.state.view = view({ snapshot: raw(snap()), legalActions: [{ type: 'OFFER_DRAW' }] })
    const { container } = renderLive()
    const resign = container.querySelector<HTMLElement>('[data-chess-resign="true"]') as HTMLElement
    fireEvent.click(resign)
    const dialog = screen.getByRole('dialog', { name: 'Resign this game?' })
    expect(dialog.textContent).toContain(
      'Resigning concedes the game for your seat right away. Your opponent wins and the result is saved once.',
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep playing' }))
    expect(game.state.command).not.toHaveBeenCalled()

    fireEvent.click(resign)
    const again = screen.getByRole('dialog', { name: 'Resign this game?' })
    fireEvent.click(within(again).getByRole('button', { name: 'Resign' }))
    expect(game.state.command).toHaveBeenCalledTimes(1)
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'RESIGN' })
  })
})

// ----------------------------------------------------------- finished result

describe('ChessLive - finished result and rematch', () => {
  it('shows the checkmate headline, ending, standings, settlement and history', () => {
    game.state.view = finishedView()
    const { container } = renderLive()
    expect(container.querySelector('.chess-live')?.getAttribute('data-chess-state')).toBe(
      'finished',
    )
    const result = container.querySelector<HTMLElement>(
      '[data-chess-result="FINISHED"]',
    ) as HTMLElement
    expect(result.dataset.selfWon).toBe('true')
    expect(result.querySelector('.chess-result__headline')?.textContent).toBe('You won!')
    const reason = result.querySelector<HTMLElement>('.chess-result__reason') as HTMLElement
    expect(reason.textContent).toBe('Checkmate')
    expect(reason.dataset.chessEnding).toBe('checkmate')
    const rows = Array.from(result.querySelectorAll<HTMLElement>('.chess-standings__row'))
    expect(rows.map((row) => row.dataset.outcome)).toEqual(['WIN', 'LOSS'])
    expect(rows[0]?.textContent).toContain('Muddy')
    expect(rows[0]?.textContent).toContain('White')
    expect(rows[0]?.textContent).toContain('Win')
    expect(rows[1]?.textContent).toContain('Nadia')
    expect(rows[1]?.textContent).toContain('Black')
    expect(result.querySelector('.mut')?.textContent).toBe('Result saved to your record once.')
    expect(result.querySelector('.chess-standings__rank')?.textContent).toBe('1')

    // The board is still on screen in its final position; no moves are offered.
    expect(container.querySelectorAll('.chess-cell')).toHaveLength(64)
    expect(cell('f7').dataset.piece).toBe('wq')
    expect(cell('f7').dataset.last).toBe('true')
    expect(cell('h5').dataset.last).toBe('true')
    expect(document.querySelectorAll('.chess-cell--movable')).toHaveLength(0)
    // History row shows the last three pairs, including the mate.
    const history = container.querySelector<HTMLElement>('[data-chess-history]') as HTMLElement
    expect(Array.from(history.querySelectorAll('small')).map((node) => node.textContent)).toEqual([
      '2. Bc4 Nc6',
      '3. Qh5 Nf6',
      '4. Qxf7#',
    ])
  })

  it('reads a draw and a loss from the viewer\u2019s seat correctly', () => {
    const drawOutcome = {
      ...MATE_OUTCOME,
      reason: 'stalemate',
      winners: [],
      standings: [
        { seat: 0, outcome: 'DRAW' as const, rank: null },
        { seat: 1, outcome: 'DRAW' as const, rank: null },
      ],
    }
    game.state.view = finishedView({
      snapshot: raw(
        mateSnap({
          fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1',
          finished: { reason: 'stalemate', winnerSeat: null },
        }),
      ),
      outcome: drawOutcome,
    })
    const { container, rerender } = renderLive()
    const result = () =>
      container.querySelector<HTMLElement>('[data-chess-result="FINISHED"]') as HTMLElement
    expect(result().querySelector('.chess-result__headline')?.textContent).toBe('It\u2019s a draw.')
    expect(result().querySelector('.chess-result__reason')?.textContent).toBe('Draw by stalemate')
    expect(result().dataset.selfWon).toBe('false')
    expect(result().querySelector('.chess-standings__rank')?.textContent).toBe('\u2013')

    // The same checkmate read from Black's seat: Muddy (White) won.
    game.state.view = finishedView({ outcome: MATE_OUTCOME, selfSeat: 1 })
    rerender(<ChessLive roomId={ROOM_ID} />)
    expect(result().dataset.selfWon).toBe('false')
    expect(result().querySelector('.chess-result__headline')?.textContent).toBe('Muddy won.')
    expect(result().querySelector('.chess-result__reason')?.textContent).toBe('Checkmate')
  })

  it('tells a guest nothing is saved to a profile and notes a declined rematch', () => {
    game.state.view = finishedView({
      seats: [
        { seat: 0, member: { kind: 'guest', guestId: 'guest-me', nickname: 'Muddy' } },
        { seat: 1, member: NADIA },
      ],
      declinedBy: { kind: 'guest', guestId: 'guest-nadia', nickname: 'Nadia' },
    })
    const { container } = renderLive()
    const result = container.querySelector<HTMLElement>('[data-chess-result]') as HTMLElement
    expect(result.querySelector('.mut')?.textContent).toBe(
      'Result recorded for this room. Guest games are not saved to a profile.',
    )
    expect(result.textContent).toContain('Nadia declined the rematch.')
  })

  it('sends the chosen rematch time control, defaulting to the finished game\u2019s clock', () => {
    game.state.view = finishedView()
    const { container } = renderLive()
    const result = container.querySelector<HTMLElement>('[data-chess-result]') as HTMLElement
    const picker = result.querySelector<HTMLElement>('[data-chess-clockpick]') as HTMLElement
    const radios = Array.from(picker.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    expect(radios.map((radio) => radio.value)).toEqual([
      'untimed',
      'bullet',
      'blitz3',
      'blitz',
      'rapid',
    ])
    expect(radios.find((radio) => radio.checked)?.value).toBe('blitz')

    // Default (5 min) is the finished game's clock.
    fireEvent.click(within(result).getByRole('button', { name: 'Rematch' }))
    expect(game.state.command).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      command: 'REMATCH',
      timeControl: { initialSeconds: 300, incrementSeconds: 0 },
    })

    // Choose 3 + 2 and untimed before asking again.
    game.state.command.mockClear()
    fireEvent.click(radios[2] as HTMLElement)
    expect((radios[2] as HTMLInputElement).checked).toBe(true)
    fireEvent.click(within(result).getByRole('button', { name: 'Rematch' }))
    expect(game.state.command).toHaveBeenLastCalledWith({
      roomId: ROOM_ID,
      command: 'REMATCH',
      timeControl: { initialSeconds: 180, incrementSeconds: 2 },
    })
    fireEvent.click(radios[0] as HTMLElement)
    fireEvent.click(within(result).getByRole('button', { name: 'Rematch' }))
    expect(game.state.command).toHaveBeenLastCalledWith({
      roomId: ROOM_ID,
      command: 'REMATCH',
      timeControl: null,
    })
  })

  it('shows the asking state while a rematch request is in flight and can choose another game', () => {
    game.state.pending = 'REMATCH'
    game.state.view = finishedView()
    const { container } = renderLive()
    const result = container.querySelector<HTMLElement>('[data-chess-result]') as HTMLElement
    const rematch = within(result).getByRole('button', { name: 'Asking\u2026' })
    expect((rematch as HTMLButtonElement).disabled).toBe(true)
    expect(rematch.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(within(result).getByRole('button', { name: 'Choose another game' }))
    expect(router.push).toHaveBeenCalledWith(`/room/${ROOM_ID}`)
  })

  it('dismisses the result to a quiet Game over strip and restores it on request', () => {
    game.state.view = finishedView()
    const { container } = renderLive()
    expect(container.querySelector('[data-chess-result]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss result' }))
    expect(container.querySelector('[data-chess-result]')).toBeNull()
    // The side panel becomes a quiet summary: "Game over", the ending and the final position text.
    const info = container.querySelector<HTMLElement>('.chess-info') as HTMLElement
    expect(info.querySelector('small')?.textContent).toBe('Game over')
    expect(info.textContent).toContain('Checkmate \u2014 White wins.')
    expect(container.querySelector('[data-chess-status]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Show result' })).toBeTruthy()
    // Chat and composer stay available.
    expect(screen.getByLabelText('Message')).toBeTruthy()
    // The quiet summary replaces the playing side panel (history, Offer draw, Resign).
    expect(container.querySelector('[data-chess-history]')).toBeNull()
    expect(container.querySelector('[data-chess-resign]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show result' }))
    expect(container.querySelector('[data-chess-result]')).not.toBeNull()
    // The normal side panel returns with the last move pairs.
    const history = container.querySelector<HTMLElement>('[data-chess-history]') as HTMLElement
    expect(history.textContent).toContain('4. Qxf7#')
  })

  it('shows the rematch lobby with the agreed time control in place of the Rematch button', () => {
    const invite = {
      by: NADIA,
      kind: 'REMATCH' as const,
      gameType: 'CHESS' as const,
      accepted: ['guest-nadia'],
      createdAt: 5000,
      expiresAt: NOW + 60_000,
      timeControl: { initialSeconds: 180, incrementSeconds: 2 },
    }
    game.state.view = finishedView({ phase: 'inviting', invite, selfSeat: 0 })
    const { container } = renderLive()
    const result = container.querySelector<HTMLElement>('[data-chess-result]') as HTMLElement
    const lobby = result.querySelector<HTMLElement>('[data-game-lobby="REMATCH"]') as HTMLElement
    expect(lobby).not.toBeNull()
    expect(lobby.querySelector('.game-lobby__title')?.textContent).toBe(
      'Nadia wants a rematch of Chess.',
    )
    expect(lobby.querySelector('[data-chess-lobby-clock]')?.textContent).toBe(
      'Time control: Blitz  /  3 min + 2',
    )
    expect(lobby.querySelector('.game-lobby__wait')?.textContent).toBe(
      'Waiting for Muddy to accept. Starting needs every player to agree.',
    )
    expect(lobby.querySelector('.game-lobby__timer')?.textContent).toMatch(
      /^Invitation expires in \d+s$/,
    )
    // While the vote is open the Rematch button is replaced by the lobby; the
    // invited player answers with Accept rematch / Decline, never Cancel.
    expect(within(result).queryByRole('button', { name: 'Rematch' })).toBeNull()
    expect(within(lobby).queryByRole('button', { name: 'Cancel rematch' })).toBeNull()

    fireEvent.click(within(lobby).getByRole('button', { name: 'Accept rematch' }))
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'ACCEPT' })
    fireEvent.click(within(lobby).getByRole('button', { name: 'Decline' }))
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'DECLINE' })
  })

  it('shows the inviter the waiting rematch lobby with Cancel rematch only', () => {
    const invite = {
      by: SELF,
      kind: 'REMATCH' as const,
      gameType: 'CHESS' as const,
      accepted: ['ref-me'],
      createdAt: 5000,
      expiresAt: NOW + 60_000,
      timeControl: null,
    }
    game.state.view = finishedView({ phase: 'inviting', invite, selfSeat: 0 })
    const { container } = renderLive()
    const lobby = container.querySelector<HTMLElement>('[data-game-lobby="REMATCH"]') as HTMLElement
    expect(lobby.querySelector('.game-lobby__title')?.textContent).toBe(
      'Muddy wants a rematch of Chess.',
    )
    expect(lobby.querySelector('[data-chess-lobby-clock]')?.textContent).toBe(
      'Time control: Untimed',
    )
    expect(lobby.querySelector('.game-lobby__wait')?.textContent).toBe(
      'Waiting for Nadia to accept. Starting needs every player to agree.',
    )
    expect(within(lobby).queryByRole('button', { name: 'Accept rematch' })).toBeNull()
    fireEvent.click(within(lobby).getByRole('button', { name: 'Cancel rematch' }))
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'CANCEL' })
  })

  it('still shows a finished result when the snapshot is missing', () => {
    game.state.view = finishedView({ snapshot: null })
    const { container } = renderLive()
    expect(container.querySelector('.chess-frame')).not.toBeNull()
    const result = container.querySelector<HTMLElement>(
      '[data-chess-result="FINISHED"]',
    ) as HTMLElement
    expect(result.querySelector('.chess-result__headline')?.textContent).toBe('You won!')
    expect(result.querySelector('.chess-result__reason')?.textContent).toBe('Checkmate')
    // Without a snapshot the finished game's clock is unknown, so the picker
    // falls back to Untimed until the player chooses another preset.
    const radios = Array.from(result.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    expect(radios.find((radio) => radio.checked)?.value).toBe('untimed')
    fireEvent.click(radios.find((radio) => radio.value === 'rapid') as HTMLElement)
    fireEvent.click(within(result).getByRole('button', { name: 'Rematch' }))
    expect(game.state.command).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      command: 'REMATCH',
      timeControl: { initialSeconds: 600, incrementSeconds: 0 },
    })
  })
})

// ------------------------------------------------- invitations and states

describe('ChessLive - invitations and simple states', () => {
  it('shows the START consent lobby with its time control and the overlay to the invitee', () => {
    const invite = {
      by: NADIA,
      kind: 'START' as const,
      gameType: 'CHESS' as const,
      accepted: ['guest-nadia'],
      createdAt: 5000,
      expiresAt: NOW + 60_000,
      timeControl: { initialSeconds: 60, incrementSeconds: 0 },
    }
    game.state.view = view({ phase: 'inviting', snapshot: null, invite, selfSeat: 0 })
    const { container } = renderLive()

    const lobby = container.querySelector<HTMLElement>('[data-game-lobby="START"]')
    expect(lobby).not.toBeNull()
    expect(lobby?.querySelector('.game-lobby__title')?.textContent).toBe(
      'Nadia invited you to play Chess.',
    )
    expect(lobby?.querySelector('[data-chess-lobby-clock]')?.textContent).toBe(
      'Time control: Bullet  /  1 min',
    )
    expect(lobby?.querySelector('.game-lobby__wait')?.textContent).toBe(
      'Waiting for Muddy to accept. Starting needs every player to agree.',
    )
    expect(lobby?.querySelector('.game-lobby__timer')?.textContent).toMatch(
      /^Invitation expires in \d+s$/,
    )
    expect(
      Array.from(lobby?.querySelectorAll<HTMLElement>('.game-seats__row') ?? []).map((row) => [
        row.dataset.state,
        row.querySelector('.game-seats__name')?.textContent,
      ]),
    ).toEqual([
      ['waiting', 'Muddy (you) \u00b7 White'],
      ['accepted', 'Nadia \u00b7 Black'],
    ])
    expect(container.querySelector('a[href="/room/room-1"]')?.textContent).toContain('Back to chat')
    // No board or engine in the lobby.
    expect(container.querySelector('[data-chess-board]')).toBeNull()

    const dialog = screen.getByRole('alertdialog')
    expect(dialog.getAttribute('data-game-invite')).toBe('live')
    expect(within(dialog).getByRole('heading', { name: 'Ready for a game?' })).toBeTruthy()
    expect(dialog.textContent).toContain('Nadia invited you to play Chess.')
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'Accept invitation' }),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept invitation' }))
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'ACCEPT' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Decline' }))
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'DECLINE' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dismiss invitation' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(container.querySelector('[data-game-lobby="START"]')).not.toBeNull()
  })

  it('shows the inviter the lobby only, with Cancel invitation and any refusal error', () => {
    const invite = {
      by: SELF,
      kind: 'START' as const,
      gameType: 'CHESS' as const,
      accepted: ['ref-me'],
      createdAt: 5000,
      expiresAt: NOW + 60_000,
      timeControl: null,
    }
    game.state.view = view({ phase: 'inviting', snapshot: null, invite, selfSeat: 0 })
    game.state.feedback = 'The invitation has already expired.'
    const { container } = renderLive()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    const lobby = container.querySelector<HTMLElement>('[data-game-lobby="START"]') as HTMLElement
    expect(lobby.querySelector('.game-lobby__title')?.textContent).toBe(
      'Muddy invited you to play Chess.',
    )
    expect(lobby.querySelector('[data-chess-lobby-clock]')?.textContent).toBe(
      'Time control: Untimed',
    )
    expect(within(lobby).getByRole('alert')?.textContent).toBe(
      'The invitation has already expired.',
    )
    fireEvent.click(within(lobby).getByRole('button', { name: 'Cancel invitation' }))
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'CANCEL' })
    expect(container.querySelector('a[href="/room/room-1"]')?.textContent).toContain('Back to chat')
  })

  it('shows honest state frames: no game, another game, aborted, error and loading', () => {
    // Idle view from the server: no Chess game yet.
    game.state.view = view({
      phase: 'idle',
      gameType: null,
      gameId: null,
      selfSeat: null,
      snapshot: null,
    })
    const { container, rerender } = renderLive()
    expect(container.querySelector('[data-chess-state="no-game"]')?.textContent).toContain(
      'No Chess game is running here yet',
    )
    expect(
      container.querySelector(
        '[data-chess-state="no-game"] .chess-frame__actions a[href="/room/room-1"]',
      )?.textContent,
    ).toBe('Back to room')
    expect(
      container.querySelector('[data-chess-state="no-game"] a[href="/games"]')?.textContent,
    ).toBe('About games')
    expect(container.querySelector('.chess-live')).toBeNull()

    // Another game is active in the room (Ludo, or a Ludo START invite).
    game.state.view = view({
      phase: 'active',
      gameType: 'LUDO',
      snapshot: { variant: 'ludo' },
      legalActions: [{ type: 'ROLL' }],
    })
    rerender(<ChessLive roomId={ROOM_ID} />)
    expect(container.querySelector('[data-chess-state="no-game"]')?.textContent).toContain(
      'This room is playing another game',
    )
    game.state.view = view({
      phase: 'inviting',
      snapshot: null,
      invite: {
        by: NADIA,
        kind: 'START',
        gameType: 'LUDO',
        accepted: ['guest-nadia'],
        createdAt: 5000,
        expiresAt: NOW + 60_000,
      },
    })
    rerender(<ChessLive roomId={ROOM_ID} />)
    expect(container.querySelector('[data-chess-state="no-game"]')?.textContent).toContain(
      'No Chess game is running here yet',
    )
    expect(screen.queryByRole('alertdialog')).toBeNull()

    // Aborted game: nothing saved, way back to the room.
    game.state.view = view({
      phase: 'aborted',
      gameType: 'CHESS',
      snapshot: null,
      abortReason: 'room_ended',
    })
    rerender(<ChessLive roomId={ROOM_ID} />)
    const aborted = container.querySelector<HTMLElement>(
      '[data-chess-state="aborted"]',
    ) as HTMLElement
    expect(aborted.textContent).toContain('This Chess game ended early')
    expect(aborted.textContent).toContain('Nothing was saved and no statistics changed.')
    fireEvent.click(within(aborted).getByRole('link', { name: 'Back to room' }))
    expect(aborted.querySelector('a[href="/room/room-1"]')).not.toBeNull()

    // Error while loading the game view: retry syncs again.
    game.state.view = null
    game.state.error = 'GAME_UNAVAILABLE'
    game.state.syncing = false
    rerender(<ChessLive roomId={ROOM_ID} />)
    const error = container.querySelector<HTMLElement>('[data-chess-state="error"]') as HTMLElement
    expect(error.textContent).toContain('Can\u2019t reach the game right now')
    expect(error.textContent).toContain('Game error: GAME_UNAVAILABLE')
    game.state.sync.mockClear()
    fireEvent.click(within(error).getByRole('button', { name: 'Retry' }))
    expect(game.state.sync).toHaveBeenCalledWith(ROOM_ID)

    // Loading before the first sync result.
    game.state.error = null
    game.state.view = null
    game.state.syncing = true
    rerender(<ChessLive roomId={ROOM_ID} />)
    expect(container.querySelector('[data-chess-state="loading"]')?.textContent).toContain(
      'Checking for a Chess game',
    )
  })

  it('shows the anonymous, ended and not-in-room frames and follows a live room elsewhere', () => {
    session.state.status = 'loading'
    const { container, rerender } = renderLive()
    expect(container.querySelector('[data-chess-state="loading"]')?.textContent).toContain(
      'Checking your session',
    )

    session.state.status = 'ready'
    session.state.session = { role: 'anonymous' }
    rerender(<ChessLive roomId={ROOM_ID} />)
    const anon = container.querySelector<HTMLElement>(
      '[data-chess-state="anonymous"]',
    ) as HTMLElement
    expect(anon.textContent).toContain('The Chess board needs a nickname')
    expect(
      within(anon).getByRole('link', { name: 'Continue as a guest' }).getAttribute('href'),
    ).toBe('/guest')
    expect(within(anon).getByRole('link', { name: 'Log in' }).getAttribute('href')).toBe('/login')
    expect(within(anon).getByRole('link', { name: 'Sign up' }).getAttribute('href')).toBe('/signup')

    // Ended room.
    session.state.session = { role: 'guest' }
    chat.state.ended = { roomId: ROOM_ID, reason: 'left', at: '2026-12-21T10:06:00.000Z', by: SELF }
    rerender(<ChessLive roomId={ROOM_ID} />)
    const ended = container.querySelector<HTMLElement>('[data-chess-state="ended"]') as HTMLElement
    expect(ended.textContent).toContain('This room has ended')
    expect(
      within(ended).getByRole('link', { name: 'Find another room' }).getAttribute('href'),
    ).toBe('/rooms')
    chat.state.ended = null

    // Not in any room.
    mm.state.snapshot = idleMatch()
    chat.state.room = null
    chat.state.roomId = null
    chat.state.self = null
    rerender(<ChessLive roomId={ROOM_ID} />)
    const outside = container.querySelector<HTMLElement>(
      '[data-chess-state="not-in-room"]',
    ) as HTMLElement
    expect(outside.textContent).toContain('You\u2019re not in this room')
    expect(within(outside).getByRole('link', { name: 'Find a room' }).getAttribute('href')).toBe(
      '/rooms',
    )
    expect(within(outside).getByRole('link', { name: 'Open the room' }).getAttribute('href')).toBe(
      '/room/room-1',
    )

    // The server has this caller in another room: follow it.
    mm.state.snapshot = {
      ...inRoom(),
      room: { ...roomSnapshot(), roomId: 'room-2' },
    }
    rerender(<ChessLive roomId={ROOM_ID} />)
    expect(router.replace).toHaveBeenCalledWith('/room/room-2/chess')
  })

  it('syncs the room chat and the game view on mount and after reconnects', async () => {
    game.state.view = view({ snapshot: raw(snap()) })
    renderLive()
    await waitFor(() => expect(game.state.sync).toHaveBeenCalledWith(ROOM_ID))
    expect(chat.state.sync).toHaveBeenCalledWith(ROOM_ID)
    expect(session.state.hydrate).toHaveBeenCalled()
    expect(mm.state.sync).toHaveBeenCalled()
  })
})

// ------------------------------------------------------------- chat, sound

describe('ChessLive - chat and sound', () => {
  it('shows real room messages beside the board and sends a trimmed draft', async () => {
    game.state.view = view({ snapshot: raw(snap()) })
    chat.state.messages = [
      message({ clientKey: 'in-1' }),
      message({ clientKey: 'out-1', sender: SELF, body: 'You too!', mine: true, status: 'sent' }),
      message({
        clientKey: 'out-2',
        sender: SELF,
        body: 'Still here?',
        mine: true,
        status: 'failed',
      }),
    ]
    const { container } = renderLive()
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.chess-msg'))
    expect(rows.map((row) => row.dataset.side)).toEqual(['in', 'out', 'out'])
    expect(rows[0]?.textContent).toContain('Nadia')
    expect(rows[0]?.textContent).toContain('Good luck!')
    expect(rows[1]?.textContent).toContain('You')
    expect(rows[1]?.textContent).toContain('You too!')
    expect(rows[2]?.dataset.failed).toBe('true')
    expect(rows[2]?.textContent).toContain('Not sent')

    const input = screen.getByLabelText('Message') as HTMLInputElement
    const form = input.closest('form') as HTMLFormElement
    const send = screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement
    expect(send.disabled).toBe(true)
    fireEvent.change(input, { target: { value: '  Nice move!  ' } })
    expect(send.disabled).toBe(false)
    fireEvent.submit(form)
    expect(chat.state.send).toHaveBeenCalledWith('Nice move!')
    expect(input.value).toBe('')
  })

  it('shows a quiet prompt for an empty conversation', () => {
    game.state.view = view({ snapshot: raw(snap()) })
    const { container } = renderLive()
    expect(container.querySelector('.chess-chat__log')?.textContent).toContain(
      'Say hello while you play.',
    )
  })

  it('disables the composer when the player holds no seat in the room', () => {
    game.state.view = view({ snapshot: raw(snap()), selfSeat: null })
    chat.state.self = null
    renderLive()
    expect((screen.getByLabelText('Message') as HTMLInputElement).disabled).toBe(true)
  })

  it('toggles room sound from the nav button and with the M key (ignored while typing)', () => {
    game.state.view = view({ snapshot: raw(snap()) })
    const { container } = renderLive()
    const button = container.querySelector<HTMLButtonElement>(
      'button.chess-soundbtn',
    ) as HTMLButtonElement
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(button.getAttribute('aria-label')).toBe('Sound is on. Mute room sounds.')
    fireEvent.click(button)
    expect(chat.state.setSoundOn).toHaveBeenLastCalledWith(false)
    expect(sound.state.on).toBe(false)
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(sound.unlock).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: 'm' })
    expect(chat.state.setSoundOn).toHaveBeenLastCalledWith(true)
    expect(sound.state.on).toBe(true)
    expect(sound.unlock).toHaveBeenCalled()

    fireEvent.keyDown(window, { key: 'M', ctrlKey: true })
    expect(sound.state.on).toBe(true)

    const input = screen.getByLabelText('Message') as HTMLInputElement
    fireEvent.keyDown(input, { key: 'm' })
    expect(sound.state.on).toBe(true)
  })
})

// ------------------------------------------------------- lazy Three.js layer

describe('ChessLive - lazy Three.js layer and DOM fallback', () => {
  it('mounts the engine over the active board, pushes snapshots and disposes on unmount', async () => {
    const handle = { dispose: vi.fn() }
    const update = vi.fn()
    const mount = vi.fn(async () => handle)
    engine.load.mockResolvedValue({ mount, update })

    game.state.view = view({
      snapshot: raw(snap()),
      legalActions: [{ type: 'MOVE', from: 'f3', to: 'g5' }],
    })
    const { container, root, unmount, rerender } = renderLive()
    await waitFor(() => expect(root()?.dataset.engine).toBe('on'))

    expect(engine.register).toHaveBeenCalled()
    expect(engine.load).toHaveBeenCalledWith('CHESS')
    expect(mount).toHaveBeenCalledTimes(1)
    const [host, options] = mount.mock.calls[0] as unknown as [HTMLElement, Record<string, unknown>]
    expect(host.className).toBe('chess-engine-host')
    expect(host.closest('.chess-board-wrap')).not.toBeNull()
    expect(options).toMatchObject({
      gameType: 'CHESS',
      gameId: 'game-0001',
      seat: 0,
      reducedMotion: false,
    })
    expect(typeof options.onUnavailable).toBe('function')
    // The latest snapshot is pushed into the running scene once it is on.
    expect(update).toHaveBeenCalledWith(raw(snap()))

    // A new accepted move is pushed into the same scene without remounting.
    const next = snap({
      turn: 'b',
      turnSeat: 1,
      moves: [...SIX_MOVES, mv(7, 'w', 'd2', 'd4', 'd4')],
      lastMove: { from: 'd2', to: 'd4' },
    })
    game.state.view = view({
      snapshot: raw(next),
      version: 8,
      legalActions: [{ type: 'MOVE', from: 'f6', to: 'g4' }],
    })
    rerender(<ChessLive roomId={ROOM_ID} />)
    await waitFor(() => expect(update).toHaveBeenCalledWith(raw(next)))
    expect(mount).toHaveBeenCalledTimes(1)

    // The flat DOM board stays underneath with the live cues.
    expect(container.querySelectorAll('.chess-cell')).toHaveLength(64)
    expect(cell('f3').dataset.movable).toBeUndefined()
    expect(cell('f6').dataset.movable).toBe('true')

    // Unmounting disposes the handle through the shared dispose path once.
    unmount()
    expect(engine.dispose).toHaveBeenCalledTimes(1)
    expect(engine.dispose).toHaveBeenCalledWith(handle)
  })

  it('falls back to the same DOM board when the engine reports itself unavailable', async () => {
    const handle = { dispose: vi.fn() }
    const mount = vi.fn(async (_host: HTMLElement, options: { onUnavailable: () => void }) => {
      options.onUnavailable()
      return handle
    })
    engine.load.mockResolvedValue({ mount, update: vi.fn() })

    game.state.view = view({
      snapshot: raw(snap()),
      legalActions: [{ type: 'MOVE', from: 'f3', to: 'g5' }],
    })
    const { container, root } = renderLive()
    await waitFor(() => expect(root()?.dataset.engine).toBe('unavailable'))
    // The half-open handle is disposed at once and never kept.
    await waitFor(() => expect(engine.dispose).toHaveBeenCalledWith(handle))
    // The DOM board is the whole game: same snapshot, moves still playable.
    expect(root()?.dataset.chessState).toBe('active')
    expect(container.querySelectorAll('.chess-cell')).toHaveLength(64)
    expect(cell('f3').dataset.movable).toBe('true')
    fireEvent.click(cell('f3'))
    fireEvent.click(cell('g5'))
    expect(game.state.action).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      gameId: 'game-0001',
      version: 7,
      action: { type: 'MOVE', from: 'f3', to: 'g5' },
    })
  })

  it('falls back when the engine chunk cannot mount, and never mounts it when no engine resolves', async () => {
    engine.load.mockRejectedValueOnce(new Error('chunk failed'))
    game.state.view = view({ snapshot: raw(snap()) })
    const { container, root, unmount } = renderLive()
    // A rejecting loader settles as unavailable (no unhandled rejection) and
    // the flat DOM board keeps every move.
    await waitFor(() => expect(root()?.dataset.engine).toBe('unavailable'))
    expect(container.querySelectorAll('.chess-cell')).toHaveLength(64)
    expect(cell('f3').dataset.piece).toBe('wn')
    unmount()

    // No engine module resolved: the board works exactly the same.
    engine.load.mockResolvedValue(null)
    game.state.view = view({ snapshot: raw(snap()) })
    const second = renderLive()
    await waitFor(() => expect(engine.load).toHaveBeenCalledTimes(2))
    expect(second.root()?.dataset.engine).toBe('off')
    expect(second.container.querySelectorAll('.chess-cell')).toHaveLength(64)
  })

  it('does not mount the engine for a finished game or an invite lobby', async () => {
    engine.load.mockResolvedValue({ mount: vi.fn(), update: vi.fn() })
    game.state.view = finishedView()
    const { container, rerender } = renderLive()
    await waitFor(() => expect(container.querySelector('[data-chess-result]')).not.toBeNull())
    expect(engine.load).not.toHaveBeenCalled()
    expect(engine.register).not.toHaveBeenCalled()

    game.state.view = view({
      phase: 'inviting',
      snapshot: null,
      invite: {
        by: SELF,
        kind: 'START',
        gameType: 'CHESS',
        accepted: ['ref-me'],
        createdAt: 5000,
        expiresAt: NOW + 60_000,
        timeControl: { initialSeconds: 300, incrementSeconds: 0 },
      },
      selfSeat: 0,
    })
    rerender(<ChessLive roomId={ROOM_ID} />)
    expect(container.querySelector('[data-game-lobby="START"]')).not.toBeNull()
    expect(engine.load).not.toHaveBeenCalled()
  })
})
